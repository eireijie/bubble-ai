// What Bubble AI can see on this Mac: the bridge to the bubble-eyes helper (native/eyes), which reads
// the screen and never presses or types. The protocol is in docs/everywhere.md. This starts the helper
// when first asked, tells it what is never read before anything else, starts it again when it dies,
// and rebuilds every answer and event field by field: what's on a screen comes from apps and web
// pages, so nothing past this file has to trust it. Nothing that was read is logged.
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

/** Where the helper is, or null when this build or computer has none. */
function eyesPath({ platform = process.platform, resourcesPath = process.resourcesPath, packaged = false, exists = fs.existsSync } = {}) {
  if (platform !== "darwin") return null;
  const file = packaged && resourcesPath ? path.join(resourcesPath, "eyes", "bubble-eyes") : path.join(__dirname, "..", "build", "eyes", "bubble-eyes");
  return exists(file) ? file : null;
}

/** How long each may take. A picture, and reading the words in it, take longest. */
const TIMEOUTS = { rules: 6_000, private: 6_000, status: 6_000, person: 6_000, windows: 6_000, at: 6_000, text: 6_000, region: 8_000, know: 6_000, find: 6_000, follow: 6_000, asks: 6_000, watch: 6_000, unwatch: 6_000, record: 6_000, unrecord: 6_000, picture: 15_000, read: 30_000 };
/** A helper that dies more often than this in this long isn't started again until someone asks. */
const MAX_DEATHS = 3, DEATH_WINDOW_MS = 30_000;
/** The longest line it may send (a picture is one line), and the longest picture in it. */
const MAX_LINE = 40 * 1024 * 1024, MAX_IMAGE = 24 * 1024 * 1024;
/** What core/screen.ts and core/taught.ts accept, so a pick or a step built from an answer always fits. */
const LIMIT = { appName: 120, appId: 200, title: 300, role: 60, name: 300, value: 1000, path: 12, pathPart: 120, can: 8, canPart: 30, text: 8000, stepText: 4000, keys: 60, url: 600, note: 300, elements: 500, windows: 200, lines: 2000, beside: 6, hash: 64, files: 20, filePath: 4096 };

const NONE = "This version of Bubble AI can't see this Mac's screen.";
const WORDS_ONLY = "Pictures stay on this Mac (Words only).";
const no = (code, error) => ({ ok: false, code, error });
const bad = () => Promise.resolve(no("bad", "That isn't something Bubble AI can look at."));

// ---- what the helper says, made safe ----

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
/** The object without the parts that aren't there. */
const some = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const whole = (v) => (Number.isInteger(v) && v >= 0 && v <= 0xffffffff ? v : undefined);
const portion = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
const coord = (v) => (Number.isFinite(v) && Math.abs(v) < 1e6 ? v : undefined);
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
/** A display's number, which some say as text. */
const displayNumber = (v) => whole(typeof v === "string" && /^\d{1,10}$/.test(v) ? Number(v) : v);
const readingOf = (v) => (v === "accurate" ? "accurate" : "fast");
/** Text no longer than `max` as JavaScript counts, without splitting a character in two. */
function cut(v, max) {
  if (typeof v !== "string") return undefined;
  if (v.length <= max) return v;
  const s = v.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(s) ? s.slice(0, -1) : s;
}
/** The same for words a taught step keeps, which core trims. */
const words = (v, max) => (typeof v === "string" ? cut(v.trim(), max).trimEnd() : undefined);

/** An address as it's kept: without its query or fragment, which often carry keys and names (screenUrl in core/screen.ts). */
function screenUrl(url) {
  if (typeof url !== "string") return undefined;
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? cut(`${u.origin}${u.pathname}`, LIMIT.url) : undefined;
  } catch {
    return undefined;
  }
}
function rectOf(r) {
  if (!isObject(r)) return undefined;
  const x = coord(r.x), y = coord(r.y), width = coord(r.width), height = coord(r.height);
  return x === undefined || y === undefined || !(width >= 0) || !(height >= 0) ? undefined : { x, y, width, height };
}
function appOf(a) {
  if (!isObject(a) || (typeof a.name !== "string" && typeof a.id !== "string")) return undefined;
  return some({ name: cut(a.name, LIMIT.appName) ?? "", id: cut(a.id, LIMIT.appId) });
}
/** A window as an answer names it (or just its number). A private one keeps only its number and place. */
function windowOf(w, hidden = false) {
  const id = whole(isObject(w) ? w.id : w);
  const frame = rectOf(w?.frame);
  if (id === undefined && !frame) return undefined;
  // one named by its number alone has no title to give
  return some({ id, title: hidden || !isObject(w) ? undefined : cut(w.title, LIMIT.title) ?? "", frame });
}
/** All that's told about something private: which app, and where its window is. */
const hiddenParts = (m) => ({ ...some({ app: appOf(m.app), window: windowOf(m.window, true) }), private: true });

