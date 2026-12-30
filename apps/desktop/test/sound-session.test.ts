// The Mac's own sound in a live session (work.cjs): off at every start and after every change of what's shared,
// turned on only by the bar's own click, and what the bar, the list and the pages are told. A made-up Mac.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Helper, settle as quiet } from "./sound-fake.ts";
import { app, settle, type App } from "./work-app.ts";

afterEach(() => vi.useRealTimers());

const NUMBERS = { kind: "window", id: 42, app: "Numbers", name: "Sales" };
/** The bar's own page asks, as a click on its row does. */
const sound = (f: App, on = true) => f.command({ type: "sound", on });
/** Sharing Numbers, with its sound turned on from the bar. */
async function hearing(o: Parameters<typeof app>[0] = {}) {
  const f = app(o);
  const id = await f.share("window:42");
  sound(f);
  await settle();
  expect(f.sound.on_).toBe(true);
  return { f, id };
}

describe("sound in a live session", () => {
  it("is off at the start, with a row for it on the bar", async () => {
    const f = app();
    await f.share("window:42");
    expect(f.sound.on).not.toHaveBeenCalled();
    expect(f.shown()).toMatchObject({ sound: { on: false, why: "", fix: false, blocked: false }, ear: false, hears: false });
  });

  it("is turned on by the bar's own click, with what's shared, and no page hears of it or can ask", async () => {
    const f = app();
    await f.share("window:42");
    // the same words from a page: not the bar's window, so nothing
    for (const w of [f.main, f.chat()]) f.send("work-bar:command", w, { type: "sound", on: true });
    expect([...f.handlers.keys(), ...f.ipc.eventNames()].filter((name) => /sound/.test(String(name)))).toEqual([]);
    expect(f.sound.on).not.toHaveBeenCalled();
    f.main.webContents.send.mockClear();
    sound(f);
    await settle();
    expect(f.sound.on).toHaveBeenCalledExactlyOnceWith(NUMBERS, { paused: false });
    expect(f.shown()).toMatchObject({ sound: { on: true }, ear: true });
    expect(f.heard("work:command")).toEqual([]);
    expect(await f.invoke("live:state", f.main)).not.toHaveProperty("sound");
    sound(f, false);
    await settle();
    expect(f.shown()).toMatchObject({ sound: { on: false }, ear: false });
  });

  it("has no row without something shared in a live session, so it can't be turned on", async () => {
    const work = app();
    await work.start();
    await settle();
    expect(work.shown().sound).toBeNull();
    sound(work);
    expect(work.sound.on).not.toHaveBeenCalled();
    const { f } = await hearing();
    f.command({ type: "mode", mode: "own" });
    await settle();
    expect(f.shown().sound).toBeNull();
    f.sound.on.mockClear();
    sound(f);
    expect(f.sound.on).not.toHaveBeenCalled();
  });

  it.each([
    ["another place", (f: App) => f.command({ type: "place", key: "mac" })],
    ["on its own computer", (f: App) => f.command({ type: "mode", mode: "own" })],
    ["what's shared closing", (f: App) => f.emit("gone", { window: 42, why: "closed" })],
    ["their Stop", (f: App) => f.command({ type: "stop" })],
    ["a lock", (f: App) => f.power.emit("lock-screen")],
    ["a new session", (f: App) => f.share("window:7")],
  ])("goes off with %s, and stays off", async (_what, change) => {
    const { f } = await hearing();
    f.sound.on.mockClear();
    await change(f);
    await settle(8);
    expect(f.sound.on_).toBe(false);
    expect(f.sound.on).not.toHaveBeenCalled();
  });

  it("pauses with the work and carries on with it", async () => {
    const { f } = await hearing();
    f.sound.pause.mockClear();
    f.command({ type: "pause" });
    expect(f.sound.pause).toHaveBeenLastCalledWith(true);
    expect(f.shown()).toMatchObject({ ear: false, hears: false });
    // still on its row, to be turned off
    expect(f.shown().sound).toMatchObject({ on: true });
    f.command({ type: "resume" });
    expect(f.sound.pause).toHaveBeenLastCalledWith(false);
    f.command({ type: "pause" });
    sound(f, false);
    sound(f);
    expect(f.sound.on).toHaveBeenLastCalledWith(NUMBERS, { paused: true });
  });

  it("forgets what was heard when the agent is asked to forget, and when the private list changes", async () => {
    const { f, id } = await hearing();
    await f.act(id, { op: "see", forget: true });
    expect(f.sound.forget).toHaveBeenCalledTimes(1);
    f.changeRules("seen");
    f.changeRules("icons");
    expect(f.sound.forget).toHaveBeenCalledTimes(1);
    f.changeRules("apps");
    expect(f.sound.forget).toHaveBeenCalledTimes(2);
  });

  it("goes in the list once for each app, and again only for words that went to the agent", async () => {
    const { f } = await hearing();
    f.sound.apps = ["Numbers"];
    f.made.sound.onChange();
    f.made.sound.onChange();
    expect(f.shown()).toMatchObject({ hears: true, ear: true });
    const notes = () => f.privacy.note.mock.calls.map((c: any[]) => c[0].text).filter((t: string) => /sound|^Heard/.test(t));
    expect(notes()).toEqual(["Listened to the sound of Numbers"]);
    f.made.see.onSound();
    expect(notes()).toEqual(["Listened to the sound of Numbers", "Heard Numbers"]);
    expect(f.privacy.note).toHaveBeenLastCalledWith({ agent: "Scout", what: "saw", app: "Numbers", text: "Heard Numbers", how: "Share my screen" });
  });

  it("says on the bar and on the row why it stopped by itself, and opens the setting from the row", async () => {
    const { f } = await hearing();
    Object.assign(f.sound, { on_: false, fault: { why: "Turn on Screen Recording", fix: "screen" } });
    f.made.sound.onChange();
    expect(f.shown()).toMatchObject({ note: "Turn on Screen Recording", sound: { on: false, why: "Turn on Screen Recording", fix: true, blocked: true }, ear: false });
    sound(f);
    f.command({ type: "sound-fix" });
    await settle();
    expect(f.shell.openExternal).toHaveBeenCalledWith("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture");
    f.sound.fault = { why: "Turn on Speech Recognition", fix: "speech" };
    f.made.sound.onChange();
    f.command({ type: "sound-fix" });
    await settle();
    expect(f.shell.openExternal).toHaveBeenLastCalledWith(expect.stringContaining("Privacy_SpeechRecognition"));
  });

  it("says once on the bar what isn't heard, and keeps it under the row", async () => {
    const { f } = await hearing();
    vi.useFakeTimers();
    f.sound.said = "Not hearing Safari: it has a window that can't be checked";
    f.made.sound.onChange();
    expect(f.shown()).toMatchObject({ note: f.sound.said, sound: { on: true, why: f.sound.said, fix: false, blocked: false } });
    await vi.advanceTimersByTimeAsync(60_000);
    f.made.sound.onChange();
    expect(f.shown()).toMatchObject({ note: "", sound: { why: f.sound.said } });
  });

  it("with the real helpers' bridge: only the shared window's app, and nothing after Stop", async () => {
    const made: Helper[] = [];
    const soundSpawn = (path: string, args: string[], options: object) => {
      const h = new Helper(path, args, options, (self, r) => {
        if (r.op === "apps") queueMicrotask(() => self.say({ type: "hearing", on: true }));
        if (r.op === "windows") queueMicrotask(() => self.say({ id: r.id, windows: [{ id: 42, pid: 100 }], browsers: [] }));
      });
      made.push(h);
      return h;
    };
    const f = app({ soundSpawn });
    await f.share("window:42");
    expect(made).toEqual([]);
    sound(f);
    await settle();
    await quiet();
    const [ears, taker] = made as [Helper, Helper];
    expect([ears.path, taker.path]).toEqual(["/listen", "/sound"]);
    expect(taker.apps).toEqual([100]);
    expect(f.shown()).toMatchObject({ sound: { on: true }, ear: true, hears: true });
    f.command({ type: "stop" });
    expect(taker.killed).toBe(true);
  });
});

