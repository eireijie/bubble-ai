// Point and Chat's overlay, one over each screen (point-and-chat.cjs): draws what the app says (the
// screen's picture, the outline and its tag, the numbers, the pill and the offered text) and passes on
// what the person does with the mouse and keys. It decides nothing: what's there and what's picked is
// the app's.
const bridge = window.wispPoint;
const $ = (id) => document.getElementById(id);
/** Narrower or lower than this, a drag is still a click: no region is drawn. */
const MIN_DRAG = 6;
const TAG = { height: 22, gap: 6, edge: 4 };
const KEYS = { Enter: "Enter", Backspace: "Backspace", Delete: "Backspace", " ": "Space", ArrowUp: "Up", ArrowDown: "Down" };
const keys = $("keys");

let view = null;
let press = null; // where the button went down on the screen (not on the pill or the offer)
let drag = null; // the region being dragged out
let sent = ""; // the last pointer position passed on
let newest = 0; // the highest number on this screen, so a new pick is said once
let typing = false; // they've begun to type: the keys are the message's now

const clamp = (v, min, max) => Math.max(min, Math.min(v, max));
const at = (e) => ({ x: e.clientX, y: e.clientY });
const onControl = (e) => !!e.target?.closest?.("#pills");
const area = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) });

function shape(r, extra = {}) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  for (const [k, v] of Object.entries({ x: r.x, y: r.y, width: r.width, height: r.height, rx: 6, ...extra })) el.setAttribute(k, String(v));
  return el;
}

/** Above the outline's left end, below it when there's no room, and always on the screen. */
function tag(outline) {
  const el = $("tag");
  el.hidden = !outline;
  if (!outline) return;
  el.textContent = outline.label;
  let top = outline.y - TAG.gap - TAG.height;
  if (top < TAG.edge) top = outline.y + outline.height + TAG.gap;
  if (top + TAG.height > view.height - TAG.edge) top = outline.y + TAG.gap;
  el.style.left = `${clamp(outline.x, TAG.edge, view.width - el.offsetWidth - TAG.edge)}px`;
  el.style.top = `${top}px`;
}

/** A number on each pick's top left corner, kept whole at the screen's edges. */
function marks() {
  $("marks").replaceChildren(
    ...view.picks.map((p) => {
      const el = document.createElement("div");
      el.className = "mark";
      el.textContent = String(p.n);
      el.style.left = `${clamp(p.x - 11, 2, view.width - 24)}px`;
      el.style.top = `${clamp(p.y - 11, 2, view.height - 24)}px`;
      return el;
    }),
  );
  const latest = view.picks.reduce((most, p) => (p.n > most.n ? p : most), { n: 0 });
  if (latest.n > newest) $("said").textContent = `Picked ${latest.n}: ${latest.name}`;
  newest = latest.n;
}

/** The pill sits 28 px under the menu bar (which is also below a notch), the offered text under it. */
function pills() {
  $("pills").style.top = `${view.menuBar + 28}px`;
  $("hint").hidden = !view.hint;
  $("who").hidden = !view.who;
  $("who-key").hidden = !view.who?.more;
  if (view.who) {
    $("who-name").textContent = view.who.name;
    $("who-dot").style.background = view.who.color ?? "#8e8e93";
    $("who").setAttribute("aria-label", view.who.more ? `To ${view.who.name}. Tab for the next agent` : `To ${view.who.name}`);
  }
  $("done").hidden = !view.done;
  $("offer").hidden = !view.offer;
  // Return takes the offered text only while nothing is picked
  $("offer-key").hidden = !!view.done || !view.offerKey;
  if (view.offer) $("offer-text").textContent = view.offer;
  keys.style.top = `${view.menuBar + 72}px`;
}

/** The whole screen stays dim (cutting it out would undim everything), with its line just inside the edges. */
const whole = (r) => r.width >= view.width && r.height >= view.height;
const lined = (r) => (whole(r) ? { x: 1, y: 1, width: view.width - 2, height: view.height - 2 } : r);