/** One thing on screen, as an answer to `at` has it. A password box never has a value. */
function elementOf(e) {
  const frame = rectOf(e?.frame);
  if (!frame) return undefined;
  const secret = !!e.secret;
  return some({
    role: cut(e.role, LIMIT.role) ?? "",
    name: cut(e.name, LIMIT.name) ?? "",
    value: secret ? undefined : cut(e.value, LIMIT.value),
    // outermost first; the nearest are the ones that say which thing it is
    path: (Array.isArray(e.path) ? e.path.slice(-LIMIT.path) : []).filter((s) => typeof s === "string" && s).map((s) => cut(s, LIMIT.pathPart)),
    can: list(e.can, LIMIT.can).filter((s) => typeof s === "string" && s).map((s) => cut(s, LIMIT.canPart)),
    frame,
    secret: secret || undefined,
    off: !!e.off || undefined,
  });
}
/** One thing in a region. */
function pieceOf(e) {
  const frame = rectOf(e?.frame);
  if (!frame) return undefined;
  const secret = !!e.secret;
  return some({ role: cut(e.role, LIMIT.role) ?? "", name: cut(e.name, LIMIT.name) ?? "", value: secret ? undefined : cut(e.value, LIMIT.value), frame, secret: secret || undefined });
}
/** A window in a list: only its number is sure to be there. */
function windowEntry(w) {
  if (!isObject(w) || whole(w.id) === undefined) return undefined;
  const hidden = !!w.private;
  return some({
    id: w.id,
    pid: whole(w.pid),
    app: cut(w.app, LIMIT.appId),
    name: cut(w.name, LIMIT.appName),
    path: typeof w.path === "string" && path.isAbsolute(w.path) && w.path.length <= 4096 ? w.path : undefined,
    title: hidden ? "" : cut(w.title, LIMIT.title),
    frame: rectOf(w.frame),
    layer: Number.isInteger(w.layer) ? w.layer : undefined,
    private: hidden,
  });
}
function lineOf(l) {
  const frame = rectOf(l?.frame), text = cut(l?.text, LIMIT.text);
  return frame && text !== undefined ? { text, frame, sure: portion(l.sure) } : undefined;
}

/** What tells a thing from others like it, as it was told: one that doesn't fit is none, as a cut one would find nothing. */
function knownOf(k) {
  const frame = rectOf(k?.frame);
  const text = (v, max) => typeof v === "string" && v.length <= max;
  const texts = (v, most, max) => Array.isArray(v) && v.length <= most && v.every((s) => text(s, max));
  if (!frame || !text(k.role, LIMIT.role) || !text(k.name, LIMIT.name) || !texts(k.path, LIMIT.path, LIMIT.pathPart) || !texts(k.before, LIMIT.beside, LIMIT.hash) || !texts(k.after, LIMIT.beside, LIMIT.hash)) return undefined;
  return { role: k.role, name: k.name, path: [...k.path], before: [...k.before], after: [...k.after], frame, alone: k.alone === true };
}
/** Where one of them is now. Anything but a clear answer is "unsure". */
function foundOf(f) {
  const frame = rectOf(f?.frame), view = rectOf(f?.view);
  return frame && view && f.why === undefined ? { frame, view } : { why: f?.why === "unseen" ? "unseen" : "unsure" };
}

function pictureOf(m) {
  const rect = rectOf(m.rect);
  if (m.private) return no("private", "That's private, so there's no picture of it.");
  const size = (v) => whole(v) > 0;
  // the length first: there's no use looking through something far too long
  const image = typeof m.image === "string" && m.image.length <= MAX_IMAGE && /^[A-Za-z0-9+/]+={0,2}$/.test(m.image);
  if (!image || !rect || !size(m.width) || !size(m.height) || !(Number.isFinite(m.scale) && m.scale > 0)) return no("failed", "The picture came back broken. Try again.");
  return some({ ok: true, image: m.image, width: m.width, height: m.height, scale: m.scale, rect, blanked: whole(m.blanked) ?? 0, unsure: !!m.unsure || undefined });
}
function readOf(m) {
  if (m.private) return no("private", "That's private, so Bubble AI didn't read it.");
  return some({ ok: true, text: cut(m.text, LIMIT.text) ?? "", lines: list(m.lines, LIMIT.lines).map(lineOf).filter(Boolean), rect: rectOf(m.rect), blanked: whole(m.blanked) ?? 0, unsure: !!m.unsure || undefined, reading: readingOf(m.reading) });
}

