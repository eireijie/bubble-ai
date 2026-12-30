import type { DeviceCapabilities } from "./computers.ts";
import type { AccessLevel, AgentSettings } from "./types.ts";

/**
 * What one agent may do on one of a person's computers, as its page shows it (What agents may do).
 * "none": can't use it. "read-only": finds and reads files. "edit": changes files too (deleting asks).
 * "full": any file, any command; only for an agent that runs on that computer, and only after a yes there.
 */
export type ComputerLevel = "none" | AccessLevel;

/** Least to most, as the menu lists them. */
export const COMPUTER_LEVELS: ComputerLevel[] = ["none", "read-only", "edit", "full"];

/** The apps that keep themselves to a folder. The rest are held to it by the device (write-lock.ts), or need full access. */
const LIMITS_ITSELF = new Set(["claude-code", "codex"]);
export const limitsItself = (harness: string) => LIMITS_ITSELF.has(harness);

/** Whether an app on a device can do less than everything there. An older device, or a cloud server, doesn't say, and doesn't check. */
export const canBeLimited = (harness: string, caps: Pick<DeviceCapabilities, "writeLock"> | null | undefined) => limitsItself(harness) || caps?.writeLock !== false;

export interface LevelHere {
  level: ComputerLevel;
  /** what can be picked for it here */
  options: ComputerLevel[];
  /** with full access given to it alone: for its job, or until it's turned off */
  until?: "job" | "off";
}

/**
 * What an agent may do on a computer, and what its owner can pick. `runsHere`: its AI app runs right on
 * this computer (not inside a VM on it), so its level is its own access; otherwise it only reaches files
 * there through Bubble AI's device tools, as far as `useDevices` and `deviceLevels` say.
 */
export function levelOn(agent: { id: string; harness: string; settings: Pick<AgentSettings, "access" | "useDevices" | "deviceLevels"> }, nodeId: string, caps: Pick<DeviceCapabilities, "fullAccess" | "fullAccessAgents" | "writeLock"> | null | undefined, runsHere: boolean): LevelHere {
  const access = agent.settings.access ?? "edit";
  if (!runsHere) return { level: agent.settings.useDevices?.[nodeId] ? filesLevel(agent.settings, nodeId) : "none", options: ["none", "read-only", "edit"] };
  const limited = canBeLimited(agent.harness, caps);
  const given = caps?.fullAccessAgents?.find((g) => g.agentId === agent.id);
  // a computer that can't be asked for one agent (an older one) offers full access only when it's on for all
  const options: ComputerLevel[] = [...(limited ? (["read-only", "edit"] as const) : (["none"] as const)), ...(caps?.fullAccessAgents || caps?.fullAccess ? (["full"] as const) : [])];
  if (given?.until === "job") return { level: "full", options, until: "job" };
  if (access === "full" && (given || caps?.fullAccess)) return { level: "full", options, ...(given ? { until: "off" as const } : {}) };
  return { level: !limited ? "none" : access === "read-only" ? "read-only" : "edit", options };
}

/** What an agent may do with the files of a device it doesn't run on, once it may use it at all. */
export function filesLevel(settings: Pick<AgentSettings, "access" | "deviceLevels">, nodeId: string): "read-only" | "edit" {
  return settings.deviceLevels?.[nodeId] ?? (settings.access === "read-only" ? "read-only" : "edit");
}
