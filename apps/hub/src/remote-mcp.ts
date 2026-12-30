import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { envVar } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { z } from "zod";
import type { Caller } from "./api.ts";
import { bearer, id, issueToken, now, resolveToken, sha, sweepHarnessTokens } from "./auth.ts";
import type { Hub } from "./hub.ts";
import { CONNECTOR_PORT, type Reach } from "./reach.ts";

/**
 * The remote MCP endpoint: `/mcp` speaks Streamable HTTP with the same tools as wisp-mcp, for
 * cloud MCP clients that connect by URL (Grok connectors, ChatGPT connectors, Claude custom
 * connectors). They sign in with OAuth 2.1 as the MCP spec describes: protected-resource and
 * authorization-server metadata, dynamic client registration, PKCE, and a consent page in the web
 * app where the person picks which agent the client acts as.
 *
 * An access token is an ordinary agent token (made by the person who approved, expiring after an
 * hour), so everything an agent may or may not do applies unchanged. A grant (the refresh token)
 * lasts until it's revoked on the agent's page, or the agent is removed.
 */

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { user?: boolean; member?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
  /** the person whose own device an agent runs on, who alone may connect to it */
  deviceOwnerOf(agent: NonNullable<ReturnType<Hub["store"]["agent"]>>): string | null;
}

const ACCESS_TTL_S = 3600;
const CODE_TTL_MS = 5 * 60_000;
const REQUEST_TTL_MS = 15 * 60_000;
const SESSION_IDLE_MS = 60 * 60_000;
const MAX_SESSIONS = 200;
/** sign-in requests waiting for someone to allow them; anyone can start one, so they're capped */
const MAX_PENDING = 500;
/** addresses remembered for the registration limit, and apps registered but never approved */
const MAX_REGISTRATION_KEYS = 5000;
const MAX_UNAPPROVED_CLIENTS = 1000;
const grantLabel = (grantId: string) => `oauth:${grantId}`;

/** This hub as the caller reached it (behind a tunnel or Tailscale, its public https address). */
export function publicOrigin(req: FastifyRequest): string {
  const fixed = envVar("PUBLIC_URL")?.replace(/\/+$/, "");
  if (fixed) return fixed;
  const first = (v: unknown) => (typeof v === "string" ? v.split(",")[0].trim() : "");
  const host = first(req.headers["x-forwarded-host"]) || req.headers.host || "localhost";
  let proto = first(req.headers["x-forwarded-proto"]) || req.protocol;
  // Tailscale Serve and Funnel only ever serve https
  if (/\.ts\.net(:\d+)?$/i.test(host)) proto = "https";
  return `${proto}://${host}`;
}

/**
 * Who this hub says it is to an OAuth client. Through the connector door (Tailscale Funnel on
 * CONNECTOR_PORT) that's the door's public address, even for requests that reach the same
 * computer by its private Tailscale address, such as the consent page approving a sign-in.
 */
export async function oauthIssuer(req: FastifyRequest, reach: Pick<Reach, "connectorUrl">): Promise<string> {
  const o = publicOrigin(req);
  if (!/\.ts\.net(:\d+)?$/i.test(new URL(o).host)) return o;
  const door = await reach.connectorUrl().catch(() => null);
  return door && new URL(door).hostname === new URL(o).hostname ? door : o;
}

/**
 * Where the person approves a sign-in. Behind the connector door it's the private Tailscale
 * address, so only the paths cloud servers call are public and Bubble AI's own pages never are.
 */
function authorizeOrigin(issuer: string): string {
  const u = new URL(issuer);
  return u.hostname.endsWith(".ts.net") && u.port === String(CONNECTOR_PORT) ? `https://${u.hostname}` : issuer;
}

const isLoopback = (host: string) => host === "localhost" || host === "127.0.0.1" || host === "[::1]";

