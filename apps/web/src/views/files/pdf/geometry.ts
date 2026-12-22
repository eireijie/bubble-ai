/**
 * Where things are on a PDF page. The server takes points from the top-left corner of the page as
 * it's shown (rotation applied), x right and y down (apps/hub/src/pdf.ts). PDF.js gives rectangles
 * in the page's own space (origin bottom-left, not rotated). These are the ways between them, and
 * from points to pixels.
 */

export type Turn = 0 | 90 | 180 | 270;

export const turnOf = (degrees: number): Turn => ((((Math.round(degrees / 90) * 90) % 360) + 360) % 360) as Turn;

/** The visible part of a page in its own space, as PDF.js gives it: [x0, y0, x1, y1]. */
export type View = [number, number, number, number];

export interface Size {
  width: number;
  height: number;
}
/** From the top-left of a page as shown, in points. */
export interface Rect extends Size {
  x: number;
  y: number;
}

/** How big the page is when shown turned by `turn`. */
export function shownSize([x0, y0, x1, y1]: View, turn: Turn): Size {
  const width = x1 - x0;
  const height = y1 - y0;
  return turn % 180 ? { width: height, height: width } : { width, height };
}

/** A point in the page's own space, as shown. */
export function toShown([x0, y0, x1, y1]: View, turn: Turn, px: number, py: number): { x: number; y: number } {
  if (turn === 90) return { x: py - y0, y: px - x0 };
  if (turn === 180) return { x: x1 - px, y: py - y0 };
  if (turn === 270) return { x: y1 - py, y: x1 - px };
  return { x: px - x0, y: y1 - py };
}

/** A rectangle given by two corners in the page's own space, as shown. */
export function rectShown(view: View, turn: Turn, [ax, ay, bx, by]: number[]): Rect {
  return between(toShown(view, turn, ax!, ay!), toShown(view, turn, bx!, by!));
}

/** The rectangle with these two corners. */
export function between(a: { x: number; y: number }, b: { x: number; y: number }): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

/** A rectangle on a page as shown, after the page is turned clockwise by `by`. `page` is its size before. */
export function turnRect(r: Rect, page: Size, by: Turn): Rect {
  if (by === 90) return { x: page.height - r.y - r.height, y: r.x, width: r.height, height: r.width };
  if (by === 180) return { x: page.width - r.x - r.width, y: page.height - r.y - r.height, width: r.width, height: r.height };
  if (by === 270) return { x: r.y, y: page.width - r.x - r.width, width: r.height, height: r.width };
  return r;
}

/** Keep a rectangle on a page of this size (moving it, then cutting it). */
export function inside(r: Rect, page: Size): Rect {
  const width = Math.min(r.width, page.width);
  const height = Math.min(r.height, page.height);
  return { x: Math.max(0, Math.min(r.x, page.width - width)), y: Math.max(0, Math.min(r.y, page.height - height)), width, height };
}

export const round = (n: number) => Math.round(n * 100) / 100;

/** A place on screen (CSS pixels, from the page's top-left corner) as points on the page. */
export function toPoints(px: number, py: number, scale: number): { x: number; y: number } {
  return { x: px / scale, y: py / scale };
}

// --- zoom and pixels --------------------------------------------------------------------------

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 4;
export const clampZoom = (z: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
/** The next step up or down, the way browsers step. */
export function zoomStep(zoom: number, dir: 1 | -1): number {
  const steps = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
  const next = dir > 0 ? steps.find((s) => s > zoom + 0.01) : [...steps].reverse().find((s) => s < zoom - 0.01);
  return next ?? clampZoom(zoom);
}

/** The most a page is shown at when it isn't zoomed: a letter page 600px wide, as designed. */
export const FIT_MAX = 600 / 612;

/** CSS pixels per point at zoom 1: the widest page fits the space, never bigger than FIT_MAX (phones use it all). */
export function fitScale(area: number, widest: number, phone = false): number {
  if (area <= 0 || widest <= 0) return FIT_MAX;
  const room = Math.max(120, area - (phone ? 16 : 48));
  return phone ? room / widest : Math.min(room / widest, FIT_MAX);
}

/** The most pixels one canvas may have: Safari on phones draws nothing past this. */
export const MAX_CANVAS_PIXELS = 16_000_000;

/** How big to make a canvas shown at `css` size: sharp on dense screens, within what a browser can hold. */
export function canvasSize(css: Size, density: number): Size & { ratio: number } {
  let ratio = Math.max(1, density || 1);
  const pixels = css.width * css.height * ratio * ratio;
  if (pixels > MAX_CANVAS_PIXELS) ratio *= Math.sqrt(MAX_CANVAS_PIXELS / pixels);
  return { width: Math.floor(css.width * ratio), height: Math.floor(css.height * ratio), ratio };
}

// --- which pages are near the screen -----------------------------------------------------------

export interface Stack {
  /** the top of each item, in order */
  tops: number[];
  total: number;
}

/** Items of these heights one under another, `gap` apart. */
export function stack(heights: number[], gap: number, pad = 0): Stack {
  const tops: number[] = [];
  let at = pad;
  for (const h of heights) {
    tops.push(at);
    at += h + gap;
  }
  return { tops, total: heights.length ? at - gap + pad : pad * 2 };
}

/** The item at (or just above) a height. */
export function itemAt({ tops }: Stack, y: number): number {
  let lo = 0;
  let hi = tops.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tops[mid]! <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The first and last item worth drawing: what's on screen and `extra` pixels either side. */
export function nearRange(s: Stack, scrollTop: number, height: number, extra: number): [number, number] {
  return [itemAt(s, scrollTop - extra), itemAt(s, scrollTop + height + extra)];
}
