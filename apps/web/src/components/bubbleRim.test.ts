/** The rim check is asked for every frame, so it takes shortcuts: here it's held against the plain way of doing it. */
import { describe, expect, it } from "vitest";
import { EYES, eyeOutlines, eyePath, type Pose } from "./bubbleEyes.ts";
import { still } from "./bubbleExpr.ts";
import { CLIPS, blinkAt, clipTurn } from "./bubbleFace.ts";
import { clipPolygon, edgeDist, eyeGap, insidePoly, keepIn, placedEyes, turnAmount, type Pt } from "./bubbleRim.ts";
import type { BubbleShape } from "@bubble-ai/core/src/appearance.ts";

const KNEE = 0.012;
const floorAt = (d: number, g: number) => (d >= g + KNEE ? d : d <= g - KNEE ? g : g + (d - g + KNEE) ** 2 / (4 * KNEE));
/** The nearest place on the outline, side by side, as it's written in a book. */
function nearest(poly: Pt[], x: number, y: number): Pt {
  let best = Infinity, at: Pt = [0, 0];
  poly.forEach(([x1, y1], i) => {
    const [x2, y2] = poly[(i + 1) % poly.length]!, dx = x2 - x1, dy = y2 - y1;
    const k = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1)));
    const p: Pt = [x1 + k * dx, y1 + k * dy], d = Math.hypot(x - p[0], y - p[1]);
    if (d < best) [best, at] = [d, p];
  });
  return at;
}
function plainly(shape: BubbleShape, size: number, pose: Pose, spin: number, blink: number) {
  const poly = keepIn(shape, size, 0), g = eyeGap(size), k = 1 - turnAmount(spin), plain = still("neutral");
  let sx = 0, sy = 0;
  for (let it = 0; k > 0 && it < 24; it++) {
    let most = 0, way: Pt = [0, 0];
    for (const [px, py] of eyeOutlines(shape, pose, 0, "open", false, plain).flatMap((o) => o ?? [])) {
      const x = px + sx, y = py + sy, sign = insidePoly(poly, x, y) ? 1 : -1, d = sign * edgeDist(poly, x, y), at = nearest(poly, x, y);
      const push = floorAt(d, g) - d, l = Math.hypot(x - at[0], y - at[1]) || 1;
      if (push > most) [most, way] = [push, [(sign * (x - at[0])) / l, (sign * (y - at[1])) / l]];
    }
    if (most < 1e-5) break;
    sx += way[0] * most;
    sy += way[1] * most;
  }
  return eyeOutlines(shape, [pose[0] + spin, pose[1], pose[2]], blink, "open", false, plain, turnAmount(spin)).map((o) => o && o.map(([x, y]) => [x + sx * k, y + sy * k] as Pt));
}

describe("the eyes and the rim", () => {
  it("draws every idle turn of every shape just as the plain way does", () => {
    for (const shape of Object.keys(EYES) as BubbleShape[])
      for (const size of [56, 72])
        for (const [name, c] of Object.entries(CLIPS))
          for (let t = 0; t < c.d; t += 0.21) {
            const { pose, spin } = clipTurn(c, t), blink = Math.max(...c.blinks.map((b) => blinkAt((t - b) * 1000)));
            expect([shape, size, name, t, ...placedEyes(shape, size, pose, spin, blink, "open", still("neutral")).map(eyePath)]).toEqual([shape, size, name, t, ...plainly(shape, size, pose, spin, blink).map(eyePath)]);
          }
    // thousands of frames, each drawn both ways: 3 s on a quiet computer, and as long as it takes on a busy one
  }, 120_000);

  it("keeps a clip for each shape and size, and never gives one another's", () => {
    const all = (Object.keys(EYES) as BubbleShape[]).flatMap((s) => [40, 120].map((size) => clipPolygon(s, size)));
    expect(new Set(all).size).toBe(all.length);
    expect(clipPolygon("round", 72)).toBe(clipPolygon("round", 72));
  });
});
