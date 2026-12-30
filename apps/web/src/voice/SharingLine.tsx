/**
 * A small chat's own word on the sharing that's on with this chat: what its agent sees, and where it works.
 * The bar says so too, but it may be on another screen; someone who paused there and types here should see why
 * the answer knows nothing of their screen.
 */
import { useEffect, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { liveBridge, type LiveNow } from "./macWork.ts";

/** In a few words: "Sees Numbers", "Paused, so it can't see your screen". */
export function sharingWords(s: LiveNow): string {
  if (s.mode === "own") return "On its own computer";
  if (s.paused) return "Paused, so it can't see your screen";
  if (s.surface.kind === "none") return "Can't see your screen right now";
  const sees = `Sees ${s.surface.kind === "window" ? s.surface.app : "your screen"}`;
  return s.mode === "together" ? `${sees} and works on this Mac` : sees;
}

/** The sharing that's on, as the Mac app tells every chat window of ours; null when there's none. */
function useSharingNow(): LiveNow | null {
  const [now, setNow] = useState<LiveNow | null>(null);
  useEffect(() => {
    const live = liveBridge();
    if (!live) return;
    let heard = false, stopped = false;
    const off = live.onState((s) => { heard = true; setNow(s); });
    void live.state().then((s) => { if (!heard && !stopped) setNow(s); }, () => {});
    return () => { stopped = true; off(); };
  }, []);
  return now;
}

export function SharingLine({ channelId }: { channelId: string }) {
  const now = useSharingNow();
  if (now?.channelId !== channelId) return null;
  const sees = now.mode !== "own" && !now.paused && now.surface.kind !== "none";
  const Icon = sees ? Eye : EyeOff;
  return (
    <div className="compact-sees" role="status">
      <Icon size={13} strokeWidth={1.8} aria-hidden />
      <span>{sharingWords(now)}</span>
    </div>
  );
}
