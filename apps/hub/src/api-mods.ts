import { ModCapability, ModPackage } from "@bubble-ai/core";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Caller } from "./api.ts";
import type { Hub } from "./hub.ts";
import { Mods, evaluateMod } from "./mods.ts";
import { ProposalError, checkMod, proposeMod } from "./mod-build.ts";
import { GUIDE_TOPICS, guideText } from "./guide.ts";

type Helpers = {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { owner?: boolean; user?: boolean; member?: boolean; notGuest?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
  /** the person a caller works for */
  requesterOf(c: Caller): string | null;
};
const Install = z.object({ package: ModPackage, grants: z.array(ModCapability).max(3), agentIds: z.array(z.string().max(80)).max(100).default([]) }).strict();
const Run = z.object({ event: z.string().max(40).default("open"), fields: z.record(z.string().max(4000)).default({}) }).strict();

const Sample = z.object({ event: z.string().max(40).optional(), fields: z.record(z.string().max(4000)).optional(), state: z.unknown().optional(), results: z.array(z.unknown()).max(4).optional() }).strict();
/** `package` is checked by checkMod, so a mistake in it comes back in words the author can act on. */
const Check = Sample.extend({ package: z.unknown() });
const Propose = z.object({ package: z.unknown(), agents: z.array(z.string().max(40)).max(20).optional(), grants: z.array(ModCapability).max(3).optional(), why: z.string().max(500).optional(), sample: Sample.optional() }).strict();

export function registerModApi(app: FastifyInstance, hub: Hub, { need, parse, requesterOf }: Helpers) {
  const mods = new Mods(hub.store.db);
  const running = new Set<string>();
  app.get("/api/mods", async (req, reply) => {
    const c = need(req, reply, { notGuest: true }); if (!c) return;
    return mods.list(c.workspaceId).filter(m => c.actor.kind === "user" || m.agentIds.includes(c.actor.id));
  });
  app.get("/api/mods/registry", async (req, reply) => {
    const c = need(req, reply, { notGuest: true }); if (!c) return;
    return mods.list(c.workspaceId).filter(m => m.published).map(m => ({ package: m.package, hash: m.hash }));
  });
  // --- agents writing mods: read how, check it in the sandbox, then ask the owner -----------------
  app.get("/api/guide/:topic", async (req, reply) => {
    const c = need(req, reply); if (!c) return;
    const topic = GUIDE_TOPICS.find(t => t === (req.params as { topic: string }).topic);
    if (!topic) return reply.code(404).send({ error: `There's no such topic. Topics: ${GUIDE_TOPICS.join(", ")}.` });
    return { topic, text: guideText(topic) };
  });
  app.post("/api/mods/check", async (req, reply) => {
    const c = need(req, reply, { notGuest: true }); if (!c) return;
    const body = parse(Check, req.body, reply); if (!body) return;
    const { package: pkg, ...sample } = body;
    return checkMod(pkg, sample);
  });
  app.post("/api/mods/propose", async (req, reply) => {
    const c = need(req, reply); if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents only; owners add mods with POST /api/mods" });
    const body = parse(Propose, req.body, reply); if (!body) return;
    try {
      const asked = await proposeMod(hub, hub.store.agent(c.actor.id)!, requesterOf(c), body as Parameters<typeof proposeMod>[3]);
      return { approvalId: asked.approval.id, message: asked.message };
    } catch (e) {
      if (e instanceof ProposalError) return reply.code(e.status).send({ error: e.message });
      throw e;
    }
  });
  app.post("/api/mods", async (req, reply) => {
    const c = need(req, reply, { owner: true, user: true }); if (!c) return;
    const body = parse(Install, req.body, reply); if (!body) return;
    if (body.agentIds.some(id => hub.store.agent(id)?.workspaceId !== c.workspaceId)) return reply.code(400).send({ error: "Choose agents from this workspace" });
    try { return mods.install(c.workspaceId, body.package, body.grants, body.agentIds); }
    catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
  });
  app.post("/api/mods/:id/publish", async (req, reply) => {
    const c = need(req, reply, { owner: true, user: true }); if (!c) return;
    const id = (req.params as { id: string }).id;
    if (!mods.get(c.workspaceId, id)) return reply.code(404).send({ error: "Mod not found" });
    hub.store.db.prepare("UPDATE community_mods SET published=1 WHERE workspace_id=? AND id=?").run(c.workspaceId, id);
    return { ok: true };
  });
  app.delete("/api/mods/:id", async (req, reply) => {
    const c = need(req, reply, { owner: true, user: true }); if (!c) return;
    mods.remove(c.workspaceId, (req.params as { id: string }).id);
    return { ok: true, stateRetained: true };
  });
  app.post("/api/mods/:id/run", async (req, reply) => {
    const c = need(req, reply, { notGuest: true }); if (!c) return;
    const id = (req.params as { id: string }).id;
    const mod = mods.get(c.workspaceId, id);
    if (!mod || (c.actor.kind === "agent" && !mod.agentIds.includes(c.actor.id))) return reply.code(404).send({ error: "Mod not available to this agent" });
    const body = parse(Run, req.body ?? {}, reply); if (!body) return;
    if (Object.keys(body.fields).length > 8) return reply.code(400).send({ error: "Too many fields" });
    const actor = `${c.actor.kind}:${c.actor.id}`;
    const lock = `${c.workspaceId}:${id}:${actor}`;
    if (running.has(lock)) return reply.code(409).send({ error: "This mod is already running; wait for it to finish" });
    running.add(lock);
    const state = mods.state(c.workspaceId, id, actor);
    // Forward only this caller's identity to the existing memory APIs. Their ACLs, path validation,
    // secret guards and authorship remain authoritative; no token is ever passed to mod code.
    const headers: Record<string, string> = {};
    for (const name of ["authorization", "x-wisp-agent", "x-wisp-run", "x-bubble-agent", "x-bubble-run"]) {
      const value = req.headers[name]; if (typeof value === "string") headers[name] = value;
    }
    try {
      let results: unknown[] = [];
      for (let round = 0; round < 4; round++) {
        const output = await evaluateMod(mod.package.code, { ...body, state, results });
        // Recheck install/grants before every capability dispatch, including revocation during await.
        const current = mods.get(c.workspaceId, id);
        if (!current || current.hash !== mod.hash || (c.actor.kind === "agent" && !current.agentIds.includes(c.actor.id))) throw new Error("Mod was removed or updated; reopen it");
        if (!output.requests.length) {
          mods.saveState(c.workspaceId, id, actor, output.state ?? state);
          return output;
        }
        if (round === 3) break;
        results = [];
        for (const request of output.requests) {
          const granted = mods.get(c.workspaceId, id);
          if (!granted || granted.hash !== mod.hash || (c.actor.kind === "agent" && !granted.agentIds.includes(c.actor.id)) || !granted.grants.includes(request.method)) throw new Error(`Permission required: ${request.method}. Ask a workspace owner to review this mod.`);
          const url = request.method === "memory.search" ? `/api/vault/search?q=${encodeURIComponent(request.query ?? "")}&limit=10` : `/api/vault/note${request.method === "memory.read" ? `?path=${encodeURIComponent(request.path ?? "")}` : ""}`;
          const response = await app.inject({ method: request.method === "memory.write" ? "PUT" : "GET", url, headers, ...(request.method === "memory.write" ? { payload: { path: request.path, content: request.content, message: `Mod ${id}` } } : {}) });
          // a note that isn't there yet reads as null, so a mod can start one
          const missing = request.method === "memory.read" && response.statusCode === 404;
          if (response.statusCode >= 400 && !missing) throw new Error(`Memory request refused (${response.statusCode})`);
          const data = missing ? null : response.json();
          const serialized = JSON.stringify(data);
          if (serialized.length > 32_000) throw new Error("Memory result too large; request a smaller note");
          results.push({ id: request.id, data });
        }
      }
      throw new Error("Mod requested too many tool rounds");
    } catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
    finally { running.delete(lock); }
  });
}
