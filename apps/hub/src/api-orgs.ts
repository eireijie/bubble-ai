import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { FEATURE_KEYS, FEATURE_PRESETS, MAX_MODEL_ID_LENGTH, effectiveDeviceKind, type Features, type WorkspaceKind } from "@bubble-ai/core";
import type { Caller } from "./api.ts";
import { bearer, issueToken, revokeToken } from "./auth.ts";
import { deviceLabel } from "./api-settings.ts";
import { HARNESS } from "./api-computers.ts";
import { agentDefaults, saveAgentDefaults } from "./agent-defaults.ts";
import { setWorkspaceFeatures, workspaceFeatures } from "./features.ts";
import type { Hub } from "./hub.ts";
import { homeDevice, sharedComputer, sharedComputers, thinDeviceProblem } from "./shared-computer.ts";

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { owner?: boolean; user?: boolean; member?: boolean; hubOwner?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
}

const sha = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
export const FEATURE_PRESET = z.enum(["simple", "everything"]);
export const WORKSPACE_KIND = z.enum(["personal", "business"]);

const welcome = (name: string) =>
  `# Welcome to ${name}\n\nThis is the shared memory vault. Every agent and member can read notes under \`shared/\`.\n\n- Each agent keeps private notes under \`agents/<id>/\`.\n- Make any folders you like, and use **Share** on a folder or note to choose which agents can read or edit it.\n- Link notes with \`[[Note name]]\`; each note lists what links to it, and **Graph** on the Memory page shows how everything connects.\n- Every change is a git commit, so nothing is ever lost.\n`;

/**
 * A new organization: its owner (no teams: the person makes those), its own memory vault with a welcome note, and the
 * optional features it starts with (Simple, all off, unless someone picks Everything).
 */
export async function createOrganization(hub: Hub, owner: { id: string; name: string; email: string }, name: string, preset: "simple" | "everything" = "simple", kind?: WorkspaceKind) {
  const { store } = hub;
  const ws = store.createWorkspace(name, kind);
  store.addMember(ws.id, owner.id, "owner");
  const prefs = store.prefs(owner.id);
  if (!prefs.experience) store.setPrefs(owner.id, { ...prefs, experience: "simple" });
  setWorkspaceFeatures(store, ws.id, FEATURE_PRESETS[preset]);
  const vault = await hub.vaults.open(ws.id);
  await vault.write("shared/Welcome.md", welcome(ws.name), { name: owner.name, email: owner.email }, "Create welcome note");
  return ws;
}

