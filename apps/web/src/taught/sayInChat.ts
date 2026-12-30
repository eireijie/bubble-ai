import { api } from "../api.ts";

/**
 * A sentence sent as the person's own message, the way the chat's message box sends one (ChannelView's
 * composer): the hub only starts a try on their Mac from what they sent themselves. A live session's
 * key goes with it when the app has one to give (`work`, on newer live sessions).
 */
export async function sayInChat(channelId: string, text: string, deps = { api, live: () => (typeof window === "undefined" ? undefined : window.wispDesktop?.live) }): Promise<void> {
  const now = await deps.live()?.state().catch(() => null);
  const work = now?.channelId === channelId ? (now as { work?: string }).work : undefined;
  await deps.api("POST", `/api/channels/${channelId}/messages`, { body: text, threadId: null, fileIds: [] }, work ? { headers: { "x-bubble-work": work } } : undefined);
}
