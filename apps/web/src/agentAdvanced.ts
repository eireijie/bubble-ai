import type { Agent } from "@bubble-ai/core";

/** "Can make sub-agents": the workspace's policy, or this agent's own yes or no. */
export type SubAgentsChoice = "default" | "on" | "off";

export const SUB_AGENTS_LABEL: Record<SubAgentsChoice, string> = { default: "Workspace default", on: "On", off: "Off" };

export function subAgentsChoice(agent: Pick<Agent, "settings">): SubAgentsChoice {
  const v = agent.settings.subAgents;
  return v === true ? "on" : v === false ? "off" : "default";
}

/** The PATCH body for a choice: null clears the override. */
export function subAgentsPatch(choice: SubAgentsChoice): { settings: { subAgents: boolean | null } } {
  return { settings: { subAgents: choice === "on" ? true : choice === "off" ? false : null } };
}

/** What the "Runs on" row says: the device, and the computer when it works on one. */
export function runsOnLine(agent: Pick<Agent, "nodeId" | "computerId">, devices: { id: string; name: string }[], computers: { id: string; name: string }[]): string {
  const device = devices.find((d) => d.id === agent.nodeId)?.name;
  const computer = computers.find((c) => c.id === agent.computerId)?.name;
  return device ? (computer ? `${device} · ${computer}` : device) : (computer ?? "Not placed yet");
}

/** Devices an agent may be put on: not thin ones. */
export const placeableDevices = <D extends { effectiveKind?: string | null }>(devices: D[]): D[] => devices.filter((d) => d.effectiveKind !== "thin");
