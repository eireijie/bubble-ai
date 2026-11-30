import { describe, expect, it } from "vitest";
import { BIG_AT, EYE_REST, FRONT, REST, blinkS, bounce, dotAt, idleAt, IDLE_TOTAL, keyed, projectFace, spinYaw } from "./bubbleMath.ts";
import { PHASE_D, START_GRACE, chatState, land, sendAgain, seqLook, seqLookAt, startIncoming, startWork, step, type Seq, type Signals } from "./bubbleSequence.ts";

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

describe("the face on a sphere", () => {
  it("facing you, puts the eyes where the CSS and the worn parts expect them", () => {
    const f = projectFace(0, 0);
    // bubble.css .bub-e: 31% + 11%/2 and 58% + 11%/2 across, 38% + 17%/2 down; BubbleParts EYE_L/EYE_R/EYE_Y
    expect(f.eyes[0].x).toBeCloseTo(0.365, 2);
    expect(f.eyes[1].x).toBeCloseTo(0.635, 2);
    expect(f.eyes[0].y).toBeCloseTo(0.465, 2);
    expect(f.eyes[0].x).toBeCloseTo(EYE_REST[0].x, 9);
    for (const e of f.eyes) {
      expect(e.opacity).toBe(1);
      expect(e.angle).toBeCloseTo(0, 9);
    }
    expect(f.glassX).toBeCloseTo(50, 9);
    expect(f.glassY).toBeCloseTo(54, 9);
    // the wear doesn't move
    const [a, b, c, d, e, g] = f.wear;
    expect([a, b, c, d].map((v) => +v.toFixed(9))).toEqual([1, 0, 0, 1]);
    expect(near(e, 0) && near(g, 0)).toBe(true);
  });

  it("turning right slides both eyes right, the far eye narrower, and leads the glass and rim", () => {
    const f = projectFace(28, 0);
    expect(f.eyes[0].x).toBeGreaterThan(EYE_REST[0].x);
    expect(f.eyes[1].x).toBeGreaterThan(EYE_REST[1].x);
    // the right eye is nearer the edge: squeezed more
    expect(f.eyes[1].sx).toBeLessThan(f.eyes[0].sx);
    expect(f.glassX).toBeGreaterThan(50);
    expect(f.rimTurn).toBeCloseTo(22.4, 6);
  });

  it("looking up lifts the eyes and the glass's bright spot", () => {
    const f = projectFace(0, 14);
    expect(f.eyes[0].y).toBeLessThan(EYE_REST[0].y);
    expect(f.glassY).toBeLessThan(54);
  });

  it("fades the eyes as they go round the back (a spin)", () => {
    const back = projectFace(180, 0);
    expect(back.eyes[0].opacity).toBe(0);
    expect(back.eyes[1].opacity).toBe(0);
    expect(back.wearOpacity).toBe(0);
    const side = projectFace(90, 0);
    // the near eye still shows a little, the far one is gone
    expect(side.eyes[0].opacity).toBeGreaterThan(side.eyes[1].opacity);
  });

  it("roll tips the face about its middle", () => {
    const f = projectFace(0, 0, 20);
    expect(f.eyes[0].y).toBeLessThan(f.eyes[1].y); // clockwise: the right eye drops
    expect(f.eyes[0].angle).toBeCloseTo(20, 6);
  });

  it("carries the wear with the eyes: the matrix maps each resting eye onto where it is now", () => {
    const f = projectFace(REST[0], REST[1], REST[2]);
    const [a, b, c, d, e, g] = f.wear;
    for (let i = 0; i < 2; i++) {
      const p = EYE_REST[i];
      expect(a * p.x + c * p.y + e).toBeCloseTo(f.eyes[i].x, 9);
      expect(b * p.x + d * p.y + g).toBeCloseTo(f.eyes[i].y, 9);
    }
  });
});

describe("small pieces of motion", () => {
  it("blinks shut and open again in about a quarter second", () => {
    expect(blinkS(-0.1)).toBe(0);
    expect(blinkS(0.11)).toBe(1);
    expect(blinkS(0.26)).toBe(0);
    expect(blinkS(0.05)).toBeGreaterThan(0);
  });
  it("eases between keyframes and holds the last one", () => {
    const k = [[0, 0], [1, 10]] as const;
    expect(keyed(k, 0.5)).toBeCloseTo(5, 9);
    expect(keyed(k, 3)).toBe(10);
  });
  it("loops the idle clips B, D, B, B", () => {
    expect(IDLE_TOTAL).toBe(18);
    expect(idleAt(0).clip.d).toBe(4);
    expect(idleAt(4.5).clip.d).toBe(6);
    expect(idleAt(18 + 4.5).t).toBeCloseTo(0.5, 9);
    expect(idleAt(-1).t).toBeGreaterThanOrEqual(0);
  });
  it("hops with a squash on landing and a stretch in the air", () => {
    expect(bounce(0).sy).toBeLessThan(1);
    expect(bounce(0.5).lift).toBeCloseTo(0.3, 9);
    expect(bounce(0.5).sy).toBeGreaterThan(1);
  });
  it("spins one full turn", () => {
    expect(spinYaw(0)).toBe(0);
    expect(spinYaw(1)).toBeCloseTo(360, 9);
  });
  it("floats the three dots one after another", () => {
    const ys = [0, 1, 2].map((i) => dotAt(i, 0.3, 0).y);
    expect(new Set(ys.map((y) => y.toFixed(4))).size).toBe(3);
    for (let t = 0; t < 2.4; t += 0.05) for (let i = 0; i < 3; i++) expect(Math.abs(dotAt(i, t, 0).y)).toBeLessThanOrEqual(0.12 + 1e-9);
    // still dots sit apart where the bubble was, then close in
    expect(dotAt(0, null, 1).x).toBeCloseTo(0.29, 9);
    expect(dotAt(2, null, 0).x).toBeCloseTo(0, 9);
  });
  it("calls 96px and up big", () => {
    expect(BIG_AT).toBe(96);
  });
});

