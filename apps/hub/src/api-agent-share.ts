import crypto from "node:crypto";
import { type Agent, type AgentPackage, type AgentShareCode, type Routine } from "@bubble-ai/core";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { ShareError, appFor, exportAgent, freeHandle, importAccess, packageHash, planImport, readPackage, validSchedule } from "./agent-share.ts";
import { maySeeRoutine } from "./api-computers.ts";
import type { Caller } from "./api.ts";
import { id } from "./auth.ts";
import type { Hub } from "./hub.ts";
import { Mods, modHash } from "./mods.ts";
import { routineSlug } from "./routines.ts";

type Helpers = {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { owner?: boolean; user?: boolean; member?: boolean; notGuest?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
  commitAuthor(c: Caller): { name: string; email: string };
  channelVisible(c: Caller, channelId: string): unknown;
  deviceOwnerOf(agent: Agent): string | null;
};

const WITHOUT = z.array(z.string().max(200)).max(100).default([]);
const SOURCE = { package: z.unknown().optional(), code: z.string().max(100).optional() };
const INSPECT = z.object(SOURCE).strict();
const IMPORT = z
  .object({
    ...SOURCE,
    /** from inspect */
    hash: z.string().length(64),
    /** skills (by name) and mods (by id) to add; none unless named */
    skills: z.array(z.string().max(60)).max(30).default([]),
    mods: z.array(z.string().max(80)).max(5).default([]),
    handle: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/).optional(),
  })
  .strict();
const NEW_CODE = z.object({ days: z.number().int().min(1).max(30).default(7), acceptWarnings: z.boolean().default(false), without: WITHOUT }).strict();

/** Share codes: 100 bits, without the letters that read like digits. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const newCode = () => [...crypto.randomBytes(20)].map((b) => ALPHABET[b % 32]).join("").match(/.{5}/g)!.join("-");
const codeHash = (code: string) => crypto.createHash("sha256").update(code.toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1").replace(/[^0-9A-Z]/g, "")).digest("hex");
const LOOKUPS_PER_MINUTE = 20;
const MAX_LIVE_CODES = 10;
const BAD_CODE = "That code doesn't work. It may have expired or been turned off; ask for a new one.";

type CodeRow = { id: string; workspace_id: string; agent_id: string; package_json: string; created_by: string; created_at: string; expires_at: string; uses: number };

/**
 * Sharing an agent: a package (a `.bubbleagent` file) or a share code other workspaces on this
 * server can use. What arrives is untrusted: it's shown in plain words first, nothing in it runs
 * on import, and its skills and mods are only added when the person names them.
 */
