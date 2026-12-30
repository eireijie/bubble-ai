/**
 * Where an agent's marks and words go over a view of its screen, drawn as the Mac app draws them on a
 * person's own (apps/desktop/src/work-marks.js): a ring 5 px outside the thing, a looser circle, a line under,
 * an arrow, and the agent's pointer with its bubble and words beside the thing, never over it and never out of
 * the view. A view can be much smaller than a screen, so where the Mac only tries a thing's corners, this also
 * tries the middles of its edges, and keeps words off the other marks too when there's a way. `differ` outlines both places, joined by a line, with one label. Pure, in the view's CSS pixels.
 */
import type { ComputerMark, ScreenPart } from "@bubble-ai/core";
import { onView, type Box, type Point, type Rect, type Size } from "../components/pointing/geometry.ts";

export type ViewMark = Omit<ComputerMark, "at" | "from" | "and"> & { rect: Rect; from?: Rect; and?: Rect };
export type Side = "br" | "bl" | "tr" | "tl";

export interface Layout {
  rings: { id: string; kind: "box" | "circle" | "underline"; box: Rect }[];
  /** svg paths */
  arrows: { id: string; d: string }[];
  /** the thin line between the two places of a `differ` */
  joins: { id: string; d: string }[];
  pointer: { id: string; tip: Point; side: Side; words: { x: number; y: number; width: number; label: string } | null } | null;
  /** the words of the marks the pointer isn't at */
  notes: { id: string; x: number; y: number; width: number; label: string }[];
}

/** Marks as fractions of the screen → the view's pixels, over the picture as it's shown. */
export function inView(marks: ComputerMark[], picture: Box, layer: Box, scale: number): ViewMark[] {
  const at = (p: ScreenPart) => onView(p, picture, { width: 1, height: 1 }, layer, scale);
  return marks.map(({ at: place, from, and, ...m }) => ({ ...m, rect: at(place), ...(from ? { from: at(from) } : {}), ...(and ? { and: at(and) } : {}) }));
}

const TAG = 30;
const BUBBLE = 30;
const EDGE = 4;
/** When there's no room beside a thing for all of a label, it's cut to this, then this. */
const SHORTER = [180, 120];

const centre = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const grow = (r: Rect, x: number, y = x): Rect => ({ x: r.x - x, y: r.y - y, width: r.width + 2 * x, height: r.height + 2 * y });
const within = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));
const union = (a: Rect, b: Rect): Rect => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};
const covers = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const fits = (r: Rect, view: Size, m = EDGE) => r.x >= m && r.y >= m && r.x + r.width <= view.width - m && r.y + r.height <= view.height - m;

/** The box a shape takes: its 2.5 px line 5 px outside the thing, looser for a circle. */
export function around(kind: ComputerMark["kind"], r: Rect): Rect {
  if (kind === "circle") return grow(r, Math.max(10, r.width * 0.18) + 2.5, Math.max(10, r.height * 0.45) + 2.5);
  if (kind === "underline") return { x: r.x - 2, y: r.y + r.height + 4, width: r.width + 4, height: 2.5 };
  return grow(r, 7.5);
}

/** Where the line from `r`'s middle towards `to` leaves `r`, `gap` px further out. */
function edge(r: Rect, to: Point, gap: number): Point {
  const c = centre(r), dx = to.x - c.x, dy = to.y - c.y;
  const k = Math.min(dx ? (r.width / 2 + gap) / Math.abs(dx) : Infinity, dy ? (r.height / 2 + gap) / Math.abs(dy) : Infinity, 1);
  return Number.isFinite(k) ? { x: c.x + dx * k, y: c.y + dy * k } : c;
}

const n = (v: number) => Math.round(v * 10) / 10;

function arrow(m: ViewMark, middle: Point): string {
  let start = m.from && centre(m.from);
  if (!start) {
    // with nowhere to start from, it comes in from the middle of the screen
    const c = centre(m.rect), d = Math.hypot(middle.x - c.x, middle.y - c.y);
    const [ux, uy] = d > 1 ? [(middle.x - c.x) / d, (middle.y - c.y) / d] : [-0.7, -0.7];
    const end = edge(m.rect, middle, 8);
    start = { x: end.x + ux * 70, y: end.y + uy * 70 };
  }
  const b = edge(m.rect, start, 8);
  const a = m.from ? edge(m.from, b, 6) : start;
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const barb = (turn: number) => `${n(b.x - 11 * Math.cos(angle + turn))} ${n(b.y - 11 * Math.sin(angle + turn))}`;
  return `M${n(a.x)} ${n(a.y)}L${n(b.x)} ${n(b.y)}M${barb(0.55)}L${n(b.x)} ${n(b.y)}L${barb(-0.55)}`;
}

