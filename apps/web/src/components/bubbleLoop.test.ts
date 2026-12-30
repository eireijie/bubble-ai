/** The shared loop on a stand-in for the page: a big bubble playing, a calm one left alone, one holding a pose. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eyePath, type Pose } from "./bubbleEyes.ts";
import { still } from "./bubbleExpr.ts";
import { CLIPS, REST_POSE, clipPose } from "./bubbleFace.ts";
import { placedEyes } from "./bubbleRim.ts";

const world = vi.hoisted(() => ({ reduced: false, sequences: false, visible: true, seen: () => {} }));
vi.mock("../theme.ts", () => ({ motionReduced: () => world.reduced }));
vi.mock("../seen.ts", () => ({ windowVisible: () => world.visible, onSeen: (fn: () => void) => { world.seen = fn; return () => {}; } }));
vi.mock("./bubbleDirector.ts", () => ({
  anySequence: () => world.sequences, hookDirector: () => {}, onSequence: () => {}, seqFor: () => null,
  stateToShow: (o: { working: boolean }) => (o.working ? "thinking" : "idle"), tick: () => world.sequences,
}));

const { loopState, mountBubble, withoutReactions } = await import("./bubbleLoop.ts");

/** just enough of an element for the loop */
function element() {
  const attrs = new Map<string, string>();
  const el: any = {
    style: { setProperty: () => {} },
    classList: { contains: () => false, toggle: () => {} },
    getAttribute: (k: string) => attrs.get(k) ?? null,
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 56, height: 56 }),
  };
  return el;
}
/** a bubble's element: its body and its two eyes */
function bubble() {
  const [root, body, svg, left, right] = [element(), element(), element(), element(), element()];
  left.parentElement = right.parentElement = svg;
  let lean = "";
  body.style.setProperty = (k: string, v: string) => void (k === "transform" && (lean = v));
  root.querySelector = (s: string) => (s === ":scope > .bub-w" ? body : null);
  root.querySelectorAll = (s: string) => (s.endsWith(".bub-e") ? [left, right] : []);
  return { root: root as HTMLElement, eyes: () => [left.getAttribute("d"), right.getAttribute("d")], body: () => lean };
}
/** the eyes of a resting bubble turned to `pose` */
const eyesAt = (pose: Pose, size = 56) => placedEyes("round", size, pose, 0, 0, "open", still("neutral")).map((o) => eyePath(o));

let clock = 1000;
let queue: ((t: number) => void)[] = [];
/** run the frames the loop asks for, for `ms`, its timers along with them; returns how many it asked for */
function frames(ms: number) {
  let ran = 0;
  for (const end = clock + ms; clock < end; ) {
    clock += 16;
    vi.advanceTimersByTime(16);
    const due = queue.splice(0);
    ran += due.length;
    due.forEach((cb) => cb(clock));
  }
  return ran;
}
/** the page's and the window's listeners: the loop adds them once, for good */
const listening: { type: string; fn: (ev: object) => void; how: unknown }[] = [];
const listen = (type: string, fn: (ev: object) => void, how?: unknown) => void listening.push({ type, fn, how });
const fire = (type: string, ev: object = {}) => listening.filter((l) => l.type === type).forEach((l) => l.fn({ target: null, ...ev }));
const opts = (patch: object = {}) => ({
  size: 56, big: false, photo: false, bodyRoll: false, shape: "round" as const, eyes: "open" as const, moving: true,
  follow: false, interactive: false, seq: null, working: false, talking: false, ...patch,
});
const DOWN: Pose = [0, -16, 0];
const UP: Pose = [6, 18, 0];
const LEFT: Pose = [-24, 6, 0];
const mounted: { unmount(): void }[] = [];
function mount(patch: object) {
  const b = bubble();
  const handle = mountBubble(b.root, opts(patch));
  mounted.push(handle);
  return { ...b, update: (next: object) => handle.update(opts(next)) };
}

