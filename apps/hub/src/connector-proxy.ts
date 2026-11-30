import { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { RUN_HEADER, classifyHttp, type ActionRequest, type ToolHints } from "@bubble-ai/core";
import { bearer, resolveToken } from "./auth.ts";
import { ExecuteError } from "./gate.ts";
import type { Hub } from "./hub.ts";

/**
 * The hub's side of an agent's http (MCP) connector. The agent's harness talks to
 * /mcp/agents/<agent>/connectors/<connector> with the agent's own token; the hub forwards each
 * message to the app with the app's real token, which never leaves the hub. Every `tools/call` is
 * asked of the action gate first: reads and drafts go straight through, a send or delete nobody
 * asked for is answered here ("waiting for a person's OK") and never reaches the app.
 *
 * Everything else passes through untouched, streamed both ways, so sessions, server-sent events
 * and newer protocol versions keep working.
 */

/** Request headers the app needs to see from the harness (its own auth is replaced by the app's). */
const PASS_REQ = ["accept", "content-type", "mcp-session-id", "mcp-protocol-version", "last-event-id"];
/** Response headers the harness needs to see from the app. */
const PASS_RES = ["content-type", "mcp-session-id", "mcp-protocol-version", "cache-control"];

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: { name?: unknown; arguments?: unknown } };

