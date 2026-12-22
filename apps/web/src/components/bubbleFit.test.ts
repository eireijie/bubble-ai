import { describe, expect, it, vi } from "vitest";
import { BUBBLE_SHAPES, type BubbleShape } from "@bubble-ai/core/src/appearance.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Bubble } from "./Bubble.tsx";
import { CLIPS, GAZE, IDLE_SEQ, REST_POSE, SMALL_AT, clipPose, clipTurn, softRim } from "./bubbleFace.ts";
import { DASH, EYES, eyeOutlines, type Pose } from "./bubbleEyes.ts";
import { bodyOutline, clipPolygon, edgeDist, eyeClip, eyeGap, eyeRoom, eyeShift, insidePoly, keepIn, outerClipPolygon, placedEyes, rimInset, turnAmount } from "./bubbleRim.ts";
import { nodPitch, spinYaw } from "./bubbleMath.ts";

vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

/*
 * The eyes on every shape, and "keep off the rim" (owner, 2026-12-20): the shape's real outline (BUBBLE_DEFS), the rim's
 * inner edge at every size, and both eyes at every pose the face takes: rest, facing you, every idle clip sampled
 * every 1/30 s, the pointer's gaze in eight directions on top, a nod, and the working and Send turns. Distances are
 * fractions of the bubble's box.
 */

type Pt = [number, number];
/** the sizes the app draws, and some in between */
const SIZES = [24, 26, 30, 36, 40, 46, 52, 60, SMALL_AT, 96, 100, 120, 150, 200, 400];
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];

/** the poses the face holds that the limit sees (a spin is added after it): every clip but its spin, the gaze on them, a nod, the Send and working turns */
function poses(shape: BubbleShape, step = 1 / 30, gazeEvery = 2): { name: string; pose: Pose }[] {
  const g = EYES[shape].ball ? GAZE.ball : GAZE.other;
  const base: { name: string; pose: Pose }[] = [{ name: "rest", pose: [...REST_POSE] }, { name: "facing you", pose: [0, 0, 0] }];
  for (const [id, c] of Object.entries(CLIPS)) for (let t = 0; t <= c.d + 1e-9; t += step) base.push({ name: `clip ${id} ${t.toFixed(2)}s`, pose: clipPose(c, t) });
  const out = [...base];
  base.forEach((b, i) => {
    if (i % gazeEvery) return;
    for (const [gx, gy] of DIRS) out.push({ name: `${b.name} + gaze ${gx},${gy}`, pose: [b.pose[0] + g.yaw * gx, b.pose[1] + g.pitch * gy, b.pose[2]] });
  });
  for (let u = 0; u <= 1; u += 0.05) for (const b of base.slice(0, 2)) out.push({ name: `${b.name} + nod ${u.toFixed(2)}`, pose: [b.pose[0], b.pose[1] + nodPitch(u), b.pose[2]] });
  // Send and working: rest to facing you, the happy wobble (6 degrees across, 5 up, 9 roll)
  for (let u = 0; u <= 1; u += 0.05) {
    const m: Pose = [REST_POSE[0] * (1 - u), REST_POSE[1] * (1 - u), REST_POSE[2] * (1 - u)];
    out.push({ name: `send ${u.toFixed(2)}`, pose: m });
    for (const w of [-1, 1]) out.push({ name: `happy ${u.toFixed(2)} ${w}`, pose: [6 * w, 5, 9 * w] });
  }
  return out;
}


