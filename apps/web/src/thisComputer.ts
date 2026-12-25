import { useEffect, useState } from "react";

/**
 * The computer this window is open on, when that's Bubble AI's own app on one of the devices. What only
 * someone at that computer may do goes through here: the app asks in a question of its own, so neither
 * the hub nor this page can answer it.
 */
export interface ThisComputer {
  id(): Promise<string | null>;
  /** turning agents back on asks in the app's own window first; answers with whether it's paused now */
  setPaused(paused: boolean): Promise<boolean>;
  /** full access for one agent: for the job its card asked for, until it's turned off, or null for no. Missing from older apps */
  giveFullAccess?(o: { agentId: string; name: string; approvalId?: string | null }): Promise<"job" | "off" | null>;
}

/** That computer, when this window is open on device `nodeId`; else null. */
export function useThisComputer(nodeId: string | undefined): ThisComputer | null {
  const bridge = typeof window === "undefined" ? undefined : (window as { wispDesktop?: { thisDevice?: ThisComputer } }).wispDesktop?.thisDevice;
  const [here, setHere] = useState<string | null>(null);
  useEffect(() => void bridge?.id().then(setHere, () => {}), [bridge]);
  return bridge && nodeId && here === nodeId ? bridge : null;
}