export function registerConnectorProxy(app: FastifyInstance, hub: Hub) {
  const { store } = hub;
  /** what each app said about its tools (read-only, destructive), from its tools/list answers */
  const hints = new Map<string, ToolHints>();

  /** The agent token (or its device's) the harness sent, for this agent only. */
  function agentOf(req: FastifyRequest, agentId: string) {
    const p = resolveToken(store.db, bearer(req.headers.authorization));
    if (!p) return null;
    const agent = store.agent(agentId);
    if (!agent || agent.workspaceId !== p.workspaceId) return null;
    if (p.kind === "agent" && p.subjectId === agent.id) return agent;
    if (p.kind === "node" && agent.nodeId === p.subjectId) return agent;
    return null;
  }

  const handle = async (req: FastifyRequest<{ Params: { agentId: string; connectorId: string } }>, reply: FastifyReply) => {
    const { agentId, connectorId } = req.params;
    const agent = agentOf(req, agentId);
    if (!agent) return reply.code(401).send({ error: "this needs the agent's own token" });
    const conn = hub.connectors.agentConnector(agent.id, connectorId);
    const up = conn ? hub.connectors.upstream(connectorId) : null;
    if (!conn || !up) return reply.code(404).send({ error: "this agent doesn't have that connected app" });

    const body = req.method === "POST" ? (req.body as Rpc | Rpc[] | undefined) : undefined;
    const msgs = Array.isArray(body) ? body : body && typeof body === "object" ? [body] : [];
    const calls = msgs.filter((m) => m.method === "tools/call");
    if (calls.length) {
      // an old-style batch with a call in it: one call at a time, so each can be checked and answered
      if (Array.isArray(body)) return reply.code(400).send(msgs.filter((m) => m.id !== undefined).map((m) => ({ jsonrpc: "2.0", id: m.id ?? null, error: { code: -32600, message: "send tool calls one at a time" } })));
      const call = calls[0];
      const tool = typeof call.params?.name === "string" ? call.params.name : "";
      const args = call.params?.arguments ?? {};
      let verdict;
      try {
        verdict = await hub.gate.decide({ agentId: agent.id, runHeader: req.headers[RUN_HEADER], via: "mcp", connectorId, connectorName: conn.name, tool, args, hints: hints.get(`${connectorId}:${tool}`) ?? null });
      } catch (err) {
        // nowhere to ask (no conversation): nothing runs
        return sendRpc(reply, req, call.id ?? null, `Not done: ${(err as Error).message}.`, true);
      }
      if (!verdict.allow) return sendRpc(reply, req, call.id ?? null, verdict.text, false);
    }

    // refresh a sign-in that's about to run out before using it
    await hub.connectors.prepare(agent.id).catch(() => {});
    const fresh = hub.connectors.upstream(connectorId) ?? up;
    const headers: Record<string, string> = { ...fresh.headers };
    for (const h of PASS_REQ) {
      const v = req.headers[h];
      if (typeof v === "string") headers[h] = v;
    }
    let res: Response;
    try {
      res = await fetch(fresh.url, { method: req.method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10 * 60_000) });
    } catch (err) {
      return reply.code(502).send({ error: `couldn't reach ${conn.name}: ${(err as Error).message}` });
    }
    reply.code(res.status);
    for (const h of PASS_RES) {
      const v = res.headers.get(h);
      if (v) reply.header(h, v);
    }
    // the tool list is read whole, to learn which tools the app says only read
    if (msgs.some((m) => m.method === "tools/list") && res.body) {
      const text = await res.text();
      for (const t of toolsIn(text)) hints.set(`${connectorId}:${t.name}`, t.annotations ?? {});
      return reply.send(text);
    }
    if (!res.body) return reply.send();
    return reply.send(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream));
  };

  app.post("/mcp/agents/:agentId/connectors/:connectorId", handle);
  app.get("/mcp/agents/:agentId/connectors/:connectorId", handle);
  app.delete("/mcp/agents/:agentId/connectors/:connectorId", handle);

  // a local app's call, asked by bubble-ai-gate on the agent's device before the app sees it
  app.post("/api/gate/check", async (req, reply) => {
    const p = resolveToken(store.db, bearer(req.headers.authorization));
    const agent = p?.kind === "agent" ? store.agent(p.subjectId) : undefined;
    if (!agent || agent.workspaceId !== p!.workspaceId) return reply.code(401).send({ error: "agents only" });
    const body = (req.body ?? {}) as { connectorId?: unknown; tool?: unknown; args?: unknown; hints?: unknown };
    const conn = typeof body.connectorId === "string" ? hub.connectors.agentConnector(agent.id, body.connectorId) : null;
    if (!conn || conn.kind !== "mcp-stdio" || typeof body.tool !== "string") return reply.code(404).send({ error: "this agent doesn't have that connected app" });
    const h = body.hints && typeof body.hints === "object" ? (body.hints as ToolHints) : null;
    try {
      const v = await hub.gate.decide({ agentId: agent.id, runHeader: req.headers[RUN_HEADER], via: "local", connectorId: conn.id, connectorName: conn.name, tool: body.tool, args: body.args ?? {}, hints: h });
      return v.allow ? { allow: true } : { allow: false, text: v.text };
    } catch (err) {
      return { allow: false, text: `Not done: ${(err as Error).message}.` };
    }
  });

  // --- the key proxy: an API key's requests, with the key added here -----------------------------------
  //
  // An agent with an API key that has an address gets $<APP>_URL (this route) and $<APP>_TOKEN (its own
  // token) instead of the key. GET and HEAD go straight through; anything else is asked of the gate.
  void app.register(async (scope) => {
    // bodies pass through as they came, whatever their type
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: 20 * 1024 * 1024 }, (_req, body, done) => done(null, body));
    scope.all("/proxy/agents/:agentId/:connectorId/*", async (req, reply) => {
      const { agentId, connectorId } = req.params as { agentId: string; connectorId: string; "*": string };
      const agent = agentOf(req, agentId);
      if (!agent) return reply.code(401).send({ error: "this needs the agent's own token" });
      // the app_request tool names the app as the agent knows it ("fakepay"); $<APP>_URL has its id
      const id = hub.connectors.agentConnector(agent.id, connectorId) ? connectorId : (hub.connectors.agentApi(agent.id, decodeURIComponent(connectorId)) ?? connectorId);
      const conn = hub.connectors.agentConnector(agent.id, id);
      const up = conn?.kind === "secret" ? hub.connectors.upstream(id) : null;
      if (!conn || !up) return reply.code(404).send({ error: "this agent doesn't have that API key" });
      const rest = (req.params as { "*": string })["*"] ?? "";
      const path = `/${rest}`.replace(/\/{2,}/g, "/");
      const query = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
      const raw = Buffer.isBuffer(req.body) ? (req.body as Buffer) : undefined;
      const contentType = typeof req.headers["content-type"] === "string" ? req.headers["content-type"] : "";
      const cls = classifyHttp(req.method, path);
      if (cls.kind === "commit") {
        const text = raw?.toString("utf8") ?? "";
        let body: unknown = text;
        if (/json/i.test(contentType)) {
          try {
            body = JSON.parse(text);
          } catch {}
        } else if (/x-www-form-urlencoded/i.test(contentType)) body = Object.fromEntries(new URLSearchParams(text));
        let v;
        try {
          v = await hub.gate.decide({ agentId: agent.id, runHeader: req.headers[RUN_HEADER], via: "http", connectorId: id, connectorName: conn.name, tool: `${req.method} ${path}`, args: { method: req.method, path, query, body, contentType }, cls });
        } catch (err) {
          return reply.code(409).send({ error: `Not done: ${(err as Error).message}.`, held: true });
        }
        if (!v.allow) return reply.code(409).send({ error: v.text, held: true, approvalId: v.approvalId });
      }
      const res = await upstreamFetch(up, req.method, path + query, contentType, raw, req.headers.accept);
      if ("error" in res) return reply.code(502).send({ error: `couldn't reach ${conn.name}: ${res.error}` });
      reply.code(res.status);
      for (const h of ["content-type", "cache-control", "location", "retry-after"]) {
        const val = res.headers.get(h);
        if (val) reply.header(h, val);
      }
      return reply.send(res.body ? Readable.fromWeb(res.body as import("node:stream/web").ReadableStream) : undefined);
    });
  });

  // a yes to a held API request: the hub makes exactly that request, once, with the key
  hub.gate.setExecutor("http", async (req: ActionRequest, agent) => {
    const up = hub.connectors.upstream(req.connectorId);
    if (!up || !hub.connectors.agentConnector(agent.id, req.connectorId)) throw new ExecuteError(`${req.connectorName} isn't connected for this agent any more`, false);
    const a = req.args as { method: string; path: string; query: string; body: unknown; contentType: string };
    const raw = a.body === undefined || a.body === "" ? undefined : Buffer.from(typeof a.body === "string" ? a.body : /x-www-form-urlencoded/i.test(a.contentType) ? new URLSearchParams(a.body as Record<string, string>).toString() : JSON.stringify(a.body));
    const res = await upstreamFetch(up, a.method, a.path + a.query, a.contentType, raw, "application/json");
    if ("error" in res) throw new ExecuteError(res.error, res.reached);
    const text = (await res.text()).slice(0, 2000);
    // the API said no: it didn't happen
    if (res.status >= 400 && res.status < 500) throw new ExecuteError(`${res.status}: ${text.slice(0, 300)}`, false);
    if (res.status >= 500) throw new ExecuteError(`${res.status}: ${text.slice(0, 300)}`, true);
    return `${res.status} ${text}`.trim();
  });

  // a person said yes to a held call: the hub makes exactly that call, once, with the app's token
  hub.gate.setExecutor("mcp", async (req: ActionRequest, agent) => {
    await hub.connectors.prepare(agent.id).catch(() => {});
    const up = hub.connectors.upstream(req.connectorId);
    if (!up || !hub.connectors.agentConnector(agent.id, req.connectorId)) throw new ExecuteError(`${req.connectorName} isn't connected for this agent any more`, false);
    return callTool(up, req.tool, req.args);
  });
}