beforeEach(() => {
  world.reduced = world.sequences = false;
  world.visible = true;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("performance", { now: () => clock });
  vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => queue.push(cb));
  vi.stubGlobal("document", { hidden: false, addEventListener: listen });
  vi.stubGlobal("window", { addEventListener: listen });
});
afterEach(() => {
  mounted.splice(0).forEach((m) => m.unmount());
  frames(200);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a big bubble playing", () => {
  it("stops when nobody can see the window, and goes on when somebody can", () => {
    const b = mount({ big: true });
    frames(1500);
    expect(loopState().running).toBe(true);
    world.visible = false;
    frames(32);
    expect(loopState().running).toBe(false);
    const still = b.eyes();
    // nothing starts it meanwhile: not a change of its own, nor the page
    b.update({ big: true, talking: true });
    world.seen();
    frames(2000);
    expect(loopState().running).toBe(false);
    expect(b.eyes()).toEqual(still);
    b.update({ big: true });
    world.visible = true;
    world.seen();
    expect(loopState().running).toBe(true);
    frames(1500);
    expect(b.eyes()).not.toEqual(still);
  });

  it("works nothing out again while a turn holds still, and draws a change of eyes at once", () => {
    const b = mount({ big: true });
    let drawn = 0;
    const eye = b.root.querySelectorAll(":scope > .bub-w > .bub-eyes > .bub-e")[0]!;
    const real = eye.getAttribute.bind(eye);
    eye.getAttribute = (k: string) => { if (k === "d") drawn++; return real(k); };
    // a whole round of its idle turns and the bridges in it, a frame at a time: it ends facing you, whichever clip it began on
    let same = 0, most = 0;
    for (let i = 0; i < 1570; i++) {
      const before = drawn;
      frames(16);
      same = drawn === before ? same + 1 : 0;
      most = Math.max(most, same);
    }
    // they hold for up to 0.9 s; it's asked for a frame all the while, and has nothing to do in it
    expect(most).toBeGreaterThan(40);
    const round = b.eyes();
    b.update({ big: true, eyes: "happy" });
    frames(16);
    expect(b.eyes()).not.toEqual(round);
  });
});

// ---- a calm bubble: the empty chat's, a profile's ----

const calm = (patch: object = {}) => mount({ size: 72, big: true, calm: true, follow: true, ...patch });
/** the same bubble that never rests: what a calm one did before it was one */
const restless = (patch: object = {}) => calm({ calm: false, ...patch });
let moved = 0;
/** somebody moves the pointer, far from every bubble unless told (their boxes are 56 px, in the corner) */
const move = (x = 500, y = 500) => fire("pointermove", { clientX: x, clientY: y, screenX: ++moved, screenY: y, pointerType: "mouse" });

/** the middle of an eye's outline (% of the bubble), or null while it's round the back */
function middle(d: string | null) {
  const n = d?.match(/-?[\d.]+/g)?.map(Number);
  if (!n) return null;
  const mean = (odd: number) => n.filter((_, i) => i % 2 === odd).reduce((a, v) => a + v, 0) / (n.length / 2);
  return [mean(0), mean(1)];
}
const apart = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** how tall an eye is drawn (% of the bubble) */
function tall(d: string | null) {
  const ys = (d?.match(/-?[\d.]+/g)?.map(Number) ?? []).filter((_, i) => i % 2 === 1);
  return Math.max(...ys) - Math.min(...ys);
}

