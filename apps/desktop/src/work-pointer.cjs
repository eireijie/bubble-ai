// What their pointer is on and what they selected, only when that's on what's shared: never something in
// another app, in a private window, under another window, or a password box.
const { inside, intersect, attached, sheer, inFront } = require("./work-screen.cjs");
const { oneLine } = require("./work-plain.cjs");

/** Things that only hold others, by bubble-eyes' words for them (native/eyes/thing.swift). */
const BOXES = new Set(["window", "dialog", "sheet", "popover", "toolbar", "area", "scrolling area", "item", "web page", "web app"]);

/**
 * The thing at `point` (`hit`: eyes.at's answer), or null. `windows`: as they are now, front to back.
 * `display`: the shared screen's, when a whole one is shared.
 */
function pointedAt({ surface, display, point, hit, windows, displays }) {
  if (!hit?.ok || hit.private || !hit.element || hit.element.secret) return null;
  const at = windows.find((w) => w.id === hit.window?.id);
  if (at?.private || windows.find((w) => inside(w.frame, point) && !sheer(w, displays))?.private) return null;
  if (surface.kind === "window") {
    const shared = windows.find((w) => w.id === surface.id);
    if (!shared || !at || !inside(shared.frame, point)) return null;
    // its own sheet or popover is part of it
    if (at !== shared && !attached(at, shared)) return null;
    if (inFront(windows, shared, displays).some((r) => inside(r, point))) return null;
  } else if (!display || !inside(display.bounds, point)) return null;
  const e = hit.element;
  const app = at?.name ?? hit.app?.name ?? "";
  return { role: e.role, name: e.name || hit.text || "", value: e.value, path: e.path ?? [], app, title: at?.title ?? hit.window?.title ?? "", windowId: hit.window?.id };
}

/**
 * Whether `thing` (pointedAt's) is something they could mean in particular. Not the window itself, and not a
 * box in it with no name, value or words of its own: on an empty part of a window, what they mean is the window.
 */
function inParticular(thing) {
  if (!BOXES.has(thing.role) || thing.value) return true;
  if (thing.role === "window" || thing.role === "dialog" || !thing.name) return false;
  // called what its window is called, it says nothing new; a page's title is only a part of its window's
  const name = oneLine(thing.name), title = oneLine(thing.title);
  return thing.role.startsWith("web ") ? !title.includes(name) : name !== title;
}

/** The text they selected (`answer`: eyes.text's), or "" when it isn't on what's shared. */
function selectedOn({ surface, display, answer, windows }) {
  if (!answer?.ok || answer.private || !answer.text) return "";
  const at = windows.find((w) => w.id === answer.window?.id);
  if (at?.private) return "";
  if (surface.kind === "window") {
    const shared = windows.find((w) => w.id === surface.id);
    return at && shared && (at === shared || attached(at, shared)) ? answer.text : "";
  }
  const where = answer.frame ?? at?.frame;
  return where && display && intersect(where, display.bounds) ? answer.text : "";
}

module.exports = { pointedAt, inParticular, selectedOn };
