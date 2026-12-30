import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";

const { SIZE, MIN, SAVE_AFTER, FIT_WAIT, clampToArea, besideRect, requestKeys, routeChat, mergeRequests, handoffPicks, createChatWindows, LEAVE_WAIT } = createRequire(import.meta.url)("../src/chat-windows.cjs");

const AREA = { x: 0, y: 25, width: 1440, height: 875 };

function fixture(over: Record<string, any> = {}) {
  const handlers = new Map<string, (...args: any[]) => any>();
  const listeners = new Map<string, (...args: any[]) => any>();
  const ipcMain = { handle: (n: string, fn: any) => handlers.set(n, fn), on: (n: string, fn: any) => listeners.set(n, fn) };
  const windows: Win[] = [];
  class Win extends EventEmitter {
    destroyed = false;
    bounds: any;
    webContents = Object.assign(new EventEmitter(), { mainFrame: { url: "http://hub/?compact=1#/" }, getURL: (): string => this.webContents.mainFrame.url, send: vi.fn(), setWindowOpenHandler: vi.fn() });
    loadURL = vi.fn(async (url: string) => { if (over.reject?.length) throw over.reject.shift(); this.webContents.mainFrame.url = url; });
    loadFile = vi.fn(async (file: string, opts?: any) => { this.webContents.mainFrame.url = pathToFileURL(file).href + (opts?.query ? "?" + new URLSearchParams(opts.query) : ""); });
    setAlwaysOnTop = vi.fn();
    setMenuBarVisibility = vi.fn();
    show = vi.fn();
    showInactive = vi.fn();
    focus = vi.fn();
    isFocused = vi.fn(() => false);
    isVisible = vi.fn(() => true);
    setVisibleOnAllWorkspaces = vi.fn();
    restore = vi.fn();
    isMinimized = vi.fn(() => false);
    isFullScreen = () => false;
    setResizable = vi.fn();
    setMinimumSize = vi.fn();
    setBackgroundColor = vi.fn();
    destroy() { this.destroyed = true; this.emit("closed"); }
    constructor(public options: any) { super(); this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }; windows.push(this); }
    isDestroyed() { return this.destroyed; }
    getBounds() { return { ...this.bounds }; }
    setBounds(b: any) { this.bounds = { ...b }; }
    hide = vi.fn();
    /** as Electron does it: a listener may keep the window, unless it's destroyed outright */
    close() {
      let kept = false;
      if (!this.destroyed) this.emit("close", { preventDefault: () => { kept = true; } });
      if (kept) return;
      this.destroyed = true;
      this.emit("closed");
    }
  }
  const config: Record<string, any> = over.config ?? {};
  const save = vi.fn();
  const openInMain = vi.fn();
  const openExternal = vi.fn();
  const openRoute = vi.fn();
  const call = vi.fn();
  const boxClosed = vi.fn();
  const moved = vi.fn();
  let origin: string | null = "http://hub";
  const screen = {
    getCursorScreenPoint: () => ({ x: 700, y: 400 }),
    getDisplayNearestPoint: () => ({ workArea: AREA }),
    getDisplayMatching: () => ({ workArea: AREA }),
  };
  const mainContents = new EventEmitter();
  const cw = createChatWindows({
    BrowserWindow: Win, screen, ipcMain, preload: "/preload.cjs", platform: over.platform ?? "darwin", config, save,
    offlinePage: "/app/offline.html", origin: () => origin, fromMain: (e: any) => e.sender === mainContents, openInMain, openExternal, openRoute, call, boxClosed, moved, quitting: () => over.quitting?.() ?? false,
  });
  const from = (w: Win) => ({ sender: w.webContents, senderFrame: w.webContents.mainFrame });
  const req = (r: Record<string, any>) => ({ agentId: null, channelId: null, call: false, files: [], ...r });
  return { cw, windows, handlers, listeners, config, save, openInMain, openExternal, openRoute, call, boxClosed, moved, from, req, mainContents, setOrigin: (o: string | null) => { origin = o; } };
}

describe("placing a small chat window", () => {
  it("keeps it on the screen, never smaller than it can be used", () => {
    expect(clampToArea({ x: 5000, y: -400, width: 420, height: 620 }, AREA)).toEqual({ x: 1020, y: 25, width: 420, height: 620 });
    expect(clampToArea({ x: 10, y: 30, width: 100, height: 100 }, AREA)).toMatchObject({ width: MIN.width, height: MIN.height });
    expect(clampToArea({ x: 0, y: 0, width: 3000, height: 3000 }, AREA)).toEqual({ x: 0, y: 25, width: 1440, height: 875 });
  });

  it("goes beside what it's about: right, else left, else over it", () => {
    expect(besideRect({ x: 100, y: 200, width: 300, height: 200 }, SIZE, AREA)).toEqual({ x: 412, y: 200, width: 360, height: 520 });
    expect(besideRect({ x: 900, y: 100, width: 500, height: 300 }, SIZE, AREA)).toEqual({ x: 528, y: 100, width: 360, height: 520 });
    // a region filling the screen: over its top-right corner
    const full = besideRect({ x: 0, y: 25, width: 1440, height: 875 }, SIZE, AREA);
    expect(full.x + full.width).toBeLessThanOrEqual(1440);
    expect(full.y + full.height).toBeLessThanOrEqual(900);
  });

  it("sits level with the bubble's bottom in any corner, 12 px from it", () => {
    const corner = (x: number, y: number) => besideRect({ x, y, width: 56, height: 56 }, SIZE, AREA, 12, "bottom");
    expect(corner(14, 39)).toEqual({ x: 82, y: 25, width: 360, height: 520 });
    expect(corner(1370, 39)).toEqual({ x: 998, y: 25, width: 360, height: 520 });
    expect(corner(14, 830)).toEqual({ x: 82, y: 366, width: 360, height: 520 });
    expect(corner(1370, 830)).toEqual({ x: 998, y: 366, width: 360, height: 520 });
  });

  it("finds a request by its chat and by its agent", () => {
    expect(requestKeys({ channelId: "c1", agentId: "a1" })).toEqual(["chat:c1", "agent:a1"]);
    expect(requestKeys({ channelId: null, agentId: null })).toEqual([]);
  });
});

