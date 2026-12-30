// A mark request as far as it's understood here: what to draw, where each goes (core's MarkAt), the step
// it's on and whether it waits. The hub's checks aren't relied on.
const { clean } = require("./work-plain.cjs");
const { cleanPart } = require("./work-screen.cjs");

/** The page is told these (preload.cjs), so it can leave out what an older app wouldn't know. */
const KINDS = new Set(["point", "box", "circle", "arrow", "underline", "differ"]);
const whole = (v, max) => Number.isInteger(v) && v >= 1 && v <= max;

function cleanAt(at) {
  if (typeof at?.pick === "string" && at.pick && at.pick.length <= 60) return { pick: at.pick };
  if (whole(at?.look, 1e9) && whole(at.n, 5000)) return { look: at.look, n: at.n };
  if (!whole(at?.see, 1e9)) return null;
  if (whole(at.n, 5000)) return { see: at.see, n: at.n };
  const part = cleanPart(at.part);
  return part ? { see: at.see, part } : null;
}

/** One mark, or null when it can't be drawn as asked. The other place of a `differ` is kept as `from`: both are found, followed and hidden together, as an arrow's ends are. */
function cleanMark(m) {
  const at = cleanAt(m.at);
  const other = m.kind === "differ" ? m.and : m.from;
  const from = other === undefined ? undefined : cleanAt(other);
  if (!at || from === null || (m.kind === "differ" && !from)) return null;
  return { kind: m.kind, at, from, label: typeof m.label === "string" ? clean(m.label, 120) : "" };
}

/**
 * `{ marks: [{kind, at, from?, label}], step, wait, skipped }`, or null when it can't all be drawn as asked. A
 * kind from a newer agent's tools is left out and counted (`skipped`); with nothing else to draw it's refused.
 */
function cleanRequest(r) {
  if (!Array.isArray(r?.marks) || !r.marks.length || r.marks.length > 8) return null;
  const known = r.marks.filter((m) => typeof m?.kind !== "string" || KINDS.has(m.kind));
  const marks = known.map((m) => (KINDS.has(m?.kind) ? cleanMark(m) : null));
  if (!marks.length || marks.includes(null)) return null;
  const step = r.step && whole(r.step.n, 50) && whole(r.step.of, 50) ? { n: r.step.n, of: r.step.of } : null;
  return { marks, step, wait: r.wait === true, skipped: r.marks.length - known.length };
}

module.exports = { cleanRequest };
