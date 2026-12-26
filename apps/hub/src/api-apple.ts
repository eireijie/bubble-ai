import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { APPLE_APPS, APPLE_SETTINGS_PANES, AppleLocationReport, AppleOp, ApplePlace, ApplePlaceEvent, type AppleApp } from "@bubble-ai/core";
import type { Caller } from "./api.ts";
import { APPLE_OFF, AppleError, isChange } from "./apple.ts";
import type { Hub } from "./hub.ts";

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { user?: boolean; owner?: boolean; member?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
  requesterOf(c: Caller): string | null;
  dataDir: string;
}

const level = z.union([z.literal(0), z.literal(1), z.literal(2)]);
const SettingsPatch = z
  .object({
    macNodeId: z.string().max(100).nullable(),
    levels: z.object({ messages: level, contacts: level, calendar: level, reminders: level, location: level }).partial(),
    allAgents: z.boolean(),
    agentIds: z.array(z.string().max(100)).max(500),
    offAgentIds: z.array(z.string().max(100)).max(500),
    speakUp: z.object({ unanswered: z.boolean(), unansweredFrom: z.array(z.string().trim().min(1).max(200)).max(100), calendar: z.boolean(), reminders: z.boolean(), places: z.boolean() }).partial(),
    iphoneId: z.string().max(200).nullable(),
    places: z.array(ApplePlace).max(20),
  })
  .partial()
  .strict();

const Device = { deviceId: z.string().trim().min(1).max(200), deviceName: z.string().trim().max(80).default("iPhone") };

/**
 * Apple, a Marketplace item. People add it and change it on its page; the iPhone reports location and places;
 * agents read through the apple tools and ask before any change. Nothing answers until it's added.
 */
