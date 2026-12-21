import { describe, expect, it } from "vitest";
import { BIG_AT, FRONT, REST, blinkS, bounce, dotAt, glassFor, spinYaw } from "./bubbleMath.ts";
import { DOT, FORM_S, MERGE_S, POP_S, dotPx, fxAt, splitFx } from "./bubbleFx.ts";
import { PHASE_D, START_GRACE, chatState, land, sendAgain, seqLook, seqLookAt, startIncoming, startWork, step, type Seq, type Signals } from "./bubbleSequence.ts";

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

describe("the glass's shine and rim turn with the face", () => {
  it("facing you, the shine is in the middle", () => {
    const f = glassFor(0, 0);
    expect(f.glassX).toBeCloseTo(50, 9);
    expect(f.glassY).toBeCloseTo(54, 9);
  });
  it("turning right leads the shine and the rim; looking up lifts the shine", () => {
    const f = glassFor(28, 0);
    expect(f.glassX).toBeGreaterThan(50);
    expect(f.rimTurn).toBeCloseTo(22.4, 6);
    expect(glassFor(0, 14).glassY).toBeLessThan(54);
  });
  it("rests turned up and to the right, as Grok's rest rotation (33.3° across, 15.9° up, rolled 25.4° anticlockwise)", () => {
    expect(REST[0]).toBeCloseTo(33.293, 3);
    expect(REST[1]).toBeCloseTo(15.896, 3);
    expect(REST[2]).toBeCloseTo(-25.385, 3);
  });
});

