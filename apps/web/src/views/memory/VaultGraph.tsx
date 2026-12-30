import { useEffect, useLayoutEffect, useMemo, useRef, type MutableRefObject, type ReactNode } from "react";
import { motionReduced } from "../../theme.ts";
import { keep, recall } from "../vault/kept.ts";
import { Settler, WIDER, dotsOf, edgeOf, hold, layPlaces, pickNames, type Box, type Circle, type Dot, type Link } from "./graphLayout.ts";

/** One place in the picture: whose notes, its face, and its colour (a CSS colour; the app's own, or the agent's). */
export interface GraphPlace {
  key: string;
  name: string;
  face: ReactNode;
  color: string;
  /** what pressing its picture does, for a screen reader */
  hint: string;
}
export interface GraphNote {
  id: string;
  path: string | null;
  title: string;
  place: string;
  links: number;
}
export interface GraphView {
  /** everything back in view */
  fit: () => void;
  /** one place, close up */
  show: (place: string) => void;
  /** a card came up over the bottom of the picture (`card`: where, on screen; null: it's gone): what it's about slides out from under it */
  clear: (about: { note?: string | null; place?: string | null }, card: DOMRect | null) => void;
}

interface Cam {
  x: number;
  y: number;
  k: number;
}
/** a face is 40 px across before zooming, and its name (always the same size) is under it */
const FACE = 40;
const NAME = 20;
const faceSize = (k: number) => Math.max(0.6, Math.min(1.15, k));

/**
 * Everyone's notes in one picture (board Memory): a soft round place for each person, agent and
 * shared folder with its face in the middle, notes as small dots, thin links. Drag to move around,
 * scroll or pinch to zoom, drag a dot to put it elsewhere in its place. It's drawn on a canvas, only
 * when something changes; the faces are real buttons over it. The tree beside it is the way in for
 * the keyboard and for people who can't see it.
 */
