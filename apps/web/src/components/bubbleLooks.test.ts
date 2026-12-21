import { describe, expect, it } from "vitest";
import { BUBBLE_SHAPES } from "@bubble-ai/core/src/appearance.ts";
import { DOT_R, MARK, MORPHS, OMEGA, Spring, ZOOM, core, ink, parts, pen, toRadii, type Morph, type MorphIn } from "./bubbleLooks.ts";
import { BLEND_S, Rig, faceNamed } from "./bubbleRig.ts";
import { CYCLE, CYCLE_HOLD, STATES, isFamily, lookOf, nextLook, type BubbleState } from "./bubbleWork.ts";
import { CLIP_DATA } from "./bubbleClips.ts";
import { FACES, type Face } from "./bubbleExpr.ts";
import { eyeGap, eyeRoom } from "./bubbleRim.ts";
import { REST_POSE } from "./bubbleFace.ts";

const full = (kind: Morph, clock = 1, size = 40): MorphIn => ({ amount: 1, kind, outgoing: null, swap: 1, clock, outClock: 0, still: false });
const discs = (m: ReturnType<typeof core>) => m.parts.filter((p) => p.type === "disc");

describe("the springs", () => {
  it("are critically damped at 14 per s (the look swap at 11): they arrive without overshooting", () => {
    expect(OMEGA).toEqual({ amount: 14, swap: 11, spin: 14 });
    const s = new Spring(14, 0);
    s.t = 1;
    let max = 0;
    for (let i = 0; i < 120; i++) {
      s.step(1 / 60);
      max = Math.max(max, s.x);
    }
    expect(max).toBeLessThanOrEqual(1 + 1e-6);
    expect(s.x).toBeGreaterThan(0.999);
    // about a third of a second to be most of the way
    const q = new Spring(14, 0);
    q.t = 1;
    for (let i = 0; i < 20; i++) q.step(1 / 60);
    expect(q.x).toBeGreaterThan(0.9);
  });
});

