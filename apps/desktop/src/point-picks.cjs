// The plain parts of Point and Chat (point-and-chat.cjs): rectangles on screen, what things are called,
// a pick as the message carries it (ScreenPick in packages/core/src/screen.ts) and what a launch may
// carry to a chat. Nothing here touches Electron or the screen.
const { types } = require("node:util");

/** Smaller than this, a drag was a click. */
const MIN_DRAG = 6;
/** Numbers on screen go up to nine; a launch carries at most core's MAX_PICKS. */
const MAX_PICKS = 9;
const MAX_LAUNCH = 12;
const MAX_TEXT = 8000;
/** What's typed while pointing goes along, this much of it. */
const MAX_TYPED = 2000;
/** The longest side of a pick's own picture, and of the one of what's around it, in pixels. */
const IMAGE_SIDE = 1600;
const AROUND_SIDE = 1280;
/** Around a pick with no known window: this much on every side, in points. */
const MARGIN = 240;
const QUALITY = 85;
/** A picture is flat when this share of it, looked at this small, is within this much of one colour. */
const FLAT = { side: 64, near: 4, share: 0.99 };

// ---------------------------------------------------------------- rectangles

/** Two corners of a drag → a rectangle with a positive size. */
function normalizeRect(a, b) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

/** A rectangle cut to fit inside `size` (both in the overlay's own coordinates). */
function clampRect(r, size) {
  const x = Math.max(0, Math.min(r.x, size.width));
  const y = Math.max(0, Math.min(r.y, size.height));
  return { x, y, width: Math.max(0, Math.min(r.x + r.width, size.width) - x), height: Math.max(0, Math.min(r.y + r.height, size.height) - y) };
}

const roundRect = (r) => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });

/** The region a drag marks on a screen of `size`, or null when it was too small to be one: a click. */
function dragRect(a, b, size) {
  const r = clampRect(normalizeRect(a, b), size);
  return r.width < MIN_DRAG || r.height < MIN_DRAG ? null : roundRect(r);
}

/** The same rectangle in the still's pixels (it may be larger than the display's points on a high-density screen). */
function cropRect(r, imageSize, displaySize) {
  const sx = imageSize.width / displaySize.width;
  const sy = imageSize.height / displaySize.height;
  const x = Math.max(0, Math.min(Math.round(r.x * sx), imageSize.width - 1));
  const y = Math.max(0, Math.min(Math.round(r.y * sy), imageSize.height - 1));
  return { x, y, width: Math.max(1, Math.min(Math.round(r.width * sx), imageSize.width - x)), height: Math.max(1, Math.min(Math.round(r.height * sy), imageSize.height - y)) };
}

/** A display-local rectangle in screen coordinates, and back. */
const toScreen = (r, bounds) => ({ x: r.x + bounds.x, y: r.y + bounds.y, width: r.width, height: r.height });
const toLocal = (r, bounds) => ({ x: r.x - bounds.x, y: r.y - bounds.y, width: r.width, height: r.height });

const isRect = (r) => !!r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0;
const inside = (r, p) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

/** Where two rectangles meet, or null. */
function overlap(a, b) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** How much of `a` is inside `b`, 0 to 1. */
function share(a, b) {
  const o = overlap(a, b);
  return o ? (o.width * o.height) / (a.width * a.height) : 0;
}

const sameRect = (a, b, slack = 1) => ["x", "y", "width", "height"].every((k) => Math.abs(a[k] - b[k]) <= slack);
const sameSize = (a, b) => Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;

/** The display a rectangle's middle is on, or null. */
const displayAt = (displays, r) => displays.find((d) => inside(d.bounds, { x: r.x + r.width / 2, y: r.y + r.height / 2 })) ?? null;

/**
 * Other apps' windows on this display, in its own coordinates, front to back, so the overlay can
 * pick the one under the cursor. An unordered list (Linux) goes smallest first: the inner window wins.
 */
function displayWindows({ windows, ordered }, displayBounds) {
  const local = windows
    .map((w) => ({ ...w, ...clampRect(toLocal(w, displayBounds), displayBounds) }))
    .filter((w) => w.width >= 40 && w.height >= 40);
  return ordered ? local : local.sort((a, b) => a.width * a.height - b.width * b.height);
}

/** The first window under a point, or null. */
function windowAt(windows, p) {
  return windows.find((w) => inside(w, p)) ?? null;
}

/**
 * Whether something private shows inside `rect`: a private window there (among the first `upTo`, front to
 * back) that no single window in front of it covers.
 */
