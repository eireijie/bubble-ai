import { useEffect } from "react";
import { api } from "./api.ts";
import { joinText } from "./components/composer/pickText.ts";
import type { AskedFile, HandedPicks, HandedReply, LaunchRequest, PickedThing } from "./desktop.ts";
import { go, href, parseRoute, type Route } from "./router.ts";
import { useStore } from "./store.ts";

/**
 * The desktop app's launcher (the menu bar icon, the desktop bubble, Point and Chat) asks for a chat:
 * an agent's, or one chat; maybe as a call; maybe with files to attach. This opens it with the chat
 * you already have, and hands the files to its composer, which uploads them the usual way.
 */

/** Sent when files wait for a chat's composer; the detail is the chat's id. */
export const COMPOSER_FILES = "wisp:composer-files";

const held = new Map<string, File[]>();

/** Keep files for a chat's composer until it takes them (it may not be on screen yet). */
export function holdFiles(channelId: string, files: File[]) {
  if (!files.length) return;
  held.set(channelId, [...(held.get(channelId) ?? []), ...files]);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(COMPOSER_FILES, { detail: channelId }));
}

/** Whether files wait for this chat's composer (they stay held). */
export const hasHeldFiles = (channelId: string) => !!held.get(channelId)?.length;

/** The files waiting for this chat's composer, once: they're gone after this. */
export function takeHeldFiles(channelId: string): File[] {
  const files = held.get(channelId) ?? [];
  held.delete(channelId);
  return files;
}

/** Sent when things pointed at wait for one of a chat's composers; the detail is the chat's id. */
export const COMPOSER_PICKS = "wisp:composer-picks";

/** Which of a chat's message boxes: a thread's (its id), a new session's, or the chat's own. */
export type BoxId = string | "new" | null;
/** What was pointed at, and what they had begun to type when they were done. */
export interface HeldPicks {
  picks: PickedThing[];
  text: string;
  /** `text` goes on right where the last words that came stopped, maybe inside a word */
  follows?: boolean;
  /** waits for what's said next on the call in that chat, not for its message box */
  said?: boolean;
  /** files attached with them already, when a window hands its message box over */
  files?: HandedPicks["files"];
  /** files that stay on this computer until the message is sent ("Ask Bubble") */
  asked?: AskedFile[];
}
const heldPicks = new Map<string, HeldPicks>();
type Typed = { text?: string; follows?: boolean };
/** Words that came one after the other, as one: straight on when the later ones follow, else with a space. */
const joinTyped = (a: Typed | undefined, b: Typed): { text: string; follows?: boolean } => {
  const text = joinText(a?.text ?? "", b.text ?? "", b.follows);
  return { text, ...(text && (a?.text ? a.follows : b.follows) ? { follows: true } : {}) };
};
const boxKey = (channelId: string, box: BoxId) => JSON.stringify([channelId, box]);

/** Keep what was pointed at for a message box until it takes it (it may not be on screen yet). In memory only: nothing leaves this computer before it's sent. */
export function holdPicks(channelId: string, box: BoxId, picks: PickedThing[], text = "", { follows, said, files, asked }: Pick<HeldPicks, "follows" | "said" | "files" | "asked"> = {}) {
  if (!picks.length && !text && !files?.length && !asked?.length) return;
  const key = boxKey(channelId, box);
  const had = heldPicks.get(key);
  heldPicks.set(key, { picks: [...(had?.picks ?? []), ...picks], ...joinTyped(had, { text, follows }), ...(said && (!had || had.said) ? { said: true } : {}), ...(had?.files || files ? { files: [...(had?.files ?? []), ...(files ?? [])] } : {}), ...(had?.asked || asked ? { asked: [...(had?.asked ?? []), ...(asked ?? [])] } : {}) });
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(COMPOSER_PICKS, { detail: channelId }));
}

/** Whether something pointed at waits for this message box (it stays held). */
export const hasHeldPicks = (channelId: string, box: BoxId = null) => heldPicks.has(boxKey(channelId, box));
/** Whether what waits is for what's said next on that chat's call: its message box leaves it while the call is on. */
export const heldForCall = (channelId: string) => !!heldPicks.get(boxKey(channelId, null))?.said;