describe("small single-chat windows", () => {
  it("opens the hub's compact page at 360 × 520, sandboxed and frameless, a panel on a Mac", () => {
    const mac = fixture();
    mac.cw.open(mac.req({ channelId: "c1" }));
    const w = mac.windows[0];
    expect(w.options).toMatchObject({ width: 360, height: 520, minWidth: 320, minHeight: 400, type: "panel", frame: false, alwaysOnTop: false, webPreferences: { preload: "/preload.cjs", contextIsolation: true, sandbox: true } });
    expect(w.options.titleBarStyle).toBeUndefined();
    expect(w.loadURL).toHaveBeenCalledWith("http://hub/?compact=1#/c/c1");
    const pc = fixture({ platform: "win32" });
    pc.cw.open(pc.req({ agentId: "a1" }));
    expect(pc.windows[0].options).toMatchObject({ frame: false });
    expect(pc.windows[0].options.type).toBeUndefined();
    expect(pc.windows[0].loadURL).toHaveBeenCalledWith("http://hub/?compact=1#/");
  });

  it("comes up with the keyboard without bringing the Mac app forward, over full-screen apps too", async () => {
    const mac = fixture();
    mac.cw.open(mac.req({ channelId: "c1" }));
    const w = mac.windows[0];
    expect(w.setVisibleOnAllWorkspaces).toHaveBeenLastCalledWith(false, { visibleOnFullScreen: true, skipTransformProcessType: true });
    w.emit("ready-to-show");
    expect(w.showInactive).toHaveBeenCalled();
    expect(w.focus).toHaveBeenCalled();
    expect(w.show).not.toHaveBeenCalled();
    await mac.handlers.get("chat-window:pin")!(mac.from(w), true);
    expect(w.setVisibleOnAllWorkspaces).toHaveBeenLastCalledWith(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    const pc = fixture({ platform: "linux" });
    pc.cw.open(pc.req({ channelId: "c1" }));
    pc.windows[0].emit("ready-to-show");
    expect(pc.windows[0].show).toHaveBeenCalled();
    expect(pc.windows[0].setVisibleOnAllWorkspaces).not.toHaveBeenCalled();
  });

  it("brings back the window already open for a chat instead of making another", () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    f.windows[0].isMinimized.mockReturnValue(true);
    f.cw.open(f.req({ channelId: "c1" }));
    expect(f.windows).toHaveLength(1);
    expect(f.windows[0].restore).toHaveBeenCalled();
    expect(f.windows[0].focus).toHaveBeenCalled();
    f.cw.open(f.req({ channelId: "c2" }));
    expect(f.windows).toHaveLength(2);
    expect(f.cw.count()).toBe(2);
  });

  it("finds an agent's window by its chat too, once the page says which chat it is", () => {
    const f = fixture();
    f.cw.open(f.req({ agentId: "a1" }));
    const w = f.windows[0];
    f.listeners.get("chat-window:identify")!(f.from(w), { channelId: "dm-a1", agentId: "a1" });
    f.cw.open(f.req({ channelId: "dm-a1" }));
    expect(f.windows).toHaveLength(1);
    // another window's chat isn't taken over
    f.cw.open(f.req({ channelId: "c2" }));
    f.listeners.get("chat-window:identify")!(f.from(w), { channelId: "c2", agentId: null });
    expect(f.cw.find({ channelId: "c2", agentId: null })).toBe(f.windows[1]);
    expect(f.cw.count()).toBe(2);
  });

  it("stops finding a window under a chat it no longer shows, but saves its place where it opened", () => {
    const f = fixture();
    f.cw.open(f.req({ agentId: "a1" }));
    const w = f.windows[0];
    const identify = f.listeners.get("chat-window:identify")!;
    identify(f.from(w), { channelId: "dm-a1", agentId: "a1" });
    identify(f.from(w), { channelId: "dm-a2", agentId: "a2" });
    expect(f.cw.find({ channelId: "dm-a1", agentId: "a1" })).toBeNull();
    expect(f.cw.find({ channelId: null, agentId: "a2" })).toBe(w);
    identify(f.from(w), { channelId: "team", agentId: null });
    expect(f.cw.find({ channelId: "dm-a2", agentId: "a2" })).toBeNull();
    expect(f.cw.find({ channelId: "team", agentId: null })).toBe(w);
    // nothing to go by: left as it was
    identify(f.from(w), { channelId: 7 });
    expect(f.cw.find({ channelId: "team", agentId: null })).toBe(w);
    f.cw.open(f.req({ agentId: "a1" }));
    expect(f.windows).toHaveLength(2);
    w.emit("close");
    expect(Object.keys(f.config.chatWindows)).toEqual(["agent:a1"]);
  });

  it("opens beside the bubble on a click, and a click again puts it away, unless it's pinned or not in use", () => {
    const f = fixture();
    const bubble = { x: 1370, y: 830, width: 56, height: 56 };
    const click = () => f.cw.toggle(f.req({ agentId: "a1" }), { near: bubble, level: "bottom" });
    expect(click()).not.toBeNull();
    const w = f.windows[0];
    expect(w.options).toMatchObject({ x: 998, y: 366 });
    // behind another app: brought forward
    expect(click()).not.toBeNull();
    expect(w.isDestroyed()).toBe(false);
    w.isFocused.mockReturnValue(true);
    expect(click()).toBeNull();
    expect(w.isDestroyed()).toBe(true);
    click();
    expect(f.windows).toHaveLength(2);
    f.windows[1].isFocused.mockReturnValue(true);
    f.cw.open(f.req({ agentId: "a1" }), { pin: true });
    expect(click()).not.toBeNull();
    expect(f.windows[1].isDestroyed()).toBe(false);
  });

  it("leaves a pinned window where it is, and moves another beside what it's about", () => {
    const f = fixture();
    const near = { x: 100, y: 200, width: 300, height: 200 };
    f.cw.open(f.req({ agentId: "a1" }), { pin: true });
    const pinned = f.windows[0].getBounds();
    f.cw.open(f.req({ agentId: "a1" }), { near });
    expect(f.windows[0].getBounds()).toEqual(pinned);
    f.cw.open(f.req({ agentId: "a2" }));
    f.cw.open(f.req({ agentId: "a2" }), { near, pin: true });
    expect(f.windows[1].getBounds()).toEqual({ x: 412, y: 200, width: 360, height: 520 });
  });

  it("asks the main window for an address of Bubble AI's own, and only that, staying open", () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    const w = f.windows[0];
    const openRoute = f.listeners.get("chat-window:open-route")!;
    for (const route of ["javascript:alert(1)", "https://evil.example/", "#/a b", '#/"', "#/'", "#/<x>", "#/a\\b", "#/a\u0000", "#/a\n", "#/\u202e", `#/${"x".repeat(599)}`, 42, null])
      openRoute(f.from(w), route);
    openRoute({ sender: w.webContents, senderFrame: { url: "http://hub/" } }, "#/tasks");
    openRoute({ sender: f.mainContents, senderFrame: {} }, "#/tasks");
    expect(f.openRoute).not.toHaveBeenCalled();
    openRoute(f.from(w), "#/settings/this-computer");
    openRoute(f.from(w), `#/${"x".repeat(598)}`);
    expect(f.openRoute.mock.calls).toEqual([["#/settings/this-computer"], [`#/${"x".repeat(598)}`]]);
    expect(w.isDestroyed()).toBe(false);
  });

  it("asks the main window for a call with a chat, only from its own page", () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    const ask = f.listeners.get("chat-window:call")!;
    for (const id of ["a b", "", "a/b", 7, null, undefined]) ask(f.from(f.windows[0]), id);
    ask({ sender: f.windows[0].webContents, senderFrame: { url: "http://hub/" } }, "c1");
    expect(f.call).not.toHaveBeenCalled();
    ask(f.from(f.windows[0]), "c1");
    expect(f.call.mock.calls).toEqual([["c1"]]);
  });

  it("pops out at the thread or new session that was open, in a new window or the one there is", () => {
    const f = fixture();
    const popOut = (route: unknown) => f.handlers.get("chat-window:open")!({ sender: f.mainContents }, "c1", route);
    expect(popOut("#/c/c1/t/t1")).toBe(true);
    const w = f.windows[0];
    expect(w.loadURL).toHaveBeenCalledWith("http://hub/?compact=1#/c/c1/t/t1");
    f.handlers.get("chat-window:take")!(f.from(w));
    popOut("#/c/c1/new");
    expect(f.windows).toHaveLength(1);
    expect(w.webContents.send).toHaveBeenCalledWith("chat-window:pending", ...[]);
    expect(f.handlers.get("chat-window:take")!(f.from(w)).request.route).toBe("#/c/c1/new");
    // another chat's address, or none at all: just the chat
    popOut("#/c/c2/t/t1");
    expect(f.handlers.get("chat-window:take")!(f.from(w)).request).toBeNull();
    expect(routeChat("#/c/c1/new")).toBe("c1");
    expect(routeChat("#/c/c1/new/t/t1")).toBeNull();
  });

  it("says where the small chats being used are: with the keyboard, or kept on top", () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    expect(f.cw.inUse()).toEqual([]);
    f.windows[0].isFocused.mockReturnValue(true);
    f.windows[0].emit("focus");
    expect(f.moved).toHaveBeenCalled();
    expect(f.cw.inUse()).toEqual([f.windows[0].getBounds()]);
    f.cw.open(f.req({ channelId: "c2" }), { pin: true });
    expect(f.cw.inUse()).toHaveLength(2);
    f.moved.mockClear();
    f.windows[1].close();
    expect(f.moved).toHaveBeenCalled();
    f.windows[0].isVisible.mockReturnValue(false);
    expect(f.cw.inUse()).toEqual([]);
  });

  it("stays where it is when its page asks to move", () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }), { pin: true });
    const e = { preventDefault: vi.fn() };
    f.windows[0].webContents.emit("content-bounds-updated", e, {});
    expect(e.preventDefault).toHaveBeenCalled();
    expect(f.windows[0].setAlwaysOnTop.mock.calls.every(([, level]) => level === "floating")).toBe(true);
  });

  it("tells every open chat on the hub what's going on, not one showing the can't-reach page", () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    f.cw.open(f.req({ channelId: "c2" }));
    f.windows[1].webContents.emit("did-fail-load", {}, -105, "ERR", "http://hub/?compact=1#/c/c2", true);
    f.cw.broadcast("companion:signal", { watching: true });
    expect(f.windows[0].webContents.send).toHaveBeenCalledWith("companion:signal", { watching: true });
    expect(f.windows[1].webContents.send).not.toHaveBeenCalled();
  });

  it("hands its page what it opened for once, and more files later to the same window", async () => {
    const f = fixture();
    const png = { name: "shot.png", type: "image/png", data: Buffer.from([1]) };
    f.cw.open(f.req({ agentId: "a1", files: [png] }), { pin: true });
    const w = f.windows[0];
    const take = f.handlers.get("chat-window:take")!;
    expect(await take(f.from(w))).toEqual({ request: f.req({ agentId: "a1", files: [png] }), pinned: true });
    expect(await take(f.from(w))).toEqual({ request: null, pinned: true });
    f.cw.open(f.req({ agentId: "a1", files: [png, png] }));
    expect(w.webContents.send).toHaveBeenCalledWith("chat-window:pending");
    expect((await take(f.from(w))).request.files).toHaveLength(2);
  });

  it("answers only its own hub page", async () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1", files: [{ name: "a", type: "text/plain", data: Buffer.from("a") }] }));
    const w = f.windows[0];
    const take = f.handlers.get("chat-window:take")!;
    // an iframe in it, another page it went to, or another window entirely
    expect(await take({ sender: w.webContents, senderFrame: { url: "http://hub/" } })).toBeNull();
    expect(await take({ sender: {}, senderFrame: { url: "http://hub/" } })).toBeNull();
    w.webContents.mainFrame.url = "https://evil.example/";
    expect(await take(f.from(w))).toBeNull();
    expect(await f.handlers.get("chat-window:pin")!(f.from(w), true)).toBeNull();
    w.webContents.mainFrame.url = "http://hub/?compact=1#/c/c1";
    expect(await f.handlers.get("chat-window:open")!(f.from(w), "c9")).toBe(false);
  });

  it("pins above other windows and remembers it, with where the window was", async () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    const w = f.windows[0];
    expect(await f.handlers.get("chat-window:pin")!(f.from(w), true)).toBe(true);
    expect(w.setAlwaysOnTop).toHaveBeenLastCalledWith(true, "floating");
    w.setBounds({ x: 50, y: 60, width: 400, height: 600 });
    w.emit("close");
    expect(f.config.chatWindows["chat:c1"]).toEqual({ x: 50, y: 60, width: 400, height: 600, pinned: true });
    expect(f.save).toHaveBeenCalled();
    w.close();
    // opened again: where it was, still pinned
    f.cw.open(f.req({ channelId: "c1" }));
    expect(f.windows[1].options).toMatchObject({ x: 50, y: 60, width: 400, height: 600, alwaysOnTop: true });
  });

  it("remembers where it was moved on every system (Linux has no moved/resized), once it settles", () => {
    vi.useFakeTimers();
    try {
      const f = fixture({ platform: "linux" });
      f.cw.open(f.req({ channelId: "c1" }));
      const w = f.windows[0];
      f.save.mockClear();
      w.setBounds({ x: 70, y: 80, width: 400, height: 600 });
      w.emit("move");
      w.emit("resize");
      expect(f.save).not.toHaveBeenCalled();
      vi.advanceTimersByTime(SAVE_AFTER);
      expect(f.save).toHaveBeenCalledOnce();
      expect(f.config.chatWindows["chat:c1"]).toMatchObject({ x: 70, y: 80, width: 400, height: 600 });
      // moved again and closed before it settled: saved as it closes, and nothing fires after
      w.setBounds({ x: 90, y: 100, width: 400, height: 600 });
      w.emit("move");
      w.emit("close");
      expect(f.config.chatWindows["chat:c1"]).toMatchObject({ x: 90, y: 100 });
      w.close();
      f.save.mockClear();
      vi.advanceTimersByTime(SAVE_AFTER * 2);
      expect(f.save).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("knows its own windows' pages, on their hub, in their main frame only", () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    const w = f.windows[0];
    expect(f.cw.fromWindow(f.from(w))).toBe(true);
    expect(f.cw.fromWindow({ sender: w.webContents, senderFrame: { url: "http://hub/" } })).toBe(false);
    expect(f.cw.fromWindow({ sender: f.mainContents, senderFrame: {} })).toBe(false);
    w.webContents.mainFrame.url = "https://evil.example/";
    expect(f.cw.fromWindow(f.from(w))).toBe(false);
    w.webContents.mainFrame.url = "http://hub/?compact=1#/c/c1";
    w.close();
    expect(f.cw.fromWindow(f.from(w))).toBe(false);
  });

  it("puts a remembered place that's now off screen back on it", () => {
    const f = fixture({ config: { chatWindows: { "chat:c1": { x: 9000, y: 9000, width: 420, height: 620 } } } });
    f.cw.open(f.req({ channelId: "c1" }));
    expect(f.windows[0].options).toMatchObject({ x: 1020, y: 280 });
  });

  it("opens beside a place on screen when asked", () => {
    const f = fixture();
    f.cw.open(f.req({ agentId: "a1" }), { near: { x: 100, y: 200, width: 300, height: 200 }, pin: true });
    expect(f.windows[0].options).toMatchObject({ x: 412, y: 200, alwaysOnTop: true });
  });

  it("forgets a closed window entirely: its keys, its page and what it was holding", async () => {
    const f = fixture();
    f.cw.open(f.req({ agentId: "a1", files: [{ name: "a", type: "text/plain", data: Buffer.from("a") }] }));
    const w = f.windows[0];
    f.listeners.get("chat-window:identify")!(f.from(w), { channelId: "dm-a1", agentId: "a1" });
    w.close();
    expect(f.cw.count()).toBe(0);
    expect(f.cw.find({ channelId: "dm-a1", agentId: "a1" })).toBeNull();
    expect(await f.handlers.get("chat-window:take")!(f.from(w))).toBeNull();
    f.cw.open(f.req({ agentId: "a1" }));
    expect(f.windows).toHaveLength(2);
  });

  it("expands to the main window only for a chat address, then closes", () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    const w = f.windows[0];
    f.listeners.get("chat-window:expand")!(f.from(w), "javascript:alert(1)");
    // an address that doesn't decode is refused, not thrown
    f.listeners.get("chat-window:expand")!(f.from(w), "#/c/%E0%A4%A");
    expect(f.openInMain).not.toHaveBeenCalled();
    f.listeners.get("chat-window:expand")!(f.from(w), "#/c/c1/t/t1");
    expect(f.openInMain).toHaveBeenCalledWith({ channelId: "c1", route: "#/c/c1/t/t1" });
    expect(w.isDestroyed()).toBe(true);
  });

  it("hands the main window the replies the pop-out's composers picked, only well-formed ones", () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    const w = f.windows[0];
    const replyTo = { id: "m1", name: "Ada", snippet: "hi" };
    f.listeners.get("chat-window:expand")!(f.from(w), "#/c/c1", {
      replies: [
        { threadId: null, replyTo },
        { threadId: "t1", replyTo: { ...replyTo, id: "m2", extra: "dropped" } },
        { threadId: "a/b", replyTo },
        { threadId: null, replyTo: { id: "", name: "x", snippet: "y" } },
        { threadId: null, replyTo: { id: "m3", name: "x", snippet: "y".repeat(501) } },
        "nonsense",
      ],
    });
    expect(f.openInMain).toHaveBeenCalledWith({ channelId: "c1", route: "#/c/c1", replies: [{ threadId: null, replyTo }, { threadId: "t1", replyTo: { ...replyTo, id: "m2" } }] });
  });

  it("pops a chat out from the main window, and closes on the page's Close", async () => {
    const f = fixture();
    expect(await f.handlers.get("chat-window:open")!({ sender: f.mainContents }, "c3")).toBe(true);
    expect(f.windows[0].loadURL).toHaveBeenCalledWith("http://hub/?compact=1#/c/c3");
    f.listeners.get("chat-window:close")!(f.from(f.windows[0]));
    expect(f.cw.count()).toBe(0);
  });

  it("sends links elsewhere to the browser, and opens nothing without a hub", () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    const handler = f.windows[0].webContents.setWindowOpenHandler.mock.calls[0][0];
    expect(handler({ url: "https://example.com/" })).toEqual({ action: "deny" });
    expect(f.openExternal).toHaveBeenCalledWith("https://example.com/");
    const nav = { preventDefault: vi.fn() };
    f.windows[0].webContents.emit("will-navigate", nav, "file:///etc/passwd");
    expect(nav.preventDefault).toHaveBeenCalled();
    f.setOrigin(null);
    expect(f.cw.open(f.req({ channelId: "c9" }))).toBeNull();
  });

  it("closes them all when Bubble AI switches servers", () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    f.cw.open(f.req({ channelId: "c2" }));
    f.cw.closeAll();
    expect(f.windows.every((w) => w.isDestroyed())).toBe(true);
    expect(f.cw.count()).toBe(0);
  });
});

