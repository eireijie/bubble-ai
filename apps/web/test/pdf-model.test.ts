/** Changes to an open PDF before and after they're saved: order, undo, someone else's changes. */
import { describe, expect, it } from "vitest";
import { fieldValues, invertStep, placeOf, readingOrder, rebase, replay, textBoxes, toOps, type Mark, type Sheet, type Step } from "../src/views/files/pdf/model.ts";

const sheet = (key: string, src: number | null, turn: Sheet["turn"] = 0): Sheet => ({ key, src, turn, width: turn % 180 ? 792 : 612, height: turn % 180 ? 612 : 792 });
const DOC = [sheet("a", 1), sheet("b", 2), sheet("c", 3)];
const mark = (page: string, extra: Partial<Mark> = {}): Mark => ({ id: `m${page}`, type: "check", page, turn: 0, x: 100, y: 200, width: 14, height: 14, ...extra });
const step = (id: string, ...edits: Step["edits"]): Step => ({ id, edits });

describe("changes replayed over the pages", () => {
  const steps = [
    step("1", { kind: "order", order: ["c", "a", "b"], before: ["a", "b", "c"] }),
    step("2", { kind: "rotate", page: "a", degrees: 90 }),
    step("3", { kind: "add", key: "n", at: 2, width: 612, height: 792 }),
    step("4", { kind: "delete", pages: ["b"] }),
  ];

  it("orders, turns, adds and deletes", () => {
    const after = replay(DOC, steps);
    expect(after.map((s) => s.key)).toEqual(["c", "n", "a"]);
    expect(after[2]).toMatchObject({ turn: 90, width: 792, height: 612, src: 1 });
    expect(after[1]).toMatchObject({ src: null });
  });

  it("numbers pages as they are when each change is sent", () => {
    const { ops } = toOps(DOC, [...steps, step("5", { kind: "mark", mark: mark("a") })]);
    expect(ops).toEqual([
      { type: "reorder", order: [3, 1, 2] },
      { type: "rotate", pages: [2], degrees: 90 },
      { type: "add_page", at: 2, width: 612, height: 792 },
      { type: "delete_pages", pages: [4] },
      // page "a" is third now, and turned: the check mark turns with it
      { type: "check", page: 3, x: 792 - 200 - 14, y: 100, size: 14 },
    ]);
  });

  it("sends typing as one fill and pictures without the data: prefix", () => {
    const { ops } = toOps(DOC, [
      step("1", { kind: "fill", name: "Name", value: "Ma", before: "" }),
      step("2", { kind: "fill", name: "Rush", value: true, before: false }),
      step("3", { kind: "mark", mark: mark("a", { type: "image", data: "data:image/png;base64,AAAA", width: 100, height: 40 }) }),
    ]);
    expect(ops).toEqual([{ type: "fill", fields: { Name: "Ma", Rush: true } }, { type: "image", page: 1, x: 100, y: 200, width: 100, height: 40, data: "AAAA" }]);
  });

  it("places a mark by the page's rotation now", () => {
    expect(placeOf(mark("a"), sheet("a", 1))).toMatchObject({ x: 100, y: 200 });
    expect(placeOf(mark("a"), sheet("a", 1, 180))).toMatchObject({ x: 612 - 100 - 14, y: 792 - 200 - 14 });
  });
});

describe("undo", () => {
  it("takes back fills, turns, order and added pages with a new change", () => {
    const back = invertStep(step("1", { kind: "rotate", page: "a", degrees: 90 }, { kind: "fill", name: "Name", value: "new", before: "old" }));
    expect(back!.edits).toEqual([
      { kind: "fill", name: "Name", value: "old", before: "new" },
      { kind: "rotate", page: "a", degrees: 270 },
    ]);
    expect(invertStep(step("2", { kind: "add", key: "n", at: 1, width: 1, height: 1 }))!.edits).toEqual([{ kind: "delete", pages: ["n"] }]);
    expect(fieldValues({ Name: "old" }, [step("1", { kind: "fill", name: "Name", value: "new", before: "old" })])).toEqual({ Name: "new" });
  });

  it("can't take back marks, deletes or an empty choice that way", () => {
    expect(invertStep(step("1", { kind: "mark", mark: mark("a") }))).toBeNull();
    expect(invertStep(step("2", { kind: "delete", pages: ["a"] }))).toBeNull();
    expect(invertStep(step("3", { kind: "fill", name: "Pay by", value: "Card", before: "", label: "choice" }))).toBeNull();
    expect(invertStep(step("4", { kind: "fill", name: "Name", value: "x", before: "" }))).not.toBeNull();
  });
});

