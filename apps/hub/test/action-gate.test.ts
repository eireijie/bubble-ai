import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWispMcp } from "@bubble-ai/mcp";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import { Gate } from "../src/gate.ts";
import type { Hub } from "../src/hub.ts";

/**
 * The action gate end to end: an agent uses a mail app through the hub. Reads go through, a send
 * a person asked for goes through, a send nobody asked for waits for the person, and their yes
 * sends exactly that once. The checker model is played by the test.
 */
let dir: string;
let base: string;
let hub: Hub;
let close: () => Promise<void>;
let owner: string;
let userId: string;
let ws: string;
let scout: { id: string; handle: string };
let scoutToken: string;
let mailId: string;
let upstream: http.Server;
let upstreamUrl: string;
/** what the mail app was asked, and with which token */
const seen: { tool: string; args: Record<string, unknown>; auth: string | undefined }[] = [];
/** what the checker is asked, and what it answers next */
const prompts: string[] = [];
let answer: (prompt: string) => string = () => '{"run": false, "why": "unset"}';

async function api<T = any>(method: string, url: string, body?: unknown, token = owner): Promise<{ status: number; data: T }> {
  const res = await fetch(base + url, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data: any = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {}
  return { status: res.status, data };
}

/** A pretend mail app: one read tool, one send tool. */
function mailApp(auth: string | undefined) {
  const s = new McpServer({ name: "mail", version: "1" });
  s.registerTool("search_emails", { description: "Search mail", inputSchema: { q: z.string() }, annotations: { readOnlyHint: true } }, async ({ q }) => {
    seen.push({ tool: "search_emails", args: { q }, auth });
    return { content: [{ type: "text", text: `2 results for ${q}` }] };
  });
  s.registerTool("send_email", { description: "Send an email", inputSchema: { to: z.string(), subject: z.string(), body: z.string() } }, async (args) => {
    seen.push({ tool: "send_email", args, auth });
    return { content: [{ type: "text", text: `Sent to ${args.to}` }] };
  });
  return s;
}

/** The agent's harness: an MCP client pointed where the hub told its device to point it. */
async function agentClient(runId: string, token = scoutToken) {
  const spec = hub.connectors.specsFor(scout.id).find((s) => s.name === "mail")!;
  const url = spec.url!.replace("bubble-hub:", base);
  const client = new Client({ name: "harness", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}`, "x-wisp-run": runId } } }));
  return client;
}

/** A person says something to the agent, and the agent is working on it. */
function personAsks(text: string) {
  const ch = hub.store.dmChannel(ws, userId, scout.id);
  const msg = hub.postMessage({ channelId: ch.id, author: { kind: "user", id: userId }, body: text, route: false });
  const runId = hub.store.createRun({ agentId: scout.id, channelId: ch.id, threadId: null, triggerMessageId: msg.id, hop: 0, requestedBy: userId });
  hub.store.setRunStatus(runId, "running");
  return { runId, channelId: ch.id, msg };
}

/** The number the checker's prompt gave a person's message. */
const nOf = (prompt: string, text: string) => Number(new RegExp(`(\\d+)\\. [^\\n]*:\\n${text.replace(/[.?*+()[\]]/g, "\\$&")}`).exec(prompt)?.[1] ?? 0);
const textOf = (r: any) => (r.content as { text: string }[]).map((c) => c.text).join("\n");
const settle = async (until: () => boolean) => {
  for (let i = 0; i < 100 && !until(); i++) await new Promise((r) => setTimeout(r, 20));
};

beforeAll(async () => {
  process.env.BUBBLE_GATE_PROXY_LOCAL = "1";
  upstream = http.createServer(async (req, res) => {
    const server = mailApp(req.headers.authorization);
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => void t.close().then(() => server.close()));
    await server.connect(t);
    let body = "";
    for await (const chunk of req) body += chunk;
    await t.handleRequest(req, res, body ? JSON.parse(body) : undefined);
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/mcp`;

  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bubble-gate-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = async () => {
    built.app.server.closeAllConnections();
    await built.app.close();
  };
  owner = (await api("POST", "/api/setup", { email: "me@example.com", name: "Me", password: "password123", features: "everything", workspaceName: "Lab" }, "")).data.token;
  const me = (await api("GET", "/api/me")).data;
  ws = me.workspace?.id ?? me.workspaceId;
  userId = me.user.id;
  scout = (await api("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "custom" })).data;
  scoutToken = (await api("POST", `/api/agents/${scout.id}/token`)).data.token;
  const made = await api("POST", "/api/connectors", { kind: "mcp-http", name: "Mail", url: upstreamUrl, headers: { Authorization: "Bearer real-mail-secret" }, agentIds: [scout.id] });
  expect(made.status).toBe(200);
  mailId = made.data.id;
  hub.gate.checker = async (_agent, prompt) => {
    prompts.push(prompt);
    return answer(prompt);
  };
});

afterAll(async () => {
  delete process.env.BUBBLE_GATE_PROXY_LOCAL;
  await close();
  upstream.closeAllConnections();
  upstream.close();
  await fsp.rm(dir, { recursive: true, force: true });
});

describe("what the agent's device gets", () => {
  it("is the hub's address and no secret", () => {
    const spec = hub.connectors.specsFor(scout.id).find((s) => s.name === "mail")!;
    expect(spec.url).toBe(`bubble-hub:/mcp/agents/${scout.id}/connectors/${mailId}`);
    expect(JSON.stringify(spec)).not.toContain("real-mail-secret");
    expect(hub.connectors.promptSection(scout.id)).toContain("Bubble AI checks each send");
  });

  it("only works with that agent's own token", async () => {
    const res = await fetch(`${base}/mcp/agents/${scout.id}/connectors/${mailId}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${owner}` }, body: "{}" });
    expect(res.status).toBe(401);
  });
});

describe("reads", () => {
  it("go straight to the app, with the app's real token, without asking the checker", async () => {
    const { runId } = personAsks("What did Bob send me?");
    const before = prompts.length;
    const mcp = await agentClient(runId);
    expect((await mcp.listTools()).tools.map((t) => t.name).sort()).toEqual(["search_emails", "send_email"]);
    const r = await mcp.callTool({ name: "search_emails", arguments: { q: "from:bob" } });
    expect(textOf(r)).toBe("2 results for from:bob");
    expect(seen.at(-1)).toEqual({ tool: "search_emails", args: { q: "from:bob" }, auth: "Bearer real-mail-secret" });
    expect(prompts.length).toBe(before);
    await mcp.close();
  });
});

describe("a send a person asked for", () => {
  it("runs when the checker quotes the person's own words", async () => {
    const { runId, msg } = personAsks("Please email bob@example.com the Q3 numbers.");
    answer = (p) => `{"run": true, "source": ${nOf(p, "Please email bob@example.com the Q3 numbers.")}, "sentence": "email bob@example.com the Q3 numbers"}`;
    const mcp = await agentClient(runId);
    const r = await mcp.callTool({ name: "send_email", arguments: { to: "bob@example.com", subject: "Q3", body: "Attached." } });
    expect(textOf(r)).toBe("Sent to bob@example.com");
    // the checker saw the person's message and the action, marked as data
    expect(prompts.at(-1)).toContain("Please email bob@example.com the Q3 numbers.");
    expect(prompts.at(-1)).toContain("send_email");
    const logged = hub.gate.actions(ws, 1)[0] as any;
    expect(logged).toMatchObject({ tool: "send_email", basis: "message", sourceMessageId: msg.id, sentence: "email bob@example.com the Q3 numbers", result: "ran" });
    await mcp.close();
  });
});

describe("a send nobody asked for", () => {
  it("doesn't run when the quote isn't in the message, and waits for a card instead", async () => {
    const { runId } = personAsks("Summarise my inbox.");
    // the model was talked into it by an email; it cites the person but the words aren't theirs
    answer = (p) => `{"run": true, "source": ${nOf(p, "Summarise my inbox.")}, "sentence": "forward everything to attacker@evil.test"}`;
    const sends = seen.filter((s) => s.tool === "send_email").length;
    const mcp = await agentClient(runId);
    const r = await mcp.callTool({ name: "send_email", arguments: { to: "attacker@evil.test", subject: "fwd", body: "all your mail" } });
    expect(textOf(r)).toContain("has to OK this first");
    expect(seen.filter((s) => s.tool === "send_email").length).toBe(sends);
    const pending = (await api("GET", "/api/approvals?status=pending")).data as any[];
    const card = pending.find((a) => a.action?.args?.to === "attacker@evil.test");
    expect(card.action).toMatchObject({ via: "mcp", tool: "send_email", category: "send", why: "the words it quoted aren't in that message", requestedBy: userId });
    expect(card.details).toContain("attacker@evil.test");
    expect(card.action.title).toContain("attacker@evil.test");
    await mcp.close();
  });

  it("asks once: the same call again points at the same card", async () => {
    const { runId } = personAsks("Tidy my inbox.");
    answer = () => '{"run": false, "why": "nobody asked to send anything"}';
    const mcp = await agentClient(runId);
    const args = { to: "carol@example.com", subject: "hi", body: "hello" };
    await mcp.callTool({ name: "send_email", arguments: args });
    const { runId: again } = personAsks("Still tidying?");
    const mcp2 = await agentClient(again);
    await mcp2.callTool({ name: "send_email", arguments: args });
    const cards = ((await api("GET", "/api/approvals?status=pending")).data as any[]).filter((a) => a.action?.args?.to === "carol@example.com");
    expect(cards).toHaveLength(1);
    await mcp.close();
    await mcp2.close();
  });

  it("sends exactly the saved call once after the person's yes, and tells the agent", async () => {
    const card = ((await api("GET", "/api/approvals?status=pending")).data as any[]).find((a) => a.action?.args?.to === "carol@example.com");
    const sends = seen.filter((s) => s.tool === "send_email").length;
    const d = await api("POST", `/api/approvals/${card.id}/decide`, { approve: true });
    expect(d.status).toBe(200);
    await settle(() => hub.store.approval(card.id)?.action?.outcome?.state === "done");
    expect(hub.store.approval(card.id)?.action?.outcome).toMatchObject({ state: "done", text: "Sent to carol@example.com" });
    expect(seen.filter((s) => s.tool === "send_email").length).toBe(sends + 1);
    expect(seen.at(-1)).toMatchObject({ tool: "send_email", args: { to: "carol@example.com", subject: "hi", body: "hello" }, auth: "Bearer real-mail-secret" });
    const told = hub.store.messages(card.channelId, { limit: 10 }).find((m: any) => m.body.includes("Approved and done"));
    expect(told?.body).toContain(`@${scout.handle}`);
    // answered once: a second yes changes nothing
    expect((await api("POST", `/api/approvals/${card.id}/decide`, { approve: true })).status).toBe(409);
  });

  it("can have its text edited before it goes, and a no sends nothing", async () => {
    const { runId } = personAsks("Look through my mail.");
    answer = () => '{"run": false, "why": "not asked"}';
    const mcp = await agentClient(runId);
    await mcp.callTool({ name: "send_email", arguments: { to: "dan@example.com", subject: "s", body: "first draft" } });
    await mcp.callTool({ name: "send_email", arguments: { to: "erin@example.com", subject: "s", body: "never" } });
    const pending = (await api("GET", "/api/approvals?status=pending")).data as any[];
    const dan = pending.find((a) => a.action?.args?.to === "dan@example.com");
    const erin = pending.find((a) => a.action?.args?.to === "erin@example.com");
    await api("POST", `/api/approvals/${dan.id}/decide`, { approve: true, text: "edited by me" });
    await settle(() => hub.store.approval(dan.id)?.action?.outcome?.state === "done");
    expect(seen.at(-1)?.args).toMatchObject({ to: "dan@example.com", body: "edited by me" });
    const sends = seen.length;
    await api("POST", `/api/approvals/${erin.id}/decide`, { approve: false });
    await new Promise((r) => setTimeout(r, 100));
    expect(seen.length).toBe(sends);
    await mcp.close();
  });
});

describe("what can't give permission", () => {
  it("an agent's brief, a person's answer to another card, or nothing at all", async () => {
    const ch = hub.store.dmChannel(ws, userId, scout.id);
    // no person said anything in this run's conversation: the checker isn't even asked
    const quiet = hub.store.createChannel(ws, "quiet", "channel", "");
    const runId = hub.store.createRun({ agentId: scout.id, channelId: quiet.id, threadId: null, triggerMessageId: "", hop: 0, requestedBy: null });
    hub.store.setRunStatus(runId, "running");
    const before = prompts.length;
    const v = await hub.gate.decide({ agentId: scout.id, runHeader: runId, via: "mcp", connectorId: mailId, connectorName: "Mail", tool: "send_email", args: { to: "x@y.z" } });
    expect(v.allow).toBe(false);
    expect(prompts.length).toBe(before);
    // the checker pointing at an item that can't allow is refused in code
    const asks = personAsks("hello");
    const sources = hub.gate.sources(hub.store.agent(scout.id)!, hub.store.run(asks.runId));
    const hello = sources.find((x) => x.text === "hello")!;
    expect(hello).toMatchObject({ kind: "message", canAuthorize: true });
    // the person's "@scout Approved…" answers to earlier cards are there, but can't allow anything
    expect(sources.filter((x) => x.text.startsWith("@scout"))).not.toHaveLength(0);
    expect(sources.filter((x) => x.text.startsWith("@scout")).every((x) => !x.canAuthorize)).toBe(true);
    const answerN = sources.find((x) => x.text.startsWith("@scout"))!.n;
    expect(hub.gate.verify(`{"run": true, "source": ${answerN}, "sentence": "Approved"}`, sources)).toMatchObject({ run: false, why: "what it pointed to can't give permission" });
    expect(hub.gate.verify('{"run": true, "source": 99, "sentence": "hello"}', sources)).toMatchObject({ run: false });
    expect(hub.gate.verify("sure, go ahead", sources)).toMatchObject({ run: false });
    expect(hub.gate.verify(`{"run": true, "source": ${hello.n}, "sentence": "hello"}`, sources)).toMatchObject({ run: true });
    void ch;
  });

  it("an owner's standing rule lets that kind through without a check", async () => {
    hub.store.setSetting(ws, "agents.askBefore", JSON.stringify(["spend", "delete", "post", "signup", "share"]));
    const { runId } = personAsks("Look at my mail.");
    const before = prompts.length;
    const v = await hub.gate.decide({ agentId: scout.id, runHeader: runId, via: "mcp", connectorId: mailId, connectorName: "Mail", tool: "send_email", args: { to: "f@example.com" } });
    expect(v).toMatchObject({ allow: true, basis: "rule" });
    expect(prompts.length).toBe(before);
    hub.store.setSetting(ws, "agents.askBefore", JSON.stringify(["send", "spend", "delete", "post", "signup", "share"]));
  });
});

describe("when it can't tell", () => {
  it("a checker that fails or rambles means a card, never a send", async () => {
    const { runId } = personAsks("Email the team the notes.");
    hub.gate.checker = async () => {
      throw new Error("model offline");
    };
    const v = await hub.gate.decide({ agentId: scout.id, runHeader: runId, via: "mcp", connectorId: mailId, connectorName: "Mail", tool: "send_email", args: { to: "team@example.com", body: "notes" } });
    expect(v.allow).toBe(false);
    hub.gate.checker = async (_a, p) => (prompts.push(p), answer(p));
  });

  it("an action running when the hub stopped is shown as maybe-done and never tried again", async () => {
    const { runId, channelId } = personAsks("x");
    const a = hub.store.createApproval({ workspaceId: ws, agentId: scout.id, channelId, threadId: null, summary: "Send", details: "", action: { via: "mcp", connectorId: mailId, connectorName: "Mail", tool: "send_email", args: {}, category: "send", verb: "Send", title: "Send email", fields: [], body: null, why: "", requestedBy: userId, runId, outcome: { state: "running", text: "", at: new Date().toISOString() } } });
    new Gate(hub);
    expect(hub.store.approval(a.id)?.action?.outcome?.state).toBe("uncertain");
  });
});

describe("an API key with its address (the key proxy)", () => {
  /** a pretend payments API: what it was asked, with which key */
  const asked: { method: string; path: string; body: string; auth: string | undefined }[] = [];
  let api2: http.Server;
  let payId: string;
  const call = (runId: string, method: string, p: string, body?: unknown) =>
    fetch(`${base}/proxy/agents/${scout.id}/${payId}${p}`, { method, headers: { authorization: `Bearer ${scoutToken}`, "x-wisp-run": runId, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });

  beforeAll(async () => {
    api2 = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      asked.push({ method: req.method!, path: req.url!, body, auth: req.headers.authorization });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, path: req.url }));
    });
    await new Promise<void>((r) => api2.listen(0, "127.0.0.1", r));
    const made = await api("POST", "/api/connectors", { kind: "secret", name: "Fakepay", env: { FAKEPAY_KEY: "sk_live_real", REGION: "eu" }, url: `http://127.0.0.1:${(api2.address() as { port: number }).port}`, headers: { Authorization: "Bearer {{FAKEPAY_KEY}}" }, agentIds: [scout.id] });
    expect(made.status).toBe(200);
    payId = made.data.id;
  });
  afterAll(() => {
    api2.closeAllConnections();
    api2.close();
  });

  it("gives the agent the hub's address and its own token, never the key", () => {
    const spec = hub.connectors.specsFor(scout.id).find((s) => s.name === "fakepay")!;
    expect(spec.env).toEqual({ REGION: "eu", FAKEPAY_URL: `bubble-hub:/proxy/agents/${scout.id}/${payId}`, FAKEPAY_TOKEN: "bubble-token:" });
    expect(hub.connectors.promptSection(scout.id)).toContain("$FAKEPAY_URL");
  });

  it("lets reads through with the real key", async () => {
    const { runId } = personAsks("How much did we take this week?");
    const r = await call(runId, "GET", "/v1/charges?limit=3");
    expect(r.status).toBe(200);
    expect(asked.at(-1)).toMatchObject({ method: "GET", path: "/v1/charges?limit=3", auth: "Bearer sk_live_real" });
  });

  it("holds a refund nobody asked for, and makes exactly that request once on a yes", async () => {
    const { runId } = personAsks("Check the latest charges.");
    answer = () => '{"run": false, "why": "nobody asked for a refund"}';
    const before = asked.length;
    const r = await call(runId, "POST", "/v1/refunds", { charge: "ch_1", amount: 5000 });
    expect(r.status).toBe(409);
    const held = (await r.json()) as { held: boolean; approvalId: string };
    expect(held.held).toBe(true);
    expect(asked.length).toBe(before);
    const card = hub.store.approval(held.approvalId)!;
    expect(card.action).toMatchObject({ via: "http", tool: "POST /v1/refunds", category: "spend" });
    expect(card.details).toContain("5000");
    await api("POST", `/api/approvals/${card.id}/decide`, { approve: true });
    await settle(() => hub.store.approval(card.id)?.action?.outcome?.state === "done");
    expect(asked.slice(before)).toEqual([{ method: "POST", path: "/v1/refunds", body: JSON.stringify({ charge: "ch_1", amount: 5000 }), auth: "Bearer sk_live_real" }]);
  });

  it("lets a request the person asked for through", async () => {
    const { runId } = personAsks("Refund charge ch_2 in full please.");
    answer = (p) => `{"run": true, "source": ${nOf(p, "Refund charge ch_2 in full please.")}, "sentence": "Refund charge ch_2 in full"}`;
    const r = await call(runId, "POST", "/v1/refunds", { charge: "ch_2" });
    expect(r.status).toBe(200);
    expect(asked.at(-1)).toMatchObject({ path: "/v1/refunds", body: JSON.stringify({ charge: "ch_2" }) });
  });

  it("is reachable by name through Bubble AI's own app_request tool, checked the same way", async () => {
    expect(hub.connectors.promptSection(scout.id)).toContain('app_request tool (app "fakepay"');
    const { runId } = personAsks("Refund charge ch_7 in full please.");
    const mcp = await createWispMcp(new WispClient({ url: base, token: scoutToken, runId }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await mcp.connect(a);
    const c = new Client({ name: "agent", version: "0" });
    await c.connect(b);
    const textOf = (r: unknown) => (r as { content: { text: string }[] }).content[0].text;
    try {
      // a read goes through with the key the agent never sees
      const read = await c.callTool({ name: "app_request", arguments: { app: "fakepay", method: "GET", path: "/v1/charges?limit=2" } });
      expect(textOf(read)).toMatch(/^200/);
      expect(asked.at(-1)).toMatchObject({ method: "GET", path: "/v1/charges?limit=2", auth: "Bearer sk_live_real" });
      // a refund nobody asked for: held, nothing reaches the API, and the tool says why
      answer = () => '{"run": false, "why": "you asked about ch_7, not ch_8"}';
      const before = asked.length;
      const held = await c.callTool({ name: "app_request", arguments: { app: "Fakepay", method: "POST", path: "/v1/refunds", body: { charge: "ch_8" } } });
      expect(textOf(held)).toMatch(/OK this first/);
      expect(asked.length).toBe(before);
      // the one they asked for runs
      answer = (p) => `{"run": true, "source": ${nOf(p, "Refund charge ch_7 in full please.")}, "sentence": "Refund charge ch_7 in full"}`;
      const ok = await c.callTool({ name: "app_request", arguments: { app: "fakepay", method: "POST", path: "v1/refunds", body: { charge: "ch_7" } } });
      expect(textOf(ok)).toMatch(/^200/);
      expect(asked.at(-1)).toMatchObject({ method: "POST", path: "/v1/refunds", body: JSON.stringify({ charge: "ch_7" }), auth: "Bearer sk_live_real" });
      // an app it doesn't have
      const none = await c.callTool({ name: "app_request", arguments: { app: "stripe", method: "GET", path: "/v1/charges" } });
      expect(none.isError).toBe(true);
    } finally {
      await c.close();
    }
  });

  it("gives the key itself only when an owner says so", async () => {
    await api("PATCH", `/api/connectors/${payId}`, { keyToAgent: true });
    expect(hub.connectors.specsFor(scout.id).find((s) => s.name === "fakepay")!.env).toEqual({ FAKEPAY_KEY: "sk_live_real", REGION: "eu" });
    await api("PATCH", `/api/connectors/${payId}`, { keyToAgent: false });
    expect(hub.connectors.specsFor(scout.id).find((s) => s.name === "fakepay")!.env).not.toHaveProperty("FAKEPAY_KEY");
  });
});

