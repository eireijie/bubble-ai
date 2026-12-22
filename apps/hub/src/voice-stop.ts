// Voice calls: stopping what an agent is doing for the person on the call, and telling the agent's
// next run that it was stopped. Most AI apps can't take new words into a run that has started (Codex
// can: sessions.ts), so talking over an agent stops the run and asks again, the same with every app.
import type { Message } from "@bubble-ai/core";
import type { Hub } from "./hub.ts";
import type { Store } from "./store.ts";

/**
 * Cancel the person's own replies from this agent in this chat: at the top of it, and in the threads
 * under the messages the call sent. Background checks, discussions and other people's work go on.
 */
export function stopVoiceWork(hub: Hub, o: { agentId: string; channelId: string; userId: string; messageIds: string[] }): number {
  const rows = hub.store.db
    .prepare("SELECT id, thread_id AS threadId FROM runs WHERE agent_id = ? AND channel_id = ? AND requested_by = ? AND status IN ('queued', 'running') AND kind IS NULL AND discussion_id IS NULL")
    .all(o.agentId, o.channelId, o.userId) as { id: string; threadId: string | null }[];
  const mine = rows.filter((r) => !r.threadId || o.messageIds.includes(r.threadId));
  // newest first, so none of them is dispatched in the gap the one before leaves
  let stopped = 0;
  for (const r of [...mine].reverse()) if (hub.cancelRun(r.id)) stopped++;
  // someone else's reply may have been waiting behind the one just stopped
  for (const threadId of new Set(mine.map((r) => r.threadId))) {
    const next = hub.store.waitingReply(o.agentId, o.channelId, threadId);
    if (next) hub.dispatchRun(next.id);
  }
  return stopped;
}

/** How long before a spoken message a stopped run still counts as the one it was said over. */
const JUST_NOW_MS = 60_000;

/** For a spoken message's prompt: what was stopped just before it was said, or "". */
export function stoppedWorkNote(store: Store, agentId: string, trigger: Message): string {
  const since = new Date(new Date(trigger.createdAt).getTime() - JUST_NOW_MS).toISOString();
  const asked = store.db
    .prepare(
      `SELECT m.body FROM runs r JOIN messages m ON m.id = r.trigger_message_id
       WHERE r.agent_id = ? AND r.channel_id = ? AND r.status = 'cancelled' AND r.kind IS NULL
         AND r.finished_at BETWEEN ? AND ? AND r.trigger_message_id != ? ORDER BY r.created_at`,
    )
    .all(agentId, trigger.channelId, since, trigger.createdAt, trigger.id) as { body: string }[];
  if (!asked.length) return "";
  const list = asked.map((a) => `"${a.body.length > 400 ? `${a.body.slice(0, 400)}…` : a.body}"`).join(" and ");
  return `\n\nThey talked over you, so your work on ${list} was stopped before you answered. What they say now replaces or adds to it: act on the new words, and don't finish the old request first unless they still want it.`;
}