/** What waits for this message box, once. A call in the chat takes what waits for the chat's own. */
export function takeHeldPicks(channelId: string, box: BoxId = null): HeldPicks {
  const key = boxKey(channelId, box);
  const held = heldPicks.get(key) ?? { picks: [], text: "" };
  heldPicks.delete(key);
  return held;
}

/** Sent when a reply waits for one of a chat's composers; the detail is the chat's id. */
export const COMPOSER_REPLY = "wisp:composer-reply";

const heldReplies = new Map<string, HandedReply["replyTo"]>();
const replyKey = (channelId: string, threadId: string | null) => JSON.stringify([channelId, threadId]);
const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;

/** Keep the replies Expand handed over for the chat's composers until each takes its own (it may not be on screen yet). */
export function holdReplies(channelId: string, replies: unknown) {
  if (!Array.isArray(replies)) return;
  let held = false;
  for (const r of replies.slice(0, 10) as Partial<HandedReply>[]) {
    const t = r?.replyTo;
    if (!(r?.threadId === null || isText(r?.threadId, 200)) || !t || !isText(t.id, 200) || !t.id || !isText(t.name, 200) || !isText(t.snippet, 500)) continue;
    heldReplies.set(replyKey(channelId, r.threadId ?? null), { id: t.id, name: t.name, snippet: t.snippet });
    held = true;
  }
  if (held && typeof window !== "undefined") window.dispatchEvent(new CustomEvent(COMPOSER_REPLY, { detail: channelId }));
}

/** The reply waiting for this composer (the chat's top, or a thread), once. */
export function takeHeldReply(channelId: string, threadId: string | null): HandedReply["replyTo"] | null {
  const key = replyKey(channelId, threadId);
  const reply = heldReplies.get(key) ?? null;
  heldReplies.delete(key);
  return reply;
}

/** The launcher's bytes as files the composer can upload. */
export function launchFiles(req: Pick<LaunchRequest, "files">): File[] {
  return (req.files ?? []).map((f) => new File([f.data as BlobPart], f.name, { type: f.type }));
}

type State = ReturnType<typeof useStore.getState>;

/** The chat a request means: that chat if it's yours, else the agent's DM (made if there's none yet). No agent named: the lead, else the first. */
export async function launchChannel(req: Pick<LaunchRequest, "agentId" | "channelId">, state: State = useStore.getState()): Promise<string | null> {
  if (req.channelId && state.channels.some((c) => c.id === req.channelId)) return req.channelId;
  const agentId = (req.agentId && state.agents.some((a) => a.id === req.agentId) ? req.agentId : null) ?? state.lead?.lead ?? state.agents[0]?.id ?? null;
  if (!agentId) return null;
  const existing = state.channels.find((c) => c.kind === "dm" && c.name.endsWith(`:${agentId}`));
  if (existing) return existing.id;
  const { id } = await api<{ id: string }>("POST", `/api/dm/${encodeURIComponent(agentId)}`);
  await useStore.getState().refreshChannels();
  return id;
}

type ChatRoute = Extract<Route, { view: "chat" }>;

/** Where in the chat to land: the address Expand sent (its thread, a new session, its message) when it is in this chat, else the chat itself. */
export function launchTarget(req: Pick<LaunchRequest, "route" | "call" | "threadId">, channelId: string): ChatRoute {
  if (req.threadId) return { view: "chat", channelId, threadId: req.threadId === "new" ? null : req.threadId, ...(req.threadId === "new" ? { fresh: true } : {}) };
  const asked = typeof req.route === "string" ? parseRoute(req.route) : null;
  if (asked?.view === "chat" && asked.channelId === channelId)
    return { view: "chat", channelId, threadId: asked.threadId, ...(asked.fresh ? { fresh: true } : {}), ...(asked.messageId ? { messageId: asked.messageId } : {}) };
  return { view: "chat", channelId, threadId: null, ...(req.call ? { call: true } : {}) };
}