/** A request to an API key's address, with the key's headers. The error says whether it may have arrived. */
async function upstreamFetch(up: { url: string; headers: Record<string, string> }, method: string, pathAndQuery: string, contentType: string, body: Buffer | undefined, accept: string | undefined): Promise<Response | { error: string; reached: boolean }> {
  const base = up.url.replace(/\/+$/, "");
  const headers: Record<string, string> = { ...up.headers };
  if (contentType) headers["content-type"] = contentType;
  if (accept) headers.accept = accept;
  try {
    return await fetch(base + pathAndQuery, { method, headers, body: method === "GET" || method === "HEAD" || !body ? undefined : new Uint8Array(body), redirect: "manual", signal: AbortSignal.timeout(120_000) });
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    // refused or not found: it never left; a timeout or a dropped connection may have arrived
    const never = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"].includes(e.cause?.code ?? "");
    return { error: e.message, reached: !never };
  }
}

/** One JSON-RPC answer the hub gives itself, in the form the harness asked for (JSON or a one-event stream). */
function sendRpc(reply: FastifyReply, req: FastifyRequest, id: string | number | null, text: string, isError: boolean) {
  const msg = { jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError } };
  const accept = String(req.headers.accept ?? "");
  if (accept.includes("application/json") || !accept.includes("text/event-stream")) return reply.code(200).header("content-type", "application/json").send(msg);
  return reply.code(200).header("content-type", "text/event-stream").header("cache-control", "no-cache").send(`event: message\ndata: ${JSON.stringify(msg)}\n\n`);
}

/** The tools in a tools/list answer, given as JSON or as server-sent events. */
export function toolsIn(text: string): { name: string; annotations?: ToolHints }[] {
  const bodies = text.trimStart().startsWith("{") || text.trimStart().startsWith("[") ? [text] : text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
  const out: { name: string; annotations?: ToolHints }[] = [];
  for (const b of bodies) {
    try {
      const j = JSON.parse(b) as unknown;
      for (const m of Array.isArray(j) ? j : [j]) {
        const tools = (m as { result?: { tools?: unknown } })?.result?.tools;
        if (Array.isArray(tools)) for (const t of tools) if (t && typeof t.name === "string") out.push({ name: t.name, annotations: t.annotations });
      }
    } catch {}
  }
  return out;
}

/** Make one tool call to an http MCP app, as its own short session. */
async function callTool(up: { url: string; headers: Record<string, string> }, name: string, args: unknown): Promise<string> {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const client = new Client({ name: "bubble-ai-hub", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(up.url), { requestInit: { headers: up.headers } });
  try {
    await client.connect(transport);
  } catch (err) {
    throw new ExecuteError(`couldn't reach the app (${(err as Error).message})`, false);
  }
  try {
    const r = (await client.callTool({ name, arguments: (args ?? {}) as Record<string, unknown> }, undefined, { timeout: 120_000 })) as { content?: { type: string; text?: string }[]; isError?: boolean };
    const text = (r.content ?? []).map((c) => (c.type === "text" ? (c.text ?? "") : `[${c.type}]`)).join("\n").trim() || "done";
    // the app answered that it didn't do it: a plain failure, safe to say so
    if (r.isError) throw new ExecuteError(text.slice(0, 500), false);
    return text;
  } catch (err) {
    if (err instanceof ExecuteError) throw err;
    // the call went out and no answer came back: it may have happened
    throw new ExecuteError((err as Error).message, true);
  } finally {
    await client.close().catch(() => {});
  }
}
