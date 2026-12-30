import { describe, expect, it } from "vitest";
import { areaFor, CELLS, differs, greys, OVER, watched, type Watched } from "./marksChange.ts";

/** A grey picture of `width`×`height` page pixels, shown at `scale`, with what's on it painted over each other. */
type Paint = { x: number; y: number; width: number; height: number; grey: number };
const page = (width: number, height: number, ground: number, things: Paint[]) => (x: number, y: number) => {
  let g = ground;
  for (const t of things) if (x >= t.x && x < t.x + t.width && y >= t.y && y < t.y + t.height) g = t.grey;
  return x < width && y < height ? g : ground;
};

/** Lines of text: dark strokes, the same for the same `seed`. */
function words(seed: number, lines: number, top = 10): Paint[] {
  let s = seed;
  const next = (of: number) => (s = (s * 1103515245 + 12345) % 2147483648) % of;
  const out: Paint[] = [];
  for (let line = 0; line < lines; line++)
    for (let x = 8; x < 280; x += 9) if (next(10) < 7) out.push({ x, y: top + line * 22 + next(3), width: 3 + next(4), height: 9 + next(3), grey: 40 });
  return out;
}

const WIDTH = 300, HEIGHT = 120;

/** What lookAt would see of a place this size: its pixels, averaged down to the cells. */
function look(at: (x: number, y: number) => number, { noise = 0, width = WIDTH, height = HEIGHT } = {}): Uint8Array {
  const side = CELLS * OVER;
  const rgba = new Uint8ClampedArray(side * side * 4);
  let jitter = 7;
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      // the source pixels under this one, each sampled from the page at its own middle
      let sum = 0;
      for (let j = 0; j < 4; j++)
        for (let i = 0; i < 4; i++) {
          const px = Math.floor(((x + (i + 0.5) / 4) / side) * width), py = Math.floor(((y + (j + 0.5) / 4) / side) * height);
          sum += at(px + 0.5, py + 0.5);
        }
      jitter = (jitter * 75 + 74) % 65537;
      const g = sum / 16 + (noise ? (jitter % (2 * noise + 1)) - noise : 0);
      rgba.set([g, g, g, 255], (y * side + x) * 4);
    }
  return greys(rgba)!;
}

const table = words(1, 5);
const before = look(page(WIDTH, HEIGHT, 250, table));

describe("what doesn't count as a change", () => {
  it("is the noise of a compressed picture", () => {
    expect(differs(before, look(page(WIDTH, HEIGHT, 250, table), { noise: 8 }))).toBe(false);
  });

  it("is a caret that blinks", () => {
    expect(differs(before, look(page(WIDTH, HEIGHT, 250, [...table, { x: 150, y: 54, width: 2, height: 18, grey: 0 }])))).toBe(false);
  });

  it("is the tint of something hovered, over part of it or all of it", () => {
    expect(differs(before, look(page(WIDTH, HEIGHT, 250, [{ x: 0, y: 30, width: WIDTH, height: 24, grey: 235 }, ...table])))).toBe(false);
    expect(differs(before, look(page(WIDTH, HEIGHT, 232, table)))).toBe(false);
  });

  it("is a line that comes under a link", () => {
    expect(differs(before, look(page(WIDTH, HEIGHT, 250, [...table, { x: 20, y: 105, width: 240, height: 2, grey: 20 }])))).toBe(false);
  });
});

describe("what does", () => {
  it("is one value for another, a small part of the place", () => {
    // a table cell, 115 by 26: "36.90" becomes "41.90", so only the first two figures differ
    const size = { width: 115, height: 26 };
    const bar = (x: number, y: number, width: number, height: number): Paint => ({ x, y, width, height, grey: 30 });
    const three = [bar(52, 8, 6, 2), bar(52, 12, 6, 2), bar(52, 16, 6, 2), bar(57, 8, 2, 10)];
    const six = [bar(62, 8, 6, 2), bar(62, 12, 6, 2), bar(62, 16, 6, 2), bar(62, 8, 2, 10), bar(66, 12, 2, 6)];
    const four = [bar(52, 8, 2, 6), bar(52, 13, 8, 2), bar(57, 8, 2, 10)];
    const one = [bar(65, 8, 2, 10), bar(62, 16, 8, 2)];
    const rest = [bar(75, 8, 6, 10), bar(84, 8, 6, 10)];
    const cell = (digits: Paint[]) => look(page(115, 26, 250, [...digits, ...rest]), size);
    expect(differs(cell([...three, ...six]), cell([...four, ...one]))).toBe(true);
    expect(differs(cell([...three, ...six]), cell([...three, ...six]))).toBe(false);
  });

  it("is text that scrolled", () => {
    const scrolled = table.map((t) => ({ ...t, y: t.y - 11 }));
    expect(differs(before, look(page(WIDTH, HEIGHT, 250, scrolled)))).toBe(true);
  });

  it("is a dialog opening over it, with the page dimmed behind", () => {
    const dimmed = table.map((t) => ({ ...t, grey: 20 }));
    expect(differs(before, look(page(WIDTH, HEIGHT, 125, [...dimmed, { x: 60, y: 20, width: 180, height: 80, grey: 255 }])))).toBe(true);
    // even where the dialog doesn't reach
    expect(differs(before, look(page(WIDTH, HEIGHT, 125, dimmed)))).toBe(true);
  });

  it("is another page", () => {
    expect(differs(before, look(page(WIDTH, HEIGHT, 250, words(99, 4, 3))))).toBe(true);
  });
});

describe("watching a place", () => {
  const a = before, b = look(page(WIDTH, HEIGHT, 250, words(99, 4, 3))), c = look(page(WIDTH, HEIGHT, 30, []));
  const run = (looks: Uint8Array[]) => {
    let w: Watched = { off: 0 };
    return looks.map((l) => {
      const r = watched(w, l);
      w = r.next;
      return r.gone;
    });
  };

  it("takes the first two looks in a row that agree as how it was", () => {
    // still loading, then still: b is what it was, so a later a is the change
    expect(run([c, a, b, b, a, a])).toEqual([false, false, false, false, false, true]);
  });

  it("goes only once it has been another two looks in a row", () => {
    expect(run([a, a, b, a, b, a])).toEqual([false, false, false, false, false, false]);
    expect(run([a, a, b, b])).toEqual([false, false, false, true]);
  });

  it("never goes while it can't settle", () => {
    expect(run([a, b, c, a, b, c]).some(Boolean)).toBe(false);
  });
});

it("sees nothing in a picture that isn't painted yet", () => {
  expect(greys(new Uint8ClampedArray(CELLS * OVER * CELLS * OVER * 4))).toBeNull();
});

it("looks at the place itself, at least a little of the screen around a point, and never past its edge", () => {
  const screen = { width: 1280, height: 800 };
  const place = { x: 0.25, y: 0.5, width: 0.25, height: 0.1 };
  expect(areaFor(place, screen)).toEqual(place);
  const point = areaFor({ x: 0.5, y: 0.5, width: 0, height: 0 }, screen);
  expect([point.width * 1280, point.height * 800].map(Math.round)).toEqual([48, 32]);
  expect((point.x + point.width / 2) * 1280).toBeCloseTo(640);
  const corner = areaFor({ x: 1, y: 1, width: 0, height: 0 }, screen);
  expect(corner.x + corner.width).toBeCloseTo(1);
  expect(corner.y + corner.height).toBeCloseTo(1);
});