/** Where a client may be sent back to: https, http on this machine, or an app's own scheme. */
export function validRedirectUri(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (["javascript:", "data:", "file:", "vbscript:", "about:", "blob:"].includes(u.protocol)) return false;
  if (u.protocol === "http:") return isLoopback(u.hostname);
  return true;
}

/** A redirect_uri from an authorization request matches a registered one (any port on loopback, as OAuth 2.1 allows). */
function redirectMatches(registered: string[], given: string): boolean {
  if (registered.includes(given)) return true;
  let g: URL;
  try {
    g = new URL(given);
  } catch {
    return false;
  }
  if (g.protocol !== "http:" || !isLoopback(g.hostname)) return false;
  return registered.some((r) => {
    try {
      const u = new URL(r);
      return u.protocol === "http:" && u.hostname === g.hostname && u.pathname === g.pathname && u.search === g.search;
    } catch {
      return false;
    }
  });
}

const pkce = (verifier: string) => crypto.createHash("sha256").update(verifier).digest("base64url");
const random = () => crypto.randomBytes(32).toString("base64url");
const safeEqual = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

interface ClientRow {
  id: string;
  secret_hash: string | null;
  name: string;
  redirect_uris_json: string;
  auth_method: string;
}
interface Pending {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string | undefined;
  challenge: string;
  scope: string;
  expires: number;
}
interface Code {
  clientId: string;
  redirectUri: string;
  challenge: string;
  agentId: string;
  userId: string;
  workspaceId: string;
  scope: string;
  expires: number;
}
/**
 * The MCP SDK and Bubble AI's MCP server, loaded when the first cloud client opens a session: only
 * `/mcp` needs them, and they were about a third of everything the hub loads to start.
 */
const loadMcp = async () => {
  const [{ StreamableHTTPServerTransport }, { isInitializeRequest }, { createWispMcp }] = await Promise.all([
    import("@modelcontextprotocol/sdk/server/streamableHttp.js"),
    import("@modelcontextprotocol/sdk/types.js"),
    import("@bubble-ai/mcp/src/server.ts"),
  ]);
  return { StreamableHTTPServerTransport, isInitializeRequest, createWispMcp };
};

interface Session {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  agentId: string;
  /** the connection that opened it; another connection to the same agent can't use it */
  grant: string;
  /** the latest access token the client used; the session's own calls into the API use it */
  auth: { token: string };
  lastSeen: number;
}

const REGISTER = z.object({
  redirect_uris: z.array(z.string().max(2000)).min(1).max(20),
  client_name: z.string().max(200).optional(),
  token_endpoint_auth_method: z.enum(["none", "client_secret_post", "client_secret_basic"]).optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
});

