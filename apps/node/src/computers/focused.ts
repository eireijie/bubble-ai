import { NAMES_SECRET_SOURCE, PRIVATE_AUTOCOMPLETE, type FocusedBox } from "@bubble-ai/core";

/**
 * Which box typing goes to in a computer's Chrome, for recording what a person does: the box's label,
 * and whether what's typed there is private (a password, a code, a card). Never what's in it.
 *
 * The page part runs in a world of its own, so the page's scripts can't say otherwise. It walks from
 * the active element into open shadow roots and frames of the same origin. A frame it can't read is
 * asked in the same way, by its id: in the page's process when it's of the same site, or else as a
 * target of its own.
 */

/**
 * `(el)` → what a box is called (its labels and hints, best first; never what's in it), and whether it's
 * private. Plain source, for code evaluated in pages (here and private-boxes.ts).
 */
export const BOX_RULE = String.raw`(el) => {
  // its label, leaving out anything typed or chosen: never what's in a box
  const BOXES = "input, textarea, select, [contenteditable]";
  // a part of a label that isn't shown, which an outline of the page leaves out of the box's name
  const unseen = (c) => (c.getAttribute("aria-hidden") || "").toLowerCase() === "true" || getComputedStyle(c).display === "none" || getComputedStyle(c).visibility !== "visible";
  const words = (node, shown) => [...node.childNodes].map((c) => (c.nodeType === 3 ? c.data : c.nodeType === 1 && c !== el && !c.matches(BOXES + ", script, style") && !(shown && unseen(c)) ? " " + words(c, shown) : "")).join("");
  const text = (node, shown) => (el.contains(node) || node.matches(BOXES) ? "" : words(node, shown));
  const root = el.getRootNode();
  const labelledBy = (el.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => id && root.getElementById && root.getElementById(id)).filter(Boolean);
  const labels = [...(el.labels || [])];
  const flat = (s) => (s || "").replace(/\s+/g, " ").trim();
  const names = [el.getAttribute("aria-label"), labelledBy.map((n) => text(n)).join(" "), labels.map((n) => text(n)).join(" "), el.getAttribute("placeholder"), el.getAttribute("title")].map(flat);
  // the labels once more with only what's shown; last, so the name a person recording sees is still the whole one
  for (const parts of [labelledBy, labels]) {
    const name = flat(parts.map((n) => text(n, true)).join(" "));
    if (name && !names.includes(name)) names.push(name);
  }
  const auto = (el.getAttribute("autocomplete") || "").toLowerCase();
  // a private box says so in its name or label: the one list, core's private-boxes.ts
  const says = ${NAMES_SECRET_SOURCE};
  const secret = (el.getAttribute("type") || "").toLowerCase() === "password" || ${PRIVATE_AUTOCOMPLETE}.test(auto) || !["", "none"].includes(getComputedStyle(el).webkitTextSecurity || "")
    || [el.getAttribute("name"), el.id, auto, ...names].some(says);
  return { names, secret };
}`;

/**
 * A frame's answer: null when typing doesn't go to it; `frame` when it goes into a frame it can't read,
 * with that frame's id once looked up.
 */
export type FocusAnswer = { focused: FocusedBox | null } | { frame: true; url: string; title: string; frameId?: string };

