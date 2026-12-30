import { BUBBLE_COMMANDS, cutTo, planBody, skillFile, skillSlug, type Skill, type TaskPlan } from "@bubble-ai/core";
import { MAX_LEARNED } from "./connectors.ts";
import { agentPolicy } from "./policy.ts";
import { skillHolders, syncSkillFiles } from "./skill-files.ts";
import { TaughtError, checkPlan } from "./taught-plan.ts";
import { deletePictures } from "./taught-record.ts";
import type { TaskRow } from "./taught-store.ts";
import type { Taught } from "./taught.ts";

type Author = { name: string; email: string };

/**
 * Save the plan as the agent's skill, counted as a new version. From here the left-out steps are gone
 * for good, pictures and all. `plan`: an older version's, to bring it back.
 */
export async function saveTask(taught: Taught, taskId: string, userId: string, author: Author, plan?: TaskPlan) {
  const { hub, rows } = taught;
  const task = rows.get(taskId)!;
  const agent = hub.store.agent(task.agentId)!;
  if (!agentPolicy(hub, task.workspaceId).learnSkills) throw new TaughtError("Saving skills is off in Settings → Skills.");
  const wanted = plan ?? task.plan;
  if (!wanted) throw new TaughtError("There's no plan to save yet.");
  checkPlan(wanted, task.recording, taught.redactor(task.workspaceId));
  const existing = task.skillId ? hub.skills.get(task.skillId) : undefined;
  if (!existing && hub.skills.learnedBy(task.workspaceId, agent.id).length >= MAX_LEARNED) throw new TaughtError(`${agent.name} has saved as many skills as it can. Forget some in Settings → Skills.`);

  const kept = task.recording.steps.filter((s) => !s.left);
  const ids = new Set(kept.map((s) => s.id));
  const clean: TaskPlan = { ...wanted, steps: wanted.steps.map((s) => ({ ...s, from: s.from.filter((f) => ids.has(f)) })) };
  const name = cutTo(clean.name, 60);
  const fields = { name, description: cutTo(clean.description || `${name}, the way ${taught.personName(task.createdBy)} showed it`, 200), content: planBody(clean) };
  let skill: Skill;
  if (existing) skill = hub.skills.update(existing.id, fields)!;
  else {
    // not a name "/" already uses for this agent: Bubble AI's commands, or its harness's own
    const reserved = [...BUBBLE_COMMANDS.map((c) => c.name), ...(hub.catalogFor(agent)?.commands ?? []).map((c) => c.name)];
    skill = hub.skills.create(task.workspaceId, agent.id, { ...fields, slug: hub.skills.freeSlug(task.workspaceId, skillSlug(name), reserved), source: "learned", learnedBy: agent.id });
    hub.skills.attach(skill.id, agent.id, true);
    skill = hub.skills.get(skill.id)!;
  }
  await syncSkillFiles(hub, skill, skillHolders(hub, skill), true, author);

  // nothing else changed it while the files were written; count from what's there now
  const now = rows.get(taskId);
  if (!now) throw new TaughtError("That task was deleted.", 404);
  const version = now.version + 1;
  rows.addVersion(taskId, { version, plan: clean, skillMd: skillFile(skill), byKind: "user", byId: userId });
  const steps = now.recording.steps.filter((s) => !s.left);
  const still = new Set(steps.flatMap((s) => s.imageFileId ?? []));
  const gone = now.recording.steps.flatMap((s) => (s.left && s.imageFileId && !still.has(s.imageFileId) ? [s.imageFileId] : []));
  const saved = rows.update(taskId, { plan: clean, recording: { ...now.recording, steps }, skillId: skill.id, version, status: "saved", askedMessageId: null });
  deletePictures(hub, taught.filesDir, gone, [now.createdBy]);
  taught.schedules.recard(saved);
  hub.broadcast(task.workspaceId, { type: "skills_changed" });
  taught.changed(saved);
  return saved;
}

/** An older version's plan becomes a new saved version, so nothing is lost. */
export function restoreVersion(taught: Taught, taskId: string, version: number, userId: string, author: Author) {
  const old = taught.rows.version(taskId, version);
  if (!old) throw new TaughtError(`There's no version ${version}.`, 404);
  return saveTask(taught, taskId, userId, author, old.plan);
}

/** The task, its versions, pictures, its skill and its schedule. */
export async function deleteTask(taught: Taught, task: TaskRow, author: Author) {
  const { hub, rows } = taught;
  await taught.schedules.removeAll(task, author);
  const skill = task.skillId ? hub.skills.get(task.skillId) : undefined;
  if (skill) {
    await syncSkillFiles(hub, skill, skillHolders(hub, skill), false, author);
    hub.skills.remove(skill.id);
  }
  const pictures = task.recording.steps.flatMap((s) => s.imageFileId ?? []);
  rows.remove(task.id);
  deletePictures(hub, taught.filesDir, pictures, [task.createdBy]);
  hub.broadcast(task.workspaceId, { type: "skills_changed" });
  taught.changed(task);
}

/** The agent is being removed: what it was shown goes with it, the pictures of people's screens above all. */
export function forgetAgent(taught: Taught, agentId: string) {
  const tasks = taught.rows.ofAgent(agentId);
  for (const task of tasks) taught.rows.remove(task.id);
  deletePictures(taught.hub, taught.filesDir, tasks.flatMap((t) => t.recording.steps.flatMap((s) => s.imageFileId ?? [])), tasks.map((t) => t.createdBy));
  for (const task of tasks) taught.changed(task);
}

/** Someone deleted the task's skill (Settings → Skills): it's theirs to save again, and nothing runs it meanwhile. */
export function skillRemoved(taught: Taught, skillId: string) {
  const task = taught.rows.bySkill(skillId);
  if (!task) return;
  const updated = taught.rows.update(task.id, { skillId: null, status: "review" });
  for (const r of taught.schedules.routinesOf(task)) if (r.schedule && r.enabled) taught.hub.store.updateRoutine(r.id, { enabled: false });
  taught.hub.broadcast(task.workspaceId, { type: "routines_changed" });
  taught.changed(updated);
}
