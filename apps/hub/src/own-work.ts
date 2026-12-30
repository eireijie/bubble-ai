/**
 * A task an agent takes on by itself (work_on_my_own): a session of its own in its person's direct
 * chat with it, on its own computer, so they aren't kept waiting. When that work is over, one
 * message goes back to the chat it was asked in. Where it came from is kept on the run that opened
 * it (store.ts OwnOrigin), so a restart in between loses nothing.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { pickFiles, sessionId, type Message, type MessagePart } from "@bubble-ai/core";
import type { Caller } from "./api.ts";
import { openSession, workRefusal } from "./api-sessions.ts";
import type { Hub } from "./hub.ts";
import { handedOn, mayReceiveScreen, showsScreenOf } from "./screen-content.ts";
import { sessionTitle } from "./sessions.ts";
import type { OwnOrigin, Store } from "./store.ts";
import { saysStop } from "./voice-stop.ts";

/** How many an agent may have going on its own at once. */
export const OWN_AT_ONCE = 3;
/** A report stays short; the whole of it is where the work was done. */
const REPORT_MAX = 700;

type Run = NonNullable<ReturnType<Store["run"]>>;

/** A session an agent opened for itself. `stopped`: its person stopped it (or paused it, until they resume). */
export interface Opened {
  root: string;
  own: OwnOrigin;
  stopped: boolean;
}

