import { useEffect, useSyncExternalStore } from "react";
import { api } from "./api.ts";
import { useStore } from "./store.ts";

/**
 * How many notes Memory holds and how many came in since it was last opened, for the Profile's
 * Memory tile. The workspace keeps it (useNoteTracker, mounted once in App.tsx) and the tile reads
 * it (useNoteStatus), so it is fetched once however many places show it.
 */
const SEEN_KEY = "bubble.memory.seen-notes";

function readSeen(): number | null {
  try {
    const v = localStorage.getItem(SEEN_KEY);
    return v == null ? null : Number(v);
  } catch {
    return null;
  }
}

let state: { notes: number | null; seen: number | null } = { notes: null, seen: typeof localStorage === "undefined" ? null : readSeen() };
const subs = new Set<() => void>();
const subscribe = (on: () => void) => {
  subs.add(on);
  return () => void subs.delete(on);
};
function set(next: Partial<typeof state>) {
  state = { ...state, ...next };
  subs.forEach((on) => on());
}

/** The notes the first count on this device saw are the baseline; opening Memory catches up. */
export function seenAfter(notes: number, seen: number | null, open: boolean): number {
  return seen == null || open ? notes : seen;
}

/** Keeps the count fresh (again whenever notes change) and marks them seen while Memory is open. */
export function useNoteTracker(guest: boolean, open: boolean): void {
  const version = useStore((s) => s.memoryVersion);
  useEffect(() => {
    if (guest) return;
    let on = true;
    api<unknown[]>("GET", "/api/vault/notes").then((all) => on && set({ notes: all.length }), () => {});
    return () => {
      on = false;
    };
  }, [guest, version]);
  const notes = useSyncExternalStore(subscribe, () => state.notes, () => state.notes);
  useEffect(() => {
    if (notes == null) return;
    const seen = seenAfter(notes, state.seen, open);
    if (seen === state.seen) return;
    set({ seen });
    try {
      localStorage.setItem(SEEN_KEY, String(seen));
    } catch {}
  }, [notes, open]);
}

/** The count (null until it's known) and how many are new since Memory was last opened. */
export function useNoteStatus(): { notes: number | null; fresh: number } {
  const s = useSyncExternalStore(subscribe, () => state, () => state);
  return { notes: s.notes, fresh: s.notes != null && s.seen != null ? Math.max(0, s.notes - s.seen) : 0 };
}
