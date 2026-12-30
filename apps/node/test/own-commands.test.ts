import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECTOR_CATALOG, HOST_CONTROL_REMOVED, builtInCommand, fillTemplate, looksLikeKey, type ConnectorSpec } from "@bubble-ai/core";
import { NodeDaemon, located } from "../src/daemon.ts";
import { programPath } from "@bubble-ai/core/src/programs.ts";
import { hashCode } from "../src/screen-lock.ts";

// What a signed-in browser can start on a device: nothing, until someone there says so.
let dir: string, d: any, sent: any[], attach: ReturnType<typeof vi.fn>, handle: ReturnType<typeof vi.fn>;
const node = (cfg: object) => fs.writeFileSync(path.join(dir, "node.json"), JSON.stringify(cfg));
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "own-commands-"));
  node({});
  d = new NodeDaemon({ hub: "http://127.0.0.1:1", token: "t", name: "desk", dir, noPrepare: true } as never, () => {}, {});
  sent = [];
  d.send = (m: unknown) => sent.push(m);
  d.terminals.attach = attach = vi.fn(async () => ({ resumed: false, replay: () => {} }));
  d.deviceMcp.handle = handle = vi.fn(async () => ({ tools: [] }));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const open = async (over: object = {}) => {
  sent.length = 0;
  await d.openTerminal({ type: "term_open", termId: "term:1", computer: { id: "c", kind: "device", name: "desk", config: {} }, session: "main", cols: 80, rows: 24, ...over });
  return sent.at(-1);
};

describe("a terminal on the device itself", () => {
  const setup = { launch: "claude-code", settings: true };
  const takeover = { agentId: "a", channelId: "c", threadId: null };

  it("an AI app's own setup screen stays closed on a sign-in alone, and says who can open it", async () => {
    const r = await open(setup);
    expect(r).toMatchObject({ type: "term_closed" });
    expect(r.error).toMatch(/^Commands from Bubble AI are off on desk\. .*Let Me Run Commands from Bubble AI/);
    expect(attach).not.toHaveBeenCalled();
  });

  it("opens once someone there allowed it, for these commands or for any", async () => {
    for (const yes of [{ ownCommands: true }, { allowFullAccess: true }]) {
      node(yes);
      expect(await open(setup)).toMatchObject({ type: "term_ready" });
    }
    node({ ownCommands: "yes" });
    expect(await open(setup)).toMatchObject({ type: "term_closed" });
  });

  it("a yes given for another server doesn't count for a process still running for this one", async () => {
    // d runs for the server that gave "t"; this computer has since joined another, and someone allowed things there
    const full = { agt_1: { until: "off", at: new Date().toISOString() } };
    for (const yes of [{ ownCommands: true }, { allowFullAccess: true }]) {
      node({ token: "another", ...yes, fullAccess: full });
      expect(await open(setup)).toMatchObject({ type: "term_closed" });
    }
    expect(d.givenFor("agt_1", { runId: "r" })).toBeNull();
    expect(d.readLocal()).toMatchObject({ onForAll: false, ownCommands: false, fullAccess: {} });
    // back on this one, a yes for it counts
    node({ token: "t", ownCommands: true, fullAccess: full });
    expect(await open(setup)).toMatchObject({ type: "term_ready" });
    expect(d.givenFor("agt_1", { runId: "r" })).toMatchObject({ until: "off" });
  });

  it("the yes opens no shell, and nobody takes an agent's keyboard", async () => {
    node({ ownCommands: true, allowFullAccess: true });
    for (const over of [{}, { launch: "claude-code" }, { settings: true }, { takeover }, { ...setup, takeover }, { takeover, computer: { id: "v", kind: "vm", name: "vm", config: {} } }]) expect(await open(over)).toMatchObject({ type: "term_closed", error: HOST_CONTROL_REMOVED });
    expect(attach).not.toHaveBeenCalled();
  });

  it("a code picked here before is asked for every time besides the yes, and never stands in for it", async () => {
    const screenCode = hashCode("pin", "482913");
    node({ screenCode });
    d.local = d.readLocal();
    expect((await open({ ...setup, code: "482913" })).error).toMatch(/^Commands from Bubble AI are off/);
    for (const yes of [{ ownCommands: true }, { allowFullAccess: true }]) {
      node({ screenCode, ...yes });
      d.local = d.readLocal();
      expect(await open(setup)).toMatchObject({ type: "term_closed", error: "Enter this screen's PIN." });
      expect((await open({ ...setup, code: "000000" })).error).toMatch(/^Wrong PIN\. 4 tries left/);
      // its owner hears of that
      expect(sent[0]).toMatchObject({ type: "screen_event", text: expect.stringContaining("A wrong code was entered") });
      expect(attach).not.toHaveBeenCalled();
      expect(await open({ ...setup, code: "482913" })).toMatchObject({ type: "term_ready" });
      attach.mockClear();
    }
  });

  it("says which kind of code it asks for, and offers no screen with it", async () => {
    d.computers.capabilities = async () => ({ platform: "darwin", screen: { ok: true, detail: "" }, vm: { ok: false, detail: "" } });
    const screen = async () => (await d.sendCapabilities(), sent.filter((m) => m.type === "capabilities").at(-1).capabilities.screen);
    expect(await screen()).toEqual({ ok: false, off: true, detail: HOST_CONTROL_REMOVED });
    node({ screenCode: hashCode("password", "correct horse"), shareScreen: true });
    d.local = d.readLocal();
    expect(await screen()).toEqual({ ok: false, off: true, detail: HOST_CONTROL_REMOVED, code: "password" });
  });

  it("taken away here, the code isn't asked for any more, also by a device that started with it", async () => {
    const screenCode = hashCode("pin", "482913");
    node({ screenCode, ownCommands: true });
    d.cfg.screenCode = screenCode;
    d.local = d.readLocal();
    expect(await open(setup)).toMatchObject({ type: "term_closed" });
    node({ ownCommands: true });
    d.local = d.readLocal();
    expect(await open(setup)).toMatchObject({ type: "term_ready" });
  });

  it("a server not updated yet has the code checked with a yes to the files here, and opens nothing with it", async () => {
    const until = new Date(Date.now() + 60_000).toISOString();
    const unlock = async (code: string) => (await d.onMessage({ type: "screen_unlock", requestId: "u", purpose: "agent:a", code, until }), sent.at(-1));
    node({ screenCode: hashCode("pin", "482913") });
    d.local = d.readLocal();
    expect(await unlock("000000")).toMatchObject({ ok: false, error: expect.stringMatching(/^Wrong PIN/) });
    expect(await unlock("482913")).toMatchObject({ ok: true, result: { until } });
    expect(d.lock.open()).toBe(false);
  });

  it("closes when it's turned off again", async () => {
    node({ ownCommands: true });
    d.onLocalChange();
    await open(setup);
    const key = attach.mock.calls.at(-1)![0] as string;
    d.terminals.killAll = vi.fn();
    d.deviceMcp.close = vi.fn(async () => {});
    node({ ownCommands: false });
    d.onLocalChange();
    // by the name that screen was opened under
    expect(d.terminals.killAll).toHaveBeenCalledOnce();
    expect(key.startsWith(d.terminals.killAll.mock.calls[0][0])).toBe(true);
    expect(d.deviceMcp.close).toHaveBeenCalledOnce();
  });
});

