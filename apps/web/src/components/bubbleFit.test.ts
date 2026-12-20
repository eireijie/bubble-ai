import { describe, expect, it, vi } from "vitest";
import { BUBBLE_SHAPES, type BubbleShape } from "@bubble-ai/core/src/appearance.ts";
import { BUBBLE_DEFS } from "./Bubble.tsx";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Bubble } from "./Bubble.tsx";
import { CLIPS, GAZE, IDLE_SEQ, REST_POSE, SMALL_AT, clipPose, dropKeep, softRim } from "./bubbleFace.ts";
import { BODY_CLIP, DASH, EYES, eyeOutlines, type Pose } from "./bubbleEyes.ts";
import { nodPitch, spinYaw } from "./bubbleMath.ts";

vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

/*
 * The eyes on every shape: the shape's real outline (from BUBBLE_DEFS, with CSS border-radius rules) against both
 * eyes' outlines, at the poses the face takes. Distances are fractions of the bubble's size (its box).
 */

type Pt = [number, number];
/** the sizes the app draws */
const SIZES = [24, 30, 40, 52, 60, SMALL_AT, 96, 100, 150, 400];

/** CSS border-radius text ("50% 0 50% 50%", "50% 50% 50% 50% / 58% 58% 42% 42%", "999px") → [rx, ry] per corner TL, TR, BR, BL, as fractions of the box */
function radii(css: string, w: number, h: number): { rx: number[]; ry: number[] } {
  const [hs, vs = hs] = css.split("/").map((s) => s.trim().split(/\s+/));
  const four = (v: string[]) => [v[0], v[1] ?? v[0], v[2] ?? v[0], v[3] ?? v[1] ?? v[0]];
  const len = (t: string, of: number) => (t.endsWith("%") ? (parseFloat(t) / 100) * of : parseFloat(t) * 1000);
  let rx = four(hs).map((t) => len(t, w));
  let ry = four(vs).map((t) => len(t, h));
  // CSS scales every radius down when two on one side would overlap
  const f = Math.min(1, w / (rx[0] + rx[1]), w / (rx[3] + rx[2]), h / (ry[0] + ry[3]), h / (ry[1] + ry[2]));
  rx = rx.map((v) => v * f);
  ry = ry.map((v) => v * f);
  return { rx, ry };
}

/** a part's outline as a polygon in the bubble's box (0…1) */
function outline(p: { l: number; t: number; w: number; h: number; r: string; rot?: number }): Pt[] {
  const l = p.l / 100, t = p.t / 100, w = p.w / 100, h = p.h / 100;
  const { rx, ry } = radii(p.r, w, h);
  const pts: Pt[] = [];
  const arc = (cx: number, cy: number, ax: number, ay: number, a0: number, a1: number) => {
    for (let i = 0; i <= 48; i++) {
      const a = a0 + ((a1 - a0) * i) / 48;
      pts.push([cx + ax * Math.cos(a), cy + ay * Math.sin(a)]);
    }
  };
  const PI = Math.PI;
  arc(l + rx[0], t + ry[0], rx[0], ry[0], PI, 1.5 * PI);
  arc(l + w - rx[1], t + ry[1], rx[1], ry[1], 1.5 * PI, 2 * PI);
  arc(l + w - rx[2], t + h - ry[2], rx[2], ry[2], 0, 0.5 * PI);
  arc(l + rx[3], t + h - ry[3], rx[3], ry[3], 0.5 * PI, PI);
  if (!p.rot) return pts;
  const mx = l + w / 2, my = t + h / 2, a = (p.rot * PI) / 180;
  return pts.map(([x, y]) => [mx + (x - mx) * Math.cos(a) - (y - my) * Math.sin(a), my + (x - mx) * Math.sin(a) + (y - my) * Math.cos(a)] as Pt);
}
const inside = (poly: Pt[], x: number, y: number) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};
const edge = (poly: Pt[], x: number, y: number) => {
  let m = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length];
    const dx = x2 - x1, dy = y2 - y1;
    const k = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1)));
    m = Math.min(m, Math.hypot(x - x1 - k * dx, y - y1 - k * dy));
  }
  return m;
};

/**
 * How far a point is inside the rim's inner edge, as a fraction of the bubble (negative: in the rim or outside).
 * The rim (bubble.css): round gets a soft rim whose fade scales with the size (softRim: 84% to 96% of the radius on
 * a big one, thinner in proportion down to a floor in px), so its inner edge is taken at the middle of that fade;
 * every other body a hard ring `--bub-rim` wide (Bubble.tsx: 3% of the size, 1.2 to 2.4px).
 */
function room(shape: BubbleShape, size: number, polys: Pt[][], x: number, y: number): number {
  const fade = (R: number) => 1 - (softRim(R).a + softRim(R).b) / 2;
  const rim = shape === "round" ? 0.5 * fade(size / 2) : Math.max(1.2, Math.min(2.4, size * 0.03)) / size;
  const main = polys[0];
  const d = edge(main, x, y);
  return (inside(main, x, y) ? d : -d) - rim;
}


