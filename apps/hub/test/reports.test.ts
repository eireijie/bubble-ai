import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseReportAddress, reportInbox } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { REPO_ROOT } from "@bubble-ai/update";
import { createWispMcp } from "@bubble-ai/mcp/src/server.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

vi.setConfig({ testTimeout: 40_000, hookTimeout: 40_000 });

/** A stand-in for the developer's inbox: takes what Sentry's envelope address takes, and keeps it. */
const got: { url: string; auth: string; type: string; event: any; item: any; raw: string }[] = [];
let answer = 200;
const inbox = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    const [, item, event] = raw.split("\n");
    got.push({ url: req.url!, auth: String(req.headers["x-sentry-auth"]), type: String(req.headers["content-type"]), item: JSON.parse(item), event: JSON.parse(event), raw });
    res.writeHead(answer, { "content-type": "application/json" }).end("{}");
  });
});

let dir: string;
let built: Awaited<ReturnType<typeof buildHub>>;
let hub: Hub;
let owner: string;
let guest: string;
let ownerId: string;
let ws: string;
let scout: { id: string; token: string };
let dm: string;
let mcp: Client;
let port: number;

const call = async (method: string, url: string, body?: unknown, auth = owner) => {
  const r = await built.app.inject({ method: method as never, url, headers: auth ? { authorization: `Bearer ${auth}` } : {}, ...(body !== undefined ? { payload: body as never } : {}) });
  return { status: r.statusCode, data: r.json() as any };
};
const tool = async (args: Record<string, unknown>) => {
  const r = (await mcp.callTool({ name: "problem_report", arguments: args })) as { content: { text: string }[]; isError?: boolean };
  return { text: r.content.map((c) => c.text).join("\n"), isError: !!r.isError };
};
const pending = () => hub.store.approvals(ws, "pending");
/** What the agent was told once the card was answered. */
const told = () => vi.mocked(hub.answerApproval).mock.calls.at(-1)?.[2] ?? "";

