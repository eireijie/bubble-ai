import { agentSkillPath, skillFile, type Skill } from "@bubble-ai/core";
import type { Hub } from "./hub.ts";

/** Agents that have the skill: every agent in the workspace when it's on for all, else the ones given it. */
export const skillHolders = (hub: Hub, s: Skill) => (s.allAgents ? hub.store.agents(s.workspaceId).map((a) => a.id) : s.agentIds);

/** Put the skill's SKILL.md in each agent's folder (or take it out). */
export async function syncSkillFiles(hub: Hub, skill: Skill, agentIds: string[], on: boolean, author: { name: string; email: string }) {
  for (const agentId of agentIds) {
    const p = agentSkillPath(agentId, skill.slug);
    const handle = hub.store.agent(agentId)?.handle ?? agentId;
    const vault = hub.vault(skill.workspaceId);
    if (on) await vault.write(p, skillFile(skill), author, `Skill "${skill.name}" for @${handle}`);
    else await vault.remove(p, author).catch(() => {});
  }
}
