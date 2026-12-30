/**
 * The layer over a live screen while you point (Point and Chat). It takes every pointer, wheel and key
 * event, so nothing reaches the computer, outlines what's under the pointer, numbers what's picked and
 * shows the pill: "Click or drag to pick", Done, Esc. Drawing, it leaves a line of ink under the pointer
 * instead ("Circle or underline something"). The rules are in pointer.ts.
 */
import { useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Loader2 } from "lucide-react";
import type { PickedThing } from "../../desktop.ts";
import { isTopOverlay, useOverlay } from "../../overlays.ts";
import { onView, pinnedOn, pointerOn, type Box, type Rect, type Size } from "./geometry.ts";
import { inspector } from "./inspect.ts";
import { createPointing, MAX_SCREEN_PICKS, type Pointing, type Spot } from "./pointer.ts";
import { snapshotOf } from "./snapshot.ts";
import "./pointing.css";

/** The screen as the page shows it: the element with the picture, where the picture is, the screen's own size. */
export interface Picture {
  el: HTMLCanvasElement | HTMLImageElement;
  box: Box;
  size: Size;
}

interface Props {
  computer: { id: string; name: string };
  /** on the shared computer, whose screen */
  agentId?: string;
  /** by drawing round or under things, not clicking them */
  drawing?: boolean;
  picture(): Picture | null;
  /** `typed`: what they had begun to type, when that was how they finished */
  onDone(picks: PickedThing[], typed: string): void;
  onCancel(): void;
}