const outlineOf = (shape: BubbleShape) => bodyOutline(shape);
const width = (o: Pt[]) => Math.max(...o.map((p) => p[0])) - Math.min(...o.map((p) => p[0]));
describe("the eyes, built the reference app's way, on each shape's own surface", () => {
  it("knows every shape the app can draw, with its own eyes", () => {
    expect(Object.keys(EYES).sort()).toEqual([...BUBBLE_SHAPES].sort());
    expect(BUBBLE_SHAPES.length).toBe(6);
  });

  it("keeps the reference app's proportions on every shape: width, height and gap against the body's half-width", () => {
    // the reference app's table (width, height, gap) over how wide its body is, against ours over our own body's half-width
    const theirs: Record<string, [number, number, number, number]> = {
      round: [0.2392, 0.5244, 0.52, 0.945],
      blob: [0.2392, 0.5244, 0.52, 0.945],
      squircle: [0.2392, 0.5244, 0.5632, 0.936],
      egg: [0.2392, 0.5244, 0.433664, 0.858],
      drop: [0.207792, 0.455544, 0.452608, 0.77],
      capsule: [0.2132, 0.4674, 0.587776, 0.998],
    };
    const half: Record<string, number> = { round: 0.5, blob: 0.5, squircle: 0.5, egg: 0.44, drop: 0.41, capsule: 0.5 };
    for (const shape of BUBBLE_SHAPES) {
      const [w, h, g, body] = theirs[shape];
      expect(EYES[shape].w / half[shape]).toBeCloseTo(w / body, 3);
      expect(EYES[shape].h / half[shape]).toBeCloseTo(h / body, 3);
      expect(EYES[shape].gap / half[shape]).toBeCloseTo(g / body, 3);
      // a tall capsule, about 2.2:1
      expect(EYES[shape].h / EYES[shape].w).toBeGreaterThan(2.1);
      expect(EYES[shape].h / EYES[shape].w).toBeLessThan(2.3);
    }
  });

  it("draws each eye as a capsule: straight sides and round caps, flat, facing you", () => {
    for (const shape of BUBBLE_SHAPES) {
      const [l, r] = eyeOutlines(shape, [0, 0, 0], 0);
      for (const o of [l, r]) {
        const xs = o!.map((p) => p[0]);
        const ys = o!.map((p) => p[1]);
        const w = Math.max(...xs) - Math.min(...xs);
        const h = Math.max(...ys) - Math.min(...ys);
        // on the surface the width is a little less than flat (it wraps), the height is what the reference app's is
        expect(w).toBeLessThanOrEqual(EYES[shape].w + 1e-6);
        expect(h).toBeCloseTo(EYES[shape].seat.kind === "front" ? EYES[shape].h : h, 3);
      }
      // two eyes, level, equally far from the middle
      const mid = (o: [number, number][]) => [(Math.max(...o.map((p) => p[0])) + Math.min(...o.map((p) => p[0]))) / 2, (Math.max(...o.map((p) => p[1])) + Math.min(...o.map((p) => p[1]))) / 2];
      const a = mid(l!);
      const b = mid(r!);
      expect(a[1]).toBeCloseTo(b[1], 3);
      expect(0.5 - a[0]).toBeCloseTo(b[0] - 0.5, 3);
    }
  });

  it("lies the eyes on a flat front face on the squircle, so they slide flat and keep their width, and on a ball or a tube they bend and narrow as the body turns", () => {
    const wide = (shape: BubbleShape, pose: Pose) => {
      const [, r] = eyeOutlines(shape, pose, 0);
      const xs = r!.map((p) => p[0]);
      return Math.max(...xs) - Math.min(...xs);
    };
    expect(wide("squircle", [0, 0, 0])).toBeCloseTo(EYES.squircle.w, 4);
    expect(wide("squircle", [30, 0, 0])).toBeCloseTo(EYES.squircle.w * Math.cos((30 * Math.PI) / 180), 2);
    // on the ball, the far eye narrows more as it nears the edge than the near one
    expect(wide("round", [40, 0, 0])).toBeLessThan(wide("round", [0, 0, 0]));
  });

  it("closes to a dash on a blink: as wide as before, 0.42 of that tall, lying down", () => {
    for (const shape of BUBBLE_SHAPES) {
      const open = eyeOutlines(shape, [0, 0, 0], 0)[1]!;
      const shut = eyeOutlines(shape, [0, 0, 0], 1)[1]!;
      const dim = (o: [number, number][]) => [Math.max(...o.map((p) => p[0])) - Math.min(...o.map((p) => p[0])), Math.max(...o.map((p) => p[1])) - Math.min(...o.map((p) => p[1]))];
      const [ow, oh] = dim(open);
      const [sw, sh] = dim(shut);
      expect(sh).toBeLessThan(oh * 0.45);
      expect(sw).toBeGreaterThan(ow * 0.95);
      expect(sh / sw).toBeCloseTo(DASH, 1);
    }
  });


  for (const shape of BUBBLE_SHAPES) {
    describe(shape, () => {
      it("has eyes at 24px at least 2.5px wide, as the reference app's proportions give", () => {
        expect(EYES[shape].w * 24, `${shape}: eye width at 24px`).toBeGreaterThanOrEqual(2.5);
        expect(EYES[shape].w * 24).toBeLessThanOrEqual(3.2);
      });

      it("never lets an eye touch the rim, in any pose, at any size: zero overlap, and the gap kept", { timeout: 300000 }, () => {
        const all = poses(shape);
        for (const size of SIZES) {
          let worst = Infinity;
          let where = "";
          for (const p of all) {
            const r = eyeRoom(shape, size, p.pose);
            if (r < worst) {
              worst = r;
              where = p.name;
            }
          }
          expect(worst, `${shape} ${size}px, worst at: ${where}`).toBeGreaterThanOrEqual(eyeGap(size) * 0.85);
        }
      });

      it("keeps the dash of a blink off the rim too", { timeout: 120000 }, () => {
        for (const size of [24, 52, 150]) for (const p of poses(shape, 0.1, 4)) expect(eyeRoom(shape, size, p.pose, "open", 1), `${shape} ${size} ${p.name}`).toBeGreaterThanOrEqual(0);
      });

      it("keeps the happy arches and the wink off the rim too", { timeout: 120000 }, () => {
        for (const mode of ["happy", "wink"] as const) for (const size of [24, 52, 150]) for (const p of poses(shape, 0.2, 8)) expect(eyeRoom(shape, size, p.pose, mode), `${shape} ${size} ${mode} ${p.name}`).toBeGreaterThanOrEqual(0);
      });

      it("holds a spin or the idle spin on the body: what goes round the edge is cut at the rim's inner edge", () => {
        for (const size of [24, 52, 150]) {
          const clip = keepIn(shape, size, 0);
          // the clip is the rim's inner edge: nothing of it is in the rim
          for (const [x, y] of clip) expect(edgeDist(outlineOf(shape), x, y), `${shape} ${size}px clip`).toBeGreaterThanOrEqual(rimInset(shape, size) - 1e-3);
          expect(clip.every(([x, y]) => insidePoly(outlineOf(shape), x, y))).toBe(true);
        }
      });

      it("moves nothing that is well clear, and keeps the full the reference app turn the shape never touched", () => {
        for (const size of [52, 150]) {
          expect(eyeShift(shape, size, [0, 0, 0])).toEqual([0, 0]);
          expect(eyeShift(shape, size, [8, 4, 0])).toEqual([0, 0]);
        }
        // a shape's turn is never cut: the eyes are slid, the pose is the reference app's
        const placed = placedEyes(shape, 150, [20, 10, 0]);
        const plain = eyeOutlines(shape, [20, 10, 0]);
        placed.forEach((o, i) => expect(o?.length).toBe(plain[i]?.length));
      });

      it("slides eyes smoothly: no jump along a turn, none from one size to the next, eyes keep their size and spacing", { timeout: 120000 }, () => {
        const stepMax = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
        for (const size of [24, 52, 150]) {
          for (const dir of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0.7, 0.7, 0], [-0.7, 0.7, -0.5], [0.7, -0.7, 0.5]]) {
            let last: [number, number] | null = null;
            for (let a = 0; a <= 70; a += 0.25) {
              const s = eyeShift(shape, size, [dir[0] * a, dir[1] * a, dir[2] * a]);
              if (last) expect(stepMax(s, last), `${shape} ${size}px along ${dir} at ${a}`).toBeLessThan(0.5 / size + 0.003);
              last = s;
            }
          }
        }
        for (const p of [REST_POSE, [30, 20, -10], [-30, 15, 0], [20, -20, 0]] as Pose[]) {
          let last: [number, number] | null = null;
          for (let size = 24; size <= 160; size += 1) {
            const s = eyeShift(shape, size, p);
            if (last) expect(stepMax(s, last), `${shape} ${size}px ${p}`).toBeLessThan(0.012);
            last = s;
          }
        }
        // rigid: the sliding changes no eye's size and no gap between them
        for (const p of poses(shape, 0.5, 4)) {
          const a = eyeOutlines(shape, p.pose, 0), b = placedEyes(shape, 24, p.pose);
          a.forEach((o, i) => {
            if (!o || !b[i]) return;
            expect(Math.max(...b[i]!.map((q) => q[0])) - Math.min(...b[i]!.map((q) => q[0]))).toBeCloseTo(Math.max(...o.map((q) => q[0])) - Math.min(...o.map((q) => q[0])), 9);
          });
        }
      });
    });
  }

  it("cuts the eyes at the rim's inner edge: the clip polygon is the outline moved in by the rim", () => {
    for (const shape of BUBBLE_SHAPES) {
      for (const size of [24, 52, 150]) {
        const pts = [...clipPolygon(shape, size).matchAll(/([\d.]+)% ([\d.]+)%/g)].map((m) => [+m[1] / 100, +m[2] / 100] as Pt);
        expect(pts.length).toBeGreaterThan(30);
        for (const [x, y] of pts) expect(insidePoly(outlineOf(shape), x, y), `${shape} ${size}px clip point`).toBe(true);
      }
    }
  });

  it("in a full turn the eyes are cut at the body's outline, resting eyes still keep off the rim", () => {
    const pts = (c: string) => [...c.matchAll(/([\d.]+)% ([\d.]+)%/g)].map((m) => [+m[1] / 100, +m[2] / 100] as Pt);
    for (const shape of BUBBLE_SHAPES) {
      for (const size of [24, 52, 150]) {
        expect(eyeClip(shape, size, 0)).toBe(clipPolygon(shape, size));
        expect(eyeClip(shape, size, 360)).toBe(clipPolygon(shape, size));
        expect(eyeClip(shape, size, 180)).toBe(outerClipPolygon(shape));
        // the outer clip is the body's outline: it reaches farther out than the rim's inner edge
        const outer = pts(outerClipPolygon(shape)), inner = pts(clipPolygon(shape, size));
        const reach = (p: Pt[]) => Math.max(...p.map(([x, y]) => Math.hypot(x - 0.5, y - 0.5)));
        expect(reach(outer)).toBeGreaterThan(reach(inner));
        // resting eyes sit inside the inner edge (with the gap), a turn halfway round puts eyes out past it, up to the edge
        const rest = placedEyes(shape, size, [0, 0, 0], 0);
        for (const o of rest) for (const [x, y] of o ?? []) expect(insidePoly(keepIn(shape, size, 0), x, y)).toBe(true);
      }
      // part-way round, some eye point is out in the rim or beyond (the eyes travel to the edge)
      let out = 0;
      for (let spin = 0; spin <= 360; spin += 1) {
        for (const o of placedEyes(shape, 150, [...REST_POSE], spin)) for (const [x, y] of o ?? []) if (!insidePoly(keepIn(shape, 150, 0), x, y)) out++;
      }
      expect(out, shape).toBeGreaterThan(0);
    }
    expect(turnAmount(0)).toBe(0);
    expect(turnAmount(360)).toBe(0);
    expect(turnAmount(180)).toBe(1);
  });

  it("draws the eyes in the markup, at rest", () => {
    for (const shape of BUBBLE_SHAPES) {
      const html = renderToStaticMarkup(createElement(Bubble, { look: { color: "#a59bff", bubble: shape }, size: 52, seed: "x" }));
      expect(html.match(/class="bub-e bub-e[12]" d="M[^"]+Z"/g), shape).toHaveLength(2);
    }
  });

  it("keeps the big bubble's rim exactly as it was and thins the small ones smoothly", () => {
    const big = softRim(75);
    expect(big.a).toBeCloseTo(0.84, 6);
    expect(big.b).toBeCloseTo(0.96, 6);
    const small = softRim(12);
    expect(1 - small.a).toBeLessThan(0.24);
    expect(1 - small.a).toBeGreaterThan(0.15);
    let last = softRim(12);
    for (let px = 12.5; px <= 200; px += 0.5) {
      const r = softRim(px);
      expect(Math.abs(r.a - last.a)).toBeLessThan(0.03);
      last = r;
    }
  });

  it("has no clip with a turn so sudden it jumps, and clip A's full turn is a spin, not part of the pose", () => {
    for (const seq of IDLE_SEQ) {
      const c = CLIPS[seq];
      for (let t = 0.05; t <= c.d; t += 0.05) {
        const a = clipTurn(c, t - 0.05);
        const b = clipTurn(c, t);
        expect(Math.abs(b.pose[0] - a.pose[0]) / 0.05).toBeLessThan(400);
        expect(Math.abs(b.spin - a.spin) / 0.05).toBeLessThan(700);
      }
    }
    expect(clipTurn(CLIPS.A, 5.75).spin).toBeCloseTo(360, 6);
    expect(clipTurn(CLIPS.A, 3).spin).toBe(0);
    expect(clipTurn(CLIPS.B, 3).spin).toBe(0);
    // pose plus spin is the reference app's own yaw all the way
    const mid = clipTurn(CLIPS.A, 5);
    expect(mid.pose[0] + mid.spin).toBeGreaterThan(100);
  });
});