// --- the bar's own page ----------------------------------------------------------------------------

/** The few pieces of a document the bar's page uses. Nothing here reads markup, so words stay words. */
class El {
  hidden = false;
  disabled = false;
  title = "";
  value = "";
  tabIndex = 0;
  className = "";
  alt = "";
  src = "";
  offsetWidth = 226;
  dataset: Record<string, string> = {};
  style: Record<string, any> = { setProperty: () => {} };
  attrs: Record<string, string> = {};
  children: any[] = [];
  listeners: Record<string, ((e: any) => void)[]> = {};
  private text = "";
  constructor(readonly tag: string) {}
  get textContent(): string { return this.children.length ? this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("") : this.text; }
  set textContent(v: string) { this.text = v; this.children = []; }
  classList = {
    toggle: (name: string, on: boolean) => { const all = new Set(this.className.split(" ").filter(Boolean)); on ? all.add(name) : all.delete(name); this.className = [...all].join(" "); },
    add: (name: string) => this.classList.toggle(name, true),
    remove: (name: string) => this.classList.toggle(name, false),
    contains: (name: string) => this.className.split(" ").includes(name),
  };
  setAttribute(name: string, v: unknown) { this.attrs[name] = String(v); if (name === "class") this.className = String(v); }
  getAttribute(name: string) { return this.attrs[name] ?? null; }
  removeAttribute(name: string) { delete this.attrs[name]; }
  append(...more: any[]) { this.children.push(...more); }
  replaceChildren(...more: any[]) { this.children = more; this.text = ""; }
  addEventListener(type: string, fn: (e: any) => void) { (this.listeners[type] ??= []).push(fn); }
  fire(type: string, event: object = {}) { for (const fn of this.listeners[type] ?? []) fn({ isTrusted: true, detail: 0, target: this, preventDefault: () => {}, stopPropagation: () => {}, ...event }); }
  matches(sel: string) {
    if (sel.startsWith(".")) return this.classList.contains(sel.slice(1));
    const attr = /^\[([\w-]+)="(.*)"\]$/.exec(sel);
    return attr ? this.attrs[attr[1]!] === attr[2] : this.tag === sel;
  }
  querySelectorAll(sel: string): El[] { return this.children.flatMap((c) => (typeof c === "string" ? [] : [...(c.matches(sel) ? [c] : []), ...c.querySelectorAll(sel)])); }
  querySelector(sel: string): El | null { return this.querySelectorAll(sel)[0] ?? null; }
  focus() {}
  contains() { return false; }
  getBoundingClientRect() { return { top: 0, bottom: 40, left: 0, right: 200 }; }
}

