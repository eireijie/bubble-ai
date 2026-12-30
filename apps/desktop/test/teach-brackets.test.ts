import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const { createBrackets } = createRequire(import.meta.url)("../src/teach-brackets.cjs");
const WINDOW = { surface: { kind: "window", id: 7, app: "Safari", name: "Monthly sales" }, bundle: "com.apple.Safari", frame: { x: 10, y: 40, width: 800, height: 600 } };
const DISPLAY = { surface: { kind: "display", id: "1", name: "This whole screen" }, bundle: null };

function fixture() {
  const heard = new EventEmitter();
  const world = { windows: [{ id: 7, pid: 70, frame: WINDOW.frame, private: false }] as any[] };
  const eyes = {
    on: (name: string, fn: any) => (heard.on(name, fn), () => heard.off(name, fn)),
    watch: vi.fn(async () => ({ ok: true })), unwatch: vi.fn(async () => ({ ok: true })),
    windows: vi.fn(async () => ({ ok: true, windows: world.windows })), isPrivate: vi.fn(async () => false),
  };
  const signs = { see: vi.fn(), close: vi.fn(), raise: vi.fn() };
  const screen = { on: vi.fn(), removeListener: vi.fn(), getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 } }] };
  const lost = vi.fn();
  const brackets = createBrackets({ BrowserWindow: class {}, screen, preload: "/preload.cjs", eyes, signs });
  brackets.onLost(lost);
  const settle = () => new Promise((r) => setTimeout(r, 5));
  return { brackets, eyes, signs, lost, heard, world, settle, shown: () => signs.see.mock.calls.at(-1)![0] };
}

describe("the red corners round what's recorded", () => {
  it("are the recording's own, on the window or the screen, and watch what they're round", async () => {
    const f = fixture();
    f.brackets.show(WINDOW);
    expect(f.eyes.watch).toHaveBeenCalledExactlyOnceWith(WINDOW.surface);
    await f.settle();
    expect(f.shown()).toEqual({ kind: "window", frame: WINDOW.frame, windowId: 7, recording: true });
    f.heard.emit("moved", { window: 7, frame: { ...WINDOW.frame, x: 90 } });
    expect(f.shown()).toMatchObject({ frame: { x: 90 }, recording: true });
    f.brackets.show(DISPLAY);
    expect(f.shown()).toEqual({ kind: "display", bounds: { x: 0, y: 0, width: 1440, height: 900 }, recording: true });
  });

  it("go while it's paused or out of sight, and stop watching when paused or over", async () => {
    const f = fixture();
    f.brackets.show(WINDOW);
    await f.settle();
    f.heard.emit("gone", { window: 7, why: "hidden" });
    expect(f.shown()).toBeNull();
    expect(f.lost).not.toHaveBeenCalled();
    f.brackets.pause(true);
    expect(f.eyes.unwatch).toHaveBeenCalledTimes(1);
    // kept for carrying on; gone for good only when it's over
    expect(f.signs.close).not.toHaveBeenCalled();
    f.brackets.pause(false);
    expect(f.eyes.watch).toHaveBeenCalledTimes(2);
    f.brackets.hide();
    expect(f.shown()).toBeNull();
    expect(f.signs.close).toHaveBeenCalledTimes(1);
    expect(f.eyes.unwatch).toHaveBeenCalledTimes(2);
  });

  it("say when it closed or turned private", async () => {
    const closed = fixture();
    closed.brackets.show(WINDOW);
    await closed.settle();
    closed.heard.emit("gone", { window: 7, why: "closed" });
    expect(closed.lost).toHaveBeenCalledWith("closed");
    const hidden = fixture();
    hidden.brackets.show(WINDOW);
    await hidden.settle();
    hidden.world.windows = [{ id: 7, pid: 70, frame: WINDOW.frame, private: true }];
    hidden.heard.emit("changed", {});
    await hidden.settle();
    expect(hidden.lost).toHaveBeenCalledWith("private");
  });
});
