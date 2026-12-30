/**
 * /api/widgets: the snapshot iPhone widgets draw from, agents' custom widgets (agents set their
 * own, people see, remove and switch them off), the widget-only sign-in, and Live Activity tokens.
 * A widget token reaches the routes marked `person` here and nothing else (widgets.ts answering).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { PLACED_WIDGETS, WIDGET_CONTENT, WIDGET_KEY, type Channel } from "@bubble-ai/core";
import type { Caller } from "./api.ts";
import { bearer, sha } from "./auth.ts";
import { lookPhotoProblem } from "./chat-background.ts";
import { holdsSecret } from "./connectors.ts";
import type { Hub } from "./hub.ts";
import { canSeeChannel, viewOf, widgetSnapshot } from "./widget-snapshot.ts";
import { WIDGET_TOKEN_PREFIX, type WidgetSignIn } from "./widgets.ts";

interface Helpers {
  need: (req: FastifyRequest, reply: FastifyReply, opts?: { owner?: boolean; user?: boolean; notGuest?: boolean }) => Caller | null;
  parse: <S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply) => z.output<S> | null;
  filesDir: string;
}

const SET = z.object({
  key: WIDGET_KEY,
  content: WIDGET_CONTENT,
  channelId: z.string().max(100).optional(),
  staleAfterMinutes: z.number().int().min(5).max(43_200).optional(),
});
const SETTINGS = z.object({ agentId: z.string().max(100), enabled: z.boolean() });
const PLACED = z.object({ kinds: z.array(z.enum(PLACED_WIDGETS)).max(50) });
const ACTIVITY = z
  .object({
    kind: z.enum(["start", "update"]),
    token: z.string().regex(/^[0-9a-fA-F]{16,512}$/, "an ActivityKit push token, in hex"),
    sessionId: z.string().max(400).optional(),
    bundleId: z.string().max(200).optional(),
    environment: z.enum(["production", "sandbox"]).optional(),
  })
  .refine((t) => t.kind === "start" || !!t.sessionId, { message: "an update token needs its sessionId", path: ["sessionId"] });

const NO_SECRETS = "A widget can't hold passwords, keys, tokens or card numbers. Leave that out.";

export function registerWidgetsApi(app: FastifyInstance, hub: Hub, h: Helpers) {
  const { store, widgets } = hub;

  /** A person, from their full sign-in or the widget's own. */
  const person = (req: FastifyRequest, reply: FastifyReply): WidgetSignIn | null => {
    const token = bearer(req.headers.authorization);
    if (token?.startsWith(WIDGET_TOKEN_PREFIX)) {
      const who = widgets.resolve(token);
      if (!who) reply.code(401).send({ error: "unauthorized" });
      return who;
    }
    const c = h.need(req, reply, { user: true });
    return c && { userId: c.actor.id, workspaceId: c.workspaceId, role: c.viewer.role!, sessionHash: sha(token!) };
  };

  /**
   * Who an agent is working for right now: the person behind the run it's on. No run, or several
   * with no word on which, is nobody, so one person's numbers never land on another's phone.
   */
  const workingFor = (c: Caller, req: FastifyRequest) => {
    const run = hub.runFor(c.actor.id, req.headers["x-wisp-run"]);
    const userId = run?.requestedBy;
    const role = userId ? store.role(c.workspaceId, userId) : null;
    return userId && (role === "owner" || role === "member") ? { userId, role, channelId: run.channelId } : null;
  };
  /** Whether a phone of theirs has a widget agents fill in; without one, nothing an agent makes shows anywhere. */
  const onPhone = (userId: string, workspaceId: string) => widgets.placed(userId, workspaceId).includes("custom");
  const NOBODY = "You're not working for anyone right now, so there's nobody to make a widget for. Do it while you're answering them.";

  app.get("/api/widgets/snapshot", async (req, reply) => {
    const who = person(req, reply);
    if (!who) return;
    const body = JSON.stringify(widgetSnapshot(hub, who));
    const etag = `"${crypto.createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`;
    reply.header("etag", etag).header("cache-control", "private, no-cache");
    if (req.headers["if-none-match"]?.split(/\s*,\s*/).some((t) => t.replace(/^W\//, "") === etag)) return reply.code(304).send();
    return reply.type("application/json; charset=utf-8").send(body);
  });

  /** An agent's photo, for a widget that can't fetch /api/files. */
  app.get("/api/widgets/agents/:id/photo", async (req, reply) => {
    const who = person(req, reply);
    if (!who) return;
    const agent = store.agent((req.params as { id: string }).id);
    const url = agent && agent.workspaceId === who.workspaceId ? agent.settings.appearance?.photo : undefined;
    const file = url && !lookPhotoProblem(store, who.workspaceId, url) ? store.file(url.slice(url.lastIndexOf("/") + 1)) : undefined;
    if (!file) return reply.code(404).send({ error: "This agent has no photo." });
    reply.header("content-type", file.mime).header("x-content-type-options", "nosniff").header("content-security-policy", "default-src 'none'; sandbox");
    return reply.send(fs.createReadStream(path.join(h.filesDir, file.sha256.slice(0, 2), file.sha256)));
  });

  app.post("/api/widgets/token", async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return;
    return { token: widgets.issueToken(sha(bearer(req.headers.authorization)!), c.actor.id, c.workspaceId) };
  });

  app.put("/api/widgets/placed", async (req, reply) => {
    const who = person(req, reply);
    if (!who) return;
    const body = h.parse(PLACED, req.body, reply);
    if (!body) return;
    widgets.setPlaced(who, body.kinds);
    return { ok: true };
  });

  app.post("/api/widgets/activity-token", async (req, reply) => {
    const who = person(req, reply);
    if (!who) return;
    const body = h.parse(ACTIVITY, req.body, reply);
    if (!body) return;
    if (who.role === "guest") return reply.code(403).send({ error: "Guests can't follow what agents are working on." });
    const refused = widgets.activities.register(who, body);
    if (refused) return reply.code(404).send(refused);
    return { ok: true };
  });

  /** A person's custom widgets; an agent sees its own for whoever it's working for. */
  app.get("/api/widgets", async (req, reply) => {
    const c = h.need(req, reply);
    if (!c) return;
    if (c.actor.kind === "agent") {
      const to = workingFor(c, req);
      if (!to) return reply.code(409).send({ error: NOBODY });
      return { widgets: widgets.list(c.workspaceId, to.userId, { agentId: c.actor.id }), off: widgets.turnedOff(to.userId).includes(c.actor.id), onPhone: onPhone(to.userId, c.workspaceId) };
    }
    return {
      widgets: hub.vaultItems.redactor(c.workspaceId).deep(widgets.list(c.workspaceId, c.actor.id)),
      off: widgets.turnedOff(c.actor.id).filter((a) => store.agent(a)?.workspaceId === c.workspaceId),
      placed: widgets.placed(c.actor.id, c.workspaceId),
    };
  });

  /** An agent makes or updates one of its widgets for the person it's working for. */
  app.put("/api/widgets", async (req, reply) => {
    const c = h.need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "Agents make widgets. Ask one to." });
    const body = h.parse(SET, req.body, reply);
    if (!body) return;
    const to = workingFor(c, req);
    if (!to) return reply.code(409).send({ error: NOBODY });
    if (widgets.turnedOff(to.userId).includes(c.actor.id)) return reply.code(403).send({ error: "They turned your widgets off. Leave it unless they ask for one." });
    const words = JSON.stringify(body.content);
    if (hub.redact(c.workspaceId, words) !== words || texts(body.content).some(holdsSecret)) return reply.code(400).send({ error: NO_SECRETS });

    // the chat the widget opens: the one named, else where it was asked, else their DM with this agent.
    // Only a chat the person can see and the agent is in.
    const view = viewOf(hub, { userId: to.userId, workspaceId: c.workspaceId, role: to.role, sessionHash: "" });
    const mine = store.memberOf(c.actor);
    const fits = (ch: Channel | undefined) => !!ch && canSeeChannel(view, ch) && (mine.has(ch.id) || ch.id === to.channelId);
    if (body.channelId && !fits(store.channel(body.channelId))) return reply.code(403).send({ error: "That chat isn't one you're both in." });
    const dm = () => store.channels(c.workspaceId).find((ch) => ch.kind === "dm" && mine.has(ch.id) && view.memberOf.has(ch.id));
    const channelId = body.channelId ?? (to.channelId && fits(store.channel(to.channelId)) ? to.channelId : (dm()?.id ?? null));

    const made = widgets.set({
      workspaceId: c.workspaceId,
      userId: to.userId,
      agentId: c.actor.id,
      key: body.key,
      content: body.content,
      channelId,
      staleAfter: body.staleAfterMinutes ? new Date(Date.now() + body.staleAfterMinutes * 60_000).toISOString() : null,
    });
    if ("error" in made) return reply.code(409).send(made);
    return { ...made, onPhone: onPhone(to.userId, c.workspaceId) };
  });

  app.delete("/api/widgets/:id", async (req, reply) => {
    const c = h.need(req, reply);
    if (!c) return;
    const widgetId = (req.params as { id: string }).id;
    const to = c.actor.kind === "agent" ? workingFor(c, req) : null;
    if (c.actor.kind === "agent" && !to) return reply.code(409).send({ error: NOBODY });
    const gone = to ? widgets.remove(c.workspaceId, to.userId, widgetId, c.actor.id) : widgets.remove(c.workspaceId, c.actor.id, widgetId);
    if (!gone) return reply.code(404).send({ error: "That widget is gone, or isn't yours to remove." });
    return { ok: true };
  });

  /** Switch an agent's widgets off (they disappear and it can't make more) or back on. */
  app.patch("/api/widgets/settings", async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return;
    const body = h.parse(SETTINGS, req.body, reply);
    if (!body) return;
    if (store.agent(body.agentId)?.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "That agent is gone." });
    widgets.setAllowed(c.workspaceId, c.actor.id, body.agentId, body.enabled);
    return { off: widgets.turnedOff(c.actor.id).filter((a) => store.agent(a)?.workspaceId === c.workspaceId) };
  });
}

/** Every string in a widget's content. */
function texts(v: unknown): string[] {
  if (typeof v === "string") return [v];
  return v && typeof v === "object" ? Object.values(v).flatMap(texts) : [];
}
