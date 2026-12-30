import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const { onArea, createComputerWindows } = createRequire(import.meta.url)("../src/computer-windows.cjs");
const { SAVE_AFTER } = createRequire(import.meta.url)("../src/chat-windows.cjs");

const AREA = { x: 0, y: 25, width: 1440, height: 875 };
const SECOND = { x: 1440, y: 0, width: 1920, height: 1080 };
/** Bottom right of the first screen, 16 px in from its edges. */
const CORNER = { x: 1024, y: 588, width: 400, height: 296 };

afterEach(() => vi.useRealTimers());

function fixture(over: Record<string, any> = {}) {
  const handlers = new Map<string, (...args: any[]) => any>();
  const listeners = new Map<string, (...args: any[]) => any>();
  const ipcMain = { handle: (n: string, fn: any) => handlers.set(n, fn), on: (n: string, fn: any) => listeners.set(n, fn) };
  const windows: Win[] = [];
  class Win extends EventEmitter {
    destroyed = false;
    bounds: any;
    webContents = Object.assign(new EventEmitter(), { mainFrame: { url: "about:blank" }, getURL: (): string => this.webContents.mainFrame.url, send: vi.fn(), setWindowOpenHandler: vi.fn() });
    loadURL = vi.fn(async (url: string) => { if (over.reject?.length) throw over.reject.shift(); this.webContents.mainFrame.url = url; });
    loadFile = vi.fn(async (file: string, opts?: any) => { this.webContents.mainFrame.url = pathToFileURL(file).href + (opts?.query ? "?" + new URLSearchParams(opts.query) : ""); });
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    setAspectRatio = vi.fn();
    setMenuBarVisibility = vi.fn();
    invalidateShadow = vi.fn();
    show = vi.fn();
    showInactive = vi.fn();
    focus = vi.fn();
    isMinimized = vi.fn(() => false);
    isVisible = vi.fn(() => true);
    setBounds = vi.fn((b: any) => { this.bounds = { ...b }; this.emit("move"); });
    close = vi.fn(() => { this.emit("close"); this.destroyed = true; this.emit("closed"); });
    constructor(public options: any) { super(); this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }; windows.push(this); }
    isDestroyed() { return this.destroyed; }
    getBounds() { return { ...this.bounds }; }
  }
  let displays = over.displays ?? [AREA];
  let cursor = { x: 700, y: 400 };
  const away = (a: typeof AREA, p: { x: number; y: number }) => Math.hypot(Math.max(a.x - p.x, 0, p.x - a.x - a.width), Math.max(a.y - p.y, 0, p.y - a.y - a.height));
  const nearest = (p: { x: number; y: number }) => ({ workArea: [...displays].sort((a, b) => away(a, p) - away(b, p))[0] });
  const screen = Object.assign(new EventEmitter(), {
    getCursorScreenPoint: () => cursor,
    getDisplayNearestPoint: nearest,
    getDisplayMatching: (r: typeof CORNER) => nearest({ x: r.x + r.width / 2, y: r.y + r.height / 2 }),
  });
  const config: Record<string, any> = over.config ?? {};
  const save = vi.fn();
  const openRoute = vi.fn();
  const openExternal = vi.fn();
  const ask = vi.fn(() => true);
  const touched = vi.fn(() => true);
  let origin: string | null = "http://hub";
  const cw = createComputerWindows({ BrowserWindow: Win, screen, ipcMain, preload: "/preload.cjs", platform: over.platform ?? "darwin", config, save, origin: () => origin, touched, clear: over.clear, openRoute, ask, openExternal, background: () => "#1f1f1f", offlinePage: "/app/offline.html" });
  const from = (w: Win) => ({ sender: w.webContents, senderFrame: w.webContents.mainFrame });
  const open = (computerId = "c1", agentId: string | null = "a1") => (cw.open({ computerId, agentId }), windows.at(-1)!);
  /** a page's message on `channel`, from a window's own page */
  const say = (w: Win, channel: string, ...args: unknown[]) => listeners.get(`computer-window:${channel}`)!(from(w), ...args);
  const press = (w: Win, type: "mouseDown" | "mouseUp", button = "left") => w.webContents.emit("input-event", {}, { type, button });
  return {
    cw, windows, handlers, listeners, screen, config, save, openRoute, openExternal, ask, touched, from, open, say, press,
    move: (x: number, y: number) => { cursor = { x, y }; },
    unplug: () => { displays = [displays[0]]; screen.emit("display-removed"); },
    change: (next: (typeof AREA)[]) => { displays = next; screen.emit("display-metrics-changed"); },
    setOrigin: (o: string | null) => { origin = o; },
  };
}

