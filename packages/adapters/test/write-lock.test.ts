import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bwrapArgs, lockCommand, macProfile, writeLockWorks } from "../src/write-lock.ts";

/** What Linux makes of these: the last mount over a path is the one that counts, and what's there comes from. */
const mount = (args: string[], at: string) => args.reduce((now, flag, i) => (/^--(ro-)?bind$/.test(flag) && (at + "/").startsWith(path.join(args[i + 2]!, "/")) ? [flag, args[i + 1]!] : now), ["", ""]);
const mounted = (args: string[], at: string) => mount(args, at)[0];

let dir: string;
beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lock-test-")));
  for (const d of ["own/bin", "person", "sockets"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.writeFileSync(path.join(dir, "secret"), "token");
  fs.symlinkSync(path.join(dir, "person"), path.join(dir, "own", "way-out"));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const to = () => ({ writable: [path.join(dir, "own")], keep: [path.join(dir, "own", "bin")], hidden: [path.join(dir, "secret")], sockets: [path.join(dir, "sockets")] });
const run = (script: string) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    const l = lockCommand(to(), "/bin/sh", ["-c", script, "sh", dir])!;
    execFile(l.command, l.args, { timeout: 20_000 }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, out: `${stdout}${stderr}` }));
  });

// only what stays in the scratch folder is tried for real; the rest of the profile is read
describe.skipIf(process.platform !== "darwin")("the write lock on a Mac", () => {
  it("works here, and holds a program to its folder", async () => {
    expect(await writeLockWorks()).toBe(true);
    expect((await run('echo hi > "$1/own/a" && cat "$1/own/a"')).out).toBe("hi\n");
    for (const out of ["person/a", "own/way-out/a", "own/bin/a", "sockets/a"]) expect((await run(`echo hi > "$1/${out}"`)).code, out).toBe(1);
    expect(fs.readdirSync(path.join(dir, "person"))).toEqual([]);
    // reading is open, but for what's hidden
    fs.writeFileSync(path.join(dir, "person", "note"), "theirs");
    expect((await run('cat "$1/person/note"')).out).toBe("theirs");
    expect((await run('cat "$1/secret"')).code).toBe(1);
    // what it starts is held too
    expect((await run('/bin/sh -c "echo hi > $1/person/b"')).code).toBe(1);
  });

  it("doesn't let a program put something else in the place of a folder it may change: the next lock would open that", async () => {
    const at = path.join(dir, "swap"), work = path.join(at, "work"), deep = path.join(work, "a", "b");
    for (const d of [deep, path.join(at, "theirs"), path.join(at, "free")]) fs.mkdirSync(d, { recursive: true });
    const held = (script: string) => new Promise<number>((resolve) => {
      const l = lockCommand({ writable: [work, deep, path.join(at, "free")] }, "/bin/sh", ["-c", script, "sh", at])!;
      execFile(l.command, l.args, (err) => resolve(err ? 1 : 0));
    });
    expect(await held('mv "$1/work" "$1/free/w" && ln -s "$1/theirs" "$1/work"')).toBe(1);
    // nor of one above it, where it may change that too
    expect(await held('mv "$1/work/a" "$1/free/a" && ln -s "$1/theirs" "$1/work/a"')).toBe(1);
    expect([work, path.dirname(deep), deep].map((d) => fs.lstatSync(d).isDirectory())).toEqual([true, true, true]);
    expect(await held('mkdir "$1/work/c" && echo x > "$1/work/c/x" && mv "$1/work/c" "$1/free/c" && rm -r "$1/free/c" && echo y > "$1/work/a/b/y"')).toBe(0);
  });

  it("doesn't let one bring another program's socket from a shared temp folder to where it may use sockets", async () => {
    const at = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "s-"))), temp = path.join(at, "t"), own = path.join(temp, "bbl-own"), other = path.join(temp, "bbl-other");
    for (const d of [own, other, path.join(temp, "tmux-501")]) fs.mkdirSync(d, { recursive: true });
    const servers = await Promise.all([path.join(temp, "x.sock"), path.join(temp, "tmux-501", "default"), path.join(other, "0"), path.join(own, "0")].map((p) => new Promise<net.Server>((resolve) => { const s = net.createServer((c) => c.end("reached")).listen(p, () => resolve(s)); })));
    const held = (script: string) => new Promise<string>((resolve) => {
      const l = lockCommand({ writable: [temp, own], shared: [temp], sockets: [own] }, "/bin/sh", ["-c", script, "sh", temp, process.execPath])!;
      execFile(l.command, l.args, (err, out) => resolve(err ? `${out}refused` : out));
    });
    const ask = (p: string) => `"$2" -e 'require("net").connect(process.argv[1]).on("error",()=>process.exit(1)).pipe(process.stdout)' "$1/${p}"`;
    try {
      expect(await held(ask("bbl-own/0"))).toBe("reached");
      for (const [from, then] of [["x.sock", "bbl-own/m"], ["tmux-501", "bbl-own/m/default"], ["tmux-501/default", "bbl-own/m"], ["bbl-other", "bbl-own/m/0"], ["bbl-other/0", "bbl-own/m"]]) expect(await held(`mv "$1/${from}" "$1/bbl-own/m" && ${ask(then!)}`), from).toBe("refused");
      expect(await held('echo x > "$1/bbl-other/planted"')).toBe("refused");
      // the temp folder is still one: files come and go, and so do folders in its own
      expect(await held('mkdir -p "$1/mine/a" && echo x > "$1/mine/a/x" && mv "$1/mine/a" "$1/mine/b" && rm -r "$1/mine/b" && echo y > "$1/y" && rm "$1/y" && mkdir "$1/bbl-own/d" && rm -r "$1/bbl-own/d" && echo fine')).toBe("fine\n");
    } finally {
      for (const s of servers) s.close();
      fs.rmSync(at, { recursive: true, force: true });
    }
  });

  it("lets an app save its place in its own folder, and nothing a later run would load there", async () => {
    const app = path.join(dir, "app.d (1)");
    for (const d of ["sessions", "skills"]) fs.mkdirSync(path.join(app, d), { recursive: true });
    fs.mkdirSync(path.join(dir, "elsewhere"));
    fs.writeFileSync(path.join(app, "config.yaml"), "theirs");
    fs.symlinkSync(path.join(dir, "elsewhere"), path.join(app, "linked"));
    const open = path.join(dir, "open");
    const held = { writable: [open], parts: [{ dir: app, names: ["state.db*", "sessions", ".*_cache_*.tmp"] }] };
    const tries = (script: string) => new Promise<boolean>((resolve) => {
      const l = lockCommand(held, "/bin/sh", ["-c", `cd "$1" && ${script}`, "sh", app])!;
      execFile(l.command, l.args, { timeout: 20_000 }, (err) => resolve(!err));
    });
    for (const ok of ["echo hi > state.db", "echo hi > state.db-wal && rm state.db-wal", "echo hi > sessions/a", "echo hi > .models_cache_x1.tmp", "test -w ."]) expect(await tries(ok), ok).toBe(true);
    for (const no of [
      "echo hi > config.yaml", "echo hi > CONFIG.yaml", "rm config.yaml", "echo hi > new.yaml", "mkdir plugins", "echo hi > skills/a", "echo hi > my-state.db", "echo hi > sessions-2",
      "echo hi > sessions/new && mv sessions/new config.yaml", "rm linked", "echo hi > linked/a", 'mv "$1" "$1-old"', `mv "$1" "${open}/moved"`, "mv skills sessions/skills",
      // another name for the same file
      "ln config.yaml sessions/link && echo hi >> sessions/link", "ln -s ../config.yaml sessions/soft && echo hi >> sessions/soft",
      // a link a later run would write through: left there, brought in, or inside a folder that takes the place of one
      `ln -s "${dir}/person/rc" sessions/soft`, `ln -s "${dir}/person/rc" "${open}/l" && mv "${open}/l" sessions/log`, `mkdir "${open}/d" && ln -s "${dir}/person/rc" "${open}/d/log" && mv "${open}/d" sessions/d`,
      `mv sessions "${open}/s" && mkdir "${open}/n" && ln -s "${dir}/person/rc" "${open}/n/a" && mv "${open}/n" sessions`,
    ]) expect(await tries(no), no).toBe(false);
    expect(fs.readFileSync(path.join(app, "config.yaml"), "utf8")).toBe("theirs");
  });

  it("keeps a setting that is a link, or isn't there yet, from being put in its place", async () => {
    fs.writeFileSync(path.join(dir, "person", "settings"), "theirs");
    fs.symlinkSync(path.join(dir, "person", "settings"), path.join(dir, "own", "settings.json"));
    const l = (script: string) => new Promise<boolean>((resolve) => {
      const c = lockCommand({ writable: [path.join(dir, "own")], keep: ["settings.json", "mcp.json"].map((n) => path.join(dir, "own", n)) }, "/bin/sh", ["-c", `cd "$1/own" && ${script}`, "sh", dir])!;
      execFile(c.command, c.args, { timeout: 20_000 }, (err) => resolve(!err));
    });
    for (const no of ["rm settings.json", "echo hi > settings.json", "echo hi > mcp.json", "echo hi > MCP.json"]) expect(await l(no), no).toBe(false);
    expect(await l("echo hi > mcp.json.log")).toBe(true);
    // its own folder holds no links to write through later
    const own = path.join(dir, "own"), c = lockCommand({ writable: [own], noLinks: [own] }, "/bin/sh", ["-c", `cd "$1/own" && mkdir -p tmp && echo hi > tmp/a && ! ln -s "$1/person/rc" tmp/log`, "sh", dir])!;
    expect(await new Promise<boolean>((resolve) => execFile(c.command, c.args, { timeout: 20_000 }, (err) => resolve(!err)))).toBe(true);
  });
});