/** a normal frame's step at its biggest (% of the bubble): an eye coming back round the edge in a full turn */
const NORMAL = 7.5;
/** Runs `ms`, and says the furthest either of a bubble's eyes went in any one frame of it. */
function furthest(b: { eyes: () => (string | null)[] }, ms: number, seen = { behind: 0 }) {
  let was = b.eyes().map(middle);
  let most = 0;
  for (const end = clock + ms; clock < end; ) {
    frames(16);
    const now = b.eyes().map(middle);
    now.forEach((p, i) => {
      const q = was[i];
      if (p && q) most = Math.max(most, apart(p, q));
      // out of sight and back is over the edge: anywhere else would be a jump as well
      else if ((p || q) && apart((p ?? q)!, [50, 50]) < 45) most = 100;
    });
    if (now.includes(null)) seen.behind++;
    was = now;
  }
  return most;
}
/** when a bubble's eyes moved over `ms`, as stretches of movement (a clip holds still for under a second at a time) */
function stretches(b: { eyes: () => (string | null)[] }, ms: number) {
  const out: { from: number; to: number; drawn: (string | null)[][] }[] = [];
  let was = b.eyes();
  for (const end = clock + ms; clock < end; ) {
    frames(16);
    const now = b.eyes();
    if (now.join() !== was.join()) {
      const last = out[out.length - 1];
      if (last && clock - last.to < 2000) last.to = clock;
      else out.push({ from: clock, to: clock, drawn: [] });
      out[out.length - 1].drawn.push(now);
    }
    was = now;
  }
  return out;
}

