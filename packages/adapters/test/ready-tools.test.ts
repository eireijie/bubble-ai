import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ACP_KEEP_OPEN, AcpLiveSession, type AdapterEvent, type RunInput } from "../src/index.ts";
import { ReadyTools } from "../src/ready-tools.ts";

const MCP = fileURLToPath(new URL("./fake-mcp.mjs", import.meta.url)), ACP = fileURLToPath(new URL("./fake-acp-live.mjs", import.meta.url));
const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ready-tools-")));
const log = path.join(cwd, "log");
const open: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((o) => o.close()));
  fs.rmSync(log, { force: true });
});

const server = (name: string, ...args: string[]) => ({ name, command: process.execPath, args: [MCP, name, ...args], env: [{ name: "FROM_BUBBLE", value: "yes" }, { name: "FAKE_MCP_LOG", value: log }] });
const ready = (more: { startMs?: number } = {}) => {
  const t = new ReadyTools({ cwd, ...more });
  open.push(t);
  return t;
};
const ask = (s: any, body: unknown, more: RequestInit = {}) => fetch(s.url, { method: "POST", headers: { "content-type": "application/json", ...Object.fromEntries(s.headers.map((h: any) => [h.name, h.value])) }, body: JSON.stringify(body), ...more });
const call = (s: any, name: string, id: unknown = 7, more?: RequestInit) => ask(s, { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: { q: 1 } } }, more).then((r) => r.json());

describe("tools started before the app that uses them", () => {
  it("are given to it once they're up, however long that took, and answer at once", async () => {
    const t = ready();
    expect(await t.start([server("wisp", "1200"), server("notes")])).toEqual([]);
    const [wisp, notes] = t.servers();
    expect(wisp).toMatchObject({ type: "http", name: "wisp", url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\//) });
    const from = performance.now();
    const hello = await ask(wisp, { jsonrpc: "2.0", id: "a", method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "x", version: "1" } } });
    expect(await hello.json()).toMatchObject({ id: "a", result: { serverInfo: { name: "wisp" } } });
    expect((await ask(wisp, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    expect(t.unasked()).toEqual(["wisp", "notes"]);
    expect(await (await ask(wisp, { jsonrpc: "2.0", id: 0, method: "tools/list" })).json()).toMatchObject({ id: 0, result: { tools: [{ name: "wisp" }, {}, {}] } });
    expect(performance.now() - from).toBeLessThan(1000);
    expect(t.unasked()).toEqual(["notes"]);
    // where the app would have started them, with what they were given
    expect(JSON.parse((await call(notes, "notes")).result.content[0].text)).toMatchObject({ cwd, asked: { q: 1 }, env: "yes" });
    // each is told who it's talking to once: some won't hear it twice
    expect(fs.readFileSync(log, "utf8").match(/^initialize /gm)).toHaveLength(2);
  });

  it("are for that app alone", async () => {
    const t = ready();
    await t.start([server("wisp")]);
    const [wisp] = t.servers();
    for (const headers of [[], [{ name: "Authorization", value: "Bearer nope" }]]) expect((await ask({ ...wisp, headers }, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
    expect((await ask(wisp, null, { method: "GET", body: undefined })).status).toBe(405);
    expect((await ask({ ...wisp, url: wisp.url.replace(/0$/, "9") }, {})).status).toBe(404);
    expect(t.unasked()).toEqual(["wisp"]);
  });

  it("say why one didn't start, and the rest go on", async () => {
    const t = ready({ startMs: 1500 });
    const failed = await t.start([server("broken"), { ...server("gone"), command: "/no/such/program" }, server("asleep", "60000"), server("notes")]);
    expect(Object.fromEntries(failed.map((f) => [f.name, f.why]))).toEqual({ broken: "no such module", gone: expect.stringContaining("ENOENT"), asleep: "it took too long" });
    expect(t.servers().map((s) => s.name)).toEqual(["notes"]);
  });

  it("take several requests at once, a cancel, and one that dies starts again", async () => {
    const t = ready();
    await t.start([server("notes")]);
    const [notes] = t.servers();
    const [a, b] = await Promise.all([call(notes, "notes", 1), call(notes, "notes", 1)]);
    const pid = JSON.parse(a.result.content[0].text).pid;
    expect([a.id, b.id]).toEqual([1, 1]);
    // the app gives up on one: the tool hears which
    const stop = new AbortController();
    const slow = call(notes, "slow", 5, { signal: stop.signal }).catch(() => "given up");
    await new Promise((r) => setTimeout(r, 200));
    stop.abort();
    expect(await slow).toBe("given up");
    await new Promise((r) => setTimeout(r, 200));
    expect(fs.readFileSync(log, "utf8")).toMatch(/^notifications\/cancelled \{"requestId":\d+\}$/m);
    expect(await call(notes, "die")).toMatchObject({ id: 7, error: { message: expect.stringContaining("stopped") } });
    const after = JSON.parse((await call(notes, "notes")).result.content[0].text);
    expect(after.pid).not.toBe(pid);
  });

  it("end with the app", async () => {
    const t = ready();
    await t.start([server("notes")]);
    const [notes] = t.servers(), pid = JSON.parse((await call(notes, "notes")).result.content[0].text).pid;
    t.close();
    await new Promise((r) => setTimeout(r, 300));
    expect(() => process.kill(pid, 0)).toThrow();
    await expect(call(notes, "notes")).rejects.toThrow();
  });
});

describe("an ACP app that gives its tools little time", () => {
  const input = (looks: number, more: Partial<RunInput> = {}): RunInput => ({ prompt: "hi", cwd, env: { HERMES_HOME: cwd, FAKE_ACP_LOOKS: String(looks) }, mcp: { command: process.execPath, args: [MCP, "wisp", "500"], env: {} }, ...more });
  const start = async (i: RunInput) => {
    const s = await AcpLiveSession.start("Hermes", { command: process.execPath, args: [ACP], toolsReady: true }, ACP_KEEP_OPEN.hermes, i);
    open.push(s);
    return s;
  };

  it("gets them, or is asked again when it was too busy to look", async () => {
    for (const looks of [1, 3]) {
      const said = JSON.parse((await (await start(input(looks))).turn(input(looks), () => {})).finalText);
      expect(said).toMatchObject({ given: looks, found: { wisp: ["wisp", "slow", "die"] } });
    }
  });

  it("doesn't answer without Bubble's tools as if nothing was wrong", async () => {
    const s = await start(input(0));
    await expect(s.turn(input(0), () => {})).rejects.toThrow("Hermes started without Bubble's tools");
    const broken = input(1, { mcp: { command: process.execPath, args: [MCP, "broken"], env: {} } });
    await expect((await start(broken)).turn(broken, () => {})).rejects.toThrow("Bubble's tools didn't start, so this stopped before it began: no such module");
  });

  it("goes on without a connected app that's missing, and says so, even when it was brought up before the message", async () => {
    const i = input(1, { connectors: [{ name: "Notion", kind: "mcp-stdio", command: process.execPath, args: [MCP, "broken"] }] });
    const s = await start(i), events: AdapterEvent[] = [];
    await s.open(i);
    await s.turn(i, (e) => events.push(e));
    expect(events.filter((e) => e.type === "notice")).toEqual([{ type: "notice", text: "Connected app Notion didn't start: no such module" }]);
  });
});