// GitHub's Linux machines have bubblewrap; one without it can't hold anything
describe.skipIf(process.platform !== "linux" || !(await writeLockWorks()))("the write lock on Linux", () => {
  it("holds a program to its folder, with a scratch folder of its own and nobody else's sockets", async () => {
    // not in a temp folder: that's the one the program doesn't see
    const home = fs.realpathSync(fs.mkdtempSync(path.join(fileURLToPath(new URL("../../../node_modules/", import.meta.url)), ".lock-test-")));
    const tools = fs.mkdtempSync(path.join(os.tmpdir(), "bbl-")), shared = fs.mkdtempSync(path.join(os.tmpdir(), "theirs-"));
    for (const d of [path.join(tools, "t"), path.join(home, "own"), path.join(home, "person")]) fs.mkdirSync(d);
    const servers = await Promise.all([path.join(tools, "0"), path.join(shared, "s"), path.join(home, "own", "s"), path.join(home, "person", "s")].map((at) => new Promise<net.Server>((ok) => {
      const s = net.createServer((c) => c.end("answers")).listen(at, () => ok(s));
    })));
    const held = (command: string, ...args: string[]) => new Promise<string>((ok) => {
      const l = lockCommand({ writable: [path.join(home, "own"), tools], temp: path.join(tools, "t"), sockets: [tools] }, command, args)!;
      execFile(l.command, l.args, { timeout: 20_000 }, (err, out, wrong) => ok(err ? `no: ${wrong}` : `yes: ${out}`));
    });
    const write = (at: string) => held("/bin/sh", "-c", 'echo x > "$1"', "sh", at);
    const ask = (at: string) => held(process.execPath, "-e", 'require("net").connect(process.argv[1]).on("error",()=>process.exit(1)).pipe(process.stdout)', at);
    try {
      for (const at of [path.join(home, "own", "a"), path.join(tools, "t", "a"), "/tmp/bubble-lock-a"]) expect(await write(at), at).toMatch(/^yes/);
      expect(fs.readdirSync(path.join(tools, "t"))).toEqual(expect.arrayContaining(["a", "bubble-lock-a"]));
      expect(fs.existsSync("/tmp/bubble-lock-a")).toBe(false);
      for (const at of [path.join(home, "person", "a"), path.join(shared, "a")]) expect(await write(at), at).toMatch(/^no/);
      expect(await ask(path.join(tools, "0"))).toBe("yes: answers");
      for (const at of [path.join(shared, "s"), path.join(home, "own", "s"), path.join(home, "person", "s")]) expect(await ask(at), at).toMatch(/^no/);
    } finally {
      for (const s of servers) s.close();
      for (const d of [home, tools, shared]) fs.rmSync(d, { recursive: true, force: true });
    }
  }, 60_000);
});

