import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createMarksLayer } = require("../src/work-marks-layer.cjs");
const src = (name: string) => fileURLToPath(new URL(`../src/${name}`, import.meta.url));

type Rect = { x: number; y: number; width: number; height: number };
const LEFT = { id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 } };
const RIGHT = { id: 2, bounds: { x: 1440, y: -100, width: 1920, height: 1080 } };

function fixture(o: { broken?: boolean } = {}) {
  const ipc = new EventEmitter();
  const windows: Win[] = [];
  class Win extends EventEmitter {
    dead = false; visible = false;
    webContents = Object.assign(new EventEmitter(), { mainFrame: { url: "" }, send: vi.fn(), setWindowOpenHandler: vi.fn() });
    setMenu = vi.fn(); setAlwaysOnTop = vi.fn(); setVisibleOnAllWorkspaces = vi.fn(); setIgnoreMouseEvents = vi.fn();
    showInactive = vi.fn(() => { this.visible = true; });
    hide = vi.fn(() => { this.visible = false; });
    loadFile = vi.fn(async (file: string) => {
      if (o.broken) throw new Error("gone");
      this.webContents.mainFrame.url = pathToFileURL(file).href;
    });
    constructor(public options: any) { super(); windows.push(this); }
    isVisible() { return this.visible; }
    isDestroyed() { return this.dead; }
    destroy() { if (this.dead) return; this.dead = true; this.emit("closed"); }
    ready() { ipc.emit("work-marks:ready", { sender: this.webContents, senderFrame: this.webContents.mainFrame }); return this; }
    /** what it was last told to draw */
    drawn() { return this.webContents.send.mock.calls.filter((c) => c[0] === "work-marks:draw").at(-1)?.[1]; }
  }
  const screen = Object.assign(new EventEmitter(), { getDisplayMatching: (r: Rect) => (r.x + r.width / 2 >= 1440 ? RIGHT : LEFT) });
  const log = vi.fn();
  const layer = createMarksLayer({ BrowserWindow: Win, ipcMain: ipc, screen, preload: "/preload.cjs", log });
  return { layer, windows, screen, ipc, log, Win };
}

const scout = { name: "Scout", color: "#74dba6" };
const box = (id: string, x: number, y: number, more: object = {}) => ({ id, kind: "box", rect: { x, y, width: 80, height: 24 }, ...more });
afterEach(() => vi.useRealTimers());

