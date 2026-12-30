/**
 * Sessions: what every agent is working on. A session is one agent in one chat or thread, shown
 * through its current or latest run; runs stay the only record of work. What's added here is what
 * a run is doing right now (its steps and the sub-agents its app reports), the live events that
 * keep a list current, more words for a working run, telling a device that was offline to stop, and
 * which sessions a person paused.
 */
import {
  MAX_SESSION_STEPS,
  applySubAgent,
  compareSessions,
  endSubAgents,
  harnessLabel,
  plainFailure,
  plainStep,
  runFailureLine,
  runFailureReason,
  sessionId,
  sessionState,
  type Actor,
  type Agent,
  type AgentEvent,
  type ClientEvent,
  type Message,
  type Session,
  type SessionState,
  type SessionStep,
  type SubAgent,
  type SubAgentReport,
} from "@bubble-ai/core";
import { id as newId, now } from "./auth.ts";
import type { Hub } from "./hub.ts";
import { pointedAt } from "./picks.ts";
import { screenKept } from "./screen-content.ts";

export interface SessionKey {
  agentId: string;
  channelId: string;
  threadId: string | null;
}

/** The run that stands for a session, with what listing needs to sort and filter it. */
export interface SessionRow extends SessionKey {
  runId: string;
  status: string;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  kind: string | null;
  discussionId: string | null;
  triggerMessageId: string;
  requestedBy: string | null;
  state: SessionState;
  lastActivityAt: string;
  /** what's waiting for a person here: a card's summary, or what it asked help with */
  waitingFor: string | null;
}

export interface Pause {
  /** the run that was interrupted, or the one that was still waiting to start */
  runId: string;
  by: Actor;
}

interface Activity {
  startedAt: string | null;
  lastAt: string | null;
  step: string | null;
  steps: SessionStep[];
  subAgents: SubAgent[];
  steerable: boolean;
}

interface Live extends Activity {
  timer?: NodeJS.Timeout;
  /** sub-agents changed since the last event */
  changed: Set<string>;
  tokensChanged?: boolean;
}