describe("placing an agent's computer window", () => {
  it("keeps its shape and all of it on screen, between 380 and 960 wide", () => {
    expect(onArea(AREA, 100, 100, 400)).toEqual({ x: 100, y: 100, width: 400, height: 296 });
    expect(onArea(AREA, 5000, -90, 100)).toEqual({ x: 1060, y: 25, width: 380, height: 284 });
    expect(onArea(SECOND, 0, 0, 5000)).toMatchObject({ x: 1440, width: 960, height: 646 });
    // a short screen narrows it, keeping the shape
    expect(onArea({ x: 0, y: 0, width: 1440, height: 400 }, 0, 0, 960)).toMatchObject({ width: 566, height: 400 });
  });

  it("opens at the bottom right of the screen the pointer is on, the first time", () => {
    const f = fixture({ displays: [AREA, SECOND] });
    f.move(2000, 500);
    expect(f.open().getBounds()).toEqual({ x: 2944, y: 768, width: 400, height: 296 });
    f.move(700, 400);
    expect(f.open("c2").getBounds()).toEqual(CORNER);
  });

  it("opens beside the bubble, not over it, when the bubble rests in that corner", () => {
    const bubble = { x: 1322, y: 782, width: 104, height: 104 };
    expect(fixture({ clear: () => bubble }).open().getBounds()).toEqual({ ...CORNER, x: 1322 - 16 - 400 });
    expect(fixture({ clear: () => ({ ...bubble, x: 0 }) }).open().getBounds()).toEqual(CORNER);
    expect(fixture({ clear: () => null }).open().getBounds()).toEqual(CORNER);
  });

  it("remembers its place for each computer, and brings it back on a screen that's there", () => {
    vi.useFakeTimers();
    const f = fixture();
    const w = f.open();
    w.bounds = { x: 20, y: 40, width: 600, height: 421 };
    w.emit("resize");
    w.emit("move");
    expect(f.save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(SAVE_AFTER);
    expect(f.save).toHaveBeenCalledOnce();
    expect(f.config.computerWindows).toEqual({ c1: { x: 20, y: 40, width: 600, height: 421 } });
    w.bounds = { x: 30, y: 50, width: 600, height: 421 };
    w.close();
    expect(f.config.computerWindows.c1).toMatchObject({ x: 30, y: 50 });
    expect(f.open().getBounds()).toEqual({ x: 30, y: 50, width: 600, height: 421 });
    // another computer starts in the corner, and one left off screen comes back onto it
    expect(f.open("c2").getBounds()).toEqual(CORNER);
    const g = fixture({ config: { computerWindows: { c1: { x: 9000, y: 9000, width: 400 } } } });
    expect(g.open().getBounds()).toEqual({ x: 1040, y: 604, width: 400, height: 296 });
    // a hand-edited file doesn't break it
    for (const computerWindows of ["junk", [1], { c1: "no" }, { c1: { x: "1", y: 2 } }]) expect(fixture({ config: { computerWindows } }).open().getBounds()).toEqual(CORNER);
  });

  it("keeps at most fifty places", () => {
    const computerWindows = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`old${i}`, { x: 1, y: 30, width: 400, height: 296 }]));
    const f = fixture({ config: { computerWindows } });
    f.open("new").close();
    expect(Object.keys(f.config.computerWindows)).toHaveLength(50);
    expect(f.config.computerWindows.old0).toBeUndefined();
    expect(f.config.computerWindows.new).toBeDefined();
  });

  it("stays on a screen when one goes away or changes", () => {
    const f = fixture({ displays: [AREA, SECOND] });
    f.move(2000, 500);
    const w = f.open();
    f.unplug();
    expect(w.getBounds()).toEqual({ x: 1040, y: 604, width: 400, height: 296 });
    // the dock takes some of the screen
    f.change([{ x: 0, y: 25, width: 1440, height: 700 }]);
    expect(w.getBounds()).toEqual({ x: 1040, y: 429, width: 400, height: 296 });
    w.setBounds.mockClear();
    f.change([{ x: 0, y: 25, width: 1440, height: 700 }]);
    expect(w.setBounds).not.toHaveBeenCalled();
  });
});

