/**
 * The session list and what can be done from it. People see sessions in chats they can see, guests
 * none; an agent sees its own and those of agents it made. Every action goes through the hub's own
 * run engine (cancel, retry, resume, a message in the chat); nothing here runs anything itself.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { SESSION_STATES, parseSessionId, sessionId, startsNewChat, type Message, type Session, ScreenPicks, type Actor, type MessagePart } from "@bubble-ai/core";
import type { Caller, FilesNamed } from "./api.ts";
import { pickParts, screenCheck } from "./picks.ts";
import type { Hub } from "./hub.ts";
import type { SessionKey, SessionRow } from "./sessions.ts";
import type { FileRecord, RunExtra } from "./store.ts";

interface Helpers {
  need: (req: FastifyRequest, reply: FastifyReply, opts?: { owner?: boolean; user?: boolean; notGuest?: boolean }) => Caller | null;
  parse: <S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply) => z.output<S> | null;
  channelVisible: (c: Caller, channelId: string) => unknown;
  filesNamed: FilesNamed;
  messageView: (c: Caller, m: Message) => Message;
  filesDir: string;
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

/** Whether this person may give this agent work in this chat, the way posting a message asks; or why not. */
export function workRefusal(hub: Hub, workspaceId: string, personId: string, row: Pick<SessionRow, "agentId" | "channelId">): { code: number; error: string } | null {
  const agent = hub.store.agent(row.agentId)!;
  const channel = hub.store.channel(row.channelId)!;
  if (agent.workspaceId !== workspaceId) return { code: 403, error: `${agent.name} is visiting from another workspace. Ask it from there.` };
  if (channel.archivedAt) return { code: 409, error: `#${channel.name} is archived; unarchive it first.` };
  const not = hub.whyNotAllowed(agent, personId);
  if (not) return { code: 403, error: not };
  if (!hub.answers(agent, personId)) return { code: 403, error: `${agent.name} only answers the people it was set up for.` };
  return null;
}

/**
 * A session of its own beside a person's direct chat with an agent, opened by one message: a new
 * session they start, or one an agent opens for itself (own-work.ts). `runId` is null when the agent
 * wasn't woken; a note in the session says why.
 */