export function VaultGraph({
  notes,
  links,
  places,
  picked,
  lit,
  ringed,
  view,
  onPick,
  onOpen,
  onPlace,
  chosen,
  label,
}: {
  notes: GraphNote[];
  links: { source: string; target: string }[];
  places: GraphPlace[];
  /** the note whose card is up */
  picked: string | null;
  /** when set, only these stay bright (what an agent can read, what a search found) */
  lit: Set<string> | null;
  /** the notes an agent starts every chat with */
  ringed: Set<string> | null;
  view?: MutableRefObject<GraphView | null>;
  onPick: (id: string | null) => void;
  onOpen: (id: string) => void;
  onPlace: (key: string) => void;
  /** the place that's picked (an agent) */
  chosen: string | null;
  label: string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const faces = useRef(new Map<string, HTMLButtonElement>());
  const st = useRef({
    circles: [] as Circle[],
    at: new Map<string, Circle>(),
    dots: [] as Dot[],
    by: new Map<string, Dot>(),
    links: [] as Link[],
    near: new Map<string, Set<string>>(),
    settler: null as Settler | null,
    cam: { x: 0, y: 0, k: 1 } as Cam,
    /** the zoom that shows everything: names and dots go by how far in from it you are */
    fitted: 1,
    moved: false,
    /** how far everything is pushed up to keep what a card is about in sight */
    lift: 0,
    size: { w: 0, h: 0 },
    hover: null as string | null,
    colors: null as { place: Map<string, string>; ink: string; muted: string; accent: string; panel: string; dark: boolean } | null,
    frame: 0,
    wide: new Map<string, number>(),
    draw: () => {},
  }).current;
  const props = useRef({ picked, lit, ringed, onPick, onOpen, places });
  props.current = { picked, lit, ringed, onPick, onOpen, places };
  // which notes and links there are, as one word: the layout is only done again when that changes
  const shape = useMemo(() => `${places.map((p) => p.key).join()}|${notes.map((n) => `${n.id}:${n.links}`).join()}|${links.length}`, [notes, links, places]);

  const camFor = (box: { x0: number; y0: number; x1: number; y1: number }, most: number): Cam => {
    const { w, h } = st.size;
    const pad = w < 500 ? 10 : 24;
    const k = Math.max(0.05, Math.min(most, (w - pad * 2) / (box.x1 - box.x0), (h - pad * 2) / (box.y1 - box.y0)));
    return { k, x: (-(box.x0 + box.x1) / 2) * k, y: (-(box.y0 + box.y1) / 2) * k };
  };
  const fit = () => {
    if (!st.size.w || !st.circles.length) return;
    const cam = camFor(edgeOf(st.circles), 1.35);
    st.fitted = cam.k;
    if (!st.moved) st.cam = cam;
  };

  // ---- drawing -----------------------------------------------------------------------------------
  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext("2d")!;
    const readColors = () => {
      const css = getComputedStyle(el);
      const v = (name: string) => css.getPropertyValue(name).trim();
      const solve = (color: string) => {
        probe.current!.style.color = color;
        return getComputedStyle(probe.current!).color;
      };
      st.colors = { place: new Map(props.current.places.map((p) => [p.key, solve(p.color)])), ink: v("--ink"), muted: v("--muted"), accent: v("--wisp-strong"), panel: v("--panel"), dark: document.documentElement.dataset.mode === "dark" };
    };

    const paint = () => {
      st.frame = 0;
      if (st.settler && !st.settler.done) {
        const still = motionReduced();
        st.settler.run(still ? 14 : 7);
        st.draw();
        // reduced motion: nothing is shown moving, only where it ends up
        if (still && !st.settler.done) return;
        if (st.settler.done) keep("graph:spots", new Map([...(recall<Map<string, { x: number; y: number }>>("graph:spots") ?? []), ...st.dots.map((d) => [d.id, { x: d.x, y: d.y }] as const)]));
      }
      if (!st.colors) readColors();
      const c = st.colors!;
      const { w, h } = st.size;
      const { k } = st.cam;
      const { lit, ringed, picked } = props.current;
      const dpr = window.devicePixelRatio || 1;
      const sx = (x: number) => w / 2 + st.cam.x + x * k;
      const sy = (y: number) => h / 2 + st.cam.y - st.lift + y * k;
      // dots stay between 2 and 4 px at rest, and grow gently as you come closer
      const grow = Math.max(0.72, Math.min(1.7, Math.sqrt(k)));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const focus = st.hover;
      const near = focus ? st.near.get(focus) : null;
      const bright = (d: Dot) => (focus ? d.id === focus || !!near?.has(d.id) : !lit || lit.has(d.id));
      const litPlaces = lit && new Set(st.dots.filter((d) => lit.has(d.id)).map((d) => d.place));
      const dim = (key: string) => !!litPlaces && !litPlaces.has(key) && props.current.places.length > 0;

      for (const p of st.circles) {
        ctx.globalAlpha = (c.dark ? 0.05 : 0.09) * (dim(p.key) ? 0.4 : 1);
        ctx.fillStyle = c.place.get(p.key) ?? c.muted;
        ctx.beginPath();
        ctx.ellipse(sx(p.x), sy(p.y), p.r * WIDER * k, p.r * k, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      const spot = new Map(st.dots.map((d) => {
        const p = st.at.get(d.place)!;
        return [d, { x: sx(p.x + d.x), y: sy(p.y + d.y) }] as const;
      }));

      // links: one stroke for the quiet ones, one for the bright ones
      ctx.lineWidth = 0.8;
      for (const strong of [false, true]) {
        ctx.beginPath();
        for (const l of st.links) {
          const on = focus ? l.source.id === focus || l.target.id === focus : bright(l.source) && bright(l.target);
          if (on !== strong) continue;
          const [a, b] = [spot.get(l.source)!, spot.get(l.target)!];
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
        }
        ctx.strokeStyle = c.ink;
        // the more links there are, the fainter each one, so a crowd stays a haze and not a wall
        const many = Math.max(0.2, Math.min(1, Math.sqrt(160 / Math.max(1, st.links.length))) * Math.min(2, Math.max(1, k / st.fitted)));
        ctx.globalAlpha = strong ? (focus ? 0.5 : (c.dark ? 0.16 : 0.2) * Math.min(1, many)) : (c.dark ? 0.04 : 0.06) * Math.min(1, many);
        ctx.stroke();
      }

      // dots: a stroke of paint per colour and brightness, not one per dot
      const pots = new Map<string, { color: string; alpha: number; hollow: boolean; dots: Dot[] }>();
      for (const d of st.dots) {
        // pointing at a note only quiets the rest for a moment; an agent's view tells what it can't open
        const alpha = bright(d) ? 0.9 : focus ? 0.34 : 0.16;
        const key = `${d.place}|${alpha}|${d.path ? 1 : 0}`;
        const pot = pots.get(key);
        if (pot) pot.dots.push(d);
        else pots.set(key, { color: c.place.get(d.place) ?? c.muted, alpha, hollow: !d.path, dots: [d] });
      }
      for (const pot of pots.values()) {
        ctx.globalAlpha = pot.alpha;
        ctx.beginPath();
        for (const d of pot.dots) {
          const { x, y } = spot.get(d)!;
          if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
          ctx.moveTo(x + d.r * grow, y);
          ctx.arc(x, y, d.r * grow, 0, Math.PI * 2);
        }
        if (pot.hollow) {
          ctx.strokeStyle = pot.color;
          ctx.lineWidth = 1.1;
          ctx.stroke();
        } else {
          ctx.fillStyle = pot.color;
          ctx.fill();
        }
      }

      // rings: what an agent starts with, the note whose card is up, the one under the pointer
      const ring = (d: Dot | undefined, color: string, width: number, room: number) => {
        if (!d) return;
        const { x, y } = spot.get(d)!;
        ctx.beginPath();
        ctx.arc(x, y, d.r * grow + room, 0, Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.stroke();
      };
      ctx.globalAlpha = 1;
      ringed?.forEach((id) => ring(st.by.get(id), c.accent, 2, 4.6));
      if (picked) ring(st.by.get(picked), c.ink, 1.6, ringed?.has(picked) ? 7.6 : 4);
      if (focus && focus !== picked) ring(st.by.get(focus), c.muted, 1.2, 3.4);

      // the faces: their size follows the zoom a little, so they never cover a small picture
      const size = faceSize(k);
      const blocked: Box[] = [];
      for (const p of st.circles) {
        const face = faces.current.get(p.key);
        const [x, y] = [sx(p.x), sy(p.y)];
        const half = (FACE / 2) * size;
        if (face) {
          face.style.setProperty("--face", String(size));
          face.style.transform = `translate(${x}px, ${y - half}px) translateX(-50%)`;
          face.style.opacity = dim(p.key) ? "0.35" : "1";
          face.style.visibility = "visible";
        }
        const wide = Math.max(half, (face?.offsetWidth ?? 0) / 2);
        blocked.push({ x0: x - wide - 2, x1: x + wide + 2, y0: y - half - 2, y1: y + half + NAME });
      }

      ctx.font = `400 11.5px "Inter Variable", Inter, -apple-system, system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.lineJoin = "round";
      const wide = (name: string) => {
        const has = st.wide.get(name);
        if (has !== undefined) return has;
        const size = ctx.measureText(name).width;
        st.wide.set(name, size);
        return size;
      };
      const short = (name: string) => (name.length > 34 ? `${name.slice(0, 22)}…${name.slice(-9)}` : name);
      const names = pickNames(
        st.dots.filter((d) => (focus ? bright(d) : true)).map((d) => ({ id: d.id, name: short(d.name), links: d.links, r: d.r * grow, place: d.place, room: ringed?.has(d.id) || d.id === picked || d.id === focus ? 5 : 0, ...spot.get(d)! })),
        { zoom: k / st.fitted, wide, blocked, view: { w, h }, first: (id) => (id === focus ? 4 : id === picked ? 3 : ringed?.has(id) ? 2 : near?.has(id) ? 1 : 0) },
      );
      for (const n of names) {
        const on = n.id === focus || n.id === picked || !!ringed?.has(n.id);
        ctx.globalAlpha = bright(st.by.get(n.id)!) || on ? 1 : 0.35;
        ctx.strokeStyle = c.panel;
        ctx.lineWidth = 3;
        ctx.strokeText(n.name, n.x, n.y);
        ctx.fillStyle = on ? c.ink : c.muted;
        ctx.fillText(n.name, n.x, n.y);
      }
      ctx.globalAlpha = 1;
    };
    st.draw = () => {
      st.frame ||= requestAnimationFrame(paint);
    };
    // light, dark and a new theme repaint in their colours
    const repaint = () => {
      st.colors = null;
      st.draw();
    };
    const theme = new MutationObserver(repaint);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode", "data-theme"] });
    const resize = new ResizeObserver(() => {
      const r = wrap.current!.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      st.size = { w: r.width, h: r.height };
      el.width = Math.max(1, Math.round(r.width * dpr));
      el.height = Math.max(1, Math.round(r.height * dpr));
      fit();
      cancelAnimationFrame(st.frame);
      paint();
    });
    resize.observe(wrap.current!);
    return () => {
      theme.disconnect();
      resize.disconnect();
      cancelAnimationFrame(st.frame);
      st.frame = 0;
      keep("graph:cam", st.moved ? { cam: st.cam, shape: st.circles.map((p) => p.key).join() } : null);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- where everything is: done again only when notes or places come and go -------------------------
  useLayoutEffect(() => {
    const r = wrap.current!.getBoundingClientRect();
    if (r.width) st.size = { w: r.width, h: r.height };
    const count = new Map<string, number>();
    for (const n of notes) count.set(n.place, (count.get(n.place) ?? 0) + 1);
    st.circles = layPlaces(places.map((p) => ({ key: p.key, count: count.get(p.key) ?? 0 })), st.size.w / (st.size.h || 1) || 1.3);
    st.at = new Map(st.circles.map((p) => [p.key, p]));
    st.dots = dotsOf(notes.filter((n) => st.at.has(n.place)));
    st.by = new Map(st.dots.map((d) => [d.id, d]));
    st.links = links.flatMap((l) => {
      const [source, target] = [st.by.get(l.source), st.by.get(l.target)];
      return source && target ? [{ source, target }] : [];
    });
    st.near = new Map();
    for (const l of st.links)
      for (const [a, b] of [[l.source.id, l.target.id], [l.target.id, l.source.id]] as const) {
        const set = st.near.get(a);
        if (set) set.add(b);
        else st.near.set(a, new Set([b]));
      }
    st.colors = null;
    const was = recall<{ cam: Cam; shape: string } | null>("graph:cam");
    if (!st.moved && was?.shape === st.circles.map((p) => p.key).join()) (st.moved = true), (st.cam = was.cam);
    fit();
    // the face in the middle keeps its size on screen, so a place seen small gives it more room
    st.settler = new Settler(st.circles, st.dots, st.links, ((FACE / 2) * faceSize(st.fitted) + NAME + 8) / st.fitted, recall<Map<string, { x: number; y: number }>>("graph:spots"));
    // most graphs are done before they're first seen; a crowd finishes over the next moments
    st.settler.run(30);
    st.draw();
  }, [shape]); // eslint-disable-line react-hooks/exhaustive-deps

  // the same notes, drawn differently
  useEffect(() => {
    st.colors = null;
    st.draw();
  }, [picked, lit, ringed, places]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!view) return;
    view.current = {
      fit: () => ((st.moved = false), fit(), st.draw()),
      show: (key) => {
        const p = st.at.get(key);
        if (!p) return;
        st.moved = true;
        st.cam = camFor({ x0: p.x - p.r * 1.25, x1: p.x + p.r * 1.25, y0: p.y - p.r * 1.25, y1: p.y + p.r * 1.25 }, 2.4);
        st.draw();
      },
      clear: ({ note, place }, card) => {
        const was = st.lift;
        st.lift = 0;
        const dot = note ? st.by.get(note) : undefined;
        const at = st.at.get(dot?.place ?? place ?? "");
        if (card && at) {
          const r = wrap.current!.getBoundingClientRect();
          const { w, h } = st.size;
          const [x, y] = [w / 2 + st.cam.x + (at.x + (dot?.x ?? 0)) * st.cam.k, h / 2 + st.cam.y + (at.y + (dot?.y ?? 0)) * st.cam.k];
          const room = dot ? 30 : 58;
          const under = x > card.left - r.left - room && x < card.right - r.left + room;
          if (under) st.lift = Math.max(0, y + room - (card.top - r.top));
        }
        if (st.lift !== was) st.draw();
      },
    };
    return () => {
      view.current = null;
    };
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- the pointer: move around, zoom, drag a dot, point, press ---------------------------------------
  useEffect(() => {
    const el = canvas.current!;
    const box = () => el.getBoundingClientRect();
    const world = (cx: number, cy: number) => {
      const r = box();
      return { x: (cx - r.left - st.size.w / 2 - st.cam.x) / st.cam.k, y: (cy - r.top - st.size.h / 2 - st.cam.y + st.lift) / st.cam.k };
    };
    const dotAt = (cx: number, cy: number, slop: number): Dot | null => {
      const p = world(cx, cy);
      let best: Dot | null = null;
      let near = Infinity;
      for (const d of st.dots) {
        const at = st.at.get(d.place)!;
        const far = Math.hypot(at.x + d.x - p.x, at.y + d.y - p.y) * st.cam.k - d.r;
        if (far < slop && far < near) (best = d), (near = far);
      }
      return best;
    };
    const zoomTo = (cx: number, cy: number, k: number) => {
      const r = box();
      const next = Math.max(st.fitted * 0.6, Math.min(Math.max(4, st.fitted * 8), k));
      const [px, py] = [cx - r.left - st.size.w / 2, cy - r.top - st.size.h / 2 + st.lift];
      // what's under the pointer stays under it
      st.cam = { k: next, x: px - ((px - st.cam.x) * next) / st.cam.k, y: py - ((py - st.cam.y) * next) / st.cam.k };
      st.moved = true;
      st.draw();
    };
    const hover = (id: string | null) => {
      if (st.hover === id) return;
      st.hover = id;
      el.style.cursor = id ? "pointer" : "grab";
      st.draw();
    };

    const fingers = new Map<number, { x: number; y: number }>();
    let drag: { dot: Dot; x: number; y: number; on: boolean } | null = null;
    let pan: { x: number; y: number; cam: Cam; on: boolean } | null = null;
    let pinch: { far: number; k: number } | null = null;

    const down = (e: PointerEvent) => {
      if (e.button) return;
      el.setPointerCapture(e.pointerId);
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (fingers.size === 2) {
        const [a, b] = [...fingers.values()];
        pinch = { far: Math.hypot(a!.x - b!.x, a!.y - b!.y) || 1, k: st.cam.k };
        drag = pan = null;
        return;
      }
      const dot = dotAt(e.clientX, e.clientY, e.pointerType === "mouse" ? 7 : 16);
      if (dot) drag = { dot, x: e.clientX, y: e.clientY, on: false };
      else (pan = { x: e.clientX, y: e.clientY, cam: { ...st.cam }, on: false }), (el.style.cursor = "grabbing");
    };
    const move = (e: PointerEvent) => {
      if (!fingers.has(e.pointerId)) {
        if (e.pointerType === "mouse") hover(dotAt(e.clientX, e.clientY, 7)?.id ?? null);
        return;
      }
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && fingers.size === 2) {
        const [a, b] = [...fingers.values()];
        return zoomTo((a!.x + b!.x) / 2, (a!.y + b!.y) / 2, (pinch.k * Math.hypot(a!.x - b!.x, a!.y - b!.y)) / pinch.far);
      }
      const held = drag ?? pan;
      if (!held || (!held.on && Math.hypot(e.clientX - held.x, e.clientY - held.y) < 4)) return;
      held.on = true;
      if (drag) {
        // a dot goes where it's put, but not out of its place: whose note it is hasn't changed
        const at = st.at.get(drag.dot.place)!;
        const p = world(e.clientX, e.clientY);
        drag.dot.x = p.x - at.x;
        drag.dot.y = p.y - at.y;
        hold(drag.dot, 28, at.r - 12);
      } else if (pan) {
        st.cam = { ...st.cam, x: pan.cam.x + e.clientX - pan.x, y: pan.cam.y + e.clientY - pan.y };
        st.moved = true;
      }
      st.draw();
    };
    const up = (e: PointerEvent) => {
      if (!fingers.delete(e.pointerId)) return;
      if (pinch) {
        if (fingers.size < 2) pinch = null;
        return;
      }
      if (e.type === "pointerup") {
        if (drag && !drag.on) props.current.onPick(drag.dot.id);
        else if (drag?.on) keep("graph:spots", new Map([...(recall<Map<string, { x: number; y: number }>>("graph:spots") ?? []), [drag.dot.id, { x: drag.dot.x, y: drag.dot.y }]]));
        else if (pan && !pan.on) props.current.onPick(null);
      }
      drag = pan = null;
      el.style.cursor = st.hover ? "pointer" : "grab";
    };
    const twice = (e: MouseEvent) => {
      const dot = dotAt(e.clientX, e.clientY, 7);
      if (dot) props.current.onOpen(dot.id);
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomTo(e.clientX, e.clientY, st.cam.k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)));
    };
    const leave = () => hover(null);
    el.style.cursor = "grab";
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("pointerleave", leave);
    el.addEventListener("dblclick", twice);
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("pointerleave", leave);
      el.removeEventListener("dblclick", twice);
      el.removeEventListener("wheel", wheel);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={wrap} className="absolute inset-0 overflow-hidden">
      <canvas ref={canvas} role="img" aria-label={label} className="absolute inset-0 size-full" style={{ touchAction: "none" }} />
      <span ref={probe} aria-hidden className="hidden" />
      {places.map((p) => (
        <button
          key={p.key}
          type="button"
          ref={(el) => {
            if (el) faces.current.set(p.key, el);
            else faces.current.delete(p.key);
          }}
          aria-label={`${p.name}: ${p.hint}`}
          aria-pressed={chosen === p.key}
          onClick={() => onPlace(p.key)}
          className="vg-face"
          style={{ visibility: "hidden" }}
        >
          <span aria-hidden className="vg-pic">
            <span>{p.face}</span>
          </span>
          <span aria-hidden>{p.name}</span>
        </button>
      ))}
    </div>
  );
}
