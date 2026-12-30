import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import type { RunInput } from "@bubble-ai/adapters";

// Bubble AI's own container on a cloud server (docker/cloud-init.yaml): what worked there before an update still
// does, and an update allows nothing nobody allowed.
const SERVER = { hub: "http://127.0.0.1:1", token: "t", name: "wisp-1" };
const HOW = "cd /opt/wisp && docker compose exec device bubble-ai node full-access on";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "own-container-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
afterEach(() => void (vi.unstubAllEnvs(), vi.doUnmock("@bubble-ai/adapters"), vi.resetModules()));

/** daemon.ts as it loads there, or on another Linux computer; `lock`: whether an app can be held to a folder. */
async function load(container: boolean, lock = false) {
  vi.resetModules();
  vi.doMock("@bubble-ai/adapters", async (original) => ({ ...(await original<object>()), writeLockWorks: async () => lock }));
  const there = fs.existsSync, platform = process.platform;
  if (container) {
    vi.stubEnv("BUBBLE_DEFAULT_DATA_DIR", "/data");
    vi.stubEnv("HOME", "/opt/wisp/device");
  }
  const exists = vi.spyOn(fs, "existsSync").mockImplementation((p) => (container && p === "/.dockerenv") || there(p));
  Object.defineProperty(process, "platform", { value: "linux" });
  try {
    return await import("../src/daemon.ts");
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
    exists.mockRestore();
    vi.unstubAllEnvs();
  }
}

/** A device there, with this node.json, and what it sent and started. */
async function device(o: { file: object; container?: boolean; lock?: boolean; harness?: string; access?: string }) {
  const dir = fs.mkdtempSync(path.join(root, "node-"));
  fs.writeFileSync(path.join(dir, "node.json"), JSON.stringify({ ...SERVER, ...o.file }));
  const { NodeDaemon } = await load(o.container ?? true, o.lock);
  const d = new NodeDaemon({ ...SERVER, dir, harnessHome: path.join(dir, "home"), noPrepare: true, liveSessions: false } as never, () => {}) as any;
  const sent: any[] = [], ran: RunInput[] = [];
  d.send = (m: unknown) => sent.push(m);
  const harness = o.harness ?? "hermes";
  d.registry = { [harness]: { id: harness, label: harness, binary: "none", run: async (i: RunInput) => (ran.push(i), { finalText: "ok", sessionId: null }) } };
  d.reach = async () => [{ id: "a1", handle: "scout", harness, model: null, settings: { access: o.access ?? "edit" } }];
  d.mcpSpec = async () => ({ command: "mcp", args: [], env: {} });
  d.computers.capabilities = async () => ({ platform: "linux", screen: { ok: false, detail: "" }, vm: { ok: false, detail: "" } });
  const run = async () => {
    d.held.add("r1");
    await d.execute({ runId: "r1", agentId: "a1", channelId: "c1", threadId: null, prompt: "hi" });
  };
  const caps = async () => (await d.sendCapabilities(), sent.filter((m) => m.type === "capabilities").at(-1).capabilities);
  return { d, sent, ran, run, caps };
}

it("an app that can't be held to its folder works there at Can edit files, as before, and the server isn't told it can't", async () => {
  const s = await device({ file: { allowFullAccess: false } });
  await s.run();
  expect(s.sent.filter((m) => m.type === "run_failed")).toEqual([]);
  expect(s.ran[0]).toMatchObject({ access: "edit" });
  expect(s.ran[0].lock).toBeUndefined();
  expect((await s.caps()).writeLock).toBeUndefined();
});

it("where it can be held, it is, there too", async () => {
  const s = await device({ file: { allowFullAccess: false }, lock: true });
  await s.run();
  expect(s.ran[0].lock).toBeDefined();
  expect((await s.caps()).writeLock).toBe(true);
});

