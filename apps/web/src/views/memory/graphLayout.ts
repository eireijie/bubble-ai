import { folderSteps } from "./parts.tsx";

/**
 * Where everything sits in the Notes graph, with no drawing in it: a round place for each person,
 * agent and shared folder, its notes as dots inside, and which names fit. The same notes always
 * land in the same spots. One unit is one pixel when the graph isn't zoomed.
 */

/** Whose a note is: "shared", "people/<id>", "agents/<id>", "teams/<name>", or its own top folder ("" for a loose note). */
export function placeOfNote(path: string): string {
  const steps = folderSteps(path.split("/").slice(0, -1).join("/"));
  const top = steps[0] ?? "";
  return (top === "teams" || top === "groups") && steps[1] ? `${top}/${steps[1]}` : top;
}

/** A note's whole file name, as it's written everywhere: "Hollis Mill.md". */
export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export interface Dot {
  id: string;
  /** null for a note that's linked to but not written yet */
  path: string | null;
  name: string;
  place: string;
  links: number;
  /** how big its dot is */
  r: number;
  /** where it is, from the middle of its place */
  x: number;
  y: number;
}
export interface Circle {
  key: string;
  count: number;
  x: number;
  y: number;
  /** half its height; it's drawn a touch wider than tall */
  r: number;
}
export interface Link {
  source: Dot;
  target: Dot;
}
export const WIDER = 1.04;

/** A place grows with its notes, slower the more there are. */
export const placeSize = (count: number) => 48 + 18 * Math.sqrt(count);

/** 2 to 4 px, by how many notes it's linked with; the ones that get a name are a little bigger. */
export const dotSize = (links: number, named: boolean) => (named ? 4.6 : Math.min(3.6, 2.2 + Math.sqrt(links) * 0.45));

/** How many of a place's notes are named before zooming in. */
const namedIn = (count: number) => (count <= 4 ? count : Math.min(4, 1 + Math.round(count / 16)));

/** Clear space between two places. */
const APART = 26;

/** Pull the places in towards the middle one, never letting two touch. `wide` over 1 spreads them sideways. */
function pack(places: Circle[], wide: number): Circle[] {
  const [mid, ...others] = places.map((p) => ({ ...p }));
  if (!mid) return [];
  const untangle = (): boolean => {
    let touched = false;
    const all = [mid, ...others];
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++) {
        const [a, b] = [all[i]!, all[j]!];
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        const far = Math.hypot(dx, dy) || 1;
        const need = (a.r + b.r) * WIDER + APART - far;
        if (need <= 0.01) continue;
        touched = true;
        // the middle one stays put
        const [pa, pb] = i ? [0.5, 0.5] : [0, 1];
        a.x -= (dx / far) * need * pa;
        a.y -= (dy / far) * need * pa;
        b.x += (dx / far) * need * pb;
        b.y += (dy / far) * need * pb;
      }
    return touched;
  };
  for (let step = 0; step < 240; step++) {
    const pull = 0.05 * (1 - step / 240);
    for (const p of others) {
      p.x -= (p.x * pull) / wide;
      p.y -= p.y * pull * wide;
      // the bottom middle is where the card comes up: slide aside
      if (p.y > 0 && Math.abs(p.x) < p.y * 0.6) p.x += (p.x < 0 ? -1 : 1) * 3;
    }
    untangle();
  }
  for (let i = 0; i < 600 && untangle(); i++);
  return [mid, ...others];
}

/**
 * The places, packed around the middle one (Shared) without touching, in the shape that fills this
 * window best. `order` is theirs: yours first, then each agent.
 */
