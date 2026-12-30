import { cutTo, oneLine, type TaughtLastTry, type TaughtTask, type TaughtTryReport, type TaughtTryStarted, type TaughtTrying } from "@bubble-ai/core";
import { TaughtError, inputValues, secretIn } from "./taught-plan.ts";
import { behaviourHash, samePlan, type StepResult, type TaskRow, type TryRow } from "./taught-store.ts";
import type { Taught } from "./taught.ts";

/** A try on someone's own computer starts when they send its sentence, within this. */
const WAIT_MS = 60 * 60_000;
/** A message in a try's session long after it stopped is just a message, not the try going on. */
const LATER_MS = 24 * 3_600_000;
export const STOPPED = "It stopped before saying how it went.";

type Run = NonNullable<ReturnType<Taught["hub"]["store"]["run"]>>;
type State = { status: TryRow["status"]; note?: string; at: string | null; /** it got as far as the agent */ started: boolean };

/**
 * Trying a task. Nothing tells us how a try ended except the agent (taught_done), so one that's
 * still "running" is read from its runs: an approval on the way ends one run and starts another, and
 * the try goes on; runs that all ended without a report are a try that stopped.
 */
export class TaughtTries {
  constructor(private taught: Taught) {}

  private get hub() {
    return this.taught.hub;
  }

  /** The person's own message with exactly this try's sentence, in its chat, within the hour. */
  private sentence(t: TryRow): { id: string } | undefined {
    const until = new Date(Date.parse(t.createdAt) + WAIT_MS).toISOString();
    return this.hub.store.db
      .prepare("SELECT id FROM messages WHERE channel_id = ? AND author_kind = 'user' AND author_id = ? AND trim(body, ' ' || char(9) || char(10) || char(13)) = ? AND created_at >= ? AND created_at <= ? ORDER BY created_at, rowid LIMIT 1")
      .get(t.channelId, t.askedBy, t.say, t.createdAt, until) as { id: string } | undefined;
  }

  private bind(t: TryRow, messageId: string, runId?: string): TryRow {
    const run = runId ?? (this.hub.store.db.prepare("SELECT id FROM runs WHERE agent_id = ? AND (trigger_message_id = ? OR instr(extra_json, ?) > 0) ORDER BY created_at, rowid LIMIT 1").get(this.taught.rows.get(t.taskId)!.agentId, messageId, JSON.stringify(messageId)) as { id: string } | undefined)?.id ?? null;
    return this.taught.rows.updateTry(t.id, { status: "running", messageId, runId: run });
  }

  /** The runs that are this try, oldest first: all of its own session, or its first one and the ones that answered its cards. */
  private runs(t: TryRow): Run[] {
    const { store } = this.hub;
    const agentId = this.taught.rows.get(t.taskId)!.agentId;
    const first = t.runId ? store.run(t.runId) : undefined;
    // a try the hub posted is a session of its own, opened by its message; one on their computer is wherever they sent it
    const thread = t.say ? (first?.threadId ?? null) : t.messageId;
    if (thread) {
      const rows = store.db.prepare("SELECT id FROM runs WHERE agent_id = ? AND channel_id = ? AND thread_id = ? AND kind IS NULL AND (created_at >= ? OR status IN ('queued','running')) ORDER BY created_at, rowid").all(agentId, t.channelId, thread, t.createdAt) as { id: string }[];
      const out: Run[] = [];
      for (const { id } of rows) {
        const run = store.run(id)!;
        const ended = out.at(-1)?.finishedAt;
        // an answered card carries on however late the answer comes
        if (ended && Date.parse(run.createdAt) - Date.parse(ended) > LATER_MS && !store.message(run.triggerMessageId)?.parts.some((p) => p.type === "approval")) break;
        out.push(run);
      }
      return out;
    }
    const chain = first ? [first] : [];
    for (let prev = first; prev; ) {
      const next = store.db
        .prepare("SELECT r.id FROM runs r JOIN messages m ON m.id = r.trigger_message_id WHERE r.agent_id = ? AND r.channel_id = ? AND r.thread_id IS NULL AND r.id != ? AND r.created_at >= ? AND m.author_kind = 'agent' AND m.author_id = ? AND m.created_at >= ? AND m.created_at <= ? AND instr(m.parts_json, '\"type\":\"approval\"') > 0 ORDER BY r.created_at, r.rowid LIMIT 1")
        .get(agentId, t.channelId, prev.id, prev.createdAt, agentId, prev.createdAt, prev.finishedAt ?? new Date().toISOString()) as { id: string } | undefined;
      prev = next && !chain.some((r) => r.id === next.id) ? store.run(next.id) : undefined;
      if (prev) chain.push(prev);
    }
    return chain;
  }

