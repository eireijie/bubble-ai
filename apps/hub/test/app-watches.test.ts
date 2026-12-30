import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SubscribeRequestSchema, UnsubscribeRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { HarnessAdapter, RunInput } from "@bubble-ai/adapters";
import { WispClient } from "@bubble-ai/sdk";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

/**
 * Agents that work first, with any app (2026-11-30): an agent gets an app connected and starts
 * checking in by itself; on its first check it watches the app through one of its tools that only
 * reads; Bubble AI calls that tool on its own, with no model, and wakes the agent only with what's
 * new, which it raises once. Three kinds of app: an MCP server by address (with an app that says
 * itself when a resource changes), a command running on the agent's device, and Composio (its
 * runner tool, faked). Changes are delivered without the sorting step (it has its own suite).
 */
process.env.BUBBLE_TRIAGE = "off";

let dir: string;
let close: () => Promise<void>;
let daemon: NodeDaemon;
let owner: WispClient;
let agent: WispClient;
let hub: Hub;
let agentId: string;
let me: string;
let ws: string;
const calls: RunInput[] = [];
let onCheck: (agent: WispClient, input: RunInput) => Promise<string> = async () => "nothing new";

const fake: HarnessAdapter = {
  id: "custom",
  label: "Fake",
  binary: "true",
  async run(input, onEvent) {
    calls.push(input);
    onEvent({ type: "session", id: `sess-${calls.length}` });
    const a = new WispClient({ url: input.mcp!.env.BUBBLE_URL, token: input.mcp!.env.BUBBLE_TOKEN });
    const finalText = input.prompt.includes("## Working in the background") ? await onCheck(a, input) : "hi";
    return { finalText, sessionId: `sess-${calls.length}` };
  },
};

const waitFor = async <T>(fn: () => Promise<T | undefined> | T | undefined, ms = 6000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
};
const idle = () => waitFor(() => !hub.store.db.prepare("SELECT 1 FROM runs WHERE status IN ('queued','running')").get() || undefined);
const dm = () => hub.store.dmChannel(ws, me, agentId);
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const waiting = (watchId: string) => hub.store.db.prepare("SELECT title, kind, item_id AS itemId FROM app_events WHERE watch_id = ? AND run_id IS NULL ORDER BY happened_at").all(watchId) as { title: string; kind: string; itemId: string }[];

// --- an issue tracker: an MCP server by address, with a resource it can say changed -------------------

let issues: { id: string; title: string; status: string }[] = [{ id: "ENG-1", title: "Fix login", status: "open" }];
let inboxNote = "Welcome";
const servers = new Set<McpServer>();
const subscribed = new Set<string>();

function trackerServer() {
  const s = new McpServer({ name: "tracker", version: "1" }, { capabilities: { resources: { subscribe: true } } });
  s.registerTool("list_issues", { description: "List open issues", inputSchema: { team: z.string().optional() }, annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: "text", text: JSON.stringify({ issues }) }] }));
  s.registerTool("create_issue", { description: "Create an issue", inputSchema: { title: z.string() } }, async ({ title }) => {
    issues.push({ id: `ENG-${issues.length + 1}`, title, status: "open" });
    return { content: [{ type: "text", text: "created" }] };
  });
  s.registerResource("inbox", "tracker://inbox", { mimeType: "text/plain" }, async (uri) => ({ contents: [{ uri: uri.href, text: inboxNote }] }));
  s.server.setRequestHandler(SubscribeRequestSchema, async (r) => {
    subscribed.add(r.params.uri);
    return {};
  });
  s.server.setRequestHandler(UnsubscribeRequestSchema, async (r) => {
    subscribed.delete(r.params.uri);
    return {};
  });
  servers.add(s);
  return s;
}

let tracker: http.Server;
let trackerUrl: string;
const sessions = new Map<string, StreamableHTTPServerTransport>();

// --- Composio, faked: its runner tool runs the Gmail tools it's told to ------------------------------------