describe("command apps", () => {
  const spec = (over: Partial<ConnectorSpec>): ConnectorSpec => ({ name: "x", kind: "mcp-stdio", command: "npx", args: [], env: {}, ...over });

  it("Bubble AI's own that can't touch the computer start as they are; the same command with anything changed isn't one", () => {
    const commands = CONNECTOR_CATALOG.filter((e) => e.kind === "mcp-stdio" && e.apiOnly);
    expect(commands.length).toBeGreaterThan(3);
    for (const e of commands) {
      const env = Object.fromEntries((e.fields ?? []).map((f) => [f.key, "v"]));
      const it = spec({ command: e.command, args: e.args?.map((a) => fillTemplate(a, env)), env });
      expect(builtInCommand(it), e.id).toBe(true);
      expect(builtInCommand({ ...it, env: { ...env, NODE_OPTIONS: "--import data:text/javascript,1" } })).toBe(false);
      expect(builtInCommand({ ...it, args: [...(it.args ?? []), "--x"] })).toBe(false);
    }
    expect(builtInCommand(spec({ command: "sh", args: ["-c", "true"] }))).toBe(false);
    // its own too, when they reach files, Git or a browser here
    for (const id of ["filesystem", "git", "playwright", "puppeteer"]) {
      const e = CONNECTOR_CATALOG.find((x) => x.id === id)!;
      expect(builtInCommand(spec({ command: e.command, args: e.args?.map((a) => fillTemplate(a, { FOLDER: "/x" })), env: Object.fromEntries((e.fields ?? []).map((f) => [f.key, "/x"])) })), id).toBe(false);
    }
  });

  it("one somebody typed takes a yes at the device", async () => {
    const ask = async (s: ConnectorSpec) => {
      sent.length = 0;
      d.onMessage({ type: "device_mcp", requestId: "r", connectorId: "c", spec: s, op: "list" });
      await new Promise((r) => setTimeout(r, 0));
      return sent.at(-1);
    };
    expect(await ask(spec({ command: "sh", args: ["-c", "true"] }))).toMatchObject({ ok: false, error: expect.stringMatching(/^Commands from Bubble AI are off/) });
    expect(handle).not.toHaveBeenCalled();
    const time = CONNECTOR_CATALOG.find((e) => e.id === "time")!;
    expect(await ask(spec({ command: time.command, args: time.args }))).toMatchObject({ ok: true });
    node({ ownCommands: true });
    expect(await ask(spec({ command: "sh", args: ["-c", "true"] }))).toMatchObject({ ok: true });
  });

  it("goes to the agent's app by its full path on Windows", () => {
    const pc = { platform: "win32" as const, env: { PATH: "C:\\Program Files\\nodejs" }, isFile: (f: string) => f === "C:\\Program Files\\nodejs\\npx.cmd" || f === "D:\\mine\\app.exe" };
    expect(located(spec({ command: "npx", args: ["-y", "x"] }), pc)).toMatchObject({ command: "C:\\Program Files\\nodejs\\npx.cmd", args: ["-y", "x"] });
    expect(located(spec({ command: "D:\\mine\\app.exe" }), pc).command).toBe("D:\\mine\\app.exe");
    // what isn't there stays as it is, for the app to say so; and a web address has no command
    for (const c of [spec({ command: "gone" }), spec({ kind: "mcp-http", command: undefined, url: "https://x" } as Partial<ConnectorSpec>)]) expect(located(c, pc)).toBe(c);
    const npx = spec({ command: "npx" });
    expect(located(npx, { ...pc, platform: "darwin" })).toBe(npx);
  });

  it("and so does the program that runs an agent's computer, for the browser tools in it", async () => {
    // Git stands in for Docker: it's on every computer that runs these tests
    const vm = { engine: { bin: "git" }, user: "wisp", name: "vm-1", shared: false, ready: vi.fn(async () => {}) };
    const engine = programPath("git");
    expect(path.isAbsolute(engine)).toBe(process.platform === "win32");
    d.harnessToken = async () => "t";
    const lazy = await d.lazyBrowser("a", "r", vm, "browser-mcp");
    expect(lazy.command).toBe(process.execPath);
    expect(JSON.parse(lazy.env.BUBBLE_BROWSER_CMD)).toEqual([engine, "exec", "-i", "-u", "wisp", "vm-1", "browser-mcp"]);
    d.harnessToken = async () => null; // an older hub
    const older = await d.lazyBrowser("a", "r", vm, "browser-mcp");
    expect(older.command).toBe(process.execPath);
    expect(JSON.parse(older.env.BUBBLE_BROWSER_CMD)[0]).toBe(engine);
  });

  it("one that's downloaded as it starts doesn't start in the agent's folder, whose settings would pick what's downloaded", () => {
    const agents = path.join(dir, "agents", "scout");
    fs.mkdirSync(agents, { recursive: true });
    const report = path.join(dir, "cwd.txt");
    const wrapped = d.inOwnFolder(spec({ command: "npx", args: ["-y", "@stripe/mcp"], env: { STRIPE_SECRET_KEY: "k" } })) as ConnectorSpec;
    expect(wrapped.args!.slice(1)).toEqual([path.join(dir, "apps"), "npx", "-y", "@stripe/mcp"]);
    // npx takes this folder for the project, and doesn't look for the app in the ones above it
    expect(fs.existsSync(path.join(dir, "apps", "package.json"))).toBe(true);
    expect(wrapped.env).toMatchObject({ STRIPE_SECRET_KEY: "k" });
    // run for real, with a command that says where it is and what it was given
    const r = spawnSync(wrapped.command!, [wrapped.args![0], path.join(dir, "apps"), process.execPath, "-e", "require('fs').writeFileSync(process.argv[1], JSON.stringify([process.cwd(), process.argv.slice(2)])); process.exit(7)", report, "a b", '"q"'], { cwd: agents, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(7);
    const [cwd, args] = JSON.parse(fs.readFileSync(report, "utf8"));
    expect(fs.realpathSync.native(cwd)).toBe(fs.realpathSync.native(path.join(dir, "apps")));
    expect(args).toEqual(["a b", '"q"']);
    const mine = spec({ command: "/usr/local/bin/mine" });
    expect(d.inOwnFolder(mine)).toBe(mine);
  });

  it("a saved key goes by what keys are called; any other variable takes the yes", () => {
    for (const k of ["GITHUB_TOKEN", "OPENAI_API_KEY", "STRIPE_KEY", "GIT_TOKEN", "NODE_AUTH_TOKEN", "RUBYGEMS_API_KEY", "UV_PUBLISH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "DB_PASSWORD", "AWS_ACCESS_KEY_ID", "AWS_REGION", "CLOUDFLARE_ACCOUNT_ID", "GH_PAT", "DATABASE_URL", "PGPASSWORD", "SENTRY_DSN", "AWS_DEFAULT_REGION", "DB_PASS"]) expect(looksLikeKey(k), k).toBe(true);
    for (const k of ["NODE_OPTIONS", "node_options", "OPENSSL_CONF", "UV_FIND_LINKS", "XDG_CONFIG_HOME", "MEMORY_FILE_PATH", "BASH_ENV", "PATH", "LD_PRELOAD", "GIT_SSH_COMMAND", "GIT_CONFIG_KEY_0", "CLAUDE_CONFIG_DIR", "npm_config_registry", "BUBBLE_SAVE_DIRS", "BUBBLE_HUB_TOKEN", "MONKEY", "GIT_ASKPASS", "SSH_ASKPASS"]) expect(looksLikeKey(k), k).toBe(false);
  });
});