export function layPlaces(places: { key: string; count: number }[], aspect: number): Circle[] {
  if (!places.length) return [];
  const mid = places.find((p) => p.key === "shared") ?? places.reduce((a, b) => (b.count > a.count ? b : a));
  const others = places.filter((p) => p !== mid);
  // around the middle from the top left, clockwise: yours, then the agents in the tree's order
  const spots = others.map((_, i) => (others.length === 1 ? 1.25 : 0.69 + (i / (others.length - 1)) * 1.62) * Math.PI);
  const first = spots.reduce((best, turn, i) => (Math.abs(turn - 1.25 * Math.PI) < Math.abs(spots[best]! - 1.25 * Math.PI) ? i : best), 0);
  const size = placeSize(mid.count);
  const start: Circle[] = [
    { key: mid.key, count: mid.count, r: size, x: 0, y: 0 },
    ...others.map((p, i) => {
      const turn = spots[(first + i) % spots.length]!;
      const r = placeSize(p.count);
      return { key: p.key, count: p.count, r, x: Math.cos(turn) * (size + r + APART) * 1.3, y: Math.sin(turn) * (size + r + APART) * 1.3 };
    }),
  ];
  const shape = aspect || 1.3;
  let best: Circle[] = [];
  let zoom = 0;
  for (const wide of [0.3, 0.45, 0.6, 0.8, 1, 1.25, 1.6]) {
    const tried = pack(start, wide);
    const box = edgeOf(tried);
    const k = Math.min(shape / (box.x1 - box.x0), 1 / (box.y1 - box.y0));
    if (k > zoom) (best = tried), (zoom = k);
  }
  return best;
}

/** Everything's outer edge, with the places as drawn. */
export function edgeOf(places: Circle[]): { x0: number; y0: number; x1: number; y1: number } {
  const box = { x0: -1, y0: -1, x1: 1, y1: 1 };
  for (const p of places) {
    box.x0 = Math.min(box.x0, p.x - p.r * WIDER);
    box.x1 = Math.max(box.x1, p.x + p.r * WIDER);
    box.y0 = Math.min(box.y0, p.y - p.r);
    box.y1 = Math.max(box.y1, p.y + p.r);
  }
  return box;
}

/** The dots for these notes, biggest names marked. Links to a note that isn't shown are left out. */
export function dotsOf(notes: { id: string; path: string | null; title: string; place: string; links: number }[]): Dot[] {
  const byPlace = new Map<string, typeof notes>();
  for (const n of notes) byPlace.set(n.place, [...(byPlace.get(n.place) ?? []), n]);
  return [...byPlace.values()].flatMap((list) => {
    // the most linked first; between equals, by name, so it's always the same ones
    const order = [...list].sort((a, b) => Number(!!b.path) - Number(!!a.path) || b.links - a.links || a.id.localeCompare(b.id));
    const named = namedIn(order.length);
    return order.map((n, i) => ({ id: n.id, path: n.path, name: n.path ? fileName(n.path) : n.title, place: n.place, links: n.links, r: n.path ? dotSize(n.links, i < named) : 2.2, x: 0, y: 0 }));
  });
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
/** a number between -0.5 and 0.5 that's always the same for the same name */
function nudge(name: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1000) / 1000 - 0.5;
}

interface Room {
  dots: Dot[];
  links: Link[];
  /** which way each dot leans, towards the places it's linked with */
  lean: ({ x: number; y: number } | undefined)[];
  hole: number;
  edge: number;
  /** how far apart dots like to be */
  gap: number;
  step: number;
  steps: number;
}

/**
 * Finds each note its spot, a little at a time so the page never waits: `run(ms)` works for about
 * that long and says whether everything has settled. Notes linked inside a place pull together;
 * ones linked to another place lean towards it. None leaves its place or sits under its picture.
 */
export class Settler {
  private rooms: Room[] = [];
  done = false;