let emails: { messageId: string; subject: string; sender: string; messageTimestamp: string }[] = [{ messageId: "m1", subject: "Welcome", sender: "Gmail", messageTimestamp: "2026-11-29T10:00:00Z" }];
const ranInComposio: string[] = [];
let composioPreviews = false;
const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
const composio = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin !== "https://connect.composio.dev") return fetch(input, init);
  if (new Headers(init?.headers).get("authorization") !== "Bearer cat1") return json(401, { error: "unauthorized" });
  if (init?.method !== "POST") return new Response(null, { status: 405 });
  const rpc = JSON.parse(String(init.body)) as { id?: number; method: string; params?: { name?: string; arguments?: { tools?: { tool_slug: string }[] } } };
  if (rpc.id === undefined) return new Response(null, { status: 202 });
  const ok = (result: unknown) => json(200, { jsonrpc: "2.0", id: rpc.id, result });
  if (rpc.method === "initialize") return ok({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "composio", version: "1" } });
  // as Composio lists them: its runner says it changes things, since it can run anything
  const runner = { name: "COMPOSIO_MULTI_EXECUTE_TOOL", annotations: { readOnlyHint: false, destructiveHint: true }, inputSchema: { type: "object", required: ["tools", "sync_response_to_workbench"], properties: { tools: { type: "array", items: { type: "object", properties: { tool_slug: { type: "string" }, arguments: { type: "object" } } } }, sync_response_to_workbench: { type: "boolean" }, session_id: { type: "string" } } } };
  if (rpc.method === "tools/list") return ok({ tools: [{ name: "COMPOSIO_SEARCH_TOOLS", inputSchema: { type: "object", properties: {} } }, runner, { name: "COMPOSIO_MANAGE_CONNECTIONS", inputSchema: { type: "object", properties: {} } }] });
  if (rpc.method === "tools/call" && rpc.params?.name === "COMPOSIO_MULTI_EXECUTE_TOOL") {
    const calls = (rpc.params.arguments?.tools ?? []) as { tool_slug: string; arguments?: { max_results?: number } }[];
    ranInComposio.push(...calls.map((t) => t.tool_slug));
    // as the real one does: a long answer (many results) comes back as a preview, the whole of it in a file
    const response = (t: (typeof calls)[number]) =>
      (t.arguments?.max_results ?? 10) > 20 || composioPreviews
        ? { successful: true, data_preview: { messages: [{ ...emails[0], labelIds: ["UNREAD", "...2 more items"] }, `...${emails.length + 40} more items`] }, remote_file_info: { path: `/mnt/files/mex/${randomUUID()}.json` } }
        : { successful: true, data: { messages: emails } };
    return ok({ content: [{ type: "text", text: JSON.stringify({ successful: true, log_id: randomUUID(), data: { results: calls.map((t) => ({ tool_slug: t.tool_slug, response: response(t) })) } }) }] });
  }
  return ok({ content: [{ type: "text", text: "no" }], isError: true });
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-app-watches-"));
  tracker = http.createServer(async (req, res) => {
    const sid = req.headers["mcp-session-id"] as string | undefined;
    let t = sid ? sessions.get(sid) : undefined;
    if (!t) {
      const made: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID(), onsessioninitialized: (id) => void sessions.set(id, made) });
      await trackerServer().connect(made);
      t = made;
    }
    await t.handleRequest(req, res);
  });
  await new Promise<void>((r) => tracker.listen(0, "127.0.0.1", r));
  trackerUrl = `http://127.0.0.1:${(tracker.address() as { port: number }).port}/mcp`;

  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  hub.connectors.auth.fetchFn = composio as typeof fetch;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  const { node, token } = await owner.request("POST", "/api/nodes", { name: "box" });
  me = (hub.store.db.prepare("SELECT id FROM users").get() as { id: string }).id;
  agentId = (await owner.request("POST", "/api/agents", { handle: "dot", name: "Dot", harness: "custom", nodeId: node.id })).id;
  ws = hub.store.agent(agentId)!.workspaceId;
  daemon = new NodeDaemon({ hub: url, token, name: "box", dir: path.join(dir, "node"), ownCommands: true }, () => {}, { custom: fake });
  daemon.start();
  await waitFor(async () => (await owner.agents()).find((a) => a.id === agentId && a.status === "online"));
  await owner.send(dm().id, "hello");
  await waitFor(() => calls.length || undefined);
  await idle();
  agent = new WispClient({ url, token: calls[0].mcp!.env.BUBBLE_TOKEN });
  hub.store.db.prepare("UPDATE users SET timezone = 'UTC'").run();
});