/**
 * A request that couldn't open its chat, joined to the next one for the same window: the newer one
 * says where to go, and the earlier one's files (and a call it asked for) come along, so nothing it
 * carried is dropped because another request arrived.
 */
export function mergeLaunch(earlier: LaunchRequest, next: LaunchRequest): LaunchRequest {
  const picks = [...(earlier.picks ?? []), ...(next.picks ?? [])];
  const handed = [...(earlier.handed ?? []), ...(next.handed ?? [])];
  const asked = [...(earlier.asked ?? []), ...(next.asked ?? [])];
  const { follows: _, ...rest } = next;
  return { ...rest, call: earlier.call || next.call, files: [...(earlier.files ?? []), ...(next.files ?? [])], ...(picks.length ? { picks } : {}), ...(asked.length ? { asked } : {}), ...(earlier.text || next.text ? joinTyped(earlier, next) : {}), ...(handed.length ? { handed } : {}) };
}

/** Open what the launcher asked for. Answers with the chat it opened, or null when there's none to open. */
export async function runLaunch(req: LaunchRequest, navigate: (target: ChatRoute) => void = go): Promise<string | null> {
  const channelId = await launchChannel(req);
  if (!channelId) return null;
  holdFiles(channelId, launchFiles(req));
  if (req.picks?.length || req.asked?.length || req.text) {
    const box = req.threadId ?? null;
    holdPicks(channelId, box, req.picks ?? [], req.text, { follows: req.follows, said: req.said, asked: req.asked });
    // the call takes it from there, whatever this window shows
    if (req.said) return channelId;
    // their message box is on screen already, or a call in that chat is (it takes them with what's said
    // next): nothing to open, and nothing to leave
    const here = typeof location === "undefined" ? null : parseRoute(location.hash);
    if (!req.call && here?.view === "chat" && here.channelId === channelId && (here.call || (here.threadId ?? (here.fresh ? "new" : null)) === box)) return channelId;
    // beside an open thread the chat's own box is on screen too, in a window wide enough for both (ChannelView's
    // `lg`): it took them just now, and the thread stays open
    if (!req.call && box === null && here?.view === "chat" && here.channelId === channelId && here.threadId && !hasHeldPicks(channelId) && window.matchMedia?.("(min-width: 1024px)").matches) return channelId;
  }
  // replies picked, and things pointed at but not sent, in that same chat only (an unknown chat opens the agent's instead)
  if (req.replies && channelId === req.channelId) holdReplies(channelId, req.replies);
  if (channelId === req.channelId) for (const box of req.handed ?? []) if (box.threadId === null || typeof box.threadId === "string") holdPicks(channelId, box.threadId, box.picks ?? [], box.text, { files: box.files, asked: box.asked });
  navigate(launchTarget(req, channelId));
  return channelId;
}

/** In the desktop app's main window: open each chat the launcher asks for, once the workspace has loaded. */
export function useDesktopLaunches(ready: boolean) {
  useEffect(() => {
    const launcher = typeof window !== "undefined" ? window.wispDesktop?.launcher : undefined;
    if (!ready || !launcher) return;
    let live = true;
    const take = () =>
      launcher.take().then(
        (req) => live && req && void runLaunch(req).catch(() => {}),
        () => {},
      );
    void take();
    const off = launcher.onPending(() => void take());
    return () => {
      live = false;
      off();
    };
  }, [ready]);
}

/** A message id that is safe to put in an address: plain text, no slash, space or control character. */
const validMessageId = (id: unknown): id is string => typeof id === "string" && id.length > 0 && id.length <= 200 && !/[\/\s\u0000-\u001f\u007f]/.test(id);

/** A compact window's chat, as an address for the main window: the chat, the thread or new session open in it and the message it's on (never a call). */
export const expandRoute = (r: Extract<Route, { view: "chat" }>) =>
  href({ view: "chat", channelId: r.channelId, threadId: r.threadId, ...(r.fresh ? { fresh: true } : {}), ...(validMessageId(r.messageId) ? { messageId: r.messageId } : {}) });