/** What each op's answer is made into, and nothing more: only the contract's fields, of the right types. */
const ANSWERS = {
  rules: () => ({}),
  watch: () => ({}),
  unwatch: () => ({}),
  follow: () => ({}),
  asks: () => ({}),
  unrecord: () => ({}),
  // anything but a clear no counts as private
  private: (m) => ({ private: m.private !== false }),
  record: (m) => ({ keys: m.keys === true }),
  status: (m) => ({ accessibility: m.accessibility === true, screen: m.screen === true, keys: m.keys === true, reading: readingOf(m.reading) }),
  windows: (m) => ({
    windows: list(m.windows, LIMIT.windows).map(windowEntry)
      .filter((w) => w?.frame && w.pid !== undefined)
      .map((w) => ({ app: "", name: "", title: "", layer: 0, ...w })),
  }),
  person: (m) => {
    const pid = whole(m.front?.pid);
    const front = pid === undefined ? undefined : some({ app: cut(m.front.app, LIMIT.appId) ?? "", pid, window: whole(m.front.window) });
    return some({ idle: Number.isFinite(m.idle) && m.idle >= 0 ? m.idle : 0, front });
  },
  at: (m) => {
    if (m.private) return hiddenParts(m);
    return some({
      app: appOf(m.app), window: windowOf(m.window), element: elementOf(m.element),
      // words from a password box are a password, whatever field they come in
      text: m.element?.secret ? undefined : cut(m.text, LIMIT.text),
      url: screenUrl(m.url), sure: portion(m.sure), up: whole(m.up) ?? 0, busy: !!m.busy || undefined,
    });
  },
  region: (m) => {
    return some({
      // part of it was private and left out
      private: !!m.private || undefined,
      text: cut(m.text, LIMIT.text) ?? "",
      readBy: ["app", "page", "picture"].includes(m.readBy) ? m.readBy : undefined,
      elements: list(m.elements, LIMIT.elements).map(pieceOf).filter(Boolean),
      windows: list(m.windows, LIMIT.windows).map(windowEntry).filter(Boolean),
      cut: !!m.cut || undefined, covered: !!m.covered || undefined,
    });
  },
  text: (m) => {
    if (m.private) return { ...hiddenParts(m), text: "" };
    return some({ text: cut(m.text, LIMIT.text) ?? "", app: appOf(m.app), window: windowOf(m.window), url: screenUrl(m.url), frame: rectOf(m.frame) });
  },
  know: (m) => {
    const said = list(m.things, 2), things = said.map(knownOf).filter(Boolean);
    return some({ things, unsure: !!m.unsure || things.length < said.length || undefined });
  },
  find: (m) => ({ found: list(m.found, 2).map(foundOf) }),
  picture: pictureOf,
  read: readOf,
};
function answerOf(op, m) {
  if (m.ok !== true) {
    const code = typeof m.code === "string" && /^[a-z][a-z-]{0,29}$/.test(m.code) ? m.code : "failed";
    return no(code, cut(typeof m.error === "string" ? m.error.replace(/\s+/g, " ").trim() : "", 200) || "This Mac couldn't do that.");
  }
  const fields = ANSWERS[op](m);
  return fields.ok === false ? fields : { ok: true, ...fields };
}

const STEP_KINDS = new Set(["click", "double_click", "right_click", "drag", "scroll", "fill", "key", "open", "switch", "file", "say", "note"]);
function targetOf(t) {
  if (!isObject(t)) return undefined;
  const p = t.part;
  const part = isObject(p) && [p.x, p.y, p.width, p.height].every(Number.isFinite) ? { x: portion(p.x), y: portion(p.y), width: portion(p.width), height: portion(p.height) } : undefined;
  const named = (v, max) => words(v, max) || undefined;
  const inside = (Array.isArray(t.path) ? t.path.slice(-LIMIT.path) : []).map((s) => words(s, LIMIT.pathPart)).filter(Boolean);
  const target = some({ app: named(t.app, LIMIT.appName), window: named(t.window, LIMIT.title), url: screenUrl(t.url), role: named(t.role, LIMIT.role), name: named(t.name, LIMIT.name), path: inside.length ? inside : undefined, selector: named(t.selector, LIMIT.name), part });
  return Object.keys(target).length ? target : undefined;
}
/**
 * A recorded step, without the id and without what only the person adds (important, left out, picture):
 * what core's TaughtStepShape takes, unchanged. A private one says only that something was filled in, where and when.
 * `clock` is the recording's.
 */
function stepOf(s, { shift, elapsed }) {
  if (!isObject(s) || !STEP_KINDS.has(s.kind)) return undefined;
  const secret = !!s.secret;
  const said = (v, max) => (secret ? undefined : words(v, max));
  let text = said(s.text, LIMIT.stepText);
  // an address opened is kept as any other, without what's after the path
  if (s.kind === "open" && text && /^https?:/i.test(text)) text = screenUrl(text);
  const step = some({
    at: Number.isFinite(s.at) && s.at >= 0 ? s.at + shift : elapsed,
    kind: s.kind,
    on: targetOf(s.on),
    to: targetOf(s.to),
    text,
    secret: secret || undefined,
    keys: said(s.keys, LIMIT.keys) || undefined,
    direction: ["up", "down", "left", "right"].includes(s.direction) ? s.direction : undefined,
    before: said(s.before, LIMIT.note) || undefined,
    after: said(s.after, LIMIT.note) || undefined,
  });
  // a key press with no key left to name says nothing
  return step.kind === "key" && !step.keys ? undefined : step;
}

