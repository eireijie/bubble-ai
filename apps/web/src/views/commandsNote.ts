import type { AccessLevel, DeviceCapabilities } from "@bubble-ai/core";

/**
 * Why an agent that can edit files can't run commands on the device it works on; null when it can. Claude
 * Code keeps commands to the agent's folder on a Mac or Linux; on Windows it can't, so there it refuses
 * them without full access. (A mode the device doesn't allow says so in its own row.)
 */
export function commandsNote(access: AccessLevel, harness: string, device: { name: string; capabilities?: DeviceCapabilities | null } | undefined, inVm: boolean): string | null {
  if (!device || inVm || access !== "edit" || harness !== "claude-code" || device.capabilities?.platform !== "win32") return null;
  return `On Windows, Claude Code runs commands only in Bypass permissions${device.capabilities.fullAccess ? "" : `, once ${device.name} allows it`}.`;
}