/** The two boxes of a `differ`'s places. */
const pair = (m: ViewMark): [Rect, Rect] => [around("box", m.rect), around("box", m.and!)];

/** The line joining the near edges of two boxes; none when they touch. */
function join(a: Rect, b: Rect): { d: string; middle: Point } | null {
  if (covers(a, b)) return null;
  const from = edge(a, centre(b), 0), to = edge(b, centre(a), 0);
  return { d: `M${n(from.x)} ${n(from.y)}L${n(to.x)} ${n(to.y)}`, middle: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 } };
}

/** What a mark's words must stay off. */
function places(m: ViewMark): Rect[] {
  if (m.kind === "differ" && m.and) return pair(m);
  const drawn = m.kind === "box" || m.kind === "circle" || m.kind === "underline";
  return [drawn ? union(around(m.kind, m.rect), m.rect) : m.rect];
}

/** The widths a label may be tried at. */
const widths = (natural: number, view: Size) => {
  const all = Math.min(natural, view.width - 2 * EDGE);
  return [all, ...SHORTER.filter((w) => w < all)];
};

/**
 * Where the pointer's tip goes, and the side for its bubble and words: the first where neither leaves the view
 * nor covers what's marked, the other marks' things (`others`) too if that can be. `natural`: the words' width,
 * 0 with none.
 */
function place(m: ViewMark, natural: number, view: Size, others: Rect[]): { tip: Point; side: Side; words: Rect | null } {
  const avoid = places(m), thing = avoid[0];
  const drawn = m.kind === "box" || m.kind === "circle" || m.kind === "underline" || m.kind === "differ";
  // just past a drawn line's corner; on the thing itself, near its corner, when there is no line
  const inset = (size: number) => (drawn ? -2 : Math.min(6, size / 2));
  const left = thing.x + inset(thing.width), right = thing.x + thing.width - inset(thing.width);
  // over a thing the bubble sits just above the tip, so there the tip stays at its edge
  const top = thing.y + Math.min(2, inset(thing.height)), bottom = thing.y + thing.height - inset(thing.height);
  const tips: Record<Side, Point> = { br: { x: right, y: bottom }, bl: { x: left, y: bottom }, tr: { x: right, y: top }, tl: { x: left, y: top } };
  const middle = thing.x + thing.width / 2;
  const sides = ["br", "bl", "tr", "tl"] as const;
  const layout = (side: Side, tip: Point, under: boolean, width: number) => {
    const below = side[0] === "b", after = side[1] === "r";
    const bubble = { x: after ? tip.x + 18 : tip.x - 34, y: below ? tip.y + 20 : tip.y - 32, width: BUBBLE, height: BUBBLE };
    const words = !width ? null : under
      ? { x: within(bubble.x + 15 - width / 2, EDGE, view.width - width - EDGE), y: below ? bubble.y + 34 : bubble.y - 34, width, height: TAG }
      : { x: after ? bubble.x + 38 : bubble.x - 8 - width, y: bubble.y, width, height: TAG };
    return { side, tip, bubble, words };
  };
  for (const off of others.length ? [[...avoid, ...others], avoid] : [avoid])
    for (const width of natural ? widths(natural, view) : [0])
      for (const c of [...sides.map((side) => ({ side, tip: tips[side] })), ...sides.map((side) => ({ side, tip: { x: middle, y: tips[side].y } }))].flatMap(({ side, tip }) => [layout(side, tip, false, width), layout(side, tip, true, width)])) {
        // the pointer itself may touch the thing; its bubble and words may not
        if (fits({ x: c.tip.x - 2, y: c.tip.y - 2, width: 28, height: 32 }, view, 0) && [c.bubble, c.words].every((r) => !r || (fits(r, view) && !off.some((a) => covers(r, a))))) return c;
      }
  // nowhere clear of it (a thing that fills the view, or half off it): all of it stays in the view
  const tip = { x: within(tips.br.x, 2, view.width - 28), y: within(tips.br.y, 2, view.height - 32) };
  const spot = layout(`${tip.y + 52 > view.height ? "t" : "b"}${tip.x + 50 > view.width ? "l" : "r"}`, tip, true, natural ? widths(natural, view)[0] : 0);
  return { ...spot, words: spot.words && { ...spot.words, y: within(spot.words.y, EDGE, view.height - TAG - EDGE) } };
}

