/**
 * What agents have drawn on their computers' screens (core computer-marks.ts), as this page has it. Kept by
 * computer and screen, so a view can only ever read its own. It hears them from the hub as they change and asks
 * once when a view's picture comes up. A mark that goes here (what was under it changed, or Clear marks) goes at
 * once, is told to the hub once, and isn't drawn again whatever is still on its way.
 */
import { useSyncExternalStore } from "react";
import { create } from "zustand";
import type { ComputerMarks } from "@bubble-ai/core";
import { api } from "../api.ts";

/** One screen: a computer's, or on a computer with a screen for each agent, that agent's. */
export const screenKey = (computerId: string, screen: string | null | undefined) => `${computerId}\n${screen ?? ""}`;

export const useMarks = create<{ sets: Record<string, ComputerMarks> }>(() => ({ sets: {} }));
/** What's drawn on one screen now (the key from screenKey). */
export const useMarksOn = (key: string) => {
  const now = () => useMarks.getState().sets[key];
  return useSyncExternalStore(useMarks.subscribe, now, now);
};

/** how often each screen has been told something: an answer asked for before that is old news */
const told = new Map<string, number>();
/** marks taken down here, as set/mark */
const gone = new Set<string>();
/** what was under each mark when it was first seen, so every view of it compares with the same (MarksLayer) */
export const bases = new Map<string, Uint8Array>();

function keep(key: string, set: ComputerMarks | null) {
  const marks = set?.marks.filter((m) => !gone.has(`${set.id}/${m.id}`)) ?? [];
  useMarks.setState((s) => {
    const had = s.sets[key];
    if (had && had.id !== set?.id) for (const k of bases.keys()) if (k.startsWith(`${had.id}/`)) bases.delete(k);
    if (set && marks.length) return { sets: { ...s.sets, [key]: { ...set, marks } } };
    if (!had) return s;
    const { [key]: _, ...sets } = s.sets;
    return { sets };
  });
}

/** A set as it may be kept for a screen: only one that says it's that screen's. */
const ofScreen = (set: ComputerMarks | null | undefined, computerId: string, screen: string | null) => !set || (set.computerId === computerId && set.screen === screen);

export function marksHeard(e: { computerId: string; screen: string | null; marks: ComputerMarks | null }) {
  const key = screenKey(e.computerId, e.screen);
  told.set(key, (told.get(key) ?? 0) + 1);
  if (ofScreen(e.marks, e.computerId, e.screen)) keep(key, e.marks);
}

/** What's drawn on a screen now, for a view that has just come up or come back. */
export async function askMarks(computerId: string, screen: string | null): Promise<void> {
  const key = screenKey(computerId, screen);
  const before = told.get(key);
  try {
    const { marks } = await api<{ marks: ComputerMarks | null }>("GET", `/api/computers/${computerId}/marks${screen ? `?agent=${encodeURIComponent(screen)}` : ""}`);
    if (told.get(key) === before && ofScreen(marks, computerId, screen)) keep(key, marks ?? null);
  } catch {
    // an older hub has no marks, and a dropped connection asks again when it's back
  }
}

/** Takes marks of one set down, for everyone watching; `ids` left out: all of them. */
export function takeDown(computerId: string, screen: string | null, setId: string, ids?: string[]) {
  const key = screenKey(computerId, screen);
  const set = useMarks.getState().sets[key];
  if (set?.id !== setId) return;
  const going = set.marks.map((m) => m.id).filter((id) => !ids || ids.includes(id));
  if (!going.length) return;
  for (const id of going) gone.add(`${setId}/${id}`);
  keep(key, set);
  void api("POST", `/api/computers/${computerId}/marks/clear`, { set: setId, ...(ids ? { marks: going } : {}), ...(screen ? { agent: screen } : {}) }).catch(() => {});
}
