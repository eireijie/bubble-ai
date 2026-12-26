import type { AccessLevel, DeviceCapabilities } from "@bubble-ai/core";

/**
 * Why an agent can't run every command on the device it works on as it's set, and what allows it;
 * null when it can, or isn't meant to. Full access takes a yes at the device too, and on Windows
 * Claude Code runs commands only with it (elsewhere it keeps them to the agent's folder).
 */
export function commandsNote(access: AccessLevel, harness: string, device: { name: string; capabilities?: DeviceCapabilities | null } | undefined, inVm: boolean): string | null {
  if (!device || inVm) return null;
  const { fullAccess, platform } = device.capabilities ?? {};
  if (access === "full" && fullAccess === false)
    return `${device.name} doesn't allow this yet. There, click the Bubble AI icon in the menu bar (the system tray on Windows) and choose Allow Full Access on This Computer.`;
  if (access === "edit" && harness === "claude-code" && platform === "win32") return `On Windows, Claude Code runs commands only in Bypass permissions${fullAccess ? "" : `, once ${device.name} allows it`}.`;
  return null;
}
