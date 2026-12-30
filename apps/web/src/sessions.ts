/**
 * Sessions: one agent working on several things at once, each a thread in your chat with it (or a
 * chat or thread elsewhere). The list is the one Working now keeps (working.ts); this is what the
 * chat, the profile and the chat list ask of it.
 */
import { useEffect, useMemo } from "react";
import type { ScreenPick, Session } from "@bubble-ai/core";
import { api } from "./api.ts";
import { go, goReplace, parseRoute } from "./router.ts";
import { useStore } from "./store.ts";
import { holdSessions, useWorking, withStops } from "./working.ts";

/** Still going on: working, waiting on you, paused or waiting its turn. */
export const isGoing = (s: Session) => s.state === "working" || s.state === "waiting" || s.state === "paused" || s.state === "queued";

/** A chat with an agent is unread when it has unread messages, or a session in it does. */
export const chatUnread = (unread: number | undefined, session: boolean) => unread || (session ? 1 : 0);

/** What it's called, without the "@fern" a team chat needs. */
export function sessionTitle(s: Session): string {
  const words = (s.title || s.asked || "").trim();
  const at = `@${s.agentHandle} `;
  return (words.startsWith(at) ? words.slice(at.length) : words) || (s.dm ? "Session" : s.channelName);
}

/** One agent's sessions, apart from the checks it runs on its own: the ones going on (oldest first, so they hold still) and the rest (newest first). */
export function splitAgentSessions(list: Session[], agentId: string): { going: Session[]; done: Session[] } {
  const mine = list.filter((s) => s.agentId === agentId && !s.background);
  return {
    going: mine.filter(isGoing).sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id)),
    done: mine.filter((s) => !isGoing(s)).sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt)),
  };
}

/** Keep the list here while the caller is on screen. Guests have none. */
export function useLiveSessions(on = true) {
  const guest = useStore((s) => s.me?.role === "guest");
  useEffect(() => (on && !guest ? holdSessions() : undefined), [on, guest]);
}

export function useAgentSessions(agentId: string) {
  const guest = useStore((s) => s.me?.role === "guest");
  useLiveSessions();
  useEffect(() => {
    if (!guest) void useWorking.getState().loadAgent(agentId);
  }, [agentId, guest]);
  const list = useWorking((w) => w.sessions);
  const error = useWorking((w) => w.error);
  const stopping = useWorking((w) => w.stopping);
  return useMemo(() => ({ ...splitAgentSessions(withStops(list ?? [], stopping), agentId), loaded: !!list, error }), [list, stopping, agentId, error]);
}

/** Agents with words in a session you haven't opened: their chat shows as unread. */
export function useUnreadAgents(): ReadonlySet<string> {
  useLiveSessions();
  const ids = useWorking((w) => [...new Set((w.sessions ?? []).filter((s) => s.unread).map((s) => s.agentId))].sort().join(" "));
  return useMemo(() => new Set(ids.split(" ").filter(Boolean)), [ids]);
}

/** A chat's session: the one in this thread (null: the main chat). */
export function useSessionAt(agentId: string | undefined, channelId: string, threadId: string | null): Session | undefined {
  const stopping = useWorking((w) => w.stopping);
  const found = useWorking((w) => w.sessions?.find((s) => s.agentId === agentId && s.channelId === channelId && s.threadId === threadId));
  return useMemo(() => (found ? withStops([found], stopping)[0] : undefined), [found, stopping]);
}

/**
 * A new session: the words are its first message and the agent starts on them beside whatever else it's
 * on. A refusal throws the server's own words. When the empty page is still showing, it becomes the
 * session, and Back skips the empty page.
 */
export async function startSession(agentId: string, dm: string, text: string, fileIds: string[] = [], picks?: ScreenPick[]) {
  const made = await api<{ channelId: string; threadId: string; notice?: string }>("POST", `/api/agents/${agentId}/sessions`, { text, ...(fileIds.length ? { fileIds } : {}), ...(picks?.length ? { picks } : {}) });
  void useWorking.getState().loadAgent(agentId);
  const now = parseRoute(location.hash);
  if (now.view === "chat" && now.fresh && now.channelId === dm) goReplace({ view: "chat", channelId: made.channelId, threadId: made.threadId, ...(now.sessions ? { sessions: true } : {}) });
  return made;
}

/** Go to an agent's sessions: your chat with it (made if need be) with the list open. */
export async function openSessions(agentId: string) {
  const existing = useStore.getState().channels.find((c) => c.kind === "dm" && c.name.endsWith(`:${agentId}`));
  const id = existing?.id ?? (await api<{ id: string }>("POST", `/api/dm/${agentId}`)).id;
  if (!existing) await useStore.getState().refreshChannels();
  go({ view: "chat", channelId: id, threadId: null, sessions: true });
}
