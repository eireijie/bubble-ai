import { oneLine, plainFailure, type Actor, type Agent, type Message, type MessagePart, type Routine, type TaskPlan, type TaughtTaskView, type TaughtWork } from "@bubble-ai/core";
import { MAX_LEARNED } from "./connectors.ts";
import type { Hub } from "./hub.ts";
import { agentPolicy } from "./policy.ts";
import { mayReceiveScreen } from "./screen-content.ts";
import { TaughtError, SECRET_WORDS, TEACH_OFF, checkPlan, fillTargets, planFromAgent, secretIn, tidyPlan } from "./taught-plan.ts";
import { routinePrompt, taughtPrompt, type Trigger } from "./taught-prompt.ts";
import { cleanIncoming, deletePictures, type Incoming } from "./taught-record.ts";
import { saveTask } from "./taught-save.ts";
import { TaughtSchedules, type SeesRoutine } from "./taught-schedule.ts";
import { TaughtStore, samePlan, type TaskRow } from "./taught-store.ts";
import { TaughtTries } from "./taught-tries.ts";

type TaughtPart = Extract<MessagePart, { type: "taught" }>;
export const taughtPart = (m: Message | undefined): TaughtPart | undefined => m?.parts.find((p): p is TaughtPart => p.type === "taught");
const updateFirst = (agent: Agent, computer: string) => `Update Bubble AI on ${computer} first, so ${agent.name} can learn this.`;

/**
 * Teach a task: someone does it once, the agent writes a plan from the recording, they read, change,
 * try and save it as a skill, and a schedule runs only a version they looked over. Saving, trying
 * and schedules are in taught-save.ts, taught-tries.ts and taught-schedule.ts.
 */
export class Taught {
  readonly rows: TaughtStore;
  readonly tries: TaughtTries;
  readonly schedules: TaughtSchedules;
  /** where uploaded files' bytes are, so a picture deleted for good leaves the disk too */
  filesDir = "";

  constructor(readonly hub: Hub) {
    this.rows = new TaughtStore(hub.store.db);
    this.tries = new TaughtTries(this);
    this.schedules = new TaughtSchedules(this);
    // whoever's watching a task hears when the agent's work on it moves on (sessions.ts hears first)
    const heard = hub.store.onRunChanged;
    hub.store.onRunChanged = (run) => {
      heard?.(run);
      this.moved(run);
    };
  }

  redactor = (workspaceId: string) => (text: string) => this.hub.redact(workspaceId, text);

  personName(userId: string): string {
    const u = this.hub.store.user(userId);
    return u?.preferredName || u?.name || "Someone";
  }

  name = (task: TaskRow) => oneLine(task.plan?.name || task.recording.name || "New task");

  /** Tell whoever showed it, and the owners, that it changed. */
  changed(task: Pick<TaskRow, "id" | "workspaceId" | "createdBy">) {
    this.hub.broadcast(task.workspaceId, { type: "taught_changed", taskId: task.id }, (u) => u === task.createdBy || this.hub.store.role(task.workspaceId, u) === "owner");
  }

  private moved(run: { agentId: string; channelId: string; threadId: string | null }) {
    if (!this.rows.any(run.agentId)) return;
    const ids = new Set<string>();
    const own = run.threadId ? this.rows.inThread(run.agentId, run.threadId) : undefined;
    if (own) ids.add(own.id);
    for (const t of this.rows.openTries(run.agentId)) if (t.channelId === run.channelId) ids.add(t.taskId);
    for (const id of ids) this.changed(this.rows.get(id)!);
  }