const ASKED_MAX = 140;
/** a session's name fits on one line of a phone */
const TITLE_MAX = 60;
const oneLine = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
/** What was asked, without the marks that make text bold, code or a heading. */
const plainLine = (s: string, n: number) => oneLine(s.replace(/^\s{0,3}#{1,6}\s+/gm, "").replace(/\*\*|__|~~|`+/g, ""), n);
/** A request's first sentence, when that's enough to know it by: "Make a poster for Saturday. Use the photos…" */
const firstSentence = (s: string) => {
  const first = /^[\s\S]{12,}?[^\s.!?](?=[.!?]+(?:\s|$)|\n)/.exec(s.trim())?.[0];
  return first ?? s;
};
/** A request as a name for it: its first sentence, on one line. */
export const sessionTitle = (words: string) => plainLine(firstSentence(words), TITLE_MAX);
const active = (status: string) => status === "queued" || status === "running";
const WITHOUT_A_MESSAGE: Record<string, string> = { greet: "Saying hello", background: "Checking in on its own", memory: "Tidying its memory", triage: "Sorting what changed" };

export class Sessions {
  /** how often a working run's progress goes out and is saved */
  progressMs = 1000;
  /** how long a device gets to say it took more words */
  steerMs = 10_000;
  private live = new Map<string, Live>();
  /** sessions waiting to be looked at again, and what was last sent for each */
  private dirty = new Map<string, SessionKey>();
  private sent = new Map<string, { agentId: string; channelId: string; workspaceId: string; signature: string }>();
  private flushTimer: NodeJS.Timeout | null = null;
  private steers = new Map<string, { nodeId: string; done: (ok: boolean) => void }>();
  private helpOn = new Map<string, SessionKey>();

  constructor(private hub: Hub) {
    hub.store.onRunChanged = (run) => this.runChanged(run.id);
  }

  private get store() {
    return this.hub.store;
  }

  shutdown() {
    this.store.onRunChanged = null;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    for (const [runId, a] of this.live) {
      clearTimeout(a.timer);
      this.save(runId, a);
    }
    this.live.clear();
    for (const s of this.steers.values()) s.done(false);
  }

  // --- what a run is doing ----------------------------------------------

  private load(runId: string): Activity {
    const r = this.store.db.prepare("SELECT started_at, last_at, step, steps_json, subagents_json, steerable FROM run_activity WHERE run_id = ?").get(runId) as
      | { started_at: string | null; last_at: string | null; step: string | null; steps_json: string; subagents_json: string; steerable: number }
      | undefined;
    return {
      startedAt: r?.started_at ?? null,
      lastAt: r?.last_at ?? null,
      step: r?.step ?? null,
      steps: r ? JSON.parse(r.steps_json) : [],
      subAgents: r ? JSON.parse(r.subagents_json) : [],
      steerable: !!r?.steerable,
    };
  }

  /** Did a run get as far as doing anything? An app that isn't signed in says so as if it were its reply. */
  didSomething(runId: string): boolean {
    const a = this.activity(runId);
    return a.subAgents.length > 0 || a.steps.some((s) => s.text !== "Writing a reply" && s.text !== "Thinking");
  }

  private activity(runId: string): Activity {
    return this.live.get(runId) ?? this.load(runId);
  }

  private working(runId: string): Live {
    let a = this.live.get(runId);
    if (!a) {
      a = { ...this.load(runId), changed: new Set() };
      this.live.set(runId, a);
    }
    return a;
  }

  private save(runId: string, a: Activity) {
    // the run can be gone (its agent or chat was removed)
    this.store.db
      .prepare(
        `INSERT INTO run_activity (run_id, started_at, last_at, step, steps_json, subagents_json, steerable) SELECT id, ?, ?, ?, ?, ?, ? FROM runs WHERE id = ?
         ON CONFLICT(run_id) DO UPDATE SET started_at = excluded.started_at, last_at = excluded.last_at, step = excluded.step, steps_json = excluded.steps_json, subagents_json = excluded.subagents_json, steerable = excluded.steerable`,
      )
      .run(a.startedAt, a.lastAt, a.step, JSON.stringify(a.steps), JSON.stringify(a.subAgents), a.steerable ? 1 : 0, runId);
  }

  private step(a: Live, text: string, subAgentId?: string) {
    const last = a.steps.at(-1);
    if (last && last.text === text && last.subAgentId === subAgentId) return;
    a.steps.push({ at: now(), text, ...(subAgentId ? { subAgentId } : {}) });
    if (a.steps.length > MAX_SESSION_STEPS) a.steps.splice(0, a.steps.length - MAX_SESSION_STEPS);
  }

  /** An event from a working run's device (secrets already hidden by the hub). */
  onRunEvent(run: { id: string; status: string }, event: AgentEvent) {
    if (run.status !== "running") return;
    const a = this.working(run.id);
    // the first word from its device is kept at once: a run that was begun is never quietly begun again (hub.ts, settleRuns)
    const first = a.lastAt === a.startedAt;
    a.lastAt = now();
    if (first) this.save(run.id, a);
    let text: string | null = null;
    if (event.type === "subagent") this.onSubAgent(a, event);
    else if (event.type === "tool_call") text = plainStep(event.name, event.input);
    else if (event.type === "notice") text = oneLine(event.text, 200);
    else if (event.type === "status" && event.text !== "started") text = oneLine(event.text, 200);
    else if (event.type === "text") text = "Writing a reply";
    else if (event.type === "usage") a.tokensChanged = true;
    if (text) {
      a.step = text;
      this.step(a, text);
    }
    this.soon(run.id, a);
  }

  private onSubAgent(a: Live, report: SubAgentReport) {
    // cut here, after secrets were hidden whole
    const cut = { ...report, ...(report.task ? { task: oneLine(report.task, 300) } : {}), ...(report.name ? { name: oneLine(report.name, 60) } : {}), ...(report.step ? { step: oneLine(report.step, 120) } : {}) };
    const { list, changed } = applySubAgent(a.subAgents, cut, now());
    if (!changed) return;
    a.subAgents = list;
    a.changed.add(changed.id);
    this.step(a, changed.state === "working" ? (changed.step ?? `Started ${changed.name}`) : `${changed.name} ${changed.state === "done" ? "finished" : changed.state}`, changed.id);
  }

  private soon(runId: string, a: Live) {
    if (a.timer) return;
    a.timer = setTimeout(() => this.progress(runId), this.progressMs);
    a.timer.unref?.();
  }

  private progress(runId: string) {
    const a = this.live.get(runId);
    if (!a) return;
    a.timer = undefined;
    this.save(runId, a);
    const run = this.store.run(runId);
    if (!run || run.status !== "running") return;
    const channel = this.store.channel(run.channelId);
    if (!channel) return;
    const sid = sessionId(run.agentId, run.channelId, run.threadId);
    const subAgents = a.subAgents.filter((s) => a.changed.has(s.id));
    a.changed.clear();
    const event: ClientEvent = {
      type: "session_progress",
      id: sid,
      runId,
      step: a.step,
      lastActivityAt: a.lastAt ?? now(),
      ...(a.tokensChanged ? { tokens: this.tokens(runId) } : {}),
      ...(subAgents.length ? { subAgents } : {}),
    };
    a.tokensChanged = false;
    this.hub.broadcast(channel.workspaceId, this.hub.vaultItems.redactor(channel.workspaceId).deep(event), this.hub.audience(channel.id));
  }

  /** The device says this run's app takes more words. */
  steerable(runId: string) {
    const a = this.working(runId);
    a.steerable = true;
    this.save(runId, a);
    const run = this.store.run(runId);
    if (run) this.touch(run);
  }

  private runChanged(runId: string) {
    const run = this.store.run(runId);
    if (!run) return;
    if (run.status === "running") {
      const a = this.working(runId);
      if (!a.startedAt) {
        a.startedAt = a.lastAt = now();
        this.save(runId, a);
      }
    } else if (run.status !== "queued") this.ended(runId);
    this.touch(run);
  }

  /** The run is over: save what it did; sub-agents that never said they finished ended with it. */
  private ended(runId: string) {
    const had = this.live.get(runId);
    clearTimeout(had?.timer);
    this.live.delete(runId);
    const a = had ?? this.load(runId);
    if (!a.startedAt && !a.steps.length) return;
    const at = now();
    this.save(runId, { ...a, lastAt: at, subAgents: endSubAgents(a.subAgents, at), steerable: false });
  }

  // --- paused ---------------------------------------------------------------

  paused(key: SessionKey): Pause | null {
    const r = this.store.db.prepare("SELECT run_id AS runId, paused_by_kind AS kind, paused_by AS id FROM paused_sessions WHERE session_id = ?").get(sessionId(key.agentId, key.channelId, key.threadId)) as { runId: string; kind: Actor["kind"]; id: string } | undefined;
    return r ? { runId: r.runId, by: { kind: r.kind, id: r.id } } : null;
  }

  /** A reply in a paused session waits. Background checks, greetings and discussions go on. */
  holds(run: SessionKey & { kind: string | null; discussionId: string | null }): boolean {
    return !run.kind && !run.discussionId && !!this.paused(run);
  }

  /** A session's replies that are going or waiting, oldest first: what a pause holds. */
  replies(key: SessionKey): { id: string; status: string }[] {
    return this.store.db
      .prepare("SELECT id, status FROM runs WHERE agent_id = ? AND channel_id = ? AND thread_id IS ? AND status IN ('queued', 'running') AND kind IS NULL AND discussion_id IS NULL AND trigger_message_id != '' ORDER BY created_at, rowid")
      .all(key.agentId, key.channelId, key.threadId) as { id: string; status: string }[];
  }

  /** How many messages wait behind what a session is on (or was, before a pause): several sent in a row wait as one reply. */
  private messagesWaiting(row: SessionRow): number {
    if (row.state !== "working" && row.state !== "waiting" && row.state !== "paused") return 0;
    return this.replies(row)
      .filter((r) => r.status === "queued" && (row.state === "paused" || r.id !== row.runId))
      .reduce((n, r) => n + 1 + (this.store.run(r.id)?.extra?.folded?.length ?? 0), 0);
  }

  /** The paused sessions of a workspace. */
  pausedIn(workspaceId: string): SessionKey[] {
    return this.store.db
      .prepare("SELECT r.agent_id AS agentId, r.channel_id AS channelId, r.thread_id AS threadId FROM paused_sessions p JOIN runs r ON r.id = p.run_id JOIN channels c ON c.id = r.channel_id WHERE c.workspace_id = ?")
      .all(workspaceId) as SessionKey[];
  }

  pause(key: SessionKey, runId: string, by: Actor) {
    this.store.db.prepare("INSERT OR REPLACE INTO paused_sessions (session_id, run_id, paused_by_kind, paused_by, paused_at) VALUES (?, ?, ?, ?, ?)").run(sessionId(key.agentId, key.channelId, key.threadId), runId, by.kind, by.id, now());
    this.touch(key);
  }

  /** The pause is over (resumed or stopped). True when there was one. */
  unpause(key: SessionKey): boolean {
    const gone = this.store.db.prepare("DELETE FROM paused_sessions WHERE session_id = ?").run(sessionId(key.agentId, key.channelId, key.threadId)).changes > 0;
    if (gone) this.touch(key);
    return gone;
  }

  // --- reading ------------------------------------------------------------

  /** Pending cards and requests for help in a workspace, by session: what someone still has to answer. */
  private waiting(workspaceId: string) {
    const out = new Map<string, { at: string; text: string }>();
    const rows = this.store.db.prepare("SELECT agent_id, channel_id, thread_id, summary, created_at FROM approvals WHERE workspace_id = ? AND status = 'pending' ORDER BY created_at").all(workspaceId) as { agent_id: string; channel_id: string; thread_id: string | null; summary: string; created_at: string }[];
    for (const r of rows) out.set(sessionId(r.agent_id, r.channel_id, r.thread_id), { at: r.created_at, text: r.summary });
    for (const c of this.store.computers(workspaceId)) if (c.help) out.set(sessionId(c.help.agentId, c.help.channelId, c.help.threadId), { at: c.help.at, text: c.help.request });
    return out;
  }

  /** One row per session in a workspace, unsorted. `only` narrows to an agent, a chat or a thread. */
  rows(workspaceId: string, only: { agentId?: string; channelId?: string; threadId?: string | null } = {}): SessionRow[] {
    const where = ["c.workspace_id = ?"];
    const args: unknown[] = [workspaceId];
    if (only.agentId) (where.push("r.agent_id = ?"), args.push(only.agentId));
    if (only.channelId) (where.push("r.channel_id = ?"), args.push(only.channelId));
    if (only.threadId !== undefined) (where.push("r.thread_id IS ?"), args.push(only.threadId));
    // background checks stand for a session only while they're going; a message that never started
    // because what it was waiting behind got stopped doesn't stand in for that run
    const found = this.store.db
      .prepare(
        `SELECT * FROM (
           SELECT r.id AS runId, r.agent_id AS agentId, r.channel_id AS channelId, r.thread_id AS threadId, r.status, r.error, r.created_at AS createdAt, r.finished_at AS finishedAt,
             r.kind, r.discussion_id AS discussionId, r.trigger_message_id AS triggerMessageId, r.requested_by AS requestedBy, a.last_at AS lastAt,
             ROW_NUMBER() OVER (PARTITION BY r.agent_id, r.channel_id, r.thread_id
               ORDER BY r.status IN ('queued','running') DESC, (r.kind IS NULL OR r.kind = 'greet') DESC, r.status = 'running' DESC,
                 r.status = 'cancelled' AND a.started_at IS NULL AND EXISTS (SELECT 1 FROM runs p JOIN run_activity pa ON pa.run_id = p.id
                   WHERE p.agent_id = r.agent_id AND p.channel_id = r.channel_id AND p.thread_id IS r.thread_id AND p.status = 'cancelled' AND pa.started_at IS NOT NULL AND p.finished_at >= r.created_at),
                 r.created_at DESC, r.rowid DESC) AS n
           FROM runs r JOIN channels c ON c.id = r.channel_id LEFT JOIN run_activity a ON a.run_id = r.id
           WHERE ${where.join(" AND ")} AND (r.kind IS NULL OR r.kind = 'greet' OR r.status IN ('queued','running'))
         ) WHERE n = 1`,
      )
      .all(...args) as (Omit<SessionRow, "state" | "lastActivityAt" | "waitingFor"> & { lastAt: string | null })[];
    const waiting = this.waiting(workspaceId);
    const paused = new Set((this.store.db.prepare("SELECT session_id AS id FROM paused_sessions").all() as { id: string }[]).map((p) => p.id));
    return found.map(({ lastAt, ...r }) => {
      const ask = waiting.get(sessionId(r.agentId, r.channelId, r.threadId));
      // a card from before the latest run was left behind by it
      const waitingFor = ask && ask.at >= r.createdAt ? ask.text : null;
      const held = !r.kind && paused.has(sessionId(r.agentId, r.channelId, r.threadId));
      return { ...r, waitingFor, state: sessionState({ ...r, paused: held }, waitingFor !== null), lastActivityAt: this.live.get(r.runId)?.lastAt ?? lastAt ?? r.finishedAt ?? r.createdAt };
    });
  }

  sort(rows: SessionRow[]): SessionRow[] {
    const key = (r: SessionRow) => ({ state: r.state, lastActivityAt: r.lastActivityAt, id: sessionId(r.agentId, r.channelId, r.threadId) });
    return rows.sort((a, b) => compareSessions(key(a), key(b)));
  }

  private tokens(runId: string): Session["tokens"] {
    const r = this.store.db.prepare("SELECT usage_json FROM runs WHERE id = ?").get(runId) as { usage_json: string | null } | undefined;
    const u = r?.usage_json ? (JSON.parse(r.usage_json) as { inputTokens?: number; outputTokens?: number; contextUsed?: number; model?: string }) : null;
    if (!u || (u.inputTokens === undefined && u.outputTokens === undefined && u.contextUsed === undefined)) return null;
    return { ...(u.inputTokens !== undefined ? { input: u.inputTokens } : {}), ...(u.outputTokens !== undefined ? { output: u.outputTokens } : {}), ...(u.contextUsed !== undefined ? { context: u.contextUsed } : {}) };
  }

  private queuedNote(row: SessionRow, agent: { id: string; name: string }, nodeId: string | null): string {
    if (!nodeId) return "No device yet.";
    const name = this.store.node(nodeId)?.name ?? "Its device";
    if (!this.hub.isNodeOnline(nodeId)) return `${name} is offline. It starts when it reconnects.`;
    if (this.hub.isNodePaused(nodeId)) return `${name} is paused. It starts when it's resumed there.`;
    if (this.hub.keyboard.has(agent.id)) return "Waiting until you give the keyboard back.";
    return "Waiting for its turn.";
  }

  /** The session a row stands for, as people see it (secrets hidden); `reader`: an agent asking, told only what it may read. */
  view(workspaceId: string, row: SessionRow, reader?: Agent): Session | null {
    const agent = this.store.agent(row.agentId);
    const channel = this.store.channel(row.channelId);
    if (!agent || !channel) return null;
    const a = this.activity(row.runId);
    const running = row.status === "running";
    // what's going stays on the computer it began on, also when its chat has moved since
    const on = running ? this.hub.nodeOf(row.runId) : this.hub.placements.nodeFor(agent, { agentId: agent.id, channelId: row.channelId, kind: row.kind });
    // another workspace's agent visiting keeps its own devices to itself
    const nodeId = agent.workspaceId === workspaceId ? on : null;
    const node = nodeId ? this.store.node(nodeId) : undefined;
    const usage = this.store.db.prepare("SELECT json_extract(usage_json, '$.model') AS model FROM runs WHERE id = ?").get(row.runId) as { model: string | null } | undefined;
    let note: string | null = null;
    if (row.state === "queued") note = this.queuedNote(row, agent, nodeId);
    else if (row.state === "waiting") note = oneLine(row.waitingFor ?? "", 200);
    else if (row.state === "paused") {
      const pause = this.paused(row)!;
      note = `Paused by ${this.hub.displayName(pause.by)}.${this.stopOwed(pause.runId)}`;
    }
    else if (row.state === "failed") {
      const reason = runFailureReason(agent.harness, row.error ?? "");
      note = reason === "error" ? plainFailure(row.error ?? "", agent.harness, node?.name) : runFailureLine(reason, agent.harness, node?.name);
    } else if (row.state === "stopped") note = this.stopOwed(row.runId).trim() || null;
    const found = row.triggerMessageId ? this.store.message(row.triggerMessageId) : undefined;
    // what was pointed at is named to an agent only if it may see that screen
    const trigger = found && reader ? screenKept(this.hub, found, reader) : found;
    const messagesWaiting = this.messagesWaiting(row);
    const plain = (s: string, n: number) => plainLine(this.hub.vaultItems.redactor(workspaceId).deep(s), n);
    const asked = trigger ? plain(trigger.body.trim() || this.answeredTask(trigger.parts) || pointedAt(trigger.parts), ASKED_MAX) : (WITHOUT_A_MESSAGE[row.kind ?? ""] ?? "");
    // a thread is one session; a main chat is one until a quiet break starts the next
    const chat = row.threadId ? { channelId: row.channelId, threadId: row.threadId } : trigger?.conversationId ? { conversationId: trigger.conversationId } : null;
    const said = chat ? this.store.lastSaid(row.agentId, chat) : undefined;
    // paused: it's on what was interrupted, not on what waits behind it
    const held = row.state === "paused" ? this.store.message(this.store.run(this.paused(row)!.runId)?.triggerMessageId ?? "")?.body : undefined;
    const session: Session = {
      id: sessionId(row.agentId, row.channelId, row.threadId),
      runId: row.runId,
      agentId: agent.id,
      agentName: agent.name,
      agentHandle: agent.handle,
      channelId: channel.id,
      threadId: row.threadId,
      channelName: channel.name,
      dm: channel.kind === "dm",
      // a main chat goes from one thing to the next, so it's called what it's on now
      title: (row.threadId && !row.kind && plain(firstSentence(this.store.openingWords(row.threadId)), TITLE_MAX)) || plain(firstSentence(held?.trim() || trigger?.body || asked) || asked, TITLE_MAX),
      asked,
      last: said ? plain(said.body, ASKED_MAX) : null,
      state: row.state,
      note,
      ...(messagesWaiting ? { messagesWaiting } : {}),
      app: { harness: agent.harness, label: harnessLabel(agent.harness), model: usage?.model ?? agent.model ?? null },
      device: node ? { id: node.id, name: node.name, online: this.hub.isNodeOnline(node.id) } : null,
      startedAt: a.startedAt ?? row.createdAt,
      // paused isn't over: Stop still reaches it
      finishedAt: row.state === "paused" ? null : row.finishedAt,
      lastActivityAt: row.lastActivityAt,
      step: running ? (a.step ?? "Thinking") : null,
      tokens: this.tokens(row.runId),
      subAgents: active(row.status) ? a.subAgents : endSubAgents(a.subAgents, row.finishedAt ?? row.lastActivityAt),
      background: !!row.kind && row.kind !== "greet",
      retryable: row.state !== "paused" && (row.status === "failed" || row.status === "cancelled") && !!row.triggerMessageId && !row.discussionId && !row.kind,
      steerable: running && a.steerable,
      ...(channel.kind === "dm" && said && this.isUnread(row, said.at) ? { unread: true as const } : {}),
    };
    return this.hub.vaultItems.redactor(workspaceId).deep(session);
  }

  /** Whether the person of a direct chat still has to open what the agent said at `at`. */
  private isUnread(row: SessionKey, at: string): boolean {
    const person = this.store.channelMembers(row.channelId).find((m) => m.kind === "user");
    if (!person) return false;
    if (!row.threadId) return at > (this.store.readState(person.id, [row.channelId])[row.channelId]?.lastReadAt ?? "");
    // threads from before they could be opened as sessions aren't all new at once
    const read = this.store.sessionReadAt(person.id, row.threadId);
    return read !== null && at > read;
  }

  /**
   * What an agent has going besides this, so it doesn't do the work of one in another: in a direct
   * chat its other sessions there, and in any chat what it took from that chat to do on its own for
   * the same person (own-work.ts).
   */
  besides(key: SessionKey, o: { dm: boolean; requestedBy: string | null }): string {
    const others = this.store.db
      .prepare(
        `SELECT DISTINCT r.thread_id AS threadId, r.trigger_message_id AS triggerId FROM runs r
         WHERE r.agent_id = @agent AND r.status = 'running' AND r.kind IS NULL AND r.discussion_id IS NULL AND NOT (r.channel_id = @channel AND r.thread_id IS @thread)
           AND ((@dm AND r.channel_id = @channel) OR EXISTS (SELECT 1 FROM runs o WHERE o.agent_id = r.agent_id AND o.thread_id = r.thread_id AND o.trigger_message_id = r.thread_id AND o.requested_by IS @person AND json_extract(o.extra_json, '$.own.channelId') = @channel))
         ORDER BY r.created_at LIMIT 5`,
      )
      .all({ agent: key.agentId, channel: key.channelId, thread: key.threadId, dm: o.dm ? 1 : 0, person: o.requestedBy }) as { threadId: string | null; triggerId: string }[];
    const names = others.map((r) => sessionTitle(r.threadId ? this.store.openingWords(r.threadId) : (this.store.message(r.triggerId)?.body ?? ""))).filter(Boolean);
    return names.length ? `You're also on this for them in ${names.length === 1 ? "another session" : "other sessions"} right now: ${names.map((n) => `"${n}"`).join(", ")}. Leave that work to ${names.length === 1 ? "it" : "them"}; your files and computer are shared.` : "";
  }

  /** A line for a run stopped while its device was away, or "". */
  private stopOwed(runId: string): string {
    const owed = this.store.db.prepare("SELECT stop_node FROM run_activity WHERE run_id = ?").get(runId) as { stop_node: string | null } | undefined;
    return owed?.stop_node ? ` ${this.store.node(owed.stop_node)?.name ?? "Its device"} was offline. It's told to stop when it reconnects.` : "";
  }

  /** A run woken by a finished task's result has no words of its own: the task's title says what it's about. */
  private answeredTask(parts: Message["parts"]): string {
    const part = parts.find((p) => p.type === "task");
    return part?.type === "task" ? (this.store.task(part.taskId)?.title ?? "") : "";
  }

  steps(workspaceId: string, runId: string): SessionStep[] {
    return this.hub.vaultItems.redactor(workspaceId).deep(this.activity(runId).steps);
  }

  // --- live events -----------------------------------------------------------

  /** Look at a session again soon, and send it if it changed. */
  touch(key: SessionKey) {
    this.dirty.set(sessionId(key.agentId, key.channelId, key.threadId), { agentId: key.agentId, channelId: key.channelId, threadId: key.threadId });
    if (this.flushTimer) return;
    // after whatever is changing it has finished
    this.flushTimer = setTimeout(() => this.flush(), 0);
    this.flushTimer.unref?.();
  }

  private flush() {
    this.flushTimer = null;
    const keys = [...this.dirty];
    this.dirty.clear();
    for (const [sid, key] of keys) {
      const channel = this.store.channel(key.channelId);
      const before = this.sent.get(sid);
      const workspaceId = channel?.workspaceId ?? before?.workspaceId;
      if (!workspaceId) continue;
      const row = channel && this.rows(workspaceId, key)[0];
      const session = row && this.view(workspaceId, row);
      if (!session) {
        this.sent.delete(sid);
        this.hub.broadcast(workspaceId, { type: "session_removed", id: sid }, this.hub.audience(key.channelId));
        continue;
      }
      // what progress events carry doesn't make a session worth sending whole
      const signature = JSON.stringify({ ...session, lastActivityAt: 0, step: 0, tokens: 0, subAgents: 0 });
      if (before?.signature === signature) continue;
      this.sent.set(sid, { agentId: key.agentId, channelId: key.channelId, workspaceId, signature });
      this.hub.broadcast(workspaceId, { type: "session_changed", session }, this.hub.audience(key.channelId));
    }
  }

  private touchAgent(agentId: string) {
    const rows = this.store.db.prepare("SELECT agent_id AS agentId, channel_id AS channelId, thread_id AS threadId FROM runs WHERE agent_id = ? AND status IN ('queued', 'running')").all(agentId) as SessionKey[];
    for (const r of rows) this.touch(r);
  }

  /** Changes elsewhere that change a session: a card answered, help asked, a device coming or going. */
  onBroadcast(event: ClientEvent) {
    if (event.type === "approval") this.touch(event.approval);
    else if (event.type === "computer") {
      const help = event.computer.help;
      const was = this.helpOn.get(event.computer.id);
      if (was) this.touch(was);
      if (help) {
        this.helpOn.set(event.computer.id, help);
        this.touch(help);
      } else this.helpOn.delete(event.computer.id);
    } else if (event.type === "agent_status") this.touchAgent(event.agentId);
    else if (event.type === "agents_changed") {
      for (const [sid, s] of this.sent) {
        if (this.store.agent(s.agentId)) continue;
        this.sent.delete(sid);
        this.hub.broadcast(s.workspaceId, { type: "session_removed", id: sid }, this.hub.audience(s.channelId));
      }
    }
  }

  // --- acting on a run ----------------------------------------------------------

  /** More words for a working run. True once its device says the app took them. */
  steer(run: { id: string }, text: string): Promise<boolean> {
    // to the computer it's on, not the one its chat has moved to since
    const nodeId = this.hub.nodeOf(run.id);
    if (!nodeId || !this.activity(run.id).steerable) return Promise.resolve(false);
    const requestId = newId("steer");
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        this.steers.delete(requestId);
        resolve(ok);
      };
      const timer = setTimeout(() => done(false), this.steerMs);
      this.steers.set(requestId, { nodeId, done });
      if (!this.hub.sendToNode(nodeId, { type: "steer", requestId, runId: run.id, text })) done(false);
    });
  }

  /** A device's answer to a steer; false when it's an answer to something else. */
  onResult(nodeId: string, msg: { requestId: string; ok: boolean }): boolean {
    const pending = this.steers.get(msg.requestId);
    if (!pending || pending.nodeId !== nodeId) return false;
    pending.done(msg.ok);
    return true;
  }

  /** A running run was stopped while its device was away: tell it when it's back. */
  stopLater(runId: string, nodeId: string) {
    this.store.db.prepare("INSERT INTO run_activity (run_id, stop_node) VALUES (?, ?) ON CONFLICT(run_id) DO UPDATE SET stop_node = excluded.stop_node").run(runId, nodeId);
  }

  deviceBack(nodeId: string) {
    const owed = this.store.db.prepare("SELECT run_id AS runId FROM run_activity WHERE stop_node = ?").all(nodeId) as { runId: string }[];
    for (const { runId } of owed) {
      if (!this.hub.sendToNode(nodeId, { type: "cancel", runId })) return;
      this.store.db.prepare("UPDATE run_activity SET stop_node = NULL WHERE run_id = ?").run(runId);
      const run = this.store.run(runId);
      if (run) this.touch(run);
    }
  }
}