describe("a pop-out whose hub page won't load", () => {
  const png = { name: "shot.png", type: "image/png", data: Buffer.from([1]) };
  const fail = (w: any, code = -105, isMain = true, url = "http://hub/?compact=1#/c/c1") => w.webContents.emit("did-fail-load", {}, code, "ERR", url, isMain);
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("shows the app's own page for a main-frame failure, not for an abort or a subframe", () => {
    const f = fixture({ platform: "win32" });
    f.cw.open(f.req({ channelId: "c1" }));
    const w = f.windows[0];
    fail(w, -3);
    fail(w, -105, false);
    expect(w.loadFile).not.toHaveBeenCalled();
    fail(w, -105);
    expect(w.loadFile).toHaveBeenCalledWith("/app/offline.html", { query: { why: "unreachable" } });
    fail(w, -105);
    expect(w.loadFile).toHaveBeenCalledOnce();
  });

  it("shows it when loadURL rejects too, but not for an aborted load", async () => {
    const aborted = fixture({ reject: [Object.assign(new Error("x"), { errno: -3, code: "ERR_ABORTED" })] });
    aborted.cw.open(aborted.req({ channelId: "c1" }));
    await flush();
    expect(aborted.windows[0].loadFile).not.toHaveBeenCalled();
    const offline = fixture({ reject: [Object.assign(new Error("x"), { errno: -106 })] });
    offline.cw.open(offline.req({ channelId: "c1" }));
    await flush();
    expect(offline.windows[0].loadFile).toHaveBeenCalledWith("/app/offline.html", { query: { why: "offline" } });
  });

  it("retries from the error page and still hands the request, files and all, to the page that loads", async () => {
    const f = fixture();
    f.cw.open(f.req({ agentId: "a1", files: [png] }));
    const w = f.windows[0];
    fail(w);
    expect(w.loadURL).toHaveBeenCalledTimes(1);
    f.listeners.get("chat-window:retry")!(f.from(w));
    expect(w.loadURL).toHaveBeenCalledTimes(2);
    expect(w.loadURL).toHaveBeenLastCalledWith("http://hub/?compact=1#/");
    w.webContents.emit("did-finish-load");
    expect((await f.handlers.get("chat-window:take")!(f.from(w))).request.files).toEqual([png]);
  });

  it("ignores retry and close from the hub page, a subframe, or another window", () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    f.cw.open(f.req({ channelId: "c2" }));
    const [a, b] = f.windows;
    fail(a);
    const retry = f.listeners.get("chat-window:retry")!;
    const close = f.listeners.get("chat-window:offline-close")!;
    a.loadURL.mockClear();
    const page = a.webContents.mainFrame.url;
    retry({ sender: a.webContents, senderFrame: { url: page } }); // not the main frame
    retry({ sender: f.mainContents, senderFrame: {} });
    retry(f.from(b)); // b is on the hub page
    close(f.from(b));
    a.webContents.mainFrame.url = "http://hub/";
    retry(f.from(a));
    close(f.from(a));
    a.webContents.mainFrame.url = "file:///app/other.html";
    retry(f.from(a));
    expect(a.loadURL).not.toHaveBeenCalled();
    expect(a.isDestroyed()).toBe(false);
    expect(b.isDestroyed()).toBe(false);
    a.webContents.mainFrame.url = pathToFileURL("/app/offline.html").href + "?why=unreachable";
    close(f.from(a));
    expect(a.isDestroyed()).toBe(true);
  });

  it("gives the error page none of the hub page's calls", async () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1", files: [png] }));
    const w = f.windows[0];
    fail(w);
    expect(f.cw.fromWindow(f.from(w))).toBe(false);
    expect(await f.handlers.get("chat-window:take")!(f.from(w))).toBeNull();
    expect(await f.handlers.get("chat-window:pin")!(f.from(w), true)).toBeNull();
    f.listeners.get("chat-window:expand")!(f.from(w), "#/c/c1");
    f.listeners.get("chat-window:close")!(f.from(w));
    f.listeners.get("chat-window:identify")!(f.from(w), { channelId: "x", agentId: "y" });
    expect(f.openInMain).not.toHaveBeenCalled();
    expect(w.isDestroyed()).toBe(false);
    expect(f.cw.find({ channelId: "x", agentId: null })).toBeNull();
  });

  it("retries when the agent is picked again, and keeps every file", async () => {
    const f = fixture();
    f.cw.open(f.req({ agentId: "a1", files: [png] }));
    const w = f.windows[0];
    fail(w);
    f.cw.open(f.req({ agentId: "a1", files: [png] }));
    expect(f.windows).toHaveLength(1);
    expect(w.loadURL).toHaveBeenCalledTimes(2);
    expect(w.webContents.send).not.toHaveBeenCalled();
    w.webContents.emit("did-finish-load");
    expect((await f.handlers.get("chat-window:take")!(f.from(w))).request.files).toHaveLength(2);
  });

  it("keeps what a never-loaded window held for the next open of that agent, and not forever", async () => {
    const f = fixture();
    f.cw.open(f.req({ agentId: "a1", files: [png] }));
    fail(f.windows[0]);
    f.windows[0].close();
    f.cw.open(f.req({ agentId: "a1", files: [png] }));
    const w = f.windows[1];
    expect((await f.handlers.get("chat-window:take")!(f.from(w))).request.files).toHaveLength(2);
    // used up
    w.webContents.emit("did-finish-load");
    w.close();
    f.cw.open(f.req({ agentId: "a1" }));
    expect((await f.handlers.get("chat-window:take")!(f.from(f.windows[2]))).request.files).toHaveLength(0);
    // a page that took what it held lets it go, and switching servers drops everything
    const g = fixture();
    g.cw.open(g.req({ agentId: "a2", files: [png] }));
    await g.handlers.get("chat-window:take")!(g.from(g.windows[0]));
    g.windows[0].close();
    g.cw.open(g.req({ agentId: "a2" }));
    expect((await g.handlers.get("chat-window:take")!(g.from(g.windows[1]))).request.files).toHaveLength(0);
    const h = fixture();
    h.cw.open(h.req({ agentId: "a3", files: [png] }));
    h.cw.closeAll();
    h.cw.open(h.req({ agentId: "a3" }));
    expect((await h.handlers.get("chat-window:take")!(h.from(h.windows[1]))).request.files).toHaveLength(0);
  });

  it("keeps what a loaded page never took (its workspace failed to load) for the next open", async () => {
    const f = fixture();
    f.cw.open(f.req({ agentId: "a1", files: [png], call: true }));
    const w = f.windows[0];
    w.webContents.emit("did-finish-load"); // the hub's page is up, but its workspace never loads, so nothing is taken
    w.close();
    f.cw.open(f.req({ agentId: "a1" }));
    expect((await f.handlers.get("chat-window:take")!(f.from(f.windows[1]))).request).toMatchObject({ agentId: "a1", call: true, files: [png] });
  });

  it("keeps a pending call when files are dropped on the same agent before the page takes it", async () => {
    const f = fixture();
    f.cw.open(f.req({ agentId: "a1", call: true }));
    const w = f.windows[0];
    fail(w);
    f.cw.open(f.req({ agentId: "a1", files: [png] }));
    w.webContents.emit("did-finish-load");
    expect((await f.handlers.get("chat-window:take")!(f.from(w))).request).toMatchObject({ agentId: "a1", call: true, files: [png] });
    // and one that is already up gets both too
    const g = fixture();
    g.cw.open(g.req({ agentId: "a2", call: true }));
    g.cw.open(g.req({ agentId: "a2", files: [png] }));
    expect(g.windows[0].webContents.send).toHaveBeenCalledWith("chat-window:pending");
    expect((await g.handlers.get("chat-window:take")!(g.from(g.windows[0]))).request).toMatchObject({ call: true, files: [png] });
  });
});

