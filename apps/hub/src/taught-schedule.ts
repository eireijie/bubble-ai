import { cutTo, describeCron, oneLine, scheduleReview, skillSlug, type Approval, type Routine, type TaskPlan, type TaughtSchedule } from "@bubble-ai/core";
import { MINE_CANT_SCHEDULE, TaughtError, inputValues } from "./taught-plan.ts";
import { samePlan, type TaskRow } from "./taught-store.ts";
import { routineSlug } from "./routines.ts";
import type { Taught } from "./taught.ts";

/** "every Monday at 9am", as the middle of a sentence. */
const spoken = (cron: string) => {
  const said = describeCron(cron);
  return /^(Every|On) /.test(said) ? said[0].toLowerCase() + said.slice(1) : `on the schedule ${said}`;
};
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

type Chat = { channelId: string; threadId: string | null };
/** Which routines the person asking may see (maySeeRoutine). A task's own page leaves out the others, and doesn't touch them. */
export type SeesRoutine = (r: Routine) => boolean;

/**
 * Routines that do a taught task. A routine follows one when its steps name the task's skill, and
 * then runs only a version a person looked over: saved by anyone else or for the first time it's off
 * until they say yes on a card or turn it on from the task.
 */
export class TaughtSchedules {
  constructor(private taught: Taught) {}

  private get hub() {
    return this.taught.hub;
  }

  /** The plan a schedule would run: the last saved one, else (never saved) the one being worked on. */
  planThatRuns = (task: TaskRow): TaskPlan | null => (task.version ? (this.taught.rows.version(task.id, task.version)?.plan ?? task.plan) : task.plan);

  /** Has someone looked over the latest saved version? */
  reviewed = (task: TaskRow) => task.version > 0 && !!task.skillId && task.reviewed?.version === task.version;

  refuseMine(task: TaskRow, schedule: string | null | undefined) {
    if (schedule && this.planThatRuns(task)?.runs === "mine") throw new TaughtError(MINE_CANT_SCHEDULE);
  }

  /** The task these steps name: its /skill, me/skills/<skill>, or skill "Its name". */
  named(agentId: string, steps: string): TaskRow | undefined {
    const tasks = this.taught.rows.ofAgent(agentId).reverse();
    if (!tasks.length) return undefined;
    // the agent's skills that no task made: steps naming one of those mean it, not a task
    const others = this.hub.skills.forAgent(agentId).filter((s) => !this.taught.rows.bySkill(s.id));
    return tasks.find((task) => {
      const skill = task.skillId ? this.hub.skills.get(task.skillId) : undefined;
      const name = skill?.name ?? this.taught.name(task);
      const slug = skill?.slug ?? skillSlug(name);
      const bySlug = (skill || !others.some((s) => s.slug === slug)) && new RegExp(`(?:^|[\\s("'\`*])(?:/|(?:[\\w.~-]+/)*skills/)${escaped(slug)}(?![\\w-])`, "i").test(steps);
      const byName = !others.some((s) => s.name.toLowerCase() === name.toLowerCase()) && new RegExp(`skill\\s+["“']${escaped(name)}["”']`, "i").test(steps);
      return bySlug || byName;
    });
  }

  /** The task a routine does: the one it already has, or the one its steps name. */
  followed(agentId: string, steps: string, taughtId?: string | null): TaskRow | undefined {
    return taughtId ? this.taught.rows.get(taughtId) : this.named(agentId, steps);
  }

  /**
   * A routine nobody has marked whose steps name a task (written into its note, say) follows it from
   * now on: with a schedule it's switched off and its person asked.
   */
  async adopt(r: Routine): Promise<TaskRow | undefined> {
    if (r.taughtId) return this.taught.rows.get(r.taughtId);
    if (!this.taught.rows.any(r.agentId)) return undefined;
    const note = await this.hub.vault(r.workspaceId).read(r.notePath).then((n) => n.content, () => "");
    const now = this.hub.store.routine(r.id);
    const task = now && !now.taughtId ? this.named(r.agentId, note) : undefined;
    if (!now || !task) return task;
    const updated = this.hub.store.updateRoutine(r.id, { taughtId: task.id, taughtVersion: null, ...(now.schedule ? { enabled: false } : {}) })!;
    if (updated.schedule) this.ask(task, updated, this.homeChat(task, updated));
    this.hub.broadcast(r.workspaceId, { type: "routines_changed" });
    this.taught.changed(task);
    return task;
  }

