// What was read in a window, as a see lists it: core's MacElement, numbered the way a mark names them,
// with what's needed to find each one again (work-find.cjs).
const { numbered } = require("./work-find.cjs");
const { clean, cutTo, oneLine } = require("./work-plain.cjs");
const { coveredShare } = require("./work-screen.cjs");

/** Lines in one see. */
const MAX_LINES = 400;
/** A window behind the first ones on a whole screen still gets this many of its things. */
const LEAST = 10;

/** By its role, when the app doesn't say what can be done to a thing. A see's numbers are only for marks. */
/** A window's own buttons, as bubble-eyes names them. */
const CORNER = ["close button", "minimize button", "zoom button", "full screen button"];
const PRESS = new Set(["button", "checkbox", "radio button", "pop-up menu", "menu button", "link", "tab", "tabs", "menu", "menu item", "Dock item", "disclosure", "switch", "row", "cell", ...CORNER]);
const EDIT = new Set(["text box", "text area", "search box", "combo box"]);
const HOLDS = new Set(["table", "outline", "list", "row", "cell", "web page", "sheet", "tabs", "group", "toolbar", "menu"]);
const CONTROLS = new Set(["button", "checkbox", "radio button", "pop-up menu", "menu button", "slider", "stepper", "disclosure", "tab", "tabs", "switch", "color", ...CORNER]);

/** Whether an app says anything here: buttons alone don't, a game's window has those too. */
const says = (elements) => elements.some((e) => !CONTROLS.has(e.role) && (e.name || e.value));

const holds = (a, b) => b.x >= a.x - 1 && b.y >= a.y - 1 && b.x + b.width <= a.x + a.width + 1 && b.y + b.height <= a.y + a.height + 1;
/** How deep each one sits, by what's round it: 3 a level, which core's seeText prints as one indent. */
function depths(elements) {
  const round = [];
  return elements.map((e) => {
    const depth = round.filter((r) => holds(r, e.frame)).length;
    if (HOLDS.has(e.role)) round.push(e.frame);
    return Math.min(8, depth) * 3;
  });
}

function line(e, n, depth) {
  const name = clean(e.name, 200);
  const value = e.value === undefined ? "" : cutTo(String(e.value), 1000);
  const can = (what) => !!e.can?.includes(what);
  return {
    n,
    role: clean(e.role, 40) || "item",
    name,
    depth,
    ...(value && value !== name ? { value } : {}),
    ...(PRESS.has(e.role) || can("press") || can("open") ? { press: true } : {}),
    ...(EDIT.has(e.role) || can("edit") ? { edit: true } : {}),
    ...(e.off ? { off: true } : {}),
  };
}

/** A window on a whole screen: "Mail: Inbox". Its title only while the top of it shows. */
function windowName(s) {
  const top = { ...s.window.frame, height: Math.min(32, s.window.frame.height) };
  const title = s.window.title && coveredShare(top, s.over) < 0.5 ? `: ${clean(s.window.title, 150)}` : "";
  return `${clean(s.window.name, 80) || "A window"}${title}${s.covered ? " (partly covered)" : ""}`;
}

/**
 * Numbers what was read (work-read.cjs's sections, front to back). With `whole`, a screen: each window is
 * a line of its own with its things one step deeper under it. `items`: by number, what finds it again.
 */
function listed(sections, whole) {
  const elements = [];
  const items = new Map();
  let cut = false;
  let n = 0;
  sections.forEach((s, i) => {
    if (whole) {
      elements.push({ n: ++n, role: "window", name: windowName(s), depth: 0 });
      items.set(n, { windowId: s.window.id, window: true });
    }
    // room is kept for each window behind this one
    const room = Math.max(LEAST, MAX_LINES - elements.length - (sections.length - i - 1) * (LEAST + 1));
    const shown = s.shown.slice(0, room);
    cut ||= s.cut || shown.length < s.shown.length;
    const found = new Map(numbered(s.all).map((x) => [x.element, x]));
    const deep = depths(shown);
    shown.forEach((e, j) => {
      // partly covered: what a box says may run on under what covers it
      const seen = coveredShare(e.frame, s.over) > 0.05 ? { ...e, value: undefined } : e;
      elements.push(line(seen, ++n, deep[j] + (whole ? 3 : 0)));
      items.set(n, { windowId: s.window.id, ...found.get(e) });
    });
  });
  return { elements, items, cut };
}

/** What a window says about itself, in its own words and without its buttons: `most` of them, no longer than `size` each. */
function sayings(elements, title, most, size) {
  const said = new Set();
  for (const e of elements) {
    if (said.size === most) break;
    if (CONTROLS.has(e.role)) continue;
    const name = clean(e.name, size), value = e.value === undefined ? "" : clean(e.value, size);
    if (name && name !== oneLine(title)) said.add(value && value !== name ? `${name}: ${value}` : name);
    else if (value) said.add(value);
  }
  return [...said];
}

module.exports = { listed, says, sayings };