  constructor(
    readonly places: Circle[],
    readonly dots: Dot[],
    readonly links: Link[],
    /** half the room the picture in the middle takes */
    hole = 36,
    /** spots to keep, from the last time these notes were laid out */
    before?: Map<string, { x: number; y: number }>,
  ) {
    const at = new Map(places.map((p) => [p.key, p]));
    const group = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
      const list = map.get(key);
      if (list) list.push(value);
      else map.set(key, [value]);
    };
    const mine = new Map<string, Dot[]>();
    for (const d of dots) group(mine, d.place, d);
    const inside = new Map<string, Link[]>();
    const lean = new Map<string, { x: number; y: number }>();
    for (const l of links) {
      if (l.source.place === l.target.place) {
        group(inside, l.source.place, l);
        continue;
      }
      for (const [a, b] of [[l.source, l.target], [l.target, l.source]] as const) {
        const [from, to] = [at.get(a.place)!, at.get(b.place)!];
        const far = Math.hypot(to.x - from.x, to.y - from.y) || 1;
        const was = lean.get(a.id) ?? { x: 0, y: 0 };
        lean.set(a.id, { x: was.x + (to.x - from.x) / far, y: was.y + (to.y - from.y) / far });
      }
    }
    for (const [key, list] of mine) {
      const edge = at.get(key)!.r - 14;
      const room = Math.min(hole, edge * 0.72);
      const gap = Math.min(48, Math.sqrt((edge * edge - room * room) / list.length) * 1.85);
      let fresh = 0;
      list.forEach((d, i) => {
        const was = before?.get(d.id);
        // a sunflower's seeds, shaken a little: even, but not a pattern
        const far = Math.sqrt(room * room + ((i + 0.5) / list.length) * (edge * edge - room * room));
        d.x = was?.x ?? Math.cos(i * GOLDEN + 0.6) * far + nudge(d.id, 1) * gap * 0.6;
        d.y = was?.y ?? Math.sin(i * GOLDEN + 0.6) * far + nudge(d.id, 2) * gap * 0.6;
        if (!was) fresh++;
        hold(d, room, edge);
      });
      // nothing new: everything stays exactly where it was
      if (fresh) this.rooms.push({ dots: list, links: inside.get(key) ?? [], lean: list.map((d) => lean.get(d.id)), hole: room, edge, gap, step: 0, steps: list.length > 800 ? 45 : 90 });
    }
    this.done = !this.rooms.length;
  }

  run(ms: number): boolean {
    const until = performance.now() + ms;
    while (this.rooms.length) {
      const room = this.rooms[0]!;
      relax(room);
      if (++room.step >= room.steps) this.rooms.shift();
      if (performance.now() >= until) break;
    }
    return (this.done = !this.rooms.length);
  }
}

/** One small step: links pull, crowded dots push apart, and nobody leaves the room. Each step is gentler. */
function relax({ dots, links, lean, hole, edge, gap, step, steps }: Room) {
  // the pulling comes first; the last third only evens the dots out, so they fill their place
  const cool = Math.max(0, 1 - step / steps / 0.66);
  const want = gap * 1.1;
  if (cool) for (const l of links) {
    const [a, b] = [l.source, l.target];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const far = Math.hypot(dx, dy) || 0.01;
    if (far < want) continue;
    // a note linked with everything doesn't drag everything onto itself
    // (and in a crowd every pull is gentler, or its middle would clump)
    const pull = ((far - want) / far) * 0.08 * cool * Math.min(1, 250 / dots.length);
    const [pa, pb] = [pull / Math.sqrt(a.links || 1), pull / Math.sqrt(b.links || 1)];
    a.x += dx * pa;
    a.y += dy * pa;
    b.x -= dx * pb;
    b.y -= dy * pb;
  }
  dots.forEach((d, i) => {
    const to = lean[i];
    if (!to || !cool) return;
    const far = Math.hypot(to.x, to.y) || 1;
    d.x += ((to.x / far) * edge * 0.75 - d.x) * 0.03 * cool;
    d.y += ((to.y / far) * edge * 0.75 - d.y) * 0.03 * cool;
  });
  // only the dots in the squares around one can be too close to it
  const wide = Math.ceil((edge * 2) / gap) + 3;
  const cell = (d: Dot) => (Math.floor((d.y + edge) / gap) + 1) * wide + Math.floor((d.x + edge) / gap) + 1;
  const grid = new Map<number, Dot[]>();
  for (const d of dots) {
    const at = cell(d);
    const list = grid.get(at);
    if (list) list.push(d);
    else grid.set(at, [d]);
  }
  for (const d of dots) {
    const at = cell(d);
    for (const next of [at - wide - 1, at - wide, at - wide + 1, at - 1, at, at + 1, at + wide - 1, at + wide, at + wide + 1]) {
      const list = grid.get(next);
      if (!list) continue;
      for (const o of list) {
        if (o.id <= d.id) continue;
        const [dx, dy] = [o.x - d.x, o.y - d.y];
        const far = Math.hypot(dx, dy);
        if (far >= gap) continue;
        const push = far < 0.01 ? 0.5 : ((gap - far) / far) * 0.34;
        const [x, y] = far < 0.01 ? [gap * 0.5, 0] : [dx * push, dy * push];
        d.x -= x;
        d.y -= y;
        o.x += x;
        o.y += y;
      }
    }
  }
  for (const d of dots) hold(d, hole, edge);
}