  /** May the schedule run it now? Only a version someone looked over. */
  async mayTick(r: Routine): Promise<boolean> {
    if (r.taughtId) return r.taughtVersion != null;
    return !(await this.adopt(r));
  }

  /** Why Run now can't run it, or null: a person gets the last save before anyone's looked it over, an agent doesn't. */
  async runRefusal(r: Routine, by: "user" | "agent"): Promise<string | null> {
    const task = await this.adopt(r);
    if (!task) return null;
    if (!task.version) return "Read it over and save it first.";
    if (by === "agent" && this.hub.store.routine(r.id)?.taughtVersion == null) return `${this.taught.personName(task.createdBy)} hasn't looked this over yet, so only a person can run it.`;
    return null;
  }

  /** The chat a card goes in: where it was asked if the teacher can see it, else their chat with the agent. */
  homeChat(task: TaskRow, routine: Routine, preferred?: Chat | null): Chat {
    const sees = (channelId: string) => {
      const channel = this.hub.store.channel(channelId);
      if (!channel || channel.workspaceId !== task.workspaceId) return false;
      return (channel.kind !== "dm" && !channel.private) || this.hub.store.isMember(channelId, { kind: "user", id: task.createdBy });
    };
    if (preferred && sees(preferred.channelId)) return preferred;
    if (routine.channelId && sees(routine.channelId)) return { channelId: routine.channelId, threadId: null };
    return { channelId: this.hub.store.dmChannel(task.workspaceId, task.createdBy, task.agentId).id, threadId: null };
  }

  private pending(o: { routineId?: string; taskId?: string }): Approval[] {
    const rows = this.hub.store.db
      .prepare("SELECT id FROM approvals WHERE status = 'pending' AND taught_json IS NOT NULL AND (json_extract(taught_json, '$.routineId') = ? OR json_extract(taught_json, '$.taskId') = ?)")
      .all(o.routineId ?? null, o.taskId ?? null) as { id: string }[];
    return rows.map((r) => this.hub.store.approval(r.id)!);
  }

  /** Cards that no longer ask the right thing are answered for them. */
  closeCards(o: { routineId?: string; taskId?: string }, status: "approved" | "denied", by: string, note: string) {
    for (const card of this.pending(o)) {
      const decided = this.hub.store.decideApproval(card.id, status, by, note)!;
      this.hub.broadcast(card.workspaceId, { type: "approval", approval: decided }, this.hub.audience(card.channelId));
    }
  }

  /** What changes each time and nobody has said a value for: it can't run by itself without one. */
  private unsaid = (plan: TaskPlan, routine: Routine) => plan.inputs.filter((i) => !i.usual?.trim() && !routine.taughtInputs?.[i.key]).map((i) => oneLine(i.label));

  /** What the card says: what it would do, when, and when it asks. */
  private card(task: TaskRow, routine: Routine, plan: TaskPlan) {
    const review = scheduleReview(plan, routine.schedule!, routine.timezone);
    const unsaid = this.unsaid(plan, routine);
    return {
      summary: cutTo(`Do "${oneLine(plan.name)}" ${spoken(routine.schedule!)}?`, 300),
      details: [
        review.opens.length ? `Opens: ${review.opens.join(", ")}` : "",
        `Changes: ${review.changes.join("; ") || "nothing that can't be undone"}`,
        review.asks.length ? `Asks you: ${review.asks.join("; ")}` : "",
      review.faster.length ? `Faster ways: ${review.faster.join("; ")}` : "",
      review.atEnd ? `At the end: ${review.atEnd}` : "",
        `When: ${review.when}`,
        unsaid.length ? `First: say what to use for ${unsaid.join(" and ")} each time. Open the task and turn it on there.` : "",
        task.version ? "" : "Read it over and save it before saying yes.",
      ].filter(Boolean).join("\n"),
      taught: { taskId: task.id, routineId: routine.id, version: task.version },
    };
  }

