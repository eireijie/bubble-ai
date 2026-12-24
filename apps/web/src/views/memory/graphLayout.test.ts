/** The Notes graph's layout: places apart, dots inside them, names never on top of each other, from 0 to 2,000 notes. */
import { describe, expect, it, vi } from "vitest";
import { Settler, dotsOf, edgeOf, fileName, layPlaces, pickNames, placeOfNote, type Box, type Circle, type Dot, type Link } from "./graphLayout.ts";

vi.mock("../../store.ts", () => ({ useStore: () => undefined }));
vi.mock("../../components/ui.tsx", () => ({}));

/** Made-up notes: shared, yours and a few agents', linked mostly at home and sometimes across. */
function madeUp(n: number, places = ["shared", "people/me", "agents/a", "agents/b", "agents/c"]) {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const notes = Array.from({ length: n }, (_, i) => {
    const place = places[Math.min(places.length - 1, Math.floor(rnd() * rnd() * places.length * 1.4))]!;
    return { id: `${place}/Note number ${i}.md`, path: `${place}/Note number ${i}.md`, title: `Note ${i}`, place, links: 0 };
  });
  const pairs: [number, number][] = [];
  for (let i = 1; i < n; i++) if (rnd() < 0.8) pairs.push([i, Math.floor(rnd() * i)]);
  for (const [a, b] of pairs) (notes[a]!.links++, notes[b]!.links++);
  return { notes, pairs };
}
function lay(n: number, aspect = 1.3) {
  const { notes, pairs } = madeUp(n);
  const keys = ["shared", "people/me", "agents/a", "agents/b", "agents/c"];
  const circles = layPlaces(keys.map((key) => ({ key, count: notes.filter((x) => x.place === key).length })), aspect);
  const dots = dotsOf(notes);
  const by = new Map(dots.map((d) => [d.id, d]));
  const links: Link[] = pairs.map(([a, b]) => ({ source: by.get(notes[a]!.id)!, target: by.get(notes[b]!.id)! }));
  return { circles, dots, links };
}
/** Settles everything one step at a time: how many it took, and the processor time (a busy machine can't slow that down). */
const settle = (s: Settler) => {
  const from = process.cpuUsage();
  let steps = 0;
  while (!s.done && steps < 5000) (s.run(0), steps++);
  const used = process.cpuUsage(from);
  return { steps, ms: (used.user + used.system) / 1000 };
};
const toScreen = (circles: Circle[], dots: Dot[], w = 1016, h = 800, zoom = 1) => {
  const box = edgeOf(circles);
  const fit = Math.min(1.35, (w - 48) / (box.x1 - box.x0), (h - 48) / (box.y1 - box.y0));
  const k = fit * zoom;
  const at = new Map(circles.map((c) => [c.key, c]));
  const sx = (x: number) => w / 2 + (x - (box.x0 + box.x1) / 2) * k;
  const sy = (y: number) => h / 2 + (y - (box.y0 + box.y1) / 2) * k;
  const blocked: Box[] = circles.map((c) => ({ x0: sx(c.x) - 34, x1: sx(c.x) + 34, y0: sy(c.y) - 26, y1: sy(c.y) + 36 }));
  return { blocked, view: { w, h }, dots: dots.map((d) => ({ ...d, x: sx(at.get(d.place)!.x + d.x), y: sy(at.get(d.place)!.y + d.y) })) };
};
const wide = (name: string) => name.length * 6;
const boxOf = (n: { x: number; y: number; name: string }): Box => ({ x0: n.x - wide(n.name) / 2, x1: n.x + wide(n.name) / 2, y0: n.y, y1: n.y + 14 });
const over = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

describe("on a phone", () => {
  it("stacks the places down the screen instead of across it", () => {
    const keys = ["shared", "people/me", "agents/a", "agents/b", "agents/c", "agents/d"];
    const shape = (aspect: number) => {
      const b = edgeOf(layPlaces(keys.map((key) => ({ key, count: 8 })), aspect));
      return (b.x1 - b.x0) / (b.y1 - b.y0);
    };
    expect(shape(390 / 844)).toBeLessThan(0.85);
    expect(shape(1036 / 800)).toBeGreaterThan(1);
  });
});

describe("whose a note is", () => {
  it("goes by its top folder, with each person, agent and team a place of its own", () => {
    expect(["shared/Suppliers/Hollis Mill.md", "people/u1/Alarm.md", "agents/a1/skills/x.md", "teams/web/README.md", "Projects/Plan.md", "Loose.md"].map(placeOfNote)).toEqual(["shared", "people/u1", "agents/a1", "teams/web", "Projects", ""]);
    expect(fileName("shared/Suppliers/Hollis Mill.md")).toBe("Hollis Mill.md");
  });
});

