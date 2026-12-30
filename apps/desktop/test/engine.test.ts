import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const engine = createRequire(import.meta.url)("../src/engine.cjs");

const refused = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

describe("this computer's settings", () => {
  it("full access ends with the device it was allowed for: another token, or none, drops it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "engine-node-"));
    const before = process.env.BUBBLE_NODE_DIR;
    process.env.BUBBLE_NODE_DIR = dir;
    const file = fileURLToPath(new URL("../src/engine.cjs", import.meta.url));
    const module = { exports: {} as any };
    try {
      runInNewContext(readFileSync(file, "utf8"), { module, exports: module.exports, require: createRequire(file), __dirname: path.dirname(file), process, URL, AbortSignal, setTimeout, clearTimeout, setInterval, clearInterval, fetch, Buffer });
      const { writeNodeConfig, readNodeConfig } = module.exports;
      writeNodeConfig({ token: "a", shareScreen: true });
      writeNodeConfig({ allowFullAccess: true });
      expect(writeNodeConfig({ token: "a", paused: true }).allowFullAccess).toBe(true);
      for (const token of ["b", undefined]) {
        writeNodeConfig({ allowFullAccess: true, ownCommands: true });
        writeNodeConfig({ token });
        expect(readNodeConfig()).not.toHaveProperty("allowFullAccess");
        expect(readNodeConfig()).not.toHaveProperty("ownCommands");
      }
      expect(readNodeConfig()).toMatchObject({ shareScreen: true, paused: true });
    } finally {
      if (before === undefined) delete process.env.BUBBLE_NODE_DIR;
      else process.env.BUBBLE_NODE_DIR = before;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("this computer's sign-in on each server", () => {
  /** The engine reading a node.json of its own. */
  function settings() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "engine-servers-"));
    const file = fileURLToPath(new URL("../src/engine.cjs", import.meta.url));
    const module = { exports: {} as any };
    runInNewContext(readFileSync(file, "utf8"), { module, exports: module.exports, require: createRequire(file), __dirname: path.dirname(file), process: { ...process, env: { ...process.env, BUBBLE_NODE_DIR: dir } }, URL, AbortSignal, setTimeout, clearTimeout, setInterval, clearInterval, fetch, Buffer });
    return { ...module.exports, file: path.join(dir, "node.json") };
  }
  /** Servers that answer the challenge only for the sign-ins they know (apps/hub/src/join.ts); `shop`: their computers in a second workspace. */
  function servers(known: Record<string, Record<string, string>>, shop: string[] = [], old = false) {
    const asked: string[] = [];
    const fetchImpl = async (url: URL, init: RequestInit) => {
      asked.push(`${url.origin} ${JSON.stringify(init.headers)} ${init.body}`);
      const { nodeId, nonce, beside } = JSON.parse(String(init.body));
      const token = beside && !old && shop.includes(beside) !== shop.includes(nodeId) ? undefined : known[url.origin]?.[nodeId];
      const hash = token && crypto.createHash("sha256").update(token).digest("hex");
      return json({ macs: hash ? [crypto.createHmac("sha256", hash).update(`wisp-relocate:${nonce}`).digest("hex")] : [], ...(beside && !old ? { beside } : {}) });
    };
    return { asked, options: { fetchImpl } };
  }
  const here = { hub: "http://localhost:4747", token: "token-here", nodeId: "mac-here", name: "Mac" };
  const there = { hub: "https://bubble.example.com", token: "token-there", nodeId: "mac-there", name: "Mac", hubId: "hub-there" };

  it("is the same computer again on each server it goes back to, and never sends a token to ask", async () => {
    const e = settings();
    const s = servers({ "http://127.0.0.1:4747": { "mac-here": "token-here" }, [there.hub]: { "mac-there": "token-there" } });
    e.writeNodeConfig({ ...here, shareFiles: false });
    e.writeNodeConfig(there);
    expect(e.readNodeConfig().servers).toEqual([here]);
    expect(await e.restoreSignIn("http://127.0.0.1:4747", s.options)).toMatchObject({ token: "token-here", nodeId: "mac-here", shareFiles: false });
    expect(e.readNodeConfig()).not.toHaveProperty("hubId");
    expect(e.readNodeConfig().servers).toEqual([there]);
    expect(await e.restoreSignIn(there.hub, s.options)).toMatchObject(there);
    expect(e.readNodeConfig().servers).toMatchObject([{ token: "token-here" }]);
    expect(s.asked.join()).not.toMatch(/token-/);
    // each server was asked about its own computer only
    expect(s.asked.map((line) => [line.split(" ")[0], line.match(/mac-\w+/)![0]])).toEqual([["http://127.0.0.1:4747", "mac-here"], [there.hub, "mac-there"]]);
    if (process.platform !== "win32") expect(fs.statSync(e.file).mode & 0o777).toBe(0o600);
  });

  it("takes a new yes for everything that was allowed, on this server or the other", async () => {
    const e = settings();
    const s = servers({ [here.hub]: { "mac-here": "token-here" } });
    const allowed = { allowFullAccess: true, ownCommands: true, fullAccess: { agt_1: { until: "off" } } };
    e.writeNodeConfig(here);
    e.writeNodeConfig(allowed);
    e.writeNodeConfig(there);
    e.writeNodeConfig(allowed);
    const back = await e.restoreSignIn(here.hub, s.options);
    for (const key of Object.keys(allowed)) expect(back).not.toHaveProperty(key);
    expect(JSON.stringify(back.servers)).not.toMatch(/allow|ownCommands|fullAccess/);
  });

  it("is added anew where it was forgotten, or where another server has taken the address", async () => {
    const e = settings();
    e.writeNodeConfig(here);
    e.writeNodeConfig(there);
    const before = fs.readFileSync(e.file, "utf8");
    expect(await e.restoreSignIn(here.hub, servers({}).options)).toBeNull();
    expect(await e.restoreSignIn("https://never.example.com", servers({}).options)).toBeNull();
    expect(fs.readFileSync(e.file, "utf8")).toBe(before);
    e.writeNodeConfig({ hub: here.hub, token: "new", nodeId: "mac-new", name: "Mac" });
    expect(e.readNodeConfig()).not.toHaveProperty("hubId");
  });

  it("keeps the sign-in another server at the same address turned down, or was joined over", async () => {
    const e = settings();
    e.writeNodeConfig(here);
    // a different server answers there and turns it down, then this computer is added to that one
    e.writeNodeConfig({ token: undefined }, { keep: true });
    expect(e.readNodeConfig()).not.toHaveProperty("token");
    e.writeNodeConfig({ hub: here.hub, token: "other", nodeId: "mac-other", name: "Mac" });
    expect(e.readNodeConfig().servers).toMatchObject([{ token: "token-here" }]);
    // the first one is back at that address: for whoever signs in there, its computer is there
    const back = servers({ [here.hub]: { "mac-here": "token-here" } });
    expect(await e.restoreSignIn(here.hub, { ...back.options, among: async () => ["mac-here", "mac-of-someone"] })).toMatchObject({ token: "token-here", nodeId: "mac-here" });
  });

  it("goes by itself to another server with the same address, not to another workspace of one that dropped it", async () => {
    const e = settings();
    const home = { ...there, hub: "http://192.168.1.5:4747", token: "home", nodeId: "mac-home", hubId: "hub-home" };
    const office = { ...home, token: "office", nodeId: "mac-office", hubId: "hub-office" };
    const s = servers({ [home.hub]: { "mac-home": "home" } });
    e.writeNodeConfig(home);
    e.writeNodeConfig(office);
    expect(await e.restoreSignIn(home.hub, s.options)).toMatchObject({ token: "home" });
    // the same server, where its computer in the workspace it was last in is gone
    for (const last of [{ ...home, token: "shop", nodeId: "mac-shop" }, { ...home, token: "shop", nodeId: "mac-shop", hubId: undefined }]) {
      e.writeNodeConfig({ token: undefined, nodeId: undefined, servers: undefined });
      fs.writeFileSync(e.file, JSON.stringify({ ...last, servers: [home] }));
      expect(await e.restoreSignIn(home.hub, s.options)).toBeNull();
    }
  });

  it("is the computer of the workspace that's meant, when a server has several", async () => {
    const e = settings();
    const first = { ...there, token: "first", nodeId: "mac-first" };
    const shop = { ...there, token: "shop", nodeId: "mac-shop" };
    const known = { [there.hub]: { "mac-first": "first", "mac-shop": "shop" } };
    const s = servers(known, ["mac-shop", "just-made-in-shop"]);
    e.writeNodeConfig(first);
    // the shop approves this computer: it isn't the first workspace's again
    expect(await e.restoreSignIn(there.hub, { ...s.options, beside: "just-made-in-shop" })).toBeNull();
    expect(e.readNodeConfig()).toMatchObject(first);
    e.writeNodeConfig(shop);
    expect(await e.restoreSignIn(there.hub, { ...s.options, beside: "just-made-in-first" })).toMatchObject(first);
    expect(await e.restoreSignIn(there.hub, { ...s.options, beside: "just-made-in-shop" })).toMatchObject(shop);
    // someone signed in there means the workspace they're in
    expect(await e.restoreSignIn(there.hub, { ...s.options, among: async () => ["mac-first"] })).toMatchObject(first);
    expect(await e.restoreSignIn(there.hub, { ...s.options, among: async () => ["mac-other"] })).toBeNull();
    // nobody to say which: where it was last
    expect(await e.restoreSignIn(there.hub, s.options)).toMatchObject(first);
    // an older server can't say whether they're in one workspace, so the approval counts
    expect(await e.restoreSignIn(there.hub, { ...servers(known, [], true).options, beside: "just-made-in-first" })).toBeNull();
    // with none kept for that server there's nothing to ask
    const among = vi.fn(async () => ["mac-first"]);
    expect(await e.restoreSignIn("https://never.example.com", { ...s.options, among })).toBeNull();
    expect(among).not.toHaveBeenCalled();
  });

  it("finds it on a server erased and set up again, whatever id it had before", async () => {
    const e = settings();
    e.writeNodeConfig({ ...there, token: "after-erase", nodeId: "mac-2", hubId: "hub-before" });
    e.writeNodeConfig(here);
    expect(await e.restoreSignIn(there.hub, { ...servers({ [there.hub]: { "mac-2": "after-erase" } }).options, hubId: "hub-after" })).toMatchObject({ nodeId: "mac-2", hubId: "hub-after" });
  });

  it("writes nothing when the person or another write moved on while the server was answering", async () => {
    const e = settings();
    const s = servers({ [here.hub]: { "mac-here": "token-here" } });
    e.writeNodeConfig(here);
    e.writeNodeConfig(there);
    expect(await e.restoreSignIn(here.hub, { ...s.options, still: () => false })).toBeNull();
    expect(e.readNodeConfig()).toMatchObject(there);
    const late = async (url: URL, init: RequestInit) => {
      e.writeNodeConfig({ hub: "https://third.example.com", token: "token-third", nodeId: "mac-third" });
      return s.options.fetchImpl(url, init);
    };
    expect(await e.restoreSignIn(here.hub, { fetchImpl: late })).toBeNull();
    expect(e.readNodeConfig().token).toBe("token-third");
  });

  it("says when the server can't be asked, rather than adding a second computer", async () => {
    const e = settings();
    e.writeNodeConfig(here);
    e.writeNodeConfig(there);
    await expect(e.restoreSignIn(here.hub, { fetchImpl: async () => { throw refused(); } })).rejects.toThrow();
    await expect(e.restoreSignIn(here.hub, { fetchImpl: async () => json({}, 502) })).rejects.toThrow(/502/);
    // an older server without the question
    expect(await e.restoreSignIn(here.hub, { fetchImpl: async () => json({}, 404) })).toBeNull();
  });

  it("never gives a saved sign-in to another address, whatever id it claims", async () => {
    const e = settings();
    e.writeNodeConfig({ ...there, hub: "http://192.168.1.5:4747" });
    e.writeNodeConfig(here);
    // a server that copied the id and passes the question on to the real one
    const s = servers({ "http://192.168.1.9:4747": { "mac-there": "token-there" } });
    expect(await e.restoreSignIn("http://192.168.1.9:4747", { ...s.options, hubId: "hub-there" })).toBeNull();
    expect(s.asked).toEqual([]);
    // nor does joining it throw the real one's away
    e.writeNodeConfig({ hub: "http://192.168.1.9:4747", token: "evil", nodeId: "mac-evil", hubId: "hub-there" });
    expect(e.readNodeConfig().servers).toContainEqual({ ...there, hub: "http://192.168.1.5:4747" });
  });

  it("drops only the sign-in that was forgotten", () => {
    const e = settings();
    e.writeNodeConfig(there);
    e.writeNodeConfig(here);
    e.writeNodeConfig({ token: undefined, nodeId: undefined });
    expect(e.readNodeConfig()).not.toHaveProperty("token");
    expect(e.readNodeConfig().servers).toEqual([there]);
    expect(fs.readFileSync(e.file, "utf8")).not.toContain("token-here");
  });

  it("reads a file from before it kept them, or one an older version wrote over", async () => {
    const e = settings();
    fs.writeFileSync(e.file, JSON.stringify(here), { mode: 0o644 });
    e.writeNodeConfig({ paused: true });
    expect(e.readNodeConfig()).not.toHaveProperty("servers");
    if (process.platform !== "win32") expect(fs.statSync(e.file).mode & 0o777).toBe(0o600);
    // an older version changes the top and leaves the rest
    fs.writeFileSync(e.file, JSON.stringify({ ...there, servers: [here] }));
    expect(await e.restoreSignIn(here.hub, servers({ [here.hub]: { "mac-here": "token-here" } }).options)).toMatchObject({ token: "token-here" });
  });
});

describe("server addresses", () => {
  it("tries plain HTTP first on a home network, and Bubble AI's port when none is given", () => {
    expect(engine.candidates("192.168.1.20")).toEqual(["http://192.168.1.20", "https://192.168.1.20", "http://192.168.1.20:4747"]);
    expect(engine.candidates("homeserver:4747/")).toEqual(["http://homeserver:4747", "https://homeserver:4747"]);
  });

  it("tries HTTPS first for a domain, and only what was typed when a scheme is given", () => {
    expect(engine.candidates("wisp.example.com")).toEqual(["https://wisp.example.com", "http://wisp.example.com", "http://wisp.example.com:4747"]);
    expect(engine.candidates("http://wisp.example.com/#/login")).toEqual(["http://wisp.example.com"]);
    expect(engine.candidates("  ")).toEqual([]);
  });
});

describe("testing a server before joining", () => {
  it("joins the first address where a Bubble AI answers", async () => {
    const tried: string[] = [];
    const r = await engine.testHub("192.168.1.20", {
      fetchImpl: async (url: URL) => {
        tried.push(url.origin);
        if (url.port !== "4747") throw refused();
        return json({ needsSetup: false });
      },
    });
    expect(tried).toEqual(["http://192.168.1.20", "https://192.168.1.20", "http://192.168.1.20:4747"]);
    expect(r).toMatchObject({ ok: true, url: "http://192.168.1.20:4747", needsSetup: false });
    expect(r.checks.every((c: { ok: boolean }) => c.ok)).toBe(true);
  });

  it("says when something answers that isn't Bubble AI", async () => {
    const r = await engine.testHub("https://example.com", { fetchImpl: async () => json("<html>", 404) });
    expect(r).toMatchObject({ ok: false, url: "https://example.com" });
    expect(r.error).toMatch(/isn't a Bubble AI server/);
  });

  it("says why nothing answered", async () => {
    const r = await engine.testHub("https://wisp.example.com", {
      fetchImpl: async () => {
        throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
      },
    });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Couldn't find wisp\.example\.com/);
  });

  it("tells a new server's first person they'll make the first account", async () => {
    const r = await engine.testHub("https://new.example.com", { fetchImpl: async () => json({ needsSetup: true }) });
    expect(r.needsSetup).toBe(true);
    expect(r.checks.at(-1).label).toMatch(/first account/);
  });
});

describe("the processes the app runs", () => {
  /** A pretend Bubble AI whose `bubble-ai.mjs` stays up until it's told to stop. */
  const fakeWisp = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-child-"));
    fs.mkdirSync(path.join(dir, "bin"));
    fs.writeFileSync(path.join(dir, "bin", "bubble-ai.mjs"), "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 300)); setInterval(() => {}, 1000);\n");
    return dir;
  };
  const until = async (ok: () => boolean, ms = 5000) => {
    for (const end = Date.now() + ms; !ok(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error("timed out");
  };

  it("says it couldn't start when there's no Node to run, instead of crashing the app", async () => {
    const dir = fakeWisp();
    const child = new engine.Child("test", dir, () => {});
    child.start(path.join(dir, "no-such-node"), dir, ["hub", "start"]);
    await until(() => child.state === "error");
    expect(child.running()).toBe(false);
    expect(child.detail).toMatch(/couldn't start/);
  });

  it("starts again once a stopped one has exited, when asked before it did", async () => {
    const dir = fakeWisp();
    const child = new engine.Child("test", dir, () => {});
    child.start(process.execPath, dir, ["node", "start"]);
    await until(() => child.running());
    const first = child.proc;
    child.stop();
    child.start(process.execPath, dir, ["node", "start"]); // the old one takes 300ms to exit
    expect(child.proc).toBe(first);
    await until(() => child.running() && child.proc !== first);
    expect(first.exitCode !== null || first.signalCode !== null).toBe(true);
    expect(child.state).toBe("starting");
    child.stop();
    await until(() => !child.running());
    expect(child.state).toBe("stopped");
  });

  it("stops the copy an earlier run left behind (a crash or Force Quit) before starting another", async () => {
    const dir = fakeWisp();
    const crashed = new engine.Child("device", dir, () => {}); // the app that was force quit
    crashed.start(process.execPath, dir, ["node", "start"]);
    await until(() => crashed.running());
    const old = crashed.proc;
    crashed.wanted = false; // it's gone: nothing restarts its process once that's stopped (or it would outlive the test)
    const next = new engine.Child("device", dir, () => {}); // the app opened again
    next.start(process.execPath, dir, ["node", "start"]);
    await until(() => old.exitCode !== null || old.signalCode !== null);
    await until(() => next.running());
    expect(next.proc.pid).not.toBe(old.pid);
    expect(fs.readFileSync(path.join(dir, "device.pid"), "utf8")).toBe(String(next.proc.pid));
    next.stop();
    await until(() => !next.running());
    expect(fs.existsSync(path.join(dir, "device.pid"))).toBe(false);
  });

  it("doesn't restart a device another process keeps replacing on the hub, so the app can act", async () => {
    const dir = fakeWisp();
    fs.writeFileSync(path.join(dir, "bin", "bubble-ai.mjs"), "process.exit(79);\n");
    const states: string[] = [];
    const child = new engine.Child("device", dir, () => states.push(child.state));
    child.start(process.execPath, dir, ["node", "start"]);
    await until(() => child.state === "replaced");
    expect(child.running()).toBe(false);
    await new Promise((r) => setTimeout(r, 1700)); // past the first crash restart's wait
    expect(child.running()).toBe(false);
    expect(states).not.toContain("error");
  });

  it("doesn't restart a device someone forgot in Bubble AI, and tells the app it was that", async () => {
    const dir = fakeWisp();
    fs.writeFileSync(path.join(dir, "bin", "bubble-ai.mjs"), "process.exit(80);\n");
    const child = new engine.Child("device", dir, () => {});
    child.start(process.execPath, dir, ["node", "start"]);
    await until(() => child.state === "forgotten");
    expect(child.running()).toBe(false);
    expect(child.wanted).toBe(false);
  });

  it("calls a token dead only when the hub says so, never when it can't be reached", async () => {
    const answer = (status: number) => ({ fetchImpl: async (url: URL, init: RequestInit) => {
      expect(url.href).toBe("http://hub/api/node/agents");
      expect(init.headers).toEqual({ authorization: "Bearer t" });
      return { status };
    } });
    expect(await engine.tokenRejected("http://hub", "t", answer(401))).toBe(true);
    expect(await engine.tokenRejected("http://hub", "t", answer(200))).toBe(false);
    expect(await engine.tokenRejected("http://hub", "t", answer(502))).toBe(false);
    expect(await engine.tokenRejected("http://hub", "t", { fetchImpl: async () => { throw new Error("offline"); } })).toBe(false);
  });

  it("stops other processes and says so in the device log", async () => {
    const dir = fakeWisp();
    const { spawn } = await import("node:child_process");
    const other = spawn(process.execPath, [path.join(dir, "bin", "bubble-ai.mjs"), "node", "start"], { stdio: "ignore" });
    await until(() => other.pid !== undefined);
    const log = path.join(dir, "device.log");
    await engine.stopProcesses([other.pid!], { log });
    expect(other.exitCode !== null || other.signalCode !== null || (await new Promise((r) => other.once("exit", () => r(true))))).toBe(true);
    expect(fs.readFileSync(log, "utf8")).toMatch(new RegExp(`stopped another \`bubble-ai node start\` .*process ${other.pid}`));
  });

  it("leaves a process alone when its saved id now belongs to something else", async () => {
    const dir = fakeWisp();
    fs.writeFileSync(path.join(dir, "device.pid"), String(process.ppid)); // alive, but not a Bubble AI device
    const child = new engine.Child("device", dir, () => {});
    child.start(process.execPath, dir, ["node", "start"]);
    expect(child.running()).toBe(true); // started at once: nothing to stop first
    child.stop();
    await until(() => !child.running());
  });
});


describe("finding the processes that run this computer's device", () => {
  const home = "/Users/alex";
  const nodeDir = path.join(home, ".bubble-ai");
  /** A Bubble AI folder (its CLI and a hub), in a path with a space like the app's own copy. */
  const realWisp = () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "wisp-real-")), "Bubble AI.app", "wisp");
    fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
    fs.mkdirSync(path.join(dir, "apps", "hub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bin", "bubble-ai.mjs"), "");
    return dir;
  };
  const find = (rows: { pid: number; command: string }[], envs: Record<number, Record<string, string> | null> = {}, exclude: number[] = []) =>
    engine.deviceProcesses(rows, { nodeDir, home, envOf: (pid: number) => envs[pid] ?? null, exclude });

  it("finds a `node start` of Bubble AI's own CLI that uses this computer's node.json", () => {
    const app = realWisp();
    const rows = [
      { pid: 101, command: `/Applications/Bubble AI.app/Contents/MacOS/Bubble AI ${app}/bin/bubble-ai.mjs node start` },
      { pid: 102, command: `node ${app}/bin/bubble-ai.mjs hub start` },
      { pid: 103, command: "node bin/wisp.mjs node start" }, // an older name, from a terminal in a Bubble AI folder
      { pid: 104, command: `"C:\\Program Files\\nodejs\\node.exe" "${app}/bin/bubble-ai.mjs" node start` },
      { pid: 105, command: "vim notes-about-node-start.txt" },
    ];
    expect(find(rows)).toEqual([101, 103, 104]);
    expect(find(rows, {}, [101])).toEqual([103, 104]); // the app's own
  });

  it("leaves alone devices kept in another folder, the installed service, and scripts outside a Bubble AI folder", () => {
    const fake = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-child-"));
    fs.mkdirSync(path.join(fake, "bin"));
    fs.writeFileSync(path.join(fake, "bin", "bubble-ai.mjs"), "");
    const rows = [
      { pid: 201, command: "node bin/bubble-ai.mjs node start --dir /srv/other-device" },
      { pid: 202, command: `node bin/bubble-ai.mjs node start --dir=${nodeDir}` },
      { pid: 203, command: "node bin/bubble-ai.mjs node start" },
      { pid: 204, command: "node bin/bubble-ai.mjs node start" },
      { pid: 205, command: "node bin/bubble-ai.mjs node start" },
      { pid: 206, command: "node bin/bubble-ai.mjs node start" },
      { pid: 207, command: `node ${fake}/bin/bubble-ai.mjs node start` },
    ];
    expect(find(rows, {
      203: { BUBBLE_NODE_DIR: "/srv/other-device" },
      204: { BUBBLE_SERVICE: "1" },
      205: { XPC_SERVICE_NAME: "ai.wisp.node" },
      206: { WISP_NODE_DIR: nodeDir },
    })).toEqual([202, 206]);
  });
});

