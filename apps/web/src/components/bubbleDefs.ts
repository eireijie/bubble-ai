import type { BubbleShape } from "@bubble-ai/core/src/appearance.ts";

export interface Part {
  /** left, top, width, height in % of the bubble */
  l: number;
  t: number;
  w: number;
  h: number;
  r: string;
  rot?: number;
}
export interface ShapeDef {
  name: string;
  parts: Part[];
}

const P = (l: number, t: number, w: number, h: number, r: string, rot?: number): Part => ({ l, t, w, h, r, rot });

/**
 * The six shapes (board 6, "Bubble shapes, in each agent's Look"; Double and Cluster were taken out
 * 2026-12-17). Each one's visible extent fills the box (round 4, 2026-11-27): a capsule or drop beside a
 * round bubble reads as the same size in the sidebar, a chat header or the shape picker.
 */
export const BUBBLE_DEFS: Record<BubbleShape, ShapeDef> = {
  round: { name: "Round", parts: [P(0, 0, 100, 100, "50%")] },
  squircle: { name: "Squircle", parts: [P(0, 0, 100, 100, "40%")] },
  egg: { name: "Egg", parts: [P(6, 0, 88, 100, "50% 50% 50% 50% / 58% 58% 42% 42%")] },
  // a square turned 45°
  drop: { name: "Drop", parts: [P(9, 17, 82, 82, "50% 0 50% 50%", -45)] },
  blob: { name: "Blob", parts: [P(0, 2, 100, 96, "58% 42% 54% 46% / 46% 58% 42% 54%")] },
  capsule: { name: "Capsule", parts: [P(0, 11, 100, 78, "999px")] },
};

