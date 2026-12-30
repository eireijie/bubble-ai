import { oneLine, type PlanInput } from "@bubble-ai/core";
import type { Hub } from "./hub.ts";
import { skillHolders, syncSkillFiles } from "./skill-files.ts";
import { withoutBlanks, withoutPrivateInputs } from "./taught-private.ts";

const BUBBLE = { name: "Bubble AI", email: "wisp@localhost" };

/** A skill's text without them: their lines under what changes each time, and their blanks in the steps. */
function skillWithout(text: string, gone: PlanInput[]): string {
  const lines = text.split("\n").filter((l) => !gone.some((i) => l.startsWith(`- **${i.key}** (`)));
  const kept = lines.filter((l, n) => !(l.trim() === "## What changes each time" && !lines[n + 1]?.startsWith("- ")));
  return withoutBlanks(kept.join("\n"), gone, { say: true });
}

/**
 * Plans saved before a private box was refused as something that changes each time (taught-private.ts):
 * run as they were, they'd ask for a PIN in an ordinary field or in the chat, and a schedule may have
 * been given one. Put right once as the server starts, before anything runs: the plan, its versions and
 * tries, what its schedules were given, and its skill. What was given is gone with it.
 */
export async function repairPrivateInputs(hub: Hub) {
  const { taught, store, skills } = hub;
  for (const task of taught.rows.withPrivateBoxes()) {
    const gone = taught.rows.rewritePlans(task.id, (plan) => withoutPrivateInputs(plan, task.recording), skillWithout);
    if (!gone.length) continue;
    for (const r of taught.schedules.routinesOf(task)) {
      if (!r.taughtInputs) continue;
      store.updateRoutine(r.id, { taughtInputs: Object.fromEntries(Object.entries(r.taughtInputs).filter(([key]) => !gone.some((i) => i.key === key))) });
    }
    const skill = task.skillId ? skills.get(task.skillId) : undefined;
    if (!skill) continue;
    const updated = skills.update(skill.id, { content: skillWithout(skill.content, gone) })!;
    await syncSkillFiles(hub, updated, skillHolders(hub, updated), true, BUBBLE).catch((e: Error) => console.error(`skill "${oneLine(updated.name)}" wasn't written: ${e.message}`));
  }
}