/** What each event is made into; undefined drops it. */
const EVENTS = new Map([
  ["front", (m) => {
    if (typeof m.shared !== "boolean") return undefined;
    // about an app that isn't on what's shared, or a private one: only that much
    if (!m.shared || m.private) return { shared: false };
    const app = appOf(m.app), pid = whole(m.pid);
    return app && pid !== undefined ? { shared: true, app, pid } : undefined;
  }],
  // these are only about what's shared, which is never private
  ["window", (m) => {
    if (m.private) return undefined;
    const seen = some({ app: appOf(m.app), window: windowOf(m.window), url: screenUrl(m.url) });
    return seen.app || seen.window ? seen : undefined;
  }],
  ["changed", (m) => {
    if (m.private) return undefined;
    const on = isObject(m.on) ? some({ role: cut(m.on.role, LIMIT.role) ?? "", name: cut(m.on.name, LIMIT.name) ?? "", value: m.on.secret ? undefined : cut(m.on.value, LIMIT.value) }) : undefined;
    return some({ app: appOf(m.app), window: windowOf(m.window), on, why: words(m.why, LIMIT.note) || undefined });
  }],
  ["pressed", (m) => {
    if (m.private || !isObject(m.on) || m.on.secret) return undefined;
    // what was clicked, by its name: never what it says
    return some({ app: appOf(m.app), window: windowOf(m.window), on: { role: cut(m.on.role, LIMIT.role) ?? "", name: cut(m.on.name, LIMIT.name) ?? "" } });
  }],
  ["moved", (m) => {
    const window = whole(m.window), frame = rectOf(m.frame);
    return window !== undefined && frame ? { window, frame } : undefined;
  }],
  ["scrolled", (m) => {
    const window = whole(m.window);
    return window === undefined ? undefined : { window };
  }],
  ["asked", (m) => {
    const chosen = m.chosen === true;
    if (m.private) return { private: true, chosen };
    const more = !!m.more || undefined;
    const files = list(m.files, LIMIT.files).filter((f) => typeof f === "string" && path.isAbsolute(f) && f.length <= LIMIT.filePath && !f.includes("\0"));
    if (files.length) return some({ files, more, chosen });
    const text = cut(m.text, LIMIT.text);
    if (!text?.trim()) return undefined;
    // where it's from, only when that's certain: then the app is always named
    const app = appOf(m.app);
    return some({ text, more, chosen, ...(app ? { app, window: windowOf(m.window), url: screenUrl(m.url), frame: rectOf(m.frame) } : {}) });
  }],
  ["gone", (m) => {
    const window = whole(m.window);
    if (window !== undefined) return ["closed", "hidden", "quit"].includes(m.why) ? { window, why: m.why } : undefined;
    const display = displayNumber(m.display);
    return display !== undefined && m.why === "closed" ? { display: String(display), why: "closed" } : undefined;
  }],
  ["step", (m, clock) => {
    const step = stepOf(m.step, clock);
    return step && { step };
  }],
]);

// ---- what is asked of it, made safe ----

