import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { normalizeRect, clampRect, selectionRect, cropRect, toScreen, displayWindows, windowAt, sourceFor, screenAccess, createPointAndChat } = require("../src/point-and-chat.cjs");
const { besideRect } = require("../src/chat-windows.cjs");
const { windowBounds, parseWmctrl, cleanBounds } = require("../src/window-bounds.cjs");

const DISPLAY = { id: 2, bounds: { x: 1440, y: 0, width: 1280, height: 800 }, workArea: { x: 1440, y: 25, width: 1280, height: 775 }, size: { width: 1280, height: 800 }, scaleFactor: 2 };

function fixture(over: Record<string, any> = {}) {
  const handlers = new Map<string, (...args: any[]) => any>();
  const listeners = new Map<string, (...args: any[]) => any>();
  const windows: Win[] = [];
  class Win extends EventEmitter {
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() });
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    setBounds = vi.fn();
    setMenuBarVisibility = vi.fn();
    loadFile = vi.fn(async () => {});
    show = vi.fn();
    focus = vi.fn();
    constructor(public options: any) { super(); windows.push(this); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit("closed"); }
  }
  const cropped: any[] = [];
  const image: any = {
    isEmpty: () => !!over.empty,
    getSize: () => ({ width: 2560, height: 1600 }),
    toJPEG: () => Buffer.from("jpeg"),
    crop: (r: any) => { cropped.push(r); return { toPNG: () => Buffer.from("png") }; },
  };
  let status = over.status ?? "granted";
  const desktopCapturer = { getSources: vi.fn(async () => (over.noSources ? [] : over.sources ?? [{ display_id: "1", thumbnail: image }, { display_id: "2", thumbnail: image }])) };
  const systemPreferences = { getMediaAccessStatus: vi.fn(() => status) };
  const dialog = { showMessageBox: vi.fn(async () => ({ response: over.response ?? 1 })) };
  const shell = { openExternal: vi.fn(async () => {}) };
  const onCapture = vi.fn();
  const activate = vi.fn();
  const options = {
    BrowserWindow: Win,
    screen: { getCursorScreenPoint: () => ({ x: 1500, y: 100 }), getDisplayNearestPoint: () => DISPLAY, getAllDisplays: () => Array.from({ length: over.displayCount ?? 2 }, () => DISPLAY) },
    desktopCapturer, systemPreferences, dialog, shell,
    ipcMain: { handle: (n: string, fn: any) => handlers.set(n, fn), on: (n: string, fn: any) => listeners.set(n, fn) },
    platform: over.platform ?? "darwin", preload: "/preload.cjs", page: "/point-and-chat.html",
    windowBounds: async () => ({ windows: [{ x: 1500, y: 50, width: 600, height: 400 }], ordered: true }),
    onCapture, activate,
  };
  const p = createPointAndChat(options);
  const from = (w: Win) => ({ sender: w.webContents });
  return { p, options, image, windows, handlers, listeners, desktopCapturer, systemPreferences, dialog, shell, onCapture, activate, cropped, from, grant: () => { status = "granted"; } };
}