/** `(needFocus)` → FocusAnswer. Plain source, not a TS function: it's evaluated in pages. */
export const FOCUSED_IN_PAGE = String.raw`(needFocus) => {
  if (needFocus && !document.hasFocus()) return null;
  // never what comes after "?" or "#": it can hold sign-in codes and keys
  const url = /^https?:$/.test(location.protocol) ? (location.origin + location.pathname).slice(0, 600) : location.protocol;
  const page = { url, title: document.title.slice(0, 300) };
  let el = document.activeElement || document.body || document.documentElement;
  for (;;) {
    if (el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    else if (el.localName === "iframe" || el.localName === "frame") {
      const inner = el.contentDocument;
      // another origin's: kept here (this world is Bubble AI's alone) to look up which frame it is
      if (!inner) return (window.bubbleFocusFrame = el), { frame: true, url: page.url, title: page.title };
      el = inner.activeElement || inner.body || inner.documentElement;
    } else break;
  }
  const tag = el.localName;
  // what's inside these can't be seen (a plugin, a component's closed shadow root): can't tell
  if (tag === "embed" || tag === "object" || (tag.includes("-") && !el.isContentEditable)) return { focused: null };
  const type = (el.getAttribute("type") || "").toLowerCase();
  const role = el.getAttribute("role") || (tag === "input"
    ? { checkbox: "checkbox", radio: "radio", button: "button", submit: "button", reset: "button", image: "button", range: "slider", search: "searchbox" }[type] || "textbox"
    : { textarea: "textbox", select: "combobox", a: "link", button: "button", summary: "button" }[tag] || (el.isContentEditable ? "textbox" : tag === "body" || tag === "html" ? "document" : tag));
  const { names, secret } = (${BOX_RULE})(el);
  const name = names.find(Boolean);
  return { focused: { secret, role, ...(name ? { name: name.slice(0, 100) } : {}), url: page.url, ...(page.title ? { title: page.title } : {}) } };
}`;

/** Runs in the VM's Node: asks the visible Chrome, over its debugging port (CDP_PORT), which box has focus. Prints a FocusedBox or null as JSON. */
export const FOCUSED_SCRIPT = `const IN_PAGE = ${JSON.stringify(FOCUSED_IN_PAGE)};
` + String.raw`
const cdp = "http://127.0.0.1:" + (process.env.CDP_PORT || "9222");
// a connection to a page, or to a frame that's a target of its own; null when it can't be reached
const open = (target) => new Promise((resolve) => {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const waiting = new Map();
  let n = 0;
  const send = (method, params = {}) => new Promise((res) => { waiting.set(++n, res); ws.send(JSON.stringify({ id: n, method, params })); setTimeout(res, 2000); });
  ws.onmessage = (m) => { const r = JSON.parse(m.data); waiting.get(r.id)?.(r.result); waiting.delete(r.id); };
  ws.onopen = () => resolve({ send });
  ws.onerror = () => resolve(null);
  setTimeout(() => resolve(null), 2000);
});
// what one frame says has the focus, from a world of its own; with the id of a frame it can't read
const ask = async (s, frameId, needFocus) => {
  const contextId = (await s.send("Page.createIsolatedWorld", { frameId, worldName: "bubble-focus" }))?.executionContextId;
  if (!contextId) return null;
  const answer = (await s.send("Runtime.evaluate", { contextId, returnByValue: true, expression: "(" + IN_PAGE + ")(" + needFocus + ")" }))?.result?.value ?? null;
  if (!answer?.frame) return answer;
  const el = (await s.send("Runtime.evaluate", { contextId, expression: "bubbleFocusFrame" }))?.result?.objectId;
  return { ...answer, frameId: el && (await s.send("DOM.describeNode", { objectId: el }))?.node?.frameId };
};
const targets = await fetch(cdp + "/json/list").then((r) => r.json(), () => []);
// the page typing goes to is the one with the focus: the first to say so answers
const pages = targets.filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
const found = await new Promise((resolve) => {
  let left = pages.length;
  if (!left) resolve(null);
  for (const t of pages) (async () => {
    const s = await open(t);
    const a = s && (await ask(s, (await s.send("Page.getFrameTree"))?.frameTree.frame.id, true));
    if (a) resolve({ s, a });
    else if (!--left) resolve(null);
  })().catch(() => !--left && resolve(null));
});
let { s, a } = found ?? {};
const page = a;
// into frames it couldn't read: each one asked by its id, on a connection of its own when it's a target
for (let depth = 0; a?.frame && depth < 8; depth++) {
  const own = targets.find((t) => t.id === a.frameId && t.webSocketDebuggerUrl);
  if (own) s = await open(own);
  a = s && a.frameId ? await ask(s, a.frameId, false) : null;
}
// the frame knows the box; the page around it has the address people see
const box = a?.focused ? (page.frame ? { ...a.focused, url: page.url, title: page.title || undefined } : a.focused) : null;
console.log(JSON.stringify(box));
process.exit(0);
`;
