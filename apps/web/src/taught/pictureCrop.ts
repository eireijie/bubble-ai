import type { PlanStep, Recording, TaughtStep } from "@bubble-ai/core";

/** The recorded step whose picture a plan step shows: the last one it came from that has one. */
export function pictureStep(step: Pick<PlanStep, "from">, recording: Pick<Recording, "steps">): TaughtStep | undefined {
  for (let i = step.from.length - 1; i >= 0; i--) {
    const found = recording.steps.find((s) => s.id === step.from[i]);
    if (found?.imageFileId) return found;
  }
  return undefined;
}

export interface Crop {
  /** the picture's size on screen, and where its top left corner goes in the box */
  width: number;
  height: number;
  left: number;
  top: number;
  /** where the click was, in the box; null: it isn't known */
  mark: { x: number; y: number } | null;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/**
 * What a small picture shows: the part of it round the thing done to (`part`, fractions of the
 * picture), filled into a box, with a little of what's round it. Without a part, the whole picture,
 * fitted inside the box. The mark sits towards the thing's lower right, so it doesn't cover its words;
 * a part that's only a point is marked right there.
 */
export function cropFor(natural: { width: number; height: number }, box: { width: number; height: number }, part?: { x: number; y: number; width: number; height: number }): Crop {
  const { width: W, height: H } = natural;
  if (!part) {
    const s = Math.min(box.width / W, box.height / H);
    return { width: W * s, height: H * s, left: (box.width - W * s) / 2, top: (box.height - H * s) / 2, mark: null };
  }
  const shape = box.width / box.height;
  // wide enough for the thing with a little round it, never so close that nothing round it shows
  let cw = clamp(Math.max(part.width * W * 1.15, part.height * H * 1.15 * shape), W * 0.1, W);
  let ch = cw / shape;
  if (ch > H) [ch, cw] = [H, H * shape];
  const cx = (part.x + part.width / 2) * W;
  const cy = (part.y + part.height / 2) * H;
  const x = clamp(cx - cw / 2, 0, W - cw);
  const y = clamp(cy - ch / 2, 0, H - ch);
  const s = box.width / cw;
  const mark = { x: clamp(((part.x + part.width * 0.82) * W - x) * s, 0, box.width), y: clamp(((part.y + part.height * 0.72) * H - y) * s, 0, box.height) };
  return { width: W * s, height: H * s, left: -x * s, top: -y * s, mark };
}
