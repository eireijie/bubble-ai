/** Where what was pointed at in an agent's computer goes: that agent's chat, where its message box takes it. */
import type { Agent } from "@bubble-ai/core";
import type { PickedThing } from "../../desktop.ts";
import { holdPicks, launchChannel } from "../../desktopLaunch.ts";
import { go } from "../../router.ts";
import type { ComputerInfo } from "../../store.ts";

/**
 * The agent for a computer: the one whose screen is being watched, else the one working on it now,
 * else the first that uses it. Null: none does, and the chat is the lead's.
 */
export function agentFor(c: Pick<ComputerInfo, "agents" | "activity">, agents: Pick<Agent, "id" | "status">[], watched?: string | null, now = Date.now()): string | null {
  const on = agents.filter((a) => c.agents.includes(a.id));
  const working = c.activity && now - Date.parse(c.activity.at) < 30_000 ? c.activity.agentId : null;
  return (on.find((a) => a.id === watched) ?? on.find((a) => a.id === working) ?? on.find((a) => a.status === "busy") ?? on[0])?.id ?? null;
}

/** Hand the picks, and what they had begun to type, to the message box of the chat with that agent and open it. */
export async function askAbout(picks: PickedThing[], agentId: string | null, typed = ""): Promise<void> {
  const channelId = await launchChannel({ agentId, channelId: null });
  if (!channelId) throw new Error("There's no agent to ask yet.");
  holdPicks(channelId, null, picks, typed);
  go({ view: "chat", channelId, threadId: null });
}
