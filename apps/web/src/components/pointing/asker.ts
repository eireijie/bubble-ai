/**
 * Asking what's under the pointer, one question at a time. A hover is asked only once the pointer has
 * rested a moment, and only the newest; a click is asked at once and never dropped. A question that
 * takes too long, or fails, answers "nothing".
 */
import type { Inspected } from "@bubble-ai/core";
import type { Point } from "./geometry.ts";

export type Found = Inspected | null;

interface Question {
  at: Point;
  up: number;
  hover: boolean;
  done: ((found: Found) => void)[];
}

export function createAsker(
  ask: (at: Point, up: number) => Promise<Found>,
  onHover: (at: Point, up: number, found: Found) => void,
  { rest = 60, patience = 4000 }: { rest?: number; patience?: number } = {},
) {
  let flying: Question | null = null;
  const clicks: Question[] = [];
  let next: Question | null = null;
  /** the latest answer, good for the same point for a moment (the screen may move on) */
  let last: { at: Point; up: number; found: Found; when: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const same = (q: { at: Point; up: number }, at: Point, up: number) => q.up === up && Math.abs(q.at.x - at.x) <= 2 && Math.abs(q.at.y - at.y) <= 2;
  const fresh = (at: Point, up: number) => (last && same(last, at, up) && Date.now() - last.when < 1000 ? last : null);

  const pump = () => {
    if (flying || stopped) return;
    const q = clicks.shift() ?? next;
    if (!q) return;
    if (q === next) next = null;
    flying = q;
    let settled = false;
    const settle = (found: Found) => {
      if (settled) return;
      settled = true;
      clearTimeout(late);
      flying = null;
      last = { at: q.at, up: q.up, found, when: Date.now() };
      for (const done of q.done) done(found);
      if (q.hover && !stopped) onHover(q.at, q.up, found);
      pump();
    };
    const late = setTimeout(() => settle(null), patience);
    ask(q.at, q.up).then(settle, () => settle(null));
  };

  return {
    /** The pointer is here: ask once it has stayed. */
    hover(at: Point, up: number) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (stopped) return;
        const kept = fresh(at, up);
        if (kept) return onHover(at, up, kept.found);
        if (flying && same(flying, at, up)) return void (flying.hover = true);
        next = { at, up, hover: true, done: [] };
        pump();
      }, rest);
    },
    /** What's at this point, for a click: the answer in hand if it's for here, else a question of its own. */
    answer(at: Point, up: number): Promise<Found> {
      if (stopped) return Promise.resolve(null);
      const kept = fresh(at, up);
      if (kept) return Promise.resolve(kept.found);
      return new Promise((resolve) => {
        const waiting = [flying, ...clicks, next].find((q) => q && same(q, at, up));
        if (waiting) {
          waiting.done.push(resolve);
          if (waiting === next) {
            clicks.push(waiting);
            next = null;
          }
          return;
        }
        clicks.push({ at, up, hover: false, done: [resolve] });
        pump();
      });
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      for (const q of [flying, ...clicks, next]) for (const done of q?.done ?? []) done(null);
      clicks.length = 0;
      next = null;
    },
  };
}
