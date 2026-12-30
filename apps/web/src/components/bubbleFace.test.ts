import { describe, expect, it } from "vitest";
import type { Pose } from "./bubbleEyes.ts";
import { BLINK_MS, BRIDGE_MS, CLIPS, COMPACT_BELOW, FRONT_POSE, GAZE, IDLE_COMPACT, IDLE_SEQ, QUIET_MS, REACH, REST_POSE, THERE_MS, blinkAt, blinkClosed, clipPose, clipTurn, faceMoving, faceStep, freshFace, gaze, goHome, midClip, over, quietNext, setHome, tapFace } from "./bubbleFace.ts";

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

  it("starts no full turn while it leads, and one already under way goes on round: no eye goes back the long way", () => {
    // it starts on the clip that ends in a full turn (4.5 to 6.1 s in); the pointer arrives before it, or in the middle of it
    const spins = (arrives: number) => {
      const f = freshFace(0, () => 0.9);
      return Array.from({ length: 388 }, (_, i) => {
        const on = i * 16 >= arrives;
        faceStep(f, i * 16, true, on ? [1, 0] : null, "round", false, on);
        return f.spin;
      });
    };
    expect(Math.max(...spins(1000))).toBe(0);
    const late = spins(5000);
    // on round to the end, never back the way it came
    const round = late.findIndex((v) => v > 359);
    expect(round).toBeGreaterThan(5000 / 16);
    for (let i = 1; i <= round; i++) expect(late[i] - late[i - 1]).toBeGreaterThanOrEqual(0);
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

describe("a pose it is given to hold (the floating bubble's states)", () => {
  const step = (f: ReturnType<typeof freshFace>, t: number, playing = false) => faceStep(f, t, playing, null, "round", false);

  it("rests in it, still", () => {
    const f = freshFace(0, () => 0, [0, -16, 0]);
    for (let t = 0; t < 10000; t += 16) step(f, t);
    expect(f.out).toEqual([0, -16, 0]);
    expect(faceMoving(f, 10000)).toBe(false);
  });

  it("turns to a new one on the 0.35 s bridge back to rest, then is still", () => {
    const f = freshFace(0, () => 0, [0, -16, 0]);
    setHome(f, [6, 18, 0], 1000);
    expect(faceMoving(f, 1000)).toBe(true);
    step(f, 1000 + BRIDGE_MS / 2);
    expect(f.out[1]).toBeGreaterThan(-16);
    expect(f.out[1]).toBeLessThan(18);
    step(f, 1000 + BRIDGE_MS);
    expect(f.out).toEqual([6, 18, 0]);
    expect(faceMoving(f, 1000 + BRIDGE_MS)).toBe(false);
    // the same again starts nothing
    setHome(f, [6, 18, 0], 2000);
    expect(f.mode).toBe("rest");
  });

  it("given one while it plays, goes there when it stops", () => {
    const f = freshFace(0, () => 0);
    run(f, 0, 2000, true);
    setHome(f, [-24, 6, 0], 2000);
    expect(f.mode).toBe("clip");
    run(f, 2000, 2000 + 16 + BRIDGE_MS + 32, false);
    expect(f.mode).toBe("rest");
    expect(f.out).toEqual([-24, 6, 0]);
  });

  it("turns back from where it is put", () => {
    const f = freshFace(0, () => 0, [0, 0, 0]);
    goHome(f, 100, [0, 5, 0]);
    expect(f.pose).toEqual([0, 5, 0]);
    step(f, 100 + BRIDGE_MS);
    expect(f.out).toEqual([0, 0, 0]);
    expect(f.mode).toBe("rest");
  });

  it("keeps the usual rest pose without one", () => {
    expect(freshFace(0, () => 0).home).toEqual(REST_POSE);
  });
});

describe("a calm bubble left alone (an empty chat's, a profile's)", () => {
  it("counts somebody as there for 10 s, and rests 15 to 25 s between quiet turns", () => {
    expect(THERE_MS).toBe(10_000);
    expect(QUIET_MS).toEqual([15_000, 25_000]);
  });

  it("is mid-clip on the way into one and until it is over: not at rest, nor on the way home", () => {
    const f = freshFace(0, () => 0);
    expect(midClip(f, 0, false)).toBe(false);
    faceStep(f, 0, true, null, "round", false);
    expect(f.mode).toBe("in");
    expect(midClip(f, 0, false)).toBe(true);
    run(f, 0, BRIDGE_MS + 20, true);
    expect(f.mode).toBe("clip");
    const ends = f.clipT0 + CLIPS[IDLE_SEQ[f.seq]].d * 1000;
    expect(midClip(f, ends - 1, false)).toBe(true);
    expect(midClip(f, ends, false)).toBe(false);
    faceStep(f, ends, false, null, "round", false);
    expect(f.mode).toBe("out");
    expect(midClip(f, ends, false)).toBe(false);
  });

  it("takes a quiet turn from rest: the quiet clip whole, with its two blinks and small angles, then still", () => {
    for (const compact of [false, true]) {
      // one that was to play the long turn next
      const f = freshFace(0, () => 0.9);
      quietNext(f);
      faceStep(f, 0, true, null, "round", compact);
      let t = 0;
      let blinks = 0;
      let blinkT0 = f.blinkT0;
      while (f.mode !== "rest") {
        t += 16;
        faceStep(f, t, midClip(f, t, compact), null, "round", compact);
        if (f.blinkT0 !== blinkT0) blinks++;
        blinkT0 = f.blinkT0;
        if (f.mode !== "clip") continue;
        expect(Math.abs(f.out[0])).toBeLessThanOrEqual(8.7);
        expect(Math.abs(f.out[1])).toBeLessThanOrEqual(1);
        expect(Math.abs(f.out[2])).toBeLessThanOrEqual(2.5);
        expect(f.spin).toBe(0);
      }
      expect(blinks).toBe(2);
      expect(t).toBeGreaterThan(BRIDGE_MS * 2 + 4000 - 50);
      expect(t).toBeLessThan(BRIDGE_MS * 2 + 4000 + 50);
      expect(f.out).toEqual(REST_POSE);
    }
  });
});

// ---- one clip into the next, and stopping half way round a full turn ----

/** what of a face carries its eyes: where the body's front points (on a ball of radius 1), and the roll */
type Shown = [x: number, y: number, z: number, roll: number];
const shown = ([yaw, pitch, roll]: Pose, spin: number): Shown => {
  const [a, p] = [((yaw + spin) * Math.PI) / 180, (pitch * Math.PI) / 180];
  return [Math.sin(a) * Math.cos(p), Math.sin(p), Math.cos(a) * Math.cos(p), roll];
};
/** how far the front and the roll went between two of them */
const apart = (a: Shown, b: Shown): [front: number, roll: number] => [Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), Math.abs(a[3] - b[3])];
/** the furthest each goes in `frame` ms along samples a millisecond apart, or `most` if that is further */
function furthest(samples: Shown[], frame: number, most: [number, number]): [number, number] {
  const gap = Math.ceil(frame);
  for (let i = gap; i < samples.length; i++) apart(samples[i - gap]!, samples[i]!).forEach((v, k) => (most[k] = Math.max(most[k]!, v)));
  return most;
}
const plus = (a: Pose, b: Pose): Pose => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
/** the most the clips themselves move in a frame, with `by` on top (a gaze) */
const clipsMost = (frame: number, by: Pose = [0, 0, 0]) =>
  Object.values(CLIPS).reduce<[number, number]>((most, c) => {
    const samples = Array.from({ length: c.d * 1000 + 1 }, (_, ms) => {
      const t = clipTurn(c, ms / 1000);
      return shown(plus(t.pose, by), t.spin);
    });
    return furthest(samples, frame, most);
  }, [0, 0]);
/** the usual bridge from `from` to rest at `to`, a millisecond at a time */
function bridge(from: Pose, to: Pose = REST_POSE): Shown[] {
  const f = freshFace(0, () => 0, to);
  goHome(f, 0, from);
  return Array.from({ length: BRIDGE_MS + 1 }, (_, ms) => {
    faceStep(f, ms, false, null, "round", false);
    return shown(f.out, f.spin);
  });
}
/** the face that starts its order at clip `i` */
const startingAt = (i: number) => freshFace(0, () => (i + 0.5) / IDLE_SEQ.length);

describe("from one clip to the next", () => {
  it("never moves further in a frame than the clips and the usual bridge do, two rounds from any clip, on a ball or not", () => {
    for (const [shape, g] of [["round", GAZE.ball], ["capsule", GAZE.other]] as const) {
      // the pointer held to one side and low all along, so each shape has its own turn on top
      const look: [number, number] = [0.5, -0.5];
      const by: Pose = [g.yaw * look[0], g.pitch * look[1], 0];
      const [front, rest] = [plus(FRONT_POSE, by), plus(REST_POSE, by)];
      const most = furthest(bridge(rest, front), 1000 / 60, furthest(bridge(front, rest), 1000 / 60, clipsMost(1000 / 60, by)));
      for (let start = 0; start < IDLE_SEQ.length; start++) {
        const f = startingAt(start);
        [f.gx, f.gy, f.hold, f.yaw, f.pitch] = [look[0], look[1], 1, g.yaw, g.pitch];
        faceStep(f, 0, true, look, shape, false);
        let was = shown(f.out, f.spin);
        let worst: [number, number] = [0, 0];
        let clips = 0;
        let seq = f.seq;
        for (let t = 1000 / 60; t < 70_000 && clips < 2 * IDLE_SEQ.length; t += 1000 / 60) {
          faceStep(f, t, true, look, shape, false);
          const now = shown(f.out, f.spin);
          const s = apart(was, now);
          worst = [Math.max(worst[0], s[0]), Math.max(worst[1], s[1])];
          was = now;
          if (f.seq !== seq) clips++;
          seq = f.seq;
        }
        expect(clips).toBe(2 * IDLE_SEQ.length);
        expect(worst[0], `front, ${shape} from clip ${start}`).toBeLessThanOrEqual(most[0]);
        expect(worst[1], `roll, ${shape} from clip ${start}`).toBeLessThanOrEqual(most[1]);
      }
    }
  });

  /** plays from the top of the order for `ms`, 10 ms at a time: when each clip began, and each blink */
  const played = (ms: number) => {
    const f = startingAt(0);
    const began: [clip: string, at: number][] = [];
    const blinks: number[] = [];
    for (let t = 0; t <= ms; t += 10) {
      faceStep(f, t, true, null, "round", false);
      if (f.mode === "clip" && began[began.length - 1]?.[1] !== f.clipT0) began.push([IDLE_SEQ[f.seq]!, f.clipT0]);
      if (f.blinkT0 > 0 && blinks[blinks.length - 1] !== f.blinkT0) blinks.push(f.blinkT0);
    }
    return { began, blinks };
  };

  it("bridges only between clips that start and end in different poses: B to B, B to A and A to B add no pause", () => {
    const { began } = played(33_000);
    expect(began).toEqual([["B", 350], ["B", 4350], ["D", 8700], ["B", 15_050], ["A", 19_050], ["B", 25_050], ["B", 29_050]]);
    // a round is longer than its clips by the two bridges, into D and out of it
    expect(began[5]![1] - began[0]![1]).toBe(IDLE_SEQ.reduce((n, c) => n + CLIPS[c].d * 1000, 0) + 2 * BRIDGE_MS);
  });

  it("blinks at each clip's own times, counted from when the clip itself begins", () => {
    const starts = [["B", 350], ["B", 4350], ["D", 8700], ["B", 15_050], ["A", 19_050]] as const;
    expect(played(25_000).blinks).toEqual(starts.flatMap(([clip, at]) => CLIPS[clip].blinks.map((b) => Math.round(at + b * 1000))));
  });
});

describe("stopped half way round a full turn", () => {
  /** plays until `ms` into the first clip, 10 ms at a time; returns the time then */
  function playInto(f: ReturnType<typeof freshFace>, ms: number) {
    let t = 0;
    faceStep(f, t, true, null, "round", false);
    while (f.mode !== "clip" || t - f.clipT0 < ms) faceStep(f, (t += 10), true, null, "round", false);
    return t;
  }

  /** plays clip `i` of the order to `ms` into it, then stops: how it goes to rest, 10 ms at a time */
  function stopped(i: number, ms: number) {
    const f = startingAt(i);
    let t = playInto(f, ms);
    const at = t;
    let was = shown(f.out, f.spin);
    const steps: [number, number][] = [];
    let first = "";
    let from: Pose = REST_POSE;
    while (f.mode !== "rest" && t < at + 4000) {
      faceStep(f, (t += 10), false, null, "round", false);
      first ||= f.mode;
      // the pose it left the clip from, for the bridge home
      if (f.mode === "out") from = f.from;
      const now = shown(f.out, f.spin);
      steps.push(apart(was, now));
      was = now;
    }
    return { f, first, from, steps, took: t - at };
  }

  it("finishes the turn, then goes to rest: nothing moves further in a frame than in the clips or on the usual bridge", () => {
    const clips = clipsMost(10);
    for (let ms = 0; ms < CLIPS.A.d * 1000; ms += 50) {
      const { f, first, from, steps, took } = stopped(4, ms);
      const most = furthest(bridge(from), 10, [...clips]);
      expect(Math.max(...steps.map((s) => s[0])), `front, left at ${ms}`).toBeLessThanOrEqual(most[0]);
      expect(Math.max(...steps.map((s) => s[1])), `roll, left at ${ms}`).toBeLessThanOrEqual(most[1]);
      // half way round it stays in the clip; anywhere else in it, it leaves at once
      expect(first, `left at ${ms}`).toBe(ms > 4100 && ms < 5750 ? "clip" : "out");
      expect(took).toBeLessThanOrEqual(1650 + BRIDGE_MS + 20);
      expect([f.mode, f.out, f.spin]).toEqual(["rest", REST_POSE, 0]);
    }
  });

  it("leaves the other clips at once", () => {
    for (const i of [0, 2])
      for (let ms = 0; ms < CLIPS[IDLE_SEQ[i]!].d * 1000; ms += 250) {
        const { first, took } = stopped(i, ms);
        expect(first, `${IDLE_SEQ[i]} left at ${ms}`).toBe("out");
        expect(took).toBeLessThanOrEqual(BRIDGE_MS + 10);
      }
  });

  it("leaves at once when chasing has faded its spin to nothing, and finishes the turn when it has not", () => {
    for (const [look, mode] of [[[1, 0], "out"], [null, "clip"]] as const) {
      const f = startingAt(4);
      let t = 0;
      for (; t <= BRIDGE_MS + 4900; t += 10) faceStep(f, t, true, look && [...look], "egg", false, true);
      faceStep(f, t, false, null, "egg", false, true);
      expect(f.mode).toBe(mode);
    }
  });
});

describe("minutes without a step (nobody could see it)", () => {
  it("is in a clip, at the right moment of it, with that clip's blinks counted", () => {
    // the whole order, the quiet clip alone, and from half way round the full turn
    for (const [start, compact] of [[0, false], [0, true], [4, false]] as const) {
      const f = startingAt(start);
      run(f, 0, BRIDGE_MS + 4900, true, null, "round", compact, 10);
      faceStep(f, 300_000, true, null, "round", compact);
      const order = compact ? IDLE_COMPACT : IDLE_SEQ;
      const c = CLIPS[order[f.seq % order.length]!];
      const at = (300_000 - f.clipT0) / 1000;
      expect(f.mode).toBe("clip");
      expect(at).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThan(c.d);
      f.pose.forEach((v, i) => expect(v).toBeCloseTo(clipPose(c, at)[i]!, 9));
      expect(f.spin).toBe(clipTurn(c, at).spin);
      expect(f.fired).toBe(c.blinks.filter((b) => b <= at).length);
    }
  });

  it("goes home if it is not playing any more, even from half way round", () => {
    const f = startingAt(4);
    run(f, 0, BRIDGE_MS + 4900, true, null, "round", false, 10);
    faceStep(f, 300_000, false, null, "round", false);
    expect(f.mode).toBe("out");
    faceStep(f, 300_000 + BRIDGE_MS, false, null, "round", false);
    expect([f.mode, f.out, f.spin]).toEqual(["rest", REST_POSE, 0]);
  });
});
