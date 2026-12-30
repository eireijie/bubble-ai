import { describe, expect, it } from "vitest";
import { around, clipTo, onView, partOf, patchAt, pinnedOn, pointerOn, spanning } from "./geometry.ts";

const screen = { width: 1280, height: 800 };

describe("the pointer on the picture", () => {
  it("maps to the screen's pixels, whatever size the picture is shown at", () => {
    const box = { left: 100, top: 50, width: 640, height: 400 };
    expect(pointerOn({ x: 100, y: 50 }, box, screen)).toEqual({ fx: 0, fy: 0, x: 0, y: 0 });
    expect(pointerOn({ x: 420, y: 250 }, box, screen)).toEqual({ fx: 0.5, fy: 0.5, x: 640, y: 400 });
    expect(pointerOn({ x: 740, y: 450 }, box, screen)).toEqual({ fx: 1, fy: 1, x: 1280, y: 800 });
    for (const off of [{ x: 99, y: 100 }, { x: 741, y: 100 }, { x: 400, y: 49 }, { x: 400, y: 451 }]) expect(pointerOn(off, box, screen)).toBeNull();
    // nothing shown yet
    expect(pointerOn({ x: 0, y: 0 }, { left: 0, top: 0, width: 0, height: 0 }, screen)).toBeNull();
  });

  // the browser gives boxes and pointers in CSS pixels, so a denser screen or a zoomed page changes only the numbers
  it.each([1, 1.5, 2])("is the same at device pixel ratio %s and at any page zoom", (dpr) => {
    for (const zoom of [0.8, 1, 1.25, 2]) {
      const css = 1280 / dpr / zoom;
      const box = { left: 37 / zoom, top: 11 / zoom, width: css, height: css * (800 / 1280) };
      const at = pointerOn({ x: box.left + css / 4, y: box.top + box.height * 0.75 }, box, screen)!;
      expect([at.x, at.y]).toEqual([320, 600]);
    }
  });

  it("takes the bars around a letterboxed picture for off the screen", () => {
    // a 640 x 640 view of a 1280 x 800 screen: 120 px of black above and below
    const box = { left: 0, top: 120, width: 640, height: 400 };
    expect(pointerOn({ x: 320, y: 60 }, box, screen)).toBeNull();
    expect(pointerOn({ x: 320, y: 580 }, box, screen)).toBeNull();
    expect(pointerOn({ x: 320, y: 320 }, box, screen)).toMatchObject({ x: 640, y: 400 });
  });

  it("stops a drag that leaves the picture at its edge", () => {
    const box = { left: 100, top: 50, width: 640, height: 400 };
    expect(pinnedOn({ x: 20, y: 250 }, box, screen)).toEqual({ x: 0, y: 400 });
    expect(pinnedOn({ x: 900, y: 900 }, box, screen)).toEqual({ x: 1280, y: 800 });
    expect(pinnedOn({ x: 420, y: -5 }, box, screen)).toEqual({ x: 640, y: 0 });
  });
});

describe("a rect on the screen, over the page", () => {
  const box = { left: 100, top: 50, width: 640, height: 400 };
  const layer = { left: 80, top: 30, width: 700, height: 460 };

  it("lands where the picture shows it", () => {
    expect(onView({ x: 640, y: 400, width: 128, height: 80 }, box, screen, layer)).toEqual({ x: 340, y: 220, width: 64, height: 40 });
  });

  it("takes out a transform that scaled the layer", () => {
    // the layer drawn at twice its size: page pixels halve back into its own
    expect(onView({ x: 640, y: 400, width: 128, height: 80 }, box, screen, layer, 2)).toEqual({ x: 170, y: 110, width: 32, height: 20 });
  });
});

describe("rects", () => {
  it("are whole pixels inside the screen, whichever way they were dragged", () => {
    expect(spanning({ x: 300, y: 200 }, { x: 100, y: 250 })).toEqual({ x: 100, y: 200, width: 200, height: 50 });
    expect(clipTo({ x: -10.4, y: 790, width: 100, height: 40 }, screen)).toEqual({ x: 0, y: 790, width: 90, height: 10 });
    expect(clipTo({ x: 2000, y: 0, width: 5, height: 5 }, screen)).toEqual({ x: 1280, y: 0, width: 0, height: 5 });
    expect(partOf({ x: 320, y: 200, width: 640, height: 400 }, screen)).toEqual({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 });
  });

  it("make a patch around a click, and a view of what's around a pick, both kept on the screen", () => {
    expect(patchAt({ x: 640, y: 400 }, screen)).toEqual({ x: 520, y: 320, width: 240, height: 160 });
    expect(patchAt({ x: 5, y: 795 }, screen)).toEqual({ x: 0, y: 640, width: 240, height: 160 });
    expect(patchAt({ x: 5, y: 5 }, { width: 100, height: 60 })).toEqual({ x: 0, y: 0, width: 100, height: 60 });
    expect(around({ x: 600, y: 380, width: 80, height: 32 }, screen)).toEqual({ x: 320, y: 186, width: 640, height: 420 });
    expect(around({ x: 10, y: 10, width: 80, height: 32 }, screen)).toEqual({ x: 0, y: 0, width: 640, height: 420 });
    // the whole screen has nothing around it
    expect(around({ x: 0, y: 0, width: 1280, height: 800 }, screen)).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
  });
});
