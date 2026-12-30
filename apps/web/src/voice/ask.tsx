import { useEffect, useState, type ReactNode } from "react";
import type { Approval } from "@bubble-ai/core";
import { api } from "../api.ts";
import { href } from "../router.ts";
import { useWindowVisible } from "../seen.ts";
import { useStore } from "../store.ts";
import { askIsSpoken, hideAsk, ofThisCall, showAsk, useLive } from "./live.ts";
import { cx } from "../components/ui.tsx";

/**
 * What this agent is waiting for you to answer in this chat, the newest. On a `call`, the question it read out last
 * comes first, then the others of this call, then what its other jobs ask. Guests answer nothing.
 */
export function askFrom(approvals: Record<string, Approval>, agentId: string, channelId: string, role: string | undefined, call?: Pick<ReturnType<typeof useLive.getState>, "read" | "talkedPast" | "roots">): Approval | null {
  if (role === "guest") return null;
  const first = (a: Approval) => (!call || !ofThisCall(a.threadId, call) ? 0 : call.read?.id === a.id && !call.talkedPast.includes(a.id) ? 2 : 1);
  return (
    Object.values(approvals)
      .filter((a) => a.status === "pending" && a.agentId === agentId && a.channelId === channelId)
      .sort((a, b) => first(b) - first(a) || b.createdAt.localeCompare(a.createdAt))[0] ?? null
  );
}

/**
 * Can it be answered with a plain yes or no, here or out loud? The ones with a draft to read first,
 * a sign-in, or a bigger choice open their own card in the chat instead.
 */
export const plainAsk = (a: Approval): boolean => !a.login && !a.storage && !a.apple && !a.device && !a.mods && !a.move && !a.mod && !a.flow && !a.fullAccess && !a.taught && !a.report;

/** Answer it. The list changes at once, and goes back if the answer didn't arrive. */
export async function answerAsk(a: Approval, approve: boolean): Promise<void> {
  const put = (next: Approval) => useStore.setState((s) => ({ approvals: { ...s.approvals, [a.id]: next } }));
  put({ ...a, status: approve ? "approved" : "denied" });
  try {
    put(await api<Approval>("POST", `/api/approvals/${a.id}/decide`, { approve }));
  } catch (e) {
    put(a);
    throw e;
  }
}

/** The pill at the bottom while it waits for you: "Place the order? Say yes, or Allow, Not now". */
export function AskPill({ ask, onAnswered, className }: { ask: Approval; onAnswered(): void; className?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const plain = plainAsk(ask);
  // another job's question is never read out here, so a "yes" on the call can't be for it: only its buttons are
  const ours = useLive((l) => ofThisCall(ask.threadId, l));
  // the strip over the Mac's screen shows it too, when this window is out of the way
  const strip = useLive((l) => l.mac.state === "on" || (l.sharing?.agentId === ask.agentId && l.sharing.channelId === ask.channelId));
  const seen = useWindowVisible() || strip;
  useEffect(() => { setBusy(false); setError(""); }, [ask.id]);
  useEffect(() => {
    showAsk(ask.id, ask.createdAt, plain && ours, seen);
    return () => hideAsk(ask.id);
  }, [ask.id, ask.createdAt, plain, ours, seen]);
  // "say yes" only while it's listening and a yes still counts
  const spoken = useLive((l) => askIsSpoken(l, ask.id));
  const missed = useLive((l) => l.missed === ask.id);
  const answer = async (approve: boolean) => {
    setBusy(true); setError("");
    // what comes of another job's isn't said here, so the call doesn't wait for it
    try { await answerAsk(ask, approve); if (ours) onAnswered(); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return (
    <Pill label={ask.summary} className={className}>
      <span className="flex min-w-0 flex-col max-md:basis-full max-md:pr-2 max-md:pt-1">
        <span className="line-clamp-3 text-[14px] font-medium">{ask.summary}</span>
        {error && <span role="alert" className="text-[12px] text-bad">{error}</span>}
      </span>
      {plain ? (
        <>
          {spoken && <span className="shrink-0 text-[13px] text-muted max-md:mr-auto">{missed ? "Say it again, or" : "Say yes, or"}</span>}
          <button type="button" disabled={busy} onClick={() => void answer(true)} className="h-[34px] shrink-0 rounded-full max-md:h-11 max-md:px-5 bg-ink px-3.5 text-[14px] font-medium text-app disabled:opacity-50">Allow</button>
          <button type="button" disabled={busy} onClick={() => void answer(false)} className="h-[34px] shrink-0 rounded-full max-md:h-11 max-md:px-5 border border-line2 px-3.5 text-[14px] font-medium disabled:opacity-50">Not now</button>
        </>
      ) : (
        <a href={href({ view: "chat", channelId: ask.channelId, threadId: ask.threadId })} className="inline-flex h-[34px] max-md:h-11 shrink-0 items-center rounded-full bg-ink px-3.5 text-[14px] font-medium text-app">Open</a>
      )}
    </Pill>
  );
}

/** The dark rounded strip the question sits in. */
export function Pill({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <div role="group" aria-label={label} className={cx("flex min-h-[50px] w-fit max-w-full items-center gap-2.5 rounded-[26px] max-md:flex-wrap border border-line2 bg-float py-[7px] pl-[18px] pr-[7px] shadow-float", className)}>{children}</div>;
}
