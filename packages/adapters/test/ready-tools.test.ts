import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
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

/** An app at a web address: speaks MCP over HTTP as servers do, with sessions, and answers whoever has the token. */
async function webApp() {
  let slow = 0; // how long it takes to say hello
  const seen: { method: string; name?: string; auth?: string; session?: string }[] = [];
  let session = 0, up = true;
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    if (!up) return void req.socket.destroy();
    if (req.method !== "POST") return void res.writeHead(405).end();
    const m = JSON.parse(body), at = req.headers["mcp-session-id"] as string | undefined;
    seen.push({ method: m.method, auth: req.headers.authorization, ...(m.params?.name ? { name: m.params.name } : {}), ...(at ? { session: at } : {}) });
    if (req.headers.authorization !== "Bearer synthetic-t0ken-2") return void res.writeHead(401).end("who is synthetic-t0ken-2?");
    if (m.method !== "initialize" && at !== `s${session}`) return void res.writeHead(404).end();
    if (m.id === undefined) return void res.writeHead(202).end();
    const result = m.method === "initialize" ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "notion", version: "1" } } : m.method === "tools/list" ? { tools: [{ name: "search", inputSchema: { type: "object" } }] } : { content: [{ type: "text", text: `found ${m.params.arguments.q}` }] };
    if (m.method === "initialize") await new Promise((r) => setTimeout(r, slow));
    if (m.method === "initialize") res.setHeader("mcp-session-id", `s${++session}`);
    if (m.params?.name === "send") await new Promise((r) => setTimeout(r, 600));
    // some answer in a stream of one
    if (m.method === "tools/call") return void res.writeHead(200, { "content-type": "text/event-stream" }).end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n\n`);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  open.push({ close: () => (server.closeAllConnections(), new Promise((r) => server.close(r))) });
  const spec = (token = "synthetic-t0ken-2") => ({ type: "http", name: "notion", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, headers: [{ name: "Authorization", value: `Bearer ${token}` }] });
  return { seen, spec, forget: () => void session++, slowly: (ms: number) => void (slow = ms), down: () => void (up = false), back: () => void (up = true) };
}

describe("an app at a web address, for an app that gives its tools little time", () => {
  it("is reached from here, so the token stays here, and answers beside the others", async () => {
    const app = await webApp();
    const t = ready();
    expect(await t.start([server("wisp"), app.spec()])).toEqual([]);
    const [, notion] = t.servers();
    expect(JSON.stringify(notion)).not.toContain("synthetic-t0ken-2");
    expect(notion.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\d+\/1$/);
    expect(await (await ask(notion, { jsonrpc: "2.0", id: 1, method: "tools/list" })).json()).toMatchObject({ id: 1, result: { tools: [{ name: "search" }] } });
    expect((await call(notion, "search")).result.content[0].text).toBe("found 1");
    expect(t.unasked()).toEqual(["wisp"]);
    expect(app.seen.map((s) => s.method)).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/call"]);
  });

  it("is started again when it has forgotten who it was talking to, or was away for a moment", async () => {
    const app = await webApp();
    const t = ready();
    await t.start([app.spec()]);
    const [notion] = t.servers();
    app.forget();
    expect((await call(notion, "search")).result.content[0].text).toBe("found 1");
    app.down();
    expect((await call(notion, "search")).error.message).toBe("it can't be reached");
    app.back();
    expect((await call(notion, "search")).result.content[0].text).toBe("found 1");
  });

  it("doesn't get a call it's still busy with a second time when another one finds it has forgotten", async () => {
    const app = await webApp();
    const t = ready();
    await t.start([app.spec()]);
    const [notion] = t.servers();
    const sending = call(notion, "send");
    await vi.waitFor(() => expect(app.seen.filter((s) => s.method === "tools/call")).toHaveLength(1));
    app.forget();
    expect((await call(notion, "search")).result.content[0].text).toBe("found 1");
    expect((await sending).result.content[0].text).toBe("found 1");
    // sent once, then the search twice: turned away, and answered
    expect(app.seen.filter((s) => s.method === "tools/call").map((s) => s.name)).toEqual(["send", "search", "search"]);
  });

  it.each(["hangs up", "says so"])("doesn't get a call that was stopped while it was reached again: the app %s", async (how) => {
    const app = await webApp();
    const t = ready();
    await t.start([app.spec()]);
    const [notion] = t.servers();
    app.forget();
    app.slowly(500);
    const stop = new AbortController();
    const sending = call(notion, "send", 5, { signal: stop.signal }).catch(() => "given up");
    // turned away once, and now it's said hello to again
    await vi.waitFor(() => expect(app.seen.filter((s) => s.method === "initialize")).toHaveLength(2));
    if (how === "hangs up") stop.abort();
    else await ask(notion, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 5 } });
    expect(await sending).toEqual(how === "hangs up" ? "given up" : expect.objectContaining({ error: { code: -32000, message: "it was stopped" } }));
    await new Promise((r) => setTimeout(r, 900));
    expect(app.seen.filter((s) => s.method === "tools/call")).toHaveLength(1);
    // the next one goes out as ever
    expect((await call(notion, "search")).result.content[0].text).toBe("found 1");
  });

  it("is reached the older way when its address says so", async () => {
    let stream: http.ServerResponse;
    const asked: (string | undefined)[] = [];
    const server = http.createServer(async (req, res) => {
      asked.push(req.headers.authorization);
      if (req.method === "GET") return void (stream = res.writeHead(200, { "content-type": "text/event-stream" })).write("event: endpoint\ndata: /messages\n\n");
      let body = "";
      for await (const c of req) body += c;
      const m = JSON.parse(body);
      res.writeHead(202).end();
      const result = m.method === "initialize" ? { protocolVersion: m.params.protocolVersion, capabilities: {}, serverInfo: { name: "legacy", version: "1" } } : { content: [{ type: "text", text: "from the stream" }] };
      if (m.id !== undefined) stream.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n\n`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    open.push({ close: () => (server.closeAllConnections(), new Promise((r) => server.close(r))) });
    const t = ready();
    expect(await t.start([{ type: "sse", name: "legacy", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/sse`, headers: [{ name: "Authorization", value: "Bearer synthetic-t0ken-3" }] }])).toEqual([]);
    expect((await call(t.servers()[0], "read")).result.content[0].text).toBe("from the stream");
    expect(new Set(asked)).toEqual(new Set(["Bearer synthetic-t0ken-3"]));
  });

  it("says why it didn't start, without its token, and the rest go on", async () => {
    const app = await webApp();
    const t = ready({ startMs: 3000 });
    const gone = { ...app.spec(), name: "gone", url: "http://127.0.0.1:9/mcp" };
    const failed = await t.start([app.spec("synthetic-old-t0ken"), gone, server("notes")]);
    expect(Object.fromEntries(failed.map((f) => [f.name, f.why]))).toEqual({ notion: "it turned the sign-in down. Sign in to it again on its page", gone: "it can't be reached" });
    expect(t.servers().map((s) => s.name)).toEqual(["notes"]);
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

  it("gets apps at a web address too, though it doesn't say that it takes them", async () => {
    const app = await webApp();
    const { url, headers } = app.spec();
    const i = input(1, { connectors: [{ name: "notion", kind: "mcp-http", url, headers: { Authorization: headers[0].value } }] });
    const said = JSON.parse((await (await start(i)).turn(i, () => {})).finalText);
    expect(said.found).toEqual({ wisp: ["wisp", "slow", "die"], notion: ["search"] });
  });

  it("gets no more than it takes, and says which it goes without", async () => {
    const i = input(1, { connectors: Array.from({ length: 17 }, (_, n) => ({ name: `app-${n}`, kind: "mcp-stdio" as const, command: process.execPath, args: [MCP, `app-${n}`] })) });
    const s = await start(i), events: AdapterEvent[] = [];
    const said = JSON.parse((await s.turn(i, (e) => events.push(e))).finalText);
    expect(Object.keys(said.found)).toHaveLength(16);
    expect(events.filter((e) => e.type === "notice")).toEqual([{ type: "notice", text: "Hermes takes 16 connected apps and tools at a time, so it goes without app-15, app-16." }]);
  }, 60_000);

  it("goes on without a connected app that's missing, and says so, even when it was brought up before the message", async () => {
    const i = input(1, { connectors: [{ name: "Notion", kind: "mcp-stdio", command: process.execPath, args: [MCP, "broken"] }] });
    const s = await start(i), events: AdapterEvent[] = [];
    await s.open(i);
    await s.turn(i, (e) => events.push(e));
    expect(events.filter((e) => e.type === "notice")).toEqual([{ type: "notice", text: "Connected app Notion didn't start: no such module" }]);
  });
});