export function registerAgentShareApi(app: FastifyInstance, hub: Hub, { need, parse, commitAuthor, channelVisible, deviceOwnerOf }: Helpers) {
  const { store } = hub;
  const db = store.db;
  const lookups = new Map<string, number[]>();

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof ShareError) return reply.code(err.status).send({ error: err.message });
    throw err;
  };

  /** The agent, if this person may change it (the same people who can edit it). */
  const editable = (c: Caller, req: FastifyRequest, reply: FastifyReply): (Agent & { instructions: string }) | null => {
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) {
      reply.code(404).send({ error: "agent not found" });
      return null;
    }
    const owner = deviceOwnerOf(agent);
    if (owner && owner !== c.actor.id) {
      reply.code(403).send({ error: `@${agent.handle} runs directly on ${store.user(owner)?.name ?? "someone"}'s device, so only they can share it.` });
      return null;
    }
    return agent;
  };

  const readableBy = (c: Caller) => {
    const check = hub.access.checker(c.workspaceId, c.viewer);
    return (p: string) => check(p).level !== "none";
  };
  const sees = (c: Caller) => (r: Routine) => maySeeRoutine(hub, channelVisible, c, r);

  app.get("/api/agents/:id/share", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const agent = editable(c, req, reply);
    if (!agent) return;
    const without = (req.query as { without?: string | string[] }).without ?? [];
    try {
      const out = await exportAgent(hub, agent, readableBy(c), sees(c), new Set([without].flat()));
      return { ...out, filename: `${agent.handle}.bubbleagent` };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/agents/:id/share/code", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const agent = editable(c, req, reply);
    if (!agent) return;
    const body = parse(NEW_CODE, req.body ?? {}, reply);
    if (!body) return;
    const live = db.prepare("SELECT COUNT(*) AS n FROM agent_share_codes WHERE agent_id = ? AND revoked_at IS NULL AND expires_at > ?").get(agent.id, new Date().toISOString()) as { n: number };
    if (live.n >= MAX_LIVE_CODES) return reply.code(409).send({ error: "This agent has too many share codes. Turn one off first." });
    let out;
    try {
      out = await exportAgent(hub, agent, readableBy(c), sees(c), new Set(body.without));
    } catch (err) {
      return fail(reply, err);
    }
    if (out.report.warnings.length && !body.acceptWarnings) return reply.code(409).send({ error: "Read the warnings first, then share it anyway or leave those parts out.", report: out.report });
    const code = newCode();
    const codeId = id("shr");
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + body.days * 86_400_000).toISOString();
    // what was checked is what's shared: later changes to the agent don't travel
    db.prepare("INSERT INTO agent_share_codes (id, code_hash, workspace_id, agent_id, package_json, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(codeId, codeHash(code), c.workspaceId, agent.id, JSON.stringify(out.package), c.actor.id, createdAt, expiresAt);
    return { id: codeId, code, expiresAt, report: out.report };
  });

  app.get("/api/agents/:id/share/codes", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const agent = editable(c, req, reply);
    if (!agent) return;
    const rows = db.prepare("SELECT * FROM agent_share_codes WHERE agent_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC").all(agent.id, new Date().toISOString()) as CodeRow[];
    return rows.map((r): AgentShareCode => ({ id: r.id, createdAt: r.created_at, expiresAt: r.expires_at, uses: r.uses }));
  });

  app.delete("/api/agents/:id/share/codes/:codeId", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const agent = editable(c, req, reply);
    if (!agent) return;
    const done = db.prepare("UPDATE agent_share_codes SET revoked_at = ? WHERE id = ? AND agent_id = ? AND revoked_at IS NULL").run(new Date().toISOString(), (req.params as { codeId: string }).codeId, agent.id);
    if (!done.changes) return reply.code(404).send({ error: "That code is already gone." });
    return { ok: true };
  });

  /** Guessing is limited per person and per address, whether or not a try is right. */
  const tooMany = (keys: string[]) => {
    const now = Date.now();
    let over = false;
    for (const key of keys) {
      const recent = (lookups.get(key) ?? []).filter((t) => now - t < 60_000);
      over ||= recent.length >= LOOKUPS_PER_MINUTE;
      if (recent.length < LOOKUPS_PER_MINUTE) recent.push(now);
      lookups.set(key, recent);
    }
    if (lookups.size > 5000) for (const [key, at] of lookups) if (now - at[at.length - 1] >= 60_000) lookups.delete(key);
    return over;
  };

  /** The package in the request: the file's own, or the one a share code stands for. */
  const source = (c: Caller, req: FastifyRequest, reply: FastifyReply, body: { package?: unknown; code?: string }): { pkg: AgentPackage; codeId?: string; from?: string } | null => {
    try {
      if ((body.package === undefined) === (body.code === undefined)) throw new ShareError("Send an agent file or a share code.");
      if (body.code === undefined) return { pkg: readPackage(body.package) };
      if (tooMany([`user:${c.actor.id}`, `ip:${req.ip}`])) {
        reply.code(429).header("retry-after", "60").send({ error: "Too many codes tried. Try again in a minute." });
        return null;
      }
      const row = db.prepare("SELECT * FROM agent_share_codes WHERE code_hash = ? AND revoked_at IS NULL AND expires_at > ?").get(codeHash(body.code), new Date().toISOString()) as CodeRow | undefined;
      // a code stops working when whoever made it can no longer share from that workspace
      const role = row && store.role(row.workspace_id, row.created_by);
      if (!row || !role || role === "guest") throw new ShareError(BAD_CODE, 404);
      // who made the code, so the person adding it can tell whose it is; a file says nothing
      return { pkg: readPackage(JSON.parse(row.package_json)), codeId: row.id, from: store.user(row.created_by)?.name };
    } catch (err) {
      fail(reply, err);
      return null;
    }
  };

  app.post("/api/agents/share/inspect", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const body = parse(INSPECT, req.body, reply);
    if (!body) return;
    const found = source(c, req, reply, body);
    if (!found) return;
    return { package: found.pkg, plan: planImport(hub, c.workspaceId, c.viewer.role === "owner", found.pkg), ...(found.from ? { from: found.from } : {}) };
  });

  app.post("/api/agents/share/import", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const body = parse(IMPORT, req.body, reply);
    if (!body) return;
    const found = source(c, req, reply, body);
    if (!found) return;
    const pkg = found.pkg;
    // everything that can be refused is, before anything is made
    if (body.hash !== packageHash(pkg)) return reply.code(409).send({ error: "This isn't what you looked at. Open it again before adding it." });
    const missing = [...body.skills.filter((n) => !pkg.skills.some((s) => s.name === n)), ...body.mods.filter((m) => !pkg.mods.some((x) => x.id === m))];
    if (missing.length) return reply.code(400).send({ error: `This agent doesn't come with ${missing.join(", ")}.` });
    if (body.mods.length && c.viewer.role !== "owner") return reply.code(403).send({ error: "Only an owner can add mods. Add the agent without them, or ask an owner to import it." });
    const mods = new Mods(db);
    const picked = pkg.mods.filter((m) => body.mods.includes(m.id));
    const clash = picked.find((m) => mods.get(c.workspaceId, m.id) && mods.get(c.workspaceId, m.id)!.hash !== modHash(m));
    if (clash) return reply.code(409).send({ error: `The mod "${clash.name}" is already installed here with different code. Add the agent without it.` });

    // the same route a new agent goes through, as this person, so placement and permissions match
    const headers: Record<string, string> = {};
    if (req.headers.authorization) headers.authorization = req.headers.authorization;
    const { keep, harness } = appFor(hub, c.workspaceId, pkg.app);
    const made = await app.inject({
      method: "POST",
      url: "/api/agents",
      headers,
      payload: {
        name: pkg.name,
        handle: body.handle ?? freeHandle(hub, c.workspaceId, pkg.name),
        useDefaults: true,
        greet: "later",
        ...(harness ? { harness } : {}),
        ...(keep && pkg.app.model ? { model: pkg.app.model } : {}),
        instructions: pkg.instructions,
        ...(pkg.soul ? { soul: pkg.soul } : {}),
        settings: {
          access: importAccess(hub, c.workspaceId),
          respondTo: "me",
          ...(pkg.look ? { appearance: pkg.look } : {}),
          ...(pkg.role ? { role: pkg.role } : {}),
          ...(pkg.roleNotes ? { roleNotes: pkg.roleNotes } : {}),
          ...(keep && pkg.app.effort ? { effort: pkg.app.effort } : {}),
        },
      },
    });
    if (made.statusCode >= 400) return reply.code(made.statusCode).send(made.json());
    const agent = made.json() as Agent;
    const problems: string[] = [];

    for (const skill of pkg.skills.filter((s) => body.skills.includes(s.name))) {
      const r = await app.inject({ method: "POST", url: "/api/skills", headers, payload: { ...skill, agentIds: [agent.id] } });
      if (r.statusCode >= 400) problems.push(`The skill "${skill.name}" wasn't added: ${r.json().error}`);
    }
    for (const routine of pkg.routines) {
      const notePath = `agents/${agent.id}/routines/${routineSlug(routine.name)}-${crypto.randomBytes(3).toString("hex")}.md`;
      await hub.vault(c.workspaceId).write(notePath, routine.steps.startsWith("#") ? routine.steps : `# ${routine.name}\n\n${routine.steps}\n`, commitAuthor(c), `Routine "${routine.name}" for @${agent.handle}`);
      const zone = store.user(c.actor.id)?.timezone ?? "UTC";
      const r = store.createRoutine({ workspaceId: c.workspaceId, agentId: agent.id, name: routine.name, notePath, schedule: validSchedule(routine.schedule), timezone: zone, channelId: null, status: "ready", createdBy: c.actor });
      // off in the same tick it was made, so no schedule can fire in between
      store.updateRoutine(r.id, { enabled: false });
    }
    if (pkg.routines.length) hub.broadcast(c.workspaceId, { type: "routines_changed" });
    for (const m of picked) {
      const have = mods.get(c.workspaceId, m.id);
      if (have) db.prepare("UPDATE community_mods SET agents_json = ? WHERE workspace_id = ? AND id = ?").run(JSON.stringify([...new Set([...have.agentIds, agent.id])]), c.workspaceId, m.id);
      else mods.install(c.workspaceId, m, [], [agent.id]);
    }
    if (found.codeId) db.prepare("UPDATE agent_share_codes SET uses = uses + 1 WHERE id = ?").run(found.codeId);
    return { agent: { id: agent.id, handle: agent.handle, name: agent.name }, problems, appsToConnect: planImport(hub, c.workspaceId, c.viewer.role === "owner", pkg).apps.filter((a) => !a.connected).map((a) => a.name) };
  });
}
