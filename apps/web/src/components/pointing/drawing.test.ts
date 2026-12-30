import { describe, expect, it } from "vitest";
import type { Inspected } from "@bubble-ai/core";
import { mainThing, numberOn, recognise, TEXT_LINE, type Drawn } from "./drawing.ts";

const screen = { width: 1280, height: 800 };
/** A stroke as a view showing the screen at `scale` would record it: `points` are in the page's pixels. */
const drawn = (points: [number, number][], scale: number): Drawn[] => points.map(([x, y]) => ({ client: { x: x + 30, y: y + 50 }, at: { x: Math.round(x / scale), y: Math.round(y / scale) } }));

/** Recorded strokes, in the page's pixels: what a hand moves doesn't depend on how large the screen is shown. */
const loop = (cx: number, cy: number, rx: number, ry: number, turn = 1, wobble = 0): [number, number][] =>
  Array.from({ length: Math.round(32 * turn) + 1 }, (_, i) => {
    const a = (i / 32) * Math.PI * 2 - Math.PI, w = 1 + wobble * Math.sin(i * 1.7);
    return [cx + rx * w * Math.cos(a), cy + ry * w * Math.sin(a)] as [number, number];
  });
const STROKES: Record<string, { kind: "circle" | "underline"; points: [number, number][] }> = {
  "a wobbly circle": { kind: "circle", points: loop(120, 80, 60, 34, 1, 0.09) },
  "an open circle": { kind: "circle", points: loop(120, 80, 60, 34, 0.75) },
  "a flat oval round one line": { kind: "circle", points: loop(160, 80, 110, 17) },
  "a box-ish loop": { kind: "circle", points: [[60, 40], [120, 38], [180, 42], [182, 75], [178, 104], [120, 106], [62, 102], [58, 70], [61, 44]] },
  "a flat line": { kind: "underline", points: [[50, 100], [80, 101], [120, 99], [160, 101], [210, 100]] },
  "a slightly slanted line": { kind: "underline", points: [[50, 100], [90, 106], [130, 114], [170, 120], [200, 126]] },
  "a line drawn right to left": { kind: "underline", points: [[210, 100], [150, 103], [90, 101], [50, 102]] },
  "a short line": { kind: "underline", points: [[50, 100], [60, 101], [72, 100]] },
  "a tick": { kind: "circle", points: [[50, 90], [58, 99], [66, 108], [80, 88], [96, 66], [112, 46]] },
  "a steep line": { kind: "circle", points: [[50, 40], [80, 90], [110, 140]] },
  "a zigzag": { kind: "circle", points: [[50, 100], [70, 70], [90, 130], [110, 70], [130, 130], [150, 100]] },
};

describe("what a stroke means", () => {
  // a chat card, the floating window, full screen, and a 4K full view
  for (const scale of [0.5, 0.3125, 0.92, 3])
    for (const [name, { kind, points }] of Object.entries(STROKES))
      it(`${name}, the screen shown at ${scale}`, () => {
        const shape = recognise(drawn(points, scale), screen);
        expect(shape.kind).toBe(kind);
        if (shape.kind === "tap") return;
        const xs = points.map((p) => p[0] / scale), ys = points.map((p) => p[1] / scale);
        const left = Math.max(0, Math.min(...xs)), right = Math.min(screen.width, Math.max(...xs));
        const top = Math.max(0, Math.min(...ys)), bottom = Math.min(screen.height, Math.max(...ys));
        // in the screen's pixels: the stroke's bounds, and for an underline a line of text above them
        expect(Math.abs(shape.rect.x - left)).toBeLessThanOrEqual(1);
        expect(Math.abs(shape.rect.x + shape.rect.width - right)).toBeLessThanOrEqual(2);
        expect(Math.abs(shape.rect.y - Math.max(0, top - (kind === "underline" ? TEXT_LINE : 0)))).toBeLessThanOrEqual(1);
        expect(Math.abs(shape.rect.y + shape.rect.height - bottom)).toBeLessThanOrEqual(2);
      });

  it("is a click when the hand hardly moved, however large the screen is shown", () => {
    for (const scale of [0.3125, 1, 3]) {
      const stroke = drawn([[100, 100], [106, 103], [103, 108], [99, 104]], scale);
      expect(recognise(stroke, screen)).toEqual({ kind: "tap", at: stroke[0].at });
    }
  });

  it("numbers the ink on the ink, near its top left", () => {
    const ink = [{ x: 200, y: 140 }, { x: 110, y: 105 }, { x: 240, y: 100 }, { x: 100, y: 190 }];
    expect(numberOn(ink)).toEqual({ x: 110, y: 105 });
  });
});

describe("what was meant by a place", () => {
  const thing = (name: string, x: number, y: number, width: number, height: number, role = "button") => ({ role, name, rect: { x, y, width, height } });
  const found = (things: Inspected["things"], element: Inspected["element"] = null): Inspected => ({ element, window: { id: 1, title: "Sheet", app: "Numbers", rect: { x: 0, y: 0, width: 1280, height: 800 } }, things });

  it("is the one thing loosely circled, as an app's own", () => {
    expect(mainThing(found([thing("Export", 100, 100, 100, 32)]), { x: 80, y: 80, width: 140, height: 70 })).toMatchObject({ name: "Export", app: "Numbers", url: "" });
  });

  it("is the thing above an underline", () => {
    expect(mainThing(found([thing("Terms", 100, 122, 100, 24, "link")]), { x: 100, y: 120, width: 104, height: 30 })?.name).toBe("Terms");
  });

  it("is the holder of the rest when one holds them", () => {
    const table = found([thing("Totals", 100, 100, 400, 120, "table"), thing("Week", 110, 110, 100, 20, "cell"), thing("Sum", 260, 160, 100, 20, "cell")]);
    expect(mainThing(table, { x: 90, y: 90, width: 420, height: 140 })?.name).toBe("Totals");
  });

  it("is no one thing among several, or a small part of the place, or something far larger than it", () => {
    const two = found([thing("Save", 100, 100, 100, 32), thing("Print", 260, 100, 100, 32)]);
    expect(mainThing(two, { x: 90, y: 90, width: 290, height: 60 })).toBeNull();
    expect(mainThing(found([thing("Week", 110, 110, 100, 20, "cell")]), { x: 90, y: 90, width: 420, height: 140 })).toBeNull();
    expect(mainThing(found([thing("A whole paragraph", 0, 0, 1000, 600, "paragraph")]), { x: 100, y: 100, width: 100, height: 30 })).toBeNull();
    expect(mainThing(null, { x: 0, y: 0, width: 10, height: 10 })).toBeNull();
  });

  it("is never a private box", () => {
    const secret = { url: "", role: "textbox", name: "Password", rect: { x: 100, y: 100, width: 200, height: 40 }, secret: true };
    expect(mainThing(found([], secret), { x: 90, y: 90, width: 220, height: 60 })).toBeNull();
  });
});
