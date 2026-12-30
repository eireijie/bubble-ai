import { describe, expect, it } from "vitest";
import { Terminals, deviceShell, sessionName, tmuxSocket, vmShell, type Pty, type ShellCommand } from "../src/terminals.ts";

/** A pretend terminal: records what it was asked, and prints or exits when told to. */
function fakes() {
  const made: { cmd: ShellCommand; size: number[]; written: string[]; killed: boolean; print: (s: string) => void; exit: (code: number) => void }[] = [];
  const spawn = () => (cmd: ShellCommand, cols: number, rows: number): Pty => {
    let onData: (d: string) => void = () => {};
    let onExit: (e: { exitCode: number }) => void = () => {};
    const p = { cmd, size: [cols, rows], written: [] as string[], killed: false, print: (s: string) => onData(s), exit: (code: number) => onExit({ exitCode: code }) };
    made.push(p);
    return {
      onData: (cb) => (onData = cb),
      onExit: (cb) => (onExit = cb),
      write: (d) => p.written.push(String(d)),
      resize: (c, r) => (p.size = [c, r]),
      kill: () => (p.killed = true),
    };
  };
  return { made, spawn };
}

const viewer = () => {
  const v = { out: "", closed: [] as (string | undefined)[], send: (b: Buffer) => (v.out += b.toString()), close: (err?: string) => v.closed.push(err ?? "ok") };
  return v;
};
const cmd = async (): Promise<ShellCommand> => ({ file: "/bin/sh", args: [] });