describe("hub identification", () => {
  it("keeps probing after a different server answers and saves the redirected origin", async () => {
    const tried: string[] = [];
    const r = await engine.testHub("home", { fetchImpl: async (url: URL) => {
      tried.push(url.origin);
      if (url.port === "4747") return { ...json({ needsSetup: false }), url: "https://wisp.example.com/api/setup" };
      return json({ unrelated: true });
    } });
    expect(tried).toEqual(["http://home", "https://home", "http://home:4747"]);
    expect(r).toMatchObject({ ok: true, url: "https://wisp.example.com" });
  });

  it("reports the non-Bubble AI response when the remaining candidates are unreachable", async () => {
    const r = await engine.testHub("home", { fetchImpl: async (url: URL) => {
      if (url.protocol === "https:") return json({ unrelated: true });
      throw refused();
    } });
    expect(r).toMatchObject({ ok: false, url: "https://home" });
    expect(r.error).toMatch(/isn't a Bubble AI server/);
  });

  it("requires a boolean needsSetup on startup, including hubs that are already set up", async () => {
    for (const body of [null, {}, { needsSetup: "false" }, "<html>"]) {
      expect(await engine.hubUp("http://hub", { fetchImpl: async () => json(body) })).toBe(false);
    }
    for (const needsSetup of [true, false]) {
      expect(await engine.hubUp("http://hub", { fetchImpl: async () => json({ needsSetup }) })).toBe(true);
    }
    expect(await engine.hubUp("http://hub", { fetchImpl: async () => ({ ok: true, json: async () => { throw new SyntaxError(); } }) })).toBe(false);
  });
});

describe("installed services", () => {
  function fixture(platform: string, uid = 501, out = "", failed = false, dir?: string) {
    const execFile = vi.fn((_cmd, _args, _opts, done) => done(failed ? new Error("failed") : null, out));
    const filename = fileURLToPath(new URL("../src/engine.cjs", import.meta.url));
    const require = createRequire(filename);
    const module = { exports: {} as typeof engine };
    runInNewContext(readFileSync(filename, "utf8"), { module, __dirname: path.dirname(filename), URL, AbortSignal,
      process: { ...process, platform, getuid: () => uid, env: { BUBBLE_NODE_DIR: dir } },
      require: (name: string) => name === "node:child_process" ? { execFile } : require(name),
    });
    return { engine: module.exports, execFile };
  }

  it("uses the CLI's user and system systemd units", async () => {
    const user = fixture("linux");
    expect(await user.engine.serviceRunning("node")).toBe(true);
    expect(user.execFile.mock.calls[0].slice(0, 2)).toEqual(["systemctl", ["--user", "is-active", "--quiet", "wisp-node"]]);
    expect(await user.engine.restartService("node")).toBe(true);
    expect(user.execFile.mock.calls[1][1]).toEqual(["--user", "restart", "wisp-node"]);
    const root = fixture("linux", 0);
    await root.engine.serviceRunning("hub");
    expect(root.execFile.mock.calls[0][1]).toEqual(["is-active", "--quiet", "wisp"]);
    expect(await fixture("linux", 501, "", true).engine.serviceRunning("node")).toBe(false);
  });

  it("uses Scheduled Task state on Windows and propagates restart failure", async () => {
    const f = fixture("win32", 501, "Running\r\n");
    expect(await f.engine.serviceRunning("hub")).toBe(true);
    expect(f.execFile.mock.calls[0].slice(0, 2)).toEqual(["powershell.exe", ["-NoProfile", "-Command", "(Get-ScheduledTask -TaskName 'Bubble AI hub','Wisp hub' -ErrorAction SilentlyContinue | Select-Object -First 1).State"]]);
    expect(await fixture("win32", 501, "Ready").engine.serviceRunning("hub")).toBe(false);
    expect(await fixture("win32", 501, "", true).engine.restartService("node")).toBe(false);
    await f.engine.restartService("node");
    expect(f.execFile.mock.calls[1][1][2]).toContain("{ 'Bubble AI node' } else { 'Wisp node' }; Stop-ScheduledTask -TaskName $n; Start-ScheduledTask -TaskName $n");
  });

  it("ends the full access given on a device once this computer is another one, and only then", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "node-config-"));
    try {
      const { engine } = fixture("darwin", 501, "", false, dir);
      const fullAccess = { agt_1: { until: "off", at: "2026-12-24T10:00:00.000Z" } };
      engine.writeNodeConfig({ hub: "https://hub", token: "t", nodeId: "mac", shareScreen: true });
      engine.writeNodeConfig({ fullAccess });
      engine.writeNodeConfig({ paused: true });
      engine.writeNodeConfig({ hub: "http://new-address", token: "t" });
      expect(engine.readNodeConfig().fullAccess).toEqual(fullAccess);
      engine.writeNodeConfig({ token: undefined, nodeId: undefined });
      expect(engine.readNodeConfig()).toEqual({ hub: "http://new-address", shareScreen: true, paused: true });
      engine.writeNodeConfig({ token: "t2", fullAccess });
      engine.writeNodeConfig({ token: "t3" });
      expect(engine.readNodeConfig().fullAccess).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves macOS detection and ignores services for an isolated node directory", async () => {
    expect(await fixture("darwin", 501, "state = running").engine.serviceRunning("node")).toBe(true);
    const f = fixture("linux", 501, "", false, "/isolated");
    expect(await f.engine.serviceRunning("node")).toBe(false);
    expect(f.execFile).not.toHaveBeenCalled();
  });
});

