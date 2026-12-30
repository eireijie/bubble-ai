/**
 * What a person drew on a screen (Point and Chat, drawing): a mostly flat line underlines what's just above it,
 * anything else circles what's in it, and a scribble too small to be either is a click. How it was drawn is
 * judged in the page's pixels, which is what the hand moved; what it means is in the screen's own. Pure.
 */
import type { Inspected, PageElement } from "@bubble-ai/core";
import { clipTo, overlap, type Point, type Rect, type Size } from "./geometry.ts";

export interface Drawn {
  /** in the page's CSS pixels */
  client: Point;
  /** on the screen */
  at: Point;
}

export type Shape = { kind: "tap"; at: Point } | { kind: "underline" | "circle"; rect: Rect };

/** Smaller than this each way, it's a click. */
const TAP = 14;
/** A line: no longer than this many times straight from end to end… */
const WANDER = 1.35;
/** …no steeper than this… */
const STEEPEST = 18;
/** …and never further from straight than this, or this share of its length. */
const BEND = [8, 0.1];
/** About one line of text, in the screen's pixels: what an underline is under. */
export const TEXT_LINE = 28;

const span = (points: Point[]): Rect => {
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
};

/** Whether the hand drew a line across, more or less flat. */
function flat(points: Point[]): boolean {
  const a = points[0], b = points[points.length - 1];
  const dx = b.x - a.x, dy = b.y - a.y, straight = Math.hypot(dx, dy);
  if (straight < TAP) return false;
  let travelled = 0, off = 0;
  for (let i = 1; i < points.length; i++) {
    const p = points[i], q = points[i - 1];
    travelled += Math.hypot(p.x - q.x, p.y - q.y);
    off = Math.max(off, Math.abs(dy * (p.x - a.x) - dx * (p.y - a.y)) / straight);
  }
  const steep = (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI;
  return steep <= STEEPEST && travelled <= straight * WANDER && off <= Math.max(BEND[0], straight * BEND[1]);
}

/** What a stroke means; `rect` is the place on the screen that's meant. */
export function recognise(stroke: Drawn[], screen: Size): Shape {
  const hand = span(stroke.map((p) => p.client));
  if (hand.width < TAP && hand.height < TAP) return { kind: "tap", at: stroke[0].at };
  const place = span(stroke.map((p) => p.at));
  if (!flat(stroke.map((p) => p.client))) return { kind: "circle", rect: clipTo(place, screen) };
  // the line, and a line of text above it
  return { kind: "underline", rect: clipTo({ x: place.x, y: place.y - TEXT_LINE, width: place.width, height: place.height + TEXT_LINE }, screen) };
}

/** Where a drawn thing's number sits: on the ink, at the point nearest its top left corner. */
export function numberOn(ink: Point[]): Point {
  const box = span(ink);
  return ink.reduce((best, p) => (Math.hypot(p.x - box.x, p.y - box.y) < Math.hypot(best.x - box.x, best.y - box.y) ? p : best));
}

/** Of a thing, this much has to be in the drawn place to count as in it. */
const INSIDE = 0.7;
/** A thing that fills this much of the place is what was meant… */
const MOST = 0.5;
/** …or, the only one there apart from what's inside it, this much: a circle is drawn loosely. */
const ALONE = 0.2;

/** The one thing that makes up most of a drawn place, or null: then it's the place itself that was meant. */
export function mainThing(found: Inspected | null, place: Rect): PageElement | null {
  if (!found) return null;
  const whole = found.element;
  const things: PageElement[] = [
    // what the computer says is at the middle knows more about itself than a thing in a list does
    ...(whole?.rect ? [whole] : []),
    ...(found.things ?? []).map((t) => ({ url: found.window?.url ?? "", ...(found.window && !found.window.url ? { app: found.window.app } : {}), role: t.role, name: t.name, rect: t.rect, ...(t.value ? { value: t.value } : {}) })),
  ];
  const size = (r: Rect) => r.width * r.height;
  const inside = things.filter((t) => !t.secret && t.role !== "window" && t.role !== "document" && size(t.rect!) > 0 && overlap(t.rect!, place) >= size(t.rect!) * INSIDE);
  const biggest = inside.reduce<PageElement | null>((best, t) => (!best || size(t.rect!) > size(best.rect!) ? t : best), null);
  if (!biggest) return null;
  const share = overlap(biggest.rect!, place) / Math.max(1, size(place));
  return share >= MOST || (share >= ALONE && inside.every((t) => overlap(t.rect!, biggest.rect!) >= size(t.rect!) * INSIDE)) ? biggest : null;
}
