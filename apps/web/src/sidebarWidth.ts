/**
 * The desktop sidebar's width (2026-11-22 "Bubble AI, decluttered"): always docked, dragged wider or
 * narrower by its edge, and it stays where it's left. Below SNAP it snaps to a rail of ghosts.
 * The width and whether it's collapsed are remembered on this device.
 */
export const SIDEBAR = {
  /** the narrow strip: 52px tiles, and room for the Mac app's window buttons (main.cjs centres them over it) */
  rail: 82,
  min: 256,
  max: 480,
  /** double-click the edge */
  default: 300,
  /** dragged under this, it snaps to the rail; pulled back past it, it springs to min */
  snap: 168,
  /** once open, a drag has to come back this far under `snap` to close again, so it never flickers */
  slack: 24,
  /** arrow keys on the edge */
  step: 16,
  /** windows narrower than this show the rail until there's room again (the saved width is kept) */
  roomy: 960,
} as const;

/** Grok Bot-measured motion: opening settles fast-then-slow, closing is quicker. */
export const SIDEBAR_EASE = "cubic-bezier(.165,.84,.44,1)";
export const SIDEBAR_OPEN_MS = 200;
export const SIDEBAR_CLOSE_MS = 100;

/** "2": the first key held widths chosen around the old 260px default (and was written on every load). */
const KEY = "wisp.sidebar2";

/** Collapse or expand the sidebar from anywhere (search, a shortcut); the sidebar listens for it. */
export const SIDEBAR_TOGGLE = "wisp:sidebar-toggle";
export function toggleSidebar(): void {
  window.dispatchEvent(new Event(SIDEBAR_TOGGLE));
}

export interface SidebarState {
  /** the width it has when it isn't collapsed */
  width: number;
  collapsed: boolean;
}

export function clampWidth(w: number): number {
  if (!Number.isFinite(w)) return SIDEBAR.default;
  return Math.max(SIDEBAR.min, Math.min(SIDEBAR.max, Math.round(w)));
}

/** Where the edge lands while dragging, from the pointer's distance to the sidebar's left edge. `open`: the list is showing now. */
export function dragWidth(x: number, open = false): number {
  return x < SIDEBAR.snap - (open ? SIDEBAR.slack : 0) ? SIDEBAR.rail : clampWidth(x);
}

export interface DragOptions {
  pointerId: number;
  /** the sidebar's left edge */
  left: number;
  /** its width when the edge was grabbed */
  width: number;
  /** each new width; `jumped` when it crosses between the rail and the list */
  onWidth: (width: number, jumped: boolean) => void;
  /** once, when the drag is over: where the edge was left, or null if it never moved */
  onEnd: (width: number | null) => void;
}

/**
 * One drag of the edge, from the press until it ends. It listens on the whole window, and ends on
 * release, cancel, the handle losing the pointer, the window losing focus, or a move with the button
 * already up: a release that never arrives can't leave the drag stuck. Returns a way to end it now.
 */
export function followDrag(win: EventTarget, handle: EventTarget, o: DragOptions): () => void {
  let width = o.width;
  let moved = false;
  let over = false;
  const mine = (e: Event) => (e as PointerEvent).pointerId === o.pointerId;
  const move = (e: Event) => {
    if (!mine(e)) return;
    const { clientX, buttons } = e as PointerEvent;
    if (!(buttons & 1)) return end();
    const next = dragWidth(clientX - o.left, width > SIDEBAR.rail);
    if (!moved && next === o.width) return;
    const jumped = (width <= SIDEBAR.rail) !== (next <= SIDEBAR.rail);
    moved = true;
    width = next;
    o.onWidth(next, jumped);
  };
  const up = (e: Event) => {
    if (mine(e)) end();
  };
  // the window in the capture phase, so nothing on the page can swallow them
  const listeners: [EventTarget, string, (e: Event) => void, boolean][] = [
    [win, "pointermove", move, true],
    [win, "pointerup", up, true],
    [win, "pointercancel", up, true],
    [handle, "lostpointercapture", up, false],
    // not capture: only the window's own blur, not an element's
    [win, "blur", () => end(), false],
  ];
  const end = () => {
    if (over) return;
    over = true;
    for (const [at, type, fn, capture] of listeners) at.removeEventListener(type, fn, { capture });
    o.onEnd(moved ? width : null);
  };
  for (const [at, type, fn, capture] of listeners) at.addEventListener(type, fn, { capture });
  return end;
}

/** After a drag ends at `w`: a full width is kept; the rail collapses and keeps the last full width. */
export function settle(prev: SidebarState, w: number): SidebarState {
  return w <= SIDEBAR.rail ? { width: prev.width, collapsed: true } : { width: clampWidth(w), collapsed: false };
}

/** The arrow keys on the focused edge: 16 px a press, and past the narrowest it collapses. */
export function stepWidth(s: SidebarState, dir: -1 | 1): SidebarState {
  if (s.collapsed) return dir > 0 ? { width: SIDEBAR.min, collapsed: false } : s;
  const next = s.width + dir * SIDEBAR.step;
  if (next < SIDEBAR.min) return { width: s.width, collapsed: true };
  return { width: clampWidth(next), collapsed: false };
}

export function loadSidebar(): SidebarState {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<SidebarState> | null;
    if (raw && typeof raw === "object") return { width: clampWidth(Number(raw.width ?? SIDEBAR.default)), collapsed: raw.collapsed === true };
  } catch {}
  return { width: SIDEBAR.default, collapsed: false };
}

export function saveSidebar(s: SidebarState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ width: clampWidth(s.width), collapsed: s.collapsed }));
  } catch {}
}
