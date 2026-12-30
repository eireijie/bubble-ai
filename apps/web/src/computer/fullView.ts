/** The full view of an agent's computer: which one is open (one at a time), and the browser's own full screen under it. */
import { create } from "zustand";

export interface FullWanted {
  computerId: string;
  agentId: string | null;
  /** open with this panel */
  panel?: "files";
}

export const useFullView = create<{ open: (FullWanted & { n: number }) | null }>(() => ({ open: null }));
let n = 0;

/** Real full screen, on a computer: right after a click, or the browser says no and the view fills the window. */
const wantsWhole = () => typeof window !== "undefined" && !!window.matchMedia?.("(min-width: 768px) and (pointer: fine)").matches;

export function openFull(what: FullWanted) {
  useFullView.setState({ open: { ...what, n: ++n } });
  if (wantsWhole() && !document.fullscreenElement) void document.documentElement.requestFullscreen?.().catch(() => {});
}

export function closeFull() {
  useFullView.setState({ open: null });
  if (typeof document !== "undefined" && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
}

type KeyboardLock = { keyboard?: { lock?(keys: string[]): Promise<void>; unlock?(): void } };

/** In full screen the browser keeps Escape to itself, unless it's asked for: while you have control it belongs to the computer. */
export function keepEscape(on: boolean) {
  const keyboard = (navigator as KeyboardLock).keyboard;
  if (on) void keyboard?.lock?.(["Escape"]).catch(() => {});
  else keyboard?.unlock?.();
}

/** Its address: opens the computer's page with the full view over it (how another window of the app asks for it). */
export const fullHref = (computerId: string, agentId?: string | null, panel?: "files") => `#/computers/${encodeURIComponent(computerId)}/full/${encodeURIComponent(agentId || "-")}${panel ? `/${panel}` : ""}`;

/** What such an address asks for, or null. */
export function fullAsked(hash: string): FullWanted | null {
  const m = hash.match(/^#\/computers\/([^/?]+)\/full(?:\/([^/?]+))?(?:\/(files))?\/?$/);
  if (!m) return null;
  try {
    const agent = m[2] ? decodeURIComponent(m[2]) : "-";
    return { computerId: decodeURIComponent(m[1]), agentId: agent === "-" ? null : agent, ...(m[3] ? { panel: "files" as const } : {}) };
  } catch {
    return null;
  }
}
