import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { AREA, SECOND, fakeIpc, fakeScreen, fakeWindows, windowsStandIn } from "./teach-app.ts";

const require = createRequire(import.meta.url);
const { createTeachBar, PAGE } = require("../src/teach-bar.cjs");

function setup(o: { broken?: () => boolean } = {}) {
  const { ipc, handlers } = fakeIpc();
  const windows = fakeWindows(o);
  const { screen, cursor } = fakeScreen();
  const onCommand = vi.fn(), onClosed = vi.fn(), onAudio = vi.fn(async () => true), log = vi.fn();
  const bar = createTeachBar({ BrowserWindow: windows.Win, ipcMain: ipc, screen, preload: "/preload.cjs", log, onCommand, onClosed, onAudio, windows: windowsStandIn });
  const win = () => windows.last();
  const from = (w = win()) => ({ sender: w.webContents, senderFrame: w.webContents.mainFrame });
  const send = (channel: string, ...args: unknown[]) => ipc.emit(channel, from(), ...args);
  const told = () => win().webContents.send.mock.calls.filter((c) => c[0] === "teach-bar:state").map((c) => c[1]);
  /** Where the bar itself shows, from the window round it. */
  const shown = () => ({ x: win().bounds.x + 40, y: win().bounds.y + 12 });
  return { bar, ipc, handlers, windows, win, from, send, told, shown, screen, cursor, onCommand, onClosed, onAudio, log };
}

