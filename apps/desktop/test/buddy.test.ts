import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

type Rect = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };
const display = (id: number, x = 0, y = 0, width = 1200, height = 800) => ({ id, bounds: { x, y, width, height }, workArea: { x, y, width, height } });
/** A second screen to the right of the first. */
const second = () => display(2, 1200, 0, 1000, 600);

const made: { destroy(): void }[] = [];
afterEach(() => {
  for (const buddy of made.splice(0)) buddy.destroy();
  vi.useRealTimers();
});

function fixture(config: Record<string, any> = {}, platform = "darwin", { displays = [display(1)], item = true }: { displays?: ReturnType<typeof display>[]; item?: boolean } = {}) {
  const handled = new Map<string, (...args: any[]) => any>();
  const ipc = new EventEmitter() as EventEmitter & { handle: ReturnType<typeof vi.fn> };
  ipc.handle = vi.fn((name: string, fn: (...args: any[]) => any) => handled.set(name, fn));
  const windows: Window[] = [];
  const connected = [...displays];
  let cursor = { x: 100, y: 100 };
  let reduced = false;
  class Window extends EventEmitter {
    bounds: any;
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), { mainFrame: { url: "http://hub/#/buddy" }, send: vi.fn(), setWindowOpenHandler: vi.fn() });
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    setIgnoreMouseEvents = vi.fn();
    setFocusable = vi.fn();
    setSkipTaskbar = vi.fn();
    focus = vi.fn();
    setMenu = vi.fn();
    showInactive = vi.fn();
    destroy = vi.fn(() => { this.destroyed = true; });
    isDestroyed = () => this.destroyed;
    loadURL = vi.fn().mockResolvedValue(undefined);
    constructor(public options: any) { super(); this.bounds = options; windows.push(this); }
    getBounds() { const { x, y, width, height } = this.bounds; return { x, y, width, height }; }
    setBounds(b: any) { this.bounds = b; }
  }
  const away = (d: ReturnType<typeof display>, p: Point) =>
    Math.hypot(Math.max(d.bounds.x - p.x, 0, p.x - d.bounds.x - d.bounds.width), Math.max(d.bounds.y - p.y, 0, p.y - d.bounds.y - d.bounds.height));
  const nearest = (p: Point) => [...connected].sort((a, b) => away(a, p) - away(b, p))[0];
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: () => connected,
    getPrimaryDisplay: () => connected[0],
    getDisplayNearestPoint: nearest,
    getDisplayMatching: (r: Rect) => nearest({ x: r.x + r.width / 2, y: r.y + r.height / 2 }),
    getCursorScreenPoint: () => cursor,
  });
  const systemPreferences = { getAnimationSettings: () => ({ prefersReducedMotion: reduced }) };
  const filename = fileURLToPath(new URL("../src/buddy.cjs", import.meta.url));
  const require = createRequire(filename);
  const module = { exports: null as any };
  runInNewContext(readFileSync(filename, "utf8"), { module, URL, process: { ...process, platform }, __dirname: filename.slice(0, filename.lastIndexOf("/")), setTimeout, clearTimeout, setInterval, clearInterval, require: (name: string) => name === "electron" ? { BrowserWindow: Window, ipcMain: ipc, screen, systemPreferences } : require(name) });
  const main = new Window({});
  main.webContents.mainFrame.url = "http://hub/";
  const open = vi.fn();
  const save = vi.fn();
  const launcher = vi.fn();
  const dropped = vi.fn();
  const chat = vi.fn();
  const chats: Rect[] = [];
  const buddy = module.exports({ config, save, mainWindow: () => main, open, refresh: vi.fn(), launcher, dropped, chat, chatsInUse: () => chats });
  made.push(buddy);
  buddy.connect("http://hub");
  const send = (window: Window, name: string, ...args: unknown[]) => ipc.emit(`buddy:${name}`, { sender: window.webContents, senderFrame: window.webContents.mainFrame }, ...args);
  const list = [{ id: "first", name: "First", color: "#ff8800" }, { id: "lead", name: "Lead", color: "red" }];
  send(main, "agents", list, "lead", item);
  const win = windows.at(-1)!;
  return { chats,
    buddy, main, win, windows, send, open, launcher, dropped, chat, config, ipc, save, screen, handled, list,
    nextLook: module.exports.nextLook as (distance: number, still?: number | boolean) => number,
    move: (x: number, y: number) => { cursor = { x, y }; },
    reduce: () => { reduced = true; },
    /** the item on or off, as the main window's page says */
    added: (on: boolean) => send(main, "agents", list, "lead", on),
    /** what the bubble's page was sent on one channel */
    sent: (channel: string, window: Window = win) => window.webContents.send.mock.calls.filter(([c]) => c === channel).map(([, data]) => data),
    unplug: (id: number) => { connected.splice(connected.findIndex((d) => d.id === id), 1); screen.emit("display-removed"); },
    plug: (d: ReturnType<typeof display>) => { connected.push(d); screen.emit("display-added"); },
    /** drag the bubble so its middle goes from where it is to `to` */
    drag: (from: Point, to: Point, window: Window = win) => {
      cursor = from;
      send(window, "drag", "start");
      cursor = to;
      send(window, "drag", "move");
    },
  };
}