export function openSession(hub: Hub, o: { workspaceId: string; agentId: string; channelId: string; requestedBy: string; author: Actor; body: string; parts: MessagePart[]; typed?: boolean; hop?: number; quiet?: boolean; extra?: RunExtra }): { message: Message; runId: string | null } {
  const message = hub.postMessage({ channelId: o.channelId, author: o.author, body: o.body, parts: o.parts, typed: o.typed, hop: o.hop, quiet: o.quiet, route: false, opensSession: true, onBehalfOf: o.requestedBy });
  // to this agent whoever else its words name
  const runId = hub.wake(o.agentId, message, o.workspaceId, message.id, o.requestedBy, o.extra);
  return { message, runId };
}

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
    c.actor.kind !== "agent" || visible(s.channelId) ? s : { ...s, channelName: "", title: "", asked: "", last: null, note: null, step: null, subAgents: s.subAgents.map((a) => ({ ...a, task: "", step: null })) };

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

  const view = (c: Caller, row: SessionRow, visible: (channelId: string) => boolean) => shown(c, sessions.view(c.workspaceId, row, c.actor.kind === "agent" ? store.agent(c.actor.id) : undefined)!, visible);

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
  const stop = (runs: { id: string; agentId: string; channelId: string; status: string }[], paused: SessionKey[], first?: () => void) => {
    // the computer each is on, also when its chat has moved since: that's the one that's told
    const found = runs.map((r) => ({ ...r, nodeId: hub.nodeOf(r.id) }));
    // a paused session ends too, with or without anything waiting in it
    const held = paused.filter((k) => sessions.paused(k));
    const idle = held.filter((k) => !sessions.replies(k).length).length;
    first?.();
    for (const r of [...found].sort((a, b) => Number(a.status === "running") - Number(b.status === "running"))) hub.cancelRun(r.id);
    // one that finished while we were getting here wasn't stopped, and isn't counted
    const done = found.filter((r) => store.run(r.id)?.status === "cancelled");
    const names = [...new Set(done.flatMap((r) => (r.status === "running" && r.nodeId && !hub.isNodeOnline(r.nodeId) ? [store.node(r.nodeId)?.name ?? "A device"] : [])))];
    for (const k of held) sessions.unpause(k);
    const stopped = done.length + idle;
    const message = !stopped
      ? "Nothing was running."
      : names.length
        ? `Stopped here. ${names.join(" and ")} ${names.length === 1 ? "is" : "are"} offline, so work there may go on until ${names.length === 1 ? "it reconnects and is" : "they reconnect and are"} told to stop.`
        : "Stopped.";
    return { stopped, offline: names, message };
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
    return stop(activeRuns(c.workspaceId), sessions.pausedIn(c.workspaceId), () => {
      for (const t of talks) {
        const d = store.discussion(t.id);
        if (d) hub.discussions.cancel(d);
      }
    });
  });

  /** An agent stops or pauses only from a run of its own, never the session it's in, and no further than who it works for. */
  const agentRefusal = (c: Caller, req: FastifyRequest, row: SessionRow): { code: number; error: string } | null => {
    if (c.actor.kind === "agent") {
      const here = hub.runFor(c.actor.id, req.headers["x-wisp-run"]);
      if (!here) return { code: 409, error: "I can't tell which run you're in, so sessions can't be stopped from here." };
      if (sessionId(c.actor.id, here.channelId, here.threadId) === sessionId(row.agentId, row.channelId, row.threadId))
        return { code: 409, error: "That's the session you're working in. To finish, just end your reply." };
      // working for someone, it reaches no further than they do
      const reach = hub.audience(row.channelId);
      if (here.requestedBy && reach && !reach(here.requestedBy)) return { code: 403, error: "That one is in a chat the person you're working for can't see." };
    }
    return null;
  };

  app.post("/api/sessions/:id/stop", async (req, reply) => {
    const c = h.need(req, reply, { notGuest: true });
    if (!c) return;
    const f = find(c, req, reply);
    if (!f) return;
    const no = agentRefusal(c, req, f.row);
    if (no) return reply.code(no.code).send({ error: no.error });
    return stop(activeRuns(c.workspaceId, f.row), [f.row]);
  });

  app.post("/api/sessions/:id/pause", async (req, reply) => {
    const c = h.need(req, reply, { notGuest: true });
    if (!c) return;
    const f = find(c, req, reply);
    if (!f) return;
    const no = agentRefusal(c, req, f.row);
    if (no) return reply.code(no.code).send({ error: no.error });
    if (sessions.paused(f.row)) return reply.code(409).send({ error: "It's already paused." });
    const replies = sessions.replies(f.row);
    const running = replies.find((r) => r.status === "running");
    const mark = running ?? replies[0];
    if (!mark) {
      const other = f.row.status === "queued" || f.row.status === "running";
      return reply.code(409).send({ error: other ? "This kind of work can't be paused. Stop it instead." : "It isn't working on anything, so there's nothing to pause." });
    }
    // marked first, so nothing waiting behind it starts as it ends
    sessions.pause(f.row, mark.id, c.actor);
    let offline: string[] = [];
    if (running) {
      const nodeId = hub.nodeOf(running.id);
      if (nodeId && !hub.isNodeOnline(nodeId)) offline = [store.node(nodeId)?.name ?? "A device"];
      hub.cancelRun(running.id);
    }
    return { offline, message: offline.length ? `Paused here. ${offline[0]} is offline, so work there may go on until it reconnects and is told to stop.` : "Paused." };
  });

  const refusal = (c: Caller, row: Pick<SessionRow, "agentId" | "channelId">) => workRefusal(hub, c.workspaceId, c.actor.id, row);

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
    // (and while it's working on that person's own Mac, only words said at that Mac)
    const mayAdd = f.row.status === "running" && !f.row.kind && (f.row.requestedBy === c.actor.id || c.viewer.role === "owner") && hub.macWork.mayAdd(f.row.runId);
    const message = hub.postMessage({ channelId, threadId, author: c.actor, body: inChat(f.row, body.text), typed: true, route: false, onBehalfOf: c.actor.id });
    const paused = !!sessions.paused(f.row);
    if (mayAdd && (await hub.sessions.steer(working, message.body))) return { delivery: "added", messageId: message.id, message: "Added to what it's doing now." };
    const runId = hub.wake(agentId, message, c.workspaceId, threadId, c.actor.id);
    if (!runId) return reply.code(409).send({ error: "It's in the chat, but the agent wasn't woken. The chat says why." });
    const queued = store.run(runId)?.status === "queued";
    const said = !queued ? "Sent; it's on it." : paused && sessions.paused(f.row) ? "It's paused. It gets this when you resume it." : "It can't take this mid-task, so it's next in line.";
    return { delivery: queued ? "queued" : "started", runId, messageId: message.id, message: said };
  });

  /** You opened it: nothing in it is new any more, on any of your screens. */
  app.post("/api/sessions/:id/read", async (req, reply) => {
    const c = h.need(req, reply, { user: true, notGuest: true });
    if (!c) return;
    const f = find(c, req, reply);
    if (!f) return;
    if (f.row.threadId) store.readSession(c.actor.id, f.row.threadId);
    else store.markRead(c.actor.id, f.row.channelId);
    sessions.touch(f.row);
    return { ok: true };
  });

  /**
   * Something else for an agent to do while it goes on with the rest: a session of its own in the
   * person's direct chat with it, opened by their words. Same agent, same memory, skills and apps.
   */
  app.post("/api/agents/:id/sessions", async (req, reply) => {
    const c = h.need(req, reply, { user: true, notGuest: true });
    if (!c) return;
    const body = h.parse(z.object({ text: z.string().trim().max(40_000).default(""), fileIds: z.array(z.string()).max(20).default([]), picks: ScreenPicks.optional() }), req.body, reply);
    if (!body) return;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    const files = h.filesNamed(c, body.fileIds, reply);
    if (!files) return;
    if (!body.text && !files.length && !body.picks?.length) return reply.code(400).send({ error: "Say what it should do." });
    if (startsNewChat(body.text)) return reply.code(400).send({ error: "This is already a new one. Say what it should do." });
    // the direct chat there is, if any: a message that's refused mustn't even open one
    const known = store.findDm(c.workspaceId, c.actor.id, agent.id);
    const pointed = pickParts(hub, c, known?.id ?? "", body.picks ?? [], files.map((f) => f.id));
    if ("error" in pointed) return reply.code(pointed.status).send({ error: pointed.error });
    // what's on a person's own screen goes only where they let it: asked before anything is kept
    const askable = !hub.whyNotAllowed(agent, c.actor.id) && hub.answers(agent, c.actor.id);
    const screen = screenCheck(hub, h.filesDir, c.actor.id, known?.id, pointed.parts, () => (askable ? [agent.id] : []));
    if (screen.refused) return reply.code(403).send(screen.refused);
    const channel = store.dmChannel(c.workspaceId, c.actor.id, agent.id);
    const no = refusal(c, { agentId: agent.id, channelId: channel.id });
    if (no) return reply.code(no.code).send({ error: no.error });
    const { message } = openSession(hub, { workspaceId: c.workspaceId, agentId: agent.id, channelId: channel.id, requestedBy: c.actor.id, author: c.actor, body: body.text, parts: [...files.map((f) => ({ type: "file" as const, fileId: f.id, name: f.name })), ...pointed.parts], typed: true });
    return { channelId: channel.id, threadId: message.id, message: h.messageView(c, message), ...(screen.notice ? { notice: screen.notice } : {}) };
  });

  app.post("/api/sessions/:id/retry", async (req, reply) => {
    const c = h.need(req, reply, { user: true, notGuest: true });
    if (!c) return;
    const f = find(c, req, reply);
    if (!f) return;
    if (sessions.paused(f.row)) return reply.code(409).send({ error: "It's paused. Resume it instead." });
    const run = store.run(f.row.runId)!;
    if ((run.status !== "failed" && run.status !== "cancelled") || !run.triggerMessageId || run.discussionId || run.kind)
      return reply.code(409).send({ error: "This one can't be tried again. Send the message again instead." });
    const no = refusal(c, f.row);
    if (no) return reply.code(no.code).send({ error: no.error });
    return { runId: hub.retryRun(run, c.actor.id) };
  });

  app.post("/api/sessions/:id/resume", async (req, reply) => {
    const c = h.need(req, reply, { user: true, notGuest: true });
    if (!c) return;
    const f = find(c, req, reply);
    if (!f) return;
    if (!sessions.paused(f.row)) return reply.code(409).send({ error: "It isn't paused." });
    const no = refusal(c, f.row);
    if (no) return reply.code(no.code).send({ error: no.error });
    const runId = hub.resumeSession(f.row, c.actor.id);
    if (!runId) return reply.code(409).send({ error: "There was nothing left to carry on with." });
    return { runId, message: store.run(runId)?.status === "queued" ? "Resumed. It starts as soon as it can." : "Carrying on." };
  });

  app.post("/api/sessions/:id/fresh", async (req, reply) => {
    const c = h.need(req, reply, { user: true, notGuest: true });
    if (!c) return;
    const f = find(c, req, reply);
    if (!f) return;
    if (f.row.threadId) return reply.code(409).send({ error: "A thread is one conversation. Start fresh in the main chat." });
    if (sessions.paused(f.row)) return reply.code(409).send({ error: "It's paused. Resume or stop it first." });
    if (f.row.status === "queued" || f.row.status === "running") return reply.code(409).send({ error: "It's still working. Stop it first, or wait until it's done." });
    const no = refusal(c, f.row);
    if (no) return reply.code(no.code).send({ error: no.error });
    // the chat's own "/new": a new conversation, so nothing from the last one is carried along; memory stays
    const message = hub.postMessage({ channelId: f.row.channelId, threadId: null, author: c.actor, body: inChat(f.row, "/new"), onBehalfOf: c.actor.id });
    return { conversationId: message.conversationId ?? message.id, message: "Started a new conversation. Its memory is kept." };
  });
}
