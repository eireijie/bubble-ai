// Stopping what an agent is doing for someone, by talking over it on a call or by writing "stop" in the
// chat, and telling the agent's next run that it was stopped. Most AI apps can't take new words into a run that has started (Codex
// can: sessions.ts), so talking over an agent stops the run and asks again, the same with every app.
import type { Message } from "@bubble-ai/core";
import { isVoiceMessage, type Hub } from "./hub.ts";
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

const SOFT = "actually|wait|ok|okay|hey|no|nah|oh|sorry|please|hang on";
const STOP = "stop(?: (?:that|it|this|now|please|there|right there|working|everything))*|cancel(?: (?:that|it|this))?|never ?mind(?: (?:that|it))?|forget (?:that|it)|scrap (?:that|it)|abort|hold on|hold it|enough";
/** "Stop", "Actually stop. Just tell me…", "Never mind, do Harbour instead": the words are a stop on their own. "Stop sending me the digest" isn't. */
const STOPS = new RegExp(`^(?:@[\\w.-]+\\s+)?(?:(?:${SOFT})[\\s,.!…]+)*(?:${STOP})\\s*(?:$|[.,;:!?\\n—–]|- )`, "i");
export const saysStop = (text: string) => STOPS.test(text.trim());

/** A person wrote "stop" while the agent was still on something they asked for in this chat (or thread): that ends now. */
export function stopTypedWork(hub: Hub, msg: Message, o: { agentId: string; threadId: string | null }): number {
  if (msg.author.kind !== "user" || msg.author.id === "system" || !saysStop(msg.body)) return 0;
  const rows = hub.store.db
    .prepare("SELECT id FROM runs WHERE agent_id = ? AND channel_id = ? AND thread_id IS ? AND requested_by = ? AND status = 'running' AND kind IS NULL AND discussion_id IS NULL")
    .all(o.agentId, msg.channelId, o.threadId, msg.author.id) as { id: string }[];
  return rows.filter((r) => hub.cancelRun(r.id)).length;
}

/** How long before a spoken message a stopped run still counts as the one it was said over. */
const JUST_NOW_MS = 60_000;

/** For the prompt: what was stopped just before this was said, or by its writing "stop"; or "". */
export function stoppedWorkNote(store: Store, agentId: string, trigger: Message): string {
  const at = new Date(trigger.createdAt).getTime();
  const since = new Date(at - JUST_NOW_MS).toISOString();
  // written, the message itself did the stopping, a moment after it was saved
  const until = isVoiceMessage(trigger) ? trigger.createdAt : new Date(at + 5000).toISOString();
  const asked = store.db
    .prepare(
      `SELECT m.body FROM runs r JOIN messages m ON m.id = r.trigger_message_id
       WHERE r.agent_id = ? AND r.channel_id = ? AND r.status = 'cancelled' AND r.kind IS NULL
         AND r.finished_at BETWEEN ? AND ? AND r.trigger_message_id != ? ORDER BY r.created_at`,
    )
    .all(agentId, trigger.channelId, since, until, trigger.id) as { body: string }[];
  if (!asked.length) return "";
  const list = asked.map((a) => `"${a.body.length > 400 ? `${a.body.slice(0, 400)}…` : a.body}"`).join(" and ");
  const overIt = isVoiceMessage(trigger) && !saysStop(trigger.body);
  // talking over an agent stops it whatever was said, so a passing question mustn't cost them the work
  const then = overIt
    ? "If what they say now is only a question or a remark, answer it, then carry on with the stopped work from where it was, without doing again what's done. If it changes or replaces that work, do that instead."
    : "What they say now replaces or adds to it: act on the new words, and don't finish the old request first unless they still want it.";
  return `\n\n${isVoiceMessage(trigger) ? "They talked over you" : "They told you to stop"}, so your work on ${list} was stopped before you answered. ${then}`;
}
