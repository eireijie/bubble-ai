import { BUBBLE_COMMANDS, agentSkillPath, cronMatches, describeCron, parseCron, skillFile, skillSlug, zonedParts, type Actor, type Routine } from "@bubble-ai/core";
import { featureOn } from "./features.ts";
import { agentPolicy } from "./policy.ts";
import { repeat } from "./repeat.ts";
import type { Hub } from "./hub.ts";

const WISP = { name: "Bubble AI", email: "wisp@localhost" };

export function routineSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "routine"
  );
}

/**
 * Routines: things an agent does again, often on a schedule. People write the steps, or ask the
 * agent to make one that follows a skill. Teaching a task (doing it once while the agent watches)
 * is in taught.ts; a routine that does such a task runs only a version a person looked over.
 */
export class Routines {
  private halt: (() => void) | null = null;

  constructor(private hub: Hub) {}

  start() {
    this.halt = repeat(20_000, () => this.tick());
  }

  stop() {
    this.halt?.();
  }

  /** Run every scheduled routine whose time has come (once per matching minute). */
  async tick(at = new Date()) {
    const minute = new Date(Math.floor(at.getTime() / 60_000) * 60_000);
    for (const r of this.hub.store.scheduledRoutines()) {
      // schedules rest while the organization has Routines switched off (Settings → General → Mods)
      if (!featureOn(this.hub.store, r.workspaceId, "routines")) continue;
      try {
        if (!cronMatches(parseCron(r.schedule!), zonedParts(minute, r.timezone))) continue;
      } catch {
        continue;
      }
      if (r.lastRunAt && new Date(r.lastRunAt).getTime() >= minute.getTime()) continue;
      // one that does a taught task runs only a version a person looked over (checking takes a moment)
      if (!(await this.hub.taught.schedules.mayTick(r))) continue;
      const still = this.hub.store.routine(r.id);
      if (!still?.enabled || (still.lastRunAt && new Date(still.lastRunAt).getTime() >= minute.getTime())) continue;
      // its agent's plan limit is reached: the run would only fail. This time is skipped (not retried), and said once.
      const agent = this.hub.store.agent(r.agentId);
      const reached = agent && this.hub.limits.reached(agent, at);
      if (agent && reached) {
        this.hub.store.updateRoutine(r.id, { lastRunAt: minute.toISOString() });
        const channelId = this.channelFor(r);
        if (channelId) this.hub.limits.saySkipped(agent, channelId, `routine:${r.id}`, this.personFor(r), reached, `the routine "${r.name}"`, at);
        continue;
      }
      this.run(r, null, minute);
    }
  }

  /**
   * The person a routine works for: whoever set it up, or, for one an agent saved before routines recorded who
   * asked, the person the agent works for (who made it, else the organization's owner).
   */
  personFor(r: Routine): string | null {
    const { store } = this.hub;
    if (r.createdBy.kind === "user") return r.createdBy.id;
    const agent = store.agent(r.createdBy.id) ?? store.agent(r.agentId);
    const by = agent?.settings.createdBy;
    return by && store.role(r.workspaceId, by) ? by : (store.members(r.workspaceId).find((m) => m.role === "owner")?.id ?? null);
  }

  /** Where a routine's runs are posted: its channel, or a DM between the agent and the person it works for. */
  channelFor(r: Routine): string | null {
    if (r.channelId && this.hub.store.channel(r.channelId)) return r.channelId;
    const person = this.personFor(r);
    return person ? this.hub.store.dmChannel(r.workspaceId, person, r.agentId).id : null;
  }

  /** Wake the agent to do the routine. `by` is the person who pressed Run; null for the schedule (due at `at`). */
  run(r: Routine, by: Actor | null, at = new Date()) {
    const agent = this.hub.store.agent(r.agentId);
    const channelId = this.channelFor(r);
    if (!agent || !channelId) return null;
    this.hub.store.updateRoutine(r.id, { lastRunAt: at.toISOString() });
    const why = by ? "" : ` (${r.schedule ? describeCron(r.schedule).replace(/^Every/, "every") : "scheduled"})`;
    const msg = this.hub.postMessage({
      channelId,
      author: by ?? { kind: "user", id: "system" },
      body: `@${agent.handle} Run the routine **${r.name}**${why}.`,
      parts: [{ type: "routine", routineId: r.id }],
      // on a schedule, the routine works for the person it was set up for
      onBehalfOf: by ? undefined : this.personFor(r),
    });
    this.hub.broadcast(r.workspaceId, { type: "routines_changed" });
    return msg;
  }

  /**
   * A run ended successfully: if it was a request to run a routine, record the completion time.
   * Other messages can carry a routine part (an agent saying it made one), so run requests are told
   * apart by their body, which run() writes as "@handle Run the routine **name**".
   */
  runFinished(run: { triggerMessageId: string }) {
    const msg = this.hub.store.message(run.triggerMessageId);
    if (!msg || !/^@\S+ Run the routine\b/.test(msg.body)) return;
    for (const part of msg.parts) {
      if (part.type !== "routine") continue;
      const r = this.hub.store.routine(part.routineId);
      if (!r) continue;
      this.hub.store.routineCompleted(r.id);
      this.hub.broadcast(r.workspaceId, { type: "routines_changed" });
    }
  }