describe("the chat an address is in", () => {
  it("is the decoded chat id of a chat address, else null", () => {
    expect(routeChat("#/c/c1")).toBe("c1");
    expect(routeChat("#/c/a%20b/t/t1")).toBe("a b");
    expect(routeChat("#/settings")).toBeNull();
    expect(routeChat("#/c/%E0%A4%A")).toBeNull();
    expect(routeChat(42)).toBeNull();
  });
});

describe("things pointed at, for a small chat", () => {
  const pick = (n: number) => ({ pick: { id: `p${n}`, n }, image: Buffer.from([n]) });
  const take = async (f: ReturnType<typeof fixture>, w: any) => (await f.handlers.get("chat-window:take")!(f.from(w))).request;

  it("wake an open window and join what it hasn't taken yet", async () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1", picks: [pick(1)] }));
    const w = f.windows[0];
    f.cw.open(f.req({ channelId: "c1", picks: [pick(2)], files: [{ name: "a", type: "text/plain", data: Buffer.from("a") }] }));
    expect(w.webContents.send).toHaveBeenCalledWith("chat-window:pending");
    expect((await take(f, w)).picks).toEqual([pick(1), pick(2)]);
    expect(await take(f, w)).toBeNull();
  });

  it("never pile up past what a message carries", async () => {
    const f = fixture();
    f.cw.open(f.req({ agentId: "a1", picks: Array.from({ length: 9 }, (_, i) => pick(i + 1)) }));
    f.cw.open(f.req({ agentId: "a1", picks: Array.from({ length: 9 }, (_, i) => pick(i + 10)) }));
    expect((await take(f, f.windows[0])).picks).toHaveLength(12);
  });

  it("wait for the next open when their window closed before taking them", async () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1", picks: [pick(1)] }));
    f.windows[0].close();
    f.cw.open(f.req({ channelId: "c1" }));
    expect((await take(f, f.windows[1])).picks).toEqual([pick(1)]);
  });

  it("go back to the window that asked, where it is, whatever chat it's keyed by", async () => {
    const f = fixture();
    f.cw.open(f.req({ agentId: "a1" }));
    f.cw.open(f.req({ channelId: "c2" }));
    const [one, two] = f.windows;
    await take(f, one);
    const place = one.getBounds();
    f.cw.open(f.req({ picks: [pick(1)] }), { into: one });
    expect(f.windows).toHaveLength(2);
    expect(one.getBounds()).toEqual(place);
    expect((await take(f, one)).picks).toEqual([pick(1)]);
    expect((await take(f, two)).picks).toBeUndefined();
    // and it's gone: as any other request
    one.close();
    f.cw.open(f.req({ channelId: "c3", picks: [pick(2)] }), { into: one });
    expect(f.windows).toHaveLength(3);
  });

  it("names the small chat a call came from, and lists them all", () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    f.cw.open(f.req({ channelId: "c2" }));
    const [w] = f.windows;
    expect(f.cw.windowOf(f.from(w))).toBe(w);
    expect(f.cw.windowOf({ sender: w.webContents, senderFrame: { url: "http://hub/" } })).toBeNull();
    expect(f.cw.windows()).toEqual(f.windows);
    w.close();
    expect(f.cw.windows()).toEqual([f.windows[1]]);
  });
});