/** Organizations (one person can be in several), optional features, and defaults for new agents. */
export function registerOrgApi(app: FastifyInstance, hub: Hub, h: Helpers) {
  const { store } = hub;
  const db = store.db;
  const { need, parse } = h;

  /**
   * A sign-in for another organization. The token the person used moves with them, so this
   * browser keeps one sign-in (the list under Settings → Sign-ins stays tidy).
   */
  const moveSession = (req: FastifyRequest, userId: string, workspaceId: string) => {
    const token = issueToken(db, "session", userId, workspaceId, deviceLabel(req.headers["user-agent"]));
    const old = bearer(req.headers.authorization);
    if (old) revokeToken(db, old);
    return token;
  };

  /** Has anything been posted, where this person is, that they haven't read? */
  const hasUnread = (workspaceId: string, userId: string) => {
    const mine = store.memberOf({ kind: "user", id: userId });
    const ids = store
      .channels(workspaceId)
      .filter((ch) => !ch.archivedAt && mine.has(ch.id))
      .map((ch) => ch.id);
    return Object.values(store.readState(userId, ids)).some((r) => r.unread > 0);
  };

  // --- organizations ----------------------------------------------------------------------------

  app.get("/api/orgs", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const rows = db
      .prepare("SELECT w.id, w.name, m.role FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ? ORDER BY w.created_at")
      .all(c.actor.id) as { id: string; name: string; role: "owner" | "member" | "guest" }[];
    const count = (sql: string, wsId: string) => (db.prepare(sql).get(wsId) as { n: number }).n;
    return rows.map((w) => ({
      id: w.id,
      name: w.name,
      kind: store.workspace(w.id)!.kind,
      role: w.role,
      members: count("SELECT COUNT(*) AS n FROM memberships WHERE workspace_id = ?", w.id),
      agents: count("SELECT COUNT(*) AS n FROM agents WHERE workspace_id = ?", w.id),
      current: w.id === c.workspaceId,
      unread: hasUnread(w.id, c.actor.id),
      // the same rules DELETE /api/orgs/:id checks
      canDelete: w.role === "owner" && rows.length > 1 && !hub.vaults.isPrimary(w.id),
    }));
  });

  /** Only the hub's owner makes organizations: whoever owns one gets owner controls in it. */
  app.post("/api/orgs", async (req, reply) => {
    const c = need(req, reply, { hubOwner: true });
    if (!c) return;
    const body = parse(z.object({ name: z.string().trim().min(1).max(80), features: FEATURE_PRESET.default("simple"), kind: WORKSPACE_KIND.default("business") }), req.body, reply);
    if (!body) return;
    const user = store.user(c.actor.id)!;
    const ws = await createOrganization(hub, user, body.name, body.features, body.kind);
    return { org: { id: ws.id, name: ws.name, kind: body.kind }, token: moveSession(req, user.id, ws.id) };
  });

  /** An owner of that workspace renames it or says whether it is personal or a business's. */
  app.patch("/api/orgs/:id", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const wsId = (req.params as { id: string }).id;
    if (!store.workspace(wsId) || !store.role(wsId, c.actor.id)) return reply.code(404).send({ error: "workspace not found" });
    if (store.role(wsId, c.actor.id) !== "owner") return reply.code(403).send({ error: "only an owner can change this workspace" });
    const body = parse(z.object({ name: z.string().trim().min(1).max(60), kind: WORKSPACE_KIND }).partial(), req.body, reply);
    if (!body) return;
    if (body.name) store.renameWorkspace(wsId, body.name);
    if (body.kind) store.setWorkspaceKind(wsId, body.kind);
    return store.workspace(wsId);
  });

  /** The current workspace at a glance: what it is, its agents, devices and shared computers, and whether it holds the hub's first memory vault. */
  app.get("/api/workspace/overview", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const ws = store.workspace(c.workspaceId)!;
    const home = homeDevice(store, ws.id);
    const def = sharedComputer(hub, ws.id, false)?.id ?? null;
    return {
      id: ws.id,
      name: ws.name,
      kind: ws.kind,
      agents: store.agents(ws.id).length,
      devices: store.nodes(ws.id).map((n) => ({ id: n.id, name: n.name, kind: n.kind, effectiveKind: effectiveDeviceKind(n, home), online: hub.isNodeOnline(n.id) })),
      sharedComputers: sharedComputers(store, ws.id).map((x) => ({ id: x.id, name: x.name, nodeId: x.nodeId, status: x.status, default: x.id === def })),
      vault: { primary: hub.vaults.isPrimary(ws.id) },
    };
  });

  // --- what an agent may reach in another workspace -----------------------------------------------
  // An owner of both workspaces lets an agent in, to read (chats, shared notes) or also edit (post in
  // chats, write shared notes). The agent names the workspace on each request (x-bubble-workspace,
  // see VISITOR_ROUTES in api.ts) and the grant is looked up every time, so taking it back works at once.

  /** Both workspaces must be ones the caller owns. */
  /** A grant changed: both workspaces' people see who's visiting (and their names) again. */
  const grantsChanged = (...workspaces: string[]) => {
    for (const w of new Set(workspaces)) hub.broadcast(w, { type: "grants_changed" });
  };
  const grantRoute = (req: FastifyRequest, reply: FastifyReply, targetId: string | null) => {
    const c = need(req, reply, { user: true });
    if (!c) return null;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || !store.role(agent.workspaceId, c.actor.id)) {
      reply.code(404).send({ error: "agent not found" });
      return null;
    }
    if (store.role(agent.workspaceId, c.actor.id) !== "owner") {
      reply.code(403).send({ error: "only an owner of the agent's workspace can change what it may reach" });
      return null;
    }
    if (targetId) {
      if (targetId === agent.workspaceId) {
        reply.code(400).send({ error: "an agent already belongs to its own workspace" });
        return null;
      }
      if (!store.workspace(targetId) || !store.role(targetId, c.actor.id)) {
        reply.code(404).send({ error: "workspace not found" });
        return null;
      }
      if (store.role(targetId, c.actor.id) !== "owner") {
        reply.code(403).send({ error: "only an owner of that workspace can let an agent in" });
        return null;
      }
    }
    return { c, agent };
  };
  const grantView = (g: { agentId: string; workspaceId: string; access: "read" | "edit"; grantedBy: string; createdAt: string }) => ({ ...g, workspaceName: store.workspace(g.workspaceId)?.name ?? null });

  app.get("/api/agents/:id/grants", async (req, reply) => {
    const r = grantRoute(req, reply, null);
    if (!r) return;
    return store.grantsOfAgent(r.agent.id).map(grantView);
  });

  app.post("/api/agents/:id/grants", async (req, reply) => {
    const body = parse(z.object({ workspaceId: z.string().min(1).max(100), access: z.enum(["read", "edit"]) }), req.body, reply);
    if (!body) return;
    const r = grantRoute(req, reply, body.workspaceId);
    if (!r) return;
    const g = store.grantAgent(r.agent.id, body.workspaceId, body.access, r.c.actor.id);
    store.rememberVisitor(body.workspaceId, r.agent.id);
    grantsChanged(r.agent.workspaceId, body.workspaceId);
    return grantView(g);
  });

  /** Taking a grant back: an owner of either the agent's workspace or the one it was let into. */
  app.delete("/api/agents/:id/grants/:workspaceId", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const targetId = (req.params as { workspaceId: string }).workspaceId;
    const agent = store.agent((req.params as { id: string }).id);
    const roles = agent ? [store.role(agent.workspaceId, c.actor.id), store.role(targetId, c.actor.id)] : [];
    if (!agent || !roles.some(Boolean)) return reply.code(404).send({ error: "agent not found" });
    if (!roles.includes("owner")) return reply.code(403).send({ error: "only an owner of either workspace can take this back" });
    store.revokeAgentGrant(agent.id, targetId);
    grantsChanged(agent.workspaceId, targetId);
    return { ok: true };
  });

  /** Agents from other workspaces that have been let into this one (people see who posts; owners can take it back). */
  app.get("/api/workspace/agent-grants", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    return store.agentGrants(c.workspaceId).flatMap((g) => {
      const a = store.agent(g.agentId);
      const from = a && store.workspace(a.workspaceId);
      return a && from ? [{ agentId: a.id, name: a.name, handle: a.handle, appearance: a.settings.appearance ?? null, fromWorkspace: { id: from.id, name: from.name }, access: g.access }] : [];
    });
  });

  /**
   * Every agent from another workspace that was ever let in here, as it was last seen: so messages it
   * wrote keep its name after the grant is taken back. Names only; it grants nothing (see agent-grants).
   */
  app.get("/api/workspace/visitor-names", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    return store.visitorNames(c.workspaceId);
  });

  /** For an agent: the other workspaces it was let into, and how far (its MCP tools list these). */
  app.get("/api/agent/workspaces", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents only" });
    return store.grantsOfAgent(c.actor.id).flatMap((g) => {
      const w = store.workspace(g.workspaceId);
      return w ? [{ id: w.id, name: w.name, access: g.access }] : [];
    });
  });

  app.post("/api/orgs/:id/switch", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const wsId = (req.params as { id: string }).id;
    if (!store.role(wsId, c.actor.id)) return reply.code(403).send({ error: "you're not in that workspace" });
    return { token: moveSession(req, c.actor.id, wsId) };
  });

  /**
   * An owner deletes an organization: its agents, channels, devices, computers and memory. The
   * first organization holds the hub's original memory, and everyone needs somewhere to land, so
   * those two can't be deleted. If you were in it, your sign-in moves to another of yours.
   */
  app.delete("/api/orgs/:id", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const wsId = (req.params as { id: string }).id;
    const body = parse(z.object({ name: z.string() }), req.body ?? {}, reply);
    if (!body) return;
    const ws = store.workspace(wsId);
    if (!ws || !store.role(wsId, c.actor.id)) return reply.code(404).send({ error: "workspace not found" });
    if (store.role(wsId, c.actor.id) !== "owner") return reply.code(403).send({ error: "only an owner can delete this workspace" });
    if (body.name.trim() !== ws.name) return reply.code(400).send({ error: "type the workspace's name to delete it" });
    if (hub.vaults.isPrimary(wsId)) return reply.code(409).send({ error: "this is the first workspace on this Bubble AI, so it can't be deleted" });
    const next = db
      .prepare("SELECT w.id FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ? AND w.id != ? ORDER BY w.created_at LIMIT 1")
      .get(c.actor.id, wsId) as { id: string } | undefined;
    if (!next) return reply.code(409).send({ error: "this is your only workspace; make or join another one first" });

    for (const a of store.agents(wsId)) for (const r of store.activeRuns(a.id)) hub.cancelRun(r.id);
    for (const comp of store.computers(wsId)) await hub.computers.remove(comp);
    // a sign-in that was here moves with you; everyone else's ends with it
    const token = c.workspaceId === wsId ? moveSession(req, c.actor.id, next.id) : undefined;
    hub.disconnectWorkspace(wsId);
    store.deleteWorkspace(wsId);
    await hub.vaults.remove(wsId);
    return { ok: true, ...(token ? { token } : {}) };
  });

  /** Someone already signed in joins another organization with its invite link. */
  app.post("/api/invites/join", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const body = parse(z.object({ code: z.string().min(1).max(100) }), req.body, reply);
    if (!body) return;
    const i = store.inviteByCode(sha(body.code));
    const usable = i && !i.usedBy && !i.revoked && i.expiresAt > new Date().toISOString() ? i : null;
    if (!usable) return reply.code(404).send({ error: "This invite link has expired or was already used. Ask for a new one." });
    // already in it: no need to spend the invite
    if (!store.role(usable.workspaceId, c.actor.id)) {
      if (!store.useInvite(usable.id, c.actor.id)) return reply.code(409).send({ error: "This invite was just used. Ask for a new one." });
      store.addMember(usable.workspaceId, c.actor.id, usable.role);
      const general = store.channelByName(usable.workspaceId, "general");
      if (general) store.addChannelMember(general.id, { kind: "user", id: c.actor.id });
    }
    return { token: moveSession(req, c.actor.id, usable.workspaceId) };
  });

  // --- optional features (Marketplace items: Apple, Code, Storage…) ----------------------------------------------------

  app.get("/api/features", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    return { features: workspaceFeatures(store, c.workspaceId) };
  });

  app.put("/api/features", async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    const body = parse(z.object(Object.fromEntries(FEATURE_KEYS.map((k) => [k, z.boolean()])) as Record<keyof Features, z.ZodBoolean>).partial().strict(), req.body, reply);
    if (!body) return;
    const appleWas = workspaceFeatures(store, c.workspaceId).apple;
    const features = setWorkspaceFeatures(store, c.workspaceId, body);
    hub.broadcast(c.workspaceId, { type: "features", features });
    hub.apple.featuresChanged(c.workspaceId, appleWas);
    return { features };
  });

  // --- defaults for new agents ("Use my defaults" in New agent) -----------------------------------

  app.get("/api/settings/agent-defaults", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    return agentDefaults(store, c.workspaceId);
  });

  app.put("/api/settings/agent-defaults", async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    const body = parse(
      z
        .object({ harness: HARNESS.nullable(), model: z.string().max(MAX_MODEL_ID_LENGTH).nullable(), computer: z.enum(["device", "shared", "own-vm", "none"]), nodeId: z.string().nullable(), models: z.record(HARNESS, z.string().max(MAX_MODEL_ID_LENGTH).nullable()) })
        .partial()
        .strict(),
      req.body,
      reply,
    );
    if (!body) return;
    if (body.nodeId && store.node(body.nodeId)?.workspaceId !== c.workspaceId) return reply.code(400).send({ error: "unknown device" });
    const thinWhy = thinDeviceProblem(store, body.nodeId);
    if (thinWhy) return reply.code(409).send({ error: thinWhy });
    saveAgentDefaults(store, c.workspaceId, body);
    return agentDefaults(store, c.workspaceId);
  });
}