  /**
   * Why this person can't show this agent a task now, or null. `create` refuses with these, and the page
   * asks first (GET /api/taught/may), so nobody shows a whole task that's then turned away. `mine`: on their
   * own screen, which they may keep from it. `again`: one step of a task that's already here, so no new skill.
   */
  refusal(agent: Agent, userId: string, o: { mine: boolean; again?: boolean }): { why: string; status?: number; screen?: true } | null {
    const { hub } = this;
    const ws = agent.workspaceId;
    if (!hub.answers(agent, userId)) return { why: `${agent.name} only answers the people it was set up for.`, status: 403 };
    // it would have nothing to hand a plan in with there, and the task would stay a draft
    const old = hub.placements.outdated(agent, { agentId: agent.id, channelId: hub.store.findDm(ws, userId, agent.id)?.id ?? "" });
    if (old) return { why: updateFirst(agent, old) };
    if (!o.again) {
      if (!agentPolicy(hub, ws).learnSkills) return { why: TEACH_OFF };
      if (hub.skills.learnedBy(ws, agent.id).length >= MAX_LEARNED) return { why: `${agent.name} has saved as many skills as it can. Forget some in Settings → Skills.` };
    }
    if (!o.mine) return null;
    const may = mayReceiveScreen(hub, userId, agent, { channelId: hub.store.findDm(ws, userId, agent.id)?.id });
    return may.ok ? null : { why: may.why!, screen: true };
  }

  /**
   * A new recording: everything that refuses it comes first, then it's cleaned, its pictures become
   * the teacher's and the agent's, and the agent is asked to write it up in a session of its own. An iPhone
   * from before 0.1.24 (`savesItself`) can't show one and opens the main chat, so there it's in that: as a new
   * chat, since the agent's app gets its tools for a task when it starts, and may still be open from the last one.
   */
  create(o: { agent: Agent; userId: string; incoming: Incoming; savesItself?: boolean }) {
    const { hub } = this;
    const { agent, userId, incoming } = o;
    const ws = agent.workspaceId;
    const mine = incoming.on.kind === "mine";
    // asked again though the page asked first: things change while someone shows a task
    const no = this.refusal(agent, userId, { mine });
    if (no) throw new TaughtError(no.why, no.status);
    const dm = hub.store.dmChannel(ws, userId, agent.id).id;
    const { recording, dropped } = cleanIncoming(incoming, this.redactor(ws));
    hub.store.filesIntoChat(recording.steps.flatMap((s) => s.imageFileId ?? []), userId, dm, true);
    const task = this.rows.create({ workspaceId: ws, agentId: agent.id, createdBy: userId, recording, savesItself: o.savesItself });
    deletePictures(hub, this.filesDir, dropped, [userId]);
    const next = o.savesItself ? "Save it as a skill so you can do it on your own next time." : "Write up how you'd do it.";
    const body = `I just showed you ${recording.name ? `how to **${recording.name}**` : "a task"}. ${next}`;
    const message = this.post(task, agent, userId, { what: "plan", body, screenOf: mine ? userId : undefined, main: o.savesItself });
    this.rows.update(task.id, { channelId: dm, threadId: message.threadId, askedMessageId: message.id });
    this.wake(task.id, agent, message, userId);
    this.changed(task);
    return { task: this.view(this.rows.get(task.id)!), channelId: dm, threadId: message.threadId, messageId: message.id };
  }

  /** A line to the agent about a task: in its session when it has one, else opening one (as POST /api/agents/:id/sessions does), or a new chat in the main chat (`main`). */
  post(task: TaskRow, agent: Agent, userId: string, o: { what: "plan" | "try"; body: string; tryId?: string; screenOf?: string; thread?: { channelId: string; threadId: string }; main?: boolean }): Message {
    const channelId = o.thread?.channelId ?? this.hub.store.dmChannel(agent.workspaceId, userId, agent.id).id;
    const author: Actor = { kind: "user", id: userId };
    const part: TaughtPart = { type: "taught", taskId: task.id, name: this.name(task), what: o.what, ...(o.tryId ? { tryId: o.tryId } : {}), ...(o.screenOf ? { screenOf: o.screenOf } : {}) };
    return this.hub.postMessage({ channelId, threadId: o.thread?.threadId ?? null, author, body: o.body, parts: [part], route: false, onBehalfOf: userId, ...(o.thread ? {} : o.main ? { startsChat: true } : { opensSession: true }) });
  }

  private wake(taskId: string, agent: Agent, message: Message, userId: string) {
    const runId = this.hub.wake(agent.id, message, agent.workspaceId, message.threadId, userId);
    this.rows.update(taskId, { writeRunId: runId });
    return runId;
  }