  /** The card that asks to run it on its schedule, from the agent, with what to look over. */
  ask(task: TaskRow, routine: Routine, chat: Chat) {
    const plan = this.planThatRuns(task);
    const agent = this.hub.store.agent(task.agentId);
    this.closeCards({ routineId: routine.id }, "denied", "system", "Replaced by a newer one.");
    if (!plan || !agent || !routine.schedule) return;
    const approval = this.hub.store.createApproval({ workspaceId: task.workspaceId, agentId: agent.id, ...chat, ...this.card(task, routine, plan) });
    this.hub.postMessage({ ...chat, author: { kind: "agent", id: agent.id }, body: approval.summary, parts: [{ type: "approval", approvalId: approval.id }], route: false });
    this.hub.broadcast(task.workspaceId, { type: "approval", approval }, this.hub.audience(approval.channelId));
  }

  /**
   * The task was saved while a card waits: the card now says, and a yes now runs, what was saved. Its
   * question is a message in the chat, so when that would read differently a new card takes its place.
   */
  recard(task: TaskRow) {
    const plan = this.planThatRuns(task);
    if (!plan) return;
    for (const waiting of this.pending({ taskId: task.id })) {
      const routine = this.hub.store.routine(waiting.taught!.routineId);
      if (!routine?.schedule) continue;
      if (plan.runs === "mine") {
        this.closeCards({ routineId: routine.id }, "denied", "system", MINE_CANT_SCHEDULE);
        continue;
      }
      const card = this.card(task, routine, plan);
      if (card.summary !== waiting.summary) {
        this.ask(task, routine, { channelId: waiting.channelId, threadId: waiting.threadId });
        continue;
      }
      const approval = this.hub.store.updateTaughtCard(waiting.id, card)!;
      this.hub.broadcast(task.workspaceId, { type: "approval", approval }, this.hub.audience(approval.channelId));
    }
  }

  /** A yes or no on that card. Returns what the agent is told. Throws while a yes can't be given, leaving the card up. */
  decide(a: Approval, approve: boolean, userId: string, role: string | undefined): string {
    const asked = a.taught!;
    const task = this.taught.rows.get(asked.taskId);
    if (!task) throw new TaughtError("That task was deleted.");
    if (userId !== task.createdBy && role !== "owner") throw new TaughtError(`Only ${this.taught.personName(task.createdBy)} or an owner can answer this.`, 403);
    const name = oneLine(this.planThatRuns(task)?.name ?? this.taught.name(task));
    if (!approve) return `Don't schedule "${name}": it stays off.`;
    if (!task.version || !task.skillId) throw new TaughtError("Read it over and save it first.");
    if (asked.version && asked.version !== task.version) throw new TaughtError("It changed since it asked. Look it over and turn it on from the task.");
    const routine = this.hub.store.routine(asked.routineId);
    if (!routine?.schedule) throw new TaughtError("That schedule was removed.");
    this.refuseMine(task, routine.schedule);
    const missing = this.unsaid(this.planThatRuns(task)!, routine);
    if (missing.length) throw new TaughtError(`Say what to use for ${missing.join(" and ")} first: open ${name} and turn it on there.`);
    this.hub.store.updateRoutine(routine.id, { enabled: true, taughtVersion: task.version, ...(routine.createdBy.kind === "agent" ? { createdBy: { kind: "user" as const, id: userId } } : {}) });
    this.taught.rows.update(task.id, { reviewed: { version: task.version, at: new Date().toISOString(), by: userId } });
    this.hub.broadcast(task.workspaceId, { type: "routines_changed" });
    this.taught.changed(task);
    return `Approved: "${name}" now runs ${spoken(routine.schedule)}.`;
  }

  routinesOf(task: TaskRow): Routine[] {
    return this.hub.store.routines(task.workspaceId, task.agentId).filter((r) => r.taughtId === task.id);
  }

  /** The routine that is this task's schedule, of those they may see: one waiting on a yes, else one that's on, else the newest. */
  private pick(task: TaskRow, sees: SeesRoutine): Routine | undefined {
    const scheduled = this.routinesOf(task).filter((r) => r.schedule && sees(r)).reverse();
    const waiting = new Set(this.pending({ taskId: task.id }).map((c) => c.taught!.routineId));
    return scheduled.find((r) => waiting.has(r.id)) ?? scheduled.find((r) => r.enabled && r.taughtVersion != null) ?? scheduled[0];
  }