/** The session a thread is, when an agent opened it for itself: as its latest try at the opening message says. */
export function openedBy(hub: Hub, agentId: string, threadId: string | null): Opened | null {
  if (!threadId) return null;
  const r = hub.store.db.prepare("SELECT status, extra_json AS extra FROM runs WHERE agent_id = ? AND thread_id = ? AND trigger_message_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(agentId, threadId, threadId) as { status: string; extra: string | null } | undefined;
  const own = r?.extra ? (JSON.parse(r.extra) as { own?: OwnOrigin }).own : undefined;
  return own ? { root: threadId, own, stopped: r!.status === "cancelled" } : null;
}

/** Is there more to come in that session: something going or waiting there, a yes, a sign-in or a person's turn at its computer it waits on, or work it handed out? */
function unfinished(hub: Hub, run: Run): boolean {
  const { db } = hub.store;
  const thread = run.threadId!;
  if (db.prepare("SELECT 1 FROM runs WHERE agent_id = ? AND thread_id = ? AND id != ? AND status IN ('queued', 'running')").get(run.agentId, thread, run.id)) return true;
  if (db.prepare("SELECT 1 FROM approvals WHERE agent_id = ? AND thread_id = ? AND status = 'pending'").get(run.agentId, thread)) return true;
  if (db.prepare("SELECT 1 FROM tasks WHERE origin_thread_id = ? AND status IN ('open', 'in_progress')").get(thread)) return true;
  // a person has its computer: it's woken to go on once that's free, unless this went wrong
  if (hub.store.run(run.id)?.status === "done" && hub.computers.waits(run.id)) return true;
  const workspaceId = hub.store.channel(run.channelId)?.workspaceId;
  return !!workspaceId && hub.store.computers(workspaceId).some((c) => c.help?.agentId === run.agentId && c.help.threadId === thread);
}

function markReported(hub: Hub, agentId: string, root: string) {
  hub.store.db.prepare("UPDATE runs SET extra_json = json_set(extra_json, '$.own.reported', json('true')) WHERE agent_id = ? AND thread_id = ? AND trigger_message_id = ? AND json_extract(extra_json, '$.own') IS NOT NULL").run(agentId, root, root);
}

/** A session's first request that failed is tried again: that it couldn't finish was told, how it goes now wasn't. */
export function reopened(hub: Hub, run: Run): Run {
  if (!run.threadId || run.triggerMessageId !== run.threadId || !run.extra.own?.reported) return run;
  hub.store.db.prepare("UPDATE runs SET extra_json = json_remove(extra_json, '$.own.reported') WHERE agent_id = ? AND thread_id = ? AND trigger_message_id = ? AND json_extract(extra_json, '$.own') IS NOT NULL").run(run.agentId, run.threadId, run.threadId);
  return hub.store.run(run.id) ?? run;
}

/** The session a finishing run ends, when the agent opened it for itself and hasn't said how it went; else null. */
export function reportDue(hub: Hub, run: Run): Opened | null {
  const opened = run.kind ? null : openedBy(hub, run.agentId, run.threadId);
  if (!opened || opened.own.reported || opened.stopped) return null;
  // they told it to stop there, so they know how it ended
  const asked = hub.store.message(run.triggerMessageId);
  if (asked?.author.kind === "user" && saysStop(asked.body)) {
    markReported(hub, run.agentId, opened.root);
    return null;
  }
  return unfinished(hub, run) ? null : opened;
}

/** The start of a long result, cut after a sentence (or a line), with a code block it was in closed. */
export function shortened(text: string, max = REPORT_MAX): string {
  const all = text.trim();
  if (all.length <= max) return all;
  const head = all.slice(0, max);
  const sentence = [...head.matchAll(/[.!?](?=\s)|\n/g)].at(-1)?.index ?? 0;
  const space = head.lastIndexOf(" ");
  const cut = sentence > max / 3 ? head.slice(0, sentence + 1).trimEnd() : `${head.slice(0, space > max / 3 ? space : max).trimEnd()}…`;
  return (cut.match(/^\s*```/gm)?.length ?? 0) % 2 ? `${cut}\n\`\`\`` : cut;
}

/**
 * Say how it went in the chat it was asked in: once, by the agent, waking nobody. The first line
 * stands alone, since a call reads it out. True when it was said.
 */
export function sendReport(hub: Hub, run: Run, opened: Opened, result: { said: string; files: MessagePart[] } | { why: string }): boolean {
  markReported(hub, run.agentId, opened.root);
  const { store } = hub;
  const { own, root } = opened;
  const channel = store.channel(own.channelId);
  const sees = channel && hub.audience(channel.id);
  // nowhere left to say it that they can still see: what was done is in its session
  if (!channel || channel.archivedAt || !store.isMember(channel.id, { kind: "agent", id: run.agentId }) || (sees && !sees(run.requestedBy!)) || (own.threadId && !store.message(own.threadId))) return false;
  // none left when they deleted the message that opened it
  const title = sessionTitle(store.openingWords(root));
  const named = title ? `“${title}”` : "that task";
  // the session is in their direct chat with the agent: only there can everyone reading open it
  const here = channel.id === run.channelId;
  const where = here ? "beside this chat" : "in our direct chat";
  const done = "said" in result;
  const body = done
    ? `${shortened(result.said) || `I've done ${named}.`}\n\nAll of it is under ${named} ${where}.`
    : `I couldn't finish ${named}.${result.why ? ` ${result.why}` : ""}\n\nIt's under ${named} ${where}, where you can try again.`;
  const status: MessagePart = { type: "status", text: done ? "Finished on its own" : "Couldn't finish on its own", ...(here ? { link: { label: "Open it", href: `#/c/${channel.id}/t/${root}` } } : {}) };
  hub.postMessage({ channelId: channel.id, threadId: own.threadId, author: { kind: "agent", id: run.agentId }, body, parts: [status, ...(done ? result.files : [])], hop: run.hop + 1, route: false, onBehalfOf: run.requestedBy, conversationId: own.conversationId });
  return true;
}

/** What a run in a session of its own is told until it has said how it went. */
export function ownWorkLines(hub: Hub, opened: Opened, requestedBy: string | null): string {
  if (opened.own.reported) return "";
  const channel = hub.store.channel(opened.own.channelId);
  const name = (requestedBy && hub.store.user(requestedBy)?.name) || "your person";
  const back = channel && channel.kind !== "dm" ? `#${channel.name}, where others read it too` : `your chat with ${name}`;
  return [
    `\n## A task of your own`,
    `You opened this to do a task for ${name} while you go on talking with them: do all of it here. Your final reply here, with any files you send, is sent back to ${back}: start it with one sentence that says how it went and makes sense on its own. If you need them (a yes, a sign-in), use approval_request or computer_ask_human and end your turn; you'll carry on when they answer.`,
  ].join("\n");
}

export class OwnWorkError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

/** Why this request can't hand its work to a session of its own, or null. */
function notFromHere(hub: Hub, run: Run, workspaceId: string): string | null {
  const channel = hub.store.channel(run.channelId);
  // guests can't open sessions themselves, so not through an agent either
  const role = run.requestedBy ? hub.store.role(workspaceId, run.requestedBy) : null;
  if (run.kind || run.discussionId || !role || role === "guest" || channel?.workspaceId !== workspaceId) return "Only for something a person asked you for in your own workspace. Do it here.";
  if (openedBy(hub, run.agentId, run.threadId)) return "You're already on this on your own: do it here.";
  // a task reports back to whoever handed it out, so it stays where it is
  const task = run.threadId ? hub.store.taskByThread(run.threadId) : undefined;
  return task?.toAgentId === run.agentId ? "This was handed to you as a task: do it here and finish it with task_update." : null;
}

/** The files and things pointed at in what they asked, so the new session has them too, still known as their screen. */
function sharedWith(hub: Hub, run: Run): MessagePart[] {
  return [...(run.extra.folded ?? []), run.triggerMessageId]
    .map((id) => hub.store.message(id))
    .filter((m): m is Message => !!m && !m.deletedAt && m.author.kind === "user")
    // one message can say whose screen it shows once: somebody else's doesn't come along
    .filter((m) => [null, run.requestedBy].includes(showsScreenOf(m)))
    .flatMap(handedOn);
}

/**
 * A message of theirs is being deleted: what they pointed at in it goes from the sessions an agent opened
 * with it too (sharedWith), with its pictures.
 */
export function dropCopies(hub: Hub, m: Message) {
  const picks = new Set(m.parts.flatMap((p) => (p.type === "screen" ? p.picks.map((k) => k.id) : [])));
  if (!picks.size) return;
  const { store } = hub;
  const { db } = store;
  const opened = db
    .prepare(
      `SELECT DISTINCT own.trigger_message_id AS id FROM runs own JOIN runs asked ON asked.id = json_extract(own.extra_json, '$.own.from')
       WHERE asked.trigger_message_id = @id OR EXISTS (SELECT 1 FROM json_each(asked.extra_json, '$.folded') WHERE value = @id)`,
    )
    .all({ id: m.id }) as { id: string }[];
  for (const { id } of opened) {
    const copy = store.message(id);
    if (!copy) continue;
    const gone = copy.parts.flatMap((p) => (p.type === "screen" ? p.picks.filter((k) => picks.has(k.id)) : []));
    if (!gone.length) continue;
    const files = new Set(pickFiles(gone));
    const parts = copy.parts.flatMap((p): MessagePart[] => {
      if (p.type === "file") return files.has(p.fileId) ? [] : [p];
      if (p.type !== "screen") return [p];
      const left = p.picks.filter((k) => !picks.has(k.id));
      return left.length ? [{ ...p, picks: left }] : [];
    });
    db.prepare("UPDATE messages SET parts_json = ? WHERE id = ?").run(JSON.stringify(parts), copy.id);
    const channel = store.channel(copy.channelId);
    if (channel) hub.broadcast(channel.workspaceId, { type: "message_updated", message: store.withReactions([{ ...copy, parts }])[0] }, hub.audience(channel.id), true);
  }
}

const sameWords = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Open a session of the agent's own for `task`, for the person whose request it's on. The message
 * that opens it is the agent's, never typed by them, so it can't carry their Mac along.
 */
export function startOwnWork(hub: Hub, o: { workspaceId: string; agentId: string; runId: unknown; task: string }): { sessionId: string; threadId: string; message: string } {
  const { store } = hub;
  const run = hub.runFor(o.agentId, o.runId);
  if (!run) throw new OwnWorkError("I can't tell which request you're on, so do it here.");
  const not = notFromHere(hub, run, o.workspaceId);
  if (not) throw new OwnWorkError(not);
  const person = run.requestedBy!;
  const dm = store.dmChannel(o.workspaceId, person, o.agentId);
  const refused = workRefusal(hub, o.workspaceId, person, { agentId: o.agentId, channelId: dm.id });
  if (refused) throw new OwnWorkError(refused.error, refused.code);

  // their screen goes along only where it may: the direct chat can run on another device than the one they asked in
  const parts = sharedWith(hub, run);
  if (parts.some((p) => p.type === "screen" && p.screenOf)) {
    const may = mayReceiveScreen(hub, person, store.agent(o.agentId)!, { channelId: dm.id });
    if (!may.ok) throw new OwnWorkError(`You can't take this on by yourself: it shows their screen. ${may.why} Do it here.`, 403);
  }

  const answer = (threadId: string, message: string) => ({ sessionId: sessionId(o.agentId, dm.id, threadId), threadId, message });
  const task = hub.redact(o.workspaceId, o.task);
  // asked twice from one request (a tool call tried again): the one that's going is it
  const already = store.db.prepare("SELECT m.id, m.body FROM runs r JOIN messages m ON m.id = r.trigger_message_id WHERE r.agent_id = ? AND r.thread_id = r.trigger_message_id AND json_extract(r.extra_json, '$.own.from') = ?").all(o.agentId, run.id) as { id: string; body: string }[];
  const same = already.find((a) => sameWords(a.body) === sameWords(task));
  if (same) return answer(same.id, "That one is already going on beside this chat: tell them in one short line and end your turn.");
  const going = store.db.prepare("SELECT COUNT(DISTINCT r.thread_id) AS n FROM runs r WHERE r.agent_id = ? AND r.status IN ('queued', 'running') AND EXISTS (SELECT 1 FROM runs o WHERE o.agent_id = r.agent_id AND o.thread_id = r.thread_id AND o.trigger_message_id = r.thread_id AND json_extract(o.extra_json, '$.own') IS NOT NULL)").get(o.agentId) as { n: number };
  if (going.n >= OWN_AT_ONCE) throw new OwnWorkError(`You've got ${OWN_AT_ONCE} going on your own already. Wait for one to finish, or do this here.`, 429);

  const origin: OwnOrigin = { channelId: run.channelId, threadId: run.threadId, conversationId: hub.chatOfRun(run), from: run.id };
  const { message, runId } = openSession(hub, { workspaceId: o.workspaceId, agentId: o.agentId, channelId: dm.id, requestedBy: person, author: { kind: "agent", id: o.agentId }, body: task, parts, hop: run.hop + 1, quiet: true, extra: { own: origin } });
  if (!runId) {
    // nothing woke, so nothing would ever come of it: take the opening back
    store.db.prepare("DELETE FROM messages WHERE id = ? OR thread_id = ?").run(message.id, message.id);
    hub.broadcast(o.workspaceId, { type: "message_removed", messageId: message.id, channelId: dm.id, threadId: message.threadId }, hub.audience(dm.id));
    throw new OwnWorkError("It didn't start: too much is going on in that chat just now. Do it here.", 429);
  }
  // the agent's note to itself isn't something new for them to read
  store.readSession(person, message.id, message.createdAt);
  const start = store.run(runId)?.status === "queued" ? "Started, and it begins as soon as its computer is free." : "Started. It's going on beside this chat.";
  return answer(message.id, `${start} What comes of it comes to this chat by itself: tell them in one short line and end your turn.`);
}

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
}

export function registerOwnWorkApi(app: FastifyInstance, hub: Hub, { need, parse }: Helpers) {
  app.post("/api/work/own", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "Only an agent works this way." });
    const body = parse(z.object({ task: z.string().trim().min(1).max(8000) }), req.body, reply);
    if (!body) return;
    try {
      return startOwnWork(hub, { workspaceId: c.workspaceId, agentId: c.actor.id, runId: req.headers["x-wisp-run"], task: body.task });
    } catch (err) {
      if (err instanceof OwnWorkError) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
  });
}