export function registerAppleApi(app: FastifyInstance, hub: Hub, h: Helpers) {
  const { need, parse } = h;
  const apple = hub.apple;
  apple.configure({ dataDir: h.dataDir });

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof AppleError) return reply.code(err.status).send({ error: err.message });
    throw err;
  };
  const caller = (req: FastifyRequest, reply: FastifyReply, opts?: { owner?: boolean; user?: boolean }) => {
    const c = need(req, reply, opts);
    if (!c) return null;
    if (!apple.on(c.workspaceId)) {
      reply.code(404).send({ error: APPLE_OFF });
      return null;
    }
    return c;
  };

  // --- people --------------------------------------------------------------------------------------

  // its page shows before it's added too (which Mac and iPhone it would use)
  app.get("/api/apple", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    reply.header("cache-control", "no-store");
    return apple.view(c.workspaceId);
  });

  /** Add Apple, or one of its apps: every agent can use it right away. */
  app.post("/api/apple/add", async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    const body = parse(z.object({ apps: z.array(z.enum(APPLE_APPS)).max(APPLE_APPS.length).optional() }).strict(), req.body ?? {}, reply);
    if (!body) return;
    try {
      apple.add(c.workspaceId, body.apps);
      return apple.view(c.workspaceId);
    } catch (e) {
      return fail(reply, e);
    }
  });

  /** One agent's Apple switch, from its own profile (owners). */
  app.route({
    method: ["PUT", "DELETE"],
    url: "/api/apple/agents/:agentId",
    handler: async (req, reply) => {
      const c = need(req, reply, { owner: true });
      if (!c) return;
      const agentId = (req.params as { agentId: string }).agentId;
      if (hub.store.agent(agentId)?.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
      try {
        apple.setAgent(c.workspaceId, agentId, req.method === "PUT");
        return apple.view(c.workspaceId);
      } catch (e) {
        return fail(reply, e);
      }
    },
  });

  app.put("/api/apple/settings", async (req, reply) => {
    const c = caller(req, reply, { owner: true });
    if (!c) return;
    const body = parse(SettingsPatch, req.body, reply);
    if (!body) return;
    try {
      apple.save(c.workspaceId, body);
      return apple.view(c.workspaceId);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/api/apple/mac/permission", async (req, reply) => {
    const c = caller(req, reply, { owner: true });
    if (!c) return;
    const body = parse(z.object({ pane: z.enum(APPLE_SETTINGS_PANES) }), req.body, reply);
    if (!body) return;
    try {
      await apple.requestPermission(c.workspaceId, body.pane);
      return apple.view(c.workspaceId);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/api/apple/mac/refresh", async (req, reply) => {
    const c = caller(req, reply, { owner: true });
    if (!c) return;
    await apple.refresh(c.workspaceId);
    return apple.view(c.workspaceId);
  });

  // icons show on the Marketplace rows before Apple is added
  app.get("/api/apple/icons/:app", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const name = String((req.params as { app: string }).app).replace(/\.png$/, "");
    if (!(APPLE_APPS as readonly string[]).includes(name)) return reply.code(404).send({ error: "no such icon" });
    const png = await apple.icon(c.workspaceId, name as AppleApp).catch(() => null);
    if (!png) {
      // Keep Marketplace requests successful even when no Mac can supply an icon.
      // The marker lets the web app keep its app-specific line icon and retry later.
      reply.header("x-apple-icon-fallback", "1").header("cache-control", "private, no-store");
      return reply.type("image/png").send(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=", "base64"));
    }
    reply.header("cache-control", "private, max-age=86400");
    return reply.type("image/png").send(png);
  });

  // --- the iPhone ----------------------------------------------------------------------------------

  app.post("/api/apple/location", async (req, reply) => {
    const c = caller(req, reply, { user: true });
    if (!c) return;
    const body = parse(AppleLocationReport.extend(Device), req.body, reply);
    if (!body) return;
    try {
      apple.report(c.workspaceId, c.actor.id, body);
      return { ok: true };
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/api/apple/place-event", async (req, reply) => {
    const c = caller(req, reply, { user: true });
    if (!c) return;
    const body = parse(ApplePlaceEvent.extend({ deviceId: Device.deviceId }), req.body, reply);
    if (!body) return;
    try {
      apple.placeEvent(c.workspaceId, c.actor.id, body);
      return { ok: true };
    } catch (e) {
      return fail(reply, e);
    }
  });

  // --- agents ----------------------------------------------------------------------------------------

  const agentOf = (c: Caller, reply: FastifyReply) => {
    if (c.actor.kind !== "agent") {
      reply.code(403).send({ error: "agents only" });
      return null;
    }
    const agent = hub.store.agent(c.actor.id);
    if (!agent) reply.code(404).send({ error: "agent not found" });
    return agent ?? null;
  };

  /** Which Apple apps this agent may use and how far (an empty object when none). */
  app.get("/api/apple/mine", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const agent = agentOf(c, reply);
    if (!agent) return;
    return apple.levelsFor(agent);
  });

  /** Read something, or ask to change something (always asked first). */
  app.post("/api/apple/agent", async (req, reply) => {
    const c = caller(req, reply);
    if (!c) return;
    const agent = agentOf(c, reply);
    if (!agent) return;
    const op = parse(AppleOp, req.body, reply);
    if (!op) return;
    if (op.op === "status" || op.op === "request_permission" || op.op === "icons") return reply.code(403).send({ error: "That's for Apple's page in the Marketplace, not agents." });
    try {
      if (!isChange(op)) return { status: "done", result: await apple.agentRead(agent, op, req.headers["x-wisp-run"]) };
      const r = await apple.agentChange(agent, op, h.requesterOf(c));
      return { status: "asked", approvalId: r.asked, message: `Asked the person: "${r.summary}". The card already asks them, so end your turn now without a reply; you'll get a message with their answer.` };
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/api/apple/agent/location", async (req, reply) => {
    const c = caller(req, reply);
    if (!c) return;
    const agent = agentOf(c, reply);
    if (!agent) return;
    try {
      return await apple.agentLocation(agent, req.headers["x-wisp-run"]);
    } catch (e) {
      return fail(reply, e);
    }
  });
}
