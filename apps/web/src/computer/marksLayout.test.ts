import { describe, expect, it } from "vitest";
import type { Rect } from "../components/pointing/geometry.ts";
import { around, glideMs, layoutMarks, pointed, type Layout, type ViewMark } from "./marksLayout.ts";

const covers = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const inside = (r: Rect, view: { width: number; height: number }) => r.x >= 0 && r.y >= 0 && r.x + r.width <= view.width && r.y + r.height <= view.height;
const tag = (label: string) => label.length * 7 + 26;
/** Every label's box, wherever it is. */
const tags = (l: Layout): Rect[] => [...(l.pointer?.words ? [l.pointer.words] : []), ...l.notes].map((t) => ({ x: t.x, y: t.y, width: t.width, height: 30 }));
const VIEWS = { full: { width: 1178, height: 736 }, card: { width: 640, height: 400 }, float: { width: 400, height: 250 }, phone: { width: 343, height: 214 } };

describe("the marks in a view", () => {
  it("are drawn round the thing as on the Mac", () => {
    const thing = { x: 100, y: 100, width: 200, height: 40 };
    expect(around("box", thing)).toEqual({ x: 92.5, y: 92.5, width: 215, height: 55 });
    expect(around("circle", thing)).toEqual({ x: 61.5, y: 79.5, width: 277, height: 81 });
    expect(around("underline", thing)).toEqual({ x: 98, y: 144, width: 204, height: 2.5 });
  });

  it("send the pointer to the first that only points, else the first", () => {
    const box = { kind: "box" as const }, point = { kind: "point" as const };
    expect(pointed([box, point])).toBe(point);
    expect(pointed([box, box])).toBe(box);
  });

  for (const [name, view] of Object.entries(VIEWS))
    it(`keep every label beside its thing, never over it, and inside the view: ${name}`, () => {
      const at = (fx: number, fy: number): Rect => ({ x: fx * view.width, y: fy * view.height, width: view.width * 0.14, height: view.height * 0.07 });
      // in every corner and the middle
      for (const [fx, fy] of [[0.01, 0.02], [0.85, 0.02], [0.01, 0.9], [0.85, 0.9], [0.43, 0.46]]) {
        for (const kind of ["box", "circle", "underline", "arrow", "point"] as const) {
          const mark: ViewMark = { id: "m1", kind, rect: at(fx, fy), label: "Click Details to see the whole order" };
          const l = layoutMarks([mark], view, { x: 0, y: 0, ...view }, tag);
          const [words] = tags(l);
          expect(words, `${kind} at ${fx},${fy}`).toBeDefined();
          expect(inside(words, view), `${kind} at ${fx},${fy}`).toBe(true);
          expect(covers(words, mark.rect), `${kind} at ${fx},${fy}`).toBe(false);
        }
        const second: ViewMark = { id: "m2", kind: "box", rect: at(fx, fy), label: "and this" };
        const l = layoutMarks([{ id: "m1", kind: "point", rect: at(0.5, 0.5) }, second], view, { x: 0, y: 0, ...view }, tag);
        expect(inside(tags(l)[0], view)).toBe(true);
        expect(covers(tags(l)[0], second.rect)).toBe(false);
      }
    });

  it("cut a label shorter when there's no room beside the thing for all of it", () => {
    const wide = { x: 20, y: 60, width: 360, height: 130 };
    const l = layoutMarks([{ id: "m1", kind: "box", rect: wide, label: "x".repeat(60) }], VIEWS.float, { x: 0, y: 0, ...VIEWS.float }, tag);
    expect(l.pointer!.words!.width).toBeLessThan(tag("x".repeat(60)));
    expect(covers(tags(l)[0], wide)).toBe(false);
  });

  it("keep words off the other marks and each other when there's a way", () => {
    // a small card: three things close together, as a phone shows them
    const view = VIEWS.phone;
    const marks: ViewMark[] = [
      { id: "m1", kind: "box", rect: { x: 232, y: 150, width: 34, height: 9 }, label: "Click Export CSV" },
      { id: "m2", kind: "circle", rect: { x: 180, y: 75, width: 27, height: 10 }, label: "Up $4.40 this week" },
      { id: "m3", kind: "underline", rect: { x: 56, y: 140, width: 32, height: 8 }, label: "Week 3" },
    ];
    const l = layoutMarks(marks, view, { x: 0, y: 0, ...view }, tag);
    const all = tags(l);
    expect(all).toHaveLength(3);
    for (const [i, words] of all.entries()) {
      expect(inside(words, view)).toBe(true);
      for (const m of marks) expect(covers(words, m.rect), `label ${i} over ${m.id}`).toBe(false);
      for (const other of all.slice(i + 1)) expect(covers(words, other)).toBe(false);
    }
  });

  it("outline both places of a differ, joined by a line, with one label over neither", () => {
    const a = { x: 120, y: 140, width: 160, height: 30 }, b = { x: 420, y: 260, width: 160, height: 30 };
    const view = VIEWS.card;
    const differ: ViewMark = { id: "m1", kind: "differ", rect: a, and: b, label: "These totals differ" };
    for (const marks of [[differ], [{ id: "m0", kind: "point", rect: { x: 20, y: 20, width: 0, height: 0 } } satisfies ViewMark, differ]]) {
      const l = layoutMarks(marks, view, { x: 0, y: 0, ...view }, tag);
      expect(l.rings.map((r) => [r.kind, r.box])).toEqual([["box", around("box", a)], ["box", around("box", b)]]);
      expect(l.joins).toHaveLength(1);
      // from the near edge of one box to the near edge of the other
      const [x1, y1, x2, y2] = l.joins[0].d.slice(1).split(/[L ]/).map(Number);
      const on = (x: number, y: number, r: Rect) => x >= r.x - 1 && x <= r.x + r.width + 1 && y >= r.y - 1 && y <= r.y + r.height + 1;
      expect(on(x1, y1, around("box", a))).toBe(true);
      expect(on(x2, y2, around("box", b))).toBe(true);
      expect(tags(l)).toHaveLength(1);
      for (const place of [a, b]) expect(covers(tags(l)[0], place)).toBe(false);
    }
  });

  it("glide for longer the further they go, between 220 and 420 ms", () => {
    expect(glideMs({ x: 0, y: 0 }, { x: 0, y: 0 })).toBe(220);
    expect(glideMs({ x: 0, y: 0 }, { x: 500, y: 0 })).toBe(320);
    expect(glideMs({ x: 0, y: 0 }, { x: 4000, y: 0 })).toBe(420);
  });
});