describe("the recording bar's window", () => {
  it("is this app's own page, see-through and click-through, top centre of the screen that's recorded", () => {
    const t = setup();
    t.bar.open(AREA);
    const w = t.win();
    expect(w.options).toMatchObject({ width: 800, height: 160, focusable: false, frame: false, transparent: true, type: "panel", webPreferences: { preload: "/preload.cjs", sandbox: true, contextIsolation: true } });
    expect(t.shown()).toEqual({ x: (1440 - 720) / 2, y: AREA.y + 12 });
    expect(PAGE).toBe(fileURLToPath(new URL("../src/teach-bar.html", import.meta.url)));
    expect(w.loadFile).toHaveBeenCalledWith(PAGE);
    expect(w.setIgnoreMouseEvents).toHaveBeenCalledWith(true, { forward: true });
    expect(w.setAlwaysOnTop).toHaveBeenCalledWith(true, "status", 0);
    expect(w.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, expect.objectContaining({ visibleOnFullScreen: true }));
    w.emit("ready-to-show");
    expect(w.showInactive).toHaveBeenCalled();
    const nav = { preventDefault: vi.fn() };
    w.webContents.emit("will-navigate", nav);
    expect(nav.preventDefault).toHaveBeenCalled();
    expect(w.webContents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: "deny" });
    expect(t.bar.isOpen()).toBe(true);
    t.bar.open(AREA);
    expect(t.windows.made).toHaveLength(1);
  });

  it("goes to the second screen's top centre when that's what is recorded", () => {
    const t = setup();
    t.bar.open(SECOND);
    expect(t.shown()).toEqual({ x: SECOND.x + (SECOND.width - 720) / 2, y: SECOND.y + 12 });
  });

  it("tells its page what to show, again once it's ready", () => {
    const t = setup();
    t.bar.tell({ mode: "recording" });
    t.bar.open(AREA);
    t.send("teach-bar:ready");
    expect(t.told()).toEqual([{ mode: "recording" }]);
    t.bar.tell({ mode: "paused" });
    expect(t.told()).toEqual([{ mode: "recording" }, { mode: "paused" }]);
  });

  it("passes on only what a bar may say, in that shape, and only from its own page", () => {
    const t = setup();
    t.bar.open(AREA);
    for (const type of ["pause", "resume", "mic", "mic-failed", "undo", "important", "note-open", "note-close", "close", "keep", "discard", "use"]) t.send("teach-bar:command", { type, force: true });
    expect(t.onCommand.mock.calls.map((c) => c[0])).toEqual(["pause", "resume", "mic", "mic-failed", "undo", "important", "note-open", "note-close", "close", "keep", "discard", "use"].map((type) => ({ type })));
    t.onCommand.mockClear();
    t.send("teach-bar:command", { type: "note", text: "  only weekdays  " });
    t.send("teach-bar:command", { type: "done" });
    t.send("teach-bar:command", { type: "done", text: "  " });
    t.send("teach-bar:command", { type: "done", text: "last one", more: 1 });
    expect(t.onCommand.mock.calls.map((c) => c[0])).toEqual([{ type: "note", text: "only weekdays" }, { type: "done" }, { type: "done" }, { type: "done", text: "last one" }]);
    t.onCommand.mockClear();
    for (const bad of [null, undefined, "pause", 7, {}, { type: "quit" }, { type: "note" }, { type: "note", text: "" }, { type: "note", text: 4 }, { type: "note", text: "x".repeat(1001) }, { type: "done", text: "x".repeat(1001) }, { type: "done", text: ["x"] }]) t.send("teach-bar:command", bad);
    // the right words from the wrong place
    const stranger = new t.windows.Win({ x: 0, y: 0, width: 1, height: 1 });
    t.ipc.emit("teach-bar:command", t.from(stranger), { type: "pause" });
    const w = t.windows.made[0]!;
    t.ipc.emit("teach-bar:command", { sender: w.webContents, senderFrame: { url: w.webContents.mainFrame.url } }, { type: "pause" });
    w.webContents.mainFrame.url = "https://evil.example/";
    t.ipc.emit("teach-bar:command", t.from(w), { type: "pause" });
    w.webContents.mainFrame.url = pathToFileURL(fileURLToPath(new URL("../src/work-bar.html", import.meta.url))).href;
    t.ipc.emit("teach-bar:command", t.from(w), { type: "pause" });
    expect(t.onCommand).not.toHaveBeenCalled();
  });

  it("takes sound and lets clicks through only for its own page", async () => {
    const t = setup();
    t.bar.open(AREA);
    const chunk = new Uint8Array(3200).buffer;
    expect(await t.handlers.get("teach-bar:audio")!(t.from(), chunk)).toBe(true);
    const stranger = new t.windows.Win({ x: 0, y: 0, width: 1, height: 1 });
    expect(await t.handlers.get("teach-bar:audio")!(t.from(stranger), chunk)).toBe(false);
    expect(t.onAudio).toHaveBeenCalledTimes(1);
    const w = t.windows.made[0]!;
    t.ipc.emit("teach-bar:ignore", t.from(w), false);
    expect(w.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true });
    t.ipc.emit("teach-bar:ignore", t.from(w), "yes");
    t.ipc.emit("teach-bar:ignore", t.from(stranger), true);
    expect(w.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true });
    expect(stranger.setIgnoreMouseEvents).not.toHaveBeenCalled();
  });

  it("follows the pointer when dragged, on any screen, and never off it", () => {
    const t = setup();
    t.bar.open(AREA);
    t.cursor.x = 700;
    t.cursor.y = 60;
    t.send("teach-bar:drag", "start");
    t.cursor.x = 600;
    t.cursor.y = 260;
    t.send("teach-bar:drag", "move");
    expect(t.shown()).toEqual({ x: 260, y: 240 });
    t.cursor.x = -500;
    t.cursor.y = 2000;
    t.send("teach-bar:drag", "move");
    expect(t.shown()).toEqual({ x: 0, y: 844 });
    t.cursor.x = 2400;
    t.cursor.y = 100;
    t.send("teach-bar:drag", "end");
    expect(t.shown().x).toBeGreaterThanOrEqual(SECOND.x);
    const left = t.shown();
    t.cursor.x = 0;
    t.send("teach-bar:drag", "move");
    expect(t.shown()).toEqual(left);
  });

  it("comes back onto a screen when the screens change", () => {
    const t = setup();
    t.bar.open(SECOND);
    t.screen.getDisplayMatching = () => ({ workArea: { x: 0, y: 28, width: 1024, height: 700 } }) as never;
    t.screen.emit("display-removed");
    // pulled in from the side, and 12 under that screen's menu bar
    expect(t.shown()).toEqual({ x: 1024 - 720, y: 28 + 12 });
    expect(t.win().bounds).toMatchObject({ width: 800, height: 160 });
  });

  it("takes the keys only while asked, and gives them back", () => {
    const t = setup();
    t.bar.open(AREA);
    const w = t.win();
    t.bar.focus(false);
    expect(w.setFocusable).not.toHaveBeenCalled();
    expect(w.blur).not.toHaveBeenCalled();
    t.bar.focus(true);
    t.bar.focus(true);
    expect(w.setFocusable).toHaveBeenCalledTimes(1);
    expect(w.focus).toHaveBeenCalledTimes(1);
    t.bar.focus(false);
    expect(w.setFocusable).toHaveBeenLastCalledWith(false);
    expect(w.blur).toHaveBeenCalledTimes(1);
    // a new window starts without them
    t.bar.focus(true);
    t.bar.close();
    t.bar.open(AREA);
    t.bar.focus(false);
    expect(t.win().setFocusable).not.toHaveBeenCalled();
  });

  it("says when it goes by itself: a crash, closed, or it can't load, and only then", async () => {
    const crashed = setup();
    crashed.bar.open(AREA);
    crashed.win().webContents.emit("render-process-gone");
    expect(crashed.onClosed).toHaveBeenCalledTimes(1);
    expect(crashed.bar.isOpen()).toBe(false);
    expect(crashed.win().isDestroyed()).toBe(true);

    const closed = setup();
    closed.bar.open(AREA);
    closed.win().destroy();
    expect(closed.onClosed).toHaveBeenCalledTimes(1);

    const broken = setup({ broken: () => true });
    broken.bar.open(AREA);
    await Promise.resolve();
    await Promise.resolve();
    expect(broken.onClosed).toHaveBeenCalledTimes(1);
    expect(broken.log).toHaveBeenCalled();

    const asked = setup();
    asked.bar.open(AREA);
    asked.bar.close();
    expect(asked.onClosed).not.toHaveBeenCalled();
    expect(asked.bar.isOpen()).toBe(false);
  });
});