  /** How it stands now. A waiting one whose sentence has arrived is bound to it (and kept that way). */
  resolve(t: TryRow): State {
    if (t.status === "worked" || t.status === "failed") return { status: t.status, ...(t.note ? { note: t.note } : {}), at: t.endedAt, started: !!t.messageId };
    if (t.status === "waiting") {
      const said = this.sentence(t);
      if (!said) {
        if (Date.now() - Date.parse(t.createdAt) <= WAIT_MS) return { status: "waiting", at: null, started: false };
        return this.settle(t, "It never started: the sentence wasn't sent.", new Date(Date.parse(t.createdAt) + WAIT_MS).toISOString(), false);
      }
      t = this.bind(t, said.id);
    }
    const runs = this.runs(t);
    if (runs.some((r) => r.status === "queued" || r.status === "running")) return { status: "running", at: null, started: true };
    const last = runs.at(-1);
    // waiting on a person's answer: the try goes on when they give it
    if (last && this.hub.store.db.prepare("SELECT 1 FROM approvals WHERE agent_id = ? AND channel_id = ? AND thread_id IS ? AND status = 'pending' AND created_at >= ? LIMIT 1").get(last.agentId, last.channelId, last.threadId, last.createdAt)) return { status: "running", at: null, started: true };
    // it asked them to do something on its computer (type a PIN, sign in): it goes on when they hand it back
    if (last && this.helped(last, t.createdAt)) return { status: "running", at: null, started: true };
    const at = last?.finishedAt ?? t.createdAt;
    // long enough after, nothing carries it on: written down, so it isn't looked at again
    if (Date.now() - Date.parse(at) > LATER_MS) return this.settle(t, STOPPED, at, true);
    return { status: "failed", note: STOPPED, at, started: true };
  }

  /** Is the agent waiting for a person at its computer, asked in this same place since the try began? */
  private helped(run: Run, since: string): boolean {
    const asked = this.hub.store.db
      .prepare("SELECT 1 FROM computers WHERE json_extract(help_json, '$.agentId') = ? AND json_extract(help_json, '$.channelId') = ? AND json_extract(help_json, '$.threadId') IS ? AND json_extract(help_json, '$.at') >= ? LIMIT 1")
      .get(run.agentId, run.channelId, run.threadId, since);
    return !!asked;
  }

  private settle(t: TryRow, note: string, at: string, started: boolean): State {
    this.taught.rows.updateTry(t.id, { status: "failed", note, endedAt: at });
    return { status: "failed", note, at, started };
  }

  /** The try this run of the agent's is part of; a task on their own computer is found by the sentence it answers. */
  forRun(run: Run): TryRow | undefined {
    for (const t of this.taught.rows.openTries(run.agentId)) {
      if (t.channelId !== run.channelId) continue;
      if (t.status === "waiting") {
        const said = this.sentence(t);
        if (said && (said.id === run.triggerMessageId || run.extra.folded?.includes(said.id))) return this.bind(t, said.id, run.id);
      } else if (this.runs(t).some((r) => r.id === run.id)) return t;
    }
    return undefined;
  }

  start(task: TaskRow, userId: string, o: { step?: string; inputs?: Record<string, string>; channelId?: string }): TaughtTryStarted {
    const { hub } = this;
    const { plan } = task;
    if (!plan) throw new TaughtError("There's no plan to try yet.");
    const agent = hub.store.agent(task.agentId)!;
    if (!hub.answers(agent, userId)) throw new TaughtError(`${agent.name} only answers the people it was set up for.`, 403);
    const n = o.step ? plan.steps.findIndex((s) => s.id === o.step) : -1;
    if (o.step && n < 0) throw new TaughtError("There's no step like that.", 400);
    const inputs = inputValues(plan, o.inputs ?? {}, "try", this.taught.redactor(task.workspaceId));
    for (const t of this.taught.rows.tries(task.id)) {
      if (t.status !== "waiting" && t.status !== "running") continue;
      const now = this.resolve(t);
      if (now.status === "running") throw new TaughtError("It's already being tried.");
      // one still waiting is replaced; one that ended is written down as it ended
      this.taught.rows.updateTry(t.id, { status: now.status === "waiting" ? "failed" : now.status, note: now.status === "waiting" ? "Replaced by a newer try." : (now.note ?? null), endedAt: now.at ?? new Date().toISOString() });
    }
    const which = o.step ? `step ${n + 1} of ` : "";
    const base = { taskId: task.id, version: task.version, planHash: behaviourHash(plan), plan, stepId: o.step ?? null, inputs, askedBy: userId, runId: null, messageId: null };

    // on their own computer it needs their live session and their own typed words, so the page sends them (mac-work.ts)
    if (plan.runs === "mine") {
      if (!o.channelId) throw new TaughtError("Open the chat where you're sharing your Mac, and try it from there.", 400);
      const channel = hub.store.channel(o.channelId)!;
      if (!hub.store.isMember(channel.id, { kind: "agent", id: agent.id })) throw new TaughtError(`${agent.name} isn't in that chat.`);
      const say = `${channel.kind === "dm" ? "" : `@${agent.handle} `}Try ${which}"${oneLine(plan.name)}" with me now.`;
      const t = this.taught.rows.addTry({ ...base, status: "waiting", channelId: channel.id, say });
      this.taught.changed(task);
      return { tryId: t.id, status: "waiting", channelId: channel.id, say };
    }

    const dm = hub.store.dmChannel(task.workspaceId, userId, agent.id).id;
    const t = this.taught.rows.addTry({ ...base, status: "running", channelId: dm, say: null });
    const message = this.taught.post(task, agent, userId, { what: "try", tryId: t.id, body: `Try ${which}**${oneLine(plan.name)}**.` });
    this.taught.rows.updateTry(t.id, { messageId: message.id });
    const runId = hub.wake(agent.id, message, task.workspaceId, message.id, userId);
    this.taught.rows.updateTry(t.id, runId ? { runId } : { status: "failed", note: "It couldn't be asked. See the chat.", endedAt: new Date().toISOString() });
    this.taught.changed(task);
    if (!runId) throw new TaughtError("It couldn't be asked. See the chat.");
    return { tryId: t.id, status: "running", channelId: dm, threadId: message.id, messageId: message.id };
  }

