import { describe, expect, it } from "vitest";
import { BUBBLE_SHAPES } from "@bubble-ai/core/src/appearance.ts";
import { BLINKS, DASH, EYE_H, EYE_W, FACES, FACE_EASE, FACE_MS, FACE_TABLE, FaceMotion, HALF_STROKE, THROUGH_BLINK_MS, cubic, eyeLocal, still, type Face } from "./bubbleExpr.ts";
import { eyeOutlines, EYES, type Pose } from "./bubbleEyes.ts";
import { REST_POSE } from "./bubbleFace.ts";
import { eyeGap, eyeRoom } from "./bubbleRim.ts";

const box = (o: [number, number][]) => {
  const xs = o.map((p) => p[0]);
  const ys = o.map((p) => p[1]);
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), cx: (Math.max(...xs) + Math.min(...xs)) / 2, cy: (Math.max(...ys) + Math.min(...ys)) / 2 };
};

describe("the face table (the reference app's numbers)", () => {
  it("has the plain face and eight expressions", () => {
    expect([...FACES]).toEqual(["neutral", "happy", "surprised", "sad", "sleepy", "squinted", "calm", "inspecting", "confused", "small", "narrow"]);
    expect(Object.keys(FACE_TABLE).sort()).toEqual([...FACES].sort());
  });

  it("plain: a capsule 0.26 wide and 0.57 tall", () => {
    expect(FACE_TABLE.neutral[0]).toEqual({ kind: "capsule", w: 0.26, h: 0.57, tilt: 0, off: [0, 0] });
    expect(EYE_W).toBe(0.26);
    expect(EYE_H).toBe(0.57);
  });

  it("happy: an arch (a circular arc through three points) with the full 0.26 stroke", () => {
    expect(FACE_TABLE.happy[0]).toMatchObject({ kind: "arc", p: [[0.16, -0.04], [0, 0.12], [-0.16, -0.04]], off: [0.03, 0.03] });
    expect((FACE_TABLE.happy[0] as { stroke: number }).stroke).toBeCloseTo(0.261, 3);
    expect(HALF_STROKE * 2).toBeCloseTo(0.26, 2);
  });

  it("surprised: 0.42 wide and 0.86 tall, a little high", () => {
    expect(FACE_TABLE.surprised[0]).toEqual({ kind: "capsule", w: 0.42, h: 0.86, tilt: 0, off: [0, 0.03] });
  });

  it("sad: the plain width, 0.5 tall, tilted -28 degrees", () => {
    expect(FACE_TABLE.sad[0]).toEqual({ kind: "capsule", w: 0.26, h: 0.5, tilt: -28, off: [-0.05, 0] });
  });

  it("sleepy: a low, flat curve with the full 0.26 stroke", () => {
    expect(FACE_TABLE.sleepy[0]).toMatchObject({ kind: "curve", p: [[-0.11, 0.025], [0, -0.05], [0.11, 0.025]], stroke: 0.26, off: [0.01, 0] });
  });

  it("squinted: a dash, the plain width and 0.5 long, turned 90 degrees", () => {
    expect(FACE_TABLE.squinted[0]).toEqual({ kind: "capsule", w: 0.26, h: 0.5, tilt: 90, off: [0.01, 0] });
  });

  it("calm: an oval 0.296 across by 0.247 (half widths), a little out", () => {
    expect(FACE_TABLE.calm[0]).toEqual({ kind: "oval", rx: 0.296, ry: 0.247, off: [0.05, 0] });
  });

  it("inspecting: one big eye (0.54) and one small (0.36), both round", () => {
    const [a, b] = FACE_TABLE.inspecting;
    expect(a).toEqual({ kind: "capsule", w: 0.54, h: 0.54, tilt: 0, off: [0.04, 0] });
    expect(b).toEqual({ kind: "capsule", w: 0.36, h: 0.36, tilt: 0, off: [0.04, 0] });
  });

  it("confused: a tilted bent line with the full 0.26 stroke, its eyes drawn in", () => {
    expect(FACE_TABLE.confused[0]).toMatchObject({ kind: "curve", p: [[0.01, 0.16], [-0.17, 0], [0.01, -0.16]], off: [-0.1, 0] });
    expect((FACE_TABLE.confused[0] as { stroke: number }).stroke).toBeCloseTo(0.261, 3);
  });

  it("the eyes that blink shorten; happy, sad, sleepy, squinted and confused do not", () => {
    expect(BLINKS).toEqual({ neutral: true, small: true, narrow: false, surprised: true, inspecting: true, calm: true, happy: false, sad: false, sleepy: false, squinted: false, confused: false });
  });
});