describe("a calm bubble (an empty chat's, a profile's)", () => {
  it("moves as it always has while somebody is there", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const a = calm();
    const b = restless();
    let differ = 0;
    for (let i = 0; i < 40; i++) {
      // a move every few seconds, now and then onto the bubble, or a key
      if (i % 4 === 3) fire("keydown");
      else move(...(i % 5 === 0 ? [10, 40] : [500, 500]));
      for (let f = 0; f < 3000; f += 16) {
        frames(16);
        if (a.eyes().join() !== b.eyes().join()) differ++;
      }
    }
    expect(differ).toBe(0);
  });

  it("10 s alone, plays out its clip, rests with its eyes open and asks for no frame until a quiet turn", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const b = calm();
    const rest = eyesAt(REST_POSE, 72);
    // the quiet clip twice, then the long one, 8.7 to 14.7 s: still in it when the 10 s are over, and it plays it out
    frames(10_000);
    expect(frames(3000)).toBeGreaterThan(180);
    frames(2300);
    expect(b.eyes()).toEqual(rest);
    expect(loopState().running).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    expect(frames(14_500)).toBe(0);
    expect(b.eyes()).toEqual(rest);
    // the first quiet turn, 15 s after it came to rest
    expect(frames(1000)).toBeGreaterThan(0);
  });

  it("is never cut in a full turn: left in the middle of one, it goes all the way round first", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const [a, b] = [calm(), restless()];
    // the full turn is 23.2 to 24.8 s in: a last sign of anybody at 13.7 s leaves it alone from 23.7 s
    frames(5000);
    move();
    frames(8700);
    move();
    frames(9900);
    // half way round as that comes up
    expect(a.eyes().map(middle)).toContain(null);
    expect(furthest(a, 1400)).toBeLessThanOrEqual(NORMAL);
    expect(a.eyes()).toEqual(b.eyes());
    expect(furthest(a, 2000)).toBeLessThanOrEqual(NORMAL);
    expect(a.eyes()).toEqual(eyesAt(REST_POSE, 72));
  });

  it("never jumps over several minutes of somebody going and coming back", () => {
    let n = 7;
    const roll = () => (n = (n * 16807) % 2147483647) / 2147483647;
    vi.spyOn(Math, "random").mockReturnValue(0);
    const b = calm();
    let most = 0;
    const seen = { behind: 0 };
    for (let i = 0; i < 12; i++) {
      // there for a while, every third time with the pointer on the bubble, which then looks at it
      const to: [number, number] = i % 3 === 0 ? [10, 40] : [500, 500];
      for (let s = roll() * 40; s > 0; s--) {
        frames(1000);
        move(...to);
      }
      // then gone: the 10 s, and on until well after it has come to rest
      frames(9984);
      most = Math.max(most, furthest(b, 7000 + roll() * 30_000, seen));
      move(...to);
      most = Math.max(most, furthest(b, 1000));
    }
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(NORMAL);
    // full turns among what it played out
    expect(seen.behind).toBeGreaterThan(0);
  });

  it("takes a quiet turn 15 to 25 s after coming to rest: 4.7 s, two blinks, small angles, then rests", () => {
    const spread = [0, 0.999999, 0.5, 0.25];
    let rolls = 0;
    vi.spyOn(Math, "random").mockImplementation(() => spread[rolls++ % spread.length]);
    const b = calm();
    const all = stretches(b, 180_000);
    // the first is what it was playing when it was left
    const turns = all.slice(1, -1);
    expect(turns.length).toBeGreaterThanOrEqual(5);
    const gaps = turns.map((turn, i) => turn.from - all[i].to);
    for (const gap of gaps) {
      expect(gap).toBeGreaterThanOrEqual(15_000);
      expect(gap).toBeLessThanOrEqual(25_100);
    }
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeGreaterThan(9000);
    // how far the quiet clip ever takes an eye from where it is facing you
    const eyes = (pose: Pose) => eyesAt(pose, 72).map((d) => middle(d)!);
    const front = eyes([0, 0, 0]);
    const reach = Math.max(...Array.from({ length: 400 }, (_, i) => Math.max(...eyes(clipPose(CLIPS.B, i / 100)).map((p, eye) => apart(p, front[eye])))));
    for (const turn of turns) {
      expect(turn.to - turn.from).toBeGreaterThan(4400);
      expect(turn.to - turn.from).toBeLessThan(4800);
      // past the turn in from rest and before the turn back to it
      const n = turn.drawn.length;
      for (const drawn of turn.drawn.slice(25, n - 25)) drawn.map(middle).forEach((p, eye) => expect(apart(p!, front[eye])).toBeLessThanOrEqual(reach + 0.1));
      let blinks = 0;
      let shut = false;
      for (const [left] of turn.drawn) {
        const now = tall(left) < tall(eyesAt([0, 0, 0], 72)[0]) / 2;
        if (now && !shut) blinks++;
        shut = now;
      }
      expect(blinks).toBe(2);
    }
    expect(b.eyes()).toEqual(eyesAt(REST_POSE, 72));
  });

  it("plays again at once when somebody comes back, out of its rest or in the middle of a quiet turn", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    class Box {
      isConnected = true;
      getBoundingClientRect = () => ({ left: 0, top: 500, width: 600, height: 40 });
    }
    vi.stubGlobal("HTMLTextAreaElement", Box);
    vi.stubGlobal("HTMLInputElement", class {});
    const b = calm();
    frames(20_000);
    expect(loopState().running).toBe(false);
    // out of its rest by typing: it looks down at the box, from the first frame without a snap
    fire("input", { target: new Box() });
    // one ordinary frame's ease (about 2); with all the time it slept counted, it would be about 10
    expect(furthest(b, 16)).toBeLessThan(3);
    expect(furthest(b, 1000)).toBeLessThanOrEqual(NORMAL);
    expect(b.eyes()).not.toEqual(eyesAt(REST_POSE, 72));
    // and goes on past the end of a clip
    expect(frames(8000)).toBeGreaterThan(490);

    // alone again, and back two seconds into a quiet turn: it goes on as before, past the turn's 4.7 s
    frames(9000);
    for (let i = 0; i < 2000 && loopState().running; i++) frames(16);
    for (let i = 0; i < 2000 && !loopState().running; i++) frames(16);
    frames(2000);
    move();
    expect(furthest(b, 1000)).toBeLessThanOrEqual(NORMAL);
    expect(frames(8000)).toBeGreaterThan(490);
  });

  it("is not kept going by a pointer lying still on it, or a move that moves nothing", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.999999);
    const a = calm();
    const other = calm();
    other.root.getBoundingClientRect = () => ({ left: 300, top: 0, width: 56, height: 56 }) as DOMRect;
    move(10, 40);
    frames(20_000);
    expect(loopState().running).toBe(false);
    expect(a.eyes()).toEqual(eyesAt(REST_POSE, 72));
    // nor leans its way, as it did while somebody was there
    expect(a.body()).toBe(other.body());
    // a browser's own move, as something moves under the pointer: the same place on the screen
    fire("pointermove", { clientX: 10, clientY: 40, screenX: moved, screenY: 40, pointerType: "mouse" });
    expect(frames(3000)).toBeLessThanOrEqual(1);
    expect(a.eyes()).toEqual(eyesAt(REST_POSE, 72));
    // one that moves: both play, and the one under the pointer looks its way
    move(10, 40);
    frames(3000);
    expect(a.eyes()).not.toEqual(eyesAt(REST_POSE, 72));
    expect(a.eyes()).not.toEqual(other.eyes());
  });

  it("counts a press, a key, a scroll, typing, the window coming back and a new one on the page as somebody there", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.999999);
    calm();
    const signs: Record<string, () => void> = {
      press: () => fire("pointerdown", { pointerType: "mouse" }),
      touch: () => fire("pointerdown", { pointerType: "touch" }),
      key: () => fire("keydown"),
      scroll: () => fire("wheel"),
      typing: () => fire("input"),
      focus: () => fire("focus"),
      seen: () => world.seen(),
      another: () => void calm(),
    };
    for (const [name, sign] of Object.entries(signs)) {
      frames(18_000);
      expect(loopState().running, name).toBe(false);
      sign();
      // longer than a quiet turn, every frame
      expect(frames(8000), name).toBeGreaterThan(490);
    }
    // leaving is no sign of anybody
    frames(18_000);
    fire("pointerleave");
    fire("blur");
    expect(frames(3000)).toBeLessThanOrEqual(2);
    // each is heard on the way down, so stopping an event on its way hides nothing
    for (const type of ["pointermove", "pointerdown", "keydown", "wheel", "input"]) expect(listening.filter((l) => l.type === type).map((l) => l.how), type).toContainEqual({ passive: true, capture: true });
  });

  it("asks for nothing in a window nobody can see, and makes no turn up when it is back", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.999999);
    const b = calm();
    frames(20_000);
    world.visible = false;
    world.seen();
    expect(frames(300_000)).toBeLessThanOrEqual(1);
    // the one timer it had went off and set no other
    expect(vi.getTimerCount()).toBe(0);
    world.visible = true;
    world.seen();
    // somebody is there again: it plays as it always has, then rests, then one turn at a time
    expect(frames(9000)).toBeGreaterThan(550);
    frames(9000);
    expect(loopState().running).toBe(false);
    expect(stretches(b, 35_000)).toHaveLength(1);
  });

  it("works and talks as ever while alone, and counts its next quiet turn from when that ends", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const at = { size: 72, big: true, calm: true, follow: true };
    const b = calm();
    for (const busy of [{ working: true, work: "thinking" }, { talking: true }]) {
      frames(20_000);
      // from before its next turn is due until well after
      b.update({ ...at, ...busy });
      expect(frames(20_000)).toBeGreaterThan(1200);
      b.update(at);
      const all = stretches(b, 40_000);
      expect(all.length).toBeGreaterThanOrEqual(2);
      // first that winding down, with no turn hard on its heels
      expect(all[0].to - all[0].from).toBeLessThan(1000);
      expect(all[1].from - all[0].to).toBeGreaterThanOrEqual(15_000);
      expect(all[1].to - all[1].from).toBeLessThan(4800);
    }
  });

  it("holds still with reduced motion, with no timer", () => {
    world.reduced = true;
    const b = calm({ moving: false });
    move(10, 40);
    fire("keydown");
    expect(frames(60_000)).toBeLessThanOrEqual(2);
    expect(b.eyes()).toEqual(eyesAt(REST_POSE, 72));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves the others as they were: one that chases the pointer, or is big for its size, never rests", () => {
    const chasing = mount({ size: 132, big: true, follow: true, chase: true });
    const large = mount({ size: 96, big: true, follow: true });
    frames(300_000);
    for (const b of [chasing, large]) expect(stretches(b, 10_000)[0].drawn.length).toBeGreaterThan(100);
    expect(loopState().running).toBe(true);
  });

  it("keeps its own time, whatever others on the page do", () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const [a, b] = [calm(), calm()];
    random.mockReturnValueOnce(0).mockReturnValueOnce(0.9);
    frames(16_000);
    const first = a.eyes().join();
    let at = [0, 0];
    for (let i = 0; i < 2000; i++) {
      frames(16);
      at = at.map((was, k) => was || ([a, b][k].eyes().join() !== first ? clock : 0));
    }
    // due 15 s and 24 s after they came to rest
    expect(at[0]).toBeGreaterThan(0);
    expect(at[1] - at[0]).toBeGreaterThan(8900);
    expect(at[1] - at[0]).toBeLessThan(9100);
  });

  it("over ten minutes alone, draws under a quarter of what it did", { timeout: 60_000 }, () => {
    let n = 11;
    vi.spyOn(Math, "random").mockImplementation(() => (n = (n * 16807) % 2147483647) / 2147483647);
    const count = (b: { eyes: () => (string | null)[] }) => {
      let drawn = 0;
      let asked = 0;
      let was = b.eyes().join();
      for (const end = clock + 600_000; clock < end; ) {
        asked += frames(16);
        const now = b.eyes().join();
        if (now !== was) drawn++;
        was = now;
      }
      return { asked, drawn };
    };
    const before = count(restless());
    mounted.splice(0).forEach((m) => m.unmount());
    frames(200);
    const after = count(calm());
    expect(after.asked / before.asked).toBeLessThan(0.25);
    expect(after.drawn / before.drawn).toBeLessThan(0.25);
  });
});

