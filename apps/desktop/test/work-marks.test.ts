import { createRequire } from "node:module";
import { MacAnswer } from "@bubble-ai/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Desk, type Rect, desk, fakeEyes, fakeScreen, later, rect, thing, win } from "./work-fake-eyes.ts";

const require = createRequire(import.meta.url);
const { createSee } = require("../src/work-see.cjs");
const { createMarks } = require("../src/work-marks.cjs");

const NUMBERS = win(42, "Numbers", "Sales", rect(100, 100, 600, 400));
const MAIL = win(7, "Mail", "Inbox", rect(800, 300, 600, 500));
const VAULT = win(13, "Passwords", "Vault", rect(900, 50, 300, 200), { private: true });
const SHARE = { kind: "window", id: 42, app: "Numbers", name: "Sales" };
const SCREEN = { kind: "display", id: "1" };
const things = () => ({
  42: [
    thing("button", "Add Row", rect(120, 110, 80, 24)),
    thing("cell", "B4", rect(130, 160, 100, 24), { value: "4.25" }),
    thing("text", "Clock", rect(600, 110, 80, 20), { value: "12:00" }),
    thing("password box", "PIN", rect(340, 420, 100, 24), { secret: true }),
  ],
  7: [thing("button", "Send", rect(900, 750, 60, 24))],
});
const SCOUT = { name: "Scout", color: "#74dba6" };
const box = (at: object, more: object = {}) => ({ kind: "box", at, ...more });
const LOOKED = { pid: 142, windowId: 42, role: "cell", name: "B4", nth: 0 };

function setup(more: Partial<Desk> = {}, surface: any = SHARE) {
  vi.useFakeTimers();
  const d = desk({ windows: [NUMBERS, MAIL, VAULT], things: things(), ...more });
  const eyes = fakeEyes(d);
  const screen = fakeScreen(d);
  const see = createSee({ eyes, screen });
  see.share(surface, { agent: SCOUT });
  const state = { surface, keep: [] as Rect[] };
  const shows: any[] = [];
  const layer = { draw: vi.fn((x: any) => shows.push(x)), clear: vi.fn(() => shows.push(null)), close: vi.fn() };
  const looks = new Map<string, any>([["3:2", { ...LOOKED, frame: rect(130, 160, 100, 24) }]]);
  const picks = new Map<string, any>();
  const thingOf = vi.fn(async ({ look, n }: any) => looks.get(`${look}:${n}`) ?? null);
  const changed = vi.fn();
  const pick = vi.fn(async (id: string) => picks.get(id) ?? null);
  const marks = createMarks({ eyes, screen, layer, place: see.place, thing: thingOf, pick, shared: () => state.surface, keepOut: () => state.keep, changed });
  marks.ready();
  /** what's drawn now, or null */
  const drawn = () => shows.at(-1) ?? null;
  const rects = () => (drawn()?.marks ?? []).map((m: any) => m.rect);
  const looked = async () => (await see.see({})) as any;
  const numberOf = (answer: any, name: string) => answer.elements.find((e: any) => e.name === name).n;
  return { d, eyes, screen, see, marks, layer, looks, picks, pick, thingOf, state, changed, drawn, rects, looked, numberOf };
}
/** Lets answers in and the soonest timers run. */
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
/** A mark that waits, and what came of it. */
function waiting(marks: any, request: object) {
  const got: { answer?: any } = {};
  void marks.mark(request, SCOUT).then((a: any) => (got.answer = a));
  return got;
}
afterEach(() => vi.useRealTimers());