describe("a message box beside what was pointed at", () => {
  const pick = (n: number) => ({ pick: { id: `p${n}`, n }, image: Buffer.from([n]) });
  const NEAR = { x: 700, y: 200, width: 100, height: 40 };
  /** A box as Point and Chat opens it: beside the last pick, quietly, heard from once it's up. */
  function opened(f: ReturnType<typeof fixture>, request: Record<string, any> = {}, opts: Record<string, any> = {}) {
    const onReady = vi.fn();
    const entry = f.cw.open(f.req({ agentId: "a1", picks: [pick(1)], ...request }), { near: NEAR, pin: true, box: true, quiet: true, onReady, ...opts });
    return { entry, w: f.windows.at(-1)!, onReady };
  }
  const fit = (f: ReturnType<typeof fixture>, w: any, height: any) => f.listeners.get("chat-window:fit")!(f.from(w), height);
  const take = async (f: ReturnType<typeof fixture>, w: any) => (await f.handlers.get("chat-window:take")!(f.from(w))).request;

  it("opens see-through and as wide as the box, and stays hidden until its page says how tall it is", async () => {
    const f = fixture();
    const { w, onReady } = opened(f);
    expect(w.options).toMatchObject({ width: 440, type: "panel", frame: false, transparent: true, backgroundColor: "#00000000", resizable: false, alwaysOnTop: true, show: false });
    expect(w.options.minWidth).toBeUndefined();
    expect(w.loadURL).toHaveBeenCalledWith("http://hub/?compact=1&box=1#/");
    w.emit("ready-to-show");
    await take(f, w);
    expect(w.showInactive).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();
    fit(f, w, 180);
    // 12 px under the pick, ending where it ends
    expect(w.getBounds()).toEqual({ x: 360, y: 252, width: 440, height: 180 });
    expect(w.showInactive).toHaveBeenCalled();
    expect(onReady).toHaveBeenCalledWith(w, { box: true });
    expect(w.focus).not.toHaveBeenCalled();
    // it grows downward from there, and never again takes the keys on its own
    fit(f, w, 300);
    expect(w.getBounds()).toEqual({ x: 360, y: 252, width: 440, height: 300 });
    expect(onReady).toHaveBeenCalledOnce();
    expect(w.focus).not.toHaveBeenCalled();
  });

  it("takes the keyboard itself when nobody is waiting for it", () => {
    const f = fixture();
    const { w } = opened(f, {}, { onReady: null, quiet: false });
    fit(f, w, 100);
    expect(w.focus).toHaveBeenCalledOnce();
  });

  it("leaves the keyboard where it is when it's to be quiet, though nobody is waiting: someone may be typing there", () => {
    const f = fixture();
    const { w } = opened(f, {}, { onReady: null, quiet: true });
    fit(f, w, 100);
    fit(f, w, 200);
    expect(w.showInactive).toHaveBeenCalledOnce();
    expect(w.focus).not.toHaveBeenCalled();
  });

  it("goes above the pick when there's no room below, growing upward, always on the screen", () => {
    const f = fixture();
    const { w } = opened(f, {}, { near: { x: 20, y: 800, width: 100, height: 40 } });
    fit(f, w, 200);
    expect(w.getBounds()).toEqual({ x: 12, y: 588, width: 440, height: 200 });
    fit(f, w, 320);
    expect(w.getBounds()).toEqual({ x: 12, y: 468, width: 440, height: 320 });
    // heights are sane, and only numbers count
    fit(f, w, 4000);
    expect(w.getBounds().height).toBe(520);
    fit(f, w, 1);
    expect(w.getBounds().height).toBe(44);
    fit(f, w, "300");
    fit(f, w, NaN);
    expect(w.getBounds().height).toBe(44);
    // only from its own page
    f.listeners.get("chat-window:fit")!({ sender: w.webContents, senderFrame: { url: "http://hub/" } }, 300);
    f.listeners.get("chat-window:fit")!({ sender: {} }, 300);
    expect(w.getBounds().height).toBe(44);
  });

  it("becomes the small chat when its page never says how tall it is", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      const { w, onReady } = opened(f);
      f.cw.open(f.req({ agentId: "a1", text: "and" }), { into: w, quiet: true });
      vi.advanceTimersByTime(FIT_WAIT);
      expect(w.destroyed).toBe(true);
      const chat = f.windows[1];
      expect(chat.options).toMatchObject({ ...SIZE, minWidth: MIN.width });
      expect(chat.options.transparent).toBeUndefined();
      expect(chat.loadURL).toHaveBeenCalledWith("http://hub/?compact=1#/");
      expect(f.boxClosed).not.toHaveBeenCalled();
      chat.emit("ready-to-show");
      expect(chat.showInactive).toHaveBeenCalled();
      expect(chat.focus).not.toHaveBeenCalled();
      // everything the box was given goes to the chat, and whoever waited hears it has it
      expect(await take(f, chat)).toMatchObject({ picks: [pick(1)], text: "and" });
      await vi.advanceTimersByTimeAsync(0);
      expect(onReady).toHaveBeenCalledWith(chat, { box: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("becomes the small chat, not the error page, when its page can't load", () => {
    const f = fixture();
    const { w } = opened(f);
    w.webContents.emit("did-fail-load", {}, -106, "", "http://hub/?compact=1&box=1#/", true);
    expect(w.destroyed).toBe(true);
    expect(w.loadFile).not.toHaveBeenCalled();
    expect(f.windows[1].loadURL).toHaveBeenCalledWith("http://hub/?compact=1#/");
  });

  it("becomes the small chat near the same place once the message is sent, remembered as usual", () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      const { w } = opened(f);
      fit(f, w, 100);
      // a box's size and place are never kept
      w.emit("move");
      vi.advanceTimersByTime(SAVE_AFTER);
      expect(f.save).not.toHaveBeenCalled();
      f.listeners.get("chat-window:unbox")!(f.from(w));
      expect(w.setResizable).toHaveBeenCalledWith(true);
      expect(w.setMinimumSize).toHaveBeenCalledWith(MIN.width, MIN.height);
      expect(w.setBackgroundColor).toHaveBeenCalledWith("#ffffff");
      expect(w.getBounds()).toEqual({ x: 440, y: 252, ...SIZE });
      expect(f.boxClosed).toHaveBeenCalledWith(w);
      expect(f.cw.isBox(w)).toBe(false);
      expect(f.config.chatWindows?.["agent:a1"] ?? f.save.mock.calls.length).toBeTruthy();
      // and closing it is closing a chat
      w.close();
      expect(f.boxClosed).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops what it held when closed, and says so", async () => {
    const f = fixture();
    const { w } = opened(f);
    expect(f.cw.isBox(w)).toBe(true);
    w.close();
    expect(f.boxClosed).toHaveBeenCalledWith(w);
    f.cw.open(f.req({ agentId: "a1" }));
    expect((await take(f, f.windows[1])).picks).toBeUndefined();
  });

  describe("whose page crashes", () => {
    const crash = (w: any, reason = "oom") => w.webContents.emit("render-process-gone", {}, { reason });

    it("shows the page with Retry and Close, and loads again when it's chosen", () => {
      const f = fixture();
      f.cw.open(f.req({ agentId: "a1" }));
      const w = f.windows[0];
      crash(w, "clean-exit");
      expect(w.loadFile).not.toHaveBeenCalled();
      crash(w);
      expect(w.loadFile).toHaveBeenCalledWith("/app/offline.html", { query: { why: "unreachable" } });
      expect(w.loadURL).toHaveBeenCalledOnce();
      f.cw.open(f.req({ agentId: "a1" }));
      expect(w.loadURL).toHaveBeenCalledTimes(2);
      expect(f.windows).toHaveLength(1);
    });

    it("comes back into sight when it was put away while sending", () => {
      const f = fixture();
      f.cw.open(f.req({ agentId: "a1" }));
      const w = f.windows[0];
      f.listeners.get("chat-window:busy")!(f.from(w), true);
      w.close();
      w.showInactive.mockClear();
      crash(w);
      expect(w.showInactive).toHaveBeenCalled();
      w.close();
      expect(w.destroyed).toBe(true);
    });

    it("a message box becomes the small chat, with what it was given, and pointing beside it ends", async () => {
      const f = fixture();
      const { w } = opened(f);
      await take(f, w);
      fit(f, w, 180);
      crash(w);
      expect(w.destroyed).toBe(true);
      expect(f.boxClosed).toHaveBeenCalledWith(w);
      const chat = f.windows[1];
      expect(chat.options).toMatchObject({ ...SIZE, minWidth: MIN.width });
      expect(await take(f, chat)).toMatchObject({ picks: [pick(1)] });
    });
  });

  describe("closed while a message is on its way", () => {
    const busy = (f: ReturnType<typeof fixture>, w: any, on: any, failed?: any) => f.listeners.get("chat-window:busy")!(f.from(w), on, failed);
    // Escape and the x, the bubble, Command-W and pointing called off
    const ways: [string, (f: ReturnType<typeof fixture>, w: any) => void][] = [
      ["its page", (f, w) => f.listeners.get("chat-window:close")!(f.from(w))],
      ["the bubble", (f, w) => { w.isFocused.mockReturnValue(true); f.cw.toggle(f.req({ agentId: "a1" })); w.isFocused.mockReturnValue(false); }],
      ["the window itself", (_f, w) => w.close()],
    ];
    it.each(ways)("by %s: only out of sight until it has gone", (_name, close) => {
      const f = fixture();
      f.cw.open(f.req({ agentId: "a1" }));
      const w = f.windows[0];
      busy(f, w, true);
      close(f, w);
      expect(w.destroyed).toBe(false);
      expect(w.hide).toHaveBeenCalledOnce();
      busy(f, w, false, false);
      expect(w.destroyed).toBe(true);
    });

    it("comes back when it didn't go, with its error", () => {
      const f = fixture();
      f.cw.open(f.req({ agentId: "a1" }));
      const w = f.windows[0];
      busy(f, w, true);
      w.close();
      w.showInactive.mockClear();
      busy(f, w, false, true);
      expect(w.destroyed).toBe(false);
      expect(w.showInactive).toHaveBeenCalled();
      // nothing on its way now: closed is closed
      w.close();
      expect(w.destroyed).toBe(true);
    });

    it("stays when it's opened again meanwhile, and comes back when it takes too long", () => {
      vi.useFakeTimers();
      try {
        const f = fixture();
        f.cw.open(f.req({ agentId: "a1" }));
        const w = f.windows[0];
        busy(f, w, true);
        w.close();
        expect(f.cw.open(f.req({ agentId: "a1" })).win).toBe(w);
        busy(f, w, false, false);
        expect(w.destroyed).toBe(false);
        busy(f, w, true);
        w.close();
        w.showInactive.mockClear();
        vi.advanceTimersByTime(LEAVE_WAIT);
        expect(w.showInactive).toHaveBeenCalled();
        w.close();
        expect(w.destroyed).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("a message box: pointing hears it's closed at once, and it never turns into the small chat", async () => {
      const f = fixture();
      const { w } = opened(f);
      await take(f, w);
      fit(f, w, 180);
      busy(f, w, true);
      w.close();
      expect(f.boxClosed).toHaveBeenCalledWith(w);
      f.listeners.get("chat-window:unbox")!(f.from(w));
      expect(w.getBounds().width).toBe(440);
      busy(f, w, false, false);
      expect(w.destroyed).toBe(true);
    });

    it("a page that would stay for a file can't call off quitting, or a change of server, halfway", () => {
      let quitting = false;
      const f = fixture({ quitting: () => quitting });
      f.cw.open(f.req({ agentId: "a1" }));
      const w = f.windows[0];
      // (in Electron, preventing this lets the window close after all)
      const goes = () => {
        const e = { preventDefault: vi.fn() };
        w.webContents.emit("will-prevent-unload", e);
        return e.preventDefault.mock.calls.length > 0;
      };
      expect(goes()).toBe(false);
      quitting = true;
      expect(goes()).toBe(true);
      quitting = false;
      w.close = vi.fn();
      f.cw.closeAll();
      expect(goes()).toBe(true);
    });

    it("another server and quitting close it at once, and only its own page says it's busy", () => {
      const f = fixture();
      f.cw.open(f.req({ agentId: "a1" }));
      busy(f, f.windows[0], true);
      f.cw.closeAll();
      expect(f.windows[0].destroyed).toBe(true);
      const g = fixture({ quitting: () => true });
      g.cw.open(g.req({ agentId: "a1" }));
      busy(g, g.windows[0], true);
      g.windows[0].close();
      expect(g.windows[0].destroyed).toBe(true);
      const e = fixture();
      e.cw.open(e.req({ agentId: "a1" }));
      const w = e.windows[0];
      e.listeners.get("chat-window:busy")!({ sender: w.webContents, senderFrame: { url: "http://hub/" } }, true);
      busy(e, w, "yes");
      w.close();
      expect(w.destroyed).toBe(true);
    });
  });

  it("joins words typed while pointing to what a chat hasn't taken, and keeps their message box", () => {
    expect(mergeRequests({ picks: [pick(1)], threadId: "t1", text: "he" }, { threadId: "t1", text: "llo", follows: true })).toEqual(expect.objectContaining({ threadId: "t1", text: "hello", picks: [pick(1)] }));
    // words of their own get a space; the mark is about words the page has already
    expect(mergeRequests({ text: "Look at" }, { text: "this" }).text).toBe("Look at this");
    expect(mergeRequests({ text: "he" }, { text: "llo", follows: true })).not.toHaveProperty("follows");
    expect(mergeRequests({ text: "mpa", follows: true }, { text: "re", follows: true })).toMatchObject({ text: "mpare", follows: true });
    expect(mergeRequests({ picks: [pick(1)] }, { text: "mpare", follows: true })).toMatchObject({ text: "mpare", follows: true });
    expect(mergeRequests({ text: "a", threadId: "t1" }, { picks: [pick(2)] })).not.toHaveProperty("threadId");
    expect(mergeRequests({ picks: [pick(1)], threadId: "t1" }, { call: true, files: [] })).toMatchObject({ threadId: "t1", call: true });
    expect(mergeRequests({ handed: [{ threadId: null, picks: [pick(1)] }] }, { handed: [{ threadId: "new", picks: [pick(2)] }] }).handed).toHaveLength(2);
    expect(mergeRequests({ text: "x".repeat(1999) }, { text: "yy" }).text).toHaveLength(2000);
    const file = (id: string) => ({ id, name: `${id}.pdf`, size: 1 });
    expect(mergeRequests({ asked: [file("a")], threadId: "t1" }, { asked: [file("b")] })).toMatchObject({ asked: [file("a"), file("b")] });
  });

  it("wakes an open chat for typed words, and says when it has them, without taking the keys", async () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    const [w] = f.windows;
    await take(f, w);
    w.showInactive.mockClear();
    w.focus.mockClear();
    const onReady = vi.fn();
    f.cw.open(f.req({ channelId: "c1", text: "hi" }), { quiet: true, onReady });
    expect(w.webContents.send).toHaveBeenCalledWith("chat-window:pending");
    expect(w.showInactive).toHaveBeenCalled();
    expect(w.focus).not.toHaveBeenCalled();
    expect((await take(f, w)).text).toBe("hi");
    // after the page has its answer, so more sent then can't arrive first
    expect(onReady).not.toHaveBeenCalled();
    await new Promise((r) => setImmediate(r));
    expect(onReady).toHaveBeenCalledWith(w, { box: false });
    // and with nothing new to take, it's still asked, so whoever waits hears
    const again = vi.fn();
    f.cw.open(f.req({ channelId: "c1" }), { quiet: true, onReady: again });
    expect(w.webContents.send).toHaveBeenCalledTimes(2);
    await take(f, w);
    await new Promise((r) => setImmediate(r));
    expect(again).toHaveBeenCalledOnce();
  });

  it("answers whether a real click or key just happened in it, once", () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    const [w] = f.windows;
    const touched = () => f.cw.touched(f.from(w));
    expect(touched()).toBe(false);
    w.webContents.emit("input-event", {}, { type: "mouseMove" });
    expect(touched()).toBe(false);
    w.webContents.emit("input-event", {}, { type: "mouseDown" });
    expect(touched()).toBe(true);
    expect(touched()).toBe(false);
    w.webContents.emit("before-input-event", {}, { type: "keyDown" });
    expect(f.cw.touched({ sender: w.webContents, senderFrame: { url: "http://elsewhere/" } })).toBe(false);
    expect(touched()).toBe(true);
    vi.useFakeTimers();
    try {
      w.webContents.emit("input-event", {}, { type: "keyDown" });
      vi.advanceTimersByTime(5001);
      expect(touched()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands the main window what each of its message boxes held of the screen, checked", async () => {
    const f = fixture();
    f.cw.open(f.req({ channelId: "c1" }));
    const good = { pick: { id: "p1", n: 1 }, image: new Uint8Array([1]) };
    const handoff = { replies: [], picks: [{ threadId: null, picks: [good] }, { threadId: "new", picks: [good, { pick: "nope" }] }, { threadId: "../x", picks: [good] }, { threadId: "t1", picks: [] }, 7] };
    f.listeners.get("chat-window:expand")!(f.from(f.windows[0]), "#/c/c1", handoff);
    expect(f.openInMain).toHaveBeenCalledWith({ channelId: "c1", route: "#/c/c1", handed: [{ threadId: null, picks: [good] }, { threadId: "new", picks: [good] }] });
    // the words and files that were with them, checked too
    const files = [{ id: "f1", name: "a.txt", size: 3 }, { id: "../x", name: "b" }, { id: "f2" }];
    expect(handoffPicks({ picks: [{ threadId: null, picks: [good], text: "x".repeat(3000), files }] })).toEqual([{ threadId: null, picks: [good], text: "x".repeat(3000), files: [files[0]] }]);
    expect(handoffPicks({ picks: [{ threadId: null, picks: [good], text: 7, files: "f1" }] })).toEqual([{ threadId: null, picks: [good] }]);
    // Pop out sends them the other way
    const popped = fixture();
    expect(popped.handlers.get("chat-window:open")!({ sender: popped.mainContents }, "c1", "#/c/c1", { picks: [{ threadId: null, picks: [good], text: "What's 1?" }] })).toBe(true);
    expect((await popped.handlers.get("chat-window:take")!(popped.from(popped.windows[0]))).request.handed).toEqual([{ threadId: null, picks: [good], text: "What's 1?" }]);
    // files Ask Bubble was chosen for go along by name, with or without something pointed at
    const waits = { id: "a1", name: "x.pdf", size: 3 };
    expect(handoffPicks({ picks: [{ threadId: null, picks: [], asked: [{ ...waits, path: "/x.pdf" }, { id: "../x" }] }] })).toEqual([{ threadId: null, picks: [], asked: [waits] }]);
    expect(handoffPicks(null)).toEqual([]);
    expect(handoffPicks({ picks: "x" })).toEqual([]);
  });
});
