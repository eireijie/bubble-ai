/** Pointing at more than a page's things: apps, windows, the whole screen, drawings, and what's private. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScreenPick, type Inspected, type PageElement } from "@bubble-ai/core";
import type { PickedThing } from "../../desktop.ts";
import { createPointing, type Spot } from "./pointer.ts";
import type { Rect } from "./geometry.ts";

const screen = { width: 1280, height: 800 };
const at = (x: number, y: number, more: Partial<Spot> = {}): Spot => ({ at: { x, y }, inside: true, client: { x, y }, ...more });
const sheet = { id: 7, title: "Prices", app: "Numbers", rect: { x: 100, y: 50, width: 800, height: 600 } };
const cell: PageElement = { url: "", app: "Numbers", title: "Prices", role: "cell", name: "B2", rect: { x: 200, y: 200, width: 120, height: 30 }, path: [], can: [] };
const table: PageElement = { ...cell, role: "table", name: "Totals", rect: { x: 150, y: 150, width: 500, height: 300 } };

/** `look`: what the computer says of a place; `up`: of the element so many steps out from the point. */
function setup(o: { up?: (up: number, p: { x: number; y: number }) => Inspected | null; look?: (rect: Rect, window?: number) => Inspected | null | Promise<Inspected | null>; drawing?: boolean; agentId?: string; /** the screen looks different by the time the computer has answered */ moves?: boolean } = {}) {
  const done: PickedThing[][] = [];
  let shots = 0;
  const looked: [Rect, number | undefined][] = [];
  const pointing = createPointing({
    computer: { id: "desk", name: "Desk" },
    agentId: o.agentId,
    drawing: () => !!o.drawing,
    screen: () => screen,
    inspect: async (p, up) => (o.up ? o.up(up, p) : { element: up ? table : cell, window: sheet }),
    look: async (rect, window) => {
      looked.push([rect, window]);
      return o.look ? o.look(rect, window) : { element: null, window: sheet, things: [], secrets: [] };
    },
    snapshot: () => {
      const shot = ++shots;
      return { cut: (r, longest, hide = []) => new TextEncoder().encode(JSON.stringify({ r, longest, hide, shot })), same: () => !o.moves };
    },
    change: () => {},
    done: (things) => done.push(things),
    cancel: () => {},
    timing: { settle: 0, behind: 0 },
  });
  const wait = () => vi.advanceTimersByTimeAsync(100);
  const hover = async (x: number, y: number, more: Partial<Spot> = {}) => {
    pointing.move(at(x, y, more));
    await wait();
  };
  const click = async (x: number, y: number, more: Partial<Spot> = {}) => {
    pointing.down(at(x, y, more));
    pointing.release(at(x, y, more));
    await wait();
  };
  const stroke = async (points: [number, number][]) => {
    pointing.down(at(...points[0]));
    for (const p of points.slice(1)) pointing.move(at(...p));
    pointing.release(at(...points.at(-1)!));
    await wait();
  };
  const finish = async () => {
    pointing.finish();
    await wait();
    const things = done.at(-1) ?? [];
    for (const t of things) expect(ScreenPick.parse(t.pick)).toEqual(t.pick);
    return things;
  };
  const widen = async (step: 1 | -1) => {
    pointing.widen(step);
    await wait();
  };
  return { pointing, looked, hover, click, stroke, finish, widen, tag: () => pointing.view().hover?.tag };
}
const cut = (bytes?: Uint8Array) => bytes && (JSON.parse(new TextDecoder().decode(bytes)) as { r: Rect; hide: Rect[]; shot: number });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("things in apps other than the browser", () => {
  it("carry their app's name and their window, read by the app, and whose screen it was", async () => {
    const p = setup({ agentId: "scout" });
    await p.hover(210, 210);
    expect(p.tag()).toBe("Cell · B2");
    await p.click(210, 210);
    const [{ pick }] = await p.finish();
    expect(pick).toMatchObject({ kind: "element", app: { name: "Numbers" }, window: { title: "Prices", id: 7 }, readBy: "app", on: { kind: "computer", computerId: "desk", agentId: "scout" }, element: { role: "cell", name: "B2" } });
    expect(pick).not.toHaveProperty("url");
  });

  it("stay the page's in the browser", async () => {
    const link: PageElement = { url: "https://shop.example/x?token=1", title: "Sales", role: "link", name: "Export", rect: cell.rect, path: [], can: ["press"] };
    const p = setup({ up: () => ({ element: link, window: { ...sheet, app: "Chromium", url: link.url } }) });
    await p.click(210, 210);
    const [{ pick }] = await p.finish();
    expect(pick).toMatchObject({ readBy: "page", url: "https://shop.example/x", window: { title: "Sales", id: 7 } });
    expect(pick).not.toHaveProperty("app");
  });
});