  /**
   * A task as the pages see it. `reader`: an agent, which never sees left-out steps, nor a recording of a
   * screen it mayn't be sent. `short`: for a list, with how many steps were recorded instead of the steps.
   * `sees`: which routines whoever asks may see; its schedule is only told when it's one of those.
   */
  view(task: TaskRow, reader?: Agent, short = false, sees: SeesRoutine = () => false): TaughtTaskView {
    const { hub } = this;
    const recorded = reader ? task.recording.steps.filter((s) => !s.left).length : task.recording.steps.length;
    // hidden as it goes out too: the Vault may have learned a password since it was recorded
    let recording = hub.vaultItems.redactor(task.workspaceId).deep(short ? { ...task.recording, steps: [] } : task.recording);
    if (reader) {
      let steps = recording.steps.filter((s) => !s.left);
      if (recording.on.kind === "mine" && steps.length) {
        if (!mayReceiveScreen(hub, task.createdBy, reader).ok) steps = [];
        else hub.screenSessions.saw(hub.currentRun(reader.id), task.createdBy);
      }
      recording = { ...recording, steps };
    }
    const saved = task.version ? this.rows.version(task.id, task.version)?.plan : undefined;
    const tries = this.tries.summary(task);
    const writing = this.writing(task);
    const chat = task.channelId && task.threadId && hub.store.channel(task.channelId) ? { channelId: task.channelId, threadId: task.threadId } : null;
    return {
      id: task.id,
      agentId: task.agentId,
      createdBy: task.createdBy,
      status: task.status,
      plan: task.plan,
      recording,
      recorded,
      skillId: task.skillId,
      ...(tries.tried ? { tried: tries.tried } : {}),
      ...(task.reviewed ? { reviewed: { version: task.reviewed.version, at: task.reviewed.at } } : {}),
      version: task.version,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      writing: writing.writing,
      ...(writing.stopped ? { stopped: writing.stopped } : {}),
      chat,
      changed: !!task.plan && (!saved || !samePlan(saved, task.plan)),
      schedule: this.schedules.view(task, sees),
      trying: tries.trying,
      lastTry: tries.lastTry,
    };
  }

  /** Is the agent writing it up, and if it was asked and stopped without a plan, why. Read from its runs, so nothing has to tell us. */
  writing(task: TaskRow): { writing: boolean; stopped?: string } {
    if (!task.askedMessageId) return { writing: false };
    const { db } = this.hub.store;
    const since = this.hub.store.message(task.askedMessageId)?.createdAt ?? task.createdAt;
    // in its session; or, asked in the main chat, the requests of the chat it opened there and the one it's folded into
    const here = "thread_id IS @thread AND (@thread IS NOT NULL OR trigger_message_id IN (SELECT id FROM messages WHERE conversation_id = @asked) OR instr(extra_json, @asked) > 0)";
    const at = { agent: task.agentId, channel: task.channelId, thread: task.threadId, since };
    const runs = db
      .prepare(`SELECT status, error FROM runs WHERE agent_id = @agent AND channel_id = @channel AND ${here} AND (created_at >= @since OR finished_at >= @since OR status IN ('queued','running')) ORDER BY created_at, rowid`)
      .all({ ...at, asked: task.askedMessageId }) as { status: string; error: string | null }[];
    if (runs.some((r) => r.status === "queued" || r.status === "running")) return { writing: true };
    // it asked a person something on the way, and carries on when they answer
    if (db.prepare("SELECT 1 FROM approvals WHERE agent_id = @agent AND channel_id = @channel AND thread_id IS @thread AND created_at >= @since AND status = 'pending' LIMIT 1").get(at)) return { writing: true };
    const last = runs.at(-1);
    const agent = this.hub.store.agent(task.agentId)!;
    const harness = agent.harness;
    const stopped =
      !last ? (this.hub.answers(agent, task.createdBy) ? "It couldn't be asked. See the chat." : `${agent.name} only answers the people it was set up for.`)
      : last.status === "failed" ? `It couldn't write it up: ${plainFailure(last.error ?? "", harness)}`
      : last.status === "cancelled" ? "It was stopped before writing it up."
      : "It didn't hand in a plan. Look in the chat.";
    return { writing: false, stopped };
  }

