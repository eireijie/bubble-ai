import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createBar } = require("../src/work-bar.cjs");
const src = (name: string) => fileURLToPath(new URL(`../src/${name}`, import.meta.url));

type Rect = { x: number; y: number; width: number; height: number };
const BIG: Rect = { x: 0, y: 28, width: 1440, height: 872 };

function fixture(o: { config?: Record<string, any>; area?: Rect; broken?: boolean } = {}) {
  const ipc = new EventEmitter();
  const windows: Win[] = [];
  class Win extends EventEmitter {
    dead = false;
    bounds: Rect;
    webContents = Object.assign(new EventEmitter(), { mainFrame: { url: "" }, send: vi.fn(), setWindowOpenHandler: vi.fn() });
    setMenu = vi.fn(); setAlwaysOnTop = vi.fn(); setVisibleOnAllWorkspaces = vi.fn(); setIgnoreMouseEvents = vi.fn(); showInactive = vi.fn();
    loadFile = vi.fn(async (file: string) => {
      if (o.broken) throw new Error("gone");
      this.webContents.mainFrame.url = pathToFileURL(file).href;
    });
    constructor(public options: any) { super(); this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }; windows.push(this); }
    setBounds(b: Rect) { this.bounds = b; }
    isDestroyed() { return this.dead; }
    destroy() { if (this.dead) return; this.dead = true; this.emit("closed"); }
  }
  const view = { area: o.area ?? BIG, cursor: { x: 700, y: 60 } };
  const screen = Object.assign(new EventEmitter(), {
    getDisplayMatching: () => ({ workArea: view.area }),
    getDisplayNearestPoint: () => ({ workArea: view.area }),
    getCursorScreenPoint: () => ({ ...view.cursor }),
  });
  const config = o.config ?? {};
  const save = vi.fn(), onCommand = vi.fn(), onClosed = vi.fn(), log = vi.fn();
  const bar = createBar({ BrowserWindow: Win, ipcMain: ipc, screen, preload: "/preload.cjs", area: () => view.area, config, save, onCommand, onClosed, log });
  const win = () => windows.at(-1)!;
  const from = (w: Win) => ({ sender: w.webContents, senderFrame: w.webContents.mainFrame });
  const send = (channel: string, ...args: unknown[]) => ipc.emit(channel, from(win()), ...args);
  const command = (c: unknown) => send("work-bar:command", c);
  const told = () => win().webContents.send.mock.calls.filter((c) => c[0] === "work-bar:state").at(-1)?.[1];
  return { bar, ipc, windows, win, from, send, command, told, screen, view, config, save, onCommand, onClosed, log, Win };
}

const STATE = { name: "Scout", mode: "watch", places: [{ key: "mac", kind: "mac", label: "This Mac", on: true }, { key: "app:7", kind: "app", label: "Numbers", on: false }], ask: null };
/** Where the full bar shows, from the window round it. */
const shown = (w: { bounds: Rect }, up = false) => ({ x: w.bounds.x + 30, y: up ? w.bounds.y + 420 - 12 - 108 : w.bounds.y + 12 });
afterEach(() => vi.useRealTimers());