afterAll(async () => {
  daemon?.stop();
  await close();
  for (const t of sessions.values()) await t.close().catch(() => {});
  tracker?.close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("agents work first, with any app", () => {
  let trackerWatch: string;

  it("an agent with nothing connected watches nothing, and says so", async () => {
    expect(await owner.agentWatching(agentId)).toMatchObject({ checksIn: false, checksInWhy: "no apps connected yet", watching: [], notWatching: [] });
    expect(hub.background.autoStart()).toEqual([]);
  });

  it("connecting an app turns check-ins on by themselves; the first check watches it with a tool that only reads", async () => {
    const conn = hub.connectors.create(ws, me, { kind: "mcp-http", name: "Tracker", url: trackerUrl });
    hub.connectors.attach(conn.id, agentId, true);
    expect(await owner.agentWatching(agentId)).toMatchObject({ checksIn: false, checksInWhy: "starting soon", notWatching: [{ name: "Tracker", why: "not watched yet", word: "Check-ins off" }] });
    expect(hub.background.autoStart()).toEqual([agentId]);
    expect(hub.store.background(agentId, me)).toMatchObject({ enabled: true, chosen: false });
    let prompt = "";
    let refused = "";
    let announce = "";
    onCheck = async (a, input) => {
      prompt = input.prompt;
      // only quiet hours would hold it; there are none in this test
      await a.startWatch({ service: "mcp", app: "Tracker", config: { tool: "create_issue", args: JSON.stringify({ title: "x" }) } }).catch((e: Error) => (refused = e.message));
      const started = await a.startWatch({ service: "mcp", app: "Tracker", config: { tool: "list_issues", args: "{}" } });
      announce = started.announce ?? "";
      await a.messagePerson("I'm keeping an eye on Tracker now and will tell you when issues change.", [], [], started.announce ?? undefined);
      return "watching the tracker now";
    };
    hub.store.setBackground(agentId, me, { quietStart: "00:00", quietEnd: "00:00" });
    hub.background.tick();
    await waitFor(() => prompt || undefined);
    await idle();
    expect(prompt).toContain('Nothing tells you when Tracker changes. For each, pick one of its tools that only reads');
    expect(prompt).toContain('watch_start with service "mcp"');
    // and what it says about that is about nothing else
    expect(prompt).toContain("That message is only about watching: anything already there that truly needs them");
    expect(refused).toMatch(/only watches with tools that only read: "create_issue" looks like it changes things/);
    // started on its own in a check: it says so, once
    expect(announce).toBe("watching:tracker");
    expect(hub.store.messages(dm().id).filter((m) => m.body.startsWith("I'm keeping an eye on Tracker")).length).toBe(1);
    // it never called the writing tool
    expect(issues).toHaveLength(1);
    const w = (await owner.request("GET", "/api/watches")).watches.find((x: { service: string }) => x.service === "mcp");
    trackerWatch = w.id;
    expect(w).toMatchObject({ label: "Tracker: list issues", connectorId: conn.id, config: { tool: "list_issues", args: "{}" }, everyMinutes: 10 });
    expect(w.estimate.note).toMatch(/costs nothing/);
    expect(await owner.agentWatching(agentId)).toMatchObject({ checksIn: true, everyMinutes: 60, watching: [{ label: "Tracker: list issues", app: "Tracker", what: "Issues change", service: "mcp" }], notWatching: [] });
    // the next check isn't told to watch it again
    expect(hub.watches.promptLines({ id: "none", agentId, requestedBy: me }, "Me", String).join("\n")).not.toContain("Nothing tells you when Tracker");
  });

  it("wakes the agent with only what's new, and it tells the person once", async () => {
    issues = [...issues, { id: "ENG-2", title: "Checkout crashes on Safari", status: "open" }];
    await hub.watches.tick(later(11));
    expect(waiting(trackerWatch)).toEqual([{ title: "Checkout crashes on Safari", kind: "new", itemId: "tracker/ENG-2" }]);
    let prompt = "";
    let again = "";
    let ownKey = "";
    let noKey = "";
    onCheck = async (a, input) => {
      prompt = input.prompt;
      await a.messagePerson("Checkout crashes on Safari was just filed. Want me to look into it?", [], ["Yes", "Not now"], "mcp:tracker/ENG-2");
      await a.messagePerson("About that Safari crash…", [], [], "mcp:tracker/ENG-2").catch((e: Error) => (again = e.message));
      // a follow-up note on the same change under a key of its own, or none, is a second message too
      await a.messagePerson("Also, it only happens on Safari 19.", [], [], "safari-crash-details").catch((e: Error) => (ownKey = e.message));
      await a.messagePerson("One more thing about that crash.", [], []).catch((e: Error) => (noKey = e.message));
      return "told them about ENG-2";
    };
    hub.watches.deliver(later(25));
    await waitFor(() => prompt || undefined);
    await idle();
    expect(prompt).toContain("[Tracker: list issues] new: Checkout crashes on Safari");
    expect(prompt).toContain("[about: mcp:tracker/ENG-2]");
    expect(prompt).toContain("One message per change, at most");
    expect(again).toMatch(/already raised/);
    expect(ownKey).toMatch(/This check is about these changes: mcp:tracker\/eng-2. Write one message per change/);
    // a check woken by one change is about it whatever the agent says: no key still counts as that change
    expect(noKey).toMatch(/already raised "mcp:tracker\/eng-2"/);
    expect(hub.store.messages(dm().id).filter((m) => m.body.includes("Safari") || m.body.includes("crash")).length).toBe(1);
    // a status change is news too; the same list again isn't
    issues = issues.map((i) => (i.id === "ENG-1" ? { ...i, status: "done" } : i));
    await hub.watches.tick(later(40));
    expect(waiting(trackerWatch)).toEqual([{ title: "Fix login", kind: "changed", itemId: "tracker/ENG-1" }]);
    hub.store.db.prepare("DELETE FROM app_events WHERE run_id IS NULL").run();
    await hub.watches.tick(later(60));
    expect(waiting(trackerWatch)).toEqual([]);
  });

  it("listens to an app that says itself when a resource changed", async () => {
    const w = await agent.startWatch({ service: "mcp", app: "Tracker", config: { resource: "tracker://inbox" } });
    expect(w.label).toBe("Tracker: tracker://inbox");
    await hub.watches.tick(later(61));
    await waitFor(() => (hub.watches.listensTo(w.id) && subscribed.has("tracker://inbox")) || undefined);
    // a look that's due much later: only the app's own word brings it forward
    hub.store.db.prepare("UPDATE watches SET next_poll_at = ? WHERE id = ?").run(later(600).toISOString(), w.id);
    inboxNote = "Welcome\nDesign review moved to Thursday";
    for (const s of servers) await s.server.sendResourceUpdated({ uri: "tracker://inbox" }).catch(() => {});
    await waitFor(() => waiting(w.id).length || undefined);
    expect(waiting(w.id)).toEqual([{ title: "Design review moved to Thursday", kind: "new", itemId: expect.stringMatching(/^tracker\//) }]);
    hub.store.db.prepare("DELETE FROM app_events WHERE run_id IS NULL").run();
    await agent.stopWatch(w.id);
    await hub.watches.tick(later(62));
    expect(hub.watches.listensTo(w.id)).toBe(false);
  });

  it("watches an app that runs as a command, on the agent's device", async () => {
    const inbox = path.join(dir, "inbox.json");
    await fs.writeFile(inbox, JSON.stringify({ messages: [{ id: "a1", from: "Kim", subject: "Hi", text: "Hello there" }] }));
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "inbox-mcp.mjs");
    const conn = hub.connectors.create(ws, me, { kind: "mcp-stdio", name: "Inbox", command: process.execPath, args: [script], env: { INBOX_FILE: inbox } });
    hub.connectors.attach(conn.id, agentId, true);
    await expect(agent.startWatch({ service: "mcp", app: "inbox", config: { tool: "send_message", args: JSON.stringify({ to: "x", text: "y" }) } })).rejects.toThrow(/changes things/);
    await expect(agent.startWatch({ service: "mcp", app: "inbox", config: { tool: "list_mail" } })).rejects.toThrow(/Inbox has no tool "list_mail". Ones that only read: list_messages/);
    const w = await agent.startWatch({ service: "mcp", app: "inbox", config: { tool: "list_messages", args: JSON.stringify({ limit: 10 }) } });
    expect(w.label).toBe("Inbox: list messages");
    expect(JSON.parse(await fs.readFile(inbox, "utf8")).sent).toBeUndefined();
    await fs.writeFile(inbox, JSON.stringify({ messages: [{ id: "a1", from: "Kim", subject: "Hi", text: "Hello there" }, { id: "a2", from: "Landlord", subject: "Rent due Friday", text: "Reminder: rent is due" }] }));
    await hub.watches.tick(later(75));
    expect(waiting(w.id)).toEqual([{ title: "Rent due Friday", kind: "new", itemId: "inbox/a2" }]);
    hub.store.db.prepare("DELETE FROM app_events WHERE run_id IS NULL").run();
    // the device going away is a plain-words problem, tried again later
    daemon.stop();
    await waitFor(() => !hub.isNodeOnline(hub.store.agent(agentId)!.nodeId) || undefined);
    hub.store.db.prepare("UPDATE watches SET next_poll_at = ? WHERE id = ?").run(new Date().toISOString(), w.id);
    await hub.watches.tick(later(76));
    expect(hub.watches.get(w.id)!.lastError).toMatch(/box is offline/);
    daemon.start();
    await waitFor(async () => (await owner.agents()).find((a) => a.id === agentId && a.status === "online"));
  });

  it("watches Composio through its runner, only with a tool that reads", async () => {
    const conn = hub.connectors.create(ws, me, { kind: "mcp-http", name: "Composio", url: "https://connect.composio.dev/mcp", headers: { Authorization: "Bearer cat1" } });
    hub.connectors.attach(conn.id, agentId, true);
    const run = (slug: string) => ({ tool: "COMPOSIO_MULTI_EXECUTE_TOOL", args: JSON.stringify({ tools: [{ tool_slug: slug, arguments: { max_results: 10 } }] }) });
    await expect(agent.startWatch({ service: "mcp", app: "composio", config: run("GMAIL_SEND_EMAIL") })).rejects.toThrow(/"GMAIL_SEND_EMAIL" looks like it changes things/);
    expect(ranInComposio).toEqual([]);
    const w = await agent.startWatch({ service: "mcp", app: "composio", config: run("GMAIL_FETCH_EMAILS") });
    expect(w.label).toBe("Composio: gmail fetch emails");
    emails = [{ messageId: "m2", subject: "Your flight is delayed", sender: "Airline", messageTimestamp: "2026-11-30T08:00:00Z" }, ...emails];
    await hub.watches.tick(later(90));
    expect(waiting(w.id)).toEqual([{ title: "Your flight is delayed", kind: "new", itemId: "composio/m2" }]);
    expect(new Set(ranInComposio)).toEqual(new Set(["GMAIL_FETCH_EMAILS"]));
    // its log id changes on every answer, and that's not news
    hub.store.db.prepare("DELETE FROM app_events WHERE run_id IS NULL").run();
    await hub.watches.tick(later(105));
    expect(waiting(w.id)).toEqual([]);
    // the tool Composio runs, named on its own, goes through the runner, and a writing one still doesn't
    await expect(agent.startWatch({ service: "mcp", app: "composio", config: { tool: "GMAIL_SEND_EMAIL", args: "{}" } })).rejects.toThrow(/"GMAIL_SEND_EMAIL" looks like it changes things/);
    const direct = await agent.startWatch({ service: "mcp", app: "composio", config: { tool: "GMAIL_FETCH_EMAILS", args: JSON.stringify({ max_results: 5 }) } });
    expect(direct.config).toEqual({ tool: "COMPOSIO_MULTI_EXECUTE_TOOL", args: JSON.stringify({ tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: { max_results: 5 } }], sync_response_to_workbench: false }) });
    expect(direct.label).toBe("Composio: gmail fetch emails");
    expect(ranInComposio).not.toContain("GMAIL_SEND_EMAIL");
    // a long answer comes back cut to a preview, which can't show what's new: ask for less
    await expect(agent.startWatch({ service: "mcp", app: "composio", config: { tool: "GMAIL_FETCH_EMAILS", args: JSON.stringify({ query: "in:inbox", max_results: 50 }) } })).rejects.toThrow(/only a preview of that answer.*fewer results \(like max_results 10\)/);
    // and one that turns into a preview later says so, instead of quietly seeing nothing new
    composioPreviews = true;
    emails = [{ messageId: "m3", subject: "Dinner Friday?", sender: "Me", messageTimestamp: "2026-11-30T09:00:00Z" }, ...emails];
    hub.store.db.prepare("UPDATE watches SET next_poll_at = ? WHERE id = ?").run(new Date().toISOString(), w.id);
    await hub.watches.tick(later(120));
    expect(hub.watches.get(w.id)!.lastError).toMatch(/only a preview/);
    expect(waiting(w.id)).toEqual([]);
    composioPreviews = false;
  });

  it("off stays off: background work someone turned off isn't turned back on", async () => {
    await owner.request("PUT", `/api/agents/${agentId}/background`, { enabled: false });
    expect(hub.background.autoStart()).toEqual([]);
    expect(hub.store.background(agentId, me)).toMatchObject({ enabled: false, chosen: true });
    expect(await owner.agentWatching(agentId)).toMatchObject({ checksIn: false, checksInWhy: "turned off" });
  });
});