/** Keep a dot between its place's picture and its edge. */
export function hold(d: { x: number; y: number }, hole: number, edge: number) {
  const far = Math.hypot(d.x, d.y);
  if (far < 0.01) (d.x = hole), (d.y = 0);
  else if (far < hole - 1e-6) (d.x *= hole / far), (d.y *= hole / far);
  else if (far > edge + 1e-6) (d.x *= edge / far), (d.y *= edge / far);
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
/** Slid sideways until it's inside the window. */
const within = (b: Box, w: number): Box => {
  const by = Math.max(4 - b.x0, Math.min(0, w - 4 - b.x1));
  return by ? { ...b, x0: b.x0 + by, x1: b.x1 + by } : b;
};
const touch = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** A grid of what's taken on screen, so a crowd of names is checked against its neighbours only. */
class Taken {
  private cells = new Map<number, Box[]>();
  private each(b: Box, fn: (cell: number) => void) {
    for (let x = Math.floor(b.x0 / 80); x <= Math.floor(b.x1 / 80); x++) for (let y = Math.floor(b.y0 / 80); y <= Math.floor(b.y1 / 80); y++) fn((x + 500) * 10_000 + y + 500);
  }
  add(b: Box) {
    this.each(b, (c) => this.cells.set(c, [...(this.cells.get(c) ?? []), b]));
  }
  hits(b: Box) {
    let hit = false;
    this.each(b, (c) => (hit ||= !!this.cells.get(c)?.some((o) => touch(o, b))));
    return hit;
  }
}

export interface Name {
  id: string;
  name: string;
  /** the middle of its top line, on screen */
  x: number;
  y: number;
}

/**
 * Which names are written, and where (all in screen pixels): the ones that must be (`first`: the
 * note under the pointer, the picked one, the ones an agent starts with), then each place's most
 * linked, more of them the further in you zoom. A name goes under its dot, or over or beside it when
 * that's taken; one that would cover another name, a picture or a named dot waits for a closer look.
 */
export function pickNames(
  /** `room`: more space around a dot that has a ring */
  dots: { id: string; name: string; links: number; r: number; place: string; x: number; y: number; room?: number }[],
  o: { zoom: number; wide: (name: string) => number; blocked: Box[]; view: { w: number; h: number }; first?: (id: string) => number; line?: number },
): Name[] {
  const line = o.line ?? 14;
  const taken = new Taken();
  for (const b of o.blocked) taken.add(b);
  const count = new Map<string, number>();
  for (const d of dots) count.set(d.place, (count.get(d.place) ?? 0) + 1);
  const total = dots.length;
  const rank = new Map<string, number>();
  const order = dots
    .map((d) => ({ d, first: o.first?.(d.id) ?? 0 }))
    .sort((a, b) => b.first - a.first || b.d.r - a.d.r || b.d.links - a.d.links || a.d.id.localeCompare(b.d.id))
    .filter(({ d, first }) => {
      if (first) return true;
      const at = rank.get(d.place) ?? 0;
      rank.set(d.place, at + 1);
      // every name in a small graph; otherwise each place's few, and more with every step closer
      return total <= 12 || at < namedIn(count.get(d.place)!) * Math.max(1, o.zoom * o.zoom * 1.6 - 0.6);
    });
  const out: Name[] = [];
  for (const { d, first } of order) {
    if (d.x < -40 || d.y < -40 || d.x > o.view.w + 40 || d.y > o.view.h + 40) continue;
    const half = o.wide(d.name) / 2 + 3;
    const box = (x: number, y: number): Box => ({ x0: x - half, x1: x + half, y0: y, y1: y + line });
    const r = d.r + (d.room ?? 0);
    const under = box(d.x, d.y + r + 2);
    const spot = [under, box(d.x, d.y - r - 2 - line), box(d.x + r + half, d.y - line / 2), box(d.x - r - half, d.y - line / 2)]
      // a name is whole or not there: never cut off at the window's edge
      .map((b) => (first >= 3 ? within(b, o.view.w) : b))
      .find((b) => b.x0 >= 0 && b.x1 <= o.view.w && !taken.hits(b)) ?? (first >= 3 ? within(under, o.view.w) : null);
    if (!spot) continue;
    taken.add(spot);
    // the dot a name belongs to stays in sight too
    taken.add({ x0: d.x - r, x1: d.x + r, y0: d.y - r, y1: d.y + r });
    out.push({ id: d.id, name: d.name, x: (spot.x0 + spot.x1) / 2, y: spot.y0 });
  }
  return out;
}