it("on another Linux computer it still doesn't start", async () => {
  const s = await device({ file: {}, container: false });
  await s.run();
  expect(s.ran).toEqual([]);
  expect(s.sent.find((m) => m.type === "run_failed").error).toMatch(/^Hermes.* can't be kept to its own folder on wisp-1.*What agents may do, on its page\.$/);
  expect(await s.caps()).toMatchObject({ writeLock: false });
  expect((await s.caps()).cli).toBeUndefined();
});

it("with a server that isn't updated yet, which has no page to allow it on, it says to update that first", async () => {
  for (const [status, says] of [[404, /only works there with full access\. To allow that, first update Bubble AI on the computer your server runs on\.$/], [401, /What agents may do, on its page\.$/]] as const) {
    const s = await device({ file: {}, container: false });
    const { WispError } = await import("@bubble-ai/sdk");
    s.d.api = { driveHasPdf: () => Promise.reject(new WispError("no", status)) };
    await s.run();
    expect(s.sent.find((m) => m.type === "run_failed").error, String(status)).toMatch(says);
  }
});

it("a server from before keeps full access as its file says, and an agent set to it names a way that works without a screen", async () => {
  // as 0.1.23 saved it, and as joining another server leaves it
  for (const file of [{ allowFullAccess: false }, {}]) {
    const s = await device({ file, harness: "claude-code", access: "full" });
    await s.run();
    expect(s.ran[0].access).toBe("edit");
    expect(s.sent.find((m) => m.event?.type === "status").event.text).toBe(`Full access is off on wisp-1; running with edit access. Its owner can turn it on in that server's terminal: ${HOW}`);
    expect(await s.caps()).toMatchObject({ fullAccess: false, ownCommands: true, cli: HOW.replace(" node full-access on", "") });
  }
  const on = await device({ file: { allowFullAccess: true }, harness: "claude-code", access: "full" });
  await on.run();
  expect(on.ran[0].access).toBe("full");
  expect(await on.caps()).toMatchObject({ fullAccess: true });
});

/** `bubble-ai node start --local` in the container, until node.json is as wanted; this computer stands in for the server. */
async function start(home: string, done: (saved: any) => boolean) {
  const fake = path.join(root, "container.mjs");
  fs.writeFileSync(fake, `import fs from "node:fs";\nconst there = fs.existsSync;\nfs.existsSync = (p) => p === "/.dockerenv" || there(p);\nObject.defineProperty(process, "platform", { value: "linux" });\n`);
  const repo = path.resolve(import.meta.dirname, "../../..");
  const file = path.join(home, ".bubble-ai", "node.json");
  const child = spawn(process.execPath, ["--import", pathToFileURL(path.join(repo, "bin/typescript.mjs")).href, "--import", pathToFileURL(fake).href, path.join(repo, "apps/node/src/cli.ts"), "node", "start", "--local"], {
    env: { PATH: process.env.PATH, HOME: home, BUBBLE_DEFAULT_DATA_DIR: "/data", BUBBLE_LOCAL_DEVICE_DIR: path.join(home, "link"), BUBBLE_SERVICE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let said = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (t) => (said += t));
  const gone = new Promise((r) => child.once("exit", r));
  try {
    for (const end = Date.now() + 60_000; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
      let saved: any;
      try { saved = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
      if (saved && done(saved)) return saved;
      if (child.exitCode !== null) break;
    }
    throw new Error(`it didn't get there: ${said}`);
  } finally {
    child.kill("SIGKILL");
    await gone;
  }
}
/** The server beside it answers: somebody made the first account. */
const hand = (home: string) => fs.writeFileSync(path.join(home, "link", "local-device.json"), JSON.stringify(SERVER));
/** What a restart makes of a node.json (it puts the name in, so that says it's done). */
const restarted = (home: string, saved: object) => {
  fs.writeFileSync(path.join(home, ".bubble-ai", "node.json"), JSON.stringify({ hub: SERVER.hub, token: "t", ...saved }));
  return start(home, (s) => !!s.name);
};

it.skipIf(process.platform === "win32")("a server set up new has full access on from its first start, also when it restarts before anyone joined", async () => {
  const home = fs.mkdtempSync(path.join(root, "new-"));
  expect(await start(home, (s) => s.local === true)).toMatchObject({ allowFullAccess: true });
  hand(home);
  expect(await start(home, (s) => s.token === "t")).toMatchObject({ allowFullAccess: true, local: false });
  // from then on it's what its file says
  expect(await restarted(home, { allowFullAccess: true })).toMatchObject({ allowFullAccess: true });
  expect(await restarted(home, { allowFullAccess: false, fullAccessOff: true })).toMatchObject({ allowFullAccess: false, fullAccessOff: true });
}, 200_000);

it.skipIf(process.platform === "win32")("a server an earlier version set up, joined or still waiting for its first account, gets nothing by itself", async () => {
  const home = fs.mkdtempSync(path.join(root, "old-"));
  for (const d of [".bubble-ai", "link"]) fs.mkdirSync(path.join(home, d));
  // as 0.1.23 leaves it while it waits
  fs.writeFileSync(path.join(home, ".bubble-ai", "node.json"), JSON.stringify({ hub: "", token: "", name: "wisp-1", allowFullAccess: false, local: true }));
  hand(home);
  expect(await start(home, (s) => s.token === "t")).toMatchObject({ allowFullAccess: false });
  // nor does a restart give it any, also after it joined another server, which leaves nothing said
  for (const saved of [{ allowFullAccess: false }, {}]) expect(await restarted(home, saved)).toMatchObject({ allowFullAccess: false });
}, 200_000);
