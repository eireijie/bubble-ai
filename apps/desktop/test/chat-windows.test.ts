import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";

const { SIZE, MIN, SAVE_AFTER, clampToArea, besideRect, requestKeys, routeChat, createChatWindows } = createRequire(import.meta.url)("../src/chat-windows.cjs");

const AREA = { x: 0, y: 25, width: 1440, height: 875 };

function fixture(over: Record<string, any> = {}) {
  const handlers = new Map<string, (...args: any[]) => any>();
  const listeners = new Map<string, (...args: any[]) => any>();
  const ipcMain = { handle: (n: string, fn: any) => handlers.set(n, fn), on: (n: string, fn: any) => listeners.set(n, fn) };
  const windows: Win[] = [];
  class Win extends EventEmitter {
    destroyed = false;
    bounds: any;
    webContents = Object.assign(new EventEmitter(), { mainFrame: { url: "http://hub/?compact=1#/" }, send: vi.fn(), setWindowOpenHandler: vi.fn() });
    loadURL = vi.fn(async (url: string) => { if (over.reject?.length) throw over.reject.shift(); this.webContents.mainFrame.url = url; });
    loadFile = vi.fn(async (file: string, opts?: any) => { this.webContents.mainFrame.url = pathToFileURL(file).href + (opts?.query ? "?" + new URLSearchParams(opts.query) : ""); });
    setAlwaysOnTop = vi.fn();
    setMenuBarVisibility = vi.fn();
    show = vi.fn();
    focus = vi.fn();
    restore = vi.fn();
    isMinimized = vi.fn(() => false);
    isFullScreen = () => false;
    constructor(public options: any) { super(); this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }; windows.push(this); }
    isDestroyed() { return this.destroyed; }
    getBounds() { return { ...this.bounds }; }
    setBounds(b: any) { this.bounds = { ...b }; }
    close() { this.destroyed = true; this.emit("closed"); }
  }
  const config: Record<string, any> = over.config ?? {};
  const save = vi.fn();
  const openInMain = vi.fn();
  const openExternal = vi.fn();
  let origin: string | null = "http://hub";
  const screen = {
    getCursorScreenPoint: () => ({ x: 700, y: 400 }),
    getDisplayNearestPoint: () => ({ workArea: AREA }),
    getDisplayMatching: () => ({ workArea: AREA }),
  };
  const mainContents = new EventEmitter();
  const cw = createChatWindows({
    BrowserWindow: Win, screen, ipcMain, preload: "/preload.cjs", platform: over.platform ?? "darwin", config, save,
    offlinePage: "/app/offline.html", origin: () => origin, fromMain: (e: any) => e.sender === mainContents, openInMain, openExternal,
  });
  const from = (w: Win) => ({ sender: w.webContents, senderFrame: w.webContents.mainFrame });
  const req = (r: Record<string, any>) => ({ agentId: null, channelId: null, call: false, files: [], ...r });
  return { cw, windows, handlers, listeners, config, save, openInMain, openExternal, from, req, mainContents, setOrigin: (o: string | null) => { origin = o; } };
}

describe("placing a small chat window", () => {
  it("keeps it on the screen, never smaller than it can be used", () => {
    expect(clampToArea({ x: 5000, y: -400, width: 420, height: 620 }, AREA)).toEqual({ x: 1020, y: 25, width: 420, height: 620 });
    expect(clampToArea({ x: 10, y: 30, width: 100, height: 100 }, AREA)).toMatchObject({ width: MIN.width, height: MIN.height });
    expect(clampToArea({ x: 0, y: 0, width: 3000, height: 3000 }, AREA)).toEqual({ x: 0, y: 25, width: 1440, height: 875 });
  });

  it("goes beside what it's about: right, else left, else over it", () => {
    expect(besideRect({ x: 100, y: 200, width: 300, height: 200 }, SIZE, AREA)).toEqual({ x: 412, y: 200, width: 420, height: 620 });
    expect(besideRect({ x: 900, y: 100, width: 500, height: 300 }, SIZE, AREA)).toEqual({ x: 468, y: 100, width: 420, height: 620 });
    // a region filling the screen: over its top-right corner
    const full = besideRect({ x: 0, y: 25, width: 1440, height: 875 }, SIZE, AREA);
    expect(full.x + full.width).toBeLessThanOrEqual(1440);
    expect(full.y + full.height).toBeLessThanOrEqual(900);
  });

  it("finds a request by its chat and by its agent", () => {
    expect(requestKeys({ channelId: "c1", agentId: "a1" })).toEqual(["chat:c1", "agent:a1"]);
    expect(requestKeys({ channelId: null, agentId: null })).toEqual([]);
  });
});

describe("small single-chat windows", () => {
  it("opens the hub's compact page at about 420 × 620, sandboxed, with the platform's chrome", () => {
    const mac = fixture();
    mac.cw.open(mac.req({ channelId: "c1" }));
    const w = mac.windows[0];
    expect(w.options).toMatchObject({ width: 420, height: 620, minWidth: 340, minHeight: 460, titleBarStyle: "hiddenInset", alwaysOnTop: false, webPreferences: { preload: "/preload.cjs", contextIsolation: true, sandbox: true } });
    expect(w.loadURL).toHaveBeenCalledWith("http://hub/?compact=1#/c/c1");
    const pc = fixture({ platform: "win32" });
    pc.cw.open(pc.req({ agentId: "a1" }));
    expect(pc.windows[0].options).toMatchObject({ frame: false });
    expect(pc.windows[0].options.titleBarStyle).toBeUndefined();
    expect(pc.windows[0].loadURL).toHaveBeenCalledWith("http://hub/?compact=1#/");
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
    expect(w.loadFile).toHaveBeenCalledWith("/app/offline.html", { query: { why: "unreachable", mac: "0" } });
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
    expect(offline.windows[0].loadFile).toHaveBeenCalledWith("/app/offline.html", { query: { why: "offline", mac: "1" } });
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