beforeAll(async () => {
  await new Promise<void>((r) => inbox.listen(0, "127.0.0.1", r));
  port = (inbox.address() as { port: number }).port;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-reports-"));
  built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  owner = (await call("POST", "/api/setup", { email: "owner@example.test", name: "Olive Tremblay", password: "Synthetic-1234!", features: "everything" }, "")).data.token;
  const me = (await call("GET", "/api/me")).data;
  ws = me.workspace.id;
  ownerId = me.user.id;
  const { code } = (await call("POST", "/api/invites", { role: "guest" })).data;
  guest = (await call("POST", "/api/invites/accept", { code, email: "g@example.test", name: "Gus", password: "password123" }, "")).data.token;
  const a = (await call("POST", "/api/agents", { name: "Scout", handle: "scout", harness: "codex", model: "gpt-test", greet: "later" })).data;
  scout = { id: a.id, token: (await call("POST", `/api/agents/${a.id}/token`)).data.token };
  dm = hub.store.dmChannel(ws, ownerId, scout.id).id;
  const [x, y] = InMemoryTransport.createLinkedPair();
  await (await createWispMcp(new WispClient({ url, token: scout.token }))).connect(x);
  mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(y);
  vi.spyOn(hub, "answerApproval").mockImplementation(() => {});
});
beforeEach(() => {
  process.env.BUBBLE_REPORTS = `http://pub123@127.0.0.1:${port}/42`;
  got.length = 0;
  answer = 200;
  vi.mocked(hub.answerApproval).mockClear();
  (hub.reports as unknown as { sent: Map<string, number[]> }).sent.clear();
});
afterAll(async () => {
  delete process.env.BUBBLE_REPORTS;
  await mcp?.close();
  await built.app.close();
  inbox.close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const failRun = (error: string, channelId = dm) => {
  const m = hub.postMessage({ channelId, threadId: null, author: { kind: "user", id: ownerId }, body: "Hello", route: false });
  const runId = hub.store.createRun({ agentId: scout.id, channelId, threadId: null, triggerMessageId: m.id, hop: 0, requestedBy: ownerId });
  hub.store.db.prepare("UPDATE runs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").run(error, new Date().toISOString(), runId);
  return runId;
};

describe("the address reports go to", () => {
  it("is read from a Sentry DSN, and anything else is no address", () => {
    expect(parseReportAddress("https://abc@o1.ingest.us.sentry.io/77")).toEqual({ url: "https://o1.ingest.us.sentry.io/api/77/envelope/", key: "abc" });
    expect(parseReportAddress("https://abc@sentry.example.com/sub/7")).toEqual({ url: "https://sentry.example.com/sub/api/7/envelope/", key: "abc" });
    for (const bad of ["", "nonsense", "http://abc@sentry.io/7", "https://sentry.io/7", "https://abc@sentry.io/", "https://abc@sentry.io/x"]) expect(parseReportAddress(bad), bad).toBeNull();
    expect(reportInbox("off")).toBeNull();
  });
});

describe("an agent reporting a problem", () => {
  const ask = { title: "drive_read fails on accents", what: "I read a file with an accent in its name and got an error.", error: `Error: ENOENT at ${REPO_ROOT}apps/hub/src/drive.ts:12\nopen /Users/olive/Taxes/résumé.pdf` };

  it("asks first, shows all of it, and sends exactly that on a yes", async () => {
    const r = await tool(ask);
    expect(r.isError, r.text).toBe(false);
    expect(got).toHaveLength(0);
    const [card] = pending();
    expect(card.report).toEqual({ title: ask.title });
    expect(card.details).toContain("bubble-ai/apps/hub/src/drive.ts:12");
    expect(card.details).not.toContain("Taxes");
    expect(card.details).toContain("Agent: Codex, gpt-test");
    // one at a time
    expect((await tool(ask)).text).toContain("already asked");

    expect((await call("POST", `/api/approvals/${card.id}/decide`, { approve: true })).status).toBe(200);
    await vi.waitFor(() => expect(told()).toContain("Sent:"));
    expect(got).toHaveLength(1);
    const { url, auth, type, event, item, raw } = got[0];
    expect(url).toBe("/api/42/envelope/");
    expect(auth).toContain("sentry_key=pub123");
    expect(type).toBe("application/x-sentry-envelope");
    expect(item.length).toBe(Buffer.byteLength(raw.split("\n")[2]));
    expect(event.event_id).toMatch(/^[0-9a-f]{32}$/);
    expect(event.sdk.settings.infer_ip).toBe("never");
    expect(event.tags).toMatchObject({ from: "agent", harness: "codex", channel: "release" });
    // the card held every word of it
    expect(card.details.endsWith(event.message.formatted)).toBe(true);
    for (const gone of ["Olive", "owner@example.test", "/Users/", os.hostname()]) expect(raw).not.toContain(gone);
  });

  it("sends nothing on a no", async () => {
    await tool(ask);
    await call("POST", `/api/approvals/${pending()[0].id}/decide`, { approve: false });
    await vi.waitFor(() => expect(told()).toContain("nothing was sent"));
    expect(got).toHaveLength(0);
  });

  it("is the same entry for the same fault, whatever the numbers in it", async () => {
    for (const n of [101, 2045]) {
      await tool({ ...ask, title: `Try ${n}`, error: `Timed out after ${n} ms` });
      await call("POST", `/api/approvals/${pending()[0].id}/decide`, { approve: true });
      await vi.waitFor(() => expect(pending()).toHaveLength(0));
    }
    await vi.waitFor(() => expect(got).toHaveLength(2));
    expect(got[0].event.fingerprint).toEqual(got[1].event.fingerprint);
  });

  it("only brings up its last failed reply from the chat it asks in", async () => {
    const other = hub.store.createChannel(ws, "elsewhere", "channel").id;
    failRun("SECRETPLAN went wrong in another chat", other);
    failRun("codex: stream disconnected");
    await tool(ask);
    const [card] = pending();
    expect(card.details).toContain("stream disconnected");
    expect(card.details).not.toContain("SECRETPLAN");
    await call("POST", `/api/approvals/${card.id}/decide`, { approve: false });
  });

  it("says so when the inbox can't be reached, and when there isn't one", async () => {
    answer = 500;
    await tool(ask);
    await call("POST", `/api/approvals/${pending()[0].id}/decide`, { approve: true });
    await vi.waitFor(() => expect(told()).toContain("wasn't sent"));
    process.env.BUBBLE_REPORTS = "off";
    const r = await tool(ask);
    expect(r.isError).toBe(true);
    expect(r.text).toContain("nowhere to send reports");
    expect(pending()).toHaveLength(0);
  });
});

describe("a person reporting a problem", () => {
  it("sees what will be sent, with secrets and names out, then sends just that", async () => {
    const key = `sk-${"a1B2".repeat(8)}`;
    // the key sits where the text gets shortened, so half of it must not be left
    const runId = failRun(`${"x".repeat(2480)} ${key} for olive@example.com`);
    const body = { what: "Scout stopped answering. My password: hunter22 didn't help, says Olive Tremblay.", runId };
    const seen = (await call("POST", "/api/reports/preview", body)).data;
    expect(got).toHaveLength(0);
    expect(seen.title).toBe("Scout stopped answering.");
    for (const gone of ["hunter22", "Olive", "sk-a1", "olive@example.com"]) expect(seen.text).not.toContain(gone);
    expect((await call("POST", "/api/reports", body)).data).toEqual({ ok: true });
    expect(got[0].event.message.formatted).toBe(`${seen.title}\n\n${seen.text}`);
    expect(got[0].event.message.formatted.length).toBeLessThanOrEqual(8192);
    // every one a person writes is an entry of its own
    expect(got[0].event.fingerprint).toEqual([got[0].event.event_id]);
  });

  it("is only for people who can see the chat, never guests or agents", async () => {
    expect((await call("POST", "/api/reports", { what: "Hi" }, guest)).status).toBe(403);
    expect((await call("POST", "/api/reports", { what: "Hi" }, scout.token)).status).toBe(403);
    expect((await call("POST", "/api/reports", { what: "Hi" }, "")).status).toBe(401);
    expect((await call("POST", "/api/reports/ask", { title: "a", what: "b" })).status).toBe(403);
    expect((await call("POST", "/api/reports", { what: "Hi", runId: "run_nope" })).status).toBe(404);
    expect(got).toHaveLength(0);
  });

  it("stops after ten in an hour; ones that didn't arrive don't count", async () => {
    answer = 429;
    expect((await call("POST", "/api/reports", { what: "It broke" })).status).toBe(503);
    answer = 200;
    for (let i = 0; i < 10; i++) expect((await call("POST", "/api/reports", { what: `It broke ${i}` })).status).toBe(200);
    expect((await call("POST", "/api/reports", { what: "Again" })).status).toBe(429);
    expect(got).toHaveLength(11);
  });

  it("knows whether it can send at all", async () => {
    expect((await call("GET", "/api/reports")).data).toEqual({ on: true });
    process.env.BUBBLE_REPORTS = "off";
    expect((await call("GET", "/api/reports")).data).toEqual({ on: false });
    expect((await call("POST", "/api/reports", { what: "It broke" })).status).toBe(409);
  });
});
