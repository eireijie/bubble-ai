/**
 * Words that came off a screen, a page or an app, made safe to put in what an agent reads: they can't
 * start a line of their own there, so they can't pass for a numbered thing, a step, a heading, or
 * something its person said. What they say is still only what was on the screen.
 */
import { z } from "zod";

/** Line breaks of every kind, other control characters, and marks that turn text round or hide in it. */
const BREAKS = /[\p{Cc}\u2028\u2029\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/gu;
/** On one line, whatever was in it. */
export const oneLine = (s: string): string => s.replace(BREAKS, " ").replace(/ {2,}/g, " ").trim();
/** The same, in quotes. */
export const quoted = (s: string): string => JSON.stringify(oneLine(s));
/** Several lines, each behind a bar, so none can stand at the margin. */
export const barred = (s: string): string =>
  s.split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/).map((l) => `  | ${oneLine(l)}`.trimEnd()).join("\n");

/** No longer than `max`, and never half a character. */
export function cutTo(s: string, max: number): string {
  if (s.length <= max) return s;
  const end = s.charCodeAt(max - 1);
  return s.slice(0, end >= 0xd800 && end <= 0xdbff ? max - 1 : max);
}
/** Text a computer read, cut when it's long: one long title must never cost the whole message. */
export const captured = (max: number) => z.string().transform((s) => cutTo(s, max));

const FRACTION = "fractions of the picture, from 0 to 1 (not pixels)";
const part = z.number().finite().min(0, FRACTION).max(1, FRACTION);
/** A place in a picture, as fractions of it. Refused when it isn't: pixels would land somewhere else. */
export const ScreenPart = z.object({ x: part, y: part, width: part, height: part });
export type ScreenPart = z.infer<typeof ScreenPart>;
const near = z.number().finite().transform((v) => Math.max(0, Math.min(1, v)));
/** The same for a place a computer worked out itself, where rounding may go a hair past the edge. */
export const MeasuredPart = z.object({ x: near, y: near, width: near, height: near });