describe("a bubble that plays", () => {
  it("goes through its whole idle order without an eye ever jumping", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const seen = { behind: 0 };
    expect(furthest(mount({ big: true }), 60_000, seen)).toBeLessThanOrEqual(NORMAL);
    expect(seen.behind).toBeGreaterThan(0);
  });

  it("stopped half way round a full turn, goes all the way round with nothing else happening, then sleeps", () => {
    // the long turn first
    vi.spyOn(Math, "random").mockReturnValue(0.9);
    const b = mount({ big: true });
    frames(5300);
    expect(b.eyes().map(middle)).toContain(null);
    b.update({});
    expect(furthest(b, 3000)).toBeLessThanOrEqual(NORMAL);
    expect(b.eyes()).toEqual(eyesAt(REST_POSE));
    expect(loopState().running).toBe(false);
  });

  it("starts no full turn with the pointer on it, then goes back to rest and sleeps", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.9);
    const b = mount({ follow: true });
    move(10, 40);
    const seen = { behind: 0 };
    expect(furthest(b, 7000, seen)).toBeLessThanOrEqual(NORMAL);
    expect(seen.behind).toBe(0);
    fire("pointerleave");
    expect(furthest(b, 3000)).toBeLessThanOrEqual(NORMAL);
    expect(b.eyes()).toEqual(eyesAt(REST_POSE));
    expect(loopState().running).toBe(false);
  });
});