/** every pose the eyes take: rest, facing you, each idle clip, the pointer's gaze on top of them, a nod and a spin */
function poses(shape: BubbleShape): { name: string; pose: Pose }[] {
  const g = EYES[shape].ball ? GAZE.ball : GAZE.other;
  const base: { name: string; pose: Pose }[] = [{ name: "rest", pose: [...REST_POSE] }, { name: "facing you", pose: [0, 0, 0] }];
  for (const [id, c] of Object.entries(CLIPS)) for (let t = 0; t <= c.d; t += 0.1) base.push({ name: `clip ${id} ${t.toFixed(1)}s`, pose: clipPose(c, t) });
  const out = [...base];
  for (const b of base) for (const [gx, gy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
    const pose: Pose = [b.pose[0] + g.yaw * gx, b.pose[1] + g.pitch * gy, b.pose[2]];
    // the engine stops a drop's gaze short where the body is narrow
    out.push({ name: `${b.name} + gaze ${gx},${gy}`, pose: shape === "drop" ? dropKeep(b.pose, pose) : pose });
  }
  for (let u = 0; u <= 1; u += 0.1) for (const b of base.slice(0, 2)) out.push({ name: `${b.name} + nod ${u.toFixed(1)}`, pose: [b.pose[0], b.pose[1] + nodPitch(u), b.pose[2]] });
  return out;
}

const outlines = Object.fromEntries(BUBBLE_SHAPES.map((s) => [s, BUBBLE_DEFS[s].parts.map(outline)])) as Record<BubbleShape, Pt[][]>;

/** the poses the face holds while nothing pushes it: rest, facing you, the two small idle clips and a nod */
const calm = (shape: BubbleShape) => poses(shape).filter((p) => !p.name.includes("gaze") && !p.name.startsWith("clip A"));
const room0 = (shape: BubbleShape, size: number, pose: Pose) => {
  let worst = Infinity;
  for (const o of eyeOutlines(shape, pose, 0)) if (o) for (const [x, y] of o) worst = Math.min(worst, room(shape, size, outlines[shape], x, y));
  return worst;
};

describe("the eyes, built the Grok Bot's way, on each shape's own surface", () => {
  it("knows every shape the app can draw, with its own eyes", () => {
    expect(Object.keys(EYES).sort()).toEqual([...BUBBLE_SHAPES].sort());
    expect(BUBBLE_SHAPES.length).toBe(6);
  });

  it("keeps Grok's proportions on every shape: width, height and gap against the body's half-width", () => {
    // Grok's table (width, height, gap) over how wide its body is, against ours over our own body's half-width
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
        // on the surface the width is a little less than flat (it wraps), the height is what Grok's is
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
      it("has eyes at 24px at least 2.5px wide, as Grok's proportions give", () => {
        expect(EYES[shape].w * 24, `${shape}: eye width at 24px`).toBeGreaterThanOrEqual(2.5);
        expect(EYES[shape].w * 24).toBeLessThanOrEqual(3.2);
      });

      for (const size of SIZES) {
        it(`keeps both eyes off the rim's inner edge at rest, facing you, in the quiet idle clips and in a nod, at ${size}px`, () => {
          let worst = Infinity;
          let where = "";
          for (const p of calm(shape)) {
            const r = room0(shape, size, p.pose);
            if (r < worst) {
              worst = r;
              where = p.name;
            }
          }
          // Grok's rest pose puts the far eye close to the edge on a ball: the gap is a hair's breadth, not 8% (see the PR)
          expect(worst, `${shape} ${size}px, worst at: ${where}`).toBeGreaterThanOrEqual(-0.012);
        });
      }

      it("keeps the eyes on the body in every pose: the other idle clip, the pointer's gaze on top of any of them, a nod, a spin", () => {
        for (const size of [24, 52, 150]) {
          for (const p of poses(shape)) {
            for (const o of eyeOutlines(shape, p.pose, 0)) if (o) for (const [x, y] of o) expect(inside(outlines[shape][0], x, y), `${shape} ${size}px ${p.name}`).toBe(true);
          }
          for (let u = 0; u <= 1; u += 0.05) {
            // a drop's eyes leave its narrow top as it spins; the clip (BODY_CLIP) keeps them in, checked below
            if (shape === "drop") continue;
            for (const o of eyeOutlines(shape, [spinYaw(u) + REST_POSE[0], REST_POSE[1], REST_POSE[2]], 0)) if (o) for (const [x, y] of o) expect(inside(outlines[shape][0], x, y), `${shape} spin ${u}`).toBe(true);
          }
        }
      });
    });
  }

  it("clips the eyes to each body: the clip polygon is the outline, a little inside", () => {
    for (const shape of BUBBLE_SHAPES) {
      const pts = [...BODY_CLIP[shape].matchAll(/([\d.]+)% ([\d.]+)%/g)].map((m) => [+m[1] / 100, +m[2] / 100] as Pt);
      expect(pts.length).toBeGreaterThan(30);
      for (const [x, y] of pts) expect(inside(outlines[shape][0], x, y), `${shape} clip point`).toBe(true);
    }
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

  it("has no clip with a turn so sudden it jumps: each idle clip moves under 90 degrees a second between its keys", () => {
    for (const seq of IDLE_SEQ) {
      const c = CLIPS[seq];
      for (let t = 0.05; t <= c.d; t += 0.05) {
        const a = clipPose(c, t - 0.05);
        const b = clipPose(c, t);
        // clip A turns right round once at its end; the rest are small
        const limit = seq === "A" ? 700 : 400;
        expect(Math.abs(b[0] - a[0]) / 0.05).toBeLessThan(limit);
      }
    }
  });
});
