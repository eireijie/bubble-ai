import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComputerAction, ComputerMark } from "@bubble-ai/core";
import { forwardInput } from "../components/pointing/input.ts";
import { around, inView } from "./marksLayout.ts";

/**
 * A click on the picture lands on the same thing of the computer's screen at every size a view has: a chat
 * card, the floating window, full screen, a phone; letterboxed, zoomed, on a 1x and a 2x display. Pointer
 * events and getBoundingClientRect are both in CSS pixels, so a display's own density must not come into it.
 */
const SCREENS = { vm: { width: 1280, height: 800 }, wide: { width: 1920, height: 1080 }, tall: { width: 1024, height: 1366 } };
/** the room each view gives the picture */
const ROOMS = { card: [640, 400], "narrow card": [343, 214], "floating window": [400, 250], "small floating window": [320, 200], full: [1178, 736], "full, 4K": [3840, 2044], phone: [390, 600] } as const;

/** How the page places a picture: as large as fits, in the middle, bars around it. */
function placed([w, h]: readonly [number, number], s: { width: number; height: number }, at = { left: 37, top: 111 }) {
  const scale = Math.min(w / s.width, h / s.height);
  const width = s.width * scale, height = s.height * scale;
  return { left: at.left + (w - width) / 2, top: at.top + (h - height) / 2, width, height };
}

let sent: ComputerAction[];
let stop: () => void;
let el: EventTarget, win: EventTarget;
const start = (box: ReturnType<typeof placed>, size: { width: number; height: number }, control = true) => {
  el = new EventTarget();
  win = new EventTarget();
  sent = [];
  stop = forwardInput({ el: el as HTMLElement, win: win as unknown as Window, frames: true, picture: () => ({ box, size }), send: (a) => sent.push(a), report: () => {}, activity: () => {}, control: () => control, pointing: () => false }).stop;
};
const press = (x: number, y: number) => {
  const at = { clientX: x, clientY: y, button: 0 };
  el.dispatchEvent(Object.assign(new Event("pointerdown", { cancelable: true }), at));
  win.dispatchEvent(Object.assign(new Event("pointerup"), at));
};
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  stop?.();
  vi.useRealTimers();
});

describe("a click lands where it was made", () => {
  for (const [view, room] of Object.entries(ROOMS))
    for (const [kind, screen] of Object.entries(SCREENS))
      it(`${view}, ${kind} screen`, () => {
        const box = placed(room, screen);
        start(box, screen);
        for (const [fx, fy] of [[0, 0], [0.5, 0.5], [0.123, 0.877], [0.9999, 0.9999]]) {
          press(box.left + fx * box.width, box.top + fy * box.height);
          const a = sent.at(-1) as Extract<ComputerAction, { action: "click" }>;
          expect(a.action).toBe("click");
          // as the hub turns it into the screen's own pixels: within one of them, whatever the size here
          expect(Math.abs(a.x * screen.width - fx * screen.width)).toBeLessThan(1);
          expect(Math.abs(a.y * screen.height - fy * screen.height)).toBeLessThan(1);
          vi.advanceTimersByTime(1000);
        }
      });

  it("on the bars beside a letterboxed picture, nothing is sent", () => {
    const box = placed([1178, 736], SCREENS.tall);
    expect(box.left).toBeGreaterThan(37);
    start(box, SCREENS.tall);
    press(40, 400);
    press(box.left + box.width + 5, 400);
    expect(sent).toEqual([]);
    press(box.left + 1, 400);
    expect(sent).toHaveLength(1);
  });

  it("the same with the page zoomed, or on a display with half or twice the pixels", () => {
    const at: number[][] = [];
    // zooming a page makes everything's CSS size smaller by as much as things look bigger
    for (const zoom of [0.5, 0.8, 1, 1.25, 2, 3]) {
      const box = placed([640 / zoom, 400 / zoom], SCREENS.vm, { left: 24 / zoom, top: 272 / zoom });
      start(box, SCREENS.vm);
      press(box.left + box.width * 0.75, box.top + box.height * 0.25);
      const a = sent[0] as Extract<ComputerAction, { action: "click" }>;
      at.push([Math.round(a.x * 1280), Math.round(a.y * 800)]);
      stop();
    }
    expect(at.every(([x, y]) => x === 960 && y === 200)).toBe(true);
  });

  it("without control, nothing is", () => {
    const box = placed([400, 250], SCREENS.vm);
    start(box, SCREENS.vm, false);
    press(200, 200);
    el.dispatchEvent(Object.assign(new Event("keydown"), { key: "a" }));
    el.dispatchEvent(Object.assign(new Event("wheel"), { clientX: 200, clientY: 200, deltaX: 0, deltaY: 30 }));
    vi.advanceTimersByTime(3000);
    expect(sent).toEqual([]);
  });
});

describe("an agent's mark lands on the thing it was put on", () => {
  // the thing, in the screen's own pixels, and the mark for it as the hub sends it
  const mark = (screen: { width: number; height: number }): ComputerMark => ({ id: "m1", kind: "box", at: { x: 200 / screen.width, y: 300 / screen.height, width: 120 / screen.width, height: 40 / screen.height } });
  /** where the thing is on the page, inside a layer at `layer` */
  const expected = (box: ReturnType<typeof placed>, screen: { width: number }, layer: { left: number; top: number }) => {
    const scale = box.width / screen.width;
    return { x: box.left - layer.left + 200 * scale, y: box.top - layer.top + 300 * scale, width: 120 * scale, height: 40 * scale };
  };
  const near = (got: object, want: object) => {
    for (const [k, v] of Object.entries(want)) expect((got as Record<string, number>)[k], k).toBeCloseTo(v as number, 6);
  };

  for (const [view, room] of Object.entries(ROOMS))
    for (const [kind, screen] of Object.entries(SCREENS))
      it(`${view}, ${kind} screen`, () => {
        // letterboxed: the picture is in the middle of the room, the layer over all of it
        const box = placed(room, screen);
        const layer = { left: 37, top: 111, width: room[0], height: room[1] };
        near(inView([mark(screen)], box, layer, 1)[0].rect, expected(box, screen, layer));
      });

  it("the same with the page zoomed, and on a display with half or twice the pixels", () => {
    for (const zoom of [0.5, 0.8, 1, 1.25, 2, 3]) {
      const room = [640 / zoom, 400 / zoom] as const, at = { left: 24 / zoom, top: 272 / zoom };
      const box = placed(room, SCREENS.vm, at);
      const rect = inView([mark(SCREENS.vm)], box, { ...at, width: room[0], height: room[1] }, 1)[0].rect;
      // everything is zoom times smaller in the page's pixels, so the same once zoomed
      near({ x: rect.x * zoom, width: rect.width * zoom }, { x: 100, width: 60 });
    }
  });

  it("inside a layer a transform has made larger, it's placed in the layer's own pixels", () => {
    const box = placed([1280, 800], SCREENS.vm, { left: 0, top: 0 });
    const rect = inView([mark(SCREENS.vm)], box, { left: 0, top: 0, width: 1280, height: 800 }, 2)[0].rect;
    near(rect, { x: 100, y: 150, width: 60, height: 20 });
    expect(around("box", rect)).toEqual({ x: 92.5, y: 142.5, width: 75, height: 35 });
  });
});
