import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComputerAction } from "@bubble-ai/core";
import { forwardInput } from "./input.ts";

/** An event with the fields the listeners read. */
const event = (type: string, fields: Record<string, unknown> = {}) => Object.assign(new Event(type, { cancelable: true }), fields);
const mouse = (type: string, x: number, y: number, more: Record<string, unknown> = {}) => event(type, { clientX: x, clientY: y, button: 0, ...more });
const key = (k: string, more: Record<string, unknown> = {}) => event("keydown", { key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...more });

function screenWith(control: boolean, pointing: { on: boolean }) {
  const el = new EventTarget() as unknown as HTMLElement;
  const win = new EventTarget() as unknown as Window;
  const sent: ComputerAction[] = [];
  const reported: unknown[] = [];
  let used = 0;
  const { stop } = forwardInput({
    el,
    win,
    frames: true,
    picture: () => ({ box: { left: 0, top: 0, width: 640, height: 400 }, size: { width: 1280, height: 800 } }),
    send: (a) => sent.push(a),
    report: (i) => reported.push(i),
    activity: () => used++,
    control: () => control,
    pointing: () => pointing.on,
  });
  const everything = () => {
    el.dispatchEvent(mouse("pointerdown", 100, 100));
    win.dispatchEvent(mouse("pointerup", 100, 100));
    el.dispatchEvent(mouse("pointerdown", 100, 100));
    win.dispatchEvent(mouse("pointerup", 300, 200));
    el.dispatchEvent(event("wheel", { clientX: 100, clientY: 100, deltaX: 0, deltaY: 120 }));
    el.dispatchEvent(key("a"));
    el.dispatchEvent(key("Enter"));
    el.dispatchEvent(key("v", { metaKey: true }));
    vi.advanceTimersByTime(2000);
  };
  return { el, win, sent, reported, used: () => used, everything, stop };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("what you do on a live screen", () => {
  it("goes to the computer while you have control, in its own pixels and fractions", () => {
    const s = screenWith(true, { on: false });
    s.everything();
    expect(s.sent).toContainEqual({ action: "click", x: 0.15625, y: 0.25, button: "left", double: false, space: { width: 1, height: 1 } });
    expect(s.sent).toContainEqual({ action: "drag", x: 0.15625, y: 0.25, toX: 0.46875, toY: 0.5, space: { width: 1, height: 1 } });
    expect(s.sent).toContainEqual({ action: "type", text: "a" });
    expect(s.sent).toContainEqual({ action: "key", keys: "cmd+v" });
    expect(s.sent).toContainEqual(expect.objectContaining({ action: "scroll", direction: "down" }));
    expect(s.used()).toBeGreaterThan(0);
  });

  it("never does while you're pointing, even with control", () => {
    const pointing = { on: true };
    const s = screenWith(true, pointing);
    s.everything();
    expect(s.sent).toEqual([]);
    expect(s.reported).toEqual([]);
    expect(s.used()).toBe(0);
    // nor the end of a press that began before pointing
    pointing.on = false;
    s.el.dispatchEvent(mouse("pointerdown", 100, 100));
    pointing.on = true;
    s.win.dispatchEvent(mouse("pointerup", 100, 100));
    pointing.on = false;
    s.win.dispatchEvent(mouse("pointerup", 100, 100));
    expect(s.sent).toEqual([]);
    s.stop();
  });

  it("does nothing without control", () => {
    const s = screenWith(false, { on: false });
    s.everything();
    expect(s.sent).toEqual([]);
  });

  it("stops listening when the screen goes", () => {
    const s = screenWith(true, { on: false });
    s.stop();
    s.everything();
    expect(s.sent).toEqual([]);
  });
});