describe("the pointer on it, and what comes next", () => {
  /** the bubble's box is 56 px in the corner: just inside its edge, level with its middle */
  const EDGE = [2, 28] as const;

  it("eases into looking at the pointer after a long rest, however long that was", () => {
    const b = mount({ follow: true });
    frames(5000);
    move(...EDGE);
    expect(furthest(b, 1500)).toBeLessThanOrEqual(NORMAL);
    expect(b.eyes()).not.toEqual(eyesAt(REST_POSE));
  });

  it("told to follow with the pointer already on it, looks at once, not only after it moves again", () => {
    const b = mount({ pose: REST_POSE });
    move(...EDGE);
    frames(200);
    b.update({ pose: REST_POSE, follow: true });
    expect(furthest(b, 1500)).toBeLessThanOrEqual(NORMAL);
    expect(b.eyes()).not.toEqual(eyesAt(REST_POSE));
    // gone meanwhile: nothing to look at
    b.update({ pose: REST_POSE });
    fire("pointerleave");
    frames(1500);
    b.update({ pose: REST_POSE, follow: true });
    frames(1500);
    expect(b.eyes()).toEqual(eyesAt(REST_POSE));
  });

  it("turns back from talking to where it rests, holding a pose or not: what it looked at before is forgotten", () => {
    for (const pose of [undefined, REST_POSE]) {
      const at = { follow: true, ...(pose ? { pose } : {}) };
      const b = mount(at);
      move(...EDGE);
      frames(1500);
      b.update({ ...at, follow: false, talking: true });
      frames(1200);
      b.update(at);
      expect(furthest(b, 1000), `${pose}`).toBeLessThanOrEqual(NORMAL);
      move();
      frames(2000);
      expect(b.eyes()).toEqual(eyesAt(REST_POSE));
      mounted.splice(0).forEach((m) => m.unmount());
    }
  });

  it("a flat face that leans toward the pointer straightens up smoothly as work starts", () => {
    const b = mount({ follow: true, shape: "squircle" });
    move(...EDGE);
    frames(1500);
    b.update({ follow: true, shape: "squircle", working: true, work: "thinking" });
    expect(furthest(b, 16)).toBeLessThan(5);
  });

  it("goes from talking into its working look from where the nod left it", () => {
    const b = mount({ pose: UP });
    b.update({ pose: [0, 0, 0], talking: true });
    frames(1000);
    b.update({ pose: [0, 0, 0], working: true, work: "thinking" });
    expect(furthest(b, 16)).toBeLessThan(5);
  });
});

