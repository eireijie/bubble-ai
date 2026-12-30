/** Finding the chat to send something to. */
import { api } from "../../../api.ts";
import { go } from "../../../router.ts";
import { useStore } from "../../../store.ts";

/** Your direct chat with an agent, made if it isn't there yet. */
export async function chatFor(agentId: string): Promise<string> {
  const existing = useStore.getState().channels.find((c) => c.kind === "dm" && c.name.endsWith(`:${agentId}`));
  if (existing) return existing.id;
  const { id } = await api<{ id: string }>("POST", `/api/dm/${agentId}`);
  await useStore.getState().refreshChannels();
  return id;
}

export const openChat = (channelId: string) => go({ view: "chat", channelId, threadId: null });