function touchesPrivate(windows, rect, upTo = windows.length) {
  return windows.slice(0, upTo).some((w, i) => {
    const part = w.private && overlap(w.frame, rect);
    return !!part && !windows.slice(0, i).some((front) => share(part, front.frame) >= 0.999);
  });
}

/**
 * The screen source for a display: by its id, else the only source when there is only one display.
 * Never a guess: with several screens and no matching id, null (the wrong monitor would be shown and cropped).
 */
function sourceFor(sources, display, displayCount = 1) {
  const byId = sources.find((s) => s.display_id === String(display.id));
  if (byId) return byId;
  return sources.length === 1 && displayCount === 1 ? sources[0] : null;
}

/** What's around a pick, on its screen: its window when known, else a margin. Null when that's hardly more than the pick. */
function aroundRect(rect, window, size) {
  const wide = window
    ? normalizeRect(
        { x: Math.min(rect.x, window.x), y: Math.min(rect.y, window.y) },
        { x: Math.max(rect.x + rect.width, window.x + window.width), y: Math.max(rect.y + rect.height, window.y + window.height) },
      )
    : { x: rect.x - MARGIN, y: rect.y - MARGIN, width: rect.width + 2 * MARGIN, height: rect.height + 2 * MARGIN };
  const around = roundRect(clampRect(wide, size));
  return rect.width * rect.height >= around.width * around.height * 0.9 ? null : around;
}

/** A picture no longer than `side` on either side. */
function shrunk(image, side) {
  const { width, height } = image.getSize();
  if (Math.max(width, height) <= side) return image;
  return image.resize({ ...(width >= height ? { width: side } : { height: side }), quality: "good" });
}

/** A picture as a JPEG no longer than `side`. */
const jpeg = (image, side) => shrunk(image, side).toJPEG(QUALITY);

/**
 * A picture with only these parts of it left (each as fractions of it), the rest flat grey.
 * `make(bitmap, size)` turns the pixels back into a picture.
 */
function onlyParts(image, parts, make) {
  const size = image.getSize();
  const from = image.toBitmap();
  const to = Buffer.alloc(size.width * size.height * 4, 0x80);
  for (let i = 3; i < to.length; i += 4) to[i] = 255;
  for (const p of parts) {
    const left = Math.max(0, Math.round(p.x * size.width));
    const right = Math.min(size.width, Math.round((p.x + p.width) * size.width));
    const bottom = Math.min(size.height, Math.round((p.y + p.height) * size.height));
    for (let y = Math.max(0, Math.round(p.y * size.height)); y < bottom && right > left; y++) from.copy(to, (y * size.width + left) * 4, (y * size.width + left) * 4, (y * size.width + right) * 4);
  }
  return make(to, size);
}

/** Whether a picture is nearly all one flat colour, which is what blanking leaves. */
function oneColour(image) {
  const pixels = image.resize({ width: FLAT.side, height: FLAT.side, quality: "good" }).toBitmap();
  const mean = [0, 1, 2].map((c) => {
    let sum = 0;
    for (let i = c; i < pixels.length; i += 4) sum += pixels[i];
    return sum / (pixels.length / 4);
  });
  let close = 0;
  for (let i = 0; i < pixels.length; i += 4) if (mean.every((m, c) => Math.abs(pixels[i + c] - m) <= FLAT.near)) close++;
  return close >= (pixels.length / 4) * FLAT.share;
}

// ---------------------------------------------------------------- words

/** A name for a pick nobody named, in the same words as core's pickName. */
function pickName({ kind, element, app, window, text }) {
  const clean = (s) => s?.replace(/\s+/g, " ").trim().slice(0, 60);
  const role = element?.role;
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  return (
    clean(element?.name) ||
    (kind === "text" ? clean(text) : undefined) ||
    (kind === "window" || kind === "app" ? clean(window?.title) || clean(app?.name) : undefined) ||
    (role ? `${cap(role)}${app ? ` in ${clean(app.name)}` : ""}` : undefined) ||
    (app ? `Part of ${clean(app.name)}` : kind === "display" ? "Whole screen" : "Part of the screen")
  );
}

