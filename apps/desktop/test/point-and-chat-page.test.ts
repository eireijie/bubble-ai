import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const html = readFileSync(new URL("../src/point-and-chat.html", import.meta.url), "utf8");
const script = readFileSync(new URL("../src/point-and-chat.js", import.meta.url), "utf8");
const { MAX_TYPED } = createRequire(import.meta.url)("../src/point-picks.cjs");

/** The few DOM pieces the overlay uses; nothing here parses markup, so words can only ever be text. */
class Element {
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  children: Element[] = [];
  handlers: Record<string, (e: any) => void> = {};
  classes = new Set<string>();
  classList = { toggle: (name: string, on: boolean) => (on ? this.classes.add(name) : this.classes.delete(name)) };
  className = "";
  hidden = false;
  offsetWidth = 150;
  src = "";
  value = "";
  focus = vi.fn();
  private own = "";
  constructor(public tag: string) {}
  get textContent(): string { return this.own + this.children.map((c) => c.textContent).join(""); }
  set textContent(v: string) { this.own = String(v); this.children = []; }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  replaceChildren(...kids: Element[]) { this.own = ""; this.children = kids; }
  addEventListener(type: string, fn: (e: any) => void) { this.handlers[type] = fn; }
}

async function load(state: any = null) {
  const byId = new Map<string, Element>();
  const el = (id: string) => byId.get(id) ?? byId.set(id, new Element(id)).get(id)!;
  const listeners: Record<string, (e: any) => void> = {};
  const bridge: Record<string, any> = Object.fromEntries(["move", "down", "up", "key", "type", "shift", "wheel", "finish", "takeText", "cancel"].map((n) => [n, vi.fn()]));
  let view: (v: any) => void = () => {};
  let still: (d: string) => void = () => {};
  Object.assign(bridge, { init: vi.fn(async () => state), onView: (fn: any) => (view = fn), onStill: (fn: any) => (still = fn) });
  const document = { getElementById: el, body: new Element("body"), createElement: (t: string) => new Element(t), createElementNS: (_ns: string, t: string) => new Element(t) };
  runInNewContext(script, { window: { wispPoint: bridge }, document, addEventListener: (t: string, fn: any) => (listeners[t] = fn), setTimeout: (fn: () => void) => fn() });
  await Promise.resolve();
  const event = (e: Record<string, any>) => ({ preventDefault: vi.fn(), target: { closest: () => null }, button: 0, clientX: 0, clientY: 0, shiftKey: false, repeat: false, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, keyCode: 0, ...e });
  const fire = (type: string, e: Record<string, any> = {}) => {
    const made = event(e);
    listeners[type](made);
    return made;
  };
  /** What the hidden text box hears as words are typed into it. */
  const typed = (type: string, value: string, e: Record<string, any> = {}) => {
    el("keys").value = value;
    el("keys").handlers[type](event(e));
  };
  return { bridge, el, fire, typed, document, show: (v: any) => view(v), picture: (d: string) => still(d) };
}

const VIEW = { width: 1280, height: 800, menuBar: 25, picking: true, quiet: false, hint: false, done: false, offerKey: true, offer: null, outline: null, picks: [] };
const onPill = { closest: (s: string) => (s === "#pills" ? {} : null) };

