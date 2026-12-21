/*
 * The pop of the active avatar (2026-12-15, board "Chat bubbles: smaller, and one avatar only while working"): under your
 * message it grows from half size and fades in over 180 ms. The working looks themselves are bubbleLooks.ts (2026-12-20).
 */

export const POP_S = 0.18;

const cl = (v: number) => Math.max(0, Math.min(1, v));
const out = (p: number) => 1 - (1 - p) * (1 - p);

/** the pop `q` seconds in: the body's scale and opacity */
export function pop(q: number): { s: number; op: number } {
  const e = out(cl(q / POP_S));
  return { s: 0.5 + 0.5 * e, op: e };
}

/** a small glass dot's laid-out size (px) in a bubble `size` px across: the loop scales it to the frame's size */
export const dotPx = (size: number) => Math.max(5, size * 0.26);