describe("terminals on a device", () => {
  it("keeps a shell running after its viewer goes, and shows the next one its recent screen", async () => {
    const f = fakes();
    const t = new Terminals(f.spawn, 60_000);
    const a = viewer();
    expect((await t.attach("dev:c:main", "term_a", { cols: 80, rows: 24 }, cmd, a.send, a.close)).resumed).toBe(false);
    f.made[0].print("hello\r\n");
    t.write("term_a", Buffer.from("ls\r"));
    expect(f.made[0].written).toEqual(["ls\r"]);
    t.detach("term_a");
    expect(f.made[0].killed).toBe(false);
    const b = viewer();
    const again = await t.attach("dev:c:main", "term_b", { cols: 120, rows: 40 }, cmd, b.send, b.close);
    expect(again.resumed).toBe(true);
    expect(b.out).toBe("");
    again.replay();
    expect(b.out).toBe("hello\r\n");
    expect(f.made[0].size).toEqual([120, 40]);
    expect(f.made).toHaveLength(1);
  });

  it("lets tmux draw the screen afresh for a viewer that comes back, instead of old output", async () => {
    const f = fakes();
    const t = new Terminals(f.spawn, 60_000);
    const tmux = async (): Promise<ShellCommand> => ({ file: "tmux", args: [], redraws: true });
    const a = viewer();
    await t.attach("dev:c:t", "term_a", { cols: 80, rows: 24 }, tmux, a.send, a.close);
    f.made[0].print("drawn at 80 columns\r\n");
    t.detach("term_a");
    const b = viewer();
    const again = await t.attach("dev:c:t", "term_b", { cols: 120, rows: 40 }, tmux, b.send, b.close);
    again.replay();
    expect(b.out).toBe("");
    expect(f.made[0].size).toEqual([120, 39]);
    // the page resized meanwhile: that size wins
    t.resize("term_b", 100, 30);
    await new Promise((r) => setTimeout(r, 300));
    expect(f.made[0].size).toEqual([100, 30]);
  });

  it("says once when a shell is gone, so a sign-in its CLI renewed can go back", async () => {
    const f = fakes();
    const t = new Terminals(f.spawn, 60_000);
    let ended = 0;
    const a = viewer();
    await t.attach("k", "term_a", { cols: 80, rows: 24 }, async () => ({ file: "sh", args: [], ended: () => void ended++ }), a.send, a.close);
    t.detach("term_a", true);
    expect(ended).toBe(1);
  });

  it("lets the newest viewer have it, like tmux", async () => {
    const f = fakes();
    const t = new Terminals(f.spawn);
    const a = viewer();
    const b = viewer();
    await t.attach("k", "term_a", { cols: 80, rows: 24 }, cmd, a.send, a.close);
    await t.attach("k", "term_b", { cols: 80, rows: 24 }, cmd, b.send, b.close);
    expect(a.closed).toEqual(["opened somewhere else"]);
    // the old one can't type into it any more
    t.write("term_a", Buffer.from("x"));
    expect(f.made[0].written).toEqual([]);
  });

  it("stops a shell nobody comes back to, and one whose pane was closed", async () => {
    const f = fakes();
    const t = new Terminals(f.spawn, 20);
    const a = viewer();
    await t.attach("one", "term_a", { cols: 80, rows: 24 }, cmd, a.send, a.close);
    t.detach("term_a");
    await new Promise((r) => setTimeout(r, 60));
    expect(f.made[0].killed).toBe(true);
    expect(t.count).toBe(0);
    const stopped: string[] = [];
    await t.attach("two", "term_b", { cols: 80, rows: 24 }, async () => ({ file: "tmux", args: [], stop: () => stopped.push("tmux") }), a.send, a.close);
    t.detach("term_b", true);
    expect(f.made[1].killed).toBe(true);
    expect(stopped).toEqual(["tmux"]);
  });

  it("tells the viewer when the shell exits", async () => {
    const f = fakes();
    const t = new Terminals(f.spawn);
    const a = viewer();
    await t.attach("k", "term_a", { cols: 80, rows: 24 }, cmd, a.send, a.close);
    f.made[0].exit(0);
    expect(a.closed).toEqual(["ok"]);
    expect(t.count).toBe(0);
  });

  it("keeps only the recent screen", async () => {
    const f = fakes();
    const t = new Terminals(f.spawn);
    const a = viewer();
    await t.attach("k", "term_a", { cols: 80, rows: 24 }, cmd, a.send, a.close);
    for (let i = 0; i < 400; i++) f.made[0].print(`${i}`.padEnd(1024, "."));
    t.detach("term_a");
    const b = viewer();
    (await t.attach("k", "term_b", { cols: 80, rows: 24 }, cmd, b.send, b.close)).replay();
    expect(b.out.length).toBeLessThanOrEqual(256 * 1024);
    expect(b.out.startsWith("0.")).toBe(false);
    expect(b.out).toContain("399.");
  });

  it("closes only the shells it's told to", async () => {
    const f = fakes();
    const t = new Terminals(f.spawn);
    const a = viewer();
    await t.attach("vm:x:main", "term_a", { cols: 80, rows: 24 }, cmd, a.send, a.close);
    await t.attach("dev:y:main", "term_b", { cols: 80, rows: 24 }, cmd, viewer().send, () => {});
    t.killAll("vm:x:");
    expect(a.closed).toEqual(["the terminal was closed"]);
    expect(t.count).toBe(1);
  });
});

