/**
 * Where the pointer is on an agent's screen as the page shows it, and where something on that screen
 * is in the page. Pure: from the picture's box (CSS pixels, as getBoundingClientRect gives it, so page
 * zoom and transforms are already in) and the screen's own size. Device pixels don't come into it.
 */

export interface Size {
  width: number;
  height: number;
}
export interface Box extends Size {
  left: number;
  top: number;
}
export interface Point {
  x: number;
  y: number;
}
/** In the screen's own pixels. */
export interface Rect extends Point, Size {}

/** A pointer position as fractions of the screen and its pixels; null off the picture. */
export function pointerOn(client: Point, picture: Box, screen: Size): { fx: number; fy: number; x: number; y: number } | null {
  const fx = (client.x - picture.left) / picture.width;
  const fy = (client.y - picture.top) / picture.height;
  // a picture with no size gives NaN, which is off it too
  if (!(fx >= 0 && fy >= 0 && fx <= 1 && fy <= 1)) return null;
  return { fx, fy, x: Math.round(fx * screen.width), y: Math.round(fy * screen.height) };
}

/** The same, kept on the picture: a drag that leaves it stops at its edge. */
export function pinnedOn(client: Point, picture: Box, screen: Size): Point {
  const part = (at: number, start: number, size: number) => (size > 0 ? Math.max(0, Math.min(1, (at - start) / size)) : 0);
  return { x: Math.round(part(client.x, picture.left, picture.width) * screen.width), y: Math.round(part(client.y, picture.top, picture.height) * screen.height) };
}

/** A rect on the screen as CSS pixels within `layer`, a box in the page; `scale` is how much a transform blew that layer up. */
export function onView(r: Rect, picture: Box, screen: Size, layer: Box, scale = 1): Rect {
  const sx = screen.width ? picture.width / screen.width : 0, sy = screen.height ? picture.height / screen.height : 0;
  return { x: (picture.left + r.x * sx - layer.left) / scale, y: (picture.top + r.y * sy - layer.top) / scale, width: (r.width * sx) / scale, height: (r.height * sy) / scale };
}

/** Whole pixels, inside the screen. */
export function clipTo(r: Rect, screen: Size): Rect {
  const within = (v: number, max: number) => Math.max(0, Math.min(max, Math.round(v)));
  const x = within(r.x, screen.width), y = within(r.y, screen.height);
  return { x, y, width: within(r.x + r.width, screen.width) - x, height: within(r.y + r.height, screen.height) - y };
}

/** The rect between two corners, whichever way they were dragged. */
export const spanning = (a: Point, b: Point): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });

export const contains = (r: Rect, p: Point) => p.x >= r.x && p.y >= r.y && p.x <= r.x + r.width && p.y <= r.y + r.height;

/** A rect as fractions of the screen (a pick's `part`). */
export function partOf(r: Rect, screen: Size): Rect {
  const share = (v: number, of: number) => (of > 0 ? Math.max(0, Math.min(1, v / of)) : 0);
  return { x: share(r.x, screen.width), y: share(r.y, screen.height), width: share(r.width, screen.width), height: share(r.height, screen.height) };
}

/** A patch of the screen around a point, kept on it: what a click takes when nothing says what's there. */
export function patchAt(p: Point, screen: Size): Rect {
  const width = Math.min(240, screen.width), height = Math.min(160, screen.height);
  const start = (at: number, size: number, max: number) => Math.max(0, Math.min(max - size, Math.round(at - size / 2)));
  return { x: start(p.x, width, screen.width), y: start(p.y, height, screen.height), width, height };
}

/** What's around a rect, for the second picture: twice its size, never less than a fair view, kept on the screen. */
export function around(r: Rect, screen: Size): Rect {
  const width = Math.min(screen.width, Math.max(640, r.width * 2)), height = Math.min(screen.height, Math.max(420, r.height * 2));
  const start = (middle: number, size: number, max: number) => Math.max(0, Math.min(max - size, Math.round(middle - size / 2)));
  return { x: start(r.x + r.width / 2, width, screen.width), y: start(r.y + r.height / 2, height, screen.height), width, height };
}

/** How much two rects share, in square pixels. */
export const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