function draw() {
  if (!view) return;
  const outline = drag ? null : view.outline;
  // what's picked and outlined is cut out of the dimming; something private stays dim
  const open = [...view.picks, ...(drag ? [drag] : []), ...(outline && !outline.private ? [outline] : [])].filter((r) => !whole(r));
  $("cuts").replaceChildren(...open.map((r) => shape(r)));
  $("lines").replaceChildren(...[...view.picks, ...[outline, drag].filter(Boolean)].map((r) => shape(lined(r), { "stroke-width": 2 })));
  document.body.classList.toggle("private", !!outline?.private);
  document.body.classList.toggle("quiet", !!view.quiet);
  tag(outline);
  marks();
  pills();
}

function release() {
  press = null;
  drag = null;
  draw();
}

addEventListener("mousedown", (e) => {
  // the text box keeps the keys
  e.preventDefault();
  if (e.button !== 0 || onControl(e)) return;
  press = at(e);
  bridge?.down();
});
addEventListener("mousemove", (e) => {
  const p = at(e);
  if (press) {
    // a region only once both sides are big enough, as the app decides too: a thin drag stays a click
    if (drag || (Math.abs(p.x - press.x) >= MIN_DRAG && Math.abs(p.y - press.y) >= MIN_DRAG)) {
      drag = area(press, p);
      draw();
    }
    return;
  }
  if (onControl(e)) return;
  const key = `${p.x},${p.y},${e.shiftKey}`;
  if (key === sent) return;
  sent = key;
  bridge?.move({ ...p, shift: e.shiftKey });
});
addEventListener("mouseup", (e) => {
  if (e.button !== 0 || !press) return;
  const from = press;
  release();
  sent = "";
  bridge?.up({ from, to: at(e), shift: e.shiftKey });
});
addEventListener("blur", release);
addEventListener("contextmenu", (e) => {
  e.preventDefault();
  bridge?.cancel();
});
addEventListener("wheel", (e) => {
  e.preventDefault();
  bridge?.wheel(e.deltaMode ? e.deltaY * 40 : e.deltaY);
}, { passive: false });
addEventListener("keydown", (e) => {
  // an input method's own keys: what they make is typed
  if (e.isComposing || e.keyCode === 229) return;
  // no ⌘ or ⌃ while pointing: they'd zoom or reload the overlay (AltGr, which types, says ⌃ too)
  if (e.metaKey || (e.ctrlKey && !e.getModifierState?.("AltGraph"))) return e.preventDefault();
  if (e.key === "Escape") {
    e.preventDefault();
    return bridge?.key("Escape");
  }
  // Tab would take the keys out of the text box: while picking, it goes on to the next agent instead
  if (e.key === "Tab") {
    e.preventDefault();
    if (!typing && !e.repeat && view?.picking && view.who?.more) bridge?.key("Tab");
    return;
  }
  if (e.key === "Shift") return bridge?.shift(true);
  // once picking is over, the keys are the message's
  if (typing || view?.picking === false) return;
  const name = KEYS[e.key];
  // a printable key begins the message (Space picks what's outlined until something is picked)
  if (!name || (name === "Space" && view?.done)) return;
  e.preventDefault();
  // holding Return down doesn't finish a second time
  if (!e.repeat || name !== "Enter") bridge?.key(name);
});
addEventListener("keyup", (e) => {
  if (e.key === "Shift") bridge?.shift(false);
});

/** Everything typed so far goes to the app; typing begins with it. */
function type(composing) {
  typing = true;
  bridge?.type({ value: keys.value, composing });
}
keys.addEventListener("compositionstart", () => type(true));
keys.addEventListener("input", (e) => type(!!e.isComposing));
keys.addEventListener("compositionend", () => type(false));
// the keys are always the text box's
const listen = () => keys.focus({ preventScroll: true });
keys.addEventListener("blur", () => setTimeout(listen, 0));
addEventListener("focus", listen);
listen();

$("who").addEventListener("click", () => view?.who?.more && bridge?.key("Tab"));
$("done").addEventListener("click", () => bridge?.finish());
$("esc").addEventListener("click", () => bridge?.cancel());
$("offer").addEventListener("click", () => bridge?.takeText());

bridge?.onView((next) => {
  view = next;
  draw();
});
bridge?.onStill((data) => ($("still").src = data));
bridge?.init().then((state) => {
  if (!state) return;
  if (state.still) $("still").src = state.still;
  view ??= state.view;
  draw();
});