const flat = (s, max) => {
  const t = typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "";
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

/** The tag over the outline: what it is, then its name. Something private is only ever "Private". */
function tagText({ private: hide, unread, kind, role, name, app }) {
  // without Accessibility a browser counts as private: say what would change that
  if (hide) return unread ? "Private · Accessibility is off" : "Private";
  if (kind === "display") return "Screen";
  if (kind === "app") return `All of ${flat(app, 40)}`;
  if (kind === "window") return app ? `${flat(app, 40)} window` : "Window";
  const what = flat(role, 30) || "Item";
  const said = flat(name, 48);
  return `${what.charAt(0).toUpperCase()}${what.slice(1)}${said ? ` · ${said}` : ""}`;
}

/** The selected text as its pill offers it: the first few words. */
function offerText(text) {
  const all = String(text).replace(/\s+/g, " ").trim();
  if (all.length <= 32) return `Selected text · “${all}”`;
  const cut = all.slice(0, 32);
  const space = cut.lastIndexOf(" ");
  return `Selected text · “${(space > 12 ? cut.slice(0, space) : cut).trimEnd()}…”`;
}

/** A helper's window's app: what people call it (`name`) and its bundle id (`app`). */
const appNames = (w) => ({ name: w.name || undefined, bundle: w.app || undefined });

/** The app an answer (or else its window) names, as a pick keeps it. */
function appOf(app, window) {
  const name = app?.name || window?.name;
  const id = app?.id || window?.bundle;
  return name ? { name, ...(id ? { id } : {}) } : undefined;
}

/** A thing's words as a pick keeps them: eyes.cjs has already cleaned and cut them. */
const elementOf = (el) => (el ? { role: el.role || "item", name: el.name ?? "", ...(el.value ? { value: el.value } : {}), path: el.path ?? [], can: el.can ?? [] } : undefined);

/** What someone typed, as a launch carries it: new lines and tabs stay; other control characters and turn-round marks go. */
function typedText(v, max = MAX_TYPED) {
  if (typeof v !== "string") return "";
  const t = v.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]|[\u202a-\u202e\u2066-\u2069]/gu, "");
  if (t.length <= max) return t;
  // never half a character
  const cut = t.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

// ---------------------------------------------------------------- picks

/** A pick as the message carries it (ScreenPick), numbered `n`, from what was gathered about it. */
function makePick(item, n, device) {
  const { display, rect, app, window, element, url, text, readBy } = item;
  const size = display.bounds;
  const title = String(window?.title ?? "").slice(0, 300);
  // a region with no words is only a picture: not certain what it is
  const sure = item.kind === "region" && !text ? 0.4 : item.sure;
  return {
    id: item.id,
    n,
    name: item.name,
    kind: item.kind,
    on: { kind: "mine", ...(device ? { device: String(device).slice(0, 120) } : {}) },
    ...(app?.name ? { app: { name: app.name.slice(0, 120), ...(app.id ? { id: app.id.slice(0, 200) } : {}) } } : {}),
    ...(title || Number.isInteger(window?.id) ? { window: { title, ...(Number.isInteger(window.id) ? { id: window.id } : {}) } } : {}),
    display: { id: String(display.id), scale: Math.max(0.5, Math.min(8, display.scaleFactor || 1)) },
    ...(url ? { url } : {}),
    ...(element ? { element } : {}),
    ...(text ? { text: String(text).slice(0, MAX_TEXT) } : {}),
    ...(text && ["app", "page", "picture"].includes(readBy) ? { readBy } : {}),
    rect,
    part: { x: rect.x / size.width, y: rect.y / size.height, width: rect.width / size.width, height: rect.height / size.height },
    sure: Number.isFinite(sure) ? Math.max(0, Math.min(1, sure)) : 1,
    ...(item.hidden ? { hidden: true } : {}),
    at: item.at,
  };
}

const bytes = (b) => (types.isUint8Array(b) && b.length ? b : undefined);

/** What a launch may carry to a chat: `{ pick, image?, around? }` with real byte arrays, at most twelve. */
function cleanPicks(list) {
  return (Array.isArray(list) ? list : [])
    .filter((p) => p && typeof p === "object" && p.pick && typeof p.pick === "object")
    .slice(0, MAX_LAUNCH)
    .map(({ pick, image, around }) => ({ pick, ...(bytes(image) ? { image } : {}), ...(bytes(around) ? { around } : {}) }));
}

module.exports = {
  MIN_DRAG, MAX_PICKS, MAX_LAUNCH, MAX_TYPED, MAX_TEXT, IMAGE_SIDE, AROUND_SIDE,
  normalizeRect, clampRect, roundRect, dragRect, cropRect, toScreen, toLocal, isRect, inside, overlap, share, sameRect, sameSize, displayAt,
  displayWindows, windowAt, touchesPrivate, sourceFor, aroundRect, shrunk, jpeg, onlyParts, oneColour,
  pickName, tagText, offerText, appNames, appOf, elementOf, typedText, makePick, cleanPicks,
};
