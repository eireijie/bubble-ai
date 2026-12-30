/**
 * An agent's marks over a live view of its computer. The layer takes no pointer and says each set's words once to
 * screen readers. While it has marks it looks now and then at the picture under each, and takes down the ones
 * whose thing has gone (marksChange.ts). One for each screen: it's keyed by computer and screen.
 */
import { useEffect, useLayoutEffect, useReducer, useRef, useState, type CSSProperties } from "react";
import { Bubble } from "../components/Bubble.tsx";
import { agentColor } from "../components/ui.tsx";
import type { Picture } from "../components/pointing/PointingLayer.tsx";
import { useStore } from "../store.ts";
import { useMotionReduced } from "../theme.ts";
import { bases, screenKey, takeDown, useMarksOn } from "./marks.ts";
import { areaFor, lookAt, LOOK_MS, watched, type Watched } from "./marksChange.ts";
import { glideMs, inView, layoutMarks, type Side } from "./marksLayout.ts";
import "./marks.css";

interface Props {
  computerId: string;
  /** the agent whose own screen this is; null on a computer's one screen */
  screen: string | null;
  picture(): Picture | null;
  /** you're pointing at things: the marks are out of the way, and still watched */
  hidden?: boolean;
}

/** How wide each label's tag is, from the font it's set in: known before it's drawn, so it's placed once. */
function tagWidths(at: HTMLElement): (label: string) => number {
  const text = document.createElement("canvas").getContext?.("2d");
  if (text) text.font = `600 13px ${getComputedStyle(at).fontFamily}`;
  // 12 px each side, a label at most 320, and a little over so rounding never cuts the last letter
  return (label) => Math.min(320, Math.ceil(text?.measureText(label).width ?? label.length * 7)) + 26;
}

/** The bubble's eyes look back at what it points at (yaw right, pitch up, roll). */
const LOOK: Record<Side, [number, number, number]> = { br: [-30, 24, 0], bl: [30, 24, 0], tr: [-30, -24, 0], tl: [30, -24, 0] };

