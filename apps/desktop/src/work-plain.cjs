// Words that came off a screen, made safe to put in what an agent reads: they can't start a line of their
// own there, so they can't pass for something its person said. A copy of packages/core/src/plain.ts, which
// this app can't import; a test keeps the two saying the same.

/** Line breaks of every kind, other control characters, and marks that turn text round or hide in it. */
const BREAKS = /[\p{Cc}\u2028\u2029\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/gu;

/** On one line, whatever was in it. */
const oneLine = (s) => String(s ?? "").replace(BREAKS, " ").replace(/ {2,}/g, " ").trim();
/** The same, in quotes. */
const quoted = (s) => JSON.stringify(oneLine(s));

/** No longer than `max`, and never half a character. */
function cutTo(s, max) {
  if (s.length <= max) return s;
  const end = s.charCodeAt(max - 1);
  return s.slice(0, end >= 0xd800 && end <= 0xdbff ? max - 1 : max);
}
/** One cleaned line, no longer than `max`. */
const clean = (s, max) => cutTo(oneLine(s), max);

module.exports = { oneLine, quoted, cutTo, clean };