describe("what each eye draws", () => {
  it("plain, surprised and the two inspecting eyes are the size the table says", () => {
    const n = box(eyeLocal(1, still("neutral")));
    expect([n.w, n.h]).toEqual([expect.closeTo(0.26, 2), expect.closeTo(0.57, 2)]);
    const s = box(eyeLocal(1, still("surprised")));
    expect([s.w, s.h]).toEqual([expect.closeTo(0.42, 2), expect.closeTo(0.86, 2)]);
    expect(box(eyeLocal(0, still("inspecting"))).w).toBeCloseTo(0.54, 2);
    expect(box(eyeLocal(1, still("inspecting"))).w).toBeCloseTo(0.36, 2);
  });

  it("squinted lies down; sad tilts; calm is an oval", () => {
    const q = box(eyeLocal(1, still("squinted")));
    expect(q.w).toBeGreaterThan(q.h);
    const sad = eyeLocal(1, still("sad"));
    const top = sad.reduce((a, p) => (p[1] > a[1] ? p : a));
    const bottom = sad.reduce((a, p) => (p[1] < a[1] ? p : a));
    expect(top[0]).not.toBeCloseTo(bottom[0], 2);
    const calm = box(eyeLocal(1, still("calm")));
    expect([calm.w, calm.h]).toEqual([expect.closeTo(0.592, 2), expect.closeTo(0.494, 2)]);
  });

  it("happy, sleepy and confused are lines with the full 0.26 stroke: thick, not thin", () => {
    // the stroke is the plain eye's whole width, so a line of any shape is at least 0.26 across
    for (const f of ["happy", "sleepy", "confused"] as Face[]) {
      const o = eyeLocal(1, still(f));
      expect(Math.min(box(o).w, box(o).h)).toBeGreaterThanOrEqual(0.25);
    }
    // happy is an arch: higher in the middle than at its feet
    const h = eyeLocal(1, still("happy"));
    expect(box(h).cy).toBeGreaterThan(0.0);
  });

  it("the left eye is the right one turned over", () => {
    for (const f of FACES) {
      if (f === "inspecting") continue;
      const l = box(eyeLocal(0, still(f)));
      const r = box(eyeLocal(1, still(f)));
      expect(l.cx).toBeCloseTo(-r.cx, 3);
      expect(l.cy).toBeCloseTo(r.cy, 3);
    }
  });

  it("a blink shortens a plain eye to 0.42 of its width, and leaves a happy one alone", () => {
    const shut = box(eyeLocal(1, still("neutral"), 1));
    expect(shut.h / shut.w).toBeCloseTo(DASH, 2);
    expect(box(eyeLocal(1, still("happy"), 1)).h).toBeCloseTo(box(eyeLocal(1, still("happy"))).h, 6);
    const calm = box(eyeLocal(1, still("calm"), 1));
    expect(calm.h / calm.w).toBeCloseTo(DASH * (0.494 / 0.592), 2);
  });
});

