/**
 * What goes with a message said or typed while an agent shares this Mac: first a few words of what's
 * on it (never holding the message up), then what was pointed at and waited for the chat's own box.
 */
import { MAX_PICKS, type ScreenPick } from "@bubble-ai/core/src/screen.ts";
import { api, carriedWork, uploadFile } from "../api.ts";
import { holdPicks, takeHeldPicks } from "../desktopLaunch.ts";
import { liveBridge } from "./macWork.ts";
import { liveNote } from "./startLive.tsx";

/** The glance may hold a message up this long, and no longer. */
export const GLANCE_WAIT_MS = 500;

/**
 * Asks the Mac app what's on the screen shared with this chat, and tells the hub, before a message
 * goes there. A Mac app that shares nothing with this chat answers nothing; so does a slow or broken
 * one. Commands aren't about the screen.
 */
export async function glanceFirst(channelId: string, body = "", live = liveBridge(), send = api): Promise<void> {
  const work = live && carriedWork();
  if (!live || !work || /^\s*\//.test(body)) return;
  let late = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const glance = (async () => {
    const seen = await live.glance(channelId);
    // a glance that comes after its message would be taken for the next one's
    if (!seen?.text || late) return;
    await send("POST", `/api/work/mac/${work.slice(0, work.indexOf("."))}/glance`, { text: seen.text.slice(0, 4000) });
  })().catch(() => {});
  await Promise.race([glance, new Promise<void>((resolve) => { timer = setTimeout(() => { late = true; resolve(); }, GLANCE_WAIT_MS); })]);
  clearTimeout(timer);
}

/** What was pointed at, uploaded now. Null when there's nothing, or it couldn't go up: then it waits for the next message. */
async function pointedAt(channelId: string, send: typeof api) {
  const held = takeHeldPicks(channelId, null);
  // words typed while pointing, and files, belong in the message box, not in what's said
  if (held.files?.length || held.asked?.length) holdPicks(channelId, null, [], held.text, { files: held.files, asked: held.asked });
  else if (held.text) holdPicks(channelId, null, [], held.text);
  let picks = held.picks.slice(0, MAX_PICKS);
  if (!picks.length) return null;
  // two rounds of pointing can reuse a number, which one message can't carry
  if (new Set(picks.map((p) => p.pick.n)).size < picks.length) picks = picks.map((p, i) => ({ ...p, pick: { ...p.pick, n: i + 1 } }));
  const went: string[] = [];
  const takeBack = () => went.forEach((id) => void send("DELETE", `/api/files/${encodeURIComponent(id)}`).catch(() => {}));
  const back = () => { takeBack(); holdPicks(channelId, null, held.picks, "", { said: held.said }); };
  const up = async (bytes: Uint8Array | undefined, name: string) => {
    if (!bytes) return undefined;
    const { id } = await uploadFile(new File([bytes as BlobPart], `${name}.jpg`, { type: "image/jpeg" }), channelId);
    went.push(id);
    return id;
  };
  const results = await Promise.allSettled(
    picks.map(async ({ pick, image, around }): Promise<ScreenPick> => {
      const name = pick.name.replace(/[^\p{L}\p{N}_-]+/gu, " ").trim().slice(0, 80) || "Pointed at";
      const fileId = await up(image, name);
      const aroundFileId = await up(around, `${name} around`);
      return { ...pick, ...(fileId ? { fileId } : {}), ...(aroundFileId ? { aroundFileId } : {}) };
    }),
  );
  if (results.some((r) => r.status === "rejected")) {
    back();
    liveNote("What you pointed at didn't upload.");
    return null;
  }
  return {
    picks: results.map((r) => (r as PromiseFulfilledResult<ScreenPick>).value),
    back,
    /** they can't go to this agent at all */
    drop: takeBack,
    /** the numbers they went out with, so an agent marking things on this screen marks the right one */
    sent(agentId?: string) {
      window.wispDesktop?.point?.sent?.(picks.map(({ pick: { id, n } }) => ({ id, n })), agentId);
    },
  };
}

/** A message of theirs said on a call, or typed at the bar: the glance, what was pointed at, then the words. */
export async function postSaid(o: { channelId: string; body: string; agentId?: string; voice?: boolean; /** the agent has started on these words already (VoiceCall early) */ early?: string; threadId?: string }, send = api): Promise<unknown> {
  await glanceFirst(o.channelId, o.body, undefined, send);
  const pointed = await pointedAt(o.channelId, send);
  try {
    const posted = await send("POST", `/api/channels/${o.channelId}/messages`, { body: o.body, ...(o.threadId ? { threadId: o.threadId } : {}), ...(o.voice ? { voice: true } : {}), ...(o.early ? { early: o.early } : {}), ...(pointed ? { picks: pointed.picks } : {}) });
    pointed?.sent(o.agentId);
    // the hub's word on it, once: this agent's model isn't on their computer, say
    const notice = (posted as { notice?: unknown } | null)?.notice;
    if (typeof notice === "string") liveNote(notice);
    return posted;
  } catch (e) {
    // it may not go to this agent (their own choice): kept for the next message, it would stop that one too
    if ((e as { status?: number }).status === 403) pointed?.drop();
    else pointed?.back();
    throw e;
  }
}