describe("the five looks (the reference app's numbers)", () => {
  it("the body shrinks to a dot of the look's size: 22, 19, 19, 17 and 20 against its usual 114.27", () => {
    expect(DOT_R).toEqual({ thinking: 22, searching: 19, waiting: 19, writing: 17, sending: 20 });
    expect(MARK).toBeCloseTo(114.2705, 4);
    for (const k of MORPHS) expect(core(full(k), 400).scale).toBeCloseTo(DOT_R[k] / MARK, 1);
    expect(core({ ...full("thinking"), amount: 0 }, 40).scale).toBe(1);
  });

  it("thinking: the body is the middle of three dots, the other two 62 either side, pulsing in a wave of 1.4 s", () => {
    const m = core(full("thinking"), 400);
    const d = discs(m);
    expect(d).toHaveLength(2);
    expect(d.map((p) => Math.abs((p as { x: number }).x))).toEqual([62, 62]);
    // each pulse takes its turn: the two are not in step
    const a = core(full("thinking", 1.233), 400);
    expect((discs(a)[0] as { r: number }).r).toBeGreaterThan((discs(a)[1] as { r: number }).r + 3);
    const b = core(full("thinking", 1.233 + 1.4), 400);
    expect((discs(a)[0] as { r: number }).r).toBeCloseTo((discs(b)[0] as { r: number }).r, 6);
  });

  it("searching: three rings going OUT from the body, 1.3 s each, and fading as they go", () => {
    const r = parts("searching", 1, 0.2, 19).filter((p) => p.type === "ring") as { r: number; w: number; op: number }[];
    expect(r).toHaveLength(3);
    for (let t = 0; t < 2.6; t += 0.1) {
      for (const p of parts("searching", 1, t, 19) as { r: number; w: number; op: number }[]) {
        expect(p.r).toBeGreaterThanOrEqual(19 - 1e-9);
        expect(p.r).toBeLessThanOrEqual(104 + 1e-9);
        expect(p.w).toBeLessThanOrEqual(3.4 + 1e-9);
      }
    }
    // a ring grows over time (no ring pulls in)
    const one = (t: number) => (parts("searching", 1, t, 19)[0] as { r: number }).r;
    expect(one(0.1)).toBeLessThan(one(0.5));
    expect(one(0.5)).toBeLessThan(one(1.0));
    expect(core({ ...full("searching"), clock: 0.65 }, 400).zoom).toBeCloseTo(1, 2);
  });

  it("waiting: five dots circling, nothing else", () => {
    const m = core(full("waiting", 0.5), 400);
    expect(m.parts).toHaveLength(5);
    expect(m.parts.every((p) => p.type === "disc")).toBe(true);
    // 1.7 radians a second, 52 across, squashed to 0.42 in height
    const at = (t: number) => parts("waiting", 1, t, 19) as { x: number; y: number }[];
    for (const p of at(0.7)) expect(Math.hypot(p.x, p.y / 0.42)).toBeCloseTo(52, 4);
    expect(at(0.7)[0].x).not.toBeCloseTo(at(0.8)[0].x, 2);
  });

  it("writing: a small pencil scribbling, then taking its strokes back, 2.5 s a page", () => {
    const m = core(full("writing", 1.0), 400);
    expect(m.parts.some((p) => p.type === "pencil")).toBe(true);
    expect(m.parts.some((p) => p.type === "ink")).toBe(true);
    // the pen goes right over the first 68% of the page and back for the rest
    expect(pen(0).x).toBeCloseTo(-54, 6);
    expect(pen(2500 * 0.68 - 1).x).toBeCloseTo(64, 0);
    expect(pen(2500 * 0.99).x).toBeLessThan(-40);
    expect(pen(1000).rot).toBeGreaterThan(15);
    // the ink is a trail of points, up to 64
    expect(ink(1000).length).toBeGreaterThan(5);
    expect(ink(1600).length).toBeLessThanOrEqual(64);
    // the body carries the pen's point
    expect(Math.abs(core(full("writing", 0.3), 400).dx)).toBeGreaterThan(0);
  });

  it("sending: a dot shoots off to the upper right (1.5 s round) with a ring at the body", () => {
    const at = (r: number) => core({ ...full("sending", r * 1.5), amount: 1 }, 400);
    const flying = at(0.5).parts.find((p) => p.type === "disc") as { x: number; y: number };
    expect(flying.x).toBeGreaterThan(0);
    expect(flying.y).toBeLessThan(0);
    expect(at(0.1).parts.some((p) => p.type === "disc")).toBe(false);
    expect(at(0.25).parts.some((p) => p.type === "ring")).toBe(true);
  });

  it("zooms the whole group in for small bubbles only", () => {
    expect(ZOOM).toEqual({ thinking: 1.5, searching: 1.14, waiting: 1.14, writing: 1.18, sending: 1.12 });
    expect(core(full("thinking"), 24).zoom).toBeCloseTo(1.5, 6);
    expect(core(full("thinking"), 44).zoom).toBeCloseTo(1.5, 6);
    expect(core(full("thinking"), 90).zoom).toBeGreaterThan(1);
    expect(core(full("thinking"), 90).zoom).toBeLessThan(1.5);
    expect(core(full("thinking"), 134).zoom).toBeCloseTo(1, 6);
    expect(core(full("thinking"), 400).zoom).toBeCloseTo(1, 6);
  });

  it("the face shows while the morph is less than half in, and the body is a plain circle from 0.62", () => {
    expect(core({ ...full("thinking"), amount: 0.4 }, 40).face).toBe(true);
    expect(core({ ...full("thinking"), amount: 0.5 }, 40).face).toBe(false);
    expect(core({ ...full("thinking"), amount: 0.62 }, 40).round).toBeCloseTo(1, 6);
    expect(core({ ...full("thinking"), amount: 0.1 }, 40).round).toBeLessThan(0.2);
  });

  it("a still frame (reduced motion) has no pulse and a fixed picture", () => {
    const a = core({ ...full("thinking", 0.3), still: true }, 40);
    const b = core({ ...full("thinking", 1.1), still: true }, 40);
    expect(a.parts).toEqual(b.parts);
    expect(a.dy).toBe(0);
  });
});