// the rules for a Mac and Linux, worked out for real folders: Windows has no such paths
const windows = process.platform === "win32";
describe("what the lock leaves out", () => {
  it.skipIf(windows)("a Mac's: everything not listed is refused, and nothing listed opens or drives apps, starts jobs or reaches Docker", () => {
    const p = macProfile(to());
    expect(p.split("\n")[1]).toBe("(deny default)");
    expect(p).not.toMatch(/appleevent|job-creation|lsopen|launchservices|coreservices|smd|no-sandbox|allow default|docker/i);
    // local sockets: only the run's own folder and looking names up
    expect(p.match(/network-outbound[^\n]*/g)).toEqual([
      'network-outbound (remote ip) (literal "/private/var/run/mDNSResponder"))',
      `network-outbound network-inbound network-bind (subpath "${path.join(dir, "sockets")}"))`,
    ]);
    // what it may not do comes after what it may: the last rule wins
    expect(p.indexOf("(deny file-write*")).toBeGreaterThan(p.indexOf(`(allow file-write* (subpath "${path.join(dir, "own")}")`));
  });

  it("a folder's name can't add rules of its own", () => {
    expect(macProfile({ writable: ['/tmp/a") (allow file-write* (subpath "/'] })).toContain('a\\") (allow file-write* (subpath \\""))');
  });

  it.skipIf(windows)("Linux's: read-only but for its folders, with other programs' sockets gone", () => {
    const own = path.join(dir, "own");
    const args = bwrapArgs(to(), (p) => (p === "/run" || p.startsWith(dir) ? (p.endsWith("secret") ? "file" : "dir") : null)).join(" ");
    expect(args).toMatch(/--ro-bind \/ \/ .*--tmpfs \/run/);
    expect(args.indexOf(`--bind ${own} ${own}`)).toBeLessThan(args.indexOf(`--ro-bind ${own}/bin ${own}/bin`));
    expect(args).toContain(`--ro-bind /dev/null ${dir}/secret`);
    expect(args.endsWith(" --")).toBe(true);
  });

  it("Linux's: its scratch folder can be changed, though its sockets are in there too", () => {
    const tools = path.join(dir, "tools"), other = path.join(dir, "sockets");
    const args = bwrapArgs({ writable: [tools], sockets: [tools, other] }, () => "dir");
    expect(mounted(args, path.join(tools, "t", "x"))).toBe("--bind");
    expect(mounted(args, path.join(other, "x"))).toBe("--ro-bind");
    // and when the folder it may change is around the sockets, or in with them
    expect(mounted(bwrapArgs({ writable: [dir], sockets: [tools] }, () => "dir"), path.join(tools, "x"))).toBe("--bind");
    expect(mounted(bwrapArgs({ writable: [path.join(tools, "t")], sockets: [tools] }, () => "dir"), path.join(tools, "t", "x"))).toBe("--bind");
  });

  it.skipIf(windows)("Linux's: the shared temp folders are its own scratch folder, with only what it needs from them", () => {
    const own = path.join(dir, "own"), scratch = "/tmp/bbl-1/t";
    const args = bwrapArgs({ writable: ["/tmp/bbl-1", "/tmp/project", own], temp: scratch, shown: ["/tmp/.mount_Bubble", "/tmp", "/usr/bin/node"], sockets: ["/tmp/bbl-1"] }, () => "dir", undefined, () => []);
    // a Mac's /tmp is a link, so by the end of the path
    const from = (at: string) => mount(args, fs.realpathSync("/tmp") + at);
    // the person's tmux, their desktop, another app's socket: started before or after, none are there
    for (const theirs of ["/tmux-501/default", "/.X11-unix/X0", "/new"]) expect(from(theirs), theirs).toEqual(["--bind", expect.stringMatching(/\/bbl-1\/t$/)]);
    expect(from("/bbl-1/0")).toEqual(["--bind", expect.stringMatching(/\/bbl-1$/)]);
    expect(from("/project/x")).toEqual(["--bind", expect.stringMatching(/\/project$/)]);
    // the app itself, when it runs from there (an AppImage does), to read
    expect(from("/.mount_Bubble/node")).toEqual(["--ro-bind", expect.stringMatching(/\/\.mount_Bubble$/)]);
    expect(args.join(" ")).not.toContain("/usr/bin/node");
  });

  it.skipIf(windows)("Linux's: other programs' sockets elsewhere are covered, even in a folder it may change", () => {
    const own = path.join(dir, "own"), theirs = [path.join(own, "tmux.sock"), "/srv/person/docker.sock"]; // not in /tmp, where the test's own folder is on Linux: the app sees none of that one
    const args = bwrapArgs({ writable: [own], temp: "/tmp/bbl-1/t", sockets: [path.join(dir, "sockets")] }, () => "dir", undefined, () => [...theirs, path.join(dir, "sockets", "0"), "/run/docker.sock", "/tmp/tmux-501/default", "/var/lib/sss/pipes/nss"]);
    for (const p of theirs) expect(mount(args, p), p).toEqual(["--ro-bind", "/dev/null"]);
    // its own tools', what's gone already, and looking names up
    expect(args.filter((a) => a === "/dev/null")).toHaveLength(theirs.length);
    // but one in a folder the person named is back with that folder, even all of it
    for (const named of ["/tmp/project", "/tmp", "/"]) expect(mount(bwrapArgs({ writable: [named], temp: "/tmp/bbl-1/t" }, () => "dir", undefined, () => ["/tmp/project/s"]), fs.realpathSync("/tmp") + "/project/s"), named).toEqual(["--ro-bind", "/dev/null"]);
  });

  it.skipIf(windows)("Linux's, for an app's own folder: open, but for what's there and isn't its to change", () => {
    const app = path.join(dir, "linux-app");
    const args = bwrapArgs({ writable: [], parts: [{ dir: app, names: ["state.db*", "sessions"] }] }, (p) => (p.startsWith(app) ? "dir" : null), () => ["state.db", "state.db-wal", "sessions", "config.yaml", "skills"]).join(" ");
    expect(args).toContain(`--bind ${app} ${app}`);
    expect(args.match(/--ro-bind \S+\/linux-app\/\S+/g)).toEqual([`--ro-bind ${app}/config.yaml`, `--ro-bind ${app}/skills`]);
  });

  it("Windows has none", () => {
    expect(lockCommand({ writable: [] }, "x", [], "win32")).toBeNull();
  });
});