describe("changing face", () => {
  it("takes 0.28 s on the ease (0.4, 0.06, 0.18, 1)", () => {
    expect(FACE_MS).toBe(0.28);
    expect(FACE_EASE).toEqual([0.4, 0.06, 0.18, 1]);
    const m = new FaceMotion("neutral");
    m.set("happy");
    expect(m.now().mix).toMatchObject({ from: "neutral", to: "happy", u: 0 });
    m.step(0.14);
    const mid = m.now().mix.u;
    expect(mid).toBeCloseTo(cubic(0.5, FACE_EASE), 6);
    expect(mid).toBeGreaterThan(0.5);
    m.step(0.14);
    expect(m.now().mix).toEqual(still("happy"));
    expect(m.moving).toBe(false);
  });

  it("morphs both ways between any two faces without a hole or a jump", () => {
    for (const a of FACES) for (const b of FACES) {
      let prev: number | null = null;
      for (let u = 0; u <= 1.0001; u += 0.1) {
        const o = eyeLocal(1, { from: a, to: b, u: Math.min(1, u) });
        expect(o.length).toBeGreaterThan(8);
        expect(o.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
        const w = box(o).w;
        if (prev !== null) expect(Math.abs(w - prev)).toBeLessThan(0.35);
        prev = w;
      }
    }
  });

  it("through a blink: the lids close, the face swaps, the lids open, in 0.35 s", () => {
    expect(THROUGH_BLINK_MS).toBe(0.35);
    const m = new FaceMotion("neutral");
    m.set("surprised", true);
    m.step(0.147);
    expect(m.now().lids).toBeCloseTo(1, 1);
    m.step(0.01);
    expect(m.now().mix.to).toBe("surprised");
    m.step(0.2);
    expect(m.now().lids).toBe(0);
    expect(m.moving).toBe(false);
  });

  it("a change asked for in the middle of a blink waits for it", () => {
    const m = new FaceMotion("neutral");
    m.set("happy", false, true);
    expect(m.now().mix).toEqual(still("neutral"));
    expect(m.moving).toBe(true);
    m.release();
    m.step(0.1);
    expect(m.now().mix.to).toBe("happy");
  });
});

describe("the faces stay off the rainbow rim, on every shape and size", () => {
  const poses: Pose[] = [[...REST_POSE] as Pose, [0, 0, 0]];
  for (const y of [-40, 0, 40]) for (const p of [-20, 20]) poses.push([y, p, y / 4]);
  it("every face, and each one half way to another, keeps its gap to the rim (zero overlap)", () => {
    for (const size of [24, 48, 132]) for (const shape of BUBBLE_SHAPES) {
      const g = eyeGap(size);
      for (const f of FACES) for (const pose of poses) {
        expect(eyeRoom(shape, size, pose, "open", 0, true, still(f))).toBeGreaterThanOrEqual(g - 0.0015);
      }
      for (const [a, b] of [["neutral", "happy"], ["surprised", "sad"], ["calm", "confused"], ["inspecting", "sleepy"], ["squinted", "surprised"]] as [Face, Face][])
        for (const u of [0.3, 0.6]) for (const pose of poses.slice(0, 4)) expect(eyeRoom(shape, size, pose, "open", 0, true, { from: a, to: b, u })).toBeGreaterThanOrEqual(g - 0.0015);
    }
  }, 60000);

  it("on the egg and the drop two eyes that would touch shrink together; no other shape shrinks", () => {
    // confused draws both eyes in: on the egg they would meet
    const gapOf = (shape: (typeof BUBBLE_SHAPES)[number]) => {
      const [l, r] = eyeOutlines(shape, [0, 0, 0], 0, "open", false, still("confused"));
      return Math.min(...r!.map((p) => p[0])) - Math.max(...l!.map((p) => p[0]));
    };
    expect(gapOf("egg")).toBeGreaterThanOrEqual(0.011);
    expect(gapOf("drop")).toBeGreaterThanOrEqual(0.011);
    // the other shapes are left as the face table draws them (the round one's confused eyes do cross, as the table has them)
    expect(gapOf("round")).toBeLessThan(0);
    // a pair that stays clear is not touched
    const plain = (shape: (typeof BUBBLE_SHAPES)[number]) => box(eyeOutlines(shape, [0, 0, 0], 0, "open", false, still("neutral"))[1]!).w;
    expect(plain("egg")).toBeGreaterThan(EYES.egg.w * 0.9);
    expect(plain("egg")).toBeLessThanOrEqual(EYES.egg.w + 1e-6);
  });
});