export function PointingLayer({ computer, agentId, drawing, picture, onDone, onCancel }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const latest = useRef({ picture, onDone, onCancel, drawing });
  latest.current = { picture, onDone, onCancel, drawing };
  const pointing = useRef<Pointing | null>(null);
  /** they finished by typing: the rest of it is for the message box, never the screen */
  const typing = useRef(false);
  const overlay = useRef(Symbol("pointing")).current;
  const mask = useId().replace(/\W/g, "");
  useOverlay(overlay, "modal");

  useEffect(() => {
    const ask = inspector(computer.id, agentId, () => latest.current.picture()?.size ?? null);
    const p = createPointing({
      computer: { id: computer.id, name: computer.name },
      agentId,
      drawing: () => !!latest.current.drawing,
      screen: () => latest.current.picture()?.size ?? null,
      inspect: ask.at,
      look: ask.look,
      snapshot: () => {
        const shot = latest.current.picture();
        return shot ? snapshotOf(shot.el, shot.size) : null;
      },
      change: redraw,
      done: (things, typed) => {
        typing.current = !!typed;
        latest.current.onDone(things, typed);
      },
      cancel: () => latest.current.onCancel(),
    });
    pointing.current = p;
    redraw();
    return () => p.stop();
  }, []);

  // the picture moves when the view or the screen changes size
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => redraw());
    watch?.observe(el);
    const shown = latest.current.picture()?.el;
    if (shown) watch?.observe(shown);
    window.addEventListener("resize", redraw);
    window.addEventListener("scroll", redraw, true);
    return () => {
      watch?.disconnect();
      window.removeEventListener("resize", redraw);
      window.removeEventListener("scroll", redraw, true);
    };
  }, []);

  // a press begun one way isn't finished the other
  useEffect(() => pointing.current?.abort(), [drawing]);

  // the keyboard is ours while pointing: nothing typed reaches the computer, and Esc only cancels
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const p = pointing.current;
      if (!p || !isTopOverlay(overlay)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.type === "keydown") p.cancel();
        return;
      }
      const t = e.target as Node | null;
      // keys in the bar or a panel beside the screen are theirs
      if (t && t !== document.body && !root.current?.parentElement?.contains(t)) return;
      e.stopPropagation();
      if (e.key === "Shift") return p.shift(e.type === "keydown");
      if (e.type !== "keydown") return;
      const step = e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0;
      // a character typed with AltGr arrives as ctrl+alt on Windows: it's text, not a shortcut
      const letter = e.key.length === 1 && !e.metaKey && (!e.ctrlKey || e.getModifierState?.("AltGraph"));
      // on a button, Enter and Space press that button
      const onButton = t instanceof HTMLButtonElement;
      if (step) p.widen(step);
      else if (e.key === "Backspace" || e.key === "Delete") p.removeLast();
      else if (e.key === "Enter" && !onButton) p.finish();
      else if (letter && !(onButton && e.key === " ")) p.type(e.key);
      else return;
      e.preventDefault();
    };
    const kinds = ["keydown", "keyup", "keypress"] as const;
    for (const kind of kinds) window.addEventListener(kind, onKey, true);
    return () => {
      for (const kind of kinds) window.removeEventListener(kind, onKey, true);
    };
  }, []);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const before = document.activeElement as HTMLElement | null;
    el.focus({ preventScroll: true });
    // the wheel widens and narrows; it never scrolls the computer or the page
    let travel = 0, last = 0;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      travel += e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      if (Math.abs(travel) < 40 || Date.now() - last < 120) return;
      pointing.current?.widen(travel < 0 ? 1 : -1);
      travel = 0;
      last = Date.now();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      // back where they were, unless they've moved on themselves, or are typing (what had focus may be the screen)
      if (!typing.current && before?.isConnected && (!document.activeElement || document.activeElement === document.body || el.contains(document.activeElement))) before.focus({ preventScroll: true });
    };
  }, []);

  const spot = (e: ReactPointerEvent): Spot | null => {
    const shot = latest.current.picture();
    if (!shot) return null;
    const client = { x: e.clientX, y: e.clientY };
    const inside = pointerOn(client, shot.box, shot.size);
    return { at: inside ?? pinnedOn(client, shot.box, shot.size), inside: !!inside, client, shift: e.shiftKey };
  };
  /** The pill's buttons are theirs alone: nothing under them is picked or outlined. */
  const pill = {
    onPointerDown: (e: ReactPointerEvent) => e.stopPropagation(),
    onPointerUp: (e: ReactPointerEvent) => e.stopPropagation(),
    onPointerMove: (e: ReactPointerEvent) => {
      e.stopPropagation();
      pointing.current?.move(null);
    },
  };
  // files dragged here would otherwise be sent to the computer
  const refuse = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const view = pointing.current?.view();
  const shot = picture();
  const layer = root.current?.getBoundingClientRect();
  const width = root.current?.offsetWidth ?? 0, height = root.current?.offsetHeight ?? 0;
  const place = (r: Rect) => (shot && layer && width ? onView(r, shot.box, shot.size, layer, layer.width / width) : null);
  const placed = (rects: (Rect | null | undefined)[]) => rects.flatMap((r) => (r && place(r)) || []);
  const holes = placed([...(view?.picks.map((p) => (p.ink ? null : p.rect)) ?? []), view?.hover?.rect]);
  const inks = [...(view?.picks.flatMap((p) => (p.ink ? [p.ink] : [])) ?? []), ...(view?.ink ? [view.ink] : [])].map((ink) =>
    ink.flatMap((at, i) => {
      const r = place({ ...at, width: 0, height: 0 });
      return r ? [`${i ? "L" : "M"}${r.x} ${r.y}`] : [];
    }).join(""),
  );
  const drag = view?.drag ? place(view.drag) : null;
  const hover = view?.hover ? place(view.hover.rect) : null;

  return (
    <div
      ref={root}
      className="pointing"
      data-secret={view?.hover?.secret || undefined}
      data-drawing={drawing || undefined}
      tabIndex={-1}
      role="application"
      aria-label={`Pointing at ${computer.name}'s screen`}
      onPointerMove={(e) => pointing.current?.move(spot(e))}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        root.current?.focus({ preventScroll: true });
        e.currentTarget.setPointerCapture?.(e.pointerId);
        const s = spot(e);
        if (s) pointing.current?.down(s);
      }}
      onPointerUp={(e) => {
        const s = spot(e);
        if (s) pointing.current?.release(s);
        else pointing.current?.abort();
      }}
      onPointerCancel={() => pointing.current?.abort()}
      onPointerLeave={() => pointing.current?.move(null)}
      onContextMenu={(e) => e.preventDefault()}
      onDragEnter={refuse}
      onDragOver={refuse}
      onDrop={refuse}
    >
      <svg className="pointer-events-none absolute inset-0 size-full" aria-hidden>
        <mask id={mask}>
          <rect width="100%" height="100%" fill="#fff" />
          {[...holes, ...(drag ? [drag] : [])].map((r, i) => <rect key={i} x={r.x} y={r.y} width={r.width} height={r.height} rx={6} fill="#000" />)}
        </mask>
        {/* drawing, what you circle has to be seen */}
        <rect width="100%" height="100%" fill="#000" fillOpacity={drawing ? 0.14 : 0.32} mask={`url(#${mask})`} />
        {[...holes, ...(drag ? [drag] : [])].map((r, i) => (
          <g key={i} fill="none">
            <rect x={r.x} y={r.y} width={r.width} height={r.height} rx={6} stroke="var(--pt-halo)" strokeWidth={4} />
            <rect x={r.x} y={r.y} width={r.width} height={r.height} rx={6} stroke="var(--pt)" strokeWidth={2} />
          </g>
        ))}
        {inks.map((d, i) => (
          <g key={i} className="pointing-ink">
            <path d={d} />
            <path d={d} />
          </g>
        ))}
      </svg>
      {hover && view?.hover && <Tag text={view.hover.tag} box={hover} width={width} height={height} />}
      {view?.picks.map((p) => {
        const at = place({ ...p.at, width: 0, height: 0 });
        return at && (
          <span key={p.n} className="pointing-num" data-pending={p.rect ? undefined : true} style={{ left: Math.max(13, Math.min(width - 13, at.x)), top: Math.max(13, Math.min(height - 13, at.y)) }} aria-hidden>
            {p.n}
          </span>
        );
      })}
      <div className="pointing-pill">
        <span>{view?.full ? `Up to ${MAX_SCREEN_PICKS} at a time` : drawing ? "Circle or underline something" : "Click or drag to pick"}</span>
        {!!view?.picks.length && (
          <button type="button" className="pointing-done" disabled={view.finishing} onClick={() => pointing.current?.finish()} {...pill}>
            {view.finishing ? <Loader2 size={14} className="animate-spin" aria-label="Finishing" /> : "Done"}
          </button>
        )}
        <button type="button" className="pointing-esc" aria-label="Cancel pointing" title="Cancel (Esc)" onClick={() => pointing.current?.settled() && pointing.current.cancel()} {...pill}>
          Esc
        </button>
      </div>
      <p className="sr-only" role="status">{view?.said}</p>
    </div>
  );
}

/** "Button · Export CSV", above the outline's left end; below it, or inside, when there's no room. */
function Tag({ text, box, width, height }: { text: string; box: Rect; width: number; height: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [own, setOwn] = useState(0);
  useLayoutEffect(() => setOwn(ref.current?.offsetWidth ?? 0), [text, width]);
  const above = box.y - 28, below = box.y + box.height + 6;
  const top = above >= 4 ? above : below + 22 <= height - 4 ? below : Math.max(4, box.y + 6);
  return (
    <span ref={ref} className="pointing-tag" style={{ left: Math.max(4, Math.min(box.x, width - own - 4)), top }}>
      {text}
    </span>
  );
}
