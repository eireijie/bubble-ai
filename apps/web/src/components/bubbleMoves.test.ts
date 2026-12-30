import { beforeEach, describe, expect, it } from "vitest";
import { BUBBLE_SHAPES } from "@bubble-ai/core/src/appearance.ts";
import { CLIP_DATA } from "./bubbleClips.ts";
import { eyeOutlines } from "./bubbleEyes.ts";
import { placedEyes } from "./bubbleRim.ts";
import { CLIPS as IDLE_CLIPS, REST_POSE } from "./bubbleFace.ts";
import { MOVES, RESTS, SEG_MAX, claim, hashSeed, pieceAt, resetPieces, type Segment } from "./bubbleMoves.ts";
import { Rig, planFor, type RigOut } from "./bubbleRig.ts";
import { STATES, WORKING, type BubbleState } from "./bubbleWork.ts";

const FPS = 30;
const rigOf = (who: string, st: BubbleState, size = 40) => {
  const r = new Rig({ size, seed: hashSeed(who) });
  r.begin([...REST_POSE] as [number, number, number]);
  r.setState(st);
  return r;
};
/** what is on screen, rounded so two looks that cannot be told apart are equal */
const picture = (o: RigOut) =>
  JSON.stringify([
    o.pose.map((v) => Math.round((v + o.spin) / 2)),
    o.pos.map((v) => Math.round(v * 40)),
    o.squash.map((v) => Math.round(v * 40)),
    Math.round(o.zoom * 40),
    o.face.mix.to,
    o.blink > 0.5,
    o.morph ? [Math.round(o.morph.scale * 40), o.morph.parts.map((p) => JSON.stringify(p, (_, v) => (typeof v === "number" ? Math.round(v) : v)))] : 0,
  ]);
function timeline(who: string, st: BubbleState, from: number, secs: number): RigOut[] {
  const r = rigOf(who, st);
  return Array.from({ length: secs * FPS }, (_, i) => r.step(1 / FPS, from + i / FPS));
}
const AGENTS = ["juno", "max", "iris", "otto", "a_9f3k2", "a_9f3k3"];

describe("each agent goes its own way", () => {
  it("two agents on the same work never share a look timeline over 60 s", () => {
    for (const st of WORKING) {
      for (const from of [5, 1234.5]) {
        const lines = AGENTS.map((a) => timeline(a, st, from, 60).map(picture));
        for (let i = 0; i < lines.length; i++)
          for (let j = i + 1; j < lines.length; j++) {
            const same = lines[i].filter((p, n) => p === lines[j][n]).length / lines[i].length;
            // both at rest or both facing front for a moment is fine; in step is not
            expect(same, `${st}: ${AGENTS[i]} and ${AGENTS[j]} from ${from}`).toBeLessThan(0.35);
          }
      }
    }
  }, 60000);

  it("one agent in two places matches itself, even when one bubble appears later and at another size", () => {
    for (const st of WORKING) {
      const a = rigOf("juno", st, 40);
      const b = rigOf("juno", st, 96);
      for (let i = 0; i < 90 * FPS; i++) {
        const now = 100 + i / FPS;
        const x = a.step(1 / FPS, now);
        if (i < 7 * FPS) continue;
        const y = b.step(1 / FPS, now);
        // after its blend in, it is the same picture
        if (i < 8 * FPS) continue;
        expect(y.clip, st).toBe(x.clip);
        expect(y.pose[0] + y.spin).toBeCloseTo(x.pose[0] + x.spin, 3);
        expect(y.pose[1]).toBeCloseTo(x.pose[1], 3);
        expect(y.pose[2]).toBeCloseTo(x.pose[2], 3);
        expect(y.face.mix.to).toBe(x.face.mix.to);
        expect(y.morph?.parts.length ?? 0).toBe(x.morph?.parts.length ?? 0);
      }
    }
  }, 60000);

  it("agents go through the moves in their own order", () => {
    for (const st of WORKING) {
      const order = AGENTS.map((a) => {
        const p = planFor(hashSeed(a), st);
        return p.segments.map((g) => g.clip).join();
      });
      expect(new Set(order).size).toBe(AGENTS.length);
    }
  });
});

