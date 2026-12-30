import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createSigns } = require("../src/work-signs.cjs");
const src = (name: string) => fileURLToPath(new URL(`../src/${name}`, import.meta.url));

type Rect = { x: number; y: number; width: number; height: number };

function fixture(o: { broken?: boolean; stuck?: boolean } = {}) {
  const windows: Win[] = [];
  class Win extends EventEmitter {
    dead = false; visible = false;
    page = "";
    bounds: Rect;
    webContents = Object.assign(new EventEmitter(), { mainFrame: { url: "" }, send: vi.fn(), setWindowOpenHandler: vi.fn() });
    setMenu = vi.fn(); setAlwaysOnTop = vi.fn(); setVisibleOnAllWorkspaces = vi.fn(); setIgnoreMouseEvents = vi.fn();
    showInactive = vi.fn(() => { this.visible = true; });
    hide = vi.fn(() => { this.visible = false; });
    moveAbove = vi.fn(() => { if (o.stuck) throw new Error("no such window"); });
    setBounds = vi.fn((b: Rect) => { this.bounds = b; });
    loadFile = vi.fn(async (file: string) => {
      if (o.broken) throw new Error("gone");
      this.page = file;
      this.webContents.mainFrame.url = pathToFileURL(file).href;
    });
    constructor(public options: any) { super(); this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }; windows.push(this); }
    getBounds() { return this.bounds; }
    isVisible() { return this.visible; }
    isDestroyed() { return this.dead; }
    destroy() { if (this.dead) return; this.dead = true; this.emit("closed"); }
    loaded() { this.webContents.emit("did-finish-load"); return this; }
    sent() { return this.webContents.send.mock.calls.at(-1); }
  }
  const log = vi.fn();
  const signs = createSigns({ BrowserWindow: Win, preload: "/preload.cjs", log });
  return { signs, windows, log, last: () => windows.at(-1)! };
}

const NUMBERS = { x: 580, y: 128, width: 620, height: 470 };
const scout = { name: "Scout", color: "#74dba6" };