describe("going out past the things", () => {
  it("goes to the window and the whole screen, and back in", async () => {
    const p = setup();
    await p.hover(210, 210);
    await p.widen(1);
    expect(p.tag()).toBe("Table · Totals");
    // nothing further out than the table: its window is next
    await p.widen(1);
    expect(p.tag()).toBe("Window · Prices");
    expect(p.pointing.view().hover!.rect).toEqual(sheet.rect);
    await p.widen(1);
    expect(p.tag()).toBe("Screen");
    await p.widen(1);
    expect(p.tag()).toBe("Screen");
    await p.widen(-1);
    expect(p.tag()).toBe("Window · Prices");
    await p.widen(-1);
    expect(p.tag()).toBe("Table · Totals");
    await p.widen(-1);
    expect(p.tag()).toBe("Cell · B2");
  });

  it("picks the window, asking for that window's words, and the screen", async () => {
    const p = setup({ look: (_rect, window) => ({ element: null, window: sheet, text: window === 7 ? "Week 1  $40" : "everything", secrets: [] }) });
    await p.hover(210, 210);
    await p.widen(1);
    await p.widen(1);
    await p.click(210, 210);
    await p.hover(400, 400);
    await p.widen(1);
    await p.widen(1);
    await p.widen(1);
    await p.click(400, 400);
    const [{ pick: window }, { pick: whole }] = await p.finish();
    expect(window).toMatchObject({ kind: "window", name: "Prices", app: { name: "Numbers" }, window: { title: "Prices", id: 7 }, rect: sheet.rect, text: "Week 1  $40", readBy: "app", sure: 1 });
    expect(whole).toMatchObject({ kind: "display", name: "Whole screen", rect: { x: 0, y: 0, width: 1280, height: 800 }, text: "everything" });
    expect(whole).not.toHaveProperty("window");
  });

  it("is the window while Shift is held, outlined and clicked", async () => {
    const p = setup();
    await p.hover(210, 210, { shift: true });
    expect(p.tag()).toBe("Window · Prices");
    p.pointing.shift(false);
    expect(p.tag()).toBe("Cell · B2");
    await p.click(600, 500, { shift: true });
    const [{ pick }] = await p.finish();
    expect(pick).toMatchObject({ kind: "window", window: { id: 7 } });
  });

  it("is the screen with Shift where there's no window", async () => {
    const p = setup({ up: () => ({ element: null, window: null }) });
    await p.hover(20, 700, { shift: true });
    expect(p.tag()).toBe("Screen");
  });
});

describe("where only the window is known", () => {
  const only = () => ({ element: null, window: sheet });

  it("picks a picture of the patch, with its app and window, and says a picture is all there is", async () => {
    const p = setup({ up: only });
    await p.hover(400, 400);
    expect(p.tag()).toBe("Picture · Numbers");
    await p.click(400, 400);
    const [{ pick, image }] = await p.finish();
    expect(pick).toMatchObject({ kind: "region", pictureOnly: true, app: { name: "Numbers" }, window: { title: "Prices", id: 7 }, rect: { x: 280, y: 320, width: 240, height: 160 } });
    expect(image).toBeDefined();
  });

  it("goes straight from there to the window", async () => {
    const p = setup({ up: only });
    await p.hover(400, 400);
    await p.widen(1);
    expect(p.tag()).toBe("Window · Prices");
  });

  it("doesn't say so where words or things came back", async () => {
    for (const answer of [{ text: "Total" }, { things: [{ role: "text", name: "Total", rect: cell.rect! }] }]) {
      const p = setup({ up: only, look: () => ({ element: null, window: sheet, secrets: [], ...answer }) });
      await p.click(400, 400);
      const [{ pick }] = await p.finish();
      expect(pick).not.toHaveProperty("pictureOnly");
    }
  });
});

describe("an older computer, which only says the element", () => {
  const older = { up: (up: number) => ({ element: { ...cell, app: undefined, url: "https://shop.example/" }, ...(up ? {} : {}) }), look: () => ({ element: cell }) };

  it("has no window or screen to go out to, and Shift changes nothing", async () => {
    const p = setup(older);
    await p.hover(210, 210);
    for (let i = 0; i < 3; i++) await p.widen(1);
    expect(p.tag()).toBe("Cell · B2");
    p.pointing.shift(true);
    expect(p.tag()).toBe("Cell · B2");
  });

  it("takes a dragged region as a picture, cut as it is, claiming nothing about it", async () => {
    const p = setup(older);
    p.pointing.down(at(100, 100));
    p.pointing.release(at(400, 300));
    const [{ pick, image }] = await p.finish();
    expect(pick).toMatchObject({ kind: "region", rect: { x: 100, y: 100, width: 300, height: 200 } });
    for (const key of ["pictureOnly", "hidden", "text", "app", "window"]) expect(pick).not.toHaveProperty(key);
    expect(cut(image)!.hide).toEqual([]);
  });
});