  /**
   * Older hubs turned Teach a task into a routine that stayed "learning" until the agent saved
   * steps. Each one still learning becomes a skill made from its recording (no model run). One
   * with a schedule stays a routine whose steps follow that skill; the rest go away. The
   * recording note stays. While saving skills is off in a workspace its learning routines stay as
   * they are; they're converted when skills are turned back on. Pass a workspace to do only that one.
   */
  async migrateLearning(workspaceId?: string) {
    for (const r of this.hub.store.learningRoutines()) {
      if (workspaceId && r.workspaceId !== workspaceId) continue;
      if (!agentPolicy(this.hub, r.workspaceId).learnSkills) continue;
      const agent = this.hub.store.agent(r.agentId);
      if (!agent) {
        this.hub.store.deleteRoutine(r.id);
        continue;
      }
      const vault = this.hub.vault(r.workspaceId);
      const recordingPath = r.notePath.replace(/\.md$/, ".recording.md");
      const rec = await vault.read(recordingPath).then((n) => n.content, () => "");
      const who = r.createdBy.kind === "user" ? (this.hub.store.user(r.createdBy.id)?.name ?? "Someone") : "Someone";
      const content = [
        `${who} showed this once on a computer${rec ? ` ([[${recordingPath.split("/").pop()!.replace(/\.md$/, "")}]])` : ""}. Follow the steps by the labels of buttons and fields, not by where they were, since layouts move. If a step doesn't match what you see, adapt; if you get stuck, ask.`,
        "",
        rec.replace(/^# .*\n+/, "").trim() || "(The recording is missing. Ask how it's done before doing it.)",
      ].join("\n");
      const reserved = [...BUBBLE_COMMANDS.map((w) => w.name), ...(this.hub.catalogFor(agent)?.commands ?? []).map((x) => x.name)];
      const skill = this.hub.skills.create(r.workspaceId, agent.id, {
        name: r.name,
        slug: this.hub.skills.freeSlug(r.workspaceId, skillSlug(r.name), reserved),
        description: `${r.name}, the way ${who} showed it`.slice(0, 200),
        source: "learned",
        content,
        learnedBy: agent.id,
      });
      this.hub.skills.attach(skill.id, agent.id, true);
      await vault.write(agentSkillPath(agent.id, skill.slug), skillFile(skill), WISP, `Skill "${skill.name}" for @${agent.handle}, from a routine it was learning`);
      if (r.schedule) {
        await vault.write(r.notePath, `# ${r.name}\n\nFollow the skill /${skill.slug}.\n`, WISP, `Routine "${r.name}" follows /${skill.slug}`);
        this.hub.store.updateRoutine(r.id, { status: "ready" });
      } else {
        this.hub.store.deleteRoutine(r.id);
        await vault.remove(r.notePath, WISP).catch(() => {});
      }
    }
  }

  /** What an agent should know about its routines and taught tasks, for its prompt. */
  async promptSection(agentId: string, trigger: { id?: string; parts: { type: string; routineId?: string }[]; author?: { kind: string; id: string } }): Promise<string> {
    const agent = this.hub.store.agent(agentId);
    if (!agent) return "";
    const mine = this.hub.store.routines(agent.workspaceId, agentId);
    const out: string[] = [];
    const lesson = trigger.parts.find((p): p is { type: "lesson"; name: string; recordingPath: string } => p.type === "lesson");
    if (lesson && lesson.recordingPath.startsWith(`agents/${agentId}/lessons/`)) {
      const rec = await this.hub.vault(agent.workspaceId).read(lesson.recordingPath).then((n) => n.content, () => "");
      out.push(
        `## Learning a skill: ${lesson.name}`,
        `A person did this task once while you watched. Their recording is below; the "screen before" files are screenshots you can look at with file_view.`,
        `Work out the steps so you could do it yourself next time: what to open, which buttons and fields to use (describe them by their labels, not by coordinates, since layouts move), what to type, and which parts change from one time to the next. If something is unclear, ask.`,
        `Save the steps with skill_save (name "${lesson.name}"): short numbered steps, and where to stop and ask a person. Then reply with a short summary of what you learned and anything you need to know before doing it on your own.`,
        `A skill has no schedule. If this sounds like something they'd want done regularly, ask whether you should do it on a schedule; only if they say yes, make a routine with routine_save whose steps say to follow the skill you saved.`,
        "",
        rec,
      );
    }
    const taught = await this.hub.taught.promptSection(agentId, trigger);
    if (taught) out.push(taught);
    const part = trigger.parts.find((p) => p.type === "routine");
    const r = part?.routineId ? this.hub.store.routine(part.routineId) : undefined;
    if (r && r.agentId === agentId && r.status === "ready" && r.taughtId) out.push(this.hub.taught.routineSection(r, trigger));
    else if (r && r.agentId === agentId && r.status === "ready") {
      const note = await this.hub.vault(agent.workspaceId).read(r.notePath).then((n) => n.content, () => "");
      out.push(`## Routine to run now: ${r.name}`, `Follow these steps (from ${r.notePath}). If a step doesn't match what you see, adapt; if you get stuck, say what blocked you.`, "", note);
    }
    const others = mine.filter((x) => x.id !== r?.id && x.status === "ready");
    const off = (x: Routine) => (x.taughtId && x.schedule && x.taughtVersion == null ? ", off until a person looks it over" : "");
    if (others.length) out.push(`\nRoutines you know (steps in your memory, run one when asked): ${others.map((x) => `"${x.name}"${x.schedule ? ` (${describeCron(x.schedule).toLowerCase()}${off(x)})` : ""}`).join(", ")}.`);
    return out.join("\n");
  }
}
