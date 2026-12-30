import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScreenPick, type PageElement } from "@bubble-ai/core";
import type { PickedThing } from "../../desktop.ts";
import { createPointing, type Spot } from "./pointer.ts";

const screen = { width: 1280, height: 800 };
const at = (x: number, y: number, inside = true): Spot => ({ at: { x, y }, inside, client: { x, y } });
const element = (name: string, rect: { x: number; y: number; width: number; height: number }, over: Partial<PageElement> = {}): PageElement => ({ url: "https://shop.example/sales", title: "Sales", role: "button", name, rect, path: [], can: ["press"], ...over });
/** The button under a point, as the computer would say: 100×40 cells of a grid. */
const cell = (p: { x: number; y: number }) => element(`B${Math.floor(p.x / 100)}-${Math.floor(p.y / 40)}`, { x: Math.floor(p.x / 100) * 100, y: Math.floor(p.y / 40) * 40, width: 100, height: 40 });

/** A pointing over a fake computer whose answers come when the test says; `settle`: how long early clicks are ignored. */
function setup(settle = 0) {
  const asked: { at: { x: number; y: number }; up: number; answer(found: PageElement | null): void }[] = [];
  const done: PickedThing[][] = [];
  const texts: string[] = [];
  let cancelled = 0;
  let shots = 0;
  const pointing = createPointing({
    computer: { id: "cmp_view", name: "Scout's computer" },
    screen: () => screen,
    // an older computer: it says the element and nothing else
    inspect: (p, up) => new Promise((resolve) => asked.push({ at: p, up, answer: (element) => resolve(element && { element }) })),
    look: async () => ({ element: null }),
    snapshot: () => {
      const shot = ++shots;
      return { cut: (r, longest) => new TextEncoder().encode(`shot${shot}:${r.x},${r.y},${r.width}x${r.height}@${longest}`), same: () => true };
    },
    change: () => {},
    done: (things, typed) => (done.push(things), texts.push(typed)),
    cancel: () => cancelled++,
    timing: { settle, behind: 0 },
  });
  const rest = () => vi.advanceTimersByTimeAsync(60);
  /** Click a point and answer what's there. */
  const pick = async (x: number, y: number, found: PageElement | null = cell({ x, y })) => {
    pointing.down(at(x, y));
    pointing.release(at(x, y));
    await vi.advanceTimersByTimeAsync(0);
    const question = asked.at(-1)!;
    question.answer(found);
    await vi.advanceTimersByTimeAsync(600);
  };
  return { pointing, asked, done, texts, rest, pick, cancelled: () => cancelled, words: (b?: Uint8Array) => new TextDecoder().decode(b) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("outlining what's under the pointer", () => {
  it("asks only once it has rested, one question at a time, and the newest point wins", async () => {
    const { pointing, asked, rest } = setup();
    for (const x of [10, 20, 30]) {
      pointing.move(at(x, 10));
      await vi.advanceTimersByTimeAsync(20);
    }
    expect(asked).toHaveLength(0);
    await rest();
    expect(asked.map((q) => q.at.x)).toEqual([30]);
    // moved on while the first is out: only the latest is asked after it
    for (const x of [150, 250]) {
      pointing.move(at(x, 10));
      await rest();
    }
    expect(asked).toHaveLength(1);
    asked[0].answer(cell({ x: 30, y: 10 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.map((q) => q.at.x)).toEqual([30, 250]);
    // the late answer for the old point isn't shown over the new one
    expect(pointing.view().hover).toBeNull();
    asked[1].answer(cell({ x: 250, y: 10 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(pointing.view().hover).toEqual({ rect: { x: 200, y: 0, width: 100, height: 40 }, tag: "Button · B2-0", secret: false });
    // inside it still, the outline stays while the next answer is on its way
    pointing.move(at(280, 30));
    expect(pointing.view().hover!.tag).toBe("Button · B2-0");
    pointing.move(at(500, 30));
    expect(pointing.view().hover).toBeNull();
    pointing.move(at(500, 30, false));
    expect(pointing.view().hover).toBeNull();
  });

  it("shows the patch a click would take where there's nothing, and gives up on a silent computer", async () => {
    const { pointing, asked, rest } = setup();
    pointing.move(at(600, 400));
    await rest();
    asked[0].answer(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(pointing.view().hover).toEqual({ rect: { x: 480, y: 320, width: 240, height: 160 }, tag: "Area", secret: false });
    pointing.move(at(900, 400));
    await rest();
    // no answer in four seconds is "nothing"
    await vi.advanceTimersByTimeAsync(4000);
    expect(pointing.view().hover).toMatchObject({ tag: "Area" });
  });

  it("goes wider and back with Up and Down, and no further than there is", async () => {
    const { pointing, asked, rest } = setup();
    const inner = element("Week", { x: 10, y: 10, width: 100, height: 20 }, { role: "cell" });
    const table = element("Weekly", { x: 10, y: 10, width: 400, height: 90 }, { role: "table" });
    pointing.move(at(20, 20));
    await rest();
    asked[0].answer(inner);
    await vi.advanceTimersByTimeAsync(0);
    pointing.widen(1);
    await rest();
    expect(asked[1].up).toBe(1);
    asked[1].answer(table);
    await vi.advanceTimersByTimeAsync(0);
    expect(pointing.view().hover!.tag).toBe("Table · Weekly");
    // the next step out is the same: nothing further
    pointing.widen(1);
    await rest();
    asked[2].answer(table);
    await vi.advanceTimersByTimeAsync(0);
    pointing.widen(-1);
    await rest();
    expect(asked[3].up).toBe(0);
    // off the thing that was widened, it starts narrow again
    pointing.widen(1);
    pointing.move(at(700, 700));
    await rest();
    expect(asked.at(-1)!.up).toBe(0);
  });
});

describe("picking", () => {
  it("ignores a click that lands as pointing opens", async () => {
    const { pointing, asked, pick } = setup(500);
    await pick(30, 10).catch(() => {});
    expect(asked).toHaveLength(0);
    expect(pointing.view().picks).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(500);
    await pick(30, 10);
    expect(pointing.view().picks).toHaveLength(1);
  });

  it("is done once they begin to type, and hands over what they typed, however long the computer takes", async () => {
    const { pointing, asked, done, texts } = setup();
    pointing.type("w");
    expect(done).toHaveLength(0);
    pointing.down(at(30, 10));
    pointing.release(at(30, 10));
    await vi.advanceTimersByTimeAsync(0);
    // a space on its own begins nothing
    pointing.type(" ");
    expect(pointing.view().finishing).toBe(false);
    for (const key of ["w", "h", "y", "x"]) pointing.type(key);
    pointing.removeLast();
    for (const key of [" ", "1"]) pointing.type(key);
    expect(done).toHaveLength(0);
    asked[0].answer(cell({ x: 30, y: 10 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(done[0].map((t) => t.pick.name)).toEqual(["B0-0"]);
    expect(texts).toEqual(["why 1"]);
  });

  it("numbers what's clicked, with a picture from that moment, and hands it over on Done", async () => {
    const { pointing, done, pick, words } = setup();
    await pick(30, 10);
    await pick(230, 50);
    expect(pointing.view().picks.map((p) => [p.n, p.at])).toEqual([[1, { x: 0, y: 0 }], [2, { x: 200, y: 40 }]]);
    pointing.finish();
    expect(done).toHaveLength(1);
    const [first, second] = done[0];
    expect(ScreenPick.parse(first.pick)).toEqual(first.pick);
    expect(first.pick).toMatchObject({ n: 1, name: "B0-0", kind: "element", on: { kind: "computer", computerId: "cmp_view", device: "Scout's computer" }, rect: { x: 0, y: 0, width: 100, height: 40 }, sure: 1, readBy: "page" });
    expect(second.pick).toMatchObject({ n: 2, name: "B2-1" });
    expect(words(first.image)).toBe("shot1:0,0,100x40@1600");
    // the second look at the first one's place was shot 2
    expect(words(second.image)).toBe("shot3:200,40,100x40@1600");
    // an older computer can't say what's private around it
    expect(second.around).toBeUndefined();
  });

  it("takes a patch as a picture only when the computer can't say, without a made-up name", async () => {
    const { pointing, done, pick } = setup();
    await pick(600, 400, null);
    pointing.finish();
    expect(done[0][0].pick).toMatchObject({ kind: "region", name: "Part of the screen", sure: 0.3, rect: { x: 480, y: 320, width: 240, height: 160 } });
    expect(done[0][0].pick).not.toHaveProperty("element");
    expect(done[0][0].image).toBeDefined();
  });

  it("waits for an answer still on its way before handing over", async () => {
    const { pointing, asked, done } = setup();
    pointing.down(at(30, 10));
    pointing.release(at(30, 10));
    // the picture and the number are there at once; the words come later
    expect(pointing.view().picks).toEqual([{ n: 1, at: { x: 30, y: 10 }, rect: null, name: "" }]);
    pointing.finish();
    expect(done).toHaveLength(0);
    expect(pointing.view().finishing).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    asked[0].answer(cell({ x: 30, y: 10 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(done[0].map((t) => t.pick.name)).toEqual(["B0-0"]);
  });

  it("asks again for a click once an answer is old, and takes no more clicks after Done", async () => {
    const { pointing, asked, rest, done } = setup();
    pointing.move(at(30, 10));
    await rest();
    asked[0].answer(cell({ x: 30, y: 10 }));
    await vi.advanceTimersByTimeAsync(1500);
    // the page may have moved on since the pointer rested here
    pointing.down(at(30, 10));
    pointing.release(at(30, 10));
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toHaveLength(2);
    pointing.finish();
    pointing.down(at(500, 500));
    pointing.release(at(500, 500));
    asked[1].answer(element("Refresh", { x: 0, y: 0, width: 100, height: 40 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(done[0].map((thing) => thing.pick.name)).toEqual(["Refresh"]);
  });

  it("drags a region, either way, as a picture only", async () => {
    const { pointing, asked, done } = setup();
    pointing.down(at(500, 300));
    pointing.move({ at: { x: 400, y: 250 }, inside: true, client: { x: 400, y: 250 } });
    expect(pointing.view().drag).toEqual({ x: 400, y: 250, width: 100, height: 50 });
    // a drag that leaves the picture stops at its edge
    pointing.release({ at: { x: 0, y: 0 }, inside: false, client: { x: -90, y: -40 } });
    expect(asked).toHaveLength(0);
    pointing.finish();
    // it asks what's private there before it cuts the pictures
    await vi.advanceTimersByTimeAsync(0);
    expect(done[0][0].pick).toMatchObject({ kind: "region", sure: 1, rect: { x: 0, y: 0, width: 500, height: 300 } });
  });

  it("takes a wobbly press as a click", async () => {
    const { pointing, asked } = setup();
    pointing.down(at(30, 10));
    pointing.release({ at: { x: 33, y: 12 }, inside: true, client: { x: 33, y: 12 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toHaveLength(1);
    expect(pointing.view().drag).toBeNull();
  });

  it("never picks a password box, outlined or not", async () => {
    const { pointing, asked, rest, pick, done } = setup();
    const password = element("Password", { x: 100, y: 100, width: 200, height: 40 }, { role: "textbox", secret: true });
    pointing.move(at(150, 110));
    await rest();
    asked[0].answer(password);
    await vi.advanceTimersByTimeAsync(0);
    expect(pointing.view().hover).toMatchObject({ tag: "Private", secret: true });
    pointing.down(at(150, 110));
    pointing.release(at(150, 110));
    expect(pointing.view().picks).toHaveLength(0);
    expect(pointing.view().said).toBe("Private, can't be picked");
    // clicked before anyone said it was one: the pick goes once the answer says so
    await pick(900, 700, { ...password, rect: { x: 850, y: 690, width: 100, height: 30 } });
    expect(pointing.view().picks).toHaveLength(0);
    pointing.finish();
    expect(done).toHaveLength(0);
  });

  it("takes each thing once, a double click as one, nine at most, and Backspace takes the last back", async () => {
    const { pointing, asked, pick } = setup();
    await pick(30, 10);
    pointing.down(at(32, 11));
    pointing.release(at(32, 11));
    await vi.advanceTimersByTimeAsync(0);
    asked.at(-1)!.answer(cell({ x: 32, y: 11 }));
    await vi.advanceTimersByTimeAsync(600);
    expect(pointing.view().picks).toHaveLength(1);
    for (let i = 1; i < 9; i++) await pick(30, 10 + i * 40);
    expect(pointing.view().full).toBe(true);
    const before = asked.length;
    pointing.down(at(900, 10));
    pointing.release(at(900, 10));
    expect(asked.length).toBe(before);
    expect(pointing.view().picks).toHaveLength(9);
    expect(pointing.view().said).toBe("Up to 9 at a time");
    pointing.removeLast();
    expect(pointing.view().picks.map((p) => p.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("gives nothing after Esc, whatever arrives later", async () => {
    const { pointing, asked, done, cancelled } = setup();
    pointing.down(at(30, 10));
    pointing.release(at(30, 10));
    pointing.finish();
    pointing.cancel();
    pointing.cancel();
    await vi.advanceTimersByTimeAsync(0);
    asked[0]?.answer(cell({ x: 30, y: 10 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(cancelled()).toBe(1);
    expect(done).toHaveLength(0);
    pointing.move(at(10, 10));
    expect(pointing.view().hover).toBeNull();
  });

  it("uses the computer being viewed, whatever an answer claims", async () => {
    const { pointing, done, pick } = setup();
    await pick(30, 10, { ...cell({ x: 30, y: 10 }), computerId: "cmp_other", on: { computerId: "cmp_other" } } as unknown as PageElement);
    pointing.finish();
    expect(done[0][0].pick.on).toEqual({ kind: "computer", computerId: "cmp_view", device: "Scout's computer" });
  });
});
