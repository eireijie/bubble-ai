import { useEffect, useState } from "react";
import type { AppleApp, ConnectSuggestion, Message } from "@bubble-ai/core";
import { api } from "../../api.ts";
import { ConnectCard } from "../../components/ConnectCard.tsx";
import { BubbleSlot } from "./Stage.tsx";

/** The agent's answer to your introduction: what it heard, in a line or two (no links or formatting). */
const plain = (t: string) =>
  t
    .replace(/```[\s\S]*?```/g, "")
    .replace(/[*_`#>]/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The last first-run page: the agent read your introduction and picks the apps that would help
 * (never a Mac's own apps: those were chosen on the Apple apps page). Its reply and its picks show here, each with one tap; the same card
 * stays under its reply in the chat. Waits for the answer, which Bubble AI fills in when the agent
 * can't give one.
 */
export function AppsStep({ name, channelId, after, onApple, onReading, onDone }: { name: string; channelId: string | null; after: string | null; onApple?: (app: AppleApp) => Promise<void>; onReading?: (reading: boolean) => void; onDone: () => void }) {
  const [answer, setAnswer] = useState<{ body: string; apps: ConnectSuggestion[] } | null>(null);
  // while it reads, the bubble wears its working looks
  useEffect(() => onReading?.(!answer && !!channelId), [answer, channelId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onReading?.(false), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!channelId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      const r = await api<{ messages: Message[] }>("GET", `/api/channels/${encodeURIComponent(channelId)}/messages?limit=20`).catch(() => null);
      if (!live) return;
      const sent = r?.messages.findIndex((m) => m.id === after) ?? -1;
      const reply = r?.messages.slice(sent + 1).find((m) => m.author.kind === "agent" && m.parts.some((p) => p.type === "connect"));
      const part = reply?.parts.find((p) => p.type === "connect");
      if (reply && part && part.type === "connect") setAnswer({ body: plain(reply.body), apps: part.apps });
      else timer = setTimeout(look, 1500);
    };
    void look();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [channelId, after]);
  return (
    <div className="flex w-full max-w-[480px] flex-col items-center">
      <BubbleSlot size={60} />
      <h1 className="ob-title mt-3">{answer ? `Apps for ${name}` : `${name} is reading`}</h1>
      <div className="mt-6 w-full">
        {answer ? (
          answer.body && <div className="bubble them max-w-[88%]! text-[14.5px] leading-[1.4]!">{answer.body}</div>
        ) : (
          <div className="bubble them flex h-[38px] items-center gap-1" role="status" aria-label={`${name} is writing`}>
            {[0, 1, 2].map((i) => (
              <span key={i} className="size-1.5 animate-pulse rounded-full bg-muted" style={{ animationDelay: `${i * 0.2}s` }} />
            ))}
          </div>
        )}
      </div>
      {answer && <ConnectCard apps={answer.apps} onApple={onApple} className="mt-4 max-w-none" />}
      <button type="button" onClick={onDone} className={answer ? "ob-primary mt-6 w-full max-w-[260px]" : "ob-quiet mt-6 text-[13px] text-muted!"}>
        {answer ? "Done" : "Skip"}
      </button>
    </div>
  );
}