describe("pointing at part of the screen", () => {
  it("turns a drag either way into a rectangle with a positive size", () => {
    expect(normalizeRect({ x: 300, y: 200 }, { x: 100, y: 50 })).toEqual({ x: 100, y: 50, width: 200, height: 150 });
  });

  it("keeps a region on the display, and takes the whole display for a click or nonsense", () => {
    const size = { width: 1280, height: 800 };
    expect(clampRect({ x: -50, y: 700, width: 200, height: 300 }, size)).toEqual({ x: 0, y: 700, width: 150, height: 100 });
    expect(selectionRect({ x: 1200, y: 10, width: 500, height: 100 }, size)).toEqual({ x: 1200, y: 10, width: 80, height: 100 });
    expect(selectionRect({ x: 10, y: 10, width: -100, height: 50 }, size)).toEqual({ x: 0, y: 10, width: 10, height: 50 });
    expect(selectionRect({ x: 5, y: 5, width: 2, height: 2 }, size)).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
    expect(selectionRect(null, size)).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
    expect(selectionRect({ x: "1", y: 0, width: 10, height: 10 }, size)).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
  });

  it("crops in the picture's own pixels on a high-density screen, never outside it", () => {
    expect(cropRect({ x: 100, y: 50, width: 200, height: 100 }, { width: 2560, height: 1600 }, { width: 1280, height: 800 })).toEqual({ x: 200, y: 100, width: 400, height: 200 });
    expect(cropRect({ x: 1270, y: 790, width: 100, height: 100 }, { width: 2560, height: 1600 }, { width: 1280, height: 800 })).toEqual({ x: 2540, y: 1580, width: 20, height: 20 });
  });

  it("places the chat beside what was pointed at, on that display", () => {
    const rect = toScreen({ x: 100, y: 100, width: 300, height: 200 }, DISPLAY.bounds);
    expect(rect).toEqual({ x: 1540, y: 100, width: 300, height: 200 });
    expect(besideRect(rect, { width: 420, height: 620 }, DISPLAY.workArea)).toEqual({ x: 1852, y: 100, width: 420, height: 620 });
    // a region at the right edge: the chat goes to its left
    const edge = toScreen({ x: 1000, y: 300, width: 280, height: 200 }, DISPLAY.bounds);
    expect(besideRect(edge, { width: 420, height: 620 }, DISPLAY.workArea).x).toBe(1440 + 1000 - 12 - 420);
  });

  it("finds the window under the cursor, front to back, or the innermost when the order is unknown", () => {
    const front = displayWindows({ windows: [{ x: 1500, y: 50, width: 300, height: 300 }, { x: 1440, y: 0, width: 1280, height: 800 }], ordered: true }, DISPLAY.bounds);
    expect(windowAt(front, { x: 100, y: 100 })).toEqual({ x: 60, y: 50, width: 300, height: 300 });
    const unordered = displayWindows({ windows: [{ x: 1440, y: 0, width: 1280, height: 800 }, { x: 1500, y: 50, width: 300, height: 300 }], ordered: false }, DISPLAY.bounds);
    expect(windowAt(unordered, { x: 100, y: 100 })).toEqual({ x: 60, y: 50, width: 300, height: 300 });
    expect(windowAt(front, { x: 5000, y: 5000 })).toBeNull();
    // windows on another display aren't on this one
    expect(displayWindows({ windows: [{ x: 0, y: 0, width: 800, height: 600 }], ordered: true }, DISPLAY.bounds)).toEqual([]);
  });

  it("takes the cursor's display's own picture", () => {
    const a = { display_id: "1" };
    const b = { display_id: "2" };
    expect(sourceFor([a, b], DISPLAY)).toBe(b);
    expect(sourceFor([{ display_id: "" }], DISPLAY, 1)).toEqual({ display_id: "" });
    expect(sourceFor([], DISPLAY, 1)).toBeNull();
  });

  it("never guesses a screen: no id match with several sources is null", () => {
    expect(sourceFor([{ display_id: "" }, { display_id: "" }], DISPLAY, 1)).toBeNull();
    expect(sourceFor([{ display_id: "7" }, { display_id: "8" }], DISPLAY, 2)).toBeNull();
  });

  it("takes the only source only when it is the only display too", () => {
    const only = { display_id: "9" };
    expect(sourceFor([only], DISPLAY, 1)).toBe(only);
    expect(sourceFor([only], DISPLAY, 2)).toBeNull();
  });
});

describe("Screen Recording on a Mac", () => {
  it("only matters on a Mac", () => {
    expect(screenAccess("win32", null)).toBe("granted");
    expect(screenAccess("linux", null)).toBe("granted");
    expect(screenAccess("darwin", { getMediaAccessStatus: () => "denied" })).toBe("denied");
    expect(screenAccess("darwin", { getMediaAccessStatus: () => { throw new Error("x"); } })).toBe("unknown");
  });

  it("offers System Settings instead of an overlay when it's turned off", async () => {
    const f = fixture({ status: "denied", response: 0 });
    await f.p.start();
    expect(f.windows).toHaveLength(0);
    expect(f.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: "Let Bubble AI see your screen", buttons: ["Open System Settings", "Not Now"] }));
    expect(f.shell.openExternal).toHaveBeenCalledWith(expect.stringContaining("Privacy_ScreenCapture"));
  });

  it("asks macOS once when it never has, and goes on when allowed", async () => {
    const f = fixture({ status: "not-determined" });
    f.desktopCapturer.getSources.mockImplementationOnce(async () => { f.grant(); return []; });
    await f.p.start();
    expect(f.dialog.showMessageBox).not.toHaveBeenCalled();
    expect(f.windows).toHaveLength(1);
  });

  it("says so, kindly, when the picture comes back empty", async () => {
    const f = fixture({ empty: true });
    await f.p.start();
    expect(f.windows).toHaveLength(0);
    expect(f.dialog.showMessageBox).toHaveBeenCalled();
    const pc = fixture({ platform: "win32", noSources: true });
    await pc.p.start();
    expect(pc.windows).toHaveLength(0);
    expect(pc.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: "Couldn't see the screen" }));
  });

  it("never asks on Windows or Linux", async () => {
    const f = fixture({ platform: "linux", status: "denied" });
    await f.p.start();
    expect(f.systemPreferences.getMediaAccessStatus).not.toHaveBeenCalled();
    expect(f.windows).toHaveLength(1);
  });
});

