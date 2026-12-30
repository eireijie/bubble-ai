/** Which bubble follows the pointer, and how far, in the shared loop on a stand-in for the page. */
import { BUBBLE_SHAPES } from "@bubble-ai/core/src/appearance.ts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../theme.ts", () => ({ motionReduced: () => false }));
vi.mock("./bubbleDirector.ts", () => ({
  anySequence: () => false, hookDirector: () => {}, onSequence: () => {}, seqFor: () => null, stateToShow: () => "idle", tick: () => false,
}));

const { loopState, mountBubble } = await import("./bubbleLoop.ts");
const { CLIPS, GAZE, LEAD_SWAY, REST_POSE, clipPose } = await import("./bubbleFace.ts");
const { eyeRoom } = await import("./bubbleRim.ts");

const SIZE = 60;
let clock = 1000;
let queue: ((t: number) => void)[] = [];
/** the page's listeners: the loop adds more than one for a move */
const listeners: { type: string; fn: (ev: any) => void }[] = [];
const frames = (ms: number) => {
  for (const end = clock + ms; clock < end; ) {
    clock += 16;
    queue.splice(0).forEach((cb) => cb(clock));
  }
};

function element(left = 0, top = 0): any {
  const attrs = new Map<string, string>();
  return {
    style: { setProperty: () => {} }, classList: { contains: () => false, toggle: () => {} },
    getAttribute: (k: string) => attrs.get(k) ?? null, setAttribute: (k: string, v: string) => attrs.set(k, v),
    querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left, top, width: SIZE, height: SIZE }),
  };
}
/** a bubble with its middle at 100, 100 and (with `tile`) the tile it stands in */
function mount(patch: object = {}) {
  const [root, svg, left, right] = [element(100 - SIZE / 2, 100 - SIZE / 2), element(), element(), element()];
  left.parentElement = right.parentElement = svg;
  root.querySelectorAll = (s: string) => (s.endsWith(".bub-e") ? [left, right] : []);
  const tile = { contains: (el: unknown) => el === root };
  const handle = mountBubble(root, { size: SIZE, big: false, photo: false, bodyRoll: false, shape: "round", eyes: "open", moving: true, follow: true, interactive: false, seq: null, working: false, talking: false, ...patch });
  /** the middle of the two eyes, from the bubble's middle, as a share of its half-width (x right, y down) */
  const eyes = () => {
    const pts = [left, right].flatMap((e) => [...(e.getAttribute("d") as string).matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [+m[1], +m[2]]));
    const mid = (i: number) => (Math.max(...pts.map((p) => p[i])) + Math.min(...pts.map((p) => p[i]))) / 2;
    return [(mid(0) - 50) / 50, (mid(1) - 50) / 50];
  };
  return { tile, eyes, unmount: () => handle.unmount() };
}
/** the pointer at x, y from the bubble's middle; `on`: the tile it is on */
const move = (x: number, y: number, on: object | null) => listeners.filter((l) => l.type === "pointermove").forEach((l) => l.fn({ pointerType: "mouse", clientX: 100 + x, clientY: 100 + y, screenX: 100 + x, screenY: 100 + y, target: { closest: () => on } }));

beforeAll(() => {
  vi.stubGlobal("performance", { now: () => clock });
  vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => queue.push(cb));
  vi.stubGlobal("document", { hidden: false, addEventListener: (type: string, fn: (ev: any) => void) => void listeners.push({ type, fn }) });
  vi.stubGlobal("window", { addEventListener: () => {} });
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => frames(1200));

describe("following the pointer", () => {
  it.each(BUBBLE_SHAPES)("looks all the way from the corner of its tile, not only while the pointer is on the bubble: %s", { timeout: 60000 }, (shape) => {
    const b = mount({ shape });
    const rest = b.eyes();
    const at: Record<string, number[]> = {};
    for (const [x, y] of [[-46, 46], [46, 46], [46, -46], [-46, -46]]) {
      move(x, y, b.tile);
      frames(700);
      at[`${x},${y}`] = b.eyes();
    }
    // each eye pair sits at its shape's own height, so up and down are measured against each other; the drop is narrow at the bottom, the capsule short
    for (const y of [-46, 46]) {
      expect(at[`46,${y}`][0]).toBeGreaterThan(0.25);
      expect(at[`-46,${y}`][0]).toBeLessThan(-0.25);
    }
    for (const x of [-46, 46]) expect(at[`${x},46`][1] - at[`${x},-46`][1]).toBeGreaterThan(0.5);
    // off the tile: back to rest, and nothing runs
    move(200, 0, null);
    frames(1100);
    expect(b.eyes()).toEqual(rest);
    expect(loopState().running).toBe(false);
    b.unmount();
  });

  it("is as far at the bubble's own edge as at the end of a long row", { timeout: 60000 }, () => {
    const b = mount();
    move(SIZE / 2, 0, b.tile);
    frames(700);
    const edge = b.eyes()[0];
    move(240, 0, b.tile);
    frames(700);
    expect(Math.abs(b.eyes()[0] - edge)).toBeLessThan(0.03);
    b.unmount();
  });

  it("leaves the bubble in the next row alone", { timeout: 60000 }, () => {
    const b = mount();
    const rest = b.eyes();
    // on another row, though over this bubble's box
    move(0, 0, { contains: () => false });
    frames(600);
    expect(b.eyes()).toEqual(rest);
    b.unmount();
  });

  it("without a row, follows over its own box plus 4 px", { timeout: 60000 }, () => {
    const b = mount();
    const rest = b.eyes();
    move(-SIZE / 2 - 3, 0, null);
    frames(700);
    expect(b.eyes()[0]).toBeLessThan(-0.4);
    move(-SIZE / 2 - 6, 0, null);
    frames(1100);
    expect(b.eyes()).toEqual(rest);
    b.unmount();
  });

  it.each(BUBBLE_SHAPES)("keeps the eyes off the rim all the way there: %s", { timeout: 60000 }, (shape) => {
    const from = [[...REST_POSE], [0, 0, 0], clipPose(CLIPS.D, 0.8), clipPose(CLIPS.D, 4.2), clipPose(CLIPS.A, 1.6), clipPose(CLIPS.A, 4.1)];
    for (const size of [24, 60, 120]) for (const p of from) for (const h of [0.5, 1]) for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
      const s = 1 - (1 - LEAD_SWAY) * h;
      expect(eyeRoom(shape, size, [p[0] * s + GAZE.lead.yaw * x * h, p[1] * s + GAZE.lead.pitch * y * h, p[2] * s], "open", 0, true, undefined, h), `${shape} ${size} ${p} ${x},${y} ${h}`).toBeGreaterThanOrEqual(0);
    }
  });

  it("the floating bubble (not chasing) looks all the way at its own edge, and never past its box", { timeout: 60000 }, () => {
    const b = mount();
    const rest = b.eyes();
    for (const side of [-1, 1]) {
      move((side * SIZE) / 2, 0, null);
      frames(700);
      expect(b.eyes()[0] * side).toBeGreaterThan(0.4);
    }
    move(SIZE, 0, null);
    frames(1100);
    expect(b.eyes()).toEqual(rest);
    expect(loopState().running).toBe(false);
    b.unmount();
  });

  it("stays still when it doesn't follow", { timeout: 60000 }, () => {
    const b = mount({ follow: false });
    const rest = b.eyes();
    move(-20, 0, b.tile);
    frames(700);
    expect(b.eyes()).toEqual(rest);
    b.unmount();
  });
});