describe("the eyes always show", () => {
  it("in every working look except the three dots and the pencil (and for the moment they are behind in a 3D roll)", () => {
    for (const st of WORKING) {
      const r = rigOf("max", st);
      let hidden = 0;
      for (let i = 0; i < 180 * FPS; i++) {
        const o = r.step(1 / FPS, i / FPS);
        const look = !!o.morph && !o.morph.face;
        if (look) expect(st === "thinking" || st === "writing", `${st} has no face`).toBe(true);
        let none = false;
        if (!look && i % 3 === 0) none = BUBBLE_SHAPES.some((shape) => eyeOutlines(shape, [o.pose[0] + o.spin, o.pose[1], o.pose[2]], o.blink, "open", false, o.face.mix).every((e) => !e));
        if (none) {
          expect(o.clip, `${st} eyes gone at ${(i / FPS).toFixed(2)}`).toBe("roll");
          hidden += 3 / FPS;
        }
      }
      // each roll hides them well under a second
      expect(hidden).toBeLessThan(8);
    }
  }, 60000);
});

describe("no flat full turn", () => {
  it("no clip or move rolls in the plane more than a tilt", () => {
    for (const c of Object.values(CLIP_DATA)) for (const k of c.rot) expect(Math.abs(k[3])).toBeLessThanOrEqual(45);
    for (const c of Object.values(IDLE_CLIPS)) for (const k of c.keys) expect(Math.abs(k[3])).toBeLessThanOrEqual(45);
    for (const m of Object.values(MOVES)) for (const k of m.keys) expect(Math.abs(k.roll ?? 0)).toBeLessThanOrEqual(30);
  });
  it("only the 3D roll goes all the way round, and it is now and then", () => {
    for (const [name, m] of Object.entries(MOVES)) if (name !== "roll") for (const k of m.keys) expect(Math.abs(k.yaw ?? 0), name).toBeLessThanOrEqual(45);
    for (const st of WORKING) {
      const p = planFor(hashSeed("juno"), st);
      const rolls = p.segments.filter((g) => g.clip === "roll").map((g) => g.at);
      expect(rolls.length).toBeGreaterThan(0);
      for (let i = 1; i < rolls.length; i++) expect(rolls[i] - rolls[i - 1]).toBeGreaterThan(25);
    }
  });
});

describe("every look belongs to its kind of work", () => {
  it("plays only that kind's moves, the rests and the roll; the pencil only for editing, the dots only for thinking", () => {
    for (const st of WORKING) {
      const allowed = new Set<string>([...STATES[st].clips, ...RESTS, "roll", ...(STATES[st].morph ? ["B"] : [])]);
      for (const a of AGENTS) {
        const p = planFor(hashSeed(a), st);
        for (const g of p.segments) expect(allowed.has(g.clip), `${st} plays ${g.clip}`).toBe(true);
        for (const c of STATES[st].clips) expect(p.segments.some((g) => g.clip === c)).toBe(true);
        expect(p.segments.some((g) => g.morph)).toBe(st === "thinking" || st === "writing");
      }
      const parts = new Set(timeline("iris", st, 0, 60).flatMap((o) => o.morph?.parts.map((q) => q.type) ?? []));
      expect(parts.has("pencil")).toBe(st === "writing");
      expect(parts.has("disc")).toBe(st === "thinking");
    }
  }, 60000);
});

describe("calm", () => {
  it("rests often: short stretches where it only blinks and glances", () => {
    for (const st of WORKING) {
      const p = planFor(hashSeed("otto"), st);
      const rests = p.segments.filter((g) => (RESTS as readonly string[]).includes(g.clip as string));
      const rested = rests.reduce((n, g) => n + g.dur, 0);
      // the dots and pencil looks take about half the time of their states
      expect(rested / p.total, st).toBeGreaterThan(STATES[st].morph ? 0.07 : 0.18);
      expect(rested / p.total, st).toBeLessThan(0.5);
    }
  });
  it("nothing is shown for more than 5 s, and nothing twice running", () => {
    for (const st of WORKING)
      for (const a of AGENTS) {
        const s = planFor(hashSeed(a), st).segments;
        for (let i = 0; i < s.length; i++) {
          expect(s[i].dur).toBeLessThanOrEqual(SEG_MAX);
          const next = s[(i + 1) % s.length];
          if (i < s.length - 1) expect(next.clip === s[i].clip && next.morph === s[i].morph).toBe(false);
        }
      }
  });
  it("the body never holds one identical pose for more than 5 s", () => {
    for (const st of WORKING) {
      let prev = "";
      let since = 0;
      timeline("juno", st, 50, 120).forEach((o, i) => {
        const p = picture(o);
        if (p !== prev) [prev, since] = [p, i];
        expect((i - since) / FPS, st).toBeLessThanOrEqual(5);
      });
    }
  }, 60000);
  it("never jumps: from one move to the next the body eases", () => {
    for (const st of WORKING) {
      const line = timeline("max", st, 0, 90);
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1];
        const b = line[i];
        if (a.clip === "roll" || b.clip === "roll") continue;
        for (let k = 0; k < 3; k++) {
          const d = ((((b.pose[k] - a.pose[k]) % 360) + 540) % 360) - 180;
          expect(Math.abs(d), `${st} ${a.clip} to ${b.clip}`).toBeLessThan(14);
        }
        expect(Math.abs(b.zoom - a.zoom)).toBeLessThan(0.08);
      }
    }
  }, 60000);
});

