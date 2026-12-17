import { describe, expect, it, vi } from "vitest";
import { BUBBLE_SHAPES, type BubbleShape } from "@bubble-ai/core/src/appearance.ts";
import { BUBBLE_DEFS } from "./Bubble.tsx";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FACE, FACE_FIT, FACE_R, FIT_AT, REST_LOOK, SMALL_AT, aim, faceFit, gainLook, gainPose, pillEyes, pillOpacity, poseToLook, reachClamp, softRim } from "./bubbleFace.ts";
import { Bubble } from "./Bubble.tsx";

vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

/*
 * "The eyes fit every shape and stay clear of the rainbow rim": the shape's real outline (from
 * BUBBLE_DEFS, with CSS border-radius rules) against both pills' edges, at every pose the face
 * can take from the pointer. Distances are fractions of the bubble's size (its box).
 */

type Pt = [number, number];
/** how far the fit may be from a layout's own recorded gap (the fit grid is coarser than this test) */
const SLOP = 0.004;
/** the sizes the app draws */
const SIZES = [24, 30, 40, 52, 60, SMALL_AT, 96, 100, 150, 400];
/** the eyes at 24px: the nominal (near, facing you) pill and the narrowest one in any pose, in px. 3px was the target; the cluster is the one that can't reach it */
const MIN_NOMINAL = 2.8;
const MIN_NARROWEST = 2.2;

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

