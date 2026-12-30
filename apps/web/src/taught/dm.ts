import { api } from "../api.ts";
import { go } from "../router.ts";
import { useStore } from "../store.ts";

/** This person's own chat with the agent, made if it isn't there yet (openDm.ts's rule, without going there). */
export async function dmWith(agentId: string): Promise<string> {
  const found = useStore.getState().channels.find((c) => c.kind === "dm" && c.name.endsWith(`:${agentId}`));
  if (found) return found.id;
  const { id } = await api<{ id: string }>("POST", `/api/dm/${agentId}`);
  await useStore.getState().refreshChannels();
  return id;
}

/** Where a task's work is: the session it was asked in, else their chat with the agent. */
export async function openTaskChat(agentId: string, chat: { channelId: string; threadId?: string | null } | null) {
  go({ view: "chat", channelId: chat?.channelId ?? (await dmWith(agentId)), threadId: chat?.threadId ?? null });
}
