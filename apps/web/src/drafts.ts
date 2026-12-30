/**
 * Where what's typed and not sent yet is kept, by chat and thread: in this browser, so every window of the
 * app shows the same (ChannelView.tsx reads and writes it for its message boxes).
 */
import { joinText } from "./components/composer/pickText.ts";

export const DRAFTS_KEY = "wisp.drafts";
export const draftKey = (channelId: string, threadId?: string | null) => JSON.stringify([channelId, threadId ?? null]);

/**
 * A message box that holds something pointed at (or a file "Ask Bubble" was chosen for) keeps its draft in its own window and doesn't read storage, so it
 * has to take such words itself. ChannelView.tsx hands in how; when that answers false, they're stored.
 */
let boxTakes: ((key: string, text: string) => boolean) | null = null;
export function takeWords(take: (key: string, text: string) => boolean) {
  boxTakes = take;
}

/**
 * Words typed somewhere else (the bar over a shared screen, a call) that couldn't be sent: they go to the end of
 * that chat's draft, so whichever window shows the chat has them in its message box. False when nothing can be kept.
 */
export function keepWords(channelId: string, text: string): boolean {
  if (!text.trim()) return false;
  const key = draftKey(channelId);
  if (boxTakes?.(key, text)) return true;
  try {
    const all = (JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? "{}") ?? {}) as Record<string, { text?: string } | undefined>;
    all[key] = { files: [], replyTo: null, ...all[key], text: joinText(all[key]?.text ?? "", text) } as { text: string };
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(all));
  } catch {
    return false;
  }
  // other windows hear of it by themselves; this one's boxes don't
  window.dispatchEvent(new StorageEvent("storage", { key: DRAFTS_KEY }));
  return true;
}
