// What the bar shows and what our pages are told, worked out from what only this app knows and the few
// words of the call a page may send. Nothing else from a page gets through, and nothing here does anything.
const { shown } = require("./final-step.cjs");

/** A voice this loud is them talking. */
const HEARD = 0.08;
/** Apps listed on the bar, at most. */
const PLACES = 12;

/** The words of the call as the bar may show them: nothing else from the page gets through. */
function words(state) {
  const b = state?.bar ?? {}, a = state?.ask;
  const color = (c) => (typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? c : undefined);
  return {
    voice: b.voice === true, said: shown(b.said, 200), line: shown(b.line, 300), muted: b.muted === true, quiet: b.quiet === true, ready: b.ready === true, types: b.types === true, offline: b.offline === true, talking: b.talking === true,
    level: Number.isFinite(b.level) ? Math.max(0, Math.min(1, b.level)) : 0, color: color(b.look?.color), color2: color(b.look?.color2),
    ask: a && typeof a.id === "string" && a.id.length <= 100 ? { id: a.id, summary: shown(a.summary, 200), plain: a.plain === true, spoken: a.spoken === true } : null,
  };
}

/** The bubble's face on the bar: the first that's true, in the UI-SPEC's order. */
function face(state, { needs, working, watching, paused, own, voice }) {
  const w = words(state);
  if (needs || w.ask) return "needs";
  if (w.offline) return "offline";
  if (working) return "working";
  if (watching) return "watching";
  if (w.talking) return "speaking";
  if (voice && !w.muted && w.level > HEARD) return "listening";
  if (state?.bar?.mood === "working") return "thinking";
  if (paused) return "paused";
  return own ? "away" : "idle";
}

/** A screen or window, as the bar names it. */
const placeName = (surface) => (surface.kind === "display" ? "This Mac" : surface.app);

/** "Safari", "Safari and Music", "Safari, Music and Mail". */
const named = (names) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "");

/** The bar's list of what it sees: this Mac, the apps they've let it into, another window, its own computer. */
function places({ agentName, mode, surface, bundle, apps }) {
  const own = mode === "own";
  const window = !own && surface.kind === "window";
  const listed = apps.slice(0, PLACES);
  return [
    { key: "mac", kind: "mac", label: "This Mac", on: !own && surface.kind === "display" },
    ...listed.map(({ id, name, icon }) => ({ key: `app:${id}`, kind: "app", label: name, ...(icon ? { icon } : {}), on: window && bundle === id })),
    { key: "other", kind: "other", label: "Another window…", on: window && !listed.some((a) => a.id === bundle) },
    { key: "own", kind: "own", label: `${agentName}'s computer`, on: own },
  ];
}

/** What our pages are told about the sharing that's on (LiveNow in apps/web/src/voice/macWork.ts). */
function liveNow(s) {
  if (s?.kind !== "live") return null;
  const { id, agentId, agentName, channelId, mention, voice, mode, surface, paused, work } = s;
  return { id, agentId, agentName, channelId, mention, voice, mode, surface, paused, ...(work ? { work } : {}) };
}

/** A sight or a step, for the list of what was seen and done: the app and its window's title, never what's in it. */
function stepNote(op, app, title) {
  const where = app || "an app";
  const named = title ? `${shown(title, 80)} in ${where}` : where;
  const notes = {
    see: `Saw ${named}`, look: `Read ${named}`, mark: `Pointed things out on ${where}`, press: `Pressed something in ${where}`, fill: `Filled in a box in ${where}`,
    type: `Typed in ${where}`, key: `Pressed keys in ${where}`, menu: `Used a menu in ${where}`, scroll: `Scrolled in ${where}`,
  };
  return notes[op] ?? null;
}

module.exports = { words, face, places, placeName, named, liveNow, stepNote };