describe("which shell opens", () => {
  it("names sessions safely", () => {
    expect(sessionName("My Pane; rm -rf /")).toBe("my-pane-rm-rf");
    expect(sessionName("")).toBe("main");
  });

  it("is PowerShell on Windows", () => {
    expect(deviceShell("main", { platform: "win32", env: {}, has: () => false }).file).toBe("powershell.exe");
  });

  // it looks whether the person's shell is really there, and Windows has no /bin/sh
  it.skipIf(process.platform === "win32")("uses tmux on the device when it's there, otherwise the person's shell", () => {
    const env = { SHELL: "/bin/sh" };
    const end = (name: string) => [";", "set-option", "-t", name, "status", "off", ";", "set-option", "-t", name, "remain-on-exit", "off"];
    expect(deviceShell("main", { platform: "linux", env, has: () => true, socket: "bubble-ai-x" })).toMatchObject({ file: "tmux", args: ["-L", "bubble-ai-x", "new-session", "-A", "-s", "bubble-main", ...end("bubble-main")] });
    expect(deviceShell("main", { platform: "linux", env, has: () => false })).toMatchObject({ file: "/bin/sh", args: ["-l"] });
    // an AI app's setup screen on a person's computer: that app and nothing after it, and no tmux, whose own keys open a shell
    for (const has of [() => true, () => false]) expect(deviceShell("codex-settings", { platform: "linux", env, has, launch: "codex", only: true })).toMatchObject({ file: "/bin/sh", args: ["-lc", "codex"] });
    expect(deviceShell("codex-settings", { platform: "win32", env, has: () => false, launch: "codex", only: true }).args).toEqual(["-NoLogo", "-Command", "codex"]);
    // an agent's CLI in the pane, through a login shell so it's on PATH, then a shell when it quits
    expect(deviceShell("codex-1", { platform: "linux", env, has: () => true, launch: "codex" }).args).toEqual(["-L", "bubble-ai", "new-session", "-A", "-s", "bubble-codex-1", "'/bin/sh' -lc 'codex; exec '\\''/bin/sh'\\'' -l'", ...end("bubble-codex-1")]);
    expect(deviceShell("codex-1", { platform: "linux", env, has: () => false, launch: "codex" })).toMatchObject({ file: "/bin/sh", args: ["-lc", "codex; exec '/bin/sh' -l"] });
  });

  it("keeps each install's shells on a tmux server of its own, never the person's default one", () => {
    expect(tmuxSocket("/home/a/.bubble-ai")).toMatch(/^bubble-ai-[0-9a-f]{10}$/);
    expect(tmuxSocket("/home/a/.bubble-ai")).toBe(tmuxSocket("/home/a/.bubble-ai/"));
    expect(tmuxSocket("/home/a/.bubble-ai")).not.toBe(tmuxSocket("/tmp/other-install"));
    const vm = vmShell({ bin: "docker", name: "wisp-c1", user: "wisp", home: "/home/wisp" }, "main");
    expect(vm.args.join(" ")).toContain("tmux -L bubble-ai new-session -A -s \"bubble-$1\"");
    expect(vm.args.join(" ")).not.toContain("wisp-$1");
  });

  it("opens a VM's shell as the agent's user, with a terminal", () => {
    const c = vmShell({ bin: "docker", name: "wisp-c1", user: "wisp", home: "/home/wisp" }, "main");
    expect(c.file).toBe("docker");
    expect(c.args.slice(0, 7)).toEqual(["exec", "-i", "-t", "-u", "wisp", "-w", "/home/wisp"]);
    // the session name goes in as an argument, never into the script
    expect(c.args.slice(-2)).toEqual(["main", ""]);
    expect(c.args.join(" ")).toContain("wisp-c1");
    // an agent's CLI goes in as an argument too
    expect(vmShell({ bin: "docker", name: "wisp-c1", user: "wisp", home: "/home/wisp" }, "codex-1", "codex").args.slice(-2)).toEqual(["codex-1", "codex"]);
  });
});

describe("taking an agent's keyboard", async () => {
  const { takeoverShell, TAKEOVER_HARNESSES } = await import("../src/terminals.ts");
  it("resumes the agent's own session, in its folder, with its sign-in", () => {
    expect(takeoverShell({ harness: "codex", sessionId: "s1", cwd: "/w", env: { CODEX_HOME: "/h" } })).toEqual({ file: "codex", args: ["resume", "s1"], cwd: "/w", env: { CODEX_HOME: "/h", TERM: "xterm-256color" } });
    expect(takeoverShell({ harness: "claude-code", sessionId: "s2", cwd: "/w", env: {} }).args).toEqual(["--resume", "s2"]);
    expect([...TAKEOVER_HARNESSES].sort()).toEqual(["claude-code", "codex"]);
    expect(() => takeoverShell({ harness: "hermes", sessionId: "s", cwd: "/w", env: {} })).toThrow(/Claude Code and Codex/);
  });
});