/** A labelled mark the pointer isn't at says its words beside it: under, over, or to a side; off `others` too if it can. */
function note(m: ViewMark, natural: number, view: Size, others: Rect[]): Rect {
  const avoid = places(m), box = m.kind === "underline" ? around(m.kind, m.rect) : avoid[0];
  const line = m.kind === "differ" && m.and ? join(...pair(m)) : null;
  const spots = (width: number) => {
    const x = within(box.x, EDGE, view.width - width - EDGE), y = within(box.y + box.height / 2 - TAG / 2, EDGE, view.height - TAG - EDGE);
    return [
      { x, y: box.y + box.height + 8 },
      { x, y: box.y - TAG - 8 },
      { x: box.x + box.width + 8, y },
      { x: box.x - width - 8, y },
      ...(line ? [{ x: line.middle.x - width / 2, y: line.middle.y - TAG / 2 }] : []),
    ].map((p) => ({ ...p, width, height: TAG }));
  };
  for (const off of others.length ? [[...avoid, ...others], avoid] : [avoid])
    for (const width of widths(natural, view)) {
      const clear = spots(width).find((r) => fits(r, view) && !off.some((a) => covers(r, a)));
      if (clear) return clear;
    }
  const [under, over] = spots(widths(natural, view)[0]);
  return { ...under, y: within(under.y + TAG <= view.height - EDGE ? under.y : over.y, EDGE, view.height - TAG - EDGE) };
}

/** The mark the agent's pointer goes to: the first that only points, else the first. */
export const pointed = <M extends { kind: ComputerMark["kind"] }>(marks: M[]): M | undefined => marks.find((m) => m.kind === "point") ?? marks[0];

/** `picture`: where the screen's picture is in the view. `tag`: how wide a label's tag is. */
export function layoutMarks(marks: ViewMark[], view: Size, picture: Rect, tag: (label: string) => number): Layout {
  const target = pointed(marks);
  const out: Layout = { rings: [], arrows: [], joins: [], pointer: null, notes: [] };
  for (const m of marks) {
    if (m.kind === "arrow") out.arrows.push({ id: m.id, d: arrow(m, centre(picture)) });
    else if (m.kind === "differ" && m.and) {
      const [a, b] = pair(m);
      out.rings.push({ id: m.id, kind: "box", box: a }, { id: `${m.id}+`, kind: "box", box: b });
      const line = join(a, b);
      if (line) out.joins.push({ id: m.id, d: line.d });
    } else if (m.kind !== "point") out.rings.push({ id: m.id, kind: m.kind === "differ" ? "box" : m.kind, box: around(m.kind, m.rect) });
  }
  const others = (m: ViewMark) => marks.filter((x) => x !== m).flatMap(places);
  // the pointer first: its words are the ones that are read, and the rest keep clear of them
  const taken: Rect[] = [];
  if (target) {
    const { tip, side, words } = place(target, target.label ? tag(target.label) : 0, view, others(target));
    out.pointer = { id: target.id, tip, side, words: words && target.label ? { x: words.x, y: words.y, width: words.width, label: target.label } : null };
    // the bubble rides below or above the tip, to one side of it
    taken.push({ x: side[1] === "r" ? tip.x : tip.x - 34, y: side[0] === "b" ? tip.y : tip.y - 32, width: 48, height: side[0] === "b" ? 50 : 32 }, ...(words ? [words] : []));
  }
  for (const m of marks) {
    if (m === target || !m.label) continue;
    const at = note(m, tag(m.label), view, [...others(m), ...taken]);
    out.notes.push({ id: m.id, x: at.x, y: at.y, width: at.width, label: m.label });
    taken.push(at);
  }
  return out;
}

/** Gliding to a new thing takes 220 to 420 ms, by how far it is, as on the Mac. */
export const glideMs = (from: Point, to: Point) => Math.round(220 + Math.min(1, Math.hypot(to.x - from.x, to.y - from.y) / 1000) * 200);
