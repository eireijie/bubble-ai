import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { formatVaultRef } from "@bubble-ai/core";
import type { Caller } from "./api.ts";
import { ComputerError } from "./computers.ts";
import type { Hub } from "./hub.ts";
import { LoginError } from "./logins.ts";

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { user?: boolean; owner?: boolean; member?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
  requesterOf(c: Caller): string | null;
}

const NAME = z.string().trim().min(1).max(200);
const SECRET = z.string().max(20_000);
const URL_FIELD = z.string().trim().min(1).max(2000);
const TAGS = z.array(z.string().max(40)).max(20);
const ITEM = z.discriminatedUnion("type", [
  z.object({ type: z.literal("login"), name: NAME, site: z.string().trim().min(1).max(500).optional(), url: URL_FIELD.optional(), username: z.string().trim().max(500).optional(), password: SECRET.min(1), totp: z.string().trim().max(2000).optional(), notes: SECRET.optional(), tags: TAGS.optional() }),
  z.object({ type: z.literal("credential"), name: NAME, values: z.record(z.string().max(200), SECRET).refine((o) => Object.keys(o).length > 0 && Object.keys(o).length <= 50, "1–50 values"), hosts: z.array(z.string().max(300)).max(20).optional(), tags: TAGS.optional() }),
  z.object({ type: z.literal("note"), name: NAME, body: SECRET.min(1), tags: TAGS.optional() }),
]);
const PATCH = z.object({
  name: NAME.optional(),
  site: z.string().trim().min(1).max(500).optional(),
  username: z.string().trim().max(500).nullable().optional(),
  password: SECRET.optional(),
  totp: z.string().trim().max(2000).nullable().optional(),
  values: z.record(z.string().max(200), SECRET).optional(),
  hosts: z.array(z.string().max(300)).max(20).optional(),
  body: SECRET.optional(),
  url: URL_FIELD.nullable().optional(),
  notes: SECRET.nullable().optional(),
  tags: TAGS.optional(),
});

/**
 * The Vault for people (owners add, change and give out items; members see what there is, never a
 * value) and its tools for agents (vault_list, vault_fetch, vault_run, vault_read). Only the owner-only,
 * audited reveal route ever returns a password, key or one-time-code secret.
 */
