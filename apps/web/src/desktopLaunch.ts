import { useEffect } from "react";
import { api } from "./api.ts";
import type { HandedReply, LaunchRequest } from "./desktop.ts";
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

/** Where in the chat to land: the address Expand sent (its thread, its message) when it is in this chat, else the chat itself. */
export function launchTarget(req: Pick<LaunchRequest, "route" | "call">, channelId: string): ChatRoute {
  const asked = typeof req.route === "string" ? parseRoute(req.route) : null;
  if (asked?.view === "chat" && asked.channelId === channelId)
    return { view: "chat", channelId, threadId: asked.threadId, ...(asked.messageId ? { messageId: asked.messageId } : {}) };
  return { view: "chat", channelId, threadId: null, ...(req.call ? { call: true } : {}) };
}

/**
 * A request that couldn't open its chat, joined to the next one for the same window: the newer one
 * says where to go, and the earlier one's files (and a call it asked for) come along, so nothing it
 * carried is dropped because another request arrived.
 */
export function mergeLaunch(earlier: LaunchRequest, next: LaunchRequest): LaunchRequest {
  return { ...next, call: earlier.call || next.call, files: [...(earlier.files ?? []), ...(next.files ?? [])] };
}

/** Open what the launcher asked for. Answers with the chat it opened, or null when there's none to open. */
export async function runLaunch(req: LaunchRequest, navigate: (target: ChatRoute) => void = go): Promise<string | null> {
  const channelId = await launchChannel(req);
  if (!channelId) return null;
  holdFiles(channelId, launchFiles(req));
  // replies picked in that same chat only (an unknown chat opens the agent's instead)
  if (req.replies && channelId === req.channelId) holdReplies(channelId, req.replies);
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

/** A compact window's chat, as an address for the main window: the chat, the thread open in it and the message it's on (never a call). */
export const expandRoute = (r: Extract<Route, { view: "chat" }>) =>
  href({ view: "chat", channelId: r.channelId, threadId: r.threadId, ...(validMessageId(r.messageId) ? { messageId: r.messageId } : {}) });
