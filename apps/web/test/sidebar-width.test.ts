import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIDEBAR, clampWidth, dragWidth, followDrag, loadSidebar, saveSidebar, settle, stepWidth } from "../src/sidebarWidth.ts";

function fakeStorage() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k), clear: () => data.clear(), key: () => null, length: 0 };
}

describe("docked sidebar width", () => {
  it("follows the pointer between the narrowest and widest", () => {
    expect(dragWidth(300)).toBe(300);
    expect(dragWidth(200)).toBe(SIDEBAR.min);
    expect(dragWidth(900)).toBe(SIDEBAR.max);
    expect(dragWidth(300.6)).toBe(301);
  });

  it("snaps to the rail under the snap point", () => {
    expect(dragWidth(SIDEBAR.snap - 1)).toBe(SIDEBAR.rail);
    expect(dragWidth(10)).toBe(SIDEBAR.rail);
    expect(dragWidth(-40)).toBe(SIDEBAR.rail);
    expect(dragWidth(SIDEBAR.snap)).toBe(SIDEBAR.min);
  });

  it("opens the list past the snap point and only closes it again a little further left, so it never flickers", () => {
    expect(dragWidth(SIDEBAR.snap - 1, true)).toBe(SIDEBAR.min);
    expect(dragWidth(SIDEBAR.snap - SIDEBAR.slack, true)).toBe(SIDEBAR.min);
    expect(dragWidth(SIDEBAR.snap - SIDEBAR.slack - 1, true)).toBe(SIDEBAR.rail);
    expect(dragWidth(SIDEBAR.snap - 1, false)).toBe(SIDEBAR.rail);
  });

  describe("a drag of the edge", () => {
    // the pointer is captured by the handle, so its events arrive there and at the window; without
    // capture they only reach the window
    const pointer = (type: string, init: { clientX?: number; buttons?: number; pointerId?: number } = {}) => Object.assign(new Event(type), { pointerId: 1, clientX: 100, buttons: type === "pointermove" ? 1 : 0, ...init });
    function start() {
      const win = new EventTarget();
      const handle = new EventTarget();
      const widths: number[] = [];
      const ends: (number | null)[] = [];
      const stop = followDrag(win, handle, { pointerId: 1, left: 0, width: SIDEBAR.rail, onWidth: (w) => widths.push(w), onEnd: (w) => ends.push(w) });
      return { win, handle, widths, ends, stop };
    }

    it("follows the pointer anywhere in the window, not only over the handle", () => {
      const d = start();
      d.win.dispatchEvent(pointer("pointermove", { clientX: 300 }));
      d.win.dispatchEvent(pointer("pointermove", { clientX: 340 }));
      expect(d.widths).toEqual([300, 340]);
    });

    it.each(["pointerup", "pointercancel"])("ends on %s wherever it lands, and ignores what comes after", (type) => {
      const d = start();
      d.win.dispatchEvent(pointer("pointermove", { clientX: 300 }));
      d.win.dispatchEvent(pointer(type));
      d.win.dispatchEvent(pointer("pointermove", { clientX: 400 }));
      expect(d.ends).toEqual([300]);
      expect(d.widths).toEqual([300]);
    });

    it("ends when the handle loses the pointer", () => {
      const d = start();
      d.handle.dispatchEvent(pointer("lostpointercapture"));
      expect(d.ends).toEqual([null]);
    });

    it("ends when the window loses focus", () => {
      const d = start();
      d.win.dispatchEvent(new Event("blur"));
      expect(d.ends).toEqual([null]);
    });

    it("ends on a move with the button already up (the release was never delivered), without moving", () => {
      const d = start();
      d.win.dispatchEvent(pointer("pointermove", { clientX: 300 }));
      d.win.dispatchEvent(pointer("pointermove", { clientX: 450, buttons: 0 }));
      expect(d.ends).toEqual([300]);
      expect(d.widths).toEqual([300]);
    });

    it("leaves other pointers alone", () => {
      const d = start();
      d.win.dispatchEvent(pointer("pointermove", { clientX: 300, pointerId: 2 }));
      d.win.dispatchEvent(pointer("pointerup", { pointerId: 2 }));
      expect(d.widths).toEqual([]);
      expect(d.ends).toEqual([]);
    });

    it("ends once when stopped (the sidebar leaving the screen), however often it is asked", () => {
      const d = start();
      d.stop();
      d.stop();
      d.win.dispatchEvent(pointer("pointerup"));
      expect(d.ends).toEqual([null]);
    });
  });

  it("stays where a drag leaves it, and icons keep the last full width", () => {
    const s = { width: 300, collapsed: false };
    expect(settle(s, 340)).toEqual({ width: 340, collapsed: false });
    expect(settle(s, SIDEBAR.rail)).toEqual({ width: 300, collapsed: true });
  });

  it("moves 16px per arrow key and collapses past the narrowest", () => {
    expect(stepWidth({ width: 260, collapsed: false }, 1)).toEqual({ width: 276, collapsed: false });
    expect(stepWidth({ width: SIDEBAR.max, collapsed: false }, 1)).toEqual({ width: SIDEBAR.max, collapsed: false });
    expect(stepWidth({ width: SIDEBAR.min, collapsed: false }, -1)).toEqual({ width: SIDEBAR.min, collapsed: true });
    expect(stepWidth({ width: 300, collapsed: true }, 1)).toEqual({ width: SIDEBAR.min, collapsed: false });
    expect(stepWidth({ width: 300, collapsed: true }, -1)).toEqual({ width: 300, collapsed: true });
  });

  it("is 300 wide by default with an 82px strip (December 2026 boards), and the range sits around that", () => {
    expect(SIDEBAR.default).toBe(300);
    expect(SIDEBAR.rail).toBe(82);
    expect(SIDEBAR.min).toBeLessThan(SIDEBAR.default);
    expect(SIDEBAR.max).toBeGreaterThan(SIDEBAR.default);
    expect(SIDEBAR.snap).toBeGreaterThan(SIDEBAR.rail);
    expect(SIDEBAR.snap).toBeLessThan(SIDEBAR.min);
  });

  it("clamps junk to a sane width", () => {
    expect(clampWidth(NaN)).toBe(SIDEBAR.default);
    expect(clampWidth(5)).toBe(SIDEBAR.min);
  });

  describe("remembered on this device", () => {
    beforeEach(() => vi.stubGlobal("localStorage", fakeStorage()));
    afterEach(() => vi.unstubAllGlobals());

    it("defaults to 320 and open", () => expect(loadSidebar()).toEqual({ width: SIDEBAR.default, collapsed: false }));

    it("survives a reload", () => {
      saveSidebar({ width: 333, collapsed: true });
      expect(loadSidebar()).toEqual({ width: 333, collapsed: true });
    });

    it("starts from the new default when only a width from before the redesign is saved", () => {
      localStorage.setItem("wisp.sidebar", JSON.stringify({ width: 260, collapsed: true }));
      expect(loadSidebar()).toEqual({ width: SIDEBAR.default, collapsed: false });
    });

    it("ignores a broken or out-of-range saved value", () => {
      localStorage.setItem("wisp.sidebar2", "{not json");
      expect(loadSidebar()).toEqual({ width: SIDEBAR.default, collapsed: false });
      localStorage.setItem("wisp.sidebar2", JSON.stringify({ width: 9000, collapsed: "yes" }));
      expect(loadSidebar()).toEqual({ width: SIDEBAR.max, collapsed: false });
    });

    it("still works when storage throws (private windows)", () => {
      vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } });
      expect(loadSidebar()).toEqual({ width: SIDEBAR.default, collapsed: false });
      expect(() => saveSidebar({ width: 300, collapsed: false })).not.toThrow();
    });
  });
});