describe("the bar over this Mac", () => {
  it("is this app's own page, see-through and click-through, at the top centre 12 under the menu bar", () => {
    const f = fixture();
    f.bar.open();
    const w = f.win();
    expect(w.options).toMatchObject({ width: 640, height: 420, frame: false, transparent: true, webPreferences: { preload: "/preload.cjs", sandbox: true, contextIsolation: true } });
    expect(shown(w)).toEqual({ x: 430, y: 40 });
    expect(w.loadFile).toHaveBeenCalledWith(src("work-bar.html"));
    expect(w.setIgnoreMouseEvents).toHaveBeenCalledWith(true, { forward: true });
    expect(w.setAlwaysOnTop).toHaveBeenCalledWith(true, "status", 0);
    expect(w.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, expect.objectContaining({ visibleOnFullScreen: true }));
    w.emit("ready-to-show");
    expect(w.showInactive).toHaveBeenCalled();
    const nav = { preventDefault: vi.fn() };
    w.webContents.emit("will-navigate", nav);
    expect(nav.preventDefault).toHaveBeenCalled();
    expect(f.bar.isOpen()).toBe(true);
    // opening again is no second bar
    f.bar.open();
    expect(f.windows).toHaveLength(1);
  });

  it("tells its page what to show, again once it's ready, with how big it is and which way it opens", () => {
    const f = fixture();
    f.bar.open();
    f.bar.tell(STATE);
    expect(f.told()).toEqual({ ...STATE, small: false, up: false });
    f.win().webContents.send.mockClear();
    f.send("work-bar:ready");
    expect(f.told()).toEqual({ ...STATE, small: false, up: false });
  });

  it("passes on only what a bar may ask, in that shape, and only from its own page", () => {
    const f = fixture();
    f.bar.open();
    f.bar.tell(STATE);
    for (const type of ["open", "mute", "speaker", "point", "pause", "resume", "stop", "next"]) f.command({ type, extra: "x" });
    expect(f.onCommand.mock.calls.map((c) => c[0])).toEqual(["open", "mute", "speaker", "point", "pause", "resume", "stop", "next"].map((type) => ({ type })));
    f.onCommand.mockClear();
    f.command({ type: "mode", mode: "together", force: true });
    f.command({ type: "place", key: "app:7" });
    f.command({ type: "say", text: "  is the oil price right?  " });
    expect(f.onCommand.mock.calls.map((c) => c[0])).toEqual([{ type: "mode", mode: "together" }, { type: "place", key: "app:7" }, { type: "say", text: "is the oil price right?" }]);
    f.onCommand.mockClear();
    for (const bad of [null, "stop", { type: "quit" }, { type: "mode", mode: "root" }, { type: "place", key: "app:8" }, { type: "say", text: "  " }, { type: "say", text: "x".repeat(4001) }, { type: "say", text: 4 }, { type: "answer", id: "a1", yes: true }]) f.command(bad);
    // the right words from the wrong place
    const stranger = new f.Win({ x: 0, y: 0, width: 1, height: 1 });
    f.ipc.emit("work-bar:command", { sender: stranger.webContents, senderFrame: stranger.webContents.mainFrame }, { type: "stop" });
    const bar = f.windows[0]!;
    f.ipc.emit("work-bar:command", { sender: bar.webContents, senderFrame: { url: bar.webContents.mainFrame.url } }, { type: "stop" });
    bar.webContents.mainFrame.url = "https://evil.example/";
    f.ipc.emit("work-bar:command", f.from(bar), { type: "stop" });
    expect(f.onCommand).not.toHaveBeenCalled();
  });

  it("lets sound be turned on only with a row for it on show, and a setting opened only when the row has one", () => {
    const f = fixture();
    f.bar.open();
    const all = () => { for (const c of [{ type: "sound", on: true }, { type: "sound", on: false }, { type: "sound-fix" }]) f.command(c); };
    const got = () => f.onCommand.mock.calls.splice(0).map((c) => c[0]);
    f.bar.tell({ ...STATE, sound: null });
    all();
    expect(got()).toEqual([]);
    f.bar.tell({ ...STATE, sound: { on: false, blocked: false, fix: false } });
    all();
    f.command({ type: "sound", on: "yes" });
    f.command({ type: "sound" });
    expect(got()).toEqual([{ type: "sound", on: true }, { type: "sound", on: false }]);
    // a row that can't be turned on: it can't be, whatever the page says
    f.bar.tell({ ...STATE, sound: { on: false, blocked: true, fix: true } });
    all();
    expect(got()).toEqual([{ type: "sound", on: false }, { type: "sound-fix" }]);
  });

  it("takes an answer only for the question it's showing, after it has had a moment to be read", () => {
    vi.useFakeTimers();
    const f = fixture();
    f.bar.open();
    f.bar.tell({ ...STATE, ask: { id: "a1", summary: "Order?", plain: true } });
    f.command({ type: "answer", id: "a1", yes: true });
    vi.advanceTimersByTime(499);
    f.command({ type: "answer", id: "a1", yes: true });
    expect(f.onCommand).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    f.command({ type: "answer", id: "a0", yes: true });
    f.command({ type: "answer", id: "a1", yes: "true" });
    f.command({ type: "answer", id: "a1", yes: false });
    expect(f.onCommand.mock.calls).toEqual([[{ type: "answer", id: "a1", yes: false }]]);
    // one that isn't plain is read in the app, never answered here
    f.onCommand.mockClear();
    f.bar.tell({ ...STATE, ask: { id: "a2", summary: "Something long", plain: false } });
    vi.advanceTimersByTime(1000);
    f.command({ type: "answer", id: "a2", yes: true });
    expect(f.onCommand).not.toHaveBeenCalled();
  });

  it("lets clicks through where it says, only for its own page", () => {
    const f = fixture();
    f.bar.open();
    f.send("work-bar:ignore", false);
    expect(f.win().setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true });
    f.send("work-bar:ignore", "yes");
    const other = new f.Win({ x: 0, y: 0, width: 1, height: 1 });
    f.ipc.emit("work-bar:ignore", f.from(other), true);
    expect(f.windows[0]!.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true });
    expect(other.setIgnoreMouseEvents).not.toHaveBeenCalled();
  });

  it("follows the pointer when dragged, remembers where it was left, and comes back there", () => {
    const f = fixture();
    f.bar.open();
    f.bar.tell(STATE);
    f.view.cursor = { x: 700, y: 60 };
    f.send("work-bar:drag", "start");
    f.view.cursor = { x: 600, y: 260 };
    f.send("work-bar:drag", "move");
    expect(shown(f.win())).toEqual({ x: 330, y: 240 });
    expect(f.save).not.toHaveBeenCalled();
    f.view.cursor = { x: -500, y: 2000 };
    f.send("work-bar:drag", "end");
    // never off the screen: kept in by its edge, 8 above the bottom
    expect(f.config.workBar).toEqual({ x: 0, y: 784, small: false });
    expect(f.save).toHaveBeenCalledTimes(1);
    f.send("work-bar:drag", "move");
    expect(f.config.workBar).toEqual({ x: 0, y: 784, small: false });
    f.bar.close();
    f.bar.open();
    expect(shown(f.win(), true)).toEqual({ x: 0, y: 784 });
  });

  it("opens its menu and question upward when it's low on the screen", () => {
    const f = fixture({ config: { workBar: { x: 400, y: 700, small: false } } });
    f.bar.open();
    f.bar.tell(STATE);
    expect(f.told().up).toBe(true);
    expect(shown(f.win(), true)).toEqual({ x: 400, y: 700 });
    f.send("work-bar:small", true);
    // the small one still has room for a question below
    expect(f.told()).toMatchObject({ small: true, up: false });
  });

  it("is kept small or full, and the small one can sit where the full one can't", () => {
    const f = fixture();
    f.bar.open();
    f.bar.tell(STATE);
    f.send("work-bar:small", true);
    expect(f.config.workBar).toEqual({ x: 430, y: 40, small: true });
    expect(f.save).toHaveBeenCalled();
    expect(f.told().small).toBe(true);
    f.send("work-bar:drag", "start");
    f.view.cursor = { x: -2000, y: 60 };
    f.send("work-bar:drag", "end");
    // its footprint is 344 wide, centred where the full bar would be: that can hang off the side
    expect(f.config.workBar).toEqual({ x: -118, y: 40, small: true });
    f.send("work-bar:small", false);
    expect(shown(f.win())).toEqual({ x: 0, y: 40 });
    f.send("work-bar:small", true);
    expect(f.win().bounds.x).toBe(-148);
  });

  it("says where it shows, so an agent's marks keep clear of it: as it's dragged, and with a question under or over it", () => {
    const f = fixture();
    expect(f.bar.bounds()).toBeNull();
    f.bar.open();
    f.bar.tell(STATE);
    expect(f.bar.bounds()).toEqual({ x: 430, y: 40, width: 580, height: 108 });
    f.bar.tell({ ...STATE, ask: { id: "a1", plain: true } });
    expect(f.bar.bounds()).toEqual({ x: 430, y: 40, width: 580, height: 166 });
    f.send("work-bar:drag", "start");
    f.view.cursor = { x: 700, y: 760 };
    f.send("work-bar:drag", "move");
    expect(f.bar.bounds()).toMatchObject({ y: 740 });
    f.send("work-bar:drag", "end");
    expect(f.bar.bounds()).toEqual({ x: 430, y: 682, width: 580, height: 166 });
    f.bar.close();
    expect(f.bar.bounds()).toBeNull();
  });

  it("comes back onto a screen when the screens change", () => {
    const f = fixture({ config: { workBar: { x: 2000, y: 300, small: false } } });
    f.view.area = { x: 1440, y: 25, width: 1920, height: 1055 };
    f.bar.open();
    expect(shown(f.win())).toEqual({ x: 2000, y: 300 });
    f.view.area = { x: 0, y: 28, width: 1024, height: 700 };
    f.screen.emit("display-removed");
    expect(shown(f.win())).toEqual({ x: 444, y: 300 });
    // it isn't written over: put the screen back and it goes back
    expect(f.config.workBar).toEqual({ x: 2000, y: 300, small: false });
    f.view.area = { x: 1440, y: 25, width: 1920, height: 1055 };
    f.screen.emit("display-added");
    expect(shown(f.win())).toEqual({ x: 2000, y: 300 });
  });

  it("says once when it goes without being asked, and not when it's closed by whoever opened it", async () => {
    const crashed = fixture();
    crashed.bar.open();
    crashed.win().webContents.emit("render-process-gone");
    expect(crashed.onClosed.mock.calls).toEqual([["The strip at the top closed, so the work on this Mac ended."]]);
    expect(crashed.win().dead).toBe(true);
    expect(crashed.bar.isOpen()).toBe(false);
    const closed = fixture();
    closed.bar.open();
    closed.win().destroy();
    expect(closed.onClosed.mock.calls).toEqual([[undefined]]);
    const failed = fixture({ broken: true });
    failed.bar.open();
    await vi.waitFor(() => expect(failed.onClosed).toHaveBeenCalled());
    expect(failed.onClosed.mock.calls).toEqual([["The strip at the top couldn't open, so nothing was started."]]);
    expect(failed.log).toHaveBeenCalledWith("work: gone");
    const mine = fixture();
    mine.bar.open();
    mine.bar.close();
    mine.win().webContents.emit("render-process-gone");
    expect(mine.onClosed).not.toHaveBeenCalled();
    expect(mine.bar.isOpen()).toBe(false);
    expect(() => mine.bar.tell(STATE)).not.toThrow();
  });

  it("has a strict policy, shows words as text only, and counts only real clicks and keys", () => {
    const html = readFileSync(src("work-bar.html"), "utf8"), js = readFileSync(src("work-bar.js"), "utf8"), look = readFileSync(src("work-look.js"), "utf8");
    expect(html).toContain("default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src data:");
    for (const script of [js, look]) expect(script).not.toMatch(/innerHTML|insertAdjacent|outerHTML|document\.write/);
    // one place listens for clicks, and it asks whether the click was real
    expect(js.match(/addEventListener\("click"/g)).toHaveLength(1);
    expect(js).toContain('node.addEventListener("click", (e) => { if (e.isTrusted) fn(e); });');
    // the keys that send something ask too
    expect(js).toContain('if (!e.isTrusted || (e.key !== "Escape" && e.key !== "Enter")) return;');
    expect(js).toContain('if (!e.isTrusted || (e.key !== "Enter" && e.key !== " ") || !canType()) return;');
  });
});