  /** Put a recorded step out or back, or mark it as the part that matters; only until it's saved. */
  markStep(task: TaskRow, stepId: string, patch: { left?: boolean; important?: boolean }) {
    if (task.version > 0) throw new TaughtError("It's saved. Change the plan instead.");
    const steps = [...task.recording.steps];
    const i = steps.findIndex((s) => s.id === stepId);
    if (i < 0) throw new TaughtError("There's no step like that.", 404);
    const step = { ...steps[i] };
    for (const k of ["left", "important"] as const) {
      if (patch[k] === true) step[k] = true;
      else if (patch[k] === false) delete step[k];
    }
    steps[i] = step;
    const updated = this.rows.update(task.id, { recording: { ...task.recording, steps } });
    this.changed(updated);
    return updated;
  }

  /** Ask the agent to write (or rewrite) the plan, in the same session. */
  write(task: TaskRow, userId: string, note: string | undefined) {
    const { hub } = this;
    const agent = hub.store.agent(task.agentId)!;
    if (this.writing(task).writing) throw new TaughtError("It's already writing it up.");
    if (!hub.answers(agent, userId)) throw new TaughtError(`${agent.name} only answers the people it was set up for.`, 403);
    if (note && secretIn(note, this.redactor(task.workspaceId))) throw new TaughtError(`That note ${SECRET_WORDS}`, 400);
    const old = hub.placements.outdated(agent, { agentId: agent.id, channelId: task.channelId ?? "" });
    if (old) throw new TaughtError(updateFirst(agent, old));
    const mine = task.recording.on.kind === "mine";
    if (mine) {
      const may = mayReceiveScreen(hub, task.createdBy, agent, { channelId: task.channelId ?? undefined });
      if (!may.ok) throw new TaughtError(may.why!);
    }
    const root = task.threadId ? hub.store.message(task.threadId) : undefined;
    const thread = root && task.channelId && hub.store.channel(task.channelId) ? { channelId: task.channelId, threadId: root.id } : undefined;
    const body = note ? `Write it up again. ${note}` : `Write up how you'd do **${this.name(task)}** again.`;
    const message = this.post(task, agent, userId, { what: "plan", body, thread, screenOf: mine ? task.createdBy : undefined });
    this.rows.update(task.id, { askedMessageId: message.id, askedRev: task.planRev, savesItself: false, channelId: message.channelId, threadId: message.threadId });
    this.wake(task.id, agent, message, userId);
    this.changed(task);
    return this.rows.get(task.id)!;
  }

  /** Their own changes to the plan. From then on the agent doesn't write over them unless they ask again. */
  setPlan(task: TaskRow, plan: TaskPlan) {
    const filled = fillTargets(tidyPlan(plan), task.recording);
    checkPlan(filled, task.recording, this.redactor(task.workspaceId));
    if (task.plan && samePlan(task.plan, filled)) return task;
    // back to how it was last saved: there's nothing left to save
    const saved = task.version && task.skillId ? this.rows.version(task.id, task.version)?.plan : undefined;
    const updated = this.rows.update(task.id, { plan: filled, status: saved && samePlan(saved, filled) ? "saved" : "review", planRev: task.planRev + 1, askedMessageId: null, savesItself: false });
    this.changed(updated);
    return updated;
  }

