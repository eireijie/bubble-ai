import { describe, expect, it } from "vitest";
import { BLINK_MS, BRIDGE_MS, CLIPS, COMPACT_BELOW, GAZE, IDLE_COMPACT, IDLE_SEQ, REACH, REST_POSE, blinkAt, blinkClosed, clipPose, faceMoving, faceStep, freshFace, gaze, over, tapFace } from "./bubbleFace.ts";

const run = (f: ReturnType<typeof freshFace>, from: number, to: number, playing: boolean, look: [number, number] | null = null, shape: "round" | "capsule" = "round", compact = false, step = 1000 / 60) => {
  for (let t = from; t <= to; t += step) faceStep(f, t, playing, look, shape, compact);
};

describe("at rest (the reference app's: still)", () => {
  it("holds its rest pose and never blinks or drifts while nothing plays it", () => {
    const f = freshFace(0, () => 0.3);
    let blinks = 0;
    for (let t = 0; t < 60000; t += 16) {
      faceStep(f, t, false, null, "round", false);
      expect(f.out).toEqual(REST_POSE);
      if (blinkClosed(f, t) > 0) blinks++;
    }
    expect(blinks).toBe(0);
    expect(faceMoving(f, 1000)).toBe(false);
    expect(f.mode).toBe("rest");
  });
  it("is turned up and to the right, rolled anticlockwise (the reference app's rest rotation)", () => {
    expect(REST_POSE[0]).toBeCloseTo(33.3, 1);
    expect(REST_POSE[1]).toBeGreaterThan(15);
    expect(REST_POSE[2]).toBeLessThan(-25);
  });
});

describe("playing", () => {
  it("bridges from rest to the first clip in 0.35 s, then plays the clips in turn", () => {
    const f = freshFace(0, () => 0);
    expect(f.seq).toBe(0);
    run(f, 0, BRIDGE_MS / 2, true);
    expect(f.mode).toBe("in");
    // half way it is between rest and the clip's start (facing you for the quiet clip)
    expect(f.pose[0]).toBeLessThan(REST_POSE[0]);
    expect(f.pose[0]).toBeGreaterThan(0);
    run(f, BRIDGE_MS / 2, BRIDGE_MS + 40, true);
    expect(f.mode).toBe("clip");
    const clipB = clipPose(CLIPS.B, 0);
    expect(f.pose[0]).toBeCloseTo(clipB[0], 0);
    expect(IDLE_SEQ).toEqual(["B", "B", "D", "B", "A"]);
    expect(IDLE_COMPACT).toEqual(["B"]);
  });

  it("blinks where the clip says, once each, for 0.26 s: close over 95 ms, hold two frames, open over 131 ms", () => {
    const f = freshFace(0, () => 0);
    const starts: number[] = [];
    let last = -1e9;
    for (let t = 0; t <= BRIDGE_MS + 4200; t += 1000 / 120) {
      faceStep(f, t, true, null, "round", true);
      if (f.blinkT0 !== last && f.blinkT0 > 0) {
        last = f.blinkT0;
        starts.push(f.blinkT0);
      }
    }
    // the quiet clip (4 s) blinks at 1.48 s and 3.46 s into itself
    expect(starts.length).toBe(2);
    expect((starts[0] - BRIDGE_MS) / 1000).toBeCloseTo(1.48, 1);
    expect((starts[1] - starts[0]) / 1000).toBeCloseTo(1.98, 1);
    expect(blinkAt(0)).toBe(0);
    expect(blinkAt(40)).toBeGreaterThan(0.1);
    expect(blinkAt(100)).toBe(1);
    expect(blinkAt(125)).toBe(1);
    expect(blinkAt(200)).toBeLessThan(1);
    expect(blinkAt(BLINK_MS + 1)).toBe(0);
    expect(BLINK_MS).toBe(260);
    // the closed part holds for two frames of 60 fps
    const held = Array.from({ length: 260 }, (_, ms) => blinkAt(ms)).filter((v) => v === 1).length;
    expect(held).toBeGreaterThanOrEqual(30);
    expect(held).toBeLessThanOrEqual(40);
  });

  it("runs the whole idle sequence and comes round again; a small bubble plays only the quiet clip", () => {
    const f = freshFace(0, () => 0);
    run(f, 0, BRIDGE_MS + 1, true);
    const seen = new Set<number>([f.seq]);
    let last = f.seq;
    const order: number[] = [f.seq];
    for (let t = BRIDGE_MS; t < BRIDGE_MS + 40000; t += 50) {
      faceStep(f, t, true, null, "round", false);
      if (f.seq !== last) {
        last = f.seq;
        order.push(f.seq);
        seen.add(f.seq);
      }
    }
    expect(order.slice(0, 6)).toEqual([0, 1, 2, 3, 4, 0]);
    const small = freshFace(0, () => 0.9);
    run(small, 0, 20000, true, null, "round", true, 50);
    expect(small.seq % IDLE_COMPACT.length).toBe(0);
    expect(COMPACT_BELOW).toBeLessThan(60);
  });

  it("returns to rest in 0.35 s when it stops playing", () => {
    const f = freshFace(0, () => 0);
    run(f, 0, 2000, true);
    faceStep(f, 2016, false, null, "round", false);
    expect(f.mode).toBe("out");
    run(f, 2016, 2016 + BRIDGE_MS + 20, false);
    expect(f.mode).toBe("rest");
    expect(f.out).toEqual(REST_POSE);
  });

  it("glances at the box being typed in: a ball up to 18° across and 14° up, the other shapes 26° and 19°, over two bubble-widths", () => {
    expect(gaze(100, 0, 50)[0]).toBe(1);
    expect(gaze(-25, 0, 50)[0]).toBeCloseTo(-0.25, 9);
    expect(gaze(0, -400, 50)[1]).toBe(1);
    expect(GAZE.ball).toEqual({ yaw: 18, pitch: 14 });
    expect(GAZE.other).toEqual({ yaw: 26, pitch: 19 });
    for (const [shape, g] of [["round", GAZE.ball], ["capsule", GAZE.other]] as const) {
      const f = freshFace(0, () => 0);
      run(f, 0, BRIDGE_MS + 3000, true, [1, 1], shape);
      const base = f.pose;
      expect(f.out[0] - base[0]).toBeCloseTo(g.yaw, 0);
      expect(f.out[1] - base[1]).toBeCloseTo(g.pitch, 0);
    }
  });

  it("keeps a drop's gaze from taking its eyes off the body", () => {
    const f = freshFace(0, () => 0);
    run(f, 0, 4000, true, [1, 1], "round");
    expect(faceMoving(f, 4000)).toBe(true);
  });

  it("a tap plays it for 1.6 s, then it rests again", () => {
    const f = freshFace(0, () => 0);
    tapFace(f, 1000);
    run(f, 1000, 2400, false);
    expect(f.mode).not.toBe("rest");
    run(f, 2400, 3500, false);
    expect(f.mode).toBe("rest");
  });
});