describe("the Point and Chat overlay's page", () => {
  it("is locked down: its own script only, nothing from outside, words only as text", () => {
    expect(html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; img-src data:"`);
    expect(html).toContain('<script src="point-and-chat.js"></script>');
    expect(html).not.toMatch(/<script>|on(click|load|error)=/);
    expect(html).not.toMatch(/(src|href)=["']?(https?:|\/\/)/);
    expect(script).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|document\.write|eval\(/);
    // clear parts of it still take clicks: nothing falls through to the app underneath
    expect(html).toContain("rgb(0 0 0 / 0.004)");
    expect(html).toContain('aria-live="polite"');
    // the pill, as designed: the words, Done and Esc, and no other box to press
    expect(html).toContain(">Click or drag to pick<");
    expect(html).toMatch(/id="done"[^>]*hidden>Done</);
    expect(html).toMatch(/id="esc"[^>]*>Esc</);
    expect(html).not.toContain("Ask about");
    expect(html).toContain(`maxlength="${MAX_TYPED}"`);
  });

  it("draws what the app says, with words from the screen only ever as text", async () => {
    const page = await load({ view: { ...VIEW, hint: true, offer: "Selected text · “<b>hi</b>”", outline: { x: 260, y: 120, width: 100, height: 32, label: "Button · <img src=x>", private: false } }, still: "data:image/jpeg;base64,AA==" });
    expect(page.el("still").src).toBe("data:image/jpeg;base64,AA==");
    expect(page.el("tag").textContent).toBe("Button · <img src=x>");
    expect(page.el("tag").children).toEqual([]);
    expect(page.el("offer-text").textContent).toBe("Selected text · “<b>hi</b>”");
    expect([page.el("hint").hidden, page.el("done").hidden, page.el("offer").hidden, page.el("offer-key").hidden]).toEqual([false, true, false, false]);
    expect(page.el("pills").style.top).toBe("53px");
    // the outline is cut out of the dimming and drawn round it
    expect(page.el("cuts").children.map((c) => [c.attrs.x, c.attrs.y, c.attrs.rx])).toEqual([["260", "120", "6"]]);
    expect(page.el("lines").children.map((c) => c.attrs["stroke-width"])).toEqual(["2"]);
    expect([page.el("tag").style.left, page.el("tag").style.top]).toEqual(["260px", "92px"]);
    // once something is picked: Done, and Return is no longer the offered text's
    page.show({ ...VIEW, hint: true, done: true, offer: "Selected text · “x”" });
    expect([page.el("done").hidden, page.el("offer-key").hidden]).toEqual([false, true]);
    // something private stays dim
    page.show({ ...VIEW, outline: { x: 0, y: 0, width: 50, height: 20, label: "Private", private: true } });
    expect(page.el("cuts").children).toEqual([]);
    expect(page.document.body.classes.has("private")).toBe(true);
    // the whole screen (nothing under the pointer) stays dim, with its line just inside
    page.show({ ...VIEW, outline: { x: 0, y: 0, width: 1280, height: 800, label: "Screen", private: false } });
    expect(page.el("cuts").children).toEqual([]);
    expect(page.el("lines").children.map((c) => [c.attrs.x, c.attrs.width])).toEqual([["1", "1278"]]);
    // behind a message box it's dimmed less
    page.show({ ...VIEW, picking: false, quiet: true });
    expect(page.document.body.classes.has("quiet")).toBe(true);
  });

  it("says who it's for, and Tab or a click on them goes on to the next, only when there is one", async () => {
    const page = await load();
    page.show({ ...VIEW, hint: true, who: { name: "<i>Ada</i>", color: "#ff8800", more: true } });
    expect([page.el("who").hidden, page.el("who-key").hidden, page.el("who-name").textContent, page.el("who-dot").style.background]).toEqual([false, false, "<i>Ada</i>", "#ff8800"]);
    expect(page.fire("keydown", { key: "Tab" }).preventDefault).toHaveBeenCalled();
    page.fire("keydown", { key: "Tab", repeat: true });
    page.el("who").handlers.click({});
    expect(page.bridge.key.mock.calls).toEqual([["Tab"], ["Tab"]]);
    // nobody else, or a chat that asked
    page.show({ ...VIEW, hint: true, who: { name: "Ada", color: null, more: false } });
    expect(page.el("who-key").hidden).toBe(true);
    page.fire("keydown", { key: "Tab" });
    page.el("who").handlers.click({});
    page.show({ ...VIEW, hint: true, who: null });
    expect(page.el("who").hidden).toBe(true);
    page.fire("keydown", { key: "Tab" });
    expect(page.bridge.key).toHaveBeenCalledTimes(2);
  });

  it("numbers the picks, and says each new one once", async () => {
    const page = await load();
    const picks = [{ n: 1, name: "Export CSV", x: 260, y: 120, width: 100, height: 32 }, { n: 2, name: "Prices", x: 1200, y: 0, width: 70, height: 60 }];
    page.show({ ...VIEW, picks: picks.slice(0, 1) });
    expect(page.el("said").textContent).toBe("Picked 1: Export CSV");
    page.show({ ...VIEW, picks });
    expect(page.el("marks").children.map((c) => [c.textContent, c.style.left, c.style.top])).toEqual([["1", "249px", "109px"], ["2", "1189px", "2px"]]);
    expect(page.el("lines").children.map((c) => c.attrs["stroke-width"])).toEqual(["2", "2"]);
    expect(page.el("said").textContent).toBe("Picked 2: Prices");
    // an outline at the top edge has its tag below
    page.show({ ...VIEW, outline: { x: 4, y: 0, width: 300, height: 25, label: "Menu", private: false } });
    expect(page.el("tag").style.top).toBe("31px");
  });

  it("passes on the pointer, clicks, drags and keys, and decides nothing", async () => {
    const page = await load();
    page.show(VIEW);
    page.fire("mousemove", { clientX: 10, clientY: 20 });
    page.fire("mousemove", { clientX: 10, clientY: 20 });
    page.fire("mousemove", { clientX: 11, clientY: 20, shiftKey: true });
    expect(page.bridge.move.mock.calls).toEqual([[{ x: 10, y: 20, shift: false }], [{ x: 11, y: 20, shift: true }]]);
    page.fire("mousedown", { clientX: 100, clientY: 100 });
    page.fire("mousemove", { clientX: 103, clientY: 101 });
    page.fire("mouseup", { clientX: 103, clientY: 101 });
    expect(page.bridge.down).toHaveBeenCalledOnce();
    expect(page.bridge.up).toHaveBeenLastCalledWith({ from: { x: 100, y: 100 }, to: { x: 103, y: 101 }, shift: false });
    // a long thin drag is a click too, and draws no region
    page.fire("mousedown", { clientX: 100, clientY: 100 });
    page.fire("mousemove", { clientX: 200, clientY: 102 });
    expect(page.el("cuts").children).toEqual([]);
    page.fire("mouseup", { clientX: 200, clientY: 102 });
    // a drag up and to the left draws the region while it's dragged
    page.fire("mousedown", { clientX: 300, clientY: 300 });
    page.fire("mousemove", { clientX: 200, clientY: 250 });
    expect(page.el("cuts").children.map((c) => [c.attrs.x, c.attrs.y, c.attrs.width, c.attrs.height])).toEqual([["200", "250", "100", "50"]]);
    page.fire("mouseup", { clientX: 200, clientY: 250 });
    expect(page.bridge.up).toHaveBeenLastCalledWith({ from: { x: 300, y: 300 }, to: { x: 200, y: 250 }, shift: false });
    expect(page.el("cuts").children).toEqual([]);
    expect(page.bridge.move).toHaveBeenCalledTimes(2);
    for (const [key, name] of [["Enter", "Enter"], ["Backspace", "Backspace"], ["Delete", "Backspace"], [" ", "Space"], ["ArrowUp", "Up"], ["ArrowDown", "Down"]]) {
      const e = page.fire("keydown", { key });
      expect(e.preventDefault).toHaveBeenCalled();
      expect(page.bridge.key).toHaveBeenLastCalledWith(name);
    }
    page.fire("keydown", { key: "Enter", repeat: true });
    // ⌘+= and ⌘R would zoom or reload the overlay, and Tab would lose the keys
    expect(page.fire("keydown", { key: "=", metaKey: true }).preventDefault).toHaveBeenCalled();
    expect(page.fire("keydown", { key: "Tab" }).preventDefault).toHaveBeenCalled();
    expect(page.bridge.key).toHaveBeenCalledTimes(6);
    // a printable key is left to the text box: it begins the message, AltGr's too
    expect(page.fire("keydown", { key: "c" }).preventDefault).not.toHaveBeenCalled();
    expect(page.fire("keydown", { key: "@", ctrlKey: true, altKey: true, getModifierState: (m: string) => m === "AltGraph" }).preventDefault).not.toHaveBeenCalled();
    page.fire("keydown", { key: "Shift" });
    page.fire("keyup", { key: "Shift" });
    expect(page.bridge.shift.mock.calls).toEqual([[true], [false]]);
    page.fire("wheel", { deltaY: -3, deltaMode: 1 });
    expect(page.bridge.wheel).toHaveBeenCalledWith(-120);
    page.fire("keydown", { key: "Escape" });
    expect(page.bridge.key).toHaveBeenLastCalledWith("Escape");
    page.fire("contextmenu");
    expect(page.bridge.cancel).toHaveBeenCalledOnce();
  });

  it("picks what's outlined with Space only until something is picked", async () => {
    const page = await load();
    page.show(VIEW);
    expect(page.fire("keydown", { key: " " }).preventDefault).toHaveBeenCalled();
    page.show({ ...VIEW, done: true });
    expect(page.fire("keydown", { key: " " }).preventDefault).not.toHaveBeenCalled();
    expect(page.bridge.key.mock.calls).toEqual([["Space"]]);
  });

  it("sends on everything typed, and leaves the keys to typing from then on", async () => {
    const page = await load();
    page.show(VIEW);
    expect(page.el("keys").focus).toHaveBeenCalled();
    page.typed("input", "c");
    page.typed("input", "co");
    expect(page.bridge.type.mock.calls).toEqual([[{ value: "c", composing: false }], [{ value: "co", composing: false }]]);
    // Return, Backspace and Space are the message's now; Esc still cancels
    for (const key of ["Enter", "Backspace", " ", "ArrowUp"]) expect(page.fire("keydown", { key }).preventDefault).not.toHaveBeenCalled();
    expect(page.bridge.key).not.toHaveBeenCalled();
    page.fire("keydown", { key: "Escape" });
    expect(page.bridge.key).toHaveBeenCalledWith("Escape");
    // and the box keeps the keys if anything takes them
    page.el("keys").focus.mockClear();
    page.el("keys").handlers.blur({});
    page.fire("focus");
    expect(page.el("keys").focus).toHaveBeenCalledTimes(2);
  });

  it("leaves an input method its keys, and says while its letters aren't finished", async () => {
    const page = await load();
    page.show(VIEW);
    for (const e of [{ key: "Enter", isComposing: true }, { key: "Process", keyCode: 229 }, { key: "Escape", isComposing: true }]) page.fire("keydown", e);
    expect(page.bridge.key).not.toHaveBeenCalled();
    page.typed("compositionstart", "");
    page.typed("input", "ni", { isComposing: true });
    page.typed("compositionend", "你");
    expect(page.bridge.type.mock.calls).toEqual([[{ value: "", composing: true }], [{ value: "ni", composing: true }], [{ value: "你", composing: false }]]);
  });

  it("leaves Return and Backspace alone once picking is over, behind a message box", async () => {
    const page = await load();
    page.show({ ...VIEW, picking: false, quiet: true });
    for (const key of ["Enter", "Backspace", " "]) page.fire("keydown", { key });
    expect(page.bridge.key).not.toHaveBeenCalled();
    page.fire("keydown", { key: "Escape" });
    expect(page.bridge.key).toHaveBeenCalledWith("Escape");
  });

  it("finishes with Done, cancels with the Esc cap and takes the offered text, none of them a pick", async () => {
    const page = await load();
    page.show(VIEW);
    const e = page.fire("mousedown", { target: onPill });
    expect(e.preventDefault).toHaveBeenCalled();
    page.fire("mouseup", { target: onPill });
    page.fire("mousemove", { target: onPill, clientX: 5 });
    expect(page.bridge.down).not.toHaveBeenCalled();
    expect(page.bridge.up).not.toHaveBeenCalled();
    expect(page.bridge.move).not.toHaveBeenCalled();
    page.el("done").handlers.click({});
    page.el("esc").handlers.click({});
    page.el("offer").handlers.click({});
    expect(page.bridge.finish).toHaveBeenCalledOnce();
    expect(page.bridge.cancel).toHaveBeenCalledOnce();
    expect(page.bridge.takeText).toHaveBeenCalledOnce();
  });

  it("keeps the view it was sent over an older answer to its first question", async () => {
    let answer: (v: any) => void = () => {};
    const page = await load(new Promise((r) => (answer = r)));
    page.show({ ...VIEW, hint: true });
    answer({ view: { ...VIEW, hint: false }, still: null });
    await Promise.resolve();
    await Promise.resolve();
    expect(page.el("hint").hidden).toBe(false);
    page.picture("data:image/jpeg;base64,BB==");
    expect(page.el("still").src).toBe("data:image/jpeg;base64,BB==");
  });
});
