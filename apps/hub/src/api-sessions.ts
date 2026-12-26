/**
 * The session list and what can be done from it. People see sessions in chats they can see, guests
 * none; an agent sees its own and those of agents it made. Every action goes through the hub's own
 * run engine (cancel, retry, a message in the chat); nothing here runs anything itself.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { SESSION_STATES, parseSessionId, sessionId, type Session } from "@bubble-ai/core";
import type { Caller } from "./api.ts";
import type { Hub } from "./hub.ts";
import type { SessionRow } from "./sessions.ts";

interface Helpers {
  need: (req: FastifyRequest, reply: FastifyReply, opts?: { owner?: boolean; user?: boolean; notGuest?: boolean }) => Caller | null;
  parse: <S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply) => z.output<S> | null;
  channelVisible: (c: Caller, channelId: string) => unknown;
}

const states = z
  .string()
  .transform((s) => s.split(",").filter(Boolean))
  .pipe(z.array(z.enum(SESSION_STATES)));

const LIST = z.object({
  state: states.optional(),
  agent: z.string().max(100).optional(),
  channel: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export function registerSessionsApi(app: FastifyInstance, hub: Hub, h: Helpers) {
  const { store, sessions } = hub;

  /** Whether an agent is the caller or one it made (or made by one it made). */
  const kin = (c: Caller, agentId: string) => {
    let a = store.agent(agentId);
    for (let i = 0; a && i < 10; i++) {
      if (a.id === c.actor.id) return true;
      a = a.settings.parentAgentId ? store.agent(a.settings.parentAgentId) : undefined;
    }
    return false;
  };

  /** Which sessions this caller has any business knowing about. */
  const allowed = (c: Caller) => {
    const seen = new Map<string, boolean>();
    const visible = (channelId: string) => {
      let v = seen.get(channelId);
      if (v === undefined) seen.set(channelId, (v = !!h.channelVisible(c, channelId)));
      return v;
    };
    const kids = new Map<string, boolean>();
    const mine = (agentId: string) => {
      let v = kids.get(agentId);
      if (v === undefined) kids.set(agentId, (v = kin(c, agentId)));
      return v;
    };
    return { visible, has: (r: SessionRow) => (c.actor.kind === "agent" ? mine(r.agentId) : visible(r.channelId)) };
  };

  /** An agent hears that one it made is working in a chat it isn't in, but not where or what was said. */
  const shown = (c: Caller, s: Session, visible: (channelId: string) => boolean): Session =>
    c.actor.kind !== "agent" || visible(s.channelId) ? s : { ...s, channelName: "", asked: "", note: null, step: null, subAgents: s.subAgents.map((a) => ({ ...a, task: "", step: null })) };

  /** The session named in the address, if the caller may see it; else a 404. */
  const find = (c: Caller, req: FastifyRequest, reply: FastifyReply) => {
    const key = parseSessionId((req.params as { id: string }).id);
    const row = key && sessions.rows(c.workspaceId, key)[0];
    const may = allowed(c);
    if (!row || !may.has(row)) {
      reply.code(404).send({ error: "That session is gone." });
      return null;
    }
    return { row, visible: may.visible };
  };

  const view = (c: Caller, row: SessionRow, visible: (channelId: string) => boolean) => shown(c, sessions.view(c.workspaceId, row)!, visible);

  app.get("/api/sessions", async (req, reply) => {
    const c = h.need(req, reply, { notGuest: true });
    if (!c) return;
    const q = h.parse(LIST, req.query, reply);
    if (!q) return;
    const may = allowed(c);
    const found = sessions.sort(sessions.rows(c.workspaceId, { agentId: q.agent, channelId: q.channel }).filter((r) => may.has(r) && (!q.state?.length || q.state.includes(r.state))));
    const page = found.slice(q.offset, q.offset + q.limit);
    return { sessions: page.map((r) => view(c, r, may.visible)), total: found.length, next: q.offset + q.limit < found.length ? q.offset + q.limit : null };
  });

  app.get("/api/sessions/:id", async (req, reply) => {
    const c = h.need(req, reply, { notGuest: true });
    if (!c) return;
    const f = find(c, req, reply);
    if (!f) return;
    const hidden = c.actor.kind === "agent" && !f.visible(f.row.channelId);
    return { session: view(c, f.row, f.visible), steps: hidden ? [] : sessions.steps(c.workspaceId, f.row.runId) };
  });

  /** Cancel runs, queued ones first so nothing waiting starts as the working one ends. `first` ends what would start more. */
  const stop = (runs: { id: string; agentId: string; channelId: string; status: string }[], first?: () => void) => {
    const found = runs.map((r) => {
      const agent = store.agent(r.agentId);
      const run = store.run(r.id);
      return { ...r, nodeId: agent && run ? hub.placements.nodeFor(agent, run) : null };
    });
    first?.();
    for (const r of [...found].sort((a, b) => Number(a.status === "running") - Number(b.status === "running"))) hub.cancelRun(r.id);
    // one that finished while we were getting here wasn't stopped, and isn't counted
    const done = found.filter((r) => store.run(r.id)?.status === "cancelled");
    const names = [...new Set(done.flatMap((r) => (r.status === "running" && r.nodeId && !hub.isNodeOnline(r.nodeId) ? [store.node(r.nodeId)?.name ?? "A device"] : [])))];
    const message = !done.length
      ? "Nothing was running."
      : names.length
        ? `Stopped here. ${names.join(" and ")} ${names.length === 1 ? "is" : "are"} offline, so work there may go on until ${names.length === 1 ? "it reconnects and is" : "they reconnect and are"} told to stop.`
        : "Stopped.";
    return { stopped: done.length, offline: names, message };
  };

  const activeRuns = (workspaceId: string, only?: { agentId: string; channelId: string; threadId: string | null }) =>
    store.db
      .prepare(
        `SELECT r.id, r.agent_id AS agentId, r.channel_id AS channelId, r.status FROM runs r JOIN channels c ON c.id = r.channel_id
         WHERE c.workspace_id = ? AND r.status IN ('queued', 'running')${only ? " AND r.agent_id = ? AND r.channel_id = ? AND r.thread_id IS ?" : ""}`,
      )
      .all(workspaceId, ...(only ? [only.agentId, only.channelId, only.threadId] : [])) as { id: string; agentId: string; channelId: string; status: string }[];

  app.post("/api/sessions/stop-all", async (req, reply) => {
    const c = h.need(req, reply, { user: true, owner: true });
    if (!c) return;
    if ((req.body as { confirm?: unknown } | undefined)?.confirm !== true) return reply.code(400).send({ error: "This stops every agent at once. Send confirm: true to go ahead." });
    // a discussion whose speaker stops goes on to the next one, so discussions end first
    const talks = store.db.prepare("SELECT DISTINCT r.discussion_id AS id FROM runs r JOIN channels c ON c.id = r.channel_id WHERE c.workspace_id = ? AND r.discussion_id IS NOT NULL AND r.status IN ('queued', 'running')").all(c.workspaceId) as { id: string }[];
    return stop(activeRuns(c.workspaceId), () => {
      for (const t of talks) {
        const d = store.discussion(t.id);
        if (d) hub.discussions.cancel(d);
      }
    });
  });

  app.post("/api/sessions/:id/stop", async (req, reply) => {
    const c = h.need(req, reply, { notGuest: true });
    if (!c) return;
    const f = find(c, req, reply);
    if (!f) return;
    if (c.actor.kind === "agent") {
      const here = hub.runFor(c.actor.id, req.headers["x-wisp-run"]);
      if (!here) return reply.code(409).send({ error: "I can't tell which run you're in, so sessions can't be stopped from here." });
      if (sessionId(c.actor.id, here.channelId, here.threadId) === sessionId(f.row.agentId, f.row.channelId, f.row.threadId))
        return reply.code(409).send({ error: "That's the session you're working in. To finish, just end your reply." });
      // working for someone, it reaches no further than they do
      const reach = hub.audience(f.row.channelId);
      if (here.requestedBy && reach && !reach(here.requestedBy)) return reply.code(403).send({ error: "That one is in a chat the person you're working for can't see." });
    }
    return stop(activeRuns(c.workspaceId, f.row));
  });

  /** Whether this person may give this agent work in this chat, the way posting a message asks. */
  const refusal = (c: Caller, row: SessionRow): { code: number; error: string } | null => {
    const agent = store.agent(row.agentId)!;
    const channel = store.channel(row.channelId)!;
    if (agent.workspaceId !== c.workspaceId) return { code: 403, error: `${agent.name} is visiting from another workspace. Ask it from there.` };
    if (channel.archivedAt) return { code: 409, error: `#${channel.name} is archived; unarchive it first.` };
    const not = hub.whyNotAllowed(agent, c.actor.id);
    if (not) return { code: 403, error: not };
    if (!hub.answers(agent, c.actor.id)) return { code: 403, error: `${agent.name} only answers the people it was set up for.` };
    return null;
  };

  const inChat = (row: SessionRow, words: string) => {
    const channel = store.channel(row.channelId)!;
    const handle = store.agent(row.agentId)!.handle;
    return channel.kind === "dm" || words.includes(`@${handle}`) ? words : `@${handle} ${words}`;
  };

  app.post("/api/sessions/:id/send", async (req, reply) => {
    const c = h.need(req, reply, { user: true, notGuest: true });
    if (!c) return;
    const body = h.parse(z.object({ text: z.string().trim().min(1).max(8000) }), req.body, reply);
    if (!body) return;
    const f = find(c, req, reply);
    if (!f) return;
    if (body.text.startsWith("/")) return reply.code(400).send({ error: "Type commands in the chat itself." });
    const no = refusal(c, f.row);
    if (no) return reply.code(no.code).send({ error: no.error });
    const { agentId, channelId, threadId } = f.row;
    const working = store.run(f.row.runId)!;
    // words added to a run act with the authority of whoever it's for, so only they can add to it
    // (and nobody else at all while it's working on that person's own Mac)
    const mayAdd = f.row.status === "running" && !f.row.kind && (f.row.requestedBy === c.actor.id || (c.viewer.role === "owner" && !hub.macWork.holds(f.row.runId)));
    const message = hub.postMessage({ channelId, threadId, author: c.actor, body: inChat(f.row, body.text), typed: true, route: false, onBehalfOf: c.actor.id });
    if (mayAdd && (await hub.sessions.steer(working, message.body))) return { delivery: "added", messageId: message.id, message: "Added to what it's doing now." };
    const runId = hub.wake(agentId, message, c.workspaceId, threadId, c.actor.id);
    if (!runId) return reply.code(409).send({ error: "It's in the chat, but the agent wasn't woken. The chat says why." });
    const queued = store.run(runId)?.status === "queued";
    return { delivery: queued ? "queued" : "started", runId, messageId: message.id, message: queued ? "It can't take this mid-task, so it's next in line." : "Sent; it's on it." };
  });

  app.post("/api/sessions/:id/retry", async (req, reply) => {
    const c = h.need(req, reply, { user: true, notGuest: true });
    if (!c) return;
    const f = find(c, req, reply);
    if (!f) return;
    const run = store.run(f.row.runId)!;
    if ((run.status !== "failed" && run.status !== "cancelled") || !run.triggerMessageId || run.discussionId || run.kind)
      return reply.code(409).send({ error: "This one can't be tried again. Send the message again instead." });
    const no = refusal(c, f.row);
    if (no) return reply.code(no.code).send({ error: no.error });
    return { runId: hub.retryRun(run, c.actor.id) };
  });

  app.post("/api/sessions/:id/fresh", async (req, reply) => {
    const c = h.need(req, reply, { user: true, notGuest: true });
    if (!c) return;
    const f = find(c, req, reply);
    if (!f) return;
    if (f.row.threadId) return reply.code(409).send({ error: "A thread is one conversation. Start fresh in the main chat." });
    if (f.row.status === "queued" || f.row.status === "running") return reply.code(409).send({ error: "It's still working. Stop it first, or wait until it's done." });
    const no = refusal(c, f.row);
    if (no) return reply.code(no.code).send({ error: no.error });
    // the chat's own "/new": a new conversation, so nothing from the last one is carried along; memory stays
    const message = hub.postMessage({ channelId: f.row.channelId, threadId: null, author: c.actor, body: inChat(f.row, "/new"), onBehalfOf: c.actor.id });
    return { conversationId: message.conversationId ?? message.id, message: "Started a new conversation. Its memory is kept." };
  });
}