  /** taught_done: how the try went, step by step. */
  done(task: TaskRow, tryId: string, report: TaughtTryReport) {
    const t = this.taught.rows.getTry(tryId);
    if (!t || t.taskId !== task.id) throw new TaughtError("That try isn't here.", 404);
    if (this.resolve(t).status !== "running") throw new TaughtError("That try is already over.");
    const last = this.runs(t).at(-1);
    if (last && this.helped(last, t.createdAt)) throw new TaughtError("You asked them to do something on the computer and they haven't handed it back yet, so it isn't over. End your turn: you carry on when they do, and say how it went then.");
    const ids = new Set(t.plan.steps.map((s) => s.id));
    const unknown = report.steps.find((s) => !ids.has(s.id));
    if (unknown) throw new TaughtError(`There's no step "${unknown.id}" in that plan. Its steps are ${[...ids].join(", ")}.`, 400);
    const redact = this.taught.redactor(task.workspaceId);
    const kept = (words: string | undefined) => (!words ? undefined : secretIn(redact(words), redact) ? "(left out: it held something private)" : cutTo(oneLine(redact(words)), 300));
    const steps: StepResult[] = report.steps.map((s) => ({ id: s.id, ok: s.ok, ...(kept(s.why) ? { why: kept(s.why) } : {}) }));
    this.taught.rows.updateTry(t.id, { status: report.ok ? "worked" : "failed", steps, note: kept(report.note) ?? null, endedAt: new Date().toISOString() });
    this.taught.changed(task);
  }

  /** What the task's page shows about trying it: the going one, the last one, and the results that count for this plan. */
  summary(task: TaskRow): { trying: TaughtTrying | null; lastTry: TaughtLastTry | null; tried?: TaughtTask["tried"] } {
    const all = this.taught.rows.tries(task.id).map((t) => ({ t, s: this.resolve(t) }));
    const going = all.find((x) => x.s.status === "waiting" || x.s.status === "running");
    const ended = all.filter((x) => (x.s.status === "worked" || x.s.status === "failed") && x.s.started);
    const last = ended[0];
    return {
      trying: going ? { id: going.t.id, step: going.t.stepId, status: going.s.status as "waiting" | "running", since: going.t.createdAt } : null,
      lastTry: last ? { id: last.t.id, step: last.t.stepId, status: last.s.status as "worked" | "failed", ...(last.s.note ? { note: last.s.note } : {}), at: last.s.at! } : null,
      tried: this.tried(task, ended),
    };
  }

  /**
   * The results that count: tries of the plan as it is now (whatever version that's since been saved
   * as), else, when nothing's changed since saving, the newest tries of an earlier version.
   */
  private tried(task: TaskRow, ended: { t: TryRow; s: State }[]): TaughtTask["tried"] {
    if (!task.plan || !ended.length) return undefined;
    const merge = (list: { t: TryRow; s: State }[], version: number) => {
      // the newest result for each step wins
      const steps = new Map<string, StepResult>();
      for (const { t } of list) for (const r of t.steps) if (!steps.has(r.id)) steps.set(r.id, r);
      const results = [...steps.values()];
      return { version, at: list[0].s.at!, ok: list[0].s.status === "worked" && results.every((r) => r.ok), steps: results };
    };
    const hash = behaviourHash(task.plan);
    const same = ended.filter((x) => x.t.planHash === hash);
    if (same.length) return merge(same, task.version);
    const saved = task.version ? this.taught.rows.version(task.id, task.version)?.plan : undefined;
    if (!saved || !samePlan(saved, task.plan)) return undefined;
    const versions = this.taught.rows.versions(task.id);
    for (const x of ended) {
      const earlier = versions.find((v) => behaviourHash(v.plan) === x.t.planHash);
      if (earlier) return merge(ended.filter((y) => y.t.planHash === x.t.planHash), earlier.version);
    }
    return undefined;
  }
}