describe("the overlay", () => {
  it("covers the cursor's display above everything, with the still at its full resolution", async () => {
    const f = fixture();
    await f.p.start();
    const w = f.windows[0];
    expect(w.options).toMatchObject({ ...DISPLAY.bounds, frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true } });
    expect(w.setAlwaysOnTop).toHaveBeenCalledWith(true, "screen-saver");
    expect(f.desktopCapturer.getSources).toHaveBeenCalledWith({ types: ["screen"], thumbnailSize: { width: 2560, height: 1600 } });
    expect(w.loadFile).toHaveBeenCalledWith("/point-and-chat.html");
    w.emit("ready-to-show");
    expect(f.activate).toHaveBeenCalled();
    expect(w.show).toHaveBeenCalled();
    const init = await f.handlers.get("point:init")!(f.from(w));
    expect(init).toEqual({ image: `data:image/jpeg;base64,${Buffer.from("jpeg").toString("base64")}`, width: 1280, height: 800, windows: [{ x: 60, y: 50, width: 600, height: 400 }] });
  });

  it("crops what was picked and opens the chat beside it, closing the overlay", async () => {
    const f = fixture();
    await f.p.start();
    const w = f.windows[0];
    expect(await f.handlers.get("point:pick")!(f.from(w), { x: 100, y: 50, width: 200, height: 100 })).toBe(true);
    expect(f.cropped).toEqual([{ x: 200, y: 100, width: 400, height: 200 }]);
    expect(f.onCapture).toHaveBeenCalledWith({ png: Buffer.from("png"), rect: { x: 1540, y: 50, width: 200, height: 100 }, display: DISPLAY });
    expect(w.isDestroyed()).toBe(true);
    expect(f.p.isOpen()).toBe(false);
  });

  it("cancels on Esc (or a right-click), leaving nothing behind and answering nothing after", async () => {
    const f = fixture();
    await f.p.start();
    const w = f.windows[0];
    f.listeners.get("point:cancel")!(f.from(w));
    expect(w.isDestroyed()).toBe(true);
    expect(f.p.isOpen()).toBe(false);
    expect(await f.handlers.get("point:init")!(f.from(w))).toBeNull();
    expect(await f.handlers.get("point:pick")!(f.from(w), null)).toBe(false);
    expect(f.onCapture).not.toHaveBeenCalled();
  });

  it("cancels when another app takes focus, and only for its own page", async () => {
    const f = fixture();
    await f.p.start();
    const w = f.windows[0];
    f.listeners.get("point:cancel")!({ sender: {} });
    expect(w.isDestroyed()).toBe(false);
    w.emit("blur"); // before it ever had focus: nothing
    expect(w.isDestroyed()).toBe(false);
    w.emit("focus");
    w.emit("blur");
    expect(w.isDestroyed()).toBe(true);
  });

  it("brings back the overlay already up instead of a second one", async () => {
    const f = fixture();
    await f.p.start();
    await f.p.start();
    expect(f.windows).toHaveLength(1);
    expect(f.windows[0].focus).toHaveBeenCalled();
    f.p.cancel();
    await f.p.start();
    expect(f.windows).toHaveLength(2);
  });
});