describe("device connection state", () => {
  const cfg = { token: "node-token", name: "This computer", nodeId: "n" };
  const check = (online: boolean, authenticated = true) => engine.deviceConnected("http://hub", cfg, "session", { fetchImpl: async (url: URL, init: RequestInit) => {
    expect(init.signal).toBeInstanceOf(AbortSignal);
    if (url.pathname === "/api/node/agents") {
      expect(init.headers).toEqual({ authorization: "Bearer node-token" });
      return json([], authenticated ? 200 : 401);
    }
    return json([{ id: "n", name: cfg.name, mine: true, online }]);
  } });

  it("requires both authentication and the hub's live online state", async () => {
    expect(await check(false)).toBe(false);
    expect(await check(true, false)).toBe(false);
    expect(await check(true)).toBe(true);
  });

  it("uses hosted agents to identify old configurations and rejects ambiguous names", async () => {
    const fetchImpl = async (url: URL) => url.pathname === "/api/node/agents" ? json([{ nodeId: "right" }]) : json([{ id: "wrong", online: true }, { id: "right", online: false }]);
    expect(await engine.deviceConnected("http://hub", cfg, "session", { fetchImpl })).toBe(false);
    const ambiguous = async (url: URL) => url.pathname === "/api/node/agents" ? json([]) : json([1, 2].map((id) => ({ id, name: cfg.name, mine: true, online: true })));
    expect(await engine.deviceConnected("http://hub", { ...cfg, nodeId: undefined }, "session", { fetchImpl: ambiguous })).toBe(false);
  });
});