/** a different moment each time, far enough apart that each is its own piece of work */
const STARTS = Array.from({ length: 12 }, (_, i) => 10 + i * 97.3);

describe("thinking opens on the dots, editing on the pencil", () => {
  for (const [st, part] of [["thinking", "disc"], ["writing", "pencil"]] as const)
    it(`${st}: every agent, every time`, () => {
      for (const a of AGENTS)
        for (const from of STARTS.slice(0, 5)) {
          timeline(a, st, from, 3).forEach((o, i) => {
            if (i / FPS < 0.6) return;
            expect(o.morph?.parts.some((q) => q.type === part), `${a} from ${from} at ${(i / FPS).toFixed(2)}`).toBe(true);
            expect(o.morph?.face).toBe(false);
          });
        }
    });
  it("agents that start thinking at the same moment do not pulse alike", () => {
    const lines = AGENTS.map((a) => timeline(a, "thinking", 5000, 3).slice(20).map(picture));
    for (let i = 0; i < lines.length; i++)
      for (let j = i + 1; j < lines.length; j++) expect(lines[i].filter((p, n) => p === lines[j][n]).length / lines[i].length, `${AGENTS[i]} and ${AGENTS[j]}`).toBeLessThan(0.35);
  });
  it("then it goes its own way, and differently the next time", () => {
    const after = (from: number) => timeline("juno", "thinking", from, 30).slice(8 * FPS).map((o) => o.clip).join();
    expect(new Set(STARTS.slice(0, 4).map(after)).size).toBeGreaterThan(1);
  });
});

describe("searching is mostly plain eyes", () => {
  it("the unequal inspecting eyes are there, but a quarter of the time or less", () => {
    for (const a of AGENTS) {
      const line = [...timeline(a, "searching", 30, 90), ...timeline(a, "searching", 900, 90)];
      const share = line.filter((o) => o.face.mix.to === "inspecting").length / line.length;
      expect(share, a).toBeGreaterThan(0.02);
      expect(share, a).toBeLessThanOrEqual(0.25);
    }
  });
});

describe("the 3D roll is quick and never early", () => {
  it("none in the first 8 s of a piece of work", () => {
    for (const st of WORKING)
      for (const a of AGENTS) {
        const p = planFor(hashSeed(a), st);
        const early: string[] = [];
        // every place a piece can be taken up at
        for (let pick = 0; pick < p.segments.length; pick++) for (let t = 0; t < 8; t += 0.2) if (pieceAt(p, t, pick).seg.clip === "roll") early.push(`${pick} at ${t.toFixed(1)}`);
        expect(early, `${a} ${st}`).toEqual([]);
      }
  }, 60000);
  it("the eyes are out of sight for 0.7 s at most, on every shape", () => {
    let rolls = 0;
    for (const a of AGENTS) {
      const r = rigOf(a, "reading");
      const gone = BUBBLE_SHAPES.map(() => 0);
      for (let i = 0; i < 150 * 60; i++) {
        const o = r.step(1 / 60, 40 + i / 60);
        if (o.clip !== "roll") {
          gone.fill(0);
          continue;
        }
        rolls++;
        BUBBLE_SHAPES.forEach((shape, n) => {
          const eyes = placedEyes(shape, 40, [o.pose[0], o.pose[1], o.pose[2]], o.spin, o.blink, "open", o.face.mix);
          gone[n] = eyes.every((e) => !e) ? gone[n] + 1 / 60 : 0;
          expect(gone[n], `${a} ${shape}`).toBeLessThanOrEqual(0.7);
        });
      }
    }
    expect(rolls).toBeGreaterThan(0);
  }, 120000);
});