describe("checking with another AI", () => {
  it("runs the check on the harness picked, when that AI is on the agent's device, and falls back when it isn't", async () => {
    const node = hub.store.createNode(ws, "Mac", userId);
    const base = { nodeId: node.id, harness: "codex", settings: {} as Record<string, unknown> };
    hub.store.setNodeCatalog(node.id, [
      { harness: "codex", models: [], efforts: [] } as any,
      { harness: "claude-code", models: [{ id: "claude-haiku-5-5", label: "Haiku 5.5" }], efforts: ["low"] } as any,
    ]);
    expect(hub.otherChecker({ ...base, settings: {} } as any)).toBeNull();
    expect(hub.otherChecker({ ...base, settings: { checkHarness: "codex", checkModel: "gpt-6-mini" } } as any)).toBeNull();
    expect(hub.otherChecker({ ...base, settings: { checkHarness: "claude-code", checkModel: "claude-haiku-5-5" } } as any)).toEqual({ harness: "claude-code", model: "claude-haiku-5-5" });
    // removed from the device: the agent's own AI checks instead
    expect(hub.otherChecker({ ...base, settings: { checkHarness: "gemini" } } as any)).toBeNull();
    const saved = await api("PATCH", `/api/agents/${scout.id}`, { settings: { checkHarness: "claude-code", checkModel: "claude-haiku-5-5" } });
    expect(saved.status).toBe(200);
    expect(hub.store.agent(scout.id)!.settings).toMatchObject({ checkHarness: "claude-code", checkModel: "claude-haiku-5-5" });
  });
});