describe("the rig", () => {
  const run = (r: Rig, s: number) => {
    let o = r.step(0);
    for (let i = 0; i < Math.round(s * 60); i++) o = r.step(1 / 60);
    return o;
  };
  const rig = (size = 40) => {
    const r = new Rig({ size, seed: 3 });
    r.begin([...REST_POSE] as [number, number, number]);
    return r;
  };

  it("thinking: the body turns half way round and shrinks into the middle dot; the face is gone by then", () => {
    const r = rig();
    r.setState("thinking");
    const early = run(r, 0.05);
    expect(early.morph?.face).toBe(true);
    const o = run(r, 0.8);
    expect(o.morph?.scale).toBeCloseTo(22 / MARK, 1);
    expect(o.morph?.face).toBe(false);
    expect(Math.abs(Math.sin((o.spin * Math.PI) / 180))).toBeLessThan(0.05);
    expect(Math.abs(Math.cos((o.spin * Math.PI) / 180))).toBeGreaterThan(0.99);
    expect(o.pose.every((v) => Math.abs(v) < 1)).toBe(true);
  });

  it("changing look swaps one for the next with the body staying a dot, and ending the work turns it back", () => {
    const r = rig();
    r.setState("thinking");
    run(r, 1);
    r.setState("searching");
    const mid = run(r, 0.05);
    expect(mid.morph?.parts.length).toBeGreaterThan(0);
    const o = run(r, 1);
    expect(o.morph?.parts.every((p) => p.type === "ring")).toBe(true);
    r.setState("idle");
    expect(run(r, 2).morph).toBeNull();
    expect(run(r, 1).resting).toBe(true);
    // it came back front on: a whole turn from where it began
    expect(Math.abs(Math.cos((run(r, 0).spin * Math.PI) / 180))).toBeGreaterThan(0.99);
  });

  it("busy: the clips rotate, a look that comes round again plays another clip, never the one before", () => {
    const r = new Rig({ size: 40, seed: 7 });
    r.begin([...REST_POSE] as [number, number, number]);
    r.setState("working");
    const priv = r as unknown as { lasts: Map<string, string | null> };
    const seen: string[] = [];
    let last: string | null = null;
    for (let i = 0; i < 60 * 60 * 3; i++) {
      const o = r.step(1 / 60);
      const c = priv.lasts.get("working") ?? null;
      if (o.state === "working" && c && c !== last) {
        seen.push(c);
        last = c;
      }
    }
    expect(seen.length).toBeGreaterThanOrEqual(6);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).not.toBe(seen[i - 1]);
    expect(new Set(seen).size).toBeGreaterThanOrEqual(5);
  });

  it("a move into a new clip blends over 0.35 s", () => {
    expect(BLEND_S).toBe(0.35);
  });

  it("done: happy through the two celebration clips (5.5 s), then back to rest", () => {
    const r = rig();
    r.setState("finished");
    expect(run(r, 0.5).face.mix.to).toBe("happy");
    expect(run(r, 4.9).state).toBe("finished");
    expect(run(r, 0.2).state).toBe("idle");
    const o = run(r, 1);
    expect(o.resting).toBe(true);
    expect(o.face.mix).toMatchObject({ to: "neutral" });
  });

  it("done: squashes about the bottom edge", () => {
    const r = rig();
    r.setState("finished");
    const o = run(r, 0.3);
    expect(o.anchor).toBe(-1);
    expect(o.squash[0]).not.toBe(1);
  });

  it("failed: slumps (head down) with a sad face for 3 s, then back to rest", () => {
    const r = rig();
    r.setState("failed");
    const o = run(r, 1.5);
    expect(o.face.mix.to).toBe("sad");
    expect(o.pose[1]).toBeLessThan(-15);
    expect(o.pos[1]).toBeLessThan(-0.1);
    expect(run(r, 1.4).state).toBe("failed");
    expect(run(r, 0.3).state).toBe("idle");
  });

  it("stuck: drowsy, with the sleepy face", () => {
    const r = rig();
    r.setState("drowsy");
    expect(run(r, 1).face.mix.to).toBe("sleepy");
    expect(run(r, 6).state).toBe("drowsy");
  });

  it("waking: a surprised face for 1.6 s, then plain again", () => {
    const r = rig();
    r.setState("waking");
    expect(run(r, 1.2).face.mix.to).toBe("surprised");
    expect(run(r, 0.6).state).toBe("idle");
    expect(run(r, 1).face.mix.to).toBe("neutral");
  });

  it("every clip's faces are faces; clips can call a face by another name", () => {
    expect(faceNamed("strange")).toBe("inspecting");
    expect(faceNamed("inspect")).toBe("inspecting");
    expect(faceNamed("nonsense")).toBe("neutral");
    for (const c of Object.values(CLIP_DATA)) for (const [, f] of c.expr) if (f !== "blink") expect(FACES as readonly string[]).toContain(faceNamed(f));
  });

  it("reduced motion: the end state with no morph and no motion", () => {
    const r = new Rig({ size: 40, still: true });
    r.begin([...REST_POSE] as [number, number, number]);
    r.setState("searching");
    const o = r.settle();
    expect(o.morph?.scale).toBeCloseTo(19 / MARK, 1);
    expect(o.morph?.parts.length).toBe(3);
    const again = r.step(1);
    expect(again.morph?.scale).toBeCloseTo(o.morph!.scale, 6);
    const f = new Rig({ size: 40, still: true });
    f.begin([...REST_POSE] as [number, number, number]);
    f.setState("finished");
    expect(f.settle().face.mix).toMatchObject({ to: "happy", u: 1 });
  });
});