/** The helper is told this before anything else. Anything unreadable stops it: better to see nothing than what's private. */
function rulesOf(r) {
  if (!isObject(r) || typeof r.then === "function") throw new Error("no rules");
  const all = (v, fits) => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) throw new Error("not a list");
    return v.filter(fits);
  };
  const ids = (v) => all(v, (s) => typeof s === "string" && s);
  const pids = (v) => all(v, (n) => Number.isInteger(n) && n > 0);
  const pictures = r.pictures ?? "send";
  if (pictures !== "send" && pictures !== "words") throw new Error("pictures: send or words");
  const given = (v, read) => (v === undefined || v === null ? undefined : read(v));
  return some({ secret: ids(r.secret), private: ids(r.private), own: pids(r.own), avoid: ids(r.avoid), pictures, browsers: given(r.browsers, ids), banners: given(r.banners, ids), only: given(r.only, pids) });
}
/** Something to look at: at least a point wide and high. */
const wanted = (r) => {
  const box = rectOf(r);
  return box && box.width >= 1 && box.height >= 1 ? box : undefined;
};
/** A MacSurface that can be watched: one display or one window (the lengths are core/mac-work.ts's). */
function surfaceOf(s) {
  if (!isObject(s)) return null;
  if (s.kind === "window" && whole(s.id) > 0) return some({ kind: "window", id: s.id, app: cut(s.app, 200) ?? "", name: cut(s.name, 300) });
  if (s.kind === "display" && displayNumber(s.id) !== undefined) return some({ kind: "display", id: String(displayNumber(s.id)), name: cut(s.name, 200) });
  return null;
}
/** A part of a window or screen, as fractions of it, kept inside it. Undefined when nothing is left of it. */
function partOf(p) {
  if (!isObject(p) || ![p.x, p.y, p.width, p.height].every(Number.isFinite)) return undefined;
  const x = Math.max(0, p.x), y = Math.max(0, p.y);
  const width = Math.min(1, p.x + p.width) - x, height = Math.min(1, p.y + p.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}
/**
 * What a picture or a reading is of: one window or display, maybe only a `part` of it, or a region its person
 * dragged (`rect`). Never "all of it" by leaving it out.
 */
function shotOf(o) {
  const given = isObject(o) ? ["window", "display", "rect"].filter((k) => o[k] !== undefined && o[k] !== null) : [];
  if (given.length !== 1) return null;
  const [kind] = given;
  const part = o.part === undefined || o.part === null ? undefined : partOf(o.part);
  if (o.part !== undefined && o.part !== null && (!part || kind === "rect")) return null;
  if (kind === "rect") {
    const rect = wanted(o.rect);
    return rect ? { rect } : null;
  }
  const id = kind === "window" ? whole(o.window) : displayNumber(o.display);
  return id === undefined || (kind === "window" && id === 0) ? null : some({ [kind]: id, part });
}

// ---- the bridge ----

/**
 * Shapes, in global screen points with the origin at the top left of the main display (negative left of it and above it).
 * @typedef {{ x: number, y: number, width: number, height: number }} Rect
 * @typedef {{ name: string, id?: string }} App  `id` is the bundle id
 * @typedef {{ id?: number, title?: string, frame?: Rect }} Win  a private one has no title
 * @typedef {{ role: string, name: string, value?: string, path: string[], can: string[], frame: Rect, secret?: true, off?: true }} Thing  a secret one has no value
 * @typedef {{ id: number, pid: number, app: string, name: string, path?: string, title: string, frame: Rect, layer: number, private: boolean }} ListedWindow
 *   `app` is the bundle id, `name` what people call it, `path` where the app is
 * @typedef {{ secret?: string[], private?: string[], own?: number[], avoid?: string[], pictures?: "send" | "words", browsers?: string[],
 *   only?: number[], banners?: string[] }} Rules  `only` and `banners` are for tests
 * @typedef {{ role: string, name: string, path: string[], before: string[], after: string[], frame: Rect, alone: boolean }} Known  neighbours as short hashes; `alone`: nothing else there was nearly like it
 * @typedef {{ kind: "display", id: string } | { kind: "window", id: number, app: string, name?: string }} Surface  a MacSurface with something in it
 * @typedef {{ x: number, y: number, width: number, height: number }} Part  fractions of a window or screen, 0 to 1
 * @typedef {{ ok: false, code: string, error: string }} No  code: none, failed, busy, newer, over, bad, private, words-only, or one of the helper's
 */

/**
 * Every method's promise resolves to `{ ok: true, ... }` or a `No`; none rejects. In `ok` answers:
 * - status(): { accessibility, screen, keys, reading: "fast" | "accurate" } (no `ok`; all false and "fast" when it can't say)
 * - windows(): { windows: ListedWindow[] }, front to back
 * - person(): { idle: seconds, front?: { app: string, pid: number, window?: number } }
 * - text({ window, app }): { text: string, app?: App, window?: Win, url?: string, frame?: Rect }, or { private: true, text: "", app?, window?: {id?, frame?} }.
 *   What's selected in the app in front; with a window's number or an app's id in that app, in front or not
 * - know({ window, point, up } or { window, rect }): { things: Known[], unsure?: true }, up to two; none when nothing there says what it is, or (`unsure`) it can't be told from others
 * - find(window, things): { found: ({ frame, view } | { why: "unseen"|"unsure" })[] }, one for each of `things`
 * - follow(windows): {}. The wheel is heard over these windows only, and not at all for none. Goes on in a new helper
 * - asks(name): {}. Takes "Ask Bubble" from other apps' menus under this name, until stop(). Goes on in a new helper
 * - at(point, { up, hover }): { app?: App, window?: Win, element?: Thing, text?, url?, sure: 0..1, up: number, busy?: true },
 *   or { private: true, app?, window?: {id?, frame?} }. A hover replaced by a newer one answers code "newer".
 * - region(rect, { window }): { text, readBy?: "app"|"page"|"picture", elements: {role,name,value?,frame,secret?}[], windows, cut?, covered?, private? }
 *   `private`: part of it was, and was left out.
 * - picture({ window | display, part?: Part, max, quality } or { rect, max, quality }): { image: base64 JPEG, width, height, scale, rect: Rect,
 *   blanked: number, unsure?: true }. `rect` only for a region its person dragged. With pictures "words": code "words-only".
 * - read({ window | display, part?: Part } or { rect }): { text, lines: {text, frame, sure}[], rect?: Rect, blanked: number, unsure?: true, reading }
 * - watch(surface), unwatch(), unrecord(): {}
 * - record(surface): { keys: boolean }
 *
 * isPrivate({ app, window? }) resolves to a boolean instead: false only when the helper clearly says so.
 *
 * Events for on(name, fn), which returns the function that takes it off again. Only about what's shared:
 * - front: { shared: true, app: App, pid } | { shared: false }  (false: something else, not what; another window of a shared window's own app too)
 * - window: { app?: App, window?: Win, url? }
 * - changed: { app?: App, window?: Win, on?: {role, name, value?}, why?: string }
 * - pressed: { app?: App, window?: Win, on: {role, name} }  never a value, nothing for a password, code or card box
 * - moved: { window: number, frame: Rect }
 * - scrolled: { window: number }  one that's followed
 * - asked: { text, more?: true, chosen, app?, window?, url?, frame? } | { files: string[], more?, chosen } | { private: true, chosen }
 *   "Ask Bubble" was chosen in another app's menu, or a program called it. `app` and what follows only when it's certain
 * - gone: { window: number, why: "closed"|"hidden"|"quit" } | { display: string, why: "closed" } | { why: "stopped" }
 * - step: { step: TaughtStep without id }
 * - restarted: { watching: boolean, recording: boolean }
 *
 * @param {{
 *   helper: string | null,
 *   rules: Rules | (() => Rules),
 *   spawn?: typeof childProcess.spawn, log?: (line: string) => void, now?: () => number,
 * }} o  `rules`: what is never read; asked again each time the helper starts.
 */
function createEyes({ helper, rules, spawn = childProcess.spawn, log = () => {}, now = Date.now }) {
  let source = rules;
  let child = null;
  let lastId = 0;
  /** data received from the helper so far, to tell a stuck helper from one busy app */
  let heard = 0;
  const waiting = new Map();
  const listeners = new Map();
  let deaths = [];
  /** what the helper said it's watching and recording, so a new one can pick it up */
  let watching = null, recording = null;
  /** the windows whose wheel is heard, and the name "Ask Bubble" comes under */
  let following = [], serves = null;
  /** a count of the calls, so a late answer doesn't overrule a newer call */
  let watches = 0, records = 0;
  /** the recording's clock: when it began, and how far a new helper's starts behind it */
  let began = 0, shift = 0;
  /** one hover is with the helper, and only the newest one after it waits */
  let hovering = false, queued = null;

  const rulesNow = () => rulesOf(typeof source === "function" ? source() : source);
  /** Why no picture may be made now, or null when one may. */
  function noPictures() {
    try {
      return rulesNow().pictures === "words" ? no("words-only", WORDS_ONLY) : null;
    } catch {
      return no("failed", "Bubble AI couldn't tell what's private, so it took no picture.");
    }
  }

  function tell(event, payload) {
    for (const fn of [...(listeners.get(event) ?? [])]) {
      try { Promise.resolve(fn(payload)).catch(() => {}); } catch { /* one listener's trouble isn't the others' */ }
    }
  }

  function end(c) {
    try { c.stdin.end(); } catch {}
    try { c.kill("SIGKILL"); } catch {}
  }
  /** Whatever waits is answered with this, the queued hover first so nothing sends it on. */
  function failAll(answer) {
    const next = queued;
    queued = null;
    next?.done({ ...answer });
    const all = [...waiting.values()];
    waiting.clear();
    for (const w of all) w.settle({ ...answer });
  }
  function died(c) {
    if (child !== c) return;
    child = null;
    end(c);
    log("eyes: stopped");
    failAll(no("failed", "This Mac's helper stopped. Try that again."));
    again();
  }
  /** Watching or recording goes on in a new helper, unless it keeps dying. */
  function again() {
    const t = now();
    deaths = [...deaths.filter((d) => t - d < DEATH_WINDOW_MS), t];
    if (!watching && !recording && !following.length && !serves) return;
    if (deaths.length > MAX_DEATHS) {
      // what's followed and served goes on in the next one that anyone starts
      const lost = watching || recording;
      watching = recording = null;
      return lost ? tell("gone", { why: "stopped" }) : undefined;
    }
    resume();
  }
  function resume() {
    const c = start();
    if (!c) return again();
    const jobs = [];
    // what it can't pick up again is over, and whoever was using it hears so
    const lost = (op) => {
      cancel(op);
      tell("gone", { why: "stopped" });
    };
    if (watching) {
      const turn = watches;
      jobs.push(ask(c, "watch", { surface: watching }, (a) => {
        if (!a.ok && child === c && turn === watches) { watching = null; lost("unwatch"); }
        return a;
      }));
    }
    if (recording) {
      const turn = records;
      shift = now() - began;
      jobs.push(ask(c, "record", { surface: recording }, (a) => {
        if (!a.ok && child === c && turn === records) { recording = null; lost("unrecord"); }
        return a;
      }));
    }
    if (jobs.length) Promise.all(jobs).then(() => { if (child === c) tell("restarted", { watching: !!watching, recording: !!recording }); });
  }

  /** A line from the helper: an answer, or something that happened. */
  function take(line) {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (!isObject(m)) return;
    if (m.id !== undefined) {
      const w = waiting.get(m.id);
      if (!w) return;
      // it can't have missed the rules, sent first: a helper that says so isn't to be trusted with more
      if (m.ok !== true && m.code === "no-rules") return died(child);
      waiting.delete(m.id);
      let answer;
      try { answer = answerOf(w.op, m); } catch { answer = no("failed", "Bubble AI couldn't read what this Mac said."); }
      w.settle(answer);
    } else if (typeof m.event === "string") {
      let payload;
      try { payload = EVENTS.get(m.event)?.(m, { shift, elapsed: began ? Math.max(0, now() - began) : 0 }); } catch { return; }
      if (payload) tell(m.event, payload);
    }
  }
  function listen(c) {
    // first: an error nobody listens for would take the whole app down
    c.on("error", (e) => { log(`eyes: couldn't run (${e.code ?? "error"})`); died(c); });
    c.on("exit", () => died(c));
    // a process that never started may have no pipes
    let pieces = [], size = 0;
    c.stdout?.on("data", (data) => {
      if (child !== c) return;
      heard++;
      // only the new piece is searched and a line is put together once: a picture is megabytes long
      const chunk = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
      let from = 0;
      for (let at; child === c && (at = chunk.indexOf(10, from)) >= 0; from = at + 1) {
        const last = chunk.subarray(from, at);
        const line = pieces.length ? Buffer.concat([...pieces, last], size + last.length) : last;
        pieces = [];
        size = 0;
        if (line.length > MAX_LINE) return died(c);
        take(line.toString("utf8"));
      }
      if (child !== c || from >= chunk.length) return;
      pieces.push(chunk.subarray(from));
      size += chunk.length - from;
      if (size > MAX_LINE) died(c);
    });
    c.stdout?.on("error", () => {});
    c.stderr?.on("data", (d) => log(`eyes: ${String(d).trim().slice(0, 500)}`));
    c.stderr?.on("error", () => {});
    // writing to a helper that just exited is told by its exit
    c.stdin?.on("error", () => {});
  }
  /** A new helper, told the rules before anything else can be written to it. Null when there's none to be had. */
  function start() {
    let told;
    try { told = rulesNow(); } catch { log("eyes: not started: couldn't tell what's private"); return null; }
    let c;
    try { c = spawn(helper, [], { stdio: ["pipe", "pipe", "pipe"] }); } catch (e) { log(`eyes: couldn't run (${e.code ?? "error"})`); return null; }
    child = c;
    log("eyes: started");
    listen(c);
    ask(c, "rules", told, (a) => { if (!a.ok && child === c) died(c); return a; });
    if (serves) serve(c);
    if (following.length) ask(c, "follow", { windows: following });
    return c;
  }

  function expired(id) {
    const w = waiting.get(id);
    if (!w) return;
    waiting.delete(id);
    log(`eyes: timed out (${w.op})`);
    // nothing at all came back since it was asked: the helper is stuck, not just one app
    if (child === w.child && heard === w.heard) died(w.child);
    w.settle(no("busy", "This Mac was too busy to answer. Try again in a moment."));
  }
  /** One request to a running helper. `after` runs the moment it is answered, before anyone else hears. */
  function ask(c, op, args, after = (a) => a) {
    return new Promise((resolve) => {
      const id = ++lastId;
      const timer = setTimeout(() => expired(id), TIMEOUTS[op]);
      timer.unref?.();
      waiting.set(id, { op, child: c, heard, settle: (answer) => { clearTimeout(timer); resolve(after(answer)); } });
      // a helper that's gone says so with its exit
      try { c.stdin.write(`${JSON.stringify({ ...args, op, id })}\n`); } catch {}
    });
  }
  /** One request, starting the helper when it isn't running. */
  function call(op, args = {}, after = (a) => a) {
    if (!helper) return Promise.resolve(after(no("none", NONE)));
    const c = child ?? start();
    return c ? ask(c, op, args, after) : Promise.resolve(after(no("failed", "This Mac's helper couldn't start.")));
  }
  const serve = (c) => ask(c, "asks", { name: serves }, (a) => { if (!a.ok) log("eyes: not in other apps' menus"); return a; });
  /** Only to a helper that's running. */
  const cancel = (op) => { if (child) ask(child, op, {}); };

  function send(args, done) {
    hovering = true;
    call("at", args, (answer) => {
      hovering = false;
      done(answer);
      const next = queued;
      queued = null;
      if (next) send(next.args, next.done);
      return answer;
    });
  }
  /** The pointer moves faster than apps answer: one question at a time, and only the latest waits. */
  function hover(args) {
    return new Promise((done) => {
      if (!hovering) return send(args, done);
      queued?.done(no("newer", "The pointer moved on before this was read."));
      queued = { args, done };
    });
  }

  return {
    available: () => !!helper,
    /** What macOS allows. */
    async status() {
      const a = await call("status");
      return a.ok ? { accessibility: a.accessibility, screen: a.screen, keys: a.keys, reading: a.reading } : { accessibility: false, screen: false, keys: false, reading: "fast" };
    },
    /** Replaces the rules, also for later starts. Doesn't start the helper just to tell it. */
    setRules(next) {
      source = next;
      const c = child;
      if (!c) return Promise.resolve();
      let told;
      // a helper that can't be told the new rules mustn't go on with the old ones
      try { told = rulesNow(); } catch { log("eyes: stopping: couldn't tell what's private"); died(c); return Promise.resolve(); }
      return ask(c, "rules", told, (a) => { if (!a.ok && child === c) died(c); return a; }).then(() => {});
    },
    windows: () => call("windows"),
    /** Asked before its person is asked about an app. Anything but a clear "no, it isn't" is yes. */
    isPrivate(what) {
      const app = what?.app, window = what?.window ?? undefined;
      if (typeof app !== "string" || !app || app.length > LIMIT.appId || (window !== undefined && !(whole(window) > 0))) return Promise.resolve(true);
      return call("private", some({ app, window })).then((a) => !(a.ok && a.private === false));
    },
    person: () => call("person"),
    /** What's selected: in the app in front, or in the app of a `window` or with the id `app`. */
    text(options) {
      const window = options?.window ?? undefined, app = options?.app ?? undefined;
      if ((window !== undefined && !(whole(window) > 0)) || (app !== undefined && !(typeof app === "string" && app && app.length <= LIMIT.appId))) return bad();
      return call("text", some({ window, app }));
    },
    /** What tells the thing at a point of a window, or a part of it, from others like it. */
    know(options) {
      const window = options?.window, point = options?.point, up = options?.up;
      if (!(whole(window) > 0) || (up !== undefined && !(Number.isInteger(up) && up >= 0))) return bad();
      if (options.rect) {
        const rect = wanted(options.rect);
        return rect && !point ? call("know", { window, rect }) : bad();
      }
      const x = coord(point?.x), y = coord(point?.y);
      return x === undefined || y === undefined ? bad() : call("know", some({ window, x, y, up: up ? Math.min(up, 40) : undefined }));
    },
    /** Where these (from `know`) are now in their window. */
    find(window, things) {
      const known = Array.isArray(things) ? things.map(knownOf) : [];
      if (!(whole(window) > 0) || known.length < 1 || known.length > 2 || !known.every(Boolean)) return bad();
      return call("find", { window, things: known });
    },
    /** The wheel is heard over these windows and no others. */
    follow(windows) {
      if (!Array.isArray(windows) || windows.length > 50 || !windows.every((w) => whole(w) > 0)) return bad();
      following = [...windows];
      if (!helper) return Promise.resolve(no("none", NONE));
      // a new helper is told as it starts
      if (child) return ask(child, "follow", { windows: following });
      if (!following.length || start()) return Promise.resolve({ ok: true });
      return Promise.resolve(no("failed", "This Mac's helper couldn't start."));
    },
    /** "Ask Bubble" in other apps' menus comes here, under this name (NSPortName in the app's Info.plist). */
    asks(name) {
      if (typeof name !== "string" || !name || name.length > 200) return bad();
      if (!helper) return Promise.resolve(no("none", NONE));
      serves = name;
      if (child) return serve(child);
      return Promise.resolve(start() ? { ok: true } : no("failed", "This Mac's helper couldn't start."));
    },
    /** What's at a point. `up`: that many steps out to what holds it. `hover`: the pointer is only passing over. */
    at(point, options) {
      const x = coord(point?.x), y = coord(point?.y), up = options?.up;
      if (x === undefined || y === undefined || (up !== undefined && !(Number.isInteger(up) && up >= 0))) return bad();
      const args = some({ x, y, up: up ? Math.min(up, 40) : undefined });
      return options?.hover ? hover(args) : call("at", args);
    },
    region(rect, options) {
      const box = wanted(rect), window = options?.window;
      if (!box || (window !== undefined && window !== null && !(whole(window) > 0))) return bad();
      return call("region", some({ rect: box, window: window ?? undefined }));
    },
    picture(options) {
      const shot = shotOf(options), max = options?.max, quality = options?.quality;
      if (!shot || (max !== undefined && !(Number.isInteger(max) && max >= 1 && max <= 20_000)) || (quality !== undefined && !(quality > 0 && quality <= 1))) return bad();
      if (!helper) return call("picture");
      const refused = noPictures();
      if (refused) return Promise.resolve(refused);
      // it may have been made stricter while this one was on its way
      return call("picture", some({ ...shot, max, quality })).then((a) => (a.ok ? noPictures() ?? a : a));
    },
    read(options) {
      const shot = shotOf(options);
      return shot ? call("read", shot) : bad();
    },
    /** Watching again replaces the last. */
    watch(surface) {
      const s = surfaceOf(surface);
      if (!s) return bad();
      const turn = ++watches;
      watching = null;
      return call("watch", { surface: s }, (a) => {
        if (turn !== watches) return a;
        // not sure it took: it mustn't go on watching unannounced
        if (a.ok) watching = s;
        else cancel("unwatch");
        return a;
      });
    },
    unwatch() {
      watches++;
      watching = null;
      if (!helper) return Promise.resolve(no("none", NONE));
      return child ? ask(child, "unwatch", {}) : Promise.resolve({ ok: true });
    },
    record(surface) {
      const s = surfaceOf(surface);
      if (!s) return bad();
      const turn = ++records;
      recording = null;
      began = now();
      shift = 0;
      return call("record", { surface: s }, (a) => {
        if (turn !== records) return a;
        if (a.ok) recording = s;
        else cancel("unrecord");
        return a;
      });
    },
    /** Answers once the last step was told. */
    unrecord() {
      records++;
      recording = null;
      if (!helper) return Promise.resolve(no("none", NONE));
      return child ? ask(child, "unrecord", {}) : Promise.resolve({ ok: true });
    },
    on(event, fn) {
      let set = listeners.get(event);
      if (!set) listeners.set(event, (set = new Set()));
      set.add(fn);
      return () => { set.delete(fn); };
    },
    /** Ends the helper with everything it was doing. A later call starts it again. */
    stop() {
      watches++;
      records++;
      watching = recording = null;
      following = [];
      serves = null;
      deaths = [];
      const c = child;
      child = null;
      if (c) { end(c); log("eyes: stopped"); }
      failAll(no("over", "Bubble AI stopped looking at this Mac."));
    },
  };
}

module.exports = { createEyes, eyesPath, TIMEOUTS };