describe("when someone else changed the file", () => {
  const words = (texts: string[]) => async (src: number) => texts[src - 1] ?? "";
  const fresh = [sheet("x", 1), sheet("y", 2), sheet("z", 3)];

  it("keeps a fill when the field still holds what was there, and asks when it doesn't", async () => {
    const mine = [step("1", { kind: "fill", name: "Contact", value: "Sam", before: "Maya" }), step("2", { kind: "fill", name: "Account", value: "7", before: "" })];
    const out = await rebase(DOC, { Contact: "Maya", Account: "" }, fresh, { Contact: "Atlas", Account: "" }, mine, words([]));
    expect(out.steps.map((s) => s.id)).toEqual(["2"]);
    expect(out.clashes).toEqual([{ label: "Contact", mine: { kind: "fill", name: "Contact", value: "Sam", before: "Atlas" } }]);
  });

  it("asks nothing when they typed the same, and can't keep a field that's gone", async () => {
    const mine = [step("1", { kind: "fill", name: "Contact", value: "Sam", before: "Maya" })];
    expect((await rebase(DOC, {}, fresh, { Contact: "Sam" }, mine, words([]))).clashes).toEqual([]);
    expect((await rebase(DOC, {}, fresh, {}, mine, words([]))).clashes).toEqual([{ label: "Contact", mine: null }]);
  });

  it("follows a marked page to where it moved", async () => {
    // they moved page 1 to the end
    const mine = [step("1", { kind: "mark", mark: mark("a", { print: "Order form" }) })];
    const out = await rebase(DOC, {}, fresh, {}, mine, words(["Prices", "Days", "Order form"]));
    expect(out.clashes).toEqual([]);
    expect(out.sheets[2]!.key).toBe("a");
    expect(toOps(out.sheets, out.steps).ops[0]).toMatchObject({ type: "check", page: 3 });
  });

  it("asks before putting a mark whose page is gone somewhere else", async () => {
    const mine = [step("1", { kind: "mark", mark: mark("c", { print: "Days" }) })];
    const out = await rebase(DOC, {}, [sheet("x", 1), sheet("y", 2)], {}, mine, words(["Order form", "Prices"]));
    expect(out.steps).toEqual([]);
    expect(out.clashes).toHaveLength(1);
    expect(out.clashes[0]!.label).toBe("A check mark on page 3");
  });

  it("doesn't turn or delete a page by number once their pages have moved", async () => {
    const mine = [step("1", { kind: "delete", pages: ["b"] })];
    const out = await rebase(DOC, {}, fresh.slice(0, 2), {}, mine, words([]));
    expect(out.steps).toEqual([]);
    expect(out.clashes).toEqual([{ label: "Deleting page 2", mine: null }]);
    // with the pages as they were, it goes through
    expect((await rebase(DOC, {}, fresh, {}, mine, words([]))).steps).toHaveLength(1);
  });
});

describe("form field order", () => {
  it("goes along each row, then down", () => {
    const at = (name: string, x: number, y: number) => ({ name, x, y, width: 100, height: 20 });
    const order = readingOrder([at("contact", 300, 102), at("business", 50, 100), at("sign", 50, 300), at("account", 50, 140), at("date", 300, 141)]);
    expect(order.map((f) => f.name)).toEqual(["business", "contact", "account", "date", "sign"]);
  });
});

describe("highlighting text", () => {
  // two lines; one point per letter
  const runs = [
    { text: "Orders placed before two", x: 0, y: 0, width: 24, height: 10 },
    { text: "are delivered next day", x: 0, y: 12, width: 22, height: 10 },
  ];

  it("takes whole words on one line", () => {
    expect(textBoxes(runs, { x: 8, y: 5 }, { x: 16, y: 5 })).toEqual([{ x: 7, y: 0, width: 13, height: 10 }]);
  });

  it("follows the text across lines like selecting it", () => {
    const boxes = textBoxes(runs, { x: 15, y: 5 }, { x: 8, y: 17 });
    expect(boxes).toHaveLength(2);
    expect(boxes[0]).toMatchObject({ x: 14, width: 10 });
    expect(boxes[1]).toMatchObject({ x: 0, width: 13 });
  });

  it("finds nothing where there's no text", () => {
    expect(textBoxes(runs, { x: 0, y: 100 }, { x: 20, y: 120 })).toEqual([]);
  });
});