describe("native desk buddy", () => {
  it("creates a transparent floating panel that never takes focus, and puts an old off-screen place back on screen", () => {
    const f = fixture({ buddyPosition: { x: 9000, y: 9000 } });
    expect(f.win.options).toMatchObject({ type: "panel", frame: false, transparent: true, skipTaskbar: true, alwaysOnTop: true, focusable: false, acceptFirstMouse: true, width: 140, height: 160 });
    expect(f.win.getBounds()).toEqual({ x: 1060, y: 640, width: 140, height: 160 });
    expect(f.win.setIgnoreMouseEvents).toHaveBeenCalledWith(true, { forward: true });
    expect(f.win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: false, skipTransformProcessType: true });
    expect(f.win.setAlwaysOnTop).toHaveBeenCalledWith(true, "floating");
    f.win.emit("ready-to-show");
    expect(f.win.showInactive).toHaveBeenCalled();
    expect(f.config.bubble).toEqual({ home: "1", places: { "1": { side: "right", y: 1 } } });
    expect(f.config.buddyPosition).toBeUndefined();
    for (const platform of ["win32", "linux"]) {
      const pc = fixture({}, platform);
      expect(pc.win.options.type).toBeUndefined();
      expect(pc.win.options).toMatchObject({ focusable: false, acceptFirstMouse: true });
    }
  });

  it("turns the old window's corner into a place only once", () => {
    const f = fixture({ buddyPosition: { x: 10, y: 100 } });
    f.send(f.win, "ready");
    expect(f.config.bubble).toEqual({ home: "1", places: { "1": { side: "left", y: 0.2375 } } });
    expect(f.win.getBounds()).toEqual({ x: -10, y: 138, width: 104, height: 104 });
    const chosen = { home: "1", places: { "1": { side: "right", y: 0.5 } } };
    const g = fixture({ buddyPosition: { x: 10, y: 100 }, bubble: chosen });
    expect(g.config.bubble).toEqual(chosen);
  });

  it("expands around the same ghost, saves the drop's place per screen, and persists agent/off choices", () => {
    const f = fixture();
    const initial = f.win.getBounds();
    expect(initial).toEqual({ x: 1060, y: 566, width: 140, height: 160 });
    f.send(f.win, "expand", true);
    const big = f.win.getBounds();
    expect(big.x + big.width).toBe(initial.x + initial.width);
    expect(big.y + big.height).toBe(initial.y + initial.height);
    f.send(f.win, "drag", "start");
    f.move(80, 70);
    f.send(f.win, "drag", "move");
    expect(f.win.getBounds()).toEqual({ x: big.x - 20, y: big.y - 30, width: 300, height: 300 });
    f.send(f.win, "drag", "end", true);
    // back to the right side, at its new height
    expect(f.config.bubble).toEqual({ home: "1", places: { "1": { side: "right", y: 0.7825 } } });
    expect(f.win.getBounds()).toEqual({ x: big.x, y: big.y - 30, width: 300, height: 300 });
    f.buddy.set({ agentId: "first" });
    expect(f.config.buddyAgents).toEqual({ "http://hub": "first" });
    f.buddy.set({ shown: false });
    expect(f.config).toMatchObject({ buddyShown: false, buddyEnabled: false });
    expect(f.win.destroy).toHaveBeenCalled();
  });

  it("rests at the bubble's size for a page that knows the layout, and tells it how it sits", () => {
    const f = fixture();
    expect(f.win.getBounds()).toEqual({ x: 1060, y: 566, width: 140, height: 160 });
    f.send(f.win, "ready");
    expect(f.win.getBounds()).toEqual({ x: 1106, y: 604, width: 104, height: 104 });
    const settings = { agentId: "lead", size: 56, opacity: 1, tuck: false, side: "right", grow: "up", room: true };
    expect(f.sent("buddy:settings").at(-1)).toEqual(settings);
    expect(f.handled.get("buddy:settings")!({ sender: f.win.webContents, senderFrame: f.win.webContents.mainFrame })).toEqual(settings);
    expect(f.handled.get("buddy:settings")!({ sender: f.main.webContents, senderFrame: f.main.webContents.mainFrame })).toEqual({ agentId: null });
  });

  it("grows inward and up for a message, or down near the top, without moving the bubble", () => {
    const f = fixture();
    f.send(f.win, "ready");
    const bubble = { x: 1130, y: 628, width: 56, height: 56 };
    expect(f.buddy.rect()).toEqual(bubble);
    f.send(f.win, "expand", true);
    expect(f.win.getBounds()).toEqual({ x: 834, y: 508, width: 376, height: 200 });
    expect(f.buddy.rect()).toEqual(bubble);
    f.send(f.win, "expand", false);
    expect(f.win.getBounds()).toEqual({ x: 1106, y: 604, width: 104, height: 104 });

    const high = fixture({ bubble: { places: { "1": { side: "left", y: 0.02 } } } });
    high.send(high.win, "ready");
    expect(high.win.getBounds()).toEqual({ x: -10, y: -10, width: 104, height: 104 });
    expect(high.sent("buddy:settings").at(-1)).toMatchObject({ side: "left", grow: "down" });
    high.send(high.win, "expand", true);
    expect(high.win.getBounds()).toEqual({ x: -10, y: -10, width: 376, height: 200 });
    expect(high.buddy.rect()).toEqual({ x: 14, y: 14, width: 56, height: 56 });
  });

  it("lets go of the clicks again after a quick pass over the bubble the page never heard the end of", () => {
    vi.useFakeTimers();
    const f = fixture();
    f.send(f.win, "ready");
    vi.advanceTimersByTime(3000);
    const before = f.sent("buddy:pointer").length;
    // the page was told of a mouse move over the bubble; the cursor is long gone
    f.send(f.win, "ignore", false);
    vi.advanceTimersByTime(100);
    expect(f.sent("buddy:pointer").slice(before)).toEqual([null]);
    // and with the cursor really there, it says where
    f.move(1158, 656);
    f.send(f.win, "ignore", false);
    vi.advanceTimersByTime(100);
    expect(f.sent("buddy:pointer").at(-1)).toEqual({ x: 52, y: 52 });
  });

  it("says there's no room for a message while a small chat in use sits where it would open", () => {
    const f = fixture();
    f.send(f.win, "ready");
    // opened from the bubble: 12 px to its left, bottom edges level
    f.chats.push({ x: 758, y: 164, width: 360, height: 520 });
    f.buddy.chatsMoved();
    expect(f.sent("buddy:settings").at(-1)).toMatchObject({ room: false });
    f.chats[0] = { x: 100, y: 100, width: 360, height: 520 };
    f.buddy.chatsMoved();
    expect(f.sent("buddy:settings").at(-1)).toMatchObject({ room: true });
  });

  it("rests on its own screen, or the primary one while that's away, without forgetting the choice", () => {
    const chosen = { home: "2", places: { "1": { side: "right", y: 0.3 }, "2": { side: "left", y: 0.5 } } };
    const f = fixture({ bubble: structuredClone(chosen) }, "darwin", { displays: [display(1), second()] });
    f.buddy.ready();
    f.send(f.win, "ready");
    expect(f.win.getBounds()).toEqual({ x: 1190, y: 248, width: 104, height: 104 });
    f.unplug(2);
    expect(f.win.getBounds()).toEqual({ x: 1106, y: 188, width: 104, height: 104 });
    f.plug(second());
    expect(f.win.getBounds()).toEqual({ x: 1190, y: 248, width: 104, height: 104 });
    expect(f.config.bubble).toEqual(chosen);
    expect(f.save).not.toHaveBeenCalled();

    // a screen with no place of its own: the same side and height as the last one chosen
    const g = fixture({ bubble: { home: "2", places: { "2": { side: "left", y: 0.5 } } } });
    g.buddy.ready();
    g.send(g.win, "ready");
    expect(g.win.getBounds()).toEqual({ x: -10, y: 348, width: 104, height: 104 });
    // the dock takes some of the screen: it moves with the work area
    g.screen.getPrimaryDisplay().workArea.height = 700;
    g.screen.emit("display-metrics-changed");
    expect(g.win.getBounds()).toEqual({ x: -10, y: 298, width: 104, height: 104 });
  });

  it("reads a hand-edited file without trusting it", () => {
    for (const bubble of ["junk", 7, [], { size: 1000, opacity: 7, tuck: "yes", home: 5, places: { "1": { side: "top", y: "low" } } }, { places: "here" }]) {
      const f = fixture({ bubble });
      f.send(f.win, "ready");
      expect(f.win.getBounds()).toEqual({ x: 1106, y: 604, width: 104, height: 104 });
      expect(f.buddy.state()).toMatchObject({ size: 56, opacity: 1, tuck: false });
    }
  });

  it("glides to the nearer side of the screen it's dropped on, which becomes home", () => {
    vi.useFakeTimers();
    const f = fixture({}, "darwin", { displays: [display(1), second()] });
    f.send(f.win, "ready");
    f.drag({ x: 1158, y: 656 }, { x: 1400, y: 300 });
    expect(f.win.getBounds()).toEqual({ x: 1348, y: 248, width: 104, height: 104 });
    f.send(f.win, "drag", "end", false);
    expect(f.config.bubble).toEqual({ home: "2", places: { "2": { side: "left", y: 0.5 } } });
    expect(f.win.getBounds()).toEqual({ x: 1348, y: 248, width: 104, height: 104 });
    vi.advanceTimersByTime(15);
    // eases out: more than a twelfth of the way after the first of twelve steps
    expect(f.win.getBounds().x).toBeLessThan(1335);
    expect(f.win.getBounds().x).toBeGreaterThan(1190);
    vi.advanceTimersByTime(165);
    expect(f.win.getBounds()).toEqual({ x: 1190, y: 248, width: 104, height: 104 });
  });

  it("goes there at once when the page or the system asks for less motion", () => {
    for (const asked of ["page", "system"]) {
      const f = fixture({}, "darwin", { displays: [display(1), second()] });
      f.send(f.win, "ready");
      if (asked === "system") f.reduce();
      f.drag({ x: 1158, y: 656 }, { x: 1400, y: 300 });
      f.send(f.win, "drag", "end", asked === "page");
      expect(f.win.getBounds()).toEqual({ x: 1190, y: 248, width: 104, height: 104 });
    }
  });

  it("lands a glide before laying out again, so it never stops half way", () => {
    vi.useFakeTimers();
    const f = fixture({}, "darwin", { displays: [display(1), second()] });
    f.send(f.win, "ready");
    f.drag({ x: 1158, y: 656 }, { x: 1400, y: 300 });
    f.send(f.win, "drag", "end");
    vi.advanceTimersByTime(15);
    f.send(f.win, "expand", true);
    expect(f.win.getBounds()).toEqual({ x: 1190, y: 152, width: 376, height: 200 });
    vi.advanceTimersByTime(500);
    expect(f.win.getBounds()).toEqual({ x: 1190, y: 152, width: 376, height: 200 });
  });

  it("changes nothing chosen on a click, even while its screen is away", () => {
    const f = fixture({ bubble: { home: "2", places: { "2": { side: "left", y: 0.5 } } } });
    f.send(f.win, "ready");
    f.send(f.win, "drag", "start");
    f.send(f.win, "drag", "end");
    expect(f.save).not.toHaveBeenCalled();
    expect(f.config.bubble.home).toBe("2");
    expect(f.win.getBounds()).toEqual({ x: -10, y: 348, width: 104, height: 104 });
  });

  it("keeps every agent for the launcher, and goes away when the Desk buddy item is removed while it runs", () => {
    const f = fixture();
    expect(f.buddy.state().available).toBe(true);
    // only a real colour goes on to the menu's dots
    expect(f.buddy.agents()).toEqual([{ id: "first", name: "First", color: "#ff8800" }, { id: "lead", name: "Lead" }]);
    expect(f.buddy.agentId()).toBe("lead");
    f.send(f.main, "agents", [{ id: "first", name: "First" }], null, false);
    expect(f.buddy.state()).toMatchObject({ available: true, shown: false });
    expect(f.config.buddyShown).toBe(false);
    expect(f.buddy.agents()).toHaveLength(1);
    expect(f.win.destroy).toHaveBeenCalled();
    // an older page sends agents only while the item is added, without saying so: added again, it's back
    f.send(f.main, "agents", [{ id: "first", name: "First" }], null);
    expect(f.buddy.state()).toMatchObject({ available: true, shown: true });
    expect(f.config.buddyShown).toBeUndefined();
    expect(f.windows).toHaveLength(3);
    f.send(f.main, "agents", [], null);
    expect(f.buddy.state().available).toBe(false);
  });

  it("keeps an agent's computer for the launcher's Watch row, when it's a plain id", () => {
    const f = fixture();
    f.send(f.main, "agents", [{ id: "first", name: "First", computerId: "c1" }, { id: "lead", name: "Lead", computerId: "a/b" }, { id: "old", name: "Old", computerId: 7 }], "lead", true);
    expect(f.buddy.agents()).toEqual([{ id: "first", name: "First", computerId: "c1" }, { id: "lead", name: "Lead" }, { id: "old", name: "Old" }]);
  });

  it("shows where the Desk buddy item is added until the person says otherwise", () => {
    const never = fixture({}, "darwin", { item: false });
    expect(never.windows).toHaveLength(1);
    expect(never.buddy.state()).toMatchObject({ available: true, shown: false });
    never.buddy.set({ shown: true });
    expect(never.config).toMatchObject({ buddyShown: true, buddyEnabled: true });
    expect(never.windows).toHaveLength(2);
    never.added(true);
    never.added(false);
    expect(never.config.buddyShown).toBe(false);
    expect(never.windows.at(-1)!.destroy).toHaveBeenCalled();

    // signing out is not removing it
    const out = fixture();
    out.send(out.main, "agents", [], null, false);
    expect(out.win.destroy).toHaveBeenCalled();
    expect(out.config.buddyShown).toBeUndefined();
    out.added(true);
    expect(out.windows).toHaveLength(3);

    // a Hide by the person stays, however the item comes and goes
    const hid = fixture();
    hid.buddy.set({ shown: false });
    hid.added(false);
    hid.added(true);
    expect(hid.windows).toHaveLength(2);
    expect(hid.buddy.state().shown).toBe(false);
  });

  it("opens the launcher menu when asked, but not mid-drag and not for other pages", () => {
    const f = fixture();
    f.send(f.main, "menu");
    expect(f.launcher).not.toHaveBeenCalled();
    f.send(f.win, "drag", "start");
    f.send(f.win, "menu");
    expect(f.launcher).not.toHaveBeenCalled();
    f.send(f.win, "drag", "end");
    f.send(f.win, "menu");
    expect(f.launcher).toHaveBeenCalledWith(f.win, expect.any(Function));
    expect(f.win.setFocusable).not.toHaveBeenCalled();
  });

  it("can take focus on Windows only while the menu is up, so the menu closes properly", () => {
    const f = fixture({}, "win32");
    f.send(f.win, "menu");
    expect(f.win.setFocusable).toHaveBeenLastCalledWith(true);
    expect(f.win.setSkipTaskbar).toHaveBeenLastCalledWith(true);
    expect(f.win.focus).toHaveBeenCalled();
    f.launcher.mock.calls[0][1]();
    expect(f.win.setFocusable).toHaveBeenLastCalledWith(false);
  });

  it("says whether the person really clicked, once for each click: its page's word alone isn't one", () => {
    const f = fixture();
    const real = () => (f.send(f.win, "chat"), f.chat.mock.calls.at(-1)![2]);
    expect(real()).toBe(false);
    f.win.webContents.emit("input-event", {}, { type: "mouseMove" });
    expect(real()).toBe(false);
    f.win.webContents.emit("input-event", {}, { type: "mouseUp" });
    expect(real()).toBe(true);
    expect(real()).toBe(false);
    // its agent waits for an answer: the chat, though the click was real
    f.win.webContents.emit("input-event", {}, { type: "mouseUp" });
    f.send(f.win, "chat", true);
    expect(f.chat.mock.calls.at(-1)![2]).toBe(false);
  });

  it("counts neither a drag nor a right-click as the click its page speaks of", () => {
    const f = fixture();
    const press = () => f.win.webContents.emit("input-event", {}, { type: "mouseDown" });
    const real = () => (f.send(f.win, "chat"), f.chat.mock.calls.at(-1)![2]);
    press();
    f.send(f.win, "menu");
    expect(real()).toBe(false);
    press();
    f.send(f.win, "drag", "start");
    f.send(f.win, "drag", "move");
    f.send(f.win, "drag", "end", true);
    expect(real()).toBe(false);
    // held for a moment without moving is a click
    press();
    f.send(f.win, "drag", "start");
    f.send(f.win, "drag", "end", true);
    expect(real()).toBe(true);
  });

  it("becomes another agent's in place, without its window going away", () => {
    const f = fixture();
    const made = f.windows.length;
    f.buddy.set({ agentId: "first" });
    expect(f.buddy.agentId()).toBe("first");
    expect(f.windows.length).toBe(made);
    expect(f.buddy.rect()).not.toBeNull();
    expect(f.save).toHaveBeenCalled();
  });

  it("opens its agent's small chat on a click, saying where the bubble is", () => {
    const f = fixture();
    f.send(f.win, "chat");
    expect(f.chat).toHaveBeenLastCalledWith("lead", { x: 1072, y: 598, width: 116, height: 116 }, false);
    f.send(f.win, "ready");
    f.send(f.win, "chat");
    expect(f.chat).toHaveBeenLastCalledWith("lead", { x: 1130, y: 628, width: 56, height: 56 }, false);
    f.send(f.main, "chat");
    f.send(f.win, "drag", "start");
    f.send(f.win, "chat");
    expect(f.chat).toHaveBeenCalledTimes(2);
    f.buddy.destroy();
    expect(f.buddy.rect()).toBeNull();
  });

  it("hands files dropped on it to its agent's chat, checked first", () => {
    const f = fixture();
    f.send(f.win, "drop", [{ name: "../../etc/notes.txt", type: "text/plain", bytes: new Uint8Array([104, 105]) }]);
    expect(f.dropped).toHaveBeenCalledWith("lead", [{ name: "notes.txt", type: "text/plain", data: Buffer.from("hi") }]);
    f.send(f.win, "drop", "not files");
    f.send(f.win, "drop", [{ name: "empty", type: "text/plain", bytes: new Uint8Array() }]);
    f.send(f.main, "drop", [{ name: "a", type: "text/plain", bytes: new Uint8Array([1]) }]);
    expect(f.dropped).toHaveBeenCalledTimes(1);
  });

  it("can't be moved by its page, and never goes above the app's own signs and questions", () => {
    const f = fixture({ buddyOverFullscreen: true });
    const e = { preventDefault: vi.fn() };
    f.win.webContents.emit("content-bounds-updated", e, { x: 0, y: 0, width: 2000, height: 2000 });
    expect(e.preventDefault).toHaveBeenCalled();
    expect(f.win.setAlwaysOnTop.mock.calls).toEqual([[true, "floating"]]);
  });

  it("persists fullscreen visibility and recreates the macOS panel", () => {
    const f = fixture();
    expect(f.buddy.state().overFullscreen).toBe(false);
    f.buddy.set({ overFullscreen: true });
    const panel = f.windows.at(-1)!;
    expect(f.config.buddyOverFullscreen).toBe(true);
    expect(f.save).toHaveBeenCalled();
    expect(f.win.destroy).toHaveBeenCalled();
    expect(panel.options.type).toBe("panel");
    expect(panel.setAlwaysOnTop).toHaveBeenCalledWith(true, "floating");
    expect(panel.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    expect(f.buddy.state().overFullscreen).toBe(true);
    f.buddy.set({ overFullscreen: false });
    const normal = f.windows.at(-1)!;
    expect(f.config.buddyOverFullscreen).toBe(false);
    expect(panel.destroy).toHaveBeenCalled();
    expect(normal.options.type).toBe("panel");
    expect(normal.setAlwaysOnTop).toHaveBeenCalledWith(true, "floating");
    expect(normal.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: false, skipTransformProcessType: true });
  });

  it("restores the fullscreen preference on macOS and ignores it on other platforms", () => {
    for (const platform of ["darwin", "win32", "linux"]) {
      const f = fixture({ buddyOverFullscreen: true }, platform);
      expect(f.win.options.type).toBe(platform === "darwin" ? "panel" : undefined);
      expect(f.buddy.state().overFullscreen).toBe(platform === "darwin" ? true : null);
    }
  });

  it("keeps an explicitly disabled buddy off when changing the fullscreen preference", () => {
    const f = fixture({ buddyEnabled: false });
    f.buddy.set({ overFullscreen: true });
    expect(f.windows).toHaveLength(1);
    expect(f.config.buddyEnabled).toBe(false);
  });

  it("tells Settings what it shows and takes its choices: hidden, whose bubble, over full screen", () => {
    const f = fixture();
    expect(f.buddy.state()).toEqual({ available: true, shown: true, agentId: null, agents: [{ id: "first", name: "First" }, { id: "lead", name: "Lead" }], overFullscreen: false, size: 56, opacity: 1, tuck: false });
    f.buddy.set({ shown: false });
    expect(f.config.buddyEnabled).toBe(false);
    expect(f.win.destroy).toHaveBeenCalled();
    f.buddy.set({ agentId: "first", shown: true });
    expect(f.config).toMatchObject({ buddyShown: true, buddyEnabled: true, buddyAgents: { "http://hub": "first" } });
    expect(f.buddy.state()).toMatchObject({ shown: true, agentId: "first" });
    f.buddy.set({ overFullscreen: true });
    expect(f.config.buddyOverFullscreen).toBe(true);
    expect(f.windows.at(-1)!.options.type).toBe("panel");
    const pc = fixture({}, "win32");
    expect(pc.buddy.state().overFullscreen).toBeNull();
    pc.buddy.set({ overFullscreen: true });
    expect(pc.config.buddyOverFullscreen).toBeUndefined();
  });

  it("takes a size, see-through and tuck from Settings, and only sensible ones", () => {
    const f = fixture();
    f.send(f.win, "ready");
    f.buddy.set({ size: 72 });
    expect(f.win.getBounds()).toEqual({ x: 1090, y: 596, width: 120, height: 120 });
    expect(f.sent("buddy:settings").at(-1)).toMatchObject({ size: 72 });
    f.buddy.set({ opacity: 0.1, tuck: true });
    expect(f.buddy.state()).toMatchObject({ size: 72, opacity: 0.4, tuck: true });
    expect(f.sent("buddy:settings").at(-1)).toMatchObject({ opacity: 0.4, tuck: true });
    f.buddy.set({ size: 48 as never, opacity: "faint" as never, tuck: 1 as never });
    expect(f.config.bubble).toEqual({ size: 72, opacity: 0.4, tuck: true });
    f.buddy.set({ opacity: 3 });
    expect(f.buddy.state().opacity).toBe(1);
    expect(f.win.destroy).not.toHaveBeenCalled();
  });

  it("sends what's going on to its page, again once it's ready, and looks toward the cursor while watched", () => {
    vi.useFakeTimers();
    const f = fixture();
    const quiet = { watching: false, acting: false, recording: false, paused: false, call: null };
    f.move(1130, 100);
    f.buddy.signal({ ...quiet, watching: true });
    expect(f.sent("companion:signal")).toEqual([{ ...quiet, watching: true }]);
    expect(f.sent("buddy:toward")).toEqual([[0, 1]]);
    f.move(1158, 100);
    f.send(f.win, "ready");
    expect(f.sent("companion:signal")).toHaveLength(2);
    expect(f.sent("buddy:toward").at(-1)).toEqual([0, 1]);
    const ways = () => f.sent("buddy:toward").length;
    const before = ways();
    f.move(1180, 100); // barely a turn
    vi.advanceTimersByTime(120);
    expect(ways()).toBe(before);
    f.move(1714, 656);
    vi.advanceTimersByTime(120);
    expect(f.sent("buddy:toward").at(-1)).toEqual([1, 0]);
    f.move(1150, 660); // on the bubble itself
    vi.advanceTimersByTime(120);
    expect(f.sent("buddy:toward").at(-1)).toEqual([0, 0]);
    f.buddy.signal(quiet);
    const after = ways();
    f.move(1158, 1212);
    vi.advanceTimersByTime(1000);
    expect(ways()).toBe(after);
    f.buddy.signal({ ...quiet, recording: true });
    expect(f.sent("buddy:toward").at(-1)).toEqual([0, -1]);
  });

  it("looks at the cursor often near it and seldom far away, telling the page only when it moves over it", () => {
    vi.useFakeTimers();
    const f = fixture();
    const { nextLook } = f;
    expect(nextLook(0)).toBe(80);
    expect(nextLook(0, 1)).toBe(160);
    expect(nextLook(0, 9)).toBe(250);
    expect(nextLook(5000)).toBe(500);
    expect(nextLook(5000, 9)).toBe(1000);
    expect(nextLook(100)).toBeGreaterThan(nextLook(0));
    expect(nextLook(600)).toBeGreaterThan(nextLook(100));
    expect(nextLook(200, 2)).toBe(4 * nextLook(200));
    expect(nextLook(5000, true)).toBe(1000);
    vi.advanceTimersByTime(80);
    expect(f.sent("buddy:pointer")).toEqual([null]);
    vi.advanceTimersByTime(10_000);
    expect(f.sent("buddy:pointer")).toEqual([null]);
    f.move(1100, 600);
    vi.advanceTimersByTime(2000);
    expect(f.sent("buddy:pointer")).toEqual([null, { x: 40, y: 34 }]);
    vi.advanceTimersByTime(10_000);
    expect(f.sent("buddy:pointer")).toHaveLength(2);
    // no window, no timer
    f.buddy.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("only accepts buddy controls from its own main frame and validates navigation", () => {
    const f = fixture();
    f.send(f.main, "open", "#/tasks");
    f.send(f.win, "open", "https://evil.example/");
    f.ipc.emit("buddy:open", { sender: f.win.webContents, senderFrame: { url: "http://hub/" } }, "#/tasks");
    f.send(f.main, "ready");
    expect(f.win.getBounds()).toEqual({ x: 1060, y: 566, width: 140, height: 160 });
    expect(f.open).not.toHaveBeenCalled();
    f.send(f.win, "open", "#/c/chat/t/thread");
    expect(f.open).toHaveBeenCalledWith("#/c/chat/t/thread");
    expect(f.buddy.page({ sender: f.win.webContents, senderFrame: f.win.webContents.mainFrame })).toBe(true);
    expect(f.buddy.page({ sender: f.win.webContents, senderFrame: { url: "http://hub/#/buddy" } })).toBe(false);
    expect(f.buddy.page({ sender: f.main.webContents, senderFrame: f.main.webContents.mainFrame })).toBe(false);
    f.buddy.connect("http://another-hub");
    f.send(f.win, "open", "#/tasks");
    expect(f.open).toHaveBeenCalledTimes(1);
    expect(f.win.destroy).toHaveBeenCalled();
  });
});