describe("small pieces of motion", () => {
  it("blinks shut and open again in about a quarter second", () => {
    expect(blinkS(-0.1)).toBe(0);
    expect(blinkS(0.11)).toBe(1);
    expect(blinkS(0.26)).toBe(0);
    expect(blinkS(0.05)).toBeGreaterThan(0);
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

  it("faces you and pops in, splits into the dots, which float for as long as it works", () => {
    let s: Seq | null = startWork(0);
    expect(seqLook("turn", 0, 0).pose).toEqual(REST);
    expect(seqLookAt(s, 0).fx).toEqual({ kind: "pop", q: 0 });
    [s] = run(s, 0, 0.05, idle);
    expect(s?.phase).toBe("turn");
    // nothing shows yet that it works: the whole 0.9 s turn plays
    [s] = run(s, 0.05, 0.85, idle);
    expect(s?.phase).toBe("turn");
    [s] = run(s, 0.85, 1, idle);
    expect(s?.phase).toBe("dots");
    [s] = run(s, 1, 30, busy);
    expect(s?.phase).toBe("dots");
    expect(chatState(s)).toBe("working");
    expect(seqLookAt(s!, 30).fx?.kind).toBe("split");
    expect(seqLookAt(s!, 30).pose).toEqual(FRONT);
  });

  it("splits as soon as it is clearly working, without waiting out the turn", () => {
    let s: Seq | null = startWork(0);
    [s] = run(s, 0, 0.2, busy);
    expect(s?.phase).toBe("turn");
    [s] = run(s, 0.2, 0.7, busy);
    expect(s?.phase).toBe("dots");
  });

  it("re-forms happy when the reply lands, holds the joy, blinks and rests; the avatar is gone at once", () => {
    let s: Seq | null = startWork(0);
    let t: number;
    [s, t] = run(s, 0, 5, busy);
    // words streaming in is not the reply landing: the dots keep going
    [s, t] = run(s, t, t + 2, writing);
    expect(s?.phase).toBe("dots");
    expect(chatState(s)).toBe("working");
    s = land(s, t);
    expect(chatState(s)).toBeNull();
    [s, t] = run(s, t, t + 0.05, idle);
    expect(s?.phase).toBe("form");
    expect(seqLookAt(s!, t).eyes).toBe("happy");
    expect(seqLookAt(s!, t).fx?.kind).toBe("form");
    const d = PHASE_D.work;
    [s, t] = run(s, t, t + d.form! + 0.05, idle);
    expect(s?.phase).toBe("happy");
    expect(seqLookAt(s!, t).eyes).toBe("happy");
    [s, t] = run(s, t, t + d.happy! + 0.05, idle);
    expect(s?.phase).toBe("neutral");
    expect(seqLookAt(s!, t).eyes).toBeUndefined();
    expect(seqLookAt(s!, t).blinkAt).toBe(0);
    [s, t] = run(s, t, t + d.neutral! + d.back! + 0.1, idle);
    expect(s).toBeNull();
  });

  it("a reply that lands before the dots had their moment still shows them briefly", () => {
    let s: Seq | null = startWork(0);
    let t: number;
    [s, t] = run(s, 0, 0.1, idle);
    s = land(s, t);
    [s, t] = run(s, t, t + 0.2, idle);
    expect(s?.phase).toBe("turn");
    [s, t] = run(s, t, t + 0.7, idle);
    expect(s?.phase).toBe("dots");
    [s, t] = run(s, t, t + 0.7, idle);
    expect(s?.phase).toBe("form");
  });

  it("goes back to rest without celebrating when the work stops with no reply", () => {
    let s: Seq | null = startWork(0);
    let t: number;
    [s, t] = run(s, 0, 3, busy);
    [s, t] = run(s, t, t + 1.5, idle);
    expect(s?.phase === "merge" || s?.phase === "back").toBe(true);
    expect(seqLookAt(startWork(0), 0).eyes).toBeUndefined();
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

describe("the working look (bubbleFx.ts)", () => {
  it("pops from half size in 180 ms", () => {
    expect(fxAt("pop", 0)).toMatchObject({ sx: 0.5, sy: 0.5, body: 0, dots: null });
    expect(fxAt("pop", POP_S)).toMatchObject({ sx: 1, sy: 1, body: 1, eye: 1 });
    expect(fxAt("pop", 0.09).sx).toBeGreaterThan(0.5);
    expect(fxAt("pop", 0.09).sx).toBeLessThan(1);
  });

  it("splits into three dots: the body shrinks to 0.4 and fades while the dots spread to 0.36 apart", () => {
    const f = fxAt("split", 5);
    expect(f.sx).toBeCloseTo(0.4, 9);
    expect(f.body).toBeCloseTo(0, 9);
    expect(f.eye).toBe(0);
    expect(f.dots).toHaveLength(3);
    expect(f.dots![1].x).toBeCloseTo(0.5, 9);
    expect(f.dots![0].x).toBeCloseTo(0.5 - DOT.gap, 9);
    expect(f.dots![2].x).toBeCloseTo(0.5 + DOT.gap, 9);
    // at the start the dots are still on top of each other and the body is whole
    const s0 = fxAt("split", 0);
    expect(s0.body).toBe(1);
    expect(s0.dots).toBeNull();
  });

  it("bobs the dots in a wave, one after another, within 0.08 of the bubble", () => {
    const ys = [0, 1, 2].map((i) => fxAt("split", 1.1).dots![i].y);
    expect(new Set(ys.map((y) => y.toFixed(3))).size).toBeGreaterThan(1);
    for (let q = 0.3; q < 4; q += 0.05) for (const d of fxAt("split", q).dots!) {
      expect(d.y).toBeGreaterThanOrEqual(0.5 - 0.08 - 1e-9);
      expect(d.y).toBeLessThanOrEqual(0.5 + 1e-9);
      expect(d.s).toBeLessThanOrEqual(DOT.d * 1.38 + 1e-9);
      expect(d.op).toBeGreaterThanOrEqual(0.5 - 1e-9);
    }
    // one round takes 1.05 s
    const a = fxAt("split", 1.0).dots![0];
    const b = fxAt("split", 1.0 + DOT.wave).dots![0];
    expect(a.y).toBeCloseTo(b.y, 9);
  });

  it("with no time (reduced motion) the dots sit still side by side", () => {
    const d = splitFx(1, null).dots!;
    expect(d.map((x) => x.y)).toEqual([0.5, 0.5, 0.5]);
    expect(d.map((x) => x.op)).toEqual([1, 1, 1]);
    expect(d[0].s).toBeCloseTo(DOT.d, 9);
  });

  it("re-forms in 650 ms with happy eyes and a squash and stretch that ends at rest", () => {
    expect(FORM_S).toBe(0.65);
    const f0 = fxAt("form", 0);
    expect(f0).toMatchObject({ sx: 0.45, sy: 0.45, happy: true });
    expect(f0.dots![0].op).toBe(1);
    // taller than wide on the way up, wider than tall on the first stretch
    const f1 = fxAt("form", 0.3 * FORM_S);
    expect(f1.sx).toBeCloseTo(1.14, 9);
    expect(f1.sy).toBeCloseTo(0.84, 9);
    const f2 = fxAt("form", 0.55 * FORM_S);
    expect(f2.sy).toBeGreaterThan(f2.sx);
    const end = fxAt("form", FORM_S);
    expect([end.sx, end.sy]).toEqual([1, 1]);
    expect(end.body).toBe(1);
    expect(end.eye).toBe(1);
    expect(end.dots!.every((d) => d.op === 0)).toBe(true);
  });

  it("closing up with no reply has no joy and no bounce", () => {
    const f = fxAt("merge", 0.1);
    expect(f.happy).toBe(false);
    const end = fxAt("merge", MERGE_S);
    expect([end.sx, end.sy, end.body, end.eye]).toEqual([1, 1, 1, 1]);
    expect(dotPx(24)).toBeCloseTo(24 * DOT.d, 9);
    expect(dotPx(10)).toBe(5);
  });
});
