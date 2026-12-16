/*
 * The working look of a bubble (2026-12-15, board "Chat bubbles: smaller, and one avatar only while
 * working"). Pure, in seconds, so it can be tested and ported to the iPhone (BubbleMotion.swift).
 *
 *   pop    180 ms  the active avatar appears under your message: grows from half size, fades in
 *   split  260 ms  the bubble shrinks to 0.4 and fades while three small glass bubbles spread out
 *                  from its middle and bob in a wave (1.05 s round)
 *   form   650 ms  the dots close in and the bubble comes back with happy closed-arc eyes and a
 *                  squash and stretch bounce
 *   merge  250 ms  the same without the joy: the work stopped and no reply came
 */

export type FxKind = "pop" | "split" | "form" | "merge";

/** one of the three dots: centre (x, y) and diameter s as fractions of the bubble's box, and its opacity */
export interface FxDot {
  x: number;
  y: number;
  s: number;
  op: number;
}

export interface Fx {
  /** the glass body's scale about its middle */
  sx: number;
  sy: number;
  /** the body's opacity (the face rides with it) */
  body: number;
  /** the eyes' own opacity on top of that */
  eye: number;
  /** the three dots while they are shown */
  dots: FxDot[] | null;
  /** closed-arc eyes */
  happy: boolean;
}

/** a dot's diameter and the gap between their centres (fractions of the bubble), and one wave round (s) */
export const DOT = { d: 0.26, gap: 0.36, wave: 1.05 } as const;
export const POP_S = 0.18;
export const SPLIT_S = 0.26;
export const FORM_S = 0.65;
export const MERGE_S = 0.25;
/** squash and stretch keyframes of the re-forming: [progress, sx, sy] */
export const KF: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0.45, 0.45],
  [0.3, 1.14, 0.84],
  [0.55, 0.93, 1.08],
  [0.8, 1.03, 0.97],
  [1, 1, 1],
];

const cl = (v: number) => Math.max(0, Math.min(1, v));
const out = (p: number) => 1 - (1 - p) * (1 - p);
const TAU = Math.PI * 2;

/** The three dots at spread `e` (0–1) `q` seconds into their bob; `q` null: still, side by side. */
export function splitDots(e: number, q: number | null): FxDot[] {
  const u = q == null ? 0 : Math.max(0, q - 0.2) / DOT.wave;
  const amp = q == null ? 0 : cl((q - 0.2) / 0.3);
  return [0, 1, 2].map((i) => {
    const w = Math.pow(Math.max(0, Math.cos(TAU * (u - i / 3))), 3) * amp;
    return { x: 0.5 + (i - 1) * DOT.gap * e, y: 0.5 - 0.08 * w, s: DOT.d * (0.5 + 0.5 * e) * (1 + 0.38 * w), op: q == null ? e : e * (0.5 + 0.5 * w) };
  });
}

/** The look at spread `e` (0–1): the body shrinks to 0.4 and fades out as the dots take over. */
export function splitFx(e: number, q: number | null): Fx {
  return { sx: 1 - 0.6 * e, sy: 1 - 0.6 * e, body: 1 - e, eye: cl(1 - 2 * e), dots: e > 0.001 ? splitDots(e, q) : null, happy: false };
}

/** the dots closing in (0–1) as they fade */
function closing(p: number): FxDot[] {
  return [0, 1, 2].map((i) => ({ x: 0.5 + (i - 1) * DOT.gap * (1 - p), y: 0.5, s: DOT.d * (1 - 0.4 * p), op: 1 - p }));
}

/** the squash keyframes `t` (0–1) of the way through */
export function squashAt(t: number): [number, number] {
  let k = 0;
  while (k < KF.length - 2 && t > KF[k + 1][0]) k++;
  const a = KF[k];
  const z = KF[k + 1];
  const g = cl((t - a[0]) / (z[0] - a[0]));
  const sm = g * g * (3 - 2 * g);
  return [a[1] + (z[1] - a[1]) * sm, a[2] + (z[2] - a[2]) * sm];
}

/** What the bubble does `q` seconds into an effect. */
export function fxAt(kind: FxKind, q: number): Fx {
  if (kind === "pop") {
    const e = out(cl(q / POP_S));
    return { sx: 0.5 + 0.5 * e, sy: 0.5 + 0.5 * e, body: e, eye: e, dots: null, happy: false };
  }
  if (kind === "split") return splitFx(out(cl(q / SPLIT_S)), q);
  if (kind === "form") {
    const [sx, sy] = squashAt(cl(q / FORM_S));
    return { sx, sy, body: cl(q / 0.14), eye: cl((q - 0.08) / 0.14), dots: closing(cl(q / 0.18)), happy: true };
  }
  const e = out(cl(q / MERGE_S));
  return { sx: 0.45 + 0.55 * e, sy: 0.45 + 0.55 * e, body: cl(q / 0.14), eye: cl((q - 0.06) / 0.14), dots: closing(cl(q / 0.18)), happy: false };
}

/** a dot's laid-out size (px) in a bubble `size` px across: the loop scales it to the frame's size */
export const dotPx = (size: number) => Math.max(5, size * DOT.d);
