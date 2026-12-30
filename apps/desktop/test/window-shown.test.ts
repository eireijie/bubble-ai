import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";

const { createWindowShown } = createRequire(import.meta.url)("../src/window-shown.cjs");

/** Windows, a page's call from each, and what their pages are told. */
function fixture() {
  const listeners = new Map<string, (e: any) => void>();
  const power = new EventEmitter();
  const calls = new Map<object, Win>();
  class Win extends EventEmitter {
    visible = true; minimized = false; destroyed = false;
    told: boolean[] = [];
    /** both words of each: shown, covered */
    words: [boolean, boolean][] = [];
    webContents = { send: (channel: string, on: boolean, under: boolean) => { expect(channel).toBe("window:shown"); this.told.push(on); this.words.push([on, under]); } };
    isVisible = () => this.visible; isMinimized = () => this.minimized; isDestroyed = () => this.destroyed;
    set(change: string, state: Partial<Win>) { Object.assign(this, state); this.emit(change); }
    ask() { const e = {}; calls.set(e, this); listeners.get("window:watch-shown")!(e); }
  }
  createWindowShown({ ipcMain: { on: (n: string, fn: any) => listeners.set(n, fn) }, powerMonitor: power, windowOf: (e: object) => calls.get(e) ?? null });
  return { power, listeners, win: () => new Win() };
}
afterEach(() => vi.useRealTimers());

it("tells a page when its window is hidden, minimised and back, once each", () => {
  const w = fixture().win();
  // a page that doesn't listen hears nothing
  w.set("hide", { visible: false });
  expect(w.told).toEqual([]);
  w.ask();
  w.set("show", { visible: true });
  w.set("show", { visible: true });
  w.set("minimize", { minimized: true });
  w.set("restore", { minimized: false });
  expect(w.told).toEqual([false, true, false, true]);
  // asked again (the page was loaded anew): told again, and still once each after
  w.ask();
  w.set("hide", { visible: false });
  expect(w.told.slice(4)).toEqual([true, false]);
});

it("counts a locked computer, or someone else at it, as nobody looking", () => {
  const f = fixture();
  const [a, b] = [f.win(), f.win()];
  // no power events are asked for before a page listens (Electron has none before it's ready)
  expect(f.power.eventNames()).toEqual([]);
  a.ask();
  b.ask();
  f.power.emit("lock-screen");
  f.power.emit("user-did-resign-active");
  f.power.emit("unlock-screen");
  expect([a.told, b.told]).toEqual([[true, false], [true, false]]);
  f.power.emit("user-did-become-active");
  expect(a.told).toEqual([true, false, true]);
});

it("answers only the app's own windows, and leaves closed ones alone", () => {
  const f = fixture();
  f.listeners.get("window:watch-shown")!({ sender: {} });
  const w = f.win();
  w.ask();
  w.destroyed = true;
  w.emit("closed");
  f.power.emit("lock-screen");
  expect(w.told).toEqual([true]);
});

it("looks again every couple of seconds, for a window that went out of sight without a word", () => {
  vi.useFakeTimers();
  const w = fixture().win();
  // nothing runs before a page listens
  expect(vi.getTimerCount()).toBe(0);
  w.ask();
  // hidden while it was covered already, or Hide Others pressed in another app: no event comes
  w.visible = false;
  vi.advanceTimersByTime(2000);
  expect(w.told).toEqual([true, false]);
  vi.advanceTimersByTime(10_000);
  expect(w.told).toEqual([true, false]);
  // once no page listens there is nothing left to look at
  w.destroyed = true;
  w.emit("closed");
  w.visible = true;
  vi.advanceTimersByTime(10_000);
  expect(w.told).toEqual([true, false]);
});

// what macOS says of a window another app's covers whole, or one on another desktop: "hide", though it stays visible
it("tells a page its window is covered, in a word of its own, and when it isn't any more", () => {
  const w = fixture().win();
  w.ask();
  w.emit("hide");
  w.emit("hide");
  w.emit("show");
  expect(w.words).toEqual([[true, false], [true, true], [true, false]]);
});

it("takes anything that shows a covered window can be seen as the end of it", () => {
  const w = fixture().win();
  w.ask();
  for (const sign of ["focus", "restore"]) {
    w.emit("hide");
    w.emit(sign);
  }
  expect(w.words.slice(1)).toEqual([[true, true], [true, false], [true, true], [true, false]]);
});

it("keeps a window covered when it looks again, and starts over when it was put away", () => {
  vi.useFakeTimers();
  const w = fixture().win();
  w.ask();
  w.emit("hide");
  vi.advanceTimersByTime(10_000);
  expect(w.words).toEqual([[true, false], [true, true]]);
  // hidden while covered, and back with nothing over it: macOS says nothing of either
  w.visible = false;
  vi.advanceTimersByTime(2000);
  w.visible = true;
  vi.advanceTimersByTime(2000);
  expect(w.words.slice(2)).toEqual([[false, false], [true, false]]);
  // minimised while covered, then restored
  w.emit("hide");
  w.set("minimize", { minimized: true });
  w.set("restore", { minimized: false });
  expect(w.words.slice(4)).toEqual([[true, true], [false, false], [true, false]]);
});

it("keeps a window covered through a lock, and tells a page loaded anew", () => {
  const f = fixture();
  const w = f.win();
  w.ask();
  w.emit("hide");
  f.power.emit("lock-screen");
  f.power.emit("unlock-screen");
  w.ask();
  expect(w.words.slice(1)).toEqual([[true, true], [false, false], [true, true], [true, true]]);
  // one that was in front is said to be covered by the lock itself, and seen again after
  w.emit("show");
  f.power.emit("lock-screen");
  w.emit("hide");
  f.power.emit("unlock-screen");
  w.emit("show");
  expect(w.words.slice(5)).toEqual([[true, false], [false, false], [true, true], [true, false]]);
});

it("hands the page both words", () => {
  const exposed: Record<string, any> = {};
  const ipcRenderer = { send: vi.fn(), invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() };
  const file = fileURLToPath(new URL("../src/preload.cjs", import.meta.url));
  runInNewContext(readFileSync(file, "utf8"), { require: () => ({ contextBridge: { exposeInMainWorld: (name: string, api: unknown) => (exposed[name] = api) }, ipcRenderer }), location: { search: "", protocol: "https:" }, process: { platform: "darwin", argv: [] }, URLSearchParams });
  const heard: unknown[][] = [];
  exposed.wispDesktop.onShown((...words: unknown[]) => heard.push(words));
  ipcRenderer.on.mock.calls[0][1]({}, true, true);
  expect(heard).toEqual([[true, true]]);
});

it("never keeps the app running by looking", () => {
  const every = vi.spyOn(globalThis, "setInterval");
  fixture().win().ask();
  const [timer] = every.mock.results.map((r) => r.value as NodeJS.Timeout);
  every.mockRestore();
  expect(timer?.hasRef()).toBe(false);
  clearInterval(timer);
});