export function MarksLayer({ computerId, screen, picture, hidden }: Props) {
  const set = useMarksOn(screenKey(computerId, screen));
  const agent = useStore((s) => s.agents.find((a) => a.id === set?.agentId));
  const reduced = useMotionReduced();
  const root = useRef<HTMLDivElement>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const latest = useRef(picture);
  latest.current = picture;
  const labels = set?.marks.flatMap((m) => m.label ?? []) ?? [];

  // the layer is measured once it's there
  useLayoutEffect(() => {
    if (set && !hidden) redraw();
  }, [set, hidden]);

  // the picture moves when the view or the screen changes size
  useEffect(() => {
    if (!set) return;
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => redraw());
    if (root.current) watch?.observe(root.current);
    const shown = latest.current()?.el;
    if (shown) watch?.observe(shown);
    window.addEventListener("resize", redraw);
    window.addEventListener("scroll", redraw, true);
    return () => {
      watch?.disconnect();
      window.removeEventListener("resize", redraw);
      window.removeEventListener("scroll", redraw, true);
    };
  }, [set?.id]);

  useEffect(() => {
    if (!set) return;
    const seen = new Map<string, Watched>();
    let canvas: HTMLCanvasElement | null = null;
    const timer = setInterval(() => {
      const shot = document.visibilityState === "visible" ? latest.current() : null;
      if (!shot) return;
      const over: string[] = [];
      for (const mark of set.marks) {
        const places = mark.and ? [mark.at, mark.and] : [mark.at];
        places.forEach((place, i) => {
          const look = lookAt(shot.el, areaFor(place, shot.size), (canvas ??= document.createElement("canvas")));
          if (!look) return;
          const key = `${set.id}/${mark.id}/${i}/${look.source}`;
          const was = seen.get(key) ?? { off: 0 };
          const { next, gone } = watched({ ...was, base: was.base ?? bases.get(key) }, look.cells);
          seen.set(key, next);
          if (next.base) bases.set(key, next.base);
          if (gone) over.push(mark.id);
        });
      }
      if (over.length) takeDown(computerId, screen, set.id, over);
    }, LOOK_MS);
    return () => clearInterval(timer);
  }, [set]);

  const shot = set && !hidden ? picture() : null;
  const layer = root.current?.getBoundingClientRect();
  const width = root.current?.offsetWidth ?? 0, height = root.current?.offsetHeight ?? 0;
  let drawn = null;
  if (set && shot && layer && width && shot.box.width) {
    const scale = layer.width / width;
    const shown = { x: (shot.box.left - layer.left) / scale, y: (shot.box.top - layer.top) / scale, width: shot.box.width / scale, height: shot.box.height / scale };
    drawn = layoutMarks(inView(set.marks, shot.box, layer, scale), { width, height }, shown, tagWidths(root.current!));
  }
  const pointer = drawn?.pointer;

  // it glides from where it was to another thing; the same thing shown at another size, it's simply there
  const was = useRef<{ key: string; tip: { x: number; y: number }; ms: number } | null>(null);
  const key = set && pointer ? `${set.id}/${pointer.id}` : null;
  const last = was.current;
  const still = !!pointer && !!last && last.tip.x === pointer.tip.x && last.tip.y === pointer.tip.y;
  const ms = !pointer || !last || reduced ? 0 : still ? last.ms : last.key === key ? 0 : glideMs(last.tip, pointer.tip);
  useLayoutEffect(() => {
    was.current = key && pointer ? { key, tip: pointer.tip, ms } : null;
  });

  const box = (r: { x: number; y: number; width: number; height: number }) => ({ left: r.x, top: r.y, width: r.width, height: r.height });
  return (
    <div ref={root} className="cm" style={set && ({ "--c": agentColor(agent) } as CSSProperties)} data-testid="computer-marks">
      {drawn && (
        <div aria-hidden>
          {drawn.rings.map((r) => (
            <div key={r.id} className={r.kind === "underline" ? "cm-line" : `cm-ring is-${r.kind}`} data-mark={r.id} style={box(r.box)} />
          ))}
          {!!(drawn.arrows.length || drawn.joins.length) && (
            <svg className="cm-paths">
              {drawn.arrows.map((a) => <path key={a.id} className="cm-arrow" data-mark={a.id} d={a.d} />)}
              {drawn.joins.map((j) => <path key={j.id} className="cm-join" data-mark={j.id} d={j.d} />)}
            </svg>
          )}
          {drawn.notes.map((t) => (
            <span key={t.id} className="cm-tag" data-note={t.id} style={{ left: t.x, top: t.y, width: t.width }}>
              <b>{t.label}</b>
            </span>
          ))}
          {pointer && (
            <span className="cm-ptr" data-side={pointer.side} data-mark={pointer.id} style={{ transform: `translate(${pointer.tip.x}px, ${pointer.tip.y}px)`, transitionDuration: `${ms}ms` }}>
              <svg width={26} height={30} viewBox="0 0 22 26">
                <path d="M2 2l6.5 20 3.6-8.2L20 10z" />
              </svg>
              <span className="cm-ptr-bub">
                <Bubble key={pointer.side} look={agent?.settings?.appearance} seed={agent?.handle} size={30} animate={false} follow={false} label="" face="neutral" pose={LOOK[pointer.side]} />
              </span>
              {pointer.words && (
                <span className="cm-tag" style={{ left: pointer.words.x - pointer.tip.x, top: pointer.words.y - pointer.tip.y, width: pointer.words.width }}>
                  <b>{pointer.words.label}</b>
                </span>
              )}
            </span>
          )}
        </div>
      )}
      <p className="sr-only" role="status">{labels.join(". ")}</p>
    </div>
  );
}