describe("an unclear screen", () => {
  it("opens no overlay and says so when several pictures match none of the displays", async () => {
    const log = vi.fn();
    const f = fixture({ platform: "linux", sources: [{ display_id: "", thumbnail: {} }, { display_id: "", thumbnail: {} }] });
    const p = createPointAndChat({ ...f.options, log });
    await p.start();
    expect(f.windows).toHaveLength(0);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("couldn't tell which screen"));
    expect(f.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: "Couldn't tell which screen to capture" }));
    expect(f.shell.openExternal).not.toHaveBeenCalled();
  });

  it("gives the same plain message on a Mac that already has permission", async () => {
    const f = fixture({ sources: [{ display_id: "5", thumbnail: {} }, { display_id: "6", thumbnail: {} }] });
    await f.p.start();
    expect(f.windows).toHaveLength(0);
    expect(f.dialog.showMessageBox).toHaveBeenCalledTimes(1);
    expect(f.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: "Couldn't tell which screen to capture" }));
  });
});

describe("cancelling while starting", () => {
  it("opens nothing if cancelled during the permission question", async () => {
    const f = fixture({ status: "not-determined" });
    let release: () => void = () => {};
    f.desktopCapturer.getSources.mockImplementationOnce(() => new Promise((r) => { release = () => { f.grant(); r([]); }; }));
    const started = f.p.start();
    f.p.cancel();
    release();
    await started;
    expect(f.windows).toHaveLength(0);
    expect(f.p.isOpen()).toBe(false);
  });

  it("opens nothing if cancelled while the screen picture is being taken", async () => {
    const f = fixture();
    let release: (v: any) => void = () => {};
    f.desktopCapturer.getSources.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const started = f.p.start();
    await new Promise((r) => setImmediate(r));
    f.p.cancel();
    release([{ display_id: "2", thumbnail: f.image }]);
    await started;
    expect(f.windows).toHaveLength(0);
    expect(f.p.isOpen()).toBe(false);
  });

  it("starts again fine after a cancel, even with the old start still pending", async () => {
    const f = fixture();
    let release: (v: any) => void = () => {};
    f.desktopCapturer.getSources.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const first = f.p.start();
    await new Promise((r) => setImmediate(r));
    f.p.cancel();
    await f.p.start();
    expect(f.windows).toHaveLength(1);
    release([{ display_id: "2", thumbnail: f.image }]);
    await first;
    expect(f.windows).toHaveLength(1);
    expect(f.p.isOpen()).toBe(true);
  });
});

describe("other apps' windows", () => {
  it("reads macOS's list, leaving Bubble AI's own windows and tiny ones out", async () => {
    const exec = vi.fn(async () => JSON.stringify([{ x: 0, y: 25, width: 800, height: 600, pid: 1 }, { x: 10, y: 10, width: 400, height: 300, pid: 99 }, { x: 0, y: 0, width: 20, height: 20, pid: 2 }]));
    expect(await windowBounds({ platform: "darwin", selfPid: 99, exec })).toEqual({ windows: [{ x: 0, y: 25, width: 800, height: 600 }], ordered: true });
    expect(exec).toHaveBeenCalledWith("osascript", ["-l", "JavaScript", "-e", expect.stringContaining("CGWindowListCopyWindowInfo")]);
  });

  it("converts Windows' physical pixels, sending the script encoded", async () => {
    const exec = vi.fn(async () => '[{"x":200,"y":100,"width":1000,"height":800}]');
    const toDip = vi.fn((r: any) => ({ x: r.x / 2, y: r.y / 2, width: r.width / 2, height: r.height / 2 }));
    expect(await windowBounds({ platform: "win32", toDip, exec })).toEqual({ windows: [{ x: 100, y: 50, width: 500, height: 400 }], ordered: true });
    expect(exec.mock.calls[0][1]).toContain("-EncodedCommand");
  });

  it("uses wmctrl on Linux, and an empty list wherever it can't tell", async () => {
    const out = "0x03a00003  0 120 80   900 700 host Editor — notes\n0x01000001 -1 0 0 1920 30 host panel\nnot a window\n";
    expect(parseWmctrl(out)).toEqual([{ x: 120, y: 80, width: 900, height: 700 }]);
    expect(await windowBounds({ platform: "linux", exec: async () => out })).toEqual({ windows: [{ x: 120, y: 80, width: 900, height: 700 }], ordered: false });
    expect(await windowBounds({ platform: "linux", exec: async () => "" })).toEqual({ windows: [], ordered: false });
    expect(await windowBounds({ platform: "darwin", exec: async () => "not json" })).toEqual({ windows: [], ordered: true });
    expect(await windowBounds({ platform: "freebsd", exec: async () => "[]" })).toEqual({ windows: [], ordered: false });
    expect(cleanBounds([{ x: NaN, y: 0, width: 100, height: 100 }, null])).toEqual([]);
  });
});
