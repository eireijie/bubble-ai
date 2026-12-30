import { useSyncExternalStore } from "react";

/** "4:12", "1:02:09". */
export function ran(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  return h ? `${h}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

// one clock for every counter; only the counters re-render as it ticks
const tickers = new Set<() => void>();
let ticking: ReturnType<typeof setInterval> | undefined;
const onTick = (on: () => void) => {
  tickers.add(on);
  ticking ??= setInterval(() => tickers.forEach((t) => t()), 1000);
  return () => {
    tickers.delete(on);
    if (!tickers.size) {
      clearInterval(ticking);
      ticking = undefined;
    }
  };
};
const nowSecond = () => Math.floor(Date.now() / 1000) * 1000;

export function Elapsed({ since }: { since: string }) {
  const at = useSyncExternalStore(onTick, nowSecond, nowSecond);
  return <span className="shrink-0 text-[13px] text-faint tabular-nums">{ran(at - Date.parse(since))}</span>;
}