/** each eye's edge (a pill squeezed and tipped by the turn, this shape's lean and reach applied) in the bubble's box */
function eyeEdges(shape: BubbleShape, size: number, lx: number, ly: number, tw: number): Pt[] {
  const fit = faceFit(shape, size);
  const lz = Math.sqrt(Math.max(0, 1 - lx * lx - ly * ly));
  const k = gainLook(fit.g, fit.gr, lx, ly, lz, tw);
  const out: Pt[] = [];
  for (const e of pillEyes(k.lx, k.ly, k.tw, 1, k.lz)) {
    if (pillOpacity(e.z) < 0.05) continue;
    const [ex, ey] = reachClamp(e.x * FACE_R, e.y * FACE_R, fit.reach);
    const rr = (FACE.w * FACE_R * fit.s) / 2, half = (FACE.l * FACE_R * fit.s) / 2 - rr;
    for (let i = 0; i < 40; i++) {
      const a = (i / 40) * 2 * Math.PI;
      const u = rr * Math.cos(a), v = (Math.sin(a) >= 0 ? half : -half) + rr * Math.sin(a);
      out.push([fit.cx + ex * fit.s + e.a * u + e.c * v, fit.cy + ey * fit.s + e.b * u + e.d * v]);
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
  for (let i = 0; i < 12; i++) {
    const [lx, ly] = far(Math.cos((i * Math.PI) / 6), Math.sin((i * Math.PI) / 6));
    P.push({ name: `turn ${i * 30}°`, lx, ly, tw: 0 });
  }
  return P;
}

const outlines = Object.fromEntries(BUBBLE_SHAPES.map((s) => [s, BUBBLE_DEFS[s].parts.map(outline)])) as Record<BubbleShape, Pt[][]>;

describe("each shape has its own face, and the eyes stay clear of the rim", () => {
  it("knows every shape the app can draw", () => {
    expect(Object.keys(FACE_FIT).sort()).toEqual([...BUBBLE_SHAPES].sort());
    expect(BUBBLE_SHAPES.length).toBe(8);
  });

  it("far pointers turn the face 0.5 at most, each way", () => {
    expect(aim(-5000, 0, 52)[0]).toBeCloseTo(-0.5, 3);
    expect(aim(5000, 0, 52)[0]).toBeCloseTo(0.5, 3);
    expect(aim(0, -5000, 52)[1]).toBeCloseTo(-(-0.5), 3);
    expect(aim(0, 5000, 52)[1]).toBeCloseTo(-0.5, 3);
  });

  it("gains: 1 is the board's face, a lean shrinks the angle, a spin still goes all the way round", () => {
    const base = poseToLook(20, 10, 5);
    const same = gainLook(1, 1, base.lx, base.ly, base.lz, base.tw);
    expect(same.lx).toBeCloseTo(base.lx, 9);
    const half = gainLook(0.5, 1, 0.3, 0, Math.sqrt(1 - 0.09), 0);
    expect(Math.asin(half.lx)).toBeCloseTo(Math.asin(0.3) * 0.5, 4);
    // 90 degrees and beyond: untouched (no jump where it passes the side)
    const side = gainLook(0.3, 0.3, 1, 0, 0, 10);
    expect(side.lx).toBeCloseTo(1, 9);
    expect(side.tw).toBeCloseTo(10, 9);
    const back = gainPose(0.3, 0.3, 120, 0, 0);
    expect(back[0]).toBeCloseTo(120, 6);
    // continuous across the whole turn
    let last = gainPose(0.3, 0.5, 0, 0, 0)[0];
    for (let y = 1; y <= 180; y++) {
      const v = gainPose(0.3, 0.5, y, 0, 0)[0];
      expect(Math.abs(v - last)).toBeLessThan(3);
      last = v;
    }
  });

  for (const shape of BUBBLE_SHAPES) {
    describe(shape, () => {
      it("keeps its layout sensible at each fitted size", () => {
        for (const f of FACE_FIT[shape]) {
          expect(f.s).toBeGreaterThanOrEqual(0.8);
          expect(f.s).toBeLessThanOrEqual(1);
          expect(f.g).toBeGreaterThanOrEqual(0.25);
          expect(f.g).toBeLessThanOrEqual(1);
          expect(f.gap).toBeGreaterThanOrEqual(0.03);
          expect(f.gap).toBeLessThanOrEqual(0.08);
          expect(inside(outlines[shape][0], f.cx, f.cy)).toBe(true);
        }
      });

      it("has eyes at 24px at least the width asked for, in every pose", () => {
        const f = faceFit(shape, 24);
        const nominal = FACE.w * FACE_R * f.s * 24;
        expect(nominal, `${shape}: eye at 24px facing you`).toBeGreaterThanOrEqual(MIN_NOMINAL);
        let narrowest = Infinity;
        for (const p of poses(24)) {
          const lz = Math.sqrt(Math.max(0, 1 - p.lx * p.lx - p.ly * p.ly));
          const k = gainLook(f.g, f.gr, p.lx, p.ly, lz, p.tw);
          for (const e of pillEyes(k.lx, k.ly, k.tw, 1, k.lz)) if (pillOpacity(e.z) >= 0.05) narrowest = Math.min(narrowest, Math.hypot(e.a, e.b) * nominal);
        }
        expect(narrowest, `${shape}: narrowest eye at 24px`).toBeGreaterThanOrEqual(MIN_NARROWEST);
      });

      it("eases the face with the size, with no jump (position, size, lean, rim)", () => {
        let last = faceFit(shape, 12);
        let lastRim = softRim(12);
        for (let px = 13; px <= 400; px++) {
          const f = faceFit(shape, px);
          // per px of size: less than 0.7% of the bubble in position, 1.5% in size, 3% in lean
          expect(Math.abs(f.cx - last.cx)).toBeLessThan(0.007);
          expect(Math.abs(f.cy - last.cy)).toBeLessThan(0.007);
          expect(Math.abs(f.s - last.s)).toBeLessThan(0.015);
          expect(Math.abs(f.g - last.g)).toBeLessThan(0.03);
          // the eye's size against the bubble (nominal width as a share of it) moves by under 0.2% a px
          expect(Math.abs(FACE.w * FACE_R * (f.s - last.s))).toBeLessThan(0.002);
          const rim = softRim(px / 2 < 12 ? 12 : px / 2);
          expect(Math.abs(rim.a - lastRim.a)).toBeLessThan(0.03);
          last = f;
          lastRim = rim;
        }
      });

      for (const size of SIZES) {
        it(`keeps both eyes this layout's gap inside the rim's inner edge at ${size}px, at every pose`, () => {
          // the layouts were fitted with their own gap at 24, 52 and 150; between two the lower of the two holds
          const i = FIT_AT.findIndex((a) => a >= size);
          const gap = size <= FIT_AT[0] ? FACE_FIT[shape][0].gap : i < 0 ? FACE_FIT[shape][2].gap : Math.min(FACE_FIT[shape][i - 1 < 0 ? 0 : i - 1].gap, FACE_FIT[shape][i].gap);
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
          expect(worst, `${shape} ${size}px (gap ${gap.toFixed(3)}), worst at: ${where}`).toBeGreaterThanOrEqual(gap - SLOP);
        });
      }

      it("keeps the eyes on the body through a spin, a nod and a poke", () => {
        for (const size of [24, 52, 150]) {
          const f = faceFit(shape, size);
          for (let yaw = -180; yaw <= 180; yaw += 10) {
            for (const pitch of [-18, 0, 18, 30]) {
              const [gy, gp, gr] = gainPose(f.g, f.gr, yaw, pitch, 0);
              const k = poseToLook(gy, gp, gr);
              for (const e of pillEyes(k.lx, k.ly, k.tw, 1, k.lz)) {
                if (pillOpacity(e.z) < 0.3) continue;
                const [ex, ey] = reachClamp(e.x * FACE_R, e.y * FACE_R, f.reach);
                const x = f.cx + ex * f.s, y = f.cy + ey * f.s;
                const r = room(shape, size, outlines[shape], x, y);
                expect(r, `${shape} ${size}px yaw ${yaw} pitch ${pitch}`).toBeGreaterThanOrEqual(0);
              }
            }
          }
        }
      });
    });
  }

  it("scales what a bubble wears with its face: the wear sits inside the face that carries the layout's scale", () => {
    for (const shape of BUBBLE_SHAPES) {
      for (const size of [52, 150]) {
        const html = renderToStaticMarkup(createElement(Bubble, { look: { color: "#a59bff", bubble: shape, parts: true, accessory: "glasses", mouth: "smile" }, size, seed: "x" }));
        const f = faceFit(shape, size);
        const face = html.match(/class="bub-face" style="transform:([^"]*)"/);
        expect(face, `${shape} ${size}`).not.toBeNull();
        expect(face![1]).toContain(`scale(${f.s.toFixed(3)})`);
        // the glasses and the mouth are inside that face, with the eyes
        const inner = html.slice(html.indexOf('class="bub-face"'), html.indexOf('class="bub-flag"'));
        expect(inner).toContain("bub-fw");
        expect(inner).toContain("bub-e1");
      }
    }
  });

  it("catches an eye in the rim (the old layout: round at 52px, the board's face and rest pose)", () => {
    let worst = Infinity;
    for (const p of poses(52)) {
      for (const e of pillEyes(p.lx, p.ly, p.tw)) {
        if (pillOpacity(e.z) < 0.05) continue;
        worst = Math.min(worst, room("round", 52, outlines.round, 0.5 + e.x * FACE_R, 0.5 + e.y * FACE_R));
      }
    }
    expect(worst).toBeLessThan(0.08);
  });

  it("keeps the big bubble's rim exactly as it was and thins the small ones smoothly", () => {
    const big = softRim(75);
    expect(big.a).toBeCloseTo(0.84, 6);
    expect(big.b).toBeCloseTo(0.96, 6);
    const small = softRim(12);
    expect(1 - small.a).toBeLessThan(0.24);
    expect(1 - small.a).toBeGreaterThan(0.15);
  });

  it("fits at the sizes the layouts were made at", () => {
    expect(FIT_AT).toEqual([24, 52, 150]);
  });
});
