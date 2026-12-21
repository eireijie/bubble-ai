import { describe, expect, it } from "vitest";
import { BIG_AT, FRONT, REST, blinkS, bounce, dotAt, glassFor, spinYaw } from "./bubbleMath.ts";
import { POP_S, dotPx, pop } from "./bubbleFx.ts";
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
  it("rests turned up and to the right, as the reference app's rest rotation (33.3° across, 15.9° up, rolled 25.4° anticlockwise)", () => {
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
  const busy: Signals = { working: true, streaming: false, tool: "WebSearch", progress: "1" };
  const writing: Signals = { working: true, streaming: true, tool: null, progress: "2" };
  /** run the sequence along in 1/60 s steps with the given signals */
  function run(s: Seq | null, from: number, to: number, sig: Signals): [Seq | null, number] {
    let t = from;
    while (s && t < to) {
      t = Math.min(to, t + 1 / 60);
      s = step(s, t, sig);
    }
    return [s, t];
  }

  it("pops in under your message and goes straight into the look for what it is doing", () => {
    let s: Seq | null = startWork(0);
    expect(seqLookAt(s, 0)).toMatchObject({ state: "thinking", appear: 0 });
    [s] = run(s, 0, 0.1, idle);
    expect(s?.phase).toBe("turn");
    [s] = run(s, 0.1, 1, busy);
    expect(s?.phase).toBe("work");
    expect(s?.look).toBe("searching");
    expect(chatState(s)).toBe("working");
    expect(seqLookAt(s!, 1).state).toBe("searching");
  });

  it("changes look as the work does, and writes the reply last", () => {
    let s: Seq | null = startWork(0);
    let t: number;
    [s, t] = run(s, 0, 1, { working: true, streaming: false, tool: null, progress: "0" });
    expect(s?.look).toBe("thinking");
    [s, t] = run(s, t, t + 1, { working: true, streaming: false, tool: "Read", progress: "1" });
    expect(s?.look).toBe("reading");
    [s, t] = run(s, t, t + 1, { working: true, streaming: false, tool: "Edit", progress: "2" });
    expect(s?.look).toBe("writing");
    [s, t] = run(s, t, t + 2, writing);
    expect(s?.look).toBe("streaming");
    // words streaming in is not the reply landing: the avatar stays
    expect(chatState(s)).toBe("working");
  });

  it("celebrates for 5.5 s when the reply lands and the avatar is gone at once", () => {
    let s: Seq | null = startWork(0);
    let t: number;
    [s, t] = run(s, 0, 5, busy);
    s = land(s, t);
    expect(chatState(s)).toBeNull();
    [s, t] = run(s, t, t + 0.05, idle);
    expect(s?.phase).toBe("done");
    expect(seqLookAt(s!, t).state).toBe("finished");
    [s, t] = run(s, t, t + PHASE_D.work.done! - 0.2, idle);
    expect(s?.phase).toBe("done");
    [s] = run(s, t, t + 0.4, idle);
    expect(s).toBeNull();
  });

  it("a reply that lands before it got going still pops in and goes to work for a moment", () => {
    let s: Seq | null = startWork(0);
    let t: number;
    [s, t] = run(s, 0, 0.1, idle);
    s = land(s, t);
    [s, t] = run(s, t, t + 0.2, idle);
    expect(s?.phase).toBe("work");
    [s, t] = run(s, t, t + 0.25, idle);
    expect(s?.phase).toBe("done");
  });

  it("slumps with a sad face when the work stops with no reply, for 3 s", () => {
    let s: Seq | null = startWork(0);
    let t: number;
    [s, t] = run(s, 0, 3, busy);
    [s, t] = run(s, t, t + 1.5, idle);
    expect(s?.phase).toBe("failed");
    expect(seqLookAt(s!, t).state).toBe("failed");
    [s, t] = run(s, t, t + 2.4, idle);
    expect(s?.phase).toBe("failed");
    [s] = run(s, t, t + 1, idle);
    expect(s).toBeNull();
  });

  it("a run that fails slumps too", () => {
    let s: Seq | null = startWork(0);
    [s] = run(s, 0, 2, busy);
    [s] = run(s, 2, 2.1, { working: true, streaming: false, failed: true });
    expect(s?.phase).toBe("failed");
  });

  it("dozes off when it has sat on one thing for two minutes", () => {
    let s: Seq | null = startWork(0);
    [s] = run(s, 0, 100, busy);
    expect(s?.look).toBe("searching");
    [s] = run(s, 100, 125, busy);
    expect(s?.look).toBe("drowsy");
    // anything new wakes it
    [s] = run(s, 125, 126, { ...busy, progress: "2" });
    expect(s?.look).toBe("searching");
  });

  it("waits a while for the work to start after you send, then gives up", () => {
    let s: Seq | null = startWork(0);
    [s] = run(s, 0, START_GRACE - 1, idle);
    expect(s?.phase).toBe("work");
    [s] = run(s, START_GRACE - 1, START_GRACE + 4, idle);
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
    const working = { ...startWork(0), phase: "work" as const };
    expect(sendAgain(working, 5)).toMatchObject({ phase: "work", startedAt: 0 });
    const done = { ...startWork(0), phase: "done" as const };
    expect(sendAgain(done, 5)).toMatchObject({ phase: "turn", startedAt: 5 });
    // a second message while it celebrates doesn't restart the celebration
    expect(land(done, 6)).toBe(done);
    expect(land(startIncoming(0), 1).startedAt).toBe(0);
  });

  it("an incoming hop ends facing the rest pose", () => {
    expect(seqLook("back", 1, 0.45, "incoming").pose).toEqual(REST);
    expect(seqLook("neutral", 0, 0, "incoming").pose).toEqual(FRONT);
  });
});

describe("the pop of the active avatar (bubbleFx.ts)", () => {
  it("pops from half size in 180 ms", () => {
    expect(pop(0)).toEqual({ s: 0.5, op: 0 });
    expect(pop(POP_S)).toEqual({ s: 1, op: 1 });
    expect(pop(0.09).s).toBeGreaterThan(0.5);
    expect(pop(0.09).s).toBeLessThan(1);
    expect(dotPx(24)).toBeCloseTo(24 * 0.26, 9);
    expect(dotPx(10)).toBe(5);
  });
});