describe("the eyes stay off the rim in every look, on every shape and size", () => {
  const states: BubbleState[] = ["thinking", "searching", "reading", "working", "streaming", "waiting", "writing", "sending", "finished", "failed", "drowsy", "listening", "sleeping", "waking", "curious", "confused", "annoyed"];
  it("zero overlap with the rim at every moment the face shows, for every state", () => {
    for (const size of [24, 132]) {
      const g = eyeGap(size);
      for (const shape of BUBBLE_SHAPES) {
        for (const st of states) {
          const r = new Rig({ size, seed: 5 });
          r.begin([...REST_POSE] as [number, number, number]);
          r.setState(st);
          // the state's own length, sampled every 1/8 s (the done clips go on for 5.5 s, a busy clip for up to 8)
          const secs = STATES[st].next ? 6 : 10;
          for (let i = 0; i < secs * 8; i++) {
            const o = r.step(1 / 8);
            if (o.morph && !o.morph.face) continue;
            const room = eyeRoom(shape, size, o.pose, "open", o.blink, true, o.face.mix);
            expect(room, `${shape} ${size}px ${st} at ${(i / 8).toFixed(2)}s`).toBeGreaterThanOrEqual(g - 0.0015);
          }
        }
      }
    }
  }, 120000);
});

void toRadii;
void (null as unknown as Face);

describe("while it works, it never holds one look (owner: cycle, never the same for 5-10 s)", () => {
  const tools: Record<string, BubbleState> = { thinking: "thinking", searching: "searching", reading: "reading", working: "working", waiting: "waiting", writing: "writing", sending: "sending", streaming: "streaming" };
  for (const [name, st] of Object.entries(tools)) {
    it(`${name}: nothing holds for more than 5 s over 90 s, nothing twice in a row, and it leads with its own`, () => {
      const r = new Rig({ size: 40, seed: 11 });
      r.begin([...REST_POSE] as [number, number, number]);
      r.setState(st);
      // a look, or a clip of the busy and writing-the-reply looks, is one thing shown
      let shown = "";
      let since = 0;
      const looks: string[] = [];
      const things: string[] = [];
      let longest = 0;
      for (let i = 0; i <= 90 * 60; i++) {
        const o = r.step(1 / 60);
        expect(o.primary).toBe(st);
        const thing = isFamily(o.state) ? `${o.state}:${o.clip}` : o.state;
        if (thing !== shown) {
          shown = thing;
          things.push(thing);
          if (looks[looks.length - 1] !== o.state) looks.push(o.state);
          since = i;
        }
        longest = Math.max(longest, (i - since) / 60);
      }
      expect(looks[0]).toBe(lookOf(st));
      for (let i = 1; i < things.length; i++) expect(things[i]).not.toBe(things[i - 1]);
      expect(longest).toBeLessThanOrEqual(CYCLE_HOLD + 0.1);
      expect(longest).toBeLessThanOrEqual(5.1);
      if (isFamily(st)) {
        // busy work and writing the reply stay in their own look and keep changing clips
        expect(new Set(looks)).toEqual(new Set([lookOf(st)]));
        expect(new Set(things).size).toBeGreaterThanOrEqual(3);
      } else {
        // the others go round every working look
        expect(new Set(looks)).toEqual(new Set(CYCLE));
      }
    });
  }

  it("a new kind of work leads at once, and the order goes on from there", () => {
    const r = new Rig({ size: 40, seed: 2 });
    r.begin([...REST_POSE] as [number, number, number]);
    r.setState("thinking");
    for (let i = 0; i < 60; i++) r.step(1 / 60);
    r.setState("writing");
    expect(r.step(0).state).toBe("writing");
    expect(nextLook("writing")).toBe("sending");
    expect(CYCLE).toEqual(["thinking", "searching", "working", "waiting", "writing", "sending", "streaming"]);
  });

  it("done, failed and drowsy are not cycled, and reduced motion keeps its end state", () => {
    for (const st of ["finished", "failed", "drowsy"] as BubbleState[]) {
      const r = new Rig({ size: 40, seed: 3 });
      r.begin([...REST_POSE] as [number, number, number]);
      r.setState(st);
      for (let i = 0; i < 60 * 2; i++) expect(r.step(1 / 60).state).toBe(st);
    }
    const r = new Rig({ size: 40, still: true });
    r.begin([...REST_POSE] as [number, number, number]);
    r.setState("searching");
    r.settle();
    for (let i = 0; i < 60 * 20; i++) expect(r.step(1 / 60).state).toBe("searching");
  });

  it("the morph between looks is the springy one: the body does not jump", () => {
    const r = new Rig({ size: 40, seed: 5 });
    r.begin([...REST_POSE] as [number, number, number]);
    r.setState("searching");
    let prev = r.step(1 / 60).morph?.scale ?? 1;
    for (let i = 0; i < 60 * 12; i++) {
      const s = r.step(1 / 60).morph?.scale ?? 1;
      expect(Math.abs(s - prev)).toBeLessThan(0.08);
      prev = s;
    }
  });
});