describe("an agent's computer window", () => {
  it("shows the hub's page for that screen, frameless, above everything and on every desktop, a see-through panel on a Mac", () => {
    const f = fixture();
    const w = f.open();
    expect(w.options).toMatchObject({ ...CORNER, minWidth: 380, minHeight: 284, maxWidth: 960, maxHeight: 646, frame: false, type: "panel", transparent: true, hasShadow: true, alwaysOnTop: true, acceptFirstMouse: true, fullscreenable: false, skipTaskbar: true, show: false, webPreferences: { preload: "/preload.cjs", contextIsolation: true, sandbox: true } });
    expect(w.setAlwaysOnTop.mock.calls).toEqual([[true, "floating"]]);
    expect(w.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    expect(w.setAspectRatio).toHaveBeenCalledWith(1.6, { width: 0, height: 46 });
    expect(w.loadURL).toHaveBeenCalledWith("http://hub/?computer=1#/computers/c1/watch/a1");
    expect(f.open("c 2".replace(" ", "-"), null).loadURL).toHaveBeenCalledWith("http://hub/?computer=1#/computers/c-2/watch");
    for (const platform of ["win32", "linux"]) {
      const pc = fixture({ platform }).open("a%b#c");
      expect(pc.options.type).toBeUndefined();
      expect(pc.options.transparent).toBeUndefined();
      expect(pc.options.backgroundColor).toBe("#1f1f1f");
      expect(pc.loadURL).toHaveBeenCalledWith("http://hub/?computer=1#/computers/a%25b%23c/watch/a1");
    }
  });

  it("never takes the keyboard: not when it opens, comes back, moves to another screen or reloads", () => {
    const f = fixture();
    const w = f.open();
    expect(w.showInactive).not.toHaveBeenCalled();
    w.webContents.emit("did-finish-load");
    expect(w.showInactive).toHaveBeenCalledTimes(1);
    f.open();
    f.open("c1", "a2");
    f.listeners.get("chat-window:retry")!(f.from(w));
    expect(w.showInactive).toHaveBeenCalledTimes(3);
    expect(w.focus).not.toHaveBeenCalled();
    expect(w.show).not.toHaveBeenCalled();
  });

  it("is one per computer: opened again it comes back, and another agent's screen there moves it", () => {
    const f = fixture();
    const w = f.open();
    f.open();
    expect(f.windows).toHaveLength(1);
    expect(w.loadURL).toHaveBeenCalledTimes(1);
    f.open("c1", "a2");
    expect(w.loadURL).toHaveBeenLastCalledWith("http://hub/?computer=1#/computers/c1/watch/a2");
    f.open("c1", null);
    expect(w.loadURL).toHaveBeenLastCalledWith("http://hub/?computer=1#/computers/c1/watch");
    f.open("c2");
    expect(f.windows).toHaveLength(2);
    expect(f.cw.windows()).toEqual(f.windows);
  });

  it("takes only real ids, and only while a server is open", () => {
    const f = fixture();
    for (const who of [{ computerId: "a/b", agentId: null }, { computerId: "", agentId: null }, { computerId: 7, agentId: null }, { computerId: "c1", agentId: "x y" }, { computerId: "c1", agentId: 5 }, null]) expect(f.cw.open(who)).toBeNull();
    f.setOrigin(null);
    expect(f.cw.open({ computerId: "c1", agentId: null })).toBeNull();
    expect(f.windows).toHaveLength(0);
  });

  it("closes them all on a server switch, keeping their places", () => {
    const f = fixture();
    f.open("c1");
    f.open("c2");
    f.cw.closeAll();
    expect(f.windows.every((w) => w.destroyed)).toBe(true);
    expect(f.cw.windows()).toEqual([]);
    expect(Object.keys(f.config.computerWindows)).toEqual(["c1", "c2"]);
    expect(f.open("c1").destroyed).toBe(false);
  });

  it("hears what's going on only while its page is the hub's", () => {
    const f = fixture();
    const w = f.open();
    const gone = f.open("c2");
    gone.webContents.mainFrame.url = "https://elsewhere.example/";
    f.cw.broadcast("companion:signal", { call: null });
    expect(w.webContents.send).toHaveBeenCalledWith("companion:signal", { call: null });
    expect(gone.webContents.send).not.toHaveBeenCalled();
  });

  it("stays on the hub, sends links to the browser, and can't move itself", () => {
    const f = fixture();
    const w = f.open();
    const openHandler = w.webContents.setWindowOpenHandler.mock.calls[0][0];
    expect(openHandler({ url: "https://example.com/" })).toEqual({ action: "deny" });
    expect(openHandler({ url: "http://hub/other" })).toEqual({ action: "deny" });
    expect(f.openExternal.mock.calls).toEqual([["https://example.com/"]]);
    const e = { preventDefault: vi.fn() };
    w.webContents.emit("will-navigate", e, "https://evil.example/");
    w.webContents.emit("will-navigate", e, "http://hub/#/computers/c1/watch");
    expect(e.preventDefault).toHaveBeenCalledTimes(1);
    expect(f.openExternal).toHaveBeenLastCalledWith("https://evil.example/");
    const moving = { preventDefault: vi.fn() };
    w.webContents.emit("content-bounds-updated", moving, {});
    expect(moving.preventDefault).toHaveBeenCalled();
  });

  it("shows the small chat's error page when it can't load, whose Retry and Close work here", async () => {
    const f = fixture({ reject: [Object.assign(new Error("offline"), { errno: -106 })] });
    const w = f.open();
    await new Promise((r) => setImmediate(r));
    expect(w.loadFile).toHaveBeenCalledWith("/app/offline.html", { query: { why: "offline" } });
    // its page only: the hub's has no say over these
    f.listeners.get("chat-window:retry")!(f.from(w));
    expect(w.loadURL).toHaveBeenCalledTimes(2);
    f.listeners.get("chat-window:offline-close")!(f.from(w));
    expect(w.close).not.toHaveBeenCalled();
    w.webContents.emit("did-fail-load", {}, -7, "timed out", "http://hub/", true);
    expect(w.loadFile).toHaveBeenLastCalledWith("/app/offline.html", { query: { why: "timeout" } });
    f.listeners.get("chat-window:offline-close")!(f.from(w));
    expect(w.destroyed).toBe(true);
  });
});

describe("what may be asked of it", () => {
  it("shows the error page when its own page crashes, so it can be closed, and opening it again brings it back", () => {
    const f = fixture();
    const w = f.open();
    w.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    expect(w.loadFile).toHaveBeenCalledExactlyOnceWith("/app/offline.html", { query: { why: "unreachable" } });
    f.open();
    expect(f.windows).toHaveLength(1);
    expect(w.loadURL).toHaveBeenCalledTimes(2);
  });

  it("lets its page stay for a file on its way, but not once the app is ending it", () => {
    const f = fixture();
    const w = f.open();
    const ask = () => {
      const e = { preventDefault: vi.fn() };
      w.webContents.emit("will-prevent-unload", e);
      return e.preventDefault.mock.calls.length > 0;
    };
    // (in Electron, preventing this lets the window close)
    expect(ask()).toBe(false);
    w.close = vi.fn();
    f.cw.closeAll();
    expect(w.close).toHaveBeenCalledOnce();
    expect(ask()).toBe(true);
  });

  it("opens only for a real click there, as the app says", () => {
    const f = fixture();
    const event = { sender: {}, senderFrame: {} };
    f.touched.mockReturnValueOnce(false);
    expect(f.handlers.get("computer-window:open")!(event, { computerId: "c1", agentId: "a1" })).toBe(false);
    expect(f.windows).toHaveLength(0);
    expect(f.handlers.get("computer-window:open")!(event, { computerId: "c1", agentId: "a1" })).toBe(true);
    expect(f.touched).toHaveBeenCalledWith(event);
    expect(f.handlers.get("computer-window:open")!(event, { computerId: "../c1" })).toBe(false);
    expect(f.windows).toHaveLength(1);
  });

  it("hears the rest only from the window's own page: not another window, a frame in it, or a page elsewhere", async () => {
    const f = fixture();
    const w = f.open();
    const otherWindow = { mainFrame: { url: "http://hub/" } };
    const senders: [string, () => { sender: unknown; senderFrame: unknown }][] = [
      ["another window", () => ({ sender: otherWindow, senderFrame: otherWindow.mainFrame })],
      ["a frame in it", () => ({ sender: w.webContents, senderFrame: { url: "http://hub/" } })],
      ["a page elsewhere", () => (w.webContents.mainFrame.url = "https://evil.example/", f.from(w))],
    ];
    f.press(w, "mouseDown");
    for (const [who, event] of senders) {
      f.listeners.get("computer-window:close")!(event());
      f.listeners.get("computer-window:route")!(event(), "#/settings");
      f.listeners.get("computer-window:bar")!(event(), true);
      f.listeners.get("computer-window:drag")!(event(), "start");
      f.move(10, 10);
      f.listeners.get("computer-window:drag")!(event(), "move");
      expect(f.handlers.get("computer-window:ask")!(event(), { agentId: "a1", picks: [{ pick: {} }] }), who).toBe(false);
      expect(f.cw.fromWindow(event()), who).toBe(false);
    }
    expect(w.destroyed).toBe(false);
    expect(f.openRoute).not.toHaveBeenCalled();
    expect(w.invalidateShadow).not.toHaveBeenCalled();
    expect(w.setBounds).not.toHaveBeenCalled();
    expect(f.ask).not.toHaveBeenCalled();
    w.webContents.mainFrame.url = "http://hub/?computer=1#/computers/c1/watch/a1";
    expect(f.cw.fromWindow(f.from(w))).toBe(true);
    f.say(w, "close");
    expect(w.destroyed).toBe(true);
  });

  it("shows only Bubble AI's own addresses in the main window", () => {
    const f = fixture();
    const w = f.open();
    for (const route of ["https://evil.example/", "#/a b", "#/<x>", 7, `#/${"a".repeat(600)}`]) f.say(w, "route", route);
    expect(f.openRoute).not.toHaveBeenCalled();
    f.say(w, "route", "#/computers/c1/full/a1/files");
    expect(f.openRoute).toHaveBeenCalledWith("#/computers/c1/full/a1/files");
    expect(w.destroyed).toBe(false);
  });

  it("sends what was pointed at to a small chat beside it, checked like picks", () => {
    const f = fixture();
    const w = f.open();
    const image = new Uint8Array([1, 2]);
    const asked = f.handlers.get("computer-window:ask")!(f.from(w), { agentId: "a1", picks: [{ pick: { id: "p" }, image, around: "text", extra: 1 }, { image }, "x"], text: "why\u0007 this?" });
    expect(asked).toBe(true);
    expect(f.ask).toHaveBeenCalledWith({ agentId: "a1", picks: [{ pick: { id: "p" }, image }], text: "why this?" }, CORNER);
    expect(f.handlers.get("computer-window:ask")!(f.from(w), { agentId: null, picks: [], text: "" })).toBe(false);
    expect(f.handlers.get("computer-window:ask")!(f.from(w), { agentId: "a/b", picks: [{ pick: {} }] })).toBe(false);
    expect(f.handlers.get("computer-window:ask")!(f.from(w), null)).toBe(false);
    expect(f.ask).toHaveBeenCalledTimes(1);
    f.ask.mockReturnValueOnce(false);
    expect(f.handlers.get("computer-window:ask")!(f.from(w), { agentId: null, picks: [{ pick: {} }] })).toBe(false);
  });

  it("takes the shadow again when its bar comes or goes, on a Mac", () => {
    vi.useFakeTimers();
    const f = fixture();
    const w = f.open();
    f.say(w, "bar", "yes");
    expect(w.invalidateShadow).not.toHaveBeenCalled();
    f.say(w, "bar", false);
    vi.advanceTimersByTime(100);
    expect(w.invalidateShadow).toHaveBeenCalledTimes(2);
    const pc = fixture({ platform: "linux" });
    const window = pc.open();
    pc.say(window, "bar", true);
    expect(window.invalidateShadow).not.toHaveBeenCalled();
  });

  it("tells its page when the pointer comes over it and leaves, as nothing else does on a Mac, and looks rarely from afar", () => {
    vi.useFakeTimers();
    const f = fixture();
    const w = f.open();
    const told = () => w.webContents.send.mock.calls.filter(([c]) => c === "computer-window:pointer").map(([, o]) => o);
    const looks = vi.spyOn(f.screen, "getCursorScreenPoint");
    // nobody listens yet: nothing is looked at
    vi.advanceTimersByTime(5000);
    expect(looks).not.toHaveBeenCalled();
    f.move(20, 60);
    f.say(w, "watch");
    expect(told()).toEqual([false]);
    vi.advanceTimersByTime(4000);
    expect(looks.mock.calls.length).toBeLessThan(14);
    expect(told()).toEqual([false]);
    // from beside it to over it: known within a tenth of a second
    f.move(1020, 700);
    vi.advanceTimersByTime(500);
    f.move(1100, 700);
    vi.advanceTimersByTime(100);
    expect(told()).toEqual([false, true]);
    f.move(1423, 883);
    vi.advanceTimersByTime(100);
    f.move(1424, 883);
    vi.advanceTimersByTime(100);
    expect(told()).toEqual([false, true, false]);
    // asked by another page, or once it's closed: nothing
    f.listeners.get("computer-window:watch")!({ sender: {}, senderFrame: {} });
    w.close();
    looks.mockClear();
    vi.advanceTimersByTime(5000);
    expect(looks).not.toHaveBeenCalled();
  });

  it("follows the pointer only after a real press on it, on screen, and lands where it's let go", () => {
    const f = fixture();
    const w = f.open();
    const at = () => w.getBounds();
    f.say(w, "drag", "start");
    f.move(600, 300);
    f.say(w, "drag", "move");
    f.press(w, "mouseDown", "right");
    f.say(w, "drag", "start");
    f.say(w, "drag", "move");
    expect(w.setBounds).not.toHaveBeenCalled();
    f.press(w, "mouseDown");
    f.say(w, "drag", "start");
    f.move(540, 270);
    f.say(w, "drag", "move");
    expect(at()).toEqual({ ...CORNER, x: CORNER.x - 60, y: CORNER.y - 30 });
    f.move(-5000, -5000);
    f.say(w, "drag", "move");
    expect(at()).toEqual({ ...CORNER, x: 0, y: 25 });
    f.move(600, 300);
    f.press(w, "mouseUp");
    expect(at()).toEqual(CORNER);
    // over: nothing more follows, and a new drag needs a new press
    f.move(100, 100);
    f.say(w, "drag", "move");
    f.say(w, "drag", "start");
    f.say(w, "drag", "move");
    f.say(w, "drag", "end");
    expect(at()).toEqual(CORNER);
  });
});

describe("the page's side of the channels", () => {
  /** preload.cjs, as a page at `search` gets it */
  function preload(search: string) {
    const exposed: Record<string, any> = {};
    const ipcRenderer = { send: vi.fn(), invoke: vi.fn(async () => true), on: vi.fn(), removeListener: vi.fn() };
    const file = fileURLToPath(new URL("../src/preload.cjs", import.meta.url));
    runInNewContext(readFileSync(file, "utf8"), { require: () => ({ contextBridge: { exposeInMainWorld: (name: string, api: unknown) => (exposed[name] = api) }, ipcRenderer }), location: { search, protocol: "https:" }, process: { platform: "darwin", argv: [] }, URLSearchParams });
    return { api: exposed.wispDesktop.computerWindow, ipcRenderer };
  }

  it("says which page is the floating one, and calls what the app hears", async () => {
    expect(preload("?computer=1").api.floating).toBe(true);
    expect(preload("?compact=1").api.floating).toBe(false);
    const { api, ipcRenderer } = preload("");
    await api.open({ computerId: "c1", agentId: null });
    await api.ask({ agentId: null, picks: [] });
    api.close();
    api.openRoute("#/x");
    api.bar(true);
    api.drag("start");
    expect(ipcRenderer.invoke.mock.calls.map(([c]: any[]) => c)).toEqual(["computer-window:open", "computer-window:ask"]);
    expect(ipcRenderer.send.mock.calls).toEqual([["computer-window:close"], ["computer-window:route", "#/x"], ["computer-window:bar", true], ["computer-window:drag", "start"]]);
    const f = fixture();
    for (const channel of ["open", "ask"]) expect(f.handlers.has(`computer-window:${channel}`)).toBe(true);
    for (const channel of ["close", "route", "bar", "drag"]) expect(f.listeners.has(`computer-window:${channel}`)).toBe(true);
  });
});