describe("running a command does not look angry", () => {
  it("narrowed, level eyes: never the slanted squint", () => {
    for (const name of STATES.running.clips) {
      const m = MOVES[name as keyof typeof MOVES];
      expect((m.faces ?? []).map(([, f]) => f)).not.toContain("squinted");
    }
    expect(MOVES.watch.faces!.map(([, f]) => f)).toContain("narrow");
    for (const k of MOVES.watch.keys) expect(k.roll ?? 0).toBe(0);
  });
});

describe("narrowed eyes come and go behind a blink", () => {
  it("never turn from upright to level, which looks cross half way", () => {
    let seen = 0;
    for (const a of AGENTS)
      for (const o of timeline(a, "running", 20, 90)) {
        const { from, to } = o.face.mix;
        if (from !== "narrow" && to !== "narrow") continue;
        seen++;
        expect(from, a).toBe(to);
      }
    expect(seen).toBeGreaterThan(0);
  });
});

describe("agents on screen never play the same move at once", () => {
  beforeEach(resetPieces);
  /** bubbles stepped together, frame by frame, as the one loop steps them */
  function together(agents: [string, BubbleState][], secs: number, look: (frame: RigOut[], i: number) => void) {
    const rigs = agents.map(([a, st]) => rigOf(a, st));
    for (let i = 0; i < secs * FPS; i++) look(rigs.map((r) => r.step(1 / FPS, 200 + i / FPS)), i);
  }
  /** pairs showing one move: the openings apart, and with `side` only when they also face the same way */
  function clashes(agents: [string, BubbleState][], secs: number, side: boolean): string[] {
    const found: string[] = [];
    together(agents, secs, (frame, i) => {
      const seen = new Map<string, string>();
      frame.forEach((o, n) => {
        if (o.opening) return;
        expect(o.move).toBeTruthy();
        const what = side ? `${o.move}|${o.mirror}` : o.move!;
        if (seen.has(what)) found.push(`${(i / FPS).toFixed(2)} ${seen.get(what)} and ${agents[n][0]}: ${what}`);
        seen.set(what, agents[n][0]);
      });
    });
    return found;
  }

  for (const st of WORKING)
    it(`four agents ${st}: never the same move, for 120 s`, () => {
      expect(clashes(AGENTS.slice(0, 4).map((a) => [a, st]), 120, false)).toEqual([]);
    }, 60000);

  it("eight agents on mixed work: never the same move and side", () => {
    const kinds: BubbleState[] = ["searching", "searching", "working", "computing", "waiting", "streaming", "thinking", "writing"];
    expect(clashes(kinds.map((st, i) => [`agent${i}`, st]), 120, true)).toEqual([]);
    expect(clashes([...AGENTS, "g", "h"].map((a) => [a, "reading"]), 120, true)).toEqual([]);
  }, 60000);

  it("a second copy of an agent, appearing halfway, still matches", () => {
    const names = ["juno", "max", "iris", "otto"];
    const rigs = names.map((a) => rigOf(a, "searching"));
    let copy: Rig | null = null;
    for (let i = 0; i < 90 * FPS; i++) {
      const now = 200 + i / FPS;
      const frame = rigs.map((r) => r.step(1 / FPS, now));
      if (i === 40 * FPS) copy = rigOf("max", "searching", 96);
      const y = copy?.step(1 / FPS, now);
      if (!y || i < 41 * FPS) continue;
      expect([y.move, y.mirror, y.clip], `at ${(i / FPS).toFixed(2)}`).toEqual([frame[1].move, frame[1].mirror, frame[1].clip]);
      expect(y.pose[0] + y.spin).toBeCloseTo(frame[1].pose[0] + frame[1].spin, 3);
    }
  });

  it("an agent that leaves frees its move", () => {
    const plan = planFor(hashSeed("juno"), "reading");
    const seg = plan.segments.find((g) => g.clip === "readLines")!;
    const at = (who: number, now: number) => claim({ agent: `${who}:reading`, id: "x", now, seg: seg as Segment<string>, index: plan.segments.indexOf(seg), plan, left: 4, state: "reading", lengthOf: () => 3 });
    expect(at(1, 100).clip).toBe("readLines");
    expect(at(2, 100).clip).not.toBe("readLines");
    // agent 1 is gone (not stepped since): the next to ask may have it
    expect(at(3, 101).clip).toBe("readLines");
  });
});