describe("private boxes", () => {
  const box = { x: 420, y: 330, width: 120, height: 24 };
  const withBox = () => ({ element: null, window: sheet, text: "Sign in", secrets: [box] });

  it("are blacked out of a pick's picture and the one around it, and the pick says something was left out", async () => {
    const p = setup({ look: withBox });
    p.pointing.down(at(300, 250));
    p.pointing.release(at(700, 500));
    const [{ pick, image, around }] = await p.finish();
    expect(pick).toMatchObject({ hidden: true, text: "Sign in" });
    expect(cut(image)!.hide).toContainEqual(box);
    expect(cut(around)!.hide).toContainEqual(box);
  });

  it("are asked about in the whole of the picture around a thing, not only the thing", async () => {
    const p = setup({ look: (rect) => ({ element: null, window: sheet, secrets: rect.width > 200 ? [box] : [] }) });
    await p.click(210, 210);
    const [{ pick, image, around }] = await p.finish();
    expect(p.looked.map(([r]) => r.width)).toEqual([640]);
    // the box is beside the thing, not in it
    expect(pick).not.toHaveProperty("hidden");
    expect(cut(around)!.hide).toEqual([box]);
    expect(cut(image)!.hide).toEqual([box]);
  });

  it("leave only what was outlined, not what's around it, when the computer never can say", async () => {
    const p = setup({ look: () => ({ element: null, window: sheet }) });
    await p.click(210, 210);
    const [{ pick, image, around }] = await p.finish();
    expect(cut(image)!.hide).toEqual([]);
    expect(around).toBeUndefined();
    expect(pick).not.toHaveProperty("hidden");
    expect(pick).not.toHaveProperty("unchecked");
  });

  it("leave what's around it out beside a window that can't be looked into, and still black out the ones that are known", async () => {
    // for good: it isn't asked again, and the pick isn't one that couldn't be checked
    const p = setup({ look: () => ({ element: null, window: sheet, things: [], secrets: [{ x: 210, y: 205, width: 20, height: 10 }], blind: true }) });
    await p.click(210, 210);
    const [{ pick, image, around }] = await p.finish();
    expect(cut(image)).toMatchObject({ shot: 1, hide: [{ x: 210, y: 205, width: 20, height: 10 }] });
    expect(around).toBeUndefined();
    expect(pick).toMatchObject({ hidden: true });
    expect(pick).not.toHaveProperty("unchecked");
    expect(p.looked).toHaveLength(1);
    // a window that came while the computer was asked counts too, whichever answer has it
    for (const [first, then] of [[true, undefined], [undefined, true]] as const) {
      let asked = 0;
      const moved = setup({ moves: true, look: () => ({ element: null, window: sheet, things: [], secrets: [], blind: ++asked === 1 ? first : then }) });
      await moved.click(210, 210);
      const [thing] = await moved.finish();
      expect(asked).toBe(2);
      expect(cut(thing.image)).toMatchObject({ shot: 2 });
      expect(thing.around).toBeUndefined();
    }
  });

  it("leave a pick without a picture when what's there didn't answer, asking once more when it was busy", async () => {
    for (const [look, times] of [[() => ({ element: null, window: sheet, unsure: true }), 2], [() => new Promise<null>(() => {}), 1]] as const) {
      const p = setup({ look });
      await p.click(210, 210);
      await vi.advanceTimersByTimeAsync(4000);
      const [{ pick, image, around }] = await p.finish();
      expect([image, around]).toEqual([undefined, undefined]);
      expect(pick).toMatchObject({ unchecked: true, element: { name: "B2" } });
      expect(p.looked).toHaveLength(times);
    }
    // busy at first, and then not
    let asked = 0;
    const p = setup({ look: () => ({ element: null, window: sheet, ...(asked++ ? { secrets: [box] } : { unsure: true }) }) });
    await p.click(210, 210);
    const [{ pick, image }] = await p.finish();
    expect(cut(image)!.hide).toEqual([box]);
    expect(pick).not.toHaveProperty("unchecked");
  });

  it("are those of the very screen that's pictured, when it changed while the computer was asked", async () => {
    // the sign-in page has gone by the time it's asked what's private: the picture from before isn't used
    let asked = 0;
    const p = setup({ moves: true, look: () => ({ element: null, window: sheet, secrets: asked++ ? [box] : [] }) });
    await p.click(210, 210);
    const [{ pick, image, around }] = await p.finish();
    expect(pick.changed).toBe(true);
    expect(cut(image)).toMatchObject({ shot: 2, hide: [box] });
    expect(cut(around)).toMatchObject({ shot: 2, hide: [box] });
  });

  it("refuse a place whose middle is one, from an older computer too", async () => {
    const p = setup({ up: () => ({ element: null }), look: () => ({ element: { ...cell, role: "textbox", name: "Password", secret: true } }) });
    p.pointing.down(at(415, 325));
    p.pointing.release(at(545, 358));
    await vi.advanceTimersByTimeAsync(100);
    expect(p.pointing.view().picks).toHaveLength(0);
  });

  it("can't be picked by dragging or drawing over one", async () => {
    for (const drawing of [false, true]) {
      const p = setup({ look: withBox, drawing });
      // most of it is the box
      if (drawing) await p.stroke([[415, 325], [545, 326], [546, 358], [416, 357], [415, 327]]);
      else {
        p.pointing.down(at(415, 325));
        p.pointing.release(at(545, 358));
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(p.pointing.view().picks).toHaveLength(0);
      expect(p.pointing.view().said).toBe("Private, can't be picked");
    }
  });
});

describe("drawing", () => {
  const round: [number, number][] = [[180, 190], [260, 180], [340, 195], [338, 240], [260, 250], [182, 238], [180, 192]];

  it("round a thing picks it, with its own place, and says it was circled", async () => {
    const things = [{ role: "cell", name: "B2", rect: cell.rect! }];
    const p = setup({ drawing: true, look: () => ({ element: cell, window: sheet, things, text: "B2 $40", secrets: [] }) });
    await p.stroke(round);
    expect(p.pointing.view().picks[0].ink).toHaveLength(8);
    const [{ pick }] = await p.finish();
    expect(pick).toMatchObject({ kind: "element", drawn: "circle", rect: cell.rect, element: { name: "B2" }, app: { name: "Numbers" }, window: { id: 7 } });
  });

  it("under a line picks what's just above it", async () => {
    const p = setup({ drawing: true, look: () => ({ element: null, window: sheet, things: [{ role: "link", name: "Terms", rect: { x: 200, y: 208, width: 100, height: 22 } }], secrets: [] }) });
    await p.stroke([[200, 234], [250, 235], [300, 233]]);
    // the line itself and a line of text above it were asked about
    expect(p.looked[0][0]).toMatchObject({ x: 200, width: 100, y: 205, height: 30 });
    const [{ pick }] = await p.finish();
    expect(pick).toMatchObject({ drawn: "underline", element: { name: "Terms" } });
  });

  it("round several things is the place, with its words", async () => {
    const p = setup({ drawing: true, look: () => ({ element: null, window: sheet, things: [], text: "Week 1\nWeek 2", secrets: [] }) });
    await p.stroke(round);
    const [{ pick, image }] = await p.finish();
    expect(pick).toMatchObject({ kind: "region", drawn: "circle", text: "Week 1\nWeek 2", readBy: "app", rect: { x: 180, y: 180, width: 160, height: 70 } });
    expect(pick).not.toHaveProperty("pictureOnly");
    expect(cut(image)!.r).toEqual({ x: 180, y: 180, width: 160, height: 70 });
  });

  it("leaves the ink with its number until Backspace takes it, and nothing is outlined under the pointer", async () => {
    const p = setup({ drawing: true });
    await p.hover(210, 210);
    expect(p.pointing.view().hover).toBeNull();
    p.pointing.down(at(180, 190));
    p.pointing.move(at(260, 180));
    expect(p.pointing.view().ink).toEqual([{ x: 180, y: 190 }, { x: 260, y: 180 }]);
    for (const [x, y] of round.slice(2)) p.pointing.move(at(x, y));
    p.pointing.release(at(180, 192));
    await vi.advanceTimersByTimeAsync(100);
    expect(p.pointing.view().ink).toBeNull();
    expect(p.pointing.view().picks).toMatchObject([{ n: 1, at: { x: 180, y: 190 } }]);
    p.pointing.removeLast();
    expect(p.pointing.view().picks).toHaveLength(0);
  });

  it("a tap picks what's there, as a click does", async () => {
    const p = setup({ drawing: true });
    await p.click(210, 210);
    const [{ pick }] = await p.finish();
    expect(pick).toMatchObject({ kind: "element", element: { name: "B2" } });
    expect(pick).not.toHaveProperty("drawn");
  });
});