describe("drawing marks", () => {
  it("draws what was numbered, with the agent, the step and the words beside it", async () => {
    const f = setup();
    const s = await f.looked();
    const answer = await f.marks.mark({ marks: [box({ see: s.see, n: f.numberOf(s, "Add Row") }, { label: "Click\nAdd" }), { kind: "arrow", at: { look: 3, n: 2 }, from: { see: s.see, part: { x: 0.9, y: 0.9, width: 0.05, height: 0.05 } } }], step: { n: 2, of: 4 }, wait: false }, SCOUT);
    expect(MacAnswer.parse(answer)).toEqual({ ok: true });
    expect(f.drawn()).toEqual({
      agent: SCOUT,
      step: { n: 2, of: 4 },
      marks: [
        { id: "1.0", kind: "box", rect: rect(120, 110, 80, 24), label: "Click Add" },
        { id: "1.1", kind: "arrow", rect: rect(130, 160, 100, 24), from: { x: 640, y: 460, width: expect.closeTo(30), height: expect.closeTo(20) } },
      ],
    });
    expect(f.marks.waiting()).toEqual({ step: { n: 2, of: 4 }, next: false });
    expect(f.changed).toHaveBeenCalledTimes(1);
  });

  it("draws a look's thing where it is now, not only where hands saw it", async () => {
    const f = setup();
    // the list scrolled since the look: the cell is lower now
    f.d.things[42] = things()[42].map((t) => (t.name === "B4" ? { ...t, frame: rect(130, 300, 100, 24) } : t));
    expect((await f.marks.mark({ marks: [box({ look: 3, n: 2 })] }, SCOUT)).ok).toBe(true);
    expect(f.rects()).toEqual([rect(130, 300, 100, 24)]);
    // two of them: the one where hands saw it, else by their order
    f.looks.set("3:5", { pid: 142, windowId: 42, role: "button", name: "More", nth: 0, frame: rect(400, 200, 40, 20) });
    f.d.things[42] = [...things()[42], thing("button", "More", rect(400, 150, 40, 20)), thing("button", "More", rect(400, 200, 40, 20))];
    await f.marks.mark({ marks: [box({ look: 3, n: 5 })] }, SCOUT);
    expect(f.rects()).toEqual([rect(400, 200, 40, 20)]);
    f.looks.set("3:5", { pid: 142, windowId: 42, role: "button", name: "More", nth: 1 });
    await f.marks.mark({ marks: [box({ look: 3, n: 5 })] }, SCOUT);
    expect(f.rects()).toEqual([rect(400, 200, 40, 20)]);
    // one that eyes doesn't list at all is where hands saw it
    f.looks.set("3:6", { pid: 142, windowId: 42, role: "row", name: "Alex", nth: 0, frame: rect(120, 250, 200, 24) });
    await f.marks.mark({ marks: [box({ look: 3, n: 6 })] }, SCOUT);
    expect(f.rects()).toEqual([rect(120, 250, 200, 24)]);
  });

  it("draws a look's thing hands has no place for by finding it, and a pick where it is", async () => {
    const f = setup();
    f.looks.set("3:2", LOOKED);
    f.picks.set("p1", { rect: rect(120, 110, 80, 24), windowId: 42 });
    // half off the window: cut to what's shared
    f.picks.set("p2", { rect: rect(650, 300, 200, 40), windowId: 42 });
    expect(await f.marks.mark({ marks: [box({ look: 3, n: 2 }), box({ pick: "p1" }), box({ pick: "p2" })] }, SCOUT)).toEqual({ ok: true });
    expect(f.rects()).toEqual([rect(130, 160, 100, 24), rect(120, 110, 80, 24), rect(650, 300, 50, 40)]);
    expect(f.eyes.region).toHaveBeenCalledWith(NUMBERS.frame, { window: 42 });
  });

  const refusals: [string, object, (f: ReturnType<typeof setup>) => void][] = [
    ["outside", box({ pick: "mail" }), (f) => f.picks.set("mail", { rect: rect(900, 750, 60, 24), windowId: 7 })],
    ["outside", box({ pick: "bare" }), (f) => f.picks.set("bare", { rect: rect(20, 20, 30, 30), windowId: null })],
    ["private", box({ look: 3, n: 2 }), (f) => (f.d.windows = [win(13, "Passwords", "", rect(150, 150, 100, 100), { private: true }), NUMBERS])],
    ["secret", box({ pick: "pin" }), (f) => f.picks.set("pin", { rect: rect(360, 425, 20, 10), windowId: 42 })],
    ["covered", box({ look: 3, n: 2 }), (f) => (f.d.windows = [win(7, "Mail", "Inbox", rect(150, 150, 600, 500)), NUMBERS])],
    ["system", box({ look: 3, n: 2 }), (f) => (f.d.windows = [win(66, "coreautha", "", rect(150, 150, 300, 200), { app: "com.apple.coreautha" }), NUMBERS])],
    ["system", box({ look: 3, n: 2 }), (f) => (f.d.windows = [win(66, "Numbers", "Alert", rect(150, 150, 300, 200), { layer: 8 }), NUMBERS])],
    ["keep-out", box({ look: 3, n: 2 }), (f) => (f.state.keep = [rect(0, 0, 1440, 155)])],
    ["stale", box({ look: 9, n: 1 }), () => {}],
    ["stale", box({ pick: "nothing" }), () => {}],
    ["stale", box({ see: 4, n: 1 }), () => {}],
  ];
  it.each(refusals)("refuses all of them when one is %s, saying which", async (code, bad, arrange) => {
    const f = setup();
    f.looks.set("3:1", { ...LOOKED, name: "Add Row", role: "button", frame: rect(120, 110, 80, 24) });
    arrange(f);
    const answer = MacAnswer.parse(await f.marks.mark({ marks: [box({ look: 3, n: 1 }), bad] }, SCOUT));
    // the covering cases cover only the second
    expect(answer.code).toBe(code);
    expect(answer.error).toMatch(/^Mark [12] \(box\): .+ Nothing was drawn\.$/);
    expect(f.layer.draw).not.toHaveBeenCalled();
    expect(f.marks.waiting()).toEqual({ step: null, next: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refuses private things it only learns of by reading, and an arrow from somewhere not allowed", async () => {
    const f = setup();
    f.eyes.region.mockResolvedValue({ ok: true, private: true, text: "", elements: [], windows: [] });
    expect((await f.marks.mark({ marks: [box({ look: 3, n: 2 })] }, SCOUT)).code).toBe("private");
    f.eyes.region.mockReset();
    f.eyes.region.mockResolvedValue({ ok: false, code: "busy", error: "busy" });
    expect((await f.marks.mark({ marks: [box({ look: 3, n: 2 })] }, SCOUT)).code).toBe("failed");
    f.eyes.region.mockReset();
    f.eyes.region.mockResolvedValue({ ok: true, elements: [], windows: [], text: "" });
    f.picks.set("away", { rect: rect(900, 750, 60, 24), windowId: 7 });
    expect((await f.marks.mark({ marks: [{ kind: "arrow", at: { look: 3, n: 2 }, from: { pick: "away" } }] }, SCOUT)).code).toBe("outside");
  });

  it("passes on why a see's number can't be found", async () => {
    const f = setup();
    const s = await f.looked();
    const answer = await f.marks.mark({ marks: [box({ see: s.see, n: 40 })] }, SCOUT);
    expect(answer).toEqual({ ok: false, code: "stale", error: `Mark 1 (box): There's no 40 in see ${s.see}. See again. Nothing was drawn.` });
  });

  it("refuses what it can't read, nothing shared, and a computer it can't draw on", async () => {
    const f = setup();
    for (const request of [{}, { marks: [] }, { marks: Array(9).fill(box({ look: 3, n: 2 })) }, { marks: [{ kind: "laser", at: { look: 3, n: 2 } }] }, { marks: [box({ look: 3 })] }, { marks: [box({ see: 1, part: { x: "0" } })] }, { marks: [box({ look: 3, n: 2 }, { from: { nowhere: 1 } })] }]) {
      expect((await f.marks.mark(request, SCOUT)).code).toBe("bad");
    }
    f.state.surface = null;
    expect((await f.marks.mark({ marks: [box({ look: 3, n: 2 })] }, SCOUT)).code).toBe("nothing");
    // with nothing shared yet, only what they pointed at
    f.state.surface = { kind: "none" };
    f.picks.set("p1", { rect: rect(120, 110, 80, 24), windowId: 42 });
    expect((await f.marks.mark({ marks: [box({ look: 3, n: 2 })] }, SCOUT)).code).toBe("nothing");
    expect((await f.marks.mark({ marks: [box({ pick: "p1" })] }, SCOUT)).ok).toBe(true);
    const bare = createMarks({ eyes: f.eyes, layer: null, place: f.see.place, shared: () => SHARE });
    expect((await bare.mark({ marks: [box({ look: 3, n: 2 })] }, SCOUT)).code).toBe("none");
  });

  it("takes a sheet of the shared window as part of it, and any other window of that app as over it", async () => {
    const f = setup();
    const sheet = win(43, "Numbers", "", rect(250, 130, 300, 200), { pid: NUMBERS.pid });
    f.d.windows = [sheet, NUMBERS];
    f.d.things[43] = [thing("button", "OK", rect(350, 280, 60, 24))];
    f.picks.set("ok", { rect: rect(350, 280, 60, 24), windowId: 43 });
    expect((await f.marks.mark({ marks: [box({ pick: "ok" })] }, SCOUT)).ok).toBe(true);
    // one of the same app that isn't a sheet: it covers, and nothing on it is theirs to mark
    for (const other of [{ ...sheet, title: "Compose" }, { ...sheet, frame: rect(120, 130, 300, 200) }, { ...sheet, frame: rect(250, 400, 300, 90) }]) {
      f.d.windows = [other, NUMBERS];
      expect((await f.marks.mark({ marks: [box({ pick: "ok" })] }, SCOUT)).code).toBe("outside");
    }
  });

  it("draws through a screen tool's see-through sheet, though not through a real floating window", async () => {
    const tool = win(70, "Screen Tool", "", rect(0, 0, 1440, 900), { layer: 8 });
    const f = setup({ windows: [tool, NUMBERS] });
    expect((await f.marks.mark({ marks: [box({ look: 3, n: 2 })] }, SCOUT)).ok).toBe(true);
    f.d.windows = [{ ...tool, frame: rect(100, 100, 400, 300), layer: 3 }, NUMBERS];
    expect((await f.marks.mark({ marks: [box({ look: 3, n: 2 })] }, SCOUT)).code).toBe("covered");
  });

  it("on a whole screen, draws on any window there and on the screen itself, but not under another", async () => {
    const f = setup({}, SCREEN);
    f.picks.set("desk", { rect: rect(20, 20, 30, 30), windowId: null });
    f.picks.set("mail", { rect: rect(900, 750, 60, 24), windowId: 7 });
    const s = await f.looked();
    expect((await f.marks.mark({ marks: [box({ pick: "desk" }), box({ pick: "mail" }), box({ see: s.see, n: f.numberOf(s, "Add Row") })] }, SCOUT)).ok).toBe(true);
    expect((await f.marks.mark({ marks: [box({ see: s.see, part: { x: 0.2, y: 0.2, width: 0.01, height: 0.01 } })] }, SCOUT)).ok).toBe(true);
    // on the private window, or partly on the screen beside: cut or refused
    expect((await f.marks.mark({ marks: [box({ see: s.see, part: { x: 0.7, y: 0.1, width: 0.01, height: 0.01 } })] }, SCOUT)).code).toBe("private");
    f.picks.set("off", { rect: rect(1430, 880, 100, 100), windowId: null });
    expect((await f.marks.mark({ marks: [box({ pick: "off" })] }, SCOUT)).ok).toBe(true);
    expect(f.rects()).toEqual([rect(1430, 880, 10, 20)]);
    f.picks.set("elsewhere", { rect: rect(1600, 100, 50, 50), windowId: null });
    expect((await f.marks.mark({ marks: [box({ pick: "elsewhere" })] }, SCOUT)).code).toBe("outside");
  });
});

describe("what differs between two things", () => {
  const pair = (s: any, f: ReturnType<typeof setup>, a: string, b: string) => ({ kind: "differ", at: { see: s.see, n: f.numberOf(s, a) }, and: { see: s.see, n: f.numberOf(s, b) }, label: "4.25, not 12:00" });

  it("draws both places as one mark, and neither while one of them is out of sight", async () => {
    const f = setup();
    const s = await f.looked();
    expect(await f.marks.mark({ marks: [pair(s, f, "B4", "Clock")] }, SCOUT)).toEqual({ ok: true });
    expect(f.drawn().marks).toEqual([{ id: "1.0", kind: "differ", rect: rect(130, 160, 100, 24), from: rect(600, 110, 80, 20), label: "4.25, not 12:00" }]);
    f.state.keep = [rect(590, 100, 60, 40)];
    await tick(1000);
    expect(f.drawn()).toBeNull();
    f.state.keep = [];
    await tick(1000);
    expect(f.drawn().marks).toHaveLength(1);
  });

  it("follows scrolling at both ends, and shows them only together, once both are at rest", async () => {
    const f = setup();
    const ADD = rect(120, 110, 80, 24), CELL = rect(130, 160, 100, 24);
    const lower = (r: Rect, by: number) => rect(r.x, r.y + by, r.width, r.height);
    f.picks.set("add", { rect: ADD, windowId: 42 });
    f.picks.set("cell", { rect: CELL, windowId: 42 });
    const differ = { kind: "differ", at: { pick: "add" }, and: { pick: "cell" } };
    expect(await f.marks.mark({ marks: [differ] }, SCOUT)).toEqual({ ok: true });
    expect(f.eyes.follow).toHaveBeenLastCalledWith([42]);
    f.picks.set("add", { rect: lower(ADD, 50), windowId: 42 });
    f.picks.set("cell", { rect: lower(CELL, 50), windowId: 42 });
    f.eyes.emit("scrolled", { window: 42 });
    expect(f.drawn()).toBeNull();
    await tick(150);
    // the first has stopped, the second is still going
    f.picks.set("cell", { rect: lower(CELL, 70), windowId: 42 });
    await tick(150);
    expect(f.drawn()).toBeNull();
    await tick(150);
    expect(f.drawn().marks).toEqual([expect.objectContaining({ rect: lower(ADD, 50), from: lower(CELL, 70) })]);
    // one scrolled out of view takes both out of sight, and brings both back
    f.picks.set("cell", { away: "unseen" });
    f.eyes.emit("scrolled", { window: 42 });
    await tick(600);
    expect(f.drawn()).toBeNull();
    f.picks.set("cell", { rect: CELL, windowId: 42 });
    f.eyes.emit("scrolled", { window: 42 });
    await tick(600);
    expect(f.drawn().marks).toHaveLength(1);
    // one that's gone takes the other along
    f.picks.delete("cell");
    f.eyes.emit("scrolled", { window: 42 });
    await tick(600);
    expect(f.drawn()).toBeNull();
    expect(f.eyes.follow).toHaveBeenLastCalledWith([]);
  });

  it("is answered by a click on either of the two", async () => {
    for (const [role, name] of [["cell", "B4"], ["text", "Clock"]]) {
      const f = setup();
      const s = await f.looked();
      const got = waiting(f.marks, { marks: [pair(s, f, "B4", "Clock")], wait: true });
      await tick(10);
      f.eyes.emit("pressed", { window: { id: 42 }, on: { role, name } });
      await tick(2000);
      expect(got.answer, name).toEqual({ ok: true, after: "changed" });
    }
  });

  it("holds the second place to the same rules as the first, and needs it", async () => {
    const f = setup({}, SCREEN);
    f.picks.set("vault", { rect: rect(910, 60, 50, 20), windowId: 13 });
    const s = await f.looked();
    const first = { see: s.see, n: f.numberOf(s, "B4") };
    expect(await f.marks.mark({ marks: [{ kind: "differ", at: first, and: { pick: "vault" } }] }, SCOUT)).toMatchObject({ ok: false, code: "private" });
    expect(await f.marks.mark({ marks: [{ kind: "differ", at: first }] }, SCOUT)).toMatchObject({ ok: false, code: "bad" });
    expect(f.layer.draw).not.toHaveBeenCalled();
  });

  it("leaves out a kind it doesn't know, says how many, and draws the rest", async () => {
    const f = setup();
    const s = await f.looked();
    const known = box({ see: s.see, n: f.numberOf(s, "B4") });
    expect(await f.marks.mark({ marks: [{ kind: "sparkle", at: {} }, known] }, SCOUT)).toEqual({ ok: true, skipped: 1 });
    expect(f.drawn().marks.map((m: any) => m.kind)).toEqual(["box"]);
    expect(await f.marks.mark({ marks: [{ kind: "sparkle", at: {} }] }, SCOUT)).toMatchObject({ ok: false, code: "bad" });
    const waits = waiting(f.marks, { marks: [{ kind: "sparkle", at: {} }, known], wait: true });
    await tick();
    f.marks.next();
    await tick();
    expect(waits.answer).toEqual({ ok: true, after: "next", skipped: 1 });
  });
});

describe("marks staying with their things", () => {
  const up = async (request: object = {}, surface: any = SHARE) => {
    const f = setup({}, surface);
    const s = await f.looked();
    const add = f.numberOf(s, "Add Row");
    expect((await f.marks.mark({ marks: [box({ see: s.see, n: add }), box({ look: 3, n: 2 })], ...request }, SCOUT)).ok).toBe(true);
    /** everything in the shared window, and it, moved */
    const shift = (dx: number, dy: number) => {
      f.d.windows = f.d.windows.map((w) => (w.id === 42 ? { ...w, frame: rect(w.frame.x + dx, w.frame.y + dy, w.frame.width, w.frame.height) } : w));
      f.d.things[42] = f.d.things[42].map((t) => ({ ...t, frame: rect(t.frame.x + dx, t.frame.y + dy, t.frame.width, t.frame.height) }));
      f.looks.set("3:2", { ...LOOKED, frame: f.d.things[42][1].frame });
      return f.d.windows.find((w) => w.id === 42)!.frame;
    };
    return { ...f, shift, add, s };
  };

  it("comes along at once when the window moves, then checks", async () => {
    const f = await up();
    const frame = f.shift(50, 20);
    f.eyes.emit("moved", { window: 42, frame });
    expect(f.rects()).toEqual([rect(170, 130, 80, 24), rect(180, 180, 100, 24)]);
    f.eyes.region.mockClear();
    await tick(1000);
    // no looking things up again for a move
    expect(f.eyes.region).not.toHaveBeenCalled();
    expect(f.rects()).toEqual([rect(170, 130, 80, 24), rect(180, 180, 100, 24)]);
  });

  it("looks again after a resize, a scroll or a change, and goes when the thing is gone", async () => {
    const f = await up();
    f.d.windows = [{ ...NUMBERS, frame: rect(100, 100, 700, 450) }, MAIL, VAULT];
    f.d.things[42] = f.d.things[42].map((t) => (t.name === "Add Row" ? { ...t, frame: rect(130, 120, 90, 24) } : t));
    f.eyes.emit("moved", { window: 42, frame: rect(100, 100, 700, 450) });
    await tick(200);
    expect(f.rects()[0]).toEqual(rect(130, 120, 90, 24));
    // scrolled: the cell is elsewhere now, and hands no longer remembers its look
    f.looks.clear();
    f.d.things[42] = f.d.things[42].map((t) => (t.name === "B4" ? { ...t, frame: rect(130, 300, 100, 24) } : t));
    f.eyes.emit("changed", { window: { id: 42 } });
    await tick(200);
    expect(f.rects()).toEqual([rect(130, 120, 90, 24), rect(130, 300, 100, 24)]);
    f.d.things[42] = f.d.things[42].filter((t) => t.name !== "Add Row");
    f.eyes.emit("changed", { window: { id: 42 } });
    await tick(200);
    expect(f.rects()).toEqual([rect(130, 300, 100, 24)]);
  });

  it("goes when the window closes, hides or turns private", async () => {
    for (const change of [
      (f: any) => f.eyes.emit("gone", { window: 42, why: "closed" }),
      (f: any) => f.eyes.emit("gone", { window: 42, why: "hidden" }),
      (f: any) => f.eyes.emit("gone", { why: "stopped" }),
      // no event says so: the check once a second does
      (f: any) => (f.d.windows = [MAIL]),
      (f: any) => (f.d.windows = [{ ...NUMBERS, private: true }]),
      (f: any) => (f.d.windows = [win(13, "Passwords", "", rect(100, 100, 600, 500), { private: true }), NUMBERS]),
    ]) {
      const f = await up();
      change(f);
      await tick(1000);
      expect(f.drawn()).toBeNull();
      expect(f.marks.waiting()).toEqual({ step: null, next: false });
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("is out of sight while something covers it, and comes back once it's clear", async () => {
    const f = await up();
    const mail = win(7, "Mail", "Inbox", rect(100, 100, 600, 500));
    // no event says so: the check once a second does, and nothing is ever drawn on the window above
    f.d.windows = [mail, NUMBERS];
    await tick(1000);
    expect(f.drawn()).toBeNull();
    f.d.windows = [{ ...mail, frame: rect(100, 150, 600, 500) }, NUMBERS];
    f.eyes.emit("front", { shared: false });
    await tick(200);
    expect(f.rects()).toEqual([rect(120, 110, 80, 24)]);
    // back, but a password box sits where the cell was by now: that one is gone for good
    f.d.windows = [NUMBERS, mail];
    f.d.things[42] = [...things()[42], thing("password box", "Code", rect(130, 160, 100, 24), { secret: true })];
    await tick(1000);
    expect(f.rects()).toEqual([rect(120, 110, 80, 24)]);
    // a system alert over it too
    f.d.windows = [win(66, "coreautha", "", rect(100, 100, 300, 200), { app: "com.apple.coreautha" }), NUMBERS];
    await tick(1000);
    expect(f.drawn()).toBeNull();
    f.d.windows = [NUMBERS];
    await tick(1000);
    expect(f.rects()).toEqual([rect(120, 110, 80, 24)]);
    // and it still goes by itself
    f.d.windows = [mail, NUMBERS];
    await tick(2 * 60_000);
    expect(vi.getTimerCount()).toBe(0);
    f.d.windows = [NUMBERS];
    await tick(2000);
    expect(f.drawn()).toBeNull();
  });

  it("waits out being dragged under the bar, and comes back", async () => {
    const f = await up({}, SHARE);
    f.state.keep = [rect(0, 0, 1440, 60)];
    const frame = f.shift(0, -80);
    f.eyes.emit("moved", { window: 42, frame });
    // Add Row is under the bar now, the cell isn't
    expect(f.rects()).toEqual([rect(130, 80, 100, 24)]);
    await tick(1000);
    expect(f.rects()).toEqual([rect(130, 80, 100, 24)]);
    const back = f.shift(0, 80);
    f.eyes.emit("moved", { window: 42, frame: back });
    await tick(1000);
    expect(f.rects()).toEqual([rect(120, 110, 80, 24), rect(130, 160, 100, 24)]);
  });

  it("is taken down while a question is up, and comes back if still true", async () => {
    const f = await up();
    f.marks.hide(true);
    expect(f.drawn()).toBeNull();
    expect(vi.getTimerCount()).toBe(1);
    f.shift(10, 0);
    f.eyes.emit("moved", { window: 42, frame: f.d.windows[0]!.frame });
    expect(f.drawn()).toBeNull();
    f.marks.hide(false);
    await tick(10);
    expect(f.rects()).toEqual([rect(130, 110, 80, 24), rect(140, 160, 100, 24)]);
    // and one asked for meanwhile is kept for after
    f.marks.hide(true);
    expect((await f.marks.mark({ marks: [box({ look: 3, n: 2 })] }, SCOUT)).ok).toBe(true);
    expect(f.drawn()).toBeNull();
    f.marks.hide(false);
    await tick(10);
    expect(f.rects()).toEqual([rect(140, 160, 100, 24)]);
  });

  it("goes by itself after two minutes, or when cleared", async () => {
    const f = await up();
    await tick(2 * 60_000 - 1);
    expect(f.drawn()).not.toBeNull();
    await tick(1);
    expect(f.drawn()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    const g = await up();
    g.marks.clear();
    expect(g.drawn()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("looks again at the next check when the helper was busy", async () => {
    const f = await up();
    f.d.things[42] = f.d.things[42].map((t) => (t.name === "Add Row" ? { ...t, frame: rect(130, 120, 80, 24) } : t));
    f.eyes.region.mockResolvedValueOnce({ ok: false, code: "busy", error: "busy" });
    f.eyes.windows.mockResolvedValueOnce({ ok: false, code: "busy", error: "busy" });
    f.eyes.emit("changed", { window: { id: 42 } });
    await tick(200);
    expect(f.rects()[0]).toEqual(rect(120, 110, 80, 24));
    await tick(3000);
    expect(f.rects()[0]).toEqual(rect(130, 120, 80, 24));
  });

  it("counts a window's move from where it was when the thing was found", async () => {
    const f = setup();
    const s = await f.looked();
    const add = f.numberOf(s, "Add Row");
    // it moves between the list of windows and the finding of the thing
    const real = f.eyes.windows.getMockImplementation()!;
    f.eyes.windows.mockImplementationOnce(async () => {
      const before = await real();
      f.d.windows = [{ ...NUMBERS, frame: rect(150, 100, 600, 400) }];
      f.d.things[42] = things()[42].map((t) => ({ ...t, frame: rect(t.frame.x + 50, t.frame.y, t.frame.width, t.frame.height) }));
      return before;
    });
    expect((await f.marks.mark({ marks: [box({ see: s.see, n: add })] }, SCOUT)).ok).toBe(true);
    await tick(1000);
    expect(f.rects()).toEqual([rect(170, 110, 80, 24)]);
  });

  it("is drawn again after a screen changes, since the layer starts its windows over", async () => {
    const f = await up();
    f.layer.draw.mockClear();
    f.screen.emit("display-metrics-changed");
    await tick(200);
    expect(f.layer.draw).toHaveBeenCalledTimes(1);
    expect(f.rects()).toEqual([rect(120, 110, 80, 24), rect(130, 160, 100, 24)]);
  });

  it("never looks twice at once", async () => {
    const f = await up();
    let running = 0;
    let most = 0;
    const real = f.eyes.windows.getMockImplementation()!;
    f.eyes.windows.mockImplementation(async () => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 700));
      running--;
      return real();
    });
    for (let i = 0; i < 40; i++) {
      f.eyes.emit("changed", { window: { id: 42 } });
      f.eyes.emit("moved", { window: 42, frame: f.d.windows[0]!.frame });
      await tick(33);
    }
    await tick(5000);
    expect(most).toBe(1);
  });
});

describe("a mark that waits", () => {
  const ask = async (f = setup()) => {
    const got = waiting(f.marks, { marks: [box({ look: 3, n: 2 })], step: { n: 1, of: 2 }, wait: true });
    await tick(10);
    return { ...f, got };
  };
  const clock = (value: string) => ({ window: { id: 42 }, on: { role: "text", name: "Clock", value } });

  it("answers once they did something and the screen then stopped changing", async () => {
    const f = await ask();
    expect(f.marks.waiting()).toEqual({ step: { n: 1, of: 2 }, next: true });
    f.eyes.emit("pressed", { window: { id: 42 }, on: { role: "cell", name: "B4" } });
    f.eyes.emit("changed", { window: { id: 42 } });
    await tick(300);
    f.eyes.emit("window", { window: { id: 42, title: "Sales 2" } });
    await tick(399);
    expect(f.got.answer).toBeUndefined();
    await tick(1);
    expect(MacAnswer.parse(f.got.answer)).toEqual({ ok: true, after: "changed" });
    // the marks stay, so the pointer goes on from there to the next
    expect(f.drawn()).not.toBeNull();
    expect(f.marks.waiting()).toEqual({ step: { n: 1, of: 2 }, next: false });
  });

  it("isn't answered by a clock, or by the mouse moving while the clock ticks", async () => {
    const f = await ask();
    for (let s = 1; s <= 3; s++) {
      f.eyes.emit("changed", clock(`12:0${s}`));
      await tick(1000);
    }
    // they move the mouse: the clock still says nothing about them
    f.d.idle = 0.2;
    for (let s = 4; s <= 8; s++) {
      f.eyes.emit("changed", clock(`12:0${s}`));
      await tick(1000);
    }
    expect(f.got.answer).toBeUndefined();
    f.eyes.emit("changed", { window: { id: 42 }, on: { role: "text", name: "Total", value: "9" } });
    await tick(400);
    expect(f.got.answer).toEqual({ ok: true, after: "changed" });
  });

  it("isn't answered by a click that changes nothing", async () => {
    const f = await ask();
    f.d.idle = 0;
    f.eyes.emit("pressed", { window: { id: 42 }, on: { role: "button", name: "Add Row" } });
    await tick(44_000);
    expect(f.got.answer).toBeUndefined();
    await tick(1000);
    expect(f.got.answer).toEqual({ ok: true, after: "timeout" });
  });

  it("is answered by a click on the very thing that's marked, even when nothing there changes", async () => {
    const f = await ask();
    f.eyes.emit("pressed", { window: { id: 42 }, on: { role: "cell", name: "B4" } });
    await tick(1900);
    expect(f.got.answer).toBeUndefined();
    // a second click on it doesn't start the wait over
    f.eyes.emit("pressed", { window: { id: 42 }, on: { role: "cell", name: "B4" } });
    await tick(100);
    expect(f.got.answer).toEqual({ ok: true, after: "changed" });
    // the same for something numbered in a see
    const g = setup();
    const seen = await g.looked();
    const got = waiting(g.marks, { marks: [box({ see: seen.see, n: g.numberOf(seen, "Add Row") })], wait: true });
    await tick(10);
    g.eyes.emit("pressed", { window: { id: 42 }, on: { role: "button", name: "Add Row" } });
    await tick(2000);
    expect(got.answer).toEqual({ ok: true, after: "changed" });
  });

  it("counts their own input since the mark went up, not before it", async () => {
    const f = setup();
    // their last input was before the mark
    f.d.idle = 30;
    const { got } = await ask(f);
    f.eyes.emit("changed", { window: { id: 42 } });
    await tick(1000);
    expect(got.answer).toBeUndefined();
    f.d.idle = 0;
    f.eyes.emit("changed", { window: { id: 42 } });
    await tick(400);
    expect(got.answer).toEqual({ ok: true, after: "changed" });
  });

  it("ends a wait that keeps changing, three seconds on at most", async () => {
    const f = await ask();
    f.eyes.emit("pressed", { window: { id: 42 }, on: { role: "button", name: "Play" } });
    let at = 0;
    for (; at < 6000 && !f.got.answer; at += 300) {
      f.eyes.emit("changed", { window: { id: 42 } });
      await tick(300);
    }
    expect(at).toBeGreaterThanOrEqual(3000);
    expect(at).toBeLessThanOrEqual(3300);
  });

  it("answers Next, and after 45 seconds that nothing happened", async () => {
    const f = await ask();
    f.marks.next();
    await tick();
    expect(f.got.answer).toEqual({ ok: true, after: "next" });
    expect(f.marks.waiting().next).toBe(false);
    const g = await ask();
    await tick(45_000);
    expect(g.got.answer).toEqual({ ok: true, after: "timeout" });
    await tick(2 * 60_000);
    expect(g.drawn()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is replaced by the next mark, but not by one that's refused", async () => {
    const f = await ask();
    expect((await f.marks.mark({ marks: [box({ look: 9, n: 1 })] }, SCOUT)).code).toBe("stale");
    expect(f.got.answer).toBeUndefined();
    expect((await f.marks.mark({ marks: [box({ look: 3, n: 2 })] }, SCOUT)).ok).toBe(true);
    await tick();
    expect(f.got.answer).toEqual({ ok: false, code: "replaced", error: expect.any(String) });
    expect(f.marks.waiting()).toEqual({ step: null, next: false });
  });

  it("ends with the answer given when it all ends, and when cleared", async () => {
    const f = await ask();
    f.marks.end({ ok: false, code: "paused", error: "They paused it." });
    await tick();
    expect(f.got.answer).toEqual({ ok: false, code: "paused", error: "They paused it." });
    expect(f.drawn()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    const g = await ask();
    g.marks.clear();
    await tick();
    expect(g.got.answer.code).toBe("cleared");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is still answered when what was marked is pressed away", async () => {
    const f = await ask();
    f.eyes.emit("pressed", { window: { id: 42 }, on: { role: "cell", name: "B4" } });
    f.d.things[42] = [];
    f.looks.clear();
    f.d.windows = [NUMBERS];
    f.eyes.emit("window", { window: { id: 7 } });
    await tick(150);
    expect(f.drawn()).toBeNull();
    await tick(300);
    expect(f.got.answer).toEqual({ ok: true, after: "changed" });
    expect(f.marks.waiting()).toEqual({ step: null, next: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("hears nothing while a question is up, or about private things", async () => {
    const f = await ask();
    f.marks.hide(true);
    f.eyes.emit("pressed", { window: { id: 42 }, on: { role: "button", name: "Allow" } });
    f.eyes.emit("changed", { window: { id: 42 } });
    await tick(1000);
    f.marks.hide(false);
    f.d.idle = 0;
    f.eyes.emit("changed", { private: true, window: { id: 13 } });
    await tick(1000);
    expect(f.got.answer).toBeUndefined();
    expect(f.changed).toHaveBeenCalledTimes(1);
  });

  it("found after it all ended, or after a newer one, is never drawn", async () => {
    const f = setup();
    const slow = later<any>();
    f.thingOf.mockImplementationOnce(() => slow.promise);
    const first = f.marks.mark({ marks: [box({ look: 3, n: 1 })] }, SCOUT);
    await tick();
    expect((await f.marks.mark({ marks: [box({ look: 3, n: 2 })] }, SCOUT)).ok).toBe(true);
    slow.answer({ ...LOOKED, frame: rect(120, 110, 80, 24) });
    expect((await first).code).toBe("replaced");
    expect(f.rects()).toEqual([rect(130, 160, 100, 24)]);
    const late = later<any>();
    f.thingOf.mockImplementationOnce(() => late.promise);
    const second = f.marks.mark({ marks: [box({ look: 3, n: 1 })], wait: true }, SCOUT);
    await tick();
    f.marks.end({ ok: false, code: "over", error: "Stopped." });
    late.answer({ ...LOOKED, frame: rect(120, 110, 80, 24) });
    expect(await second).toEqual({ ok: false, code: "over", error: "Stopped." });
    expect(f.drawn()).toBeNull();
    const third = later<any>();
    f.thingOf.mockImplementationOnce(() => third.promise);
    const shared = f.marks.mark({ marks: [box({ look: 3, n: 1 })] }, SCOUT);
    await tick();
    f.state.surface = { kind: "window", id: 7, app: "Mail", name: "Inbox" };
    third.answer({ ...LOOKED, frame: rect(120, 110, 80, 24) });
    expect((await shared).ok).toBe(false);
    expect(f.drawn()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("marks on what was picked", () => {
  const ADD = rect(120, 110, 80, 24);
  const CELL = rect(130, 160, 100, 24);
  const at = (frame: Rect, windowId: number | null = 42) => ({ rect: frame, windowId });
  const lower = (r: Rect, by: number) => rect(r.x, r.y + by, r.width, r.height);

  const up = async (surface: any = SHARE, more: object[] = []) => {
    const f = setup({}, surface);
    f.picks.set("add", at(ADD));
    f.picks.set("cell", at(CELL));
    f.picks.set("send", at(rect(900, 750, 60, 24), 7));
    expect(await f.marks.mark({ marks: [box({ pick: "add" }), ...more] }, SCOUT)).toEqual({ ok: true });
    /** how often the pick was looked for since */
    f.pick.mockClear();
    return { ...f, looks_: () => f.pick.mock.calls.length };
  };

  it("hears the wheel over just the windows such marks are in, and none while none is shown", async () => {
    const f = await up(SCREEN, [box({ pick: "send" }), box({ look: 3, n: 2 })]);
    const heard = () => f.eyes.follow.mock.calls.map(([w]) => w);
    expect(heard()).toEqual([[7, 42]]);
    f.marks.hide(true);
    f.marks.hide(false);
    await tick(10);
    expect(heard()).toEqual([[7, 42], [], [7, 42]]);
    f.eyes.emit("gone", { window: 7, why: "closed" });
    expect(heard().at(-1)).toEqual([42]);
    f.marks.clear();
    expect(heard().at(-1)).toEqual([]);
    // a mark on a thing that isn't a pick asks for nothing
    const g = setup();
    await g.marks.mark({ marks: [box({ look: 3, n: 2 })] }, SCOUT);
    g.marks.clear();
    expect(g.eyes.follow).not.toHaveBeenCalled();
  });

  it("hides at once when its window scrolls, and isn't drawn again while it's still moving", async () => {
    // a mark on something that isn't a pick is left to what else says it changed
    const f = await up(SHARE, [box({ look: 3, n: 2 })]);
    f.picks.set("add", at(lower(ADD, 50)));
    f.eyes.emit("scrolled", { window: 7 });
    expect(f.rects()).toEqual([ADD, CELL]);
    f.eyes.emit("scrolled", { window: 42 });
    expect(f.rects()).toEqual([CELL]);
    // still going at each look: never two alike
    for (let i = 1; i <= 4; i++) {
      f.picks.set("add", at(lower(ADD, 50 + i * 10)));
      f.eyes.emit("scrolled", { window: 42 });
      await tick(150);
      expect(f.rects()).toEqual([CELL]);
    }
    await tick(150);
    expect(f.rects()).toEqual([lower(ADD, 90), CELL]);
  });

  it("goes when its window scrolls and nothing in there tells where it went", async () => {
    const f = await up(SHARE);
    f.picks.set("add", { ...at(ADD), loose: true });
    expect(await f.marks.mark({ marks: [box({ pick: "add" }), box({ pick: "cell" })] }, SCOUT)).toEqual({ ok: true });
    f.eyes.emit("scrolled", { window: 7 });
    expect(f.rects()).toEqual([ADD, CELL]);
    f.eyes.emit("scrolled", { window: 42 });
    await tick(500);
    expect(f.rects()).toEqual([CELL]);
    f.picks.set("cell", { ...at(CELL), loose: true });
    await f.marks.mark({ marks: [box({ pick: "cell" })] }, SCOUT);
    f.eyes.emit("scrolled", { window: 42 });
    expect(f.drawn()).toBeNull();
    await tick(2000);
    expect(vi.getTimerCount()).toBe(0);
    expect(f.eyes.follow.mock.calls.at(-1)).toEqual([[]]);
  });

  it("goes too when that window scrolls while a question hides it, and only for such a mark is the wheel heard then", async () => {
    const f = await up(SHARE);
    f.picks.set("add", { ...at(ADD), loose: true });
    f.picks.set("send", at(rect(900, 750, 60, 24), 7));
    await f.marks.mark({ marks: [box({ pick: "add" }), box({ pick: "cell" })] }, SCOUT);
    f.marks.hide(true);
    expect(f.eyes.follow.mock.calls.at(-1)).toEqual([[42]]);
    f.eyes.emit("scrolled", { window: 42 });
    expect(f.eyes.follow.mock.calls.at(-1)).toEqual([[]]);
    f.marks.hide(false);
    await tick(1000);
    expect(f.rects()).toEqual([CELL]);
  });

  it("isn't taken to have moved in its window when it's the window that moved", async () => {
    const f = await up();
    f.d.windows = [{ ...NUMBERS, frame: lower(NUMBERS.frame, 40) }, MAIL, VAULT];
    f.picks.set("add", at(lower(ADD, 40)));
    f.eyes.emit("changed", { window: { id: 42 } });
    await tick(150);
    expect(f.rects()).toEqual([lower(ADD, 40)]);
    expect(f.looks_()).toBe(1);
  });

  it("looks ten times for a thing that won't come to rest, and then it goes", async () => {
    const f = await up();
    let y = 0;
    f.pick.mockImplementation(async () => at(lower(ADD, (y += 10))));
    f.eyes.emit("changed", { window: { id: 42 } });
    await tick(150);
    expect(f.drawn()).toBeNull();
    await tick(150 * 8);
    expect(f.looks_()).toBe(9);
    await tick(5000);
    expect(f.looks_()).toBe(10);
    expect(f.drawn()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("isn't looked for by the once-a-second check while it's scrolled away", async () => {
    const f = await up();
    f.picks.set("add", { away: "unseen" });
    f.eyes.emit("scrolled", { window: 42 });
    await tick(150);
    expect(f.drawn()).toBeNull();
    expect(f.looks_()).toBe(1);
    await tick(20_000);
    expect(f.looks_()).toBe(1);
    // something changed: looked for, and drawn once two looks agree
    f.picks.set("add", at(ADD));
    f.eyes.emit("changed", { window: { id: 42 } });
    await tick(150);
    expect(f.drawn()).toBeNull();
    await tick(150);
    expect(f.rects()).toEqual([ADD]);
    // its window going takes it, away or not
    f.picks.set("add", { away: "unseen" });
    f.eyes.emit("scrolled", { window: 42 });
    await tick(150);
    f.d.windows = [MAIL];
    await tick(1000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stays as it was while its app is too busy to say", async () => {
    const f = await up();
    f.picks.set("add", { away: "busy" });
    f.eyes.emit("changed", { window: { id: 42 } });
    await tick(5000);
    expect(f.rects()).toEqual([ADD]);
  });

  it("says why a new one can't be drawn on a thing that's away", async () => {
    const f = await up();
    f.picks.set("add", { away: "unseen" });
    expect(await f.marks.mark({ marks: [box({ pick: "add" })] }, SCOUT)).toEqual({ ok: false, code: "scrolled", error: "Mark 1 (box): it's scrolled out of view. Ask them to scroll to it. Nothing was drawn." });
    f.picks.set("add", { away: "busy" });
    expect((await f.marks.mark({ marks: [box({ pick: "add" })] }, SCOUT)).code).toBe("failed");
  });

  it("is looked up with nothing shared only after they did something, or every five seconds", async () => {
    const f = await up({ kind: "none" });
    await tick(60_000);
    expect(f.looks_()).toBeGreaterThanOrEqual(10);
    expect(f.looks_()).toBeLessThanOrEqual(12);
    expect(f.eyes.follow.mock.calls).toEqual([[[42]]]);
    // they're at it: each check looks
    f.pick.mockClear();
    f.d.idle = 0.1;
    await tick(10_000);
    expect(f.looks_()).toBe(10);
    // shared, eyes says what changes: nothing is asked and nothing is looked up
    const g = await up();
    g.eyes.person.mockClear();
    g.d.idle = 0.1;
    await tick(60_000);
    expect(g.looks_()).toBe(0);
    expect(g.eyes.person).not.toHaveBeenCalled();
  });
});