async function barPage() {
  const { runInNewContext } = await import("node:vm");
  const src = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
  const html = src("work-bar.html");
  const nodes = new Map([...html.matchAll(/<(\w+)[^>]*? id="([^"]+)"/g)].map((m) => [m[2]!, new El(m[1]!)]));
  const part = (className: string) => Object.assign(new El("span"), { className, hidden: new RegExp(`class="${className}" hidden`).test(html) });
  nodes.get("sees")!.append(part("mark"), part("ear"), part("name"), part("more"));
  for (const mode of ["watch", "guide", "together", "own"]) nodes.get("ways")!.append(Object.assign(new El("button"), { dataset: { mode } }));
  // the two that start hidden in the page
  for (const [id, node] of nodes) if (new RegExp(`id="${id}"[^>]*\\shidden`).test(html)) node.hidden = true;
  let told: (s: object) => void = () => {};
  const commands: any[] = [];
  const window: any = { addEventListener: () => {}, matchMedia: () => ({ matches: true }), wispWorkBar: { onState: (fn: (s: object) => void) => (told = fn), command: (c: object) => commands.push(c), small: () => {}, drag: () => {}, ignoreMouse: () => {} } };
  const document = {
    getElementById: (id: string) => nodes.get(id)!,
    createElement: (tag: string) => new El(tag),
    createElementNS: (_ns: string, tag: string) => new El(tag),
    querySelectorAll: () => [],
    addEventListener: () => {},
    body: new El("body"),
    documentElement: new El("html"),
    activeElement: null,
  };
  const context = { window, document, setInterval: () => 0, setTimeout, innerWidth: 640, innerHeight: 420 };
  runInNewContext(src("work-look.js"), context);
  runInNewContext(src("work-bar.js"), context);
  const $ = (id: string) => nodes.get(id)!;
  const STATE = { name: "Scout", mode: "watch", face: "watching", sees: "Safari", places: [{ key: "mac", kind: "mac", label: "This Mac", on: true }], sound: { on: true, why: "", fix: false, blocked: false }, ear: true, hears: true, small: false };
  const row = () => $("menu").querySelectorAll("button").find((b) => b.attrs.role === "menuitemcheckbox");
  return { $, commands, tell: (more: object = {}) => told({ ...STATE, ...more }), row };
}

describe("the bar's page, with sound", () => {
  it("says it's on, full and small: the ear beside the eye and the line", async () => {
    const page = await barPage();
    const ear = () => page.$("sees").querySelector(".ear")!;
    page.tell();
    expect(page.$("line").textContent).toBe("Scout can see and hear Safari");
    expect(ear().hidden).toBe(false);
    expect(ear().querySelector("svg")).not.toBeNull();
    expect(page.$("sees").attrs["aria-label"]).toBe("Seeing Safari. Sharing sound. Change");
    page.tell({ small: true });
    expect(page.$("mini").hidden).toBe(false);
    expect(page.$("ear").hidden).toBe(false);
    expect(page.$("mini-line").textContent).toBe("Scout can see and hear Safari");
    // on, with nothing heard just now: the sign stays, and the line doesn't claim to hear
    page.tell({ hears: false });
    expect(page.$("line").textContent).toBe("Scout can see Safari");
    expect(ear().hidden).toBe(false);
    page.tell({ small: true, ear: false, hears: false, sound: { on: false, why: "", fix: false, blocked: false } });
    expect(page.$("ear").hidden).toBe(true);
    expect(ear().hidden).toBe(true);
    expect(page.$("sees").attrs["aria-label"]).toBe("Seeing Safari. Change");
  });

  it("has one row for it in the menu of what it sees, after a line, ticked while on", async () => {
    const page = await barPage();
    page.tell();
    const [rule, item] = page.$("menu").children.slice(-2);
    expect(rule.attrs.role).toBe("separator");
    expect(item).toBe(page.row());
    expect(item.textContent).toBe("Share sound");
    expect(item.attrs["aria-checked"]).toBe("true");
    item.fire("click");
    expect(page.commands).toEqual([{ type: "sound", on: false }]);
    page.tell({ sound: { on: false, why: "", fix: false, blocked: false }, ear: false, hears: false });
    expect(page.row()!.attrs["aria-checked"]).toBe("false");
    page.row()!.fire("click");
    expect(page.commands.at(-1)).toEqual({ type: "sound", on: true });
    page.tell({ sound: null });
    expect(page.row()).toBeUndefined();
  });

  it("is dim with the reason under it when it can't, and leads to the setting when there is one", async () => {
    const page = await barPage();
    page.tell({ sound: { on: false, why: "Needs macOS 14", fix: false, blocked: true }, ear: false, hears: false });
    expect(page.row()!.className).toContain("blocked");
    expect(page.row()!.attrs["aria-disabled"]).toBe("true");
    expect(page.row()!.querySelector(".why")!.textContent).toBe("Needs macOS 14");
    page.row()!.fire("click");
    expect(page.commands).toEqual([]);
    page.tell({ sound: { on: false, why: "Turn on Screen Recording", fix: true, blocked: true }, ear: false, hears: false });
    expect(page.row()!.attrs["aria-disabled"]).toBeUndefined();
    page.row()!.fire("click");
    expect(page.commands).toEqual([{ type: "sound-fix" }]);
    // something that just went wrong: said, and a click tries again
    page.tell({ sound: { on: false, why: "Sharing sound stopped. Try again.", fix: false, blocked: false }, ear: false, hears: false });
    expect(page.row()!.className).not.toContain("blocked");
    page.row()!.fire("click");
    expect(page.commands.at(-1)).toEqual({ type: "sound", on: true });
  });
});