describe("what the bubble does around a message", () => {
  const idle: Signals = { working: false, streaming: false };
  const busy: Signals = { working: true, streaming: false };
  const writing: Signals = { working: true, streaming: true };
  /** run the sequence along in 1/60 s steps with the given signals */
  function run(s: Seq | null, from: number, to: number, sig: Signals): [Seq | null, number] {
    let t = from;
    while (s && t < to) {
      t = Math.min(to, t + 1 / 60);
      s = step(s, t, sig);
    }
    return [s, t];
  }

  it("turns, rolls forward and shrinks into dots, which float for as long as it works", () => {
    let s: Seq | null = startWork(0);
    expect(seqLook("turn", 0, 0).pose).toEqual(REST);
    [s] = run(s, 0, 0.05, busy);
    expect(s?.phase).toBe("turn");
    [s] = run(s, 0.05, 0.4, busy);
    expect(s?.phase).toBe("tumble");
    [s] = run(s, 0.4, 0.75, busy);
    expect(s?.phase).toBe("shrink");
    [s] = run(s, 0.75, 30, busy);
    expect(s?.phase).toBe("dots");
    expect(chatState(s)).toBe("working");
    expect(seqLookAt(s!, 30).morph).toBe(1);
  });

  it("pops back and types while the reply is written, then celebrates when it lands", () => {
    let s: Seq | null = startWork(0);
    let t: number;
    [s, t] = run(s, 0, 5, busy);
    [s, t] = run(s, t, t + 0.2, writing);
    expect(s?.phase).toBe("merge");
    [s, t] = run(s, t, t + 2, writing);
    expect(s?.phase).toBe("typing");
    expect(chatState(s)).toBe("typing");
    s = land(s, t);
    [s, t] = run(s, t, t + 0.05, idle);
    expect(s?.phase).toBe("spin");
    expect(seqLookAt(s!, t).eyes).toBe("happy");
    expect(chatState(s)).toBeNull();
    const rest = PHASE_D.work;
    [s, t] = run(s, t, t + rest.spin! + rest.hop! + 0.1, idle);
    expect(s?.phase).toBe("happy");
    [s, t] = run(s, t, t + rest.happy! + 0.1, idle);
    expect(s?.phase).toBe("neutral");
    expect(seqLookAt(s!, t).eyes).toBeUndefined();
    [s, t] = run(s, t, t + rest.neutral! + rest.back! + 0.1, idle);
    expect(s).toBeNull();
  });

  it("a reply that lands without streaming skips Typing", () => {
    let s: Seq | null = startWork(0);
    let t: number;
    [s, t] = run(s, 0, 3, busy);
    s = land(s, t);
    [s, t] = run(s, t, t + 0.1, idle);
    expect(s?.phase).toBe("merge");
    [s, t] = run(s, t, t + 0.3, idle);
    expect(s?.phase).toBe("spin");
  });

  it("goes back to rest without celebrating when the work stops with no reply", () => {
    let s: Seq | null = startWork(0);
    let t: number;
    [s, t] = run(s, 0, 3, busy);
    [s, t] = run(s, t, t + 1.5, idle);
    expect(s?.phase === "merge" || s?.phase === "back").toBe(true);
    [s, t] = run(s, t, t + 1, idle);
    expect(s).toBeNull();
  });

  it("waits a while for the work to start after you send, then gives up", () => {
    let s: Seq | null = startWork(0);
    [s] = run(s, 0, START_GRACE - 1, idle);
    expect(s?.phase).toBe("dots");
    [s] = run(s, START_GRACE - 1, START_GRACE + 2, idle);
    expect(s).toBeNull();
  });

  it("an agent messaging you hops with happy eyes, holds them, then rests", () => {
    let s: Seq | null = land(null, 0);
    expect(s?.kind).toBe("incoming");
    let t: number;
    [s, t] = run(s, 0, 0.3, idle);
    expect(s?.phase).toBe("hop");
    expect(seqLookAt(s!, t).eyes).toBe("happy");
    [s, t] = run(s, t, t + 3, idle);
    expect(s?.phase).toBe("happy");
    [s] = run(s, t, t + 2.5, idle);
    expect(s).toBeNull();
  });

  it("sending again while it works keeps the same sequence; after it lands starts over", () => {
    const working = { ...startWork(0), phase: "dots" as const };
    expect(sendAgain(working, 5)).toMatchObject({ phase: "dots", startedAt: 0 });
    const done = { ...startWork(0), phase: "happy" as const };
    expect(sendAgain(done, 5)).toMatchObject({ phase: "turn", startedAt: 5 });
    // a second message while it celebrates doesn't restart the celebration
    expect(land(done, 6)).toBe(done);
    expect(land(startIncoming(0), 1).startedAt).toBe(0);
  });

  it("ends facing the rest pose", () => {
    expect(seqLook("back", 1, 0.45).pose).toEqual(REST);
    expect(seqLook("neutral", 0, 0).pose).toEqual(FRONT);
  });
});