export function registerRemoteMcp(app: FastifyInstance, hub: Hub, h: Helpers) {
  const { store } = hub;
  const db = store.db;
  const pending = new Map<string, Pending>();
  const codes = new Map<string, Code>();
  const sessions = new Map<string, Session>();
  /** The connection (grant) an access token belongs to, from its label. */
  const grantOf = (token: string) => (db.prepare("SELECT label FROM tokens WHERE hash = ?").get(sha(token)) as { label: string } | undefined)?.label ?? "";
  const registrations = new Map<string, number[]>();

  const sweep = () => {
    const t = Date.now();
    for (const [k, v] of pending) if (v.expires < t) pending.delete(k);
    for (const [k, v] of codes) if (v.expires < t) codes.delete(k);
    for (const [k, s] of sessions) if (t - s.lastSeen > SESSION_IDLE_MS) void closeSession(k, s);
  };
  const timer = setInterval(sweep, 60_000);
  timer.unref();
  app.addHook("preClose", async () => {
    clearInterval(timer);
    await Promise.all([...sessions].map(([k, s]) => closeSession(k, s)));
  });

  async function closeSession(key: string, s: Session) {
    sessions.delete(key);
    await s.transport.close().catch(() => {});
    await s.server.close().catch(() => {});
  }

  // cloud clients (and browser-based ones like MCP Inspector) call these cross-origin, with bearer tokens, never cookies
  const cors = (reply: FastifyReply) => {
    const r = reply.raw;
    r.setHeader("access-control-allow-origin", "*");
    r.setHeader("access-control-allow-methods", "GET, POST, DELETE, OPTIONS");
    r.setHeader("access-control-allow-headers", "authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id");
    r.setHeader("access-control-expose-headers", "mcp-session-id, mcp-protocol-version, www-authenticate");
  };
  for (const p of ["/mcp", "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server", "/.well-known/openid-configuration", "/oauth/register", "/oauth/token"])
    app.options(p, async (_req, reply) => {
      cors(reply);
      return reply.code(204).send();
    });

  // --- metadata ------------------------------------------------------------------------------

  const issuer = (req: FastifyRequest) => oauthIssuer(req, hub.reach);
  const resourceMetadata = async (req: FastifyRequest) => {
    const o = await issuer(req);
    return { resource: `${o}/mcp`, authorization_servers: [o], bearer_methods_supported: ["header"], scopes_supported: ["agent"], resource_name: "Bubble AI" };
  };
  const serverMetadata = async (req: FastifyRequest) => {
    const o = await issuer(req);
    return {
      issuer: o,
      authorization_endpoint: `${authorizeOrigin(o)}/oauth/authorize`,
      token_endpoint: `${o}/oauth/token`,
      registration_endpoint: `${o}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      scopes_supported: ["agent"],
    };
  };
  for (const p of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"])
    app.get(p, async (req, reply) => {
      cors(reply);
      return resourceMetadata(req);
    });
  for (const p of ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"])
    app.get(p, async (req, reply) => {
      cors(reply);
      return serverMetadata(req);
    });

  // --- dynamic client registration (RFC 7591) ------------------------------------------------

  app.post("/oauth/register", async (req, reply) => {
    cors(reply);
    // anyone can register, so keep one address from filling the table
    const ip = req.ip;
    const recent = (registrations.get(ip) ?? []).filter((t) => Date.now() - t < 3600_000);
    if (recent.length >= 30) return reply.code(429).send({ error: "slow_down", error_description: "too many registrations" });
    registrations.delete(ip);
    // strangers from many addresses can't grow the list without end either (a Map keeps insertion order)
    while (registrations.size >= MAX_REGISTRATION_KEYS) registrations.delete(registrations.keys().next().value!);
    registrations.set(ip, [...recent, Date.now()]);
    const r = REGISTER.safeParse(req.body);
    if (!r.success) return reply.code(400).send({ error: "invalid_client_metadata", error_description: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
    const bad = r.data.redirect_uris.find((u) => !validRedirectUri(u));
    if (bad) return reply.code(400).send({ error: "invalid_redirect_uri", error_description: `not allowed: ${bad}` });
    // clients nobody approved within a week go away
    db.prepare("DELETE FROM oauth_clients WHERE created_at < ? AND id NOT IN (SELECT client_id FROM oauth_grants)").run(new Date(Date.now() - 7 * 86400_000).toISOString());
    const unapproved = (db.prepare("SELECT COUNT(*) AS n FROM oauth_clients WHERE id NOT IN (SELECT client_id FROM oauth_grants)").get() as { n: number }).n;
    if (unapproved >= MAX_UNAPPROVED_CLIENTS) return reply.code(429).send({ error: "slow_down", error_description: "too many apps are waiting to be approved; try again later" });
    const method = r.data.token_endpoint_auth_method ?? "none";
    const clientId = id("mcpc");
    const secret = method === "none" ? null : random();
    const name = (r.data.client_name ?? "").trim() || "An app";
    db.prepare("INSERT INTO oauth_clients (id, secret_hash, name, redirect_uris_json, auth_method, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(clientId, secret ? sha(secret) : null, name, JSON.stringify(r.data.redirect_uris), method, now());
    return reply.code(201).send({
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_name: name,
      redirect_uris: r.data.redirect_uris,
      token_endpoint_auth_method: method,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    });
  });

  const client = (clientId: unknown) => (typeof clientId === "string" ? (db.prepare("SELECT * FROM oauth_clients WHERE id = ?").get(clientId) as ClientRow | undefined) : undefined);

  // --- authorization: the consent page lives in the web app ----------------------------------

  const problem = (reply: FastifyReply, message: string) =>
    reply
      .code(400)
      .type("text/html; charset=utf-8")
      .send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Can't connect</title><body style="font-family:system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.2rem">Can't connect</h1><p>${message.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`)}</p></body>`);

  app.get("/oauth/authorize", async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const c = client(q.client_id);
    if (!c) return problem(reply, "This app isn't connected to this Bubble AI yet. Remove it in the app and add it again.");
    const registered = JSON.parse(c.redirect_uris_json) as string[];
    const redirectUri = q.redirect_uri ?? (registered.length === 1 ? registered[0] : undefined);
    if (!redirectUri || !redirectMatches(registered, redirectUri)) return problem(reply, "This app asked to return to an address it didn't register.");
    // nobody has approved this app yet, so a bad request gets a page here instead of a trip to its address
    if (q.response_type !== "code") return problem(reply, "This app asked to sign in in a way Bubble AI doesn't support.");
    if (!q.code_challenge || q.code_challenge_method !== "S256") return problem(reply, "This app has to use PKCE (S256) to connect.");
    if (q.resource) {
      let target: URL | null = null;
      try {
        target = new URL(q.resource);
      } catch {}
      if (!target || target.host !== new URL(await issuer(req)).host || target.pathname.replace(/\/+$/, "") !== "/mcp") return problem(reply, "This app asked for a different server than this Bubble AI.");
    }
    const requestId = random();
    if (pending.size >= MAX_PENDING) {
      sweep();
      // still full: drop the oldest waiting request (the app can just ask again)
      while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
    }
    pending.set(requestId, { clientId: c.id, clientName: c.name, redirectUri, state: q.state, challenge: q.code_challenge, scope: q.scope || "agent", expires: Date.now() + REQUEST_TTL_MS });
    return reply.redirect(`${publicOrigin(req)}/#/authorize/${requestId}`);
  });

  const pendingFor = (req: FastifyRequest, reply: FastifyReply) => {
    const p = pending.get((req.params as { id: string }).id);
    if (!p || p.expires < Date.now()) {
      reply.code(404).send({ error: "This sign-in link expired. Start connecting again from the app." });
      return null;
    }
    return p;
  };
  const returnTo = (p: Pending, params: Record<string, string>) => {
    const u = new URL(p.redirectUri);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    if (p.state) u.searchParams.set("state", p.state);
    return u.toString();
  };

  /** What the consent page shows: which app, and where it sends you back to. */
  app.get("/api/oauth/requests/:id", async (req, reply) => {
    if (!h.need(req, reply, { member: true })) return;
    const p = pendingFor(req, reply);
    if (!p) return;
    const u = new URL(p.redirectUri);
    return { client: p.clientName, returnsTo: u.protocol === "https:" || u.protocol === "http:" ? u.host : u.protocol.replace(/:$/, "") };
  });

  app.post("/api/oauth/requests/:id/approve", async (req, reply) => {
    const c = h.need(req, reply, { member: true });
    if (!c) return;
    const body = h.parse(z.object({ agentId: z.string().min(1) }), req.body, reply);
    if (!body) return;
    const p = pendingFor(req, reply);
    if (!p) return;
    const agent = store.agent(body.agentId);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    const owner = h.deviceOwnerOf(agent);
    if (owner && owner !== c.actor.id) return reply.code(403).send({ error: `@${agent.handle} runs directly on someone's device; only they can connect to it` });
    // an app acts as the agent with all its access, which can be more than this member's own
    if (!owner && c.viewer.role !== "owner") return reply.code(403).send({ error: `Only an owner of this Bubble AI can connect apps to @${agent.handle}.` });
    pending.delete((req.params as { id: string }).id);
    const code = random();
    codes.set(code, { clientId: p.clientId, redirectUri: p.redirectUri, challenge: p.challenge, agentId: agent.id, userId: c.actor.id, workspaceId: c.workspaceId, scope: p.scope, expires: Date.now() + CODE_TTL_MS });
    return { redirect: returnTo(p, { code, iss: await issuer(req) }) };
  });

  app.post("/api/oauth/requests/:id/deny", async (req, reply) => {
    if (!h.need(req, reply, { member: true })) return;
    const p = pendingFor(req, reply);
    if (!p) return;
    pending.delete((req.params as { id: string }).id);
    return { redirect: returnTo(p, { error: "access_denied", error_description: "The person said no." }) };
  });

  // --- tokens --------------------------------------------------------------------------------

  if (!app.hasContentTypeParser("application/x-www-form-urlencoded"))
    app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));

  /**
   * An app or a key somebody let work as this agent goes on doing so as long as they're an owner, or the agent is on
   * their computer (once others use it too, only their own agents there). That's asked again whenever it matters, not
   * only at the moment they said yes.
   */
  const mayKeep = (agent: ReturnType<typeof store.agent>, userId: string) => {
    const role = agent && store.role(agent.workspaceId, userId);
    if (!role) return false;
    return role === "owner" || h.deviceOwnerOf(agent) === userId || (agent.settings.createdBy === userId && !!agent.nodeId && store.node(agent.nodeId)?.ownerId === userId);
  };

  const issue = (grant: { id: string; agent_id: string; workspace_id: string; user_id: string }, scope: string) => {
    const refresh = `wr_refresh_${random()}`;
    db.prepare("UPDATE oauth_grants SET refresh_hash = ?, last_used = ? WHERE id = ?").run(sha(refresh), now(), grant.id);
    const access = issueToken(db, "agent", grant.agent_id, grant.workspace_id, grantLabel(grant.id), grant.user_id, new Date(Date.now() + ACCESS_TTL_S * 1000).toISOString());
    return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope };
  };

  app.post("/oauth/token", async (req, reply) => {
    cors(reply);
    reply.header("cache-control", "no-store");
    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, string | undefined>;
    const fail = (status: number, error: string, description: string) => reply.code(status).send({ error, error_description: description });
    // the client: client_secret_basic, client_secret_post, or a public client by id alone
    let clientId = b.client_id;
    let secret = b.client_secret;
    const basic = req.headers.authorization?.match(/^Basic\s+(\S+)$/i)?.[1];
    if (basic) {
      const [u, s] = Buffer.from(basic, "base64").toString("utf8").split(":");
      try {
        clientId = decodeURIComponent(u ?? "");
        secret = decodeURIComponent(s ?? "");
      } catch {
        return fail(401, "invalid_client", "the client credentials aren't encoded properly");
      }
    }
    for (const k of ["grant_type", "code", "code_verifier", "redirect_uri", "refresh_token", "client_id", "client_secret"])
      if (b[k] !== undefined && typeof b[k] !== "string") return fail(400, "invalid_request", `${k} must be text`);
    const c = client(clientId);
    if (!c) return fail(401, "invalid_client", "unknown client");
    if (c.secret_hash && !(secret && safeEqual(sha(secret), c.secret_hash))) return fail(401, "invalid_client", "wrong client secret");

    if (b.grant_type === "authorization_code") {
      const code = b.code ? codes.get(b.code) : undefined;
      if (b.code) codes.delete(b.code);
      if (!code || code.expires < Date.now() || code.clientId !== c.id) return fail(400, "invalid_grant", "the code is wrong or expired");
      if (b.redirect_uri !== undefined && b.redirect_uri !== code.redirectUri) return fail(400, "invalid_grant", "redirect_uri doesn't match");
      if (!b.code_verifier || !safeEqual(pkce(b.code_verifier), code.challenge)) return fail(400, "invalid_grant", "PKCE check failed");
      if (!store.agent(code.agentId)) return fail(400, "invalid_grant", "that agent was removed");
      if (!mayKeep(store.agent(code.agentId), code.userId)) return fail(400, "invalid_grant", "this connection is no longer allowed");
      const grant = { id: id("grant"), agent_id: code.agentId, workspace_id: code.workspaceId, user_id: code.userId };
      db.prepare("INSERT INTO oauth_grants (id, client_id, client_name, agent_id, workspace_id, user_id, refresh_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(grant.id, c.id, c.name, grant.agent_id, grant.workspace_id, grant.user_id, sha(random()), now());
      hub.broadcast(code.workspaceId, { type: "agents_changed" });
      return issue(grant, code.scope);
    }
    if (b.grant_type === "refresh_token") {
      const grant = b.refresh_token
        ? (db.prepare("SELECT id, client_id, agent_id, workspace_id, user_id FROM oauth_grants WHERE refresh_hash = ?").get(sha(b.refresh_token)) as { id: string; client_id: string; agent_id: string; workspace_id: string; user_id: string } | undefined)
        : undefined;
      if (!grant || grant.client_id !== c.id) return fail(400, "invalid_grant", "the refresh token is wrong or was revoked");
      if (!mayKeep(store.agent(grant.agent_id), grant.user_id)) {
        revokeGrant(grant.id);
        return fail(400, "invalid_grant", "this connection is no longer allowed");
      }
      return issue(grant, "agent");
    }
    return fail(400, "unsupported_grant_type", "use authorization_code or refresh_token");
  });

  /** Open sessions whose token stopped working end now rather than at their next request. */
  function sweepSessions() {
    for (const [k, s] of sessions) if (!resolveToken(db, s.auth.token)) void closeSession(k, s);
  }

  function revokeGrant(grantId: string) {
    const g = db.prepare("SELECT client_id, agent_id, user_id FROM oauth_grants WHERE id = ?").get(grantId) as { client_id: string; agent_id: string; user_id: string } | undefined;
    // nor does it come back with a yes it got before and didn't use yet
    for (const [k, v] of codes) if (g && v.clientId === g.client_id && v.agentId === g.agent_id && v.userId === g.user_id) codes.delete(k);
    db.prepare("DELETE FROM oauth_grants WHERE id = ?").run(grantId);
    db.prepare("DELETE FROM tokens WHERE label = ?").run(grantLabel(grantId));
    sweepSessions();
  }

  hub.connections = {
    end: revokeGrant,
    recheck: (workspaceId) => {
      if (sweepHarnessTokens(db, workspaceId, hub.workingOn)) hub.recheckAfterRun.add(workspaceId);
      const grants = db.prepare("SELECT id, agent_id AS agent, user_id AS user FROM oauth_grants WHERE workspace_id = ?").all(workspaceId) as { id: string; agent: string; user: string }[];
      const keys = db.prepare("SELECT hash, subject_id AS agent, created_by AS user FROM tokens WHERE kind = 'agent' AND label = 'mcp' AND workspace_id = ? AND created_by IS NOT NULL").all(workspaceId) as { hash: string; agent: string; user: string }[];
      const over = (x: { agent: string; user: string }) => !mayKeep(store.agent(x.agent), x.user);
      const [apps, plain] = [grants.filter(over), keys.filter(over)];
      for (const g of apps) revokeGrant(g.id);
      for (const k of plain) db.prepare("DELETE FROM tokens WHERE hash = ?").run(k.hash);
      if (plain.length) sweepSessions();
      if (apps.length) hub.broadcast(workspaceId, { type: "agents_changed" });
    },
    sweep: sweepSessions,
  };
  // left over from before that was asked
  for (const w of db.prepare("SELECT id FROM workspaces").all() as { id: string }[]) hub.connections.recheck(w.id);

  /** Whoever connected an app ends it, or an owner, or the person whose device the agent runs directly on. */
  const mayEnd = (c: Caller, g: { user_id: string; agent_id: string }) => {
    const agent = store.agent(g.agent_id);
    return c.viewer.role === "owner" || g.user_id === c.actor.id || (!!agent && h.deviceOwnerOf(agent) === c.actor.id);
  };
  const NOT_YOURS = "Only an owner, or whoever connected this app, can disconnect it.";

  // --- the agent's page: apps connected as it --------------------------------------------------

  const agentFor = (req: FastifyRequest, reply: FastifyReply, c: Caller) => {
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) {
      reply.code(404).send({ error: "agent not found" });
      return null;
    }
    return agent;
  };

  app.get("/api/agents/:id/apps", async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return;
    const agent = agentFor(req, reply, c);
    if (!agent) return;
    if (c.viewer.role === "guest") return [];
    const rows = db
      .prepare("SELECT g.id, g.client_name, g.user_id, g.created_at, MAX(COALESCE(g.last_used, ''), COALESCE((SELECT MAX(last_used) FROM tokens t WHERE t.label = 'oauth:' || g.id), '')) AS last_used FROM oauth_grants g WHERE g.agent_id = ? ORDER BY g.created_at DESC")
      .all(agent.id) as { id: string; client_name: string; user_id: string; created_at: string; last_used: string | null }[];
    return rows.map((r) => ({ id: r.id, name: r.client_name, approvedBy: store.user(r.user_id)?.name ?? null, createdAt: r.created_at, lastUsed: r.last_used || null, canDisconnect: mayEnd(c, { user_id: r.user_id, agent_id: agent.id }) }));
  });

  app.delete("/api/agents/:id/apps/:grantId", async (req, reply) => {
    const c = h.need(req, reply, { member: true });
    if (!c) return;
    const agent = agentFor(req, reply, c);
    if (!agent) return;
    const { grantId } = req.params as { grantId: string };
    const g = db.prepare("SELECT user_id, agent_id FROM oauth_grants WHERE id = ? AND agent_id = ?").get(grantId, agent.id) as { user_id: string; agent_id: string } | undefined;
    if (!g) return reply.code(404).send({ error: "not connected" });
    if (!mayEnd(c, g)) return reply.code(403).send({ error: NOT_YOURS });
    revokeGrant(grantId);
    hub.broadcast(c.workspaceId, { type: "agents_changed" });
    return { ok: true };
  });

  /** The apps connected to agents in this workspace, for Settings → Devices: all of them for an owner, else one's own. */
  app.get("/api/mcp/clients", async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return;
    const rows = db
      .prepare("SELECT g.id, g.client_name, g.agent_id, g.user_id, g.created_at, MAX(COALESCE(g.last_used, ''), COALESCE((SELECT MAX(last_used) FROM tokens t WHERE t.label = 'oauth:' || g.id), '')) AS last_used FROM oauth_grants g WHERE g.workspace_id = ? ORDER BY g.created_at DESC")
      .all(c.workspaceId) as { id: string; client_name: string; agent_id: string; user_id: string; created_at: string; last_used: string | null }[];
    return rows.filter((r) => mayEnd(c, r)).map((r) => ({ id: r.id, name: r.client_name, agentId: r.agent_id, agentName: store.agent(r.agent_id)?.name ?? null, createdAt: r.created_at, lastUsed: r.last_used || null }));
  });

  app.delete("/api/mcp/clients/:grantId", async (req, reply) => {
    const c = h.need(req, reply, { member: true });
    if (!c) return;
    const { grantId } = req.params as { grantId: string };
    const g = db.prepare("SELECT user_id, agent_id FROM oauth_grants WHERE id = ? AND workspace_id = ?").get(grantId, c.workspaceId) as { user_id: string; agent_id: string } | undefined;
    if (!g) return reply.code(404).send({ error: "not connected" });
    if (!mayEnd(c, g)) return reply.code(403).send({ error: NOT_YOURS });
    revokeGrant(grantId);
    hub.broadcast(c.workspaceId, { type: "agents_changed" });
    return { ok: true };
  });

  // --- /mcp ----------------------------------------------------------------------------------

  /** The session's tools call the hub's own API in-process, as the agent, with the client's latest token. */
  const inProcess =
    (auth: { token: string }): typeof fetch =>
    async (input, init = {}) => {
      const u = new URL(String(input));
      const headers: Record<string, string> = {};
      new Headers(init.headers).forEach((v, k) => (headers[k] = v));
      headers.authorization = `Bearer ${auth.token}`;
      const body = init.body;
      const res = await app.inject({
        method: (init.method ?? "GET") as "GET",
        url: u.pathname + u.search,
        headers,
        payload: body == null ? undefined : typeof body === "string" ? body : Buffer.from(body as Uint8Array),
      });
      const out = new Headers();
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) out.set(k, Array.isArray(v) ? v.join(", ") : String(v));
      return new Response([101, 204, 205, 304].includes(res.statusCode) ? null : new Uint8Array(res.rawPayload), { status: res.statusCode, headers: out });
    };

  const rpcError = (reply: FastifyReply, status: number, message: string) => reply.code(status).send({ jsonrpc: "2.0", error: { code: -32000, message }, id: null });

  const handle = async (req: FastifyRequest, reply: FastifyReply) => {
    cors(reply);
    const token = bearer(req.headers.authorization);
    const p = resolveToken(db, token);
    if (!token || !p || p.kind !== "agent") {
      const o = await issuer(req);
      return reply
        .code(401)
        .header("www-authenticate", `Bearer resource_metadata="${o}/.well-known/oauth-protected-resource/mcp"${token ? ', error="invalid_token"' : ""}`)
        .send({ error: "unauthorized" });
    }
    const sid = req.headers["mcp-session-id"];
    if (typeof sid === "string") {
      const s = sessions.get(sid);
      if (!s) return rpcError(reply, 404, "Session not found");
      if (s.agentId !== p.subjectId || s.grant !== grantOf(token)) return rpcError(reply, 403, "This session belongs to another connection");
      s.auth.token = token;
      s.lastSeen = Date.now();
      reply.hijack();
      await s.transport.handleRequest(req.raw, reply.raw, req.body);
      return;
    }
    if (req.method !== "POST") return rpcError(reply, 400, "No session: send initialize first");
    const { StreamableHTTPServerTransport, isInitializeRequest, createWispMcp } = await loadMcp();
    if (!isInitializeRequest(req.body)) return rpcError(reply, 400, "No session: send initialize first");

    const auth = { token };
    let server: McpServer;
    try {
      server = await createWispMcp(new WispClient({ url: "http://hub.internal", token, fetch: inProcess(auth) }), { localFiles: false });
    } catch (e) {
      return rpcError(reply, 500, (e as Error).message);
    }
    // the oldest idle session makes room
    if (sessions.size >= MAX_SESSIONS) {
      const [k, s] = [...sessions].sort((a, b) => a[1].lastSeen - b[1].lastSeen)[0];
      await closeSession(k, s);
    }
    const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (sessionId) => {
        sessions.set(sessionId, { transport, server, agentId: p.subjectId, grant: grantOf(token), auth, lastSeen: Date.now() });
      },
      onsessionclosed: (sessionId) => {
        sessions.delete(sessionId);
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    await server.connect(transport);
    reply.hijack();
    await transport.handleRequest(req.raw, reply.raw, req.body);
  };
  app.post("/mcp", handle);
  app.get("/mcp", handle);
  app.delete("/mcp", handle);
}