it("knows when the pointer is over a bubble (its box plus 4 px)", () => {
  expect(over(104, 50, 100, 40, 40)).toBe(true);
  expect(over(95, 50, 100, 40, 40)).toBe(false);
  expect(over(140, 84, 100, 40, 40)).toBe(true);
});

describe("the pointer over it leads (2026-12-26: \"needs to look further, all the way\", then \"look even further\")", () => {
  const hover = (f: ReturnType<typeof freshFace>, from: number, to: number, look: [number, number], shape: "round" | "capsule" = "round") => {
    for (let t = from; t <= to; t += 16) faceStep(f, t, true, look, shape, true, true);
  };

  it("is all the way by the bubble's own edge", () => {
    expect(REACH.hover).toBe(0.5);
    expect(gaze(20, 0, 40, REACH.hover)[0]).toBe(1);
    expect(gaze(0, 20, 40, REACH.hover)[1]).toBe(-1);
    expect(gaze(10, 0, 40, REACH.hover)[0]).toBeCloseTo(0.5, 9);
  });

  it("turns 42° across and 31° up toward it, on every shape, whatever the clip is doing", () => {
    expect(GAZE.lead).toEqual({ yaw: 42, pitch: 31 });
    for (const shape of ["round", "capsule"] as const)
      for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const) {
        const f = freshFace(0, () => 0);
        for (let t = 0; t <= 9000; t += 16) {
          faceStep(f, t, true, [x, y], shape, true, true);
          if (t < 800) continue;
          // the quiet clip turns up to 9° on its own: only a slight sway of it is left
          expect(Math.abs(f.out[0] - 42 * x)).toBeLessThan(1.5);
          expect(Math.abs(f.out[1] - 31 * y)).toBeLessThan(1.5);
          expect(Math.abs(f.out[2])).toBeLessThan(1);
        }
      }
  });

  it("follows from one side to the other, and lets go without a jump", () => {
    const f = freshFace(0, () => 0);
    hover(f, 0, 1500, [-1, 0]);
    let last = f.out[0];
    const steps = (from: number, to: number, look: [number, number] | null) => {
      for (let t = from; t <= to; t += 16) {
        faceStep(f, t, !!look, look, "round", true, !!look);
        expect(Math.abs(f.out[0] - last)).toBeLessThan(12);
        last = f.out[0];
      }
    };
    steps(1504, 2500, [1, 0]);
    expect(f.out[0]).toBeGreaterThan(40);
    steps(2512, 4500, null);
    expect(f.out).toEqual(REST_POSE);
    expect(faceMoving(f, 4500)).toBe(false);
  });
});

describe("chasing the pointer (the onboarding bubble)", () => {
  // long enough for every idle clip, whichever it starts on
  const all = IDLE_SEQ.reduce((n, c) => n + CLIPS[c].d * 1000, 0) + 2000;

  it("looks the pointer's way through the whole idle order, without the clips' own spin", () => {
    for (const shape of ["round", "egg"] as const)
      for (const side of [-1, 1]) {
        const f = freshFace(0, () => 0);
        for (let t = 0; t <= all; t += 16) {
          faceStep(f, t, true, [side, 0], shape, false, true);
          if (t < 1000) continue;
          expect(f.out[0] * side).toBeGreaterThan(35);
          expect(Math.abs(f.spin)).toBeLessThan(1);
        }
      }
  });

  it("eases back to idling when the pointer leaves, with no jump", () => {
    const f = freshFace(0, () => 0);
    let t = 0;
    for (; t <= 11000; t += 16) faceStep(f, t, true, [-1, 0], "egg", false, true);
    let last = f.out[0];
    for (; t <= 13000; t += 16) {
      faceStep(f, t, true, null, "egg", false, true);
      expect(Math.abs(f.out[0] - last)).toBeLessThan(12);
      last = f.out[0];
    }
    expect(f.hold).toBe(0);
  });
});