export function registerVaultItemsApi(app: FastifyInstance, hub: Hub, h: Helpers) {
  const { need, parse } = h;
  const v = hub.vaultItems;
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof LoginError || err instanceof ComputerError) return reply.code(err.status).send({ error: err.message });
    throw err;
  };

  /** Everything in the Vault: its own items, the password manager's logins, and skills, each with which agents have it. */
  app.get("/api/vault/items", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    reply.header("cache-control", "no-store");
    const logins = hub.logins.status(c.workspaceId) ? await hub.logins.list(c.workspaceId).catch(() => []) : [];
    return {
      items: v.list(c.workspaceId),
      logins: logins.map((l) => ({ ref: `op:${l.id}`, name: l.title, site: l.site, username: l.username, grants: v.grants(c.workspaceId, `op:${l.id}`) })),
      skills: hub.skills.list(c.workspaceId).map((s) => ({ ref: `skill:${s.id}`, name: s.name, agentIds: s.agentIds, allAgents: s.allAgents })),
    };
  });

  app.post("/api/vault/items", async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    reply.header("cache-control", "no-store");
    const body = parse(ITEM, req.body, reply);
    if (!body) return;
    try {
      return v.create(c.workspaceId, c.actor.id, body);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/vault/items/:id/reveal", async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    reply.header("cache-control", "no-store");
    // an optional { why: "edit" } says the owner is opening it to edit (the audit line then says so)
    const body = parse(z.object({ why: z.literal("edit").optional() }).nullish(), req.body, reply);
    if (body === null && req.body !== null && req.body !== undefined) return;
    try {
      return v.reveal(c.workspaceId, c.actor.id, (req.params as { id: string }).id, body?.why);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch("/api/vault/items/:id", async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    reply.header("cache-control", "no-store");
    const body = parse(PATCH, req.body, reply);
    if (!body) return;
    try {
      return v.update(c.workspaceId, c.actor.id, (req.params as { id: string }).id, body);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete("/api/vault/items/:id", async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    // another workspace's item (or a made-up id) is simply not here
    const itemId = (req.params as { id: string }).id;
    if (!v.remove(c.workspaceId, c.actor.id, itemId)) return reply.code(404).send({ error: "no such item" });
    hub.vaultLinks.forget(c.workspaceId, formatVaultRef("password", itemId));
    return { ok: true };
  });

  /** The name an item ref stands for, or null when there's no such item here. */
  const nameOf = async (workspaceId: string, ref: string): Promise<string | null> => {
    if (ref.startsWith("vault:")) return v.get(workspaceId, ref.slice(6))?.name ?? null;
    if (ref.startsWith("op:")) return (await hub.logins.list(workspaceId).catch(() => [])).find((l) => l.id === ref.slice(3))?.title ?? null;
    if (ref.startsWith("skill:")) {
      const s = hub.skills.get(ref.slice(6));
      return s && s.workspaceId === workspaceId ? s.name : null;
    }
    return null;
  };

  /** Give one agent an item ahead of time (`vault:<id>`, `op:<id>` or `skill:<id>`), or take it back. */
  const grantRoute = (on: boolean) => async (req: FastifyRequest, reply: FastifyReply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    const { ref, agentId } = req.params as { ref: string; agentId: string };
    const agent = hub.store.agent(agentId);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    const name = await nameOf(c.workspaceId, ref);
    if (!name) return reply.code(404).send({ error: "no such item" });
    const by = { kind: "user" as const, id: c.actor.id };
    if (ref.startsWith("skill:")) {
      hub.skills.attach(ref.slice(6), agentId, on);
      v.audit(c.workspaceId, ref, name, on ? "grant" : "revoke", agentId, by);
    } else if (on) v.grant(c.workspaceId, ref, name, agentId, by);
    else v.revoke(c.workspaceId, ref, name, agentId, by);
    return { ok: true, grants: ref.startsWith("skill:") ? undefined : v.grants(c.workspaceId, ref) };
  };
  app.put("/api/vault/grants/:ref/:agentId", grantRoute(true));
  app.delete("/api/vault/grants/:ref/:agentId", grantRoute(false));

  /** Who did what with the Vault, newest first; `?item=` for one item. Never a value. */
  app.get("/api/vault/audit", async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    const q = req.query as { item?: string; limit?: string };
    return v.history(c.workspaceId, q.item, Math.min(500, Math.max(1, Number(q.limit) || 100)));
  });

  // --- agents ---------------------------------------------------------------------------------

  const agentOf = (req: FastifyRequest, reply: FastifyReply) => {
    const c = need(req, reply);
    if (!c) return null;
    if (c.actor.kind !== "agent") return void reply.code(403).send({ error: "agents only" }), null;
    const agent = hub.store.agent(c.actor.id);
    if (!agent) return void reply.code(404).send({ error: "agent not found" }), null;
    return { c, agent };
  };

  app.get("/api/vault/mine", async (req, reply) => {
    const a = agentOf(req, reply);
    if (!a) return;
    return v.forAgent(a.agent);
  });

  app.post("/api/vault/fetch", async (req, reply) => {
    const a = agentOf(req, reply);
    if (!a) return;
    const body = parse(z.object({ item: z.string().trim().min(1).max(300), url: z.string().trim().min(1).max(4000), method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]).optional(), headers: z.record(z.string().max(200), z.string().max(8000)).optional(), body: z.string().max(1_000_000).optional() }), req.body, reply);
    if (!body) return;
    try {
      return await v.fetch(a.agent, body.item, body, h.requesterOf(a.c));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/vault/run", async (req, reply) => {
    const a = agentOf(req, reply);
    if (!a) return;
    const body = parse(z.object({ item: z.string().trim().min(1).max(300), command: z.string().min(1).max(20_000), timeout: z.number().int().min(1).max(600).optional() }), req.body, reply);
    if (!body) return;
    try {
      return await v.run(a.agent, body.item, body.command, body.timeout, h.requesterOf(a.c));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/vault/read", async (req, reply) => {
    const a = agentOf(req, reply);
    if (!a) return;
    const body = parse(z.object({ item: z.string().trim().min(1).max(300) }), req.body, reply);
    if (!body) return;
    try {
      return v.read(a.agent, body.item, h.requesterOf(a.c));
    } catch (err) {
      return fail(reply, err);
    }
  });

}