describe("the sign that it can see", () => {
  it("puts corner brackets on a whole screen, on every space and above the menu bar, clicks passing through", () => {
    const f = fixture();
    f.signs.see({ kind: "display", bounds: { x: 0, y: 0, width: 1440, height: 900 } });
    const w = f.last();
    expect(w.page).toBe(src("work-brackets.html"));
    expect(w.options).toMatchObject({ focusable: false, frame: false, transparent: true, enableLargerThanScreen: true, webPreferences: { preload: "/preload.cjs", sandbox: true } });
    expect(w.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
    expect(w.setAlwaysOnTop).toHaveBeenCalledWith(true, "status", 0);
    expect(w.setVisibleOnAllWorkspaces).toHaveBeenCalled();
    // nothing shows before its page can draw it
    expect(w.showInactive).not.toHaveBeenCalled();
    w.loaded();
    expect(w.sent()).toEqual(["work-brackets:draw", { kind: "display", recording: false }]);
    expect(w.showInactive).toHaveBeenCalled();
    expect(w.moveAbove).not.toHaveBeenCalled();
  });

  it("puts them just outside one window, right above it, and moves them with it without a new window", () => {
    const f = fixture();
    f.signs.see({ kind: "window", frame: NUMBERS, windowId: 42 });
    const w = f.last().loaded();
    expect(w.options).toMatchObject({ x: 572, y: 120, width: 636, height: 486 });
    expect(w.setAlwaysOnTop).not.toHaveBeenCalled();
    expect(w.setVisibleOnAllWorkspaces).not.toHaveBeenCalled();
    expect(w.sent()).toEqual(["work-brackets:draw", { kind: "window", recording: false }]);
    expect(w.moveAbove).toHaveBeenLastCalledWith("window:42:0");
    f.signs.see({ kind: "window", frame: { ...NUMBERS, x: 600 }, windowId: 42 });
    expect(f.windows).toHaveLength(1);
    expect(w.setBounds).toHaveBeenLastCalledWith({ x: 592, y: 120, width: 636, height: 486 });
    expect(w.showInactive).toHaveBeenCalledTimes(1);
    expect(w.moveAbove).toHaveBeenCalledTimes(2);
    // from a window to the whole screen: a sign that sits differently
    f.signs.see({ kind: "display", bounds: { x: 0, y: 0, width: 1440, height: 900 } });
    expect(w.dead).toBe(true);
    expect(f.windows).toHaveLength(2);
  });

  it("draws nothing it can't place, and takes it away", () => {
    const f = fixture();
    for (const target of [{ kind: "window", frame: NUMBERS }, { kind: "window", frame: { ...NUMBERS, width: 5 }, windowId: 1 }, { kind: "display", bounds: { x: NaN, y: 0, width: 800, height: 600 } }, { kind: "other" }, null]) f.signs.see(target);
    expect(f.windows).toHaveLength(0);
    f.signs.see({ kind: "window", frame: NUMBERS, windowId: 42 });
    const w = f.last().loaded();
    f.signs.see(null);
    expect(w.hide).toHaveBeenCalled();
    f.signs.see({ kind: "window", frame: NUMBERS, windowId: 42 });
    expect(f.windows).toHaveLength(1);
    expect(w.visible).toBe(true);
  });

  it("is hidden when it can't be put above its window", () => {
    const f = fixture({ stuck: true });
    f.signs.see({ kind: "window", frame: NUMBERS, windowId: 42 });
    const w = f.last().loaded();
    expect(w.visible).toBe(false);
    expect(f.log).toHaveBeenCalledWith("work: no such window");
  });
});

describe("the sign that it can act", () => {
  it("frames the window 4 px out with room for its tag, with the pointer at what was just used", () => {
    const f = fixture();
    f.signs.act({ frame: NUMBERS, windowId: 42, app: "Numbers", agent: scout, at: { x: 1077, y: 341, width: 92, height: 30 } });
    const w = f.last().loaded();
    expect(w.page).toBe(src("work-outline.html"));
    expect(w.options).toMatchObject({ x: 573, y: 110, width: 634, height: 495, focusable: false });
    expect(w.setAlwaysOnTop).not.toHaveBeenCalled();
    expect(w.sent()).toEqual(["work-outline:draw", { app: "Numbers", color: "#74dba6", at: { x: 550, y: 246 } }]);
    expect(w.moveAbove).toHaveBeenCalledWith("window:42:0");
    f.signs.act({ frame: NUMBERS, windowId: 42, app: "Numbers", agent: { name: "Scout", color: "url(http://evil)" } });
    expect(w.sent()![1]).toEqual({ app: "Numbers", color: null, at: null });
  });

  it("has no frame for a window with no number (another desktop, minimized) or an impossible place", () => {
    const f = fixture();
    f.signs.act({ frame: NUMBERS, app: "Numbers", agent: scout });
    f.signs.act({ frame: { x: 0, y: 0, width: 30, height: 30 }, windowId: 4, app: "Numbers", agent: scout });
    expect(f.windows).toHaveLength(0);
    f.signs.act({ frame: NUMBERS, windowId: 42, app: "Numbers", agent: scout });
    const w = f.last().loaded();
    f.signs.act({ frame: NUMBERS, app: "Numbers", agent: scout });
    expect(w.visible).toBe(false);
  });

  it("goes over the picture that covers the screen while they point, and back to its own place after", () => {
    const f = fixture();
    f.signs.see({ kind: "window", frame: NUMBERS, windowId: 42 });
    const w = f.last().loaded();
    f.signs.raise(true);
    expect(w.setAlwaysOnTop).toHaveBeenLastCalledWith(true, "screen-saver", 1);
    const moved = w.moveAbove.mock.calls.length;
    f.signs.raise(false);
    expect(w.setAlwaysOnTop).toHaveBeenLastCalledWith(false);
    expect(w.moveAbove.mock.calls.length).toBe(moved + 1);
  });

  it("is drawn again if its page crashes, but not over and over", () => {
    vi.useFakeTimers();
    const f = fixture();
    f.signs.act({ frame: NUMBERS, windowId: 42, app: "Numbers", agent: scout });
    f.last().loaded().webContents.emit("render-process-gone");
    expect(f.windows).toHaveLength(2);
    f.last().loaded();
    expect(f.last().sent()![0]).toBe("work-outline:draw");
    f.last().webContents.emit("render-process-gone");
    expect(f.windows).toHaveLength(2);
    vi.advanceTimersByTime(11_000);
    f.signs.act({ frame: NUMBERS, windowId: 42, app: "Numbers", agent: scout });
    expect(f.windows).toHaveLength(3);
    // nothing to redraw once it's been taken away
    f.signs.act(null);
    f.last().webContents.emit("render-process-gone");
    expect(f.windows).toHaveLength(3);
    vi.useRealTimers();
  });

  it("closes both signs, and logs a page that won't load", async () => {
    const f = fixture();
    f.signs.see({ kind: "display", bounds: { x: 0, y: 0, width: 800, height: 600 } });
    f.signs.act({ frame: NUMBERS, windowId: 42, app: "Numbers", agent: scout });
    f.signs.close();
    expect(f.windows.every((w) => w.dead)).toBe(true);
    const g = fixture({ broken: true });
    g.signs.see({ kind: "window", frame: NUMBERS, windowId: 42 });
    await vi.waitFor(() => expect(g.log).toHaveBeenCalledWith("work: gone"));
    expect(g.last().visible).toBe(false);
  });
});

describe("the signs' pages", () => {
  it("have a strict policy and show the app's name as text", () => {
    for (const page of ["work-outline", "work-brackets"]) {
      const html = readFileSync(src(`${page}.html`), "utf8"), js = readFileSync(src(`${page}.js`), "utf8");
      expect(html).toContain("default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'");
      expect(html).not.toContain("img-src");
      expect(js).not.toMatch(/innerHTML|insertAdjacent|outerHTML|document\.write/);
    }
    // only corners can see: the frame's closed line is the other sign's alone
    expect(readFileSync(src("work-brackets.html"), "utf8")).not.toMatch(/border|<rect/);
    expect(readFileSync(src("work-outline.html"), "utf8")).toContain("border: 3px solid var(--acts)");
  });

  it("draws corners below a screen's menu bar, and shorter arms on a small window", () => {
    const style: Record<string, string> = {}, classes = new Set<string>();
    const corners = [0, 1, 2, 3].map(() => ({ attrs: {} as Record<string, unknown>, d: "", setAttribute(k: string, v: unknown) { this.attrs[k] = v; }, get firstElementChild() { return { setAttribute: (_k: string, v: string) => { this.d = v; } }; } }));
    let draw: (d: { kind: string; recording?: boolean }) => void = () => {};
    const page = {
      innerWidth: 1440, innerHeight: 900, screenY: 0, screen: { availTop: 33 },
      addEventListener: vi.fn(),
      document: { body: { style: { setProperty: (k: string, v: string) => { style[k] = v; } }, classList: { toggle: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)) } }, querySelectorAll: () => corners },
      window: { addEventListener: vi.fn(), wispWorkBrackets: { onDraw: (fn: typeof draw) => { draw = fn; } } },
    };
    runInNewContext(readFileSync(src("work-brackets.js"), "utf8"), page);
    draw({ kind: "display" });
    expect(style).toEqual({ "--side": "4.5px", "--top": "37.5px" });
    expect(corners[0]!.d).toBe("M1.5 45.5V13.5A12 12 0 0 1 13.5 1.5H45.5");
    expect(classes.has("recording")).toBe(false);
    page.innerWidth = 60;
    // what's seen is being kept: red
    draw({ kind: "window", recording: true });
    expect(classes.has("recording")).toBe(true);
    expect(style).toEqual({ "--side": "0.5px", "--top": "0.5px" });
    expect(corners[0]!.d).toBe("M1.5 21.5V13.5A12 12 0 0 1 13.5 1.5H21.5");
  });
});
