import { describe, expect, it, vi } from "vitest";
import { BUBBLE_SHAPES, type BubbleShape } from "@bubble-ai/core/src/appearance.ts";
import { BUBBLE_DEFS } from "./Bubble.tsx";
import { FACE, FACE_FIT, FACE_R, REST_LOOK, SMALL_AT, aim, faceFit, pillEyes, pillOpacity, softRim } from "./bubbleFace.ts";

vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

/*
 * "The eyes fit every shape and stay clear of the rainbow rim": the shape's real outline (from
 * BUBBLE_DEFS, with CSS border-radius rules) against both pills' edges, at every pose the face
 * can take from the pointer. Distances are fractions of the bubble's size (its box).
 */

type Pt = [number, number];
const GAP = 0.08;
/** the sizes the app draws, the `bub-small` ones (up to 80px) and the others */
const SIZES = [24, 30, 40, 52, 60, SMALL_AT, 96, 150, 400];
/** the narrowest an eye may be at 24px, in px, in any pose (the far eye narrows to about 0.6 of the near one) */
// 3px was the hope; with an 8% gap against the rim the biggest nominal eye at 24px is 2.6px (squircle) and the smallest 1.6px (cluster)
const MINEYE = 0.9;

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
 * small double and cluster balls the same, by each ball's own radius; every other body a hard ring `--bub-rim` wide
 * (Bubble.tsx: 3% of the size, 1.2 to 2.4px). The smaller balls of a double or cluster are kept out of altogether.
 */
function room(shape: BubbleShape, size: number, polys: Pt[][], x: number, y: number): number {
  const small = size <= SMALL_AT;
  const main = polys[0];
  const xs = main.map((p) => p[0]);
  const ball = (Math.max(...xs) - Math.min(...xs)) / 2;
  const fade = (R: number) => 1 - (softRim(R).a + softRim(R).b) / 2;
  let rim: number;
  if (shape === "round") rim = 0.5 * fade(size / 2);
  else if ((shape === "double" || shape === "cluster") && small) rim = ball * fade(ball * size);
  else rim = Math.max(1.2, Math.min(2.4, size * 0.03)) / size;
  const d = edge(main, x, y);
  let s = (inside(main, x, y) ? d : -d) - rim;
  for (const other of polys.slice(1)) s = Math.min(s, inside(other, x, y) ? -edge(other, x, y) : edge(other, x, y));
  return s;
}

/** each eye's edge (a pill squeezed and tipped by the turn) in the bubble's box */
function eyeEdges(shape: BubbleShape, size: number, lx: number, ly: number, tw: number): Pt[] {
  const fit = faceFit(shape, size);
  const out: Pt[] = [];
  for (const e of pillEyes(lx, ly, tw)) {
    if (pillOpacity(e.z) < 0.05) continue;
    const rr = (FACE.w * fit.r) / 2, half = (FACE.l * fit.r) / 2 - rr;
    for (let i = 0; i < 40; i++) {
      const a = (i / 40) * 2 * Math.PI;
      const u = rr * Math.cos(a), v = (Math.sin(a) >= 0 ? half : -half) + rr * Math.sin(a);
      out.push([fit.cx + e.x * fit.r + e.a * u + e.c * v, fit.cy + e.y * fit.r + e.b * u + e.d * v]);
    }
  }
  return out;
}

/** the poses: rest, facing you, the full turn toward a pointer far off each way (aim, with its lean), all round the circle, the rest's twist on top, and the idle glance */
function poses(size: number): { name: string; lx: number; ly: number; tw: number }[] {
  const far = (dx: number, dy: number) => aim(dx * 5000, dy * 5000, size);
  const P = [{ name: "rest", lx: REST_LOOK.lx, ly: REST_LOOK.ly, tw: REST_LOOK.tw }, { name: "facing you", lx: 0, ly: 0, tw: 0 }];
  for (const [name, dx, dy] of [["left", -1, 0], ["right", 1, 0], ["up", 0, -1], ["down", 0, 1]] as const) {
    const [lx, ly] = far(dx, dy);
    P.push({ name: `full turn ${name}`, lx, ly, tw: 0 }, { name: `full turn ${name}, rest twist`, lx, ly, tw: REST_LOOK.tw });
  }
  // the idle glance: the rest look moved up to 0.06 across and 0.05 up (bubbleFace.ts faceStep)
  for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) P.push({ name: "glance", lx: REST_LOOK.lx + a * 0.06, ly: REST_LOOK.ly + b * 0.05, tw: REST_LOOK.tw });
  for (let i = 0; i < 16; i++) {
    const [lx, ly] = far(Math.cos((i * Math.PI) / 8), Math.sin((i * Math.PI) / 8));
    P.push({ name: `turn ${i * 22.5}°`, lx, ly, tw: 0 });
  }
  return P;
}