  /**
   * taught_plan: the agent's write-up, checked and left for its person to read. It's saved by itself only
   * when they showed it from an app with no page to read it on; `notSaved`: why that couldn't be done.
   */
  async handIn(task: TaskRow, agent: Agent, raw: unknown): Promise<{ task: TaskRow; saved?: boolean; notSaved?: string }> {
    const changedSince = () => {
      const now = this.rows.get(task.id);
      if (!now) throw new TaughtError("That task was deleted.", 404);
      if (now.planRev !== now.askedRev) throw new TaughtError(`${this.personName(now.createdBy)} has changed the plan since asking you. Leave it as it is, and tell them what you'd change.`);
      return now;
    };
    changedSince();
    const plan = tidyPlan(planFromAgent(raw));
    const listed = plan.logins.length ? await this.hub.vaultItems.forAgent(agent) : [];
    plan.logins = plan.logins.map((name) => {
      const found = listed.find((v) => v.name.toLowerCase() === name.toLowerCase());
      if (!found) throw new TaughtError(`There's no sign-in called "${name}" in your Vault. Use a name from vault_list, or leave it out, say in the step that you'll ask them to sign in, and tell them it isn't in the Vault.`, 400);
      return found.name;
    });
    const now = changedSince();
    const filled = fillTargets(plan, now.recording);
    checkPlan(filled, now.recording, this.redactor(now.workspaceId));
    const updated = this.rows.update(now.id, { plan: filled, status: "review", askedMessageId: null });
    this.changed(updated);
    if (!now.savesItself) return { task: updated };
    const who = this.hub.store.user(now.createdBy);
    try {
      return { task: await saveTask(this, now.id, now.createdBy, { name: who?.name ?? "Bubble AI", email: who?.email ?? "wisp@localhost" }), saved: true };
    } catch (e) {
      if (!(e instanceof TaughtError)) throw e;
      return { task: updated, notSaved: e.message };
    }
  }

  /** Is this note a taught task's SKILL.md? Whose it is, in words for an agent that would change it; null for any other note. */
  skillFileRefusal(workspaceId: string, notePath: string): string | null {
    const slug = /^agents\/[^/]+\/skills\/([^/]+)(\/skill\.md)?$/i.exec(notePath)?.[1].toLowerCase();
    const skill = slug ? this.hub.skills.list(workspaceId).find((s) => s.slug.toLowerCase() === slug) : undefined;
    const task = skill && this.rows.bySkill(skill.id);
    return task ? this.theirs(task) : null;
  }

  /** What an agent hears when it would change what a person taught it. */
  theirs = (task: TaskRow) => `${this.personName(task.createdBy)} taught you this, so changing it is theirs. Tell them what you'd change.`;

  /** What says a request is about a task: its message, one folded into it, or the message that opened its session (or, in the main chat, the chat it's in). */
  partOf(run: { triggerMessageId: string; threadId: string | null; extra?: { folded?: string[] } }): TaughtPart | undefined {
    const { store } = this.hub;
    const asked = [run.triggerMessageId, ...(run.extra?.folded ?? [])].map((id) => store.message(id));
    const opened = run.threadId ?? asked[0]?.conversationId;
    return [...asked, opened ? store.message(opened) : undefined].map(taughtPart).find((p) => p);
  }

  /** What this request of the agent's is about, so it gets the right tools: writing a plan up, or trying one. */
  work(agent: Agent, run: ReturnType<Hub["store"]["run"]>): TaughtWork {
    const none = { taskId: null } as const;
    if (!run || run.agentId !== agent.id || run.kind || run.status !== "running" || !this.rows.any(agent.id)) return none;
    const trying = this.tries.forRun(run);
    if (trying) {
      const task = this.rows.get(trying.taskId)!;
      return { taskId: task.id, name: this.name(task), what: "try", tryId: trying.id, stepId: trying.stepId, person: this.personName(trying.askedBy) };
    }
    const part = this.partOf(run);
    const task = part?.what === "plan" ? this.rows.get(part.taskId) : undefined;
    return task && task.agentId === agent.id ? { taskId: task.id, name: this.name(task), what: "plan", person: this.personName(task.createdBy), ...(task.savesItself ? { saves: true } : {}) } : none;
  }

  /** What an agent reads about taught tasks with a request (routines.promptSection). */
  promptSection = (agentId: string, trigger: Trigger) => taughtPrompt(this, agentId, trigger);

  /** A routine that does a taught task: the version its person looked over, not the skill as it is now. */
  routineSection = (routine: Routine, trigger: Trigger) => routinePrompt(this, routine, trigger);
}