describe("the marks an agent draws", () => {
  it("are one click-through window per screen that has any, below the bar and the questions", () => {
    const f = fixture();
    f.layer.draw({ agent: scout, step: { n: 2, of: 4 }, marks: [box("a", 850, 290, { label: "Click Details" })] });
    expect(f.windows).toHaveLength(1);
    const w = f.windows[0]!;
    expect(w.options).toMatchObject({ ...LEFT.bounds, focusable: false, transparent: true, frame: false, webPreferences: { preload: "/preload.cjs", sandbox: true } });
    expect(w.setAlwaysOnTop).toHaveBeenCalledWith(true, "status", -1);
    expect(w.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
    // told only once its page listens
    expect(w.webContents.send).not.toHaveBeenCalled();
    w.ready();
    expect(w.visible).toBe(true);
    expect(w.drawn()).toEqual({
      color: "#74dba6", step: { n: 2, of: 4 },
      marks: [{ id: "a", kind: "box", rect: { x: 850, y: 290, width: 80, height: 24 }, from: null, label: "Click Details" }],
      pointer: { id: "a", kind: "box", rect: { x: 850, y: 290, width: 80, height: 24 }, label: "Click Details", glide: 0, from: null },
    });
  });

  it("takes a ready word only from its own page", () => {
    const f = fixture();
    f.layer.draw({ agent: scout, marks: [box("a", 100, 100)] });
    const w = f.windows[0]!;
    const other = new f.Win({});
    other.webContents.mainFrame.url = w.webContents.mainFrame.url;
    other.ready();
    f.ipc.emit("work-marks:ready", { sender: w.webContents, senderFrame: { url: w.webContents.mainFrame.url } });
    w.webContents.mainFrame.url = pathToFileURL(src("work-bar.html")).href;
    w.ready();
    expect(w.webContents.send).not.toHaveBeenCalled();
    expect(other.webContents.send).not.toHaveBeenCalled();
  });

  it("puts the pointer at the point mark, else the first, and follows the same one at once", () => {
    const f = fixture();
    f.layer.draw({ agent: scout, marks: [box("a", 100, 100), { id: "p", kind: "point", rect: { x: 500, y: 400, width: 10, height: 10 } }] });
    const w = f.windows[0]!.ready();
    expect(w.drawn().pointer).toMatchObject({ id: "p", kind: "point", glide: 0 });
    f.layer.draw({ agent: scout, marks: [{ id: "p", kind: "point", rect: { x: 900, y: 700, width: 10, height: 10 } }] });
    expect(w.drawn().pointer).toMatchObject({ id: "p", glide: 0, rect: { x: 900, y: 700 } });
    // a new thing: it glides, longer the farther
    f.layer.draw({ agent: scout, marks: [box("near", 920, 700)] });
    const near = w.drawn().pointer.glide;
    f.layer.draw({ agent: scout, marks: [box("far", 10, 10)] });
    const far = w.drawn().pointer.glide;
    expect(near).toBeGreaterThanOrEqual(220);
    expect(far).toBeGreaterThan(near);
    expect(far).toBeLessThanOrEqual(420);
  });

  it("splits marks between screens in each screen's own places", () => {
    const f = fixture();
    f.layer.draw({ agent: scout, marks: [box("a", 100, 100), box("b", 1500, 50, { from: { x: 1600, y: 500, width: 10, height: 10 } })] });
    expect(f.windows).toHaveLength(2);
    const [left, right] = f.windows.map((w) => w.ready());
    expect(left!.drawn().marks.map((m: any) => m.id)).toEqual(["a"]);
    expect(right!.options).toMatchObject(RIGHT.bounds);
    expect(right!.drawn().marks).toEqual([{ id: "b", kind: "box", rect: { x: 60, y: 150, width: 80, height: 24 }, from: { x: 160, y: 600, width: 10, height: 10 }, label: "" }]);
    expect(left!.drawn().pointer.id).toBe("a");
    expect(right!.drawn().pointer).toBeNull();
  });

  it("outlines a pair together, and each of the two on its own screen when they're apart", () => {
    const f = fixture();
    const differ = (from: Rect) => ({ ...box("a", 100, 100, { label: "Not the same" }), kind: "differ", from });
    f.layer.draw({ agent: scout, marks: [differ({ x: 500, y: 100, width: 80, height: 24 })] });
    const left = f.windows[0]!.ready();
    expect(left.drawn().marks).toEqual([{ id: "a", kind: "differ", rect: { x: 100, y: 100, width: 80, height: 24 }, from: { x: 500, y: 100, width: 80, height: 24 }, label: "Not the same" }]);
    // the words keep clear of both
    expect(left.drawn().pointer).toMatchObject({ id: "a", and: { x: 500, y: 100 } });
    f.layer.draw({ agent: scout, marks: [differ({ x: 1500, y: 50, width: 80, height: 24 })] });
    const right = f.windows[1]!.ready();
    expect(left.drawn().marks).toEqual([{ id: "a", kind: "differ", rect: { x: 100, y: 100, width: 80, height: 24 }, from: null, label: "Not the same" }]);
    expect(right.drawn().marks).toEqual([{ id: "a+", kind: "differ", rect: { x: 60, y: 150, width: 80, height: 24 }, from: null, label: "" }]);
    expect(left.drawn().pointer.and).toBeUndefined();
  });

  it("goes out of one screen and into the other when its next thing is over there", () => {
    vi.useFakeTimers();
    const f = fixture();
    f.layer.draw({ agent: scout, marks: [box("a", 1000, 400)] });
    const left = f.windows[0]!.ready();
    f.layer.draw({ agent: scout, marks: [box("b", 2000, 400)] });
    const right = f.windows[1]!.ready();
    // from where it was, seen from the other screen
    expect(right.drawn().pointer).toMatchObject({ id: "b", from: { x: -400, y: 512 } });
    const { glide } = right.drawn().pointer;
    expect(left.drawn()).toMatchObject({ marks: [], pointer: { leaving: true, to: { x: 2040, y: 412 }, glide } });
    expect(left.visible).toBe(true);
    vi.advanceTimersByTime(glide);
    expect(left.drawn().pointer).toBeNull();
    expect(left.visible).toBe(false);
  });

  it("drops what it can't draw, and clears when nothing is left", () => {
    const f = fixture();
    f.layer.draw({ agent: { name: "x", color: "javascript:1" }, step: { n: "1", of: 2 }, marks: [box("a", 100, 100), { id: "b", kind: "laser", rect: { x: 1, y: 1, width: 5, height: 5 } }, box("c", NaN, 100), { kind: "box", rect: { x: 1, y: 1, width: 5, height: 5 } }, box("d", 200, 100, { label: "x".repeat(500) })] });
    const w = f.windows[0]!.ready();
    expect(w.drawn()).toMatchObject({ color: null, step: null });
    expect(w.drawn().marks.map((m: any) => m.id)).toEqual(["a", "d"]);
    expect(w.drawn().marks[1].label).toHaveLength(120);
    f.layer.draw({ agent: scout, marks: [] });
    expect(w.drawn()).toEqual({ color: null, step: null, marks: [], pointer: null });
    expect(w.visible).toBe(false);
  });

  it("hides on clear and starts fresh after, and closes its windows", () => {
    const f = fixture();
    f.layer.draw({ agent: scout, marks: [box("a", 100, 100)] });
    const w = f.windows[0]!.ready();
    f.layer.clear();
    expect(w.visible).toBe(false);
    f.layer.draw({ agent: scout, marks: [box("b", 900, 700)] });
    // no glide from a pointer that was taken away
    expect(w.drawn().pointer.glide).toBe(0);
    expect(f.windows).toHaveLength(1);
    f.layer.close();
    expect(w.dead).toBe(true);
  });

  it("makes a new window after its screen changes, it crashes or it can't load", async () => {
    const f = fixture();
    f.layer.draw({ agent: scout, marks: [box("a", 100, 100)] });
    f.screen.emit("display-metrics-changed", {}, LEFT);
    expect(f.windows[0]!.dead).toBe(true);
    f.layer.draw({ agent: scout, marks: [box("a", 100, 100)] });
    expect(f.windows).toHaveLength(2);
    f.windows[1]!.webContents.emit("render-process-gone");
    f.layer.draw({ agent: scout, marks: [box("a", 100, 100)] });
    expect(f.windows).toHaveLength(3);
    const g = fixture({ broken: true });
    g.layer.draw({ agent: scout, marks: [box("a", 100, 100)] });
    await vi.waitFor(() => expect(g.windows[0]!.dead).toBe(true));
    expect(g.log).toHaveBeenCalledWith("work: gone");
  });

  it("has a strict page that draws words as text and takes no clicks", () => {
    const html = readFileSync(src("work-marks.html"), "utf8"), js = readFileSync(src("work-marks.js"), "utf8");
    expect(html).toContain("default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'");
    expect(html).not.toContain("img-src");
    expect(js).not.toMatch(/innerHTML|insertAdjacent|outerHTML|document\.write/);
    expect(js).not.toMatch(/addEventListener/);
  });
});
