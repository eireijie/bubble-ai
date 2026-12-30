// What just happened on what's shared, from bubble-eyes' events: a short memory ("clicked Add Network",
// "Network opened", "Price now says 4.25") so "why did that happen?" has an answer. At most 40 lines of
// the last 2 minutes, in memory only. Nothing about private windows or secret boxes, nothing while
// paused, and empty again whenever something else is shared. work-see.cjs is what reads it.
const { clean } = require("./work-plain.cjs");

const MAX_LINES = 40;
const KEPT_MS = 2 * 60_000;
/** Things that happen this close together come from one change: they make one line. */
const BURST_MS = 1500;
/** An event not from the shared window itself, this soon after a change of what's shared, may be the last one's. */
const SETTLE_MS = 500;
const NAME = 80;
const GONE = { closed: "closed", hidden: "was hidden", quit: "quit" };

/** A box for a password, a code or a card: not even that it changed. */
const SECRET = /pass(word|code)|\bpin\b|\bcvv\b|\bcvc\b|security code|verification code|one[- ]time|card number|secret|token|api key/i;
const secret = (on) => /password|secure/i.test(on.role ?? "") || (/box|field|area/i.test(on.role ?? "") && SECRET.test(on.name ?? ""));

const keyOf = (s) => (s ? `${s.kind}:${s.id}` : "");

function createTimeline({ eyes = null, now = Date.now } = {}) {
  let surface = null;
  let since = 0;
  let paused = false;
  let lines = [];
  /** the window in use as the last event said, and what each one seen is called */
  let current = null;
  const titles = new Map();

  function clear() {
    lines = [];
    titles.clear();
    current = surface?.kind === "window" && surface.name ? { id: surface.id, title: clean(surface.name, NAME) } : null;
    if (current) titles.set(current.id, current.title);
  }

  /** Is this event about what's shared, and may it be kept at all? `sheets`: also from a sheet or menu of it. */
  function about(e, sheets = false) {
    if (!surface || paused || !e) return false;
    if (e.private) {
      current = null;
      return false;
    }
    if (surface.kind !== "window" || e.window?.id === surface.id) return true;
    const theirs = [e.app?.name, e.app?.id].includes(surface.app);
    const settled = now() - since >= SETTLE_MS;
    if (e.window === undefined) return e.app ? theirs : settled;
    // a shared window's sheets and menus are windows of their own, without a title; a titled one is another
    return sheets && theirs && !e.window.title && settled;
  }

  const trim = (at) => { lines = lines.filter((l) => at - l.at <= KEPT_MS); };

  function add({ kind, what, window, thing }) {
    const at = now();
    trim(at);
    // one line per thing: a ticking clock only ever says what it says now
    if (thing) lines = lines.filter((l) => l.thing !== thing);
    const line = { at, kind, what: clean(what, 200), window, thing };
    const last = lines.at(-1);
    const burst = !!last && at - last.at < BURST_MS && (last.window === undefined || window === undefined || last.window === window);
    if (burst && kind === "change") {
      // the line about the window already says what happened
      if (last.kind === "window") return;
      if (last.kind === "change") lines.pop();
    }
    if (burst && kind === "window" && ["change", "window", "app"].includes(last.kind)) lines.pop();
    if (lines.at(-1)?.what === line.what) lines.pop();
    lines.push(line);
    if (lines.length > MAX_LINES) lines.shift();
  }

  /** They went to another app. With one window shared, only whether they're in it: another window of its app isn't. */
  function front(e) {
    if (!surface || paused || !e) return;
    if (e.private) current = null;
    else if (surface.kind === "window") {
      if (e.shared === true) add({ kind: "app", what: `went back to ${clean(surface.app, NAME)}` });
    } else if (e.app?.name) add({ kind: "app", what: `went to ${clean(e.app.name, NAME)}` });
  }

  /** The window in use, or its title or page, changed. */
  function inUse(e) {
    if (!about(e)) return;
    const id = e.window?.id;
    const title = clean(e.window?.title, NAME);
    const app = clean(e.app?.name, NAME);
    const was = current;
    // the same window saying no title this time is still called what it was
    const name = title || (was?.id === id && was.title) || app;
    if (!name) return;
    current = { id, title: name, url: e.url };
    if (id !== undefined) titles.set(id, name);
    if (was && was.id === id) {
      if (was.title !== name || (e.url && was.url && was.url !== e.url)) add({ kind: "window", what: `${name} opened`, window: id });
    } else add({ kind: "window", what: `went to ${app && title ? `${app}: ${title}` : name}`, window: id });
  }

  function changed(e) {
    if (!about(e) || !e.on || secret(e.on)) return;
    const role = clean(e.on.role, 40);
    const name = clean(e.on.name, NAME);
    const value = clean(e.on.value, NAME);
    const what = name && value && value !== name ? `${name} now says ${value}` : name ? `${name} changed` : value ? `${role || "something"} now says ${value}` : "";
    if (what) add({ kind: "change", what, window: e.window?.id, thing: name ? `${e.window?.id}|${role}|${name}` : undefined });
  }

  function pressed(e) {
    if (!about(e, true) || !e.on || secret(e.on)) return;
    const name = clean(e.on.name, NAME);
    const role = clean(e.on.role, 40);
    if (name || role) add({ kind: "press", what: name ? `clicked ${name}` : `clicked a ${role}`, window: e.window?.id });
  }

  function gone(e) {
    if (!surface || paused || e?.window === undefined || !GONE[e.why]) return;
    const shared = surface.kind === "window";
    if (shared && e.window !== surface.id) return;
    const name = e.why === "quit" && shared ? clean(surface.app, NAME) : titles.get(e.window) ?? (shared ? clean(surface.app, NAME) : "");
    if (name) add({ kind: "gone", what: `${name} ${GONE[e.why]}`, window: e.window });
  }

  for (const [event, handler] of Object.entries({ front, window: inUse, changed, pressed, gone })) eyes?.on?.(event, handler);

  return {
    /** What's shared now. Something else starts from nothing. */
    share(next) {
      const to = next && next.kind !== "none" ? next : null;
      const same = keyOf(to) === keyOf(surface);
      surface = to;
      if (same) return;
      since = now();
      clear();
    },
    /** Paused: nothing is kept, and what was is forgotten. */
    pause(on) {
      paused = !!on;
      if (paused) clear();
    },
    /** Oldest first, in whole seconds. `skip`: windows to leave out (private now, or behind others). */
    lately(skip = new Set()) {
      const at = now();
      trim(at);
      return lines.filter((l) => l.window === undefined || !skip.has(l.window)).map((l) => ({ ago: Math.max(0, Math.round((at - l.at) / 1000)), what: l.what }));
    },
    clear,
  };
}

module.exports = { createTimeline };