const outlines = Object.fromEntries(BUBBLE_SHAPES.map((s) => [s, BUBBLE_DEFS[s].parts.map(outline)])) as Record<BubbleShape, Pt[][]>;

describe("the eyes fit every shape and stay clear of the rim", () => {
  it("knows every shape the app can draw", () => {
    expect(Object.keys(FACE_FIT).sort()).toEqual([...BUBBLE_SHAPES].sort());
    expect(BUBBLE_SHAPES.length).toBe(8);
  });

  it("far pointers turn the face 0.5 at most, each way", () => {
    expect(aim(-5000, 0, 52)[0]).toBeCloseTo(-0.5, 3);
    expect(aim(5000, 0, 52)[0]).toBeCloseTo(0.5, 3);
    expect(aim(0, -5000, 52)[1]).toBeCloseTo(0.5, 3);
    expect(aim(0, 5000, 52)[1]).toBeCloseTo(-0.5, 3);
  });

  for (const shape of BUBBLE_SHAPES) {
    describe(shape, () => {
      it("puts the face's middle inside the body and never makes the sphere bigger than the approved one", () => {
        for (const f of [FACE_FIT[shape].small, FACE_FIT[shape].big]) {
          expect(f.r).toBeGreaterThan(0.15);
          expect(f.r).toBeLessThanOrEqual(FACE_R);
          expect(inside(outlines[shape][0], f.cx, f.cy)).toBe(true);
        }
        expect(FACE_FIT[shape].big.r).toBeGreaterThanOrEqual(FACE_FIT[shape].small.r);
      });

      it("eases the fit with the size, with no jump (never more than 2% of the bubble per px)", () => {
        let last = faceFit(shape, 12);
        for (let px = 13; px <= 200; px++) {
          const f = faceFit(shape, px);
          expect(Math.abs(f.r - last.r)).toBeLessThan(0.02);
          expect(Math.hypot(f.cx - last.cx, f.cy - last.cy)).toBeLessThan(0.02);
          last = f;
        }
      });

      it(`keeps the smallest eye in any pose at least ${MINEYE}px wide at 24px`, () => {
        let narrowest = Infinity;
        for (const p of poses(24)) {
          for (const e of pillEyes(p.lx, p.ly, p.tw)) {
            if (pillOpacity(e.z) < 0.05) continue;
            narrowest = Math.min(narrowest, Math.hypot(e.a, e.b) * FACE.w * faceFit(shape, 24).r * 24);
          }
        }
        expect(narrowest, `${shape}: narrowest eye at 24px`).toBeGreaterThanOrEqual(MINEYE);
      });

      for (const size of SIZES) {
        it(`keeps both eyes ${GAP * 100}% of the bubble inside the rim's inner edge at ${size}px, at every pose`, () => {
          let worst = Infinity;
          let where = "";
          for (const p of poses(size)) {
            for (const [x, y] of eyeEdges(shape, size, p.lx, p.ly, p.tw)) {
              const r = room(shape, size, outlines[shape], x, y);
              if (r < worst) {
                worst = r;
                where = p.name;
              }
            }
          }
          expect(worst, `${shape} ${size}px, worst at: ${where}`).toBeGreaterThanOrEqual(GAP);
        });
      }
    });
  }

  it("keeps the big bubble's rim exactly as it was and thins the small ones smoothly", () => {
    const big = softRim(75);
    expect(big.a).toBeCloseTo(0.84, 6);
    expect(big.b).toBeCloseTo(0.96, 6);
    // from 24px up: never wider than the size before, no jump anywhere (a step of 1px changes it by a hair)
    let last = softRim(12);
    for (let px = 12.5; px <= 100; px += 0.5) {
      const r = softRim(px);
      expect(r.a).toBeGreaterThanOrEqual(last.a - 1e-9);
      expect(Math.abs(r.a - last.a)).toBeLessThan(0.03);
      last = r;
    }
    // at 24px the whole rim is under 12% of the bubble, against 19% before
    const small = softRim(12);
    expect(1 - small.a).toBeLessThan(0.24);
    expect(1 - small.a).toBeGreaterThan(0.15);
  });

  it("catches an eye in the rim (the old round fit at 52px: 0.49 of the radius at the middle)", () => {
    let worst = Infinity;
    for (const p of poses(52)) {
      for (const e of pillEyes(p.lx, p.ly, p.tw)) {
        if (pillOpacity(e.z) < 0.05) continue;
        worst = Math.min(worst, room("round", 52, outlines.round, 0.5 + e.x * FACE_R, 0.5 + e.y * FACE_R));
      }
    }
    expect(worst).toBeLessThan(GAP);
  });
});