describe("a bubble holding a pose", () => {
  it("is painted in it at once, and nothing runs", () => {
    const b = mount({ pose: DOWN });
    expect(b.eyes()).toEqual(eyesAt(DOWN));
    frames(100);
    expect(loopState().running).toBe(false);
  });

  it("turns to a new pose over the bridge, then the loop sleeps", () => {
    const b = mount({ pose: DOWN });
    frames(100);
    b.update({ pose: UP });
    expect(loopState().running).toBe(true);
    frames(176);
    expect(b.eyes()).not.toEqual(eyesAt(DOWN));
    expect(b.eyes()).not.toEqual(eyesAt(UP));
    frames(400);
    expect(b.eyes()).toEqual(eyesAt(UP));
    expect(loopState().running).toBe(false);
  });

  it("jumps there with reduced motion", () => {
    world.reduced = true;
    // a bubble says it doesn't move when motion is reduced (Bubble.tsx)
    const b = mount({ pose: DOWN, moving: false });
    b.update({ pose: LEFT, moving: false });
    expect(b.eyes()).toEqual(eyesAt(LEFT));
    frames(100);
    expect(loopState().running).toBe(false);
  });

  it("nods round the front while talking, then turns back to its pose", () => {
    const b = mount({ pose: [0, 0, 0] });
    b.update({ pose: [0, 0, 0], talking: true });
    frames(1000);
    expect(loopState().running).toBe(true);
    b.update({ pose: UP });
    frames(600);
    expect(b.eyes()).toEqual(eyesAt(UP));
    expect(loopState().running).toBe(false);
  });

  it("turns to its pose after thinking", () => {
    const b = mount({ pose: [0, 0, 0] });
    b.update({ pose: [0, 0, 0], working: true, work: "thinking" });
    frames(1500);
    expect(loopState().running).toBe(true);
    b.update({ pose: LEFT });
    frames(3000);
    expect(b.eyes()).toEqual(eyesAt(LEFT));
    expect(loopState().running).toBe(false);
  });

  // last: a page says this once, for good
  it("sleeps while agents work elsewhere on a page whose bubbles follow no chat", () => {
    mount({ pose: DOWN });
    world.sequences = true;
    frames(200);
    expect(loopState().running).toBe(true);
    withoutReactions();
    frames(100);
    expect(loopState().running).toBe(false);
  });
});