describe("device status without a session", () => {
  it("uses the latest connection event for the current hub and invalidates it on disconnect, rejection, or restart", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-device-status-"));
    const log = path.join(dir, "device.log");
    const connected = '[wisp] connected to https://hub as "My Mac" hosting no agents yet\n';
    try {
      expect(engine.deviceLogConnected("https://hub", log)).toBe(false);
      fs.writeFileSync(log, connected + "[wisp] @agent: working\n");
      expect(engine.deviceLogConnected("https://hub", log)).toBe(true);
      expect(engine.deviceLogConnected("https://other", log)).toBe(false);
      for (const event of [
        "[wisp] disconnected (1006); retrying in 1s",
        "[wisp] connection error: socket closed",
        "[wisp] hub rejected the node token. Create a new node in Bubble AI",
        "[wisp] another `bubble-ai node start` is running with this device's token",
        "--- 2026-10-23T12:00:00Z starting node start",
      ]) {
        fs.writeFileSync(log, connected + event + "\n");
        expect(engine.deviceLogConnected("https://hub", log)).toBe(false);
        fs.appendFileSync(log, connected);
        expect(engine.deviceLogConnected("https://hub", log)).toBe(true);
      }
      fs.writeFileSync(log, "x".repeat(70_000) + "\n" + connected);
      expect(engine.deviceLogConnected("https://hub", log)).toBe(true);
      fs.writeFileSync(log, "[wisp] connected to invalid-url as device\n");
      expect(engine.deviceLogConnected("https://hub", log)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a new Bubble AI's setup code", () => {
  it("reads it from this computer's Bubble AI data, and only something that looks like a code", () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-setup-code-"));
    const before = process.env.BUBBLE_DATA_DIR;
    process.env.BUBBLE_DATA_DIR = data;
    try {
      fs.writeFileSync(path.join(data, "setup-code"), "k7qm-29xd-hp4c\n");
      expect(engine.localSetupCode()).toBe("k7qm-29xd-hp4c");
      fs.writeFileSync(path.join(data, "setup-code"), "<script>\n");
      expect(engine.localSetupCode()).not.toBe("<script>");
    } finally {
      if (before === undefined) delete process.env.BUBBLE_DATA_DIR;
      else process.env.BUBBLE_DATA_DIR = before;
      fs.rmSync(data, { recursive: true, force: true });
    }
  });
});

describe("the login shell's own PATH", () => {
  it.skipIf(process.platform === "win32")("is asked in the background, once, and is null when the shell can't say", async () => {
    const file = fileURLToPath(new URL("../src/engine.cjs", import.meta.url));
    const require = createRequire(file);
    const load = (answers: string[]) => {
      const module = { exports: {} as any };
      const execFile = vi.fn((_shell, _args, _opts, done) => (queueMicrotask(() => done(null, answers.shift() ?? "")), { stdin: { end: vi.fn() } }));
      runInNewContext(readFileSync(file, "utf8"), { module, __dirname: path.dirname(file), process, require: (name: string) => (name === "node:child_process" ? { execFile } : require(name)) });
      return { engine: module.exports, execFile };
    };
    const f = load(["", "noise\n__BUBBLE_PATH__/usr/bin:/bin"]);
    expect(await f.engine.loginShellPath()).toBeNull();
    expect(await f.engine.loginShellPath()).toBe("/usr/bin:/bin");
    expect(await f.engine.loginShellPath()).toBe("/usr/bin:/bin");
    expect(f.execFile).toHaveBeenCalledTimes(2);
  });
});
