import { afterEach, describe, expect, it, vi } from "vitest";
import { snapshotOf } from "./snapshot.ts";

afterEach(() => vi.unstubAllGlobals());

it("paints private boxes black on the cut piece, a little past their edges", () => {
  const painted: [string, number[]][] = [];
  vi.stubGlobal("document", {
    createElement: () => {
      const canvas = {
        width: 0,
        height: 0,
        toDataURL: () => "data:image/jpeg;base64,AAAA",
        getContext: () => ({
          fillStyle: "",
          drawImage: () => {},
          fillRect(x: number, y: number, w: number, h: number) {
            painted.push([this.fillStyle, [x, y, w, h]]);
          },
        }),
      };
      return canvas;
    },
  });
  const snap = snapshotOf({} as HTMLImageElement, { width: 1280, height: 800 })!;
  // the piece is 400×200 of the screen from (100, 100), cut at half size
  snap.cut({ x: 100, y: 100, width: 400, height: 200 }, 200, [{ x: 200, y: 140, width: 100, height: 20 }]);
  expect(painted).toEqual([["#000", [48, 18, 54, 14]]]);
  painted.length = 0;
  snap.cut({ x: 100, y: 100, width: 400, height: 200 }, 200);
  expect(painted).toEqual([]);
});

it("tells a screen that changed from the noise of a compressed picture", () => {
  // each canvas holds one grey for all of it, with one cell of its own
  const make = (grey: number, cell = grey) => ({ grey, cell });
  let copies: { grey: number; cell: number }[] = [];
  vi.stubGlobal("document", {
    createElement: () => {
      const canvas: { width: number; height: number; holds?: { grey: number; cell: number }; getContext(): object } = {
        width: 0,
        height: 0,
        getContext: () => ({
          drawImage: (from: { holds?: { grey: number; cell: number } }) => void (canvas.holds = from.holds ?? copies.shift()),
          getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i < 4 ? canvas.holds!.cell : canvas.holds!.grey)) }),
        }),
      };
      return canvas;
    },
  });
  const size = { width: 1280, height: 800 }, whole = { x: 0, y: 0, ...size };
  const take = (what: { grey: number; cell: number }, of = size) => ((copies = [what]), snapshotOf({} as HTMLImageElement, of)!);
  const was = take(make(200));
  expect(take(make(203)).same(was, whole)).toBe(true);
  expect(take(make(200, 160)).same(was, whole)).toBe(false);
  // another resolution is another picture
  expect(take(make(200), { width: 640, height: 400 }).same(was, whole)).toBe(false);
});