  view(task: TaskRow, sees: SeesRoutine): TaughtSchedule | null {
    const r = this.pick(task, sees);
    return r ? { routineId: r.id, enabled: r.enabled, schedule: r.schedule!, timezone: r.timezone, version: r.taughtVersion ?? null, inputs: r.taughtInputs ?? {} } : null;
  }

  /** A person's own click after looking it over: this version, on this schedule. One they can't see stays as it is, and they get their own. */
  async schedule(task: TaskRow, userId: string, o: { version: number; schedule: string; timezone: string; inputs?: Record<string, string>; channelId?: string | null }, sees: SeesRoutine) {
    const check = (now: TaskRow) => {
      if (!now.version || !now.skillId) throw new TaughtError("Read it over and save it first.");
      if (o.version !== now.version) throw new TaughtError("It changed since you looked. Look it over again.");
      const saved = this.taught.rows.version(now.id, now.version)!.plan;
      if (now.plan && !samePlan(saved, now.plan)) throw new TaughtError("Save your changes first, then look it over.");
      this.refuseMine(now, o.schedule);
      return saved;
    };
    const saved = check(task);
    const inputs = inputValues(saved, o.inputs ?? {}, "schedule", this.taught.redactor(task.workspaceId));
    const existing = this.pick(task, sees);
    const user = { kind: "user" as const, id: userId };
    let routine: Routine;
    if (existing) {
      routine = this.hub.store.updateRoutine(existing.id, { name: saved.name, schedule: o.schedule, timezone: o.timezone, ...(o.channelId !== undefined ? { channelId: o.channelId } : {}), enabled: true, taughtVersion: task.version, taughtInputs: inputs, createdBy: user })!;
    } else {
      const agent = this.hub.store.agent(task.agentId)!;
      const notePath = `agents/${agent.id}/routines/${routineSlug(saved.name)}-${Date.now().toString(36)}.md`;
      const slug = this.hub.skills.get(task.skillId!)!.slug;
      const who = this.hub.store.user(userId)!;
      await this.hub.vault(task.workspaceId).write(notePath, `# ${saved.name}\n\nFollow the skill /${slug}.\n`, { name: who.name, email: who.email }, `Routine "${saved.name}" for @${agent.handle}`);
      check(this.taught.rows.get(task.id)!);
      routine = this.hub.store.createRoutine({ workspaceId: task.workspaceId, agentId: task.agentId, name: saved.name, notePath, schedule: o.schedule, timezone: o.timezone, channelId: o.channelId ?? null, status: "ready", createdBy: user, taughtId: task.id, taughtVersion: task.version, taughtInputs: inputs });
    }
    this.taught.rows.update(task.id, { reviewed: { version: task.version, at: new Date().toISOString(), by: userId } });
    this.closeCards({ routineId: routine.id }, "approved", userId, "");
    this.hub.broadcast(task.workspaceId, { type: "routines_changed" });
    this.taught.changed(task);
    return routine;
  }

  /** Turn its schedule off and remove it: whichever of them they may see. */
  async unschedule(task: TaskRow, author: { name: string; email: string }, sees: SeesRoutine) {
    await this.remove(this.routinesOf(task).filter((r) => r.schedule && sees(r)), author);
    this.taught.changed(task);
  }

  /** Every routine that does the task goes (it's being deleted). */
  async removeAll(task: TaskRow, author: { name: string; email: string }) {
    await this.remove(this.routinesOf(task), author);
    this.closeCards({ taskId: task.id }, "denied", "system", "The task was deleted.");
  }

  private async remove(routines: Routine[], author: { name: string; email: string }) {
    for (const r of routines) {
      this.closeCards({ routineId: r.id }, "denied", "system", "Turned off.");
      this.hub.store.deleteRoutine(r.id);
      await this.hub.vault(r.workspaceId).remove(r.notePath, author).catch(() => {});
    }
    if (routines.length) this.hub.broadcast(routines[0].workspaceId, { type: "routines_changed" });
  }
}
