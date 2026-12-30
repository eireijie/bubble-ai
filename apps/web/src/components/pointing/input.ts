/**
 * What you do on a live screen while you have control: sent to the computer (screens that arrive as
 * pictures; a VNC screen is sent by noVNC itself) and reported for teaching. Nothing at all while
 * you're pointing at things, whoever has control.
 */
import type { ComputerAction } from "@bubble-ai/core";
import type { ScreenInput } from "../Screen.tsx";
import { pointerOn, type Box, type Size } from "./geometry.ts";

export interface InputTarget {
  /** the screen's element: the VNC holder, or the picture's box */
  el: HTMLElement;
  win: Window;
  /** the screen arrives as pictures, so input goes through the hub */
  frames: boolean;
  /** the element with the picture and the screen's own size, or null before there is one */
  picture(): { box: Box; size: Size } | null;
  send(action: ComputerAction): void;
  report(i: ScreenInput): void;
  /** typing began: called at the first character, before it's reported */
  typing?(): void;
  /** a button went down: typing may go somewhere else from here */
  press?(): void;
  activity(): void;
  control(): boolean;
  pointing(): boolean;
}

/** Listen on the screen; answers how to stop, and how to send and report at once what's typed and not yet. */
export function forwardInput(o: InputTarget): { stop(): void; flush(): void } {
  const { el, win, frames } = o;
  const live = () => o.control() && !o.pointing();
  /** a pointer position in the remote screen's pixels, and as a 0..1 fraction */
  const where = (e: MouseEvent) => {
    const p = o.picture();
    return p && pointerOn({ x: e.clientX, y: e.clientY }, p.box, p.size);
  };
  const unit = { width: 1, height: 1 };
  let down: { x: number; y: number; fx: number; fy: number; button: number } | null = null;
  let lastClick = 0;
  let typed = "";
  let typedTimer: ReturnType<typeof setTimeout> | null = null;
  const flushTyped = () => {
    if (!typed) return;
    if (frames) o.send({ action: "type", text: typed });
    o.report({ kind: "type", text: typed });
    typed = "";
  };

  const onDown = (e: PointerEvent) => {
    if (!live()) return;
    o.activity();
    // what's typed goes first: this may move typing to another box
    flushTyped();
    o.press?.();
    const p = where(e);
    if (p) down = { ...p, button: e.button };
    if (frames) e.preventDefault();
  };
  const onUp = (e: PointerEvent) => {
    // a press that began before pointing is dropped, not finished on the computer
    if (!live() || !down) return void (down = null);
    const p = where(e) ?? down;
    const start = down;
    down = null;
    flushTyped();
    const moved = Math.hypot(p.x - start.x, p.y - start.y) > 6;
    if (moved && start.button === 0) {
      if (frames) o.send({ action: "drag", x: start.fx, y: start.fy, toX: p.fx, toY: p.fy, space: unit });
      o.report({ kind: "drag", x: start.x, y: start.y, toX: p.x, toY: p.y });
      return;
    }
    const button = start.button === 2 ? "right" : start.button === 1 ? "middle" : "left";
    const double = button === "left" && Date.now() - lastClick < 350;
    lastClick = double ? 0 : Date.now();
    if (frames) o.send({ action: "click", x: start.fx, y: start.fy, button, double, space: unit });
    o.report({ kind: button === "right" ? "right_click" : double ? "double_click" : "click", x: start.x, y: start.y });
  };
  let wheelAt = 0;
  const onWheel = (e: WheelEvent) => {
    if (!live()) return;
    o.activity();
    if (frames) e.preventDefault();
    if (Date.now() - wheelAt < 120) return;
    wheelAt = Date.now();
    const p = where(e);
    if (!p) return;
    const vertical = Math.abs(e.deltaY) >= Math.abs(e.deltaX);
    const direction = vertical ? (e.deltaY > 0 ? "down" : "up") : e.deltaX > 0 ? "right" : "left";
    if (frames) o.send({ action: "scroll", x: p.fx, y: p.fy, direction, amount: 2, space: unit });
    o.report({ kind: "scroll", x: p.x, y: p.y, direction });
  };
  const onKey = (e: KeyboardEvent) => {
    if (!live()) return;
    o.activity();
    // it's the computer's key: nothing around the screen acts on it too (noVNC keeps its own the same way)
    if (frames) {
      e.preventDefault();
      e.stopPropagation();
    }
    // keys that only change what others type: modifiers, AltGr (a key of its own) and dead keys
    if (["Shift", "Control", "Alt", "Meta", "AltGraph", "Dead"].includes(e.key)) return;
    // a character typed with AltGr arrives as ctrl+alt on Windows: it's text, not a shortcut
    const altGr = e.key.length === 1 && !e.metaKey && e.getModifierState?.("AltGraph");
    const combo = !altGr && (e.ctrlKey || e.metaKey || (e.altKey && e.key.length > 1));
    if (e.key.length === 1 && !combo) {
      if (!typed) o.typing?.();
      typed += e.key;
      if (typedTimer) clearTimeout(typedTimer);
      typedTimer = setTimeout(flushTyped, frames ? 120 : 1500);
      return;
    }
    flushTyped();
    const name = e.key === " " ? "Space" : e.key.replace(/^Arrow/, "");
    const keys = [e.ctrlKey && "ctrl", e.altKey && "alt", e.shiftKey && name.length > 1 && "shift", e.metaKey && "cmd", name].filter(Boolean).join("+");
    if (frames) o.send({ action: "key", keys });
    o.report({ kind: "key", keys });
  };
  const onMenu = (e: Event) => live() && e.preventDefault();
  el.addEventListener("pointerdown", onDown, true);
  // noVNC captures the mouse with an overlay while a button is down, so the release lands outside el
  win.addEventListener("pointerup", onUp, true);
  el.addEventListener("wheel", onWheel, { capture: true, passive: !frames });
  el.addEventListener("keydown", onKey, true);
  el.addEventListener("contextmenu", onMenu, true);
  const stop = () => {
    flushTyped();
    if (typedTimer) clearTimeout(typedTimer);
    // spelled out: Node's EventTarget (tests) doesn't take a bare `true` here
    const capture = { capture: true };
    el.removeEventListener("pointerdown", onDown, capture);
    win.removeEventListener("pointerup", onUp, capture);
    el.removeEventListener("wheel", onWheel, capture);
    el.removeEventListener("keydown", onKey, capture);
    el.removeEventListener("contextmenu", onMenu, capture);
  };
  return { stop, flush: flushTyped };
}