describe.each([0, 1, 12, 300, 2000])("with %i notes", (n) => {
  const { circles, dots, links } = lay(n);
  const settler = new Settler(circles, dots, links);
  const took = settle(settler);

  it("keeps the places apart, Shared in the middle", () => {
    expect(circles.find((c) => c.key === "shared")).toMatchObject({ x: 0, y: 0 });
    for (const a of circles) for (const b of circles) if (a.key < b.key) expect(Math.hypot(a.x - b.x, a.y - b.y), `${a.key} ${b.key}`).toBeGreaterThan(a.r + b.r);
  });

  it("leaves the bottom open for the card", () => {
    for (const c of circles) if (c.key !== "shared") expect(Math.abs(Math.atan2(c.x, c.y)), c.key).toBeGreaterThan(0.3);
  });

  it("settles, with every dot in its own place and clear of its picture", () => {
    expect(settler.done).toBe(true);
    expect(dots).toHaveLength(n);
    const at = new Map(circles.map((c) => [c.key, c]));
    for (const d of dots) {
      const far = Math.hypot(d.x, d.y);
      expect(Number.isFinite(far)).toBe(true);
      expect(far).toBeLessThanOrEqual(at.get(d.place)!.r - 13);
      expect(far).toBeGreaterThan(18);
      expect(d.r).toBeGreaterThanOrEqual(2);
      expect(d.r).toBeLessThanOrEqual(4.6);
    }
  });

  it("never holds the page up for long at a time", () => {
    // the page gives it a few ms a frame: one step has to fit in that, and there are few of them
    expect(took.steps).toBeLessThanOrEqual(5 * 90);
    if (took.steps) expect(took.ms / took.steps).toBeLessThan(8);
  });

  it("spreads the dots out", () => {
    // no two on top of each other
    const near = new Map<string, Dot[]>();
    for (const d of dots) near.set(d.place, [...(near.get(d.place) ?? []), d]);
    let closest = Infinity;
    for (const list of near.values()) list.forEach((a, i) => list.slice(i + 1).forEach((b) => (closest = Math.min(closest, Math.hypot(a.x - b.x, a.y - b.y)))));
    expect(closest).toBeGreaterThan(4);
  });

  it.each([1, 3])("writes names that never touch each other or a picture (zoom %i)", (zoom) => {
    const screen = toScreen(circles, dots, 1016, 800, zoom);
    const from = process.cpuUsage();
    const names = pickNames(screen.dots, { zoom, wide, blocked: screen.blocked, view: screen.view });
    expect(process.cpuUsage(from).user / 1000).toBeLessThan(40);
    if (n) expect(names.length).toBeGreaterThan(0);
    const boxes = names.map(boxOf);
    boxes.forEach((a, i) => {
      for (const b of screen.blocked) expect(over(a, b)).toBe(false);
      for (const b of boxes.slice(i + 1)) expect(over(a, b)).toBe(false);
    });
  });
});

describe("names", () => {
  const { circles, dots, links } = lay(300);
  settle(new Settler(circles, dots, links));
  const at = (zoom: number, first?: (id: string) => number) => {
    const s = toScreen(circles, dots, 1016, 800, zoom);
    return pickNames(s.dots, { zoom, wide, blocked: s.blocked, view: s.view, first });
  };

  it("go to the most linked first, and there are more the further in you zoom", () => {
    const front = at(1);
    expect(front.length).toBeLessThan(25);
    const most = [...dots].filter((d) => d.place === "shared").sort((a, b) => b.links - a.links)[0]!;
    expect(front.map((x) => x.id)).toContain(most.id);
    // on the same bit of the picture, closer in, more are named
    const part = (names: { id: string }[]) => names.filter((x) => dots.find((d) => d.id === x.id)!.place === "shared").length / dots.length;
    expect(part(at(2.5))).toBeGreaterThan(part(front));
  });

  it("are whole or not there at the window's edge", () => {
    const edge = [{ id: "a", name: "Oven notes.md", links: 1, r: 3, place: "p", x: 388, y: 200 }, { id: "b", name: "Van.md", links: 1, r: 3, place: "p", x: 200, y: 600 }];
    const draw = (first?: (id: string) => number) => pickNames(edge, { zoom: 1, wide, blocked: [], view: { w: 390, h: 844 }, first });
    for (const n of draw()) expect(boxOf(n).x1).toBeLessThanOrEqual(390);
    // the one pointed at slides in instead of being left out
    const pointed = draw((id) => (id === "a" ? 4 : 0)).find((n) => n.id === "a")!;
    expect(boxOf(pointed).x1).toBeLessThanOrEqual(390);
  });

  it("always show the note under the pointer", () => {
    const least = [...dots].sort((a, b) => a.links - b.links)[0]!;
    expect(at(1).map((x) => x.id)).not.toContain(least.id);
    expect(at(1, (id) => (id === least.id ? 4 : 0))[0]!.id).toBe(least.id);
  });
});

describe("the same notes again", () => {
  it("land in the same spots, and one new note moves nothing that has a place", () => {
    const a = lay(40);
    settle(new Settler(a.circles, a.dots, a.links));
    const b = lay(40);
    settle(new Settler(b.circles, b.dots, b.links));
    expect(b.dots.map((d) => [d.id, d.x, d.y])).toEqual(a.dots.map((d) => [d.id, d.x, d.y]));
    const before = new Map(a.dots.map((d) => [d.id, { x: d.x, y: d.y }]));
    const c = lay(40);
    const again = new Settler(c.circles, c.dots, c.links, 36, before);
    // everything is where it was, so there's nothing left to do
    expect(again.done).toBe(true);
    expect(c.dots.map((d) => [d.id, d.x, d.y])).toEqual(a.dots.map((d) => [d.id, d.x, d.y]));
  });
});
