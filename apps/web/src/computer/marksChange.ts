/**
 * Whether what's under a mark is still what it was drawn on. The picture there is looked at small and grey,
 * in the picture's own pixels, so how large a view shows it never matters. The noise of a compressed picture,
 * a blinking caret, a line that comes under a link and the tint of something hovered don't count. Another
 * value in the same place, text that scrolled, a dialog over it or a new page do, once they've been there two
 * looks in a row. A picture that comes at another resolution is another thing to compare with (`source`):
 * resampled text differs from itself more than one number does from the next. Pure but for lookAt.
 */
import type { ScreenPart } from "@bubble-ai/core";
import type { Size } from "../components/pointing/geometry.ts";

/** How often what's under the marks is looked at. */
export const LOOK_MS = 400;
/** A look is this many cells each way. */
export const CELLS = 24;
/** It's drawn this many times larger first and averaged down, so a look doesn't depend on which pixels were hit. */
export const OVER = 4;
/** A cell this much lighter or darker (of 255) is another one. */
const CELL = 28;
/** A tint: everything moving together by no more than this. */
const TINT = 24;
/** This share of the cells has to be another for the picture to be: one number for another is little more… */
const SHARE = 0.01;
/** …and they have to reach further than this both across and down: a caret and an underline are thinner. */
const THIN = 2;
/** Around a place too small to tell anything by (a point), in the screen's own pixels. */
const LEAST = { width: 48, height: 32 };

/** The part of the screen that's looked at for a mark's place: the place itself, never too small, kept on the screen. */
export function areaFor(place: ScreenPart, screen: Size): ScreenPart {
  const side = (at: number, size: number, least: number) => {
    const wide = Math.min(1, Math.max(size, least));
    return [Math.max(0, Math.min(1 - wide, at + size / 2 - wide / 2)), wide];
  };
  const [x, width] = side(place.x, place.width, LEAST.width / screen.width);
  const [y, height] = side(place.y, place.height, LEAST.height / screen.height);
  return { x, y, width, height };
}

/** RGBA of a `CELLS × OVER` square picture → the grey of each cell. Null when it isn't painted yet. */
export function greys(rgba: ArrayLike<number>): Uint8Array | null {
  const side = CELLS * OVER;
  const sums = new Float64Array(CELLS * CELLS);
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const i = (y * side + x) * 4;
      if (rgba[i + 3] < 128) return null;
      sums[Math.floor(y / OVER) * CELLS + Math.floor(x / OVER)] += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    }
  return Uint8Array.from(sums, (s) => Math.round(s / (OVER * OVER)));
}

/** Whether two looks show different things. */
export function differs(a: Uint8Array, b: Uint8Array): boolean {
  const moved = Int16Array.from(a, (v, i) => b[i] - v).sort();
  const tint = Math.max(-TINT, Math.min(TINT, moved[moved.length >> 1]));
  let other = 0;
  const across = new Set<number>(), down = new Set<number>();
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(b[i] - a[i] - tint) <= CELL) continue;
    other++;
    across.add(i % CELLS);
    down.add(Math.floor(i / CELLS));
  }
  return other > a.length * SHARE && across.size > THIN && down.size > THIN;
}

/** What's known of one place. */
export interface Watched {
  /** what it looked like: the first two looks in a row that agreed */
  base?: Uint8Array;
  last?: Uint8Array;
  /** looks in a row that weren't like it */
  off: number;
}

export function watched(w: Watched, look: Uint8Array): { next: Watched; gone: boolean } {
  if (!w.base) return { next: { off: 0, last: look, ...(w.last && !differs(w.last, look) ? { base: w.last } : {}) }, gone: false };
  const off = differs(w.base, look) ? w.off + 1 : 0;
  return { next: { base: w.base, off }, gone: off >= 2 };
}

/** A look at `part` of the live picture, and the resolution it was taken at; null while there's nothing to see. */
export function lookAt(picture: HTMLCanvasElement | HTMLImageElement, part: ScreenPart, on: HTMLCanvasElement): { cells: Uint8Array; source: string } | null {
  // a picture still coming in draws as nothing, which would look like a change
  const image = "naturalWidth" in picture;
  if (image && !picture.complete) return null;
  const width = image ? picture.naturalWidth : picture.width, height = image ? picture.naturalHeight : picture.height;
  if (!width || !height) return null;
  const side = CELLS * OVER;
  on.width = on.height = side;
  const at = on.getContext("2d", { willReadFrequently: true });
  if (!at) return null;
  at.imageSmoothingQuality = "high";
  at.drawImage(picture, part.x * width, part.y * height, part.width * width, part.height * height, 0, 0, side, side);
  const cells = greys(at.getImageData(0, 0, side, side).data);
  return cells && { cells, source: `${width}x${height}` };
}
