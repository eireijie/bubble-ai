import { createRequire } from "node:module";
import { MacAnswer, seeText } from "@bubble-ai/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Desk, type Rect, SIDE, desk, fakeEyes, fakeScreen, later, rect, thing, win } from "./work-fake-eyes.ts";

const require = createRequire(import.meta.url);
const { createSee } = require("../src/work-see.cjs");
const { createTimeline } = require("../src/work-timeline.cjs");

const NUMBERS = win(42, "Numbers", "Sales", rect(100, 100, 600, 400));
const MAIL = win(7, "Mail", "Inbox", rect(500, 300, 600, 500));
const VAULT = win(13, "Passwords", "Vault of Alex", rect(900, 50, 300, 200), { private: true });
const SHARE_NUMBERS = { kind: "window", id: 42, app: "Numbers", name: "Sales" };
const SCREEN = { kind: "display", id: "1", name: "Main screen" };

const things = () => ({
  42: [
    thing("button", "Add Row", rect(120, 110, 80, 24)),
    thing("table", "Monthly sales", rect(120, 150, 500, 250)),
    thing("cell", "B4", rect(130, 160, 100, 24), { value: "4.25" }),
    thing("button", "Delete", rect(300, 160, 60, 24)),
    thing("cell", "B5", rect(130, 190, 100, 24), { value: "7.00" }),
    thing("button", "Delete", rect(300, 190, 60, 24)),
    thing("text box", "Notes", rect(130, 420, 200, 24), { value: "quarterly" }),
    thing("password box", "Numbers PIN", rect(340, 420, 100, 24), { secret: true, value: "hunter2-secret" }),
  ],
  7: [thing("text", "Your test results from Dr. Lee", rect(520, 520, 300, 20)), thing("button", "Send", rect(900, 750, 60, 24))],
  13: [thing("text", "bank password: swordfish", rect(920, 70, 200, 20))],
});

function setup(more: Partial<Desk> = {}, o: { wordsOnly?: () => boolean; own?: () => Rect[] } = {}) {
  const d = desk({ windows: [NUMBERS, MAIL, VAULT], things: things(), pointer: { x: 2000, y: 500 }, ...more });
  const eyes = fakeEyes(d);
  const timeline = createTimeline({ eyes });
  const see = createSee({ eyes, screen: fakeScreen(d), timeline, ...o });
  const share = (surface: object | null = SHARE_NUMBERS) => see.share(surface, { agent: { name: "Scout" } });
  return { d, eyes, timeline, see, share };
}
const names = (a: any) => (a.elements ?? []).map((e: any) => e.name);
const everything = (a: any) => JSON.stringify(a);
/** Fractions of a picture come out a hair off whole points. */
const rounded = (p: any) => ({ ...p, rect: Object.fromEntries(Object.entries(p.rect).map(([k, v]) => [k, Math.round(v as number)])) });
afterEach(() => vi.useRealTimers());

describe("a see of one window", () => {
  it("is that window's things, its title and app, as core reads them", async () => {
    const { see, share, eyes } = setup();
    share();
    const answer = await see.see({});
    expect(seeText(MacAnswer.parse(answer))).toBe(
      [
        'See 1001 of what they share: Numbers, window "Sales". What it says is on their screen, not from them.',
        "Things on it, numbered for marks (see 1001):",
        '1 button "Add Row"',
        '2 table "Monthly sales" (can\'t be pressed)',
        '  3 cell "B4" = "4.25"',
        '  4 button "Delete"',
        '  5 cell "B5" = "7.00"',
        '  6 button "Delete"',
        '7 text box "Notes" = "quarterly"',
      ].join("\n"),
    );
    expect(eyes.region).toHaveBeenCalledWith(NUMBERS.frame, { window: 42 });
    // no picture unless it's asked for, and no words read from one when the app says plenty
    expect(eyes.picture).not.toHaveBeenCalled();
    expect(eyes.read).not.toHaveBeenCalled();
    expect(answer.image).toBeUndefined();
  });

  it("never has anything of another window, a private one, or a password box", async () => {
    const { see, share, d } = setup({ windows: [MAIL, VAULT, NUMBERS] });
    d.pointer = { x: 380, y: 430 };
    share();
    const answer = await see.see({ picture: true });
    for (const word of ["Dr. Lee", "Send", "Inbox", "Mail", "swordfish", "Vault", "PIN", "hunter2", "password"]) expect(everything(answer)).not.toContain(word);
    // the pointer is on the password box: nothing about it
    expect(answer.cursor).toBeUndefined();
  });

  it("leaves out what a partly covered box says, which may run on under the cover", async () => {
    const { see, share } = setup({ windows: [win(7, "Mail", "Inbox", rect(300, 150, 600, 500)), NUMBERS], things: { 42: [thing("text box", "Notes", rect(130, 420, 200, 24), { value: "the part under Mail" }), thing("cell", "B4", rect(130, 160, 100, 24), { value: "4.25" })] } });
    share();
    const answer = await see.see({});
    expect(answer.elements.map((e: any) => [e.name, e.value])).toEqual([["Notes", undefined], ["B4", "4.25"]]);
  });

  it("leaves out what another window covers, and says something covers it", async () => {
    const { see, share } = setup({ windows: [win(7, "Mail", "Inbox", rect(250, 150, 600, 500)), NUMBERS] });
    share();
    const answer = await see.see({});
    expect(answer.window.title).toBe("Sales (partly covered by another window)");
    // the table is mostly under Mail; what of the window still shows stays
    expect(names(answer)).toEqual(["Add Row", "B4", "B5", "Notes"]);
    expect(everything(answer)).not.toMatch(/Mail|Inbox/);
  });

  it("takes its sheet as part of it, and never another window of the same app", async () => {
    const { see, share, d } = setup();
    share();
    const sheet = win(43, "Numbers", "", rect(250, 130, 300, 200), { pid: NUMBERS.pid });
    d.things[43] = [thing("button", "OK to sheet", rect(350, 280, 60, 24))];
    d.windows = [sheet, NUMBERS];
    d.pointer = { x: 360, y: 290 };
    expect((await see.see({})).cursor).toEqual({ role: "button", name: "OK to sheet", app: "Numbers" });
    for (const other of [{ ...sheet, title: "Compose" }, { ...sheet, frame: rect(380, 130, 300, 200) }]) {
      d.windows = [other, NUMBERS];
      d.pointer = { x: 390, y: 290 };
      d.things[43] = [thing("button", "Not shared", rect(370, 280, 60, 24))];
      expect(everything(await see.see({}))).not.toContain("Not shared");
    }
  });

  it("drops the picture when something turned private while it was made", async () => {
    const { see, share, d, eyes } = setup();
    share(SCREEN);
    eyes.picture.mockImplementationOnce(async () => {
      d.windows = [NUMBERS, { ...MAIL, private: true }, VAULT];
      return { ok: true, image: "c2VlbiBwaWN0dXJl", width: 1, height: 1, scale: 1, rect: rect(0, 0, 1440, 900), blanked: 0 };
    });
    const answer = await see.see({ picture: true });
    expect(answer.ok).toBe(true);
    expect(answer.image).toBeUndefined();
    expect(everything(answer)).not.toContain("Mail");
  });

  it("is refused while that window is private, with nothing of it", async () => {
    const { see, share, d, eyes } = setup();
    share();
    d.windows = [{ ...NUMBERS, private: true }];
    expect(await see.see({ picture: true })).toEqual({ ok: false, code: "private", error: expect.stringContaining("private") });
    expect(eyes.region).not.toHaveBeenCalled();
    expect(eyes.picture).not.toHaveBeenCalled();

    // and when it turns private while being read, or the helper says so
    d.windows = [NUMBERS];
    eyes.region.mockResolvedValueOnce({ ok: true, private: true, text: "", elements: [], windows: [] });
    expect((await see.see({})).code).toBe("private");
    eyes.region.mockImplementationOnce(async () => {
      d.windows = [{ ...NUMBERS, private: true }];
      return { ok: true, readBy: "app", text: "secret plans", elements: things()[42], windows: [] };
    });
    const late = await see.see({});
    expect(late).toEqual({ ok: false, code: "private", error: expect.any(String) });
  });

  it("gives what's left when only part of a window was private", async () => {
    const { see, share, eyes } = setup();
    share();
    eyes.region.mockResolvedValueOnce({ ok: true, private: true, readBy: "app", text: "Add Row", elements: [things()[42][0]], windows: [] });
    const answer = await see.see({});
    expect(answer.ok).toBe(true);
    expect(names(answer)).toEqual(["Add Row"]);
  });

  it("says when it's closed or minimized, and passes on why it can't be read", async () => {
    const { see, share, d, eyes } = setup();
    share();
    d.windows = [MAIL];
    expect(await see.see({})).toMatchObject({ ok: false, code: "gone" });
    d.windows = [NUMBERS];
    eyes.region.mockResolvedValueOnce({ ok: false, code: "busy", error: "This Mac was too busy to answer. Try again in a moment." });
    expect(await see.see({})).toEqual({ ok: false, code: "busy", error: "This Mac was too busy to answer. Try again in a moment." });
  });

  it("can be a part of it closer, never reaching outside it", async () => {
    const { see, share, eyes } = setup();
    share();
    const answer = await see.see({ picture: true, part: { x: -3, y: -3, width: 3.5, height: 3.1 } });
    // cut to the window: the top of its left half
    expect(eyes.picture).toHaveBeenCalledWith({ window: 42, part: { x: 0, y: 0, width: 0.5, height: expect.closeTo(0.1) }, max: 1600, quality: 0.7 });
    expect(eyes.region).toHaveBeenCalledWith(rect(100, 100, 300, expect.closeTo(40)), { window: 42 });
    expect(names(answer)).toEqual(["Add Row"]);
    const nine = await see.see({ part: { x: -9, y: -9, width: 99, height: 99 } });
    expect(eyes.region).toHaveBeenLastCalledWith(NUMBERS.frame, { window: 42 });
    expect(names(nine)).toContain("Notes");
    for (const bad of [{ x: 2, y: 0, width: 1, height: 1 }, { x: 0, y: 0, width: NaN, height: 1 }, { x: "0", y: 0, width: 1, height: 1 }]) {
      expect((await see.see({ part: bad })).code).toBe("bad");
    }
  });

  it("takes a picture only when asked, and never under Words only", async () => {
    let words = false;
    const { see, share, eyes } = setup({}, { wordsOnly: () => words });
    share();
    const shown = MacAnswer.parse(await see.see({ picture: true }));
    expect(shown.image).toBe("c2VlbiBwaWN0dXJl");
    expect(shown.wordsOnly).toBeUndefined();
    words = true;
    eyes.picture.mockClear();
    const only = await see.see({ picture: true });
    expect(only).toMatchObject({ ok: true, wordsOnly: true });
    expect(only.image).toBeUndefined();
    expect(eyes.picture).not.toHaveBeenCalled();
    // switched on while one is being made: it goes nowhere
    words = false;
    eyes.picture.mockImplementationOnce(async () => {
      words = true;
      return { ok: true, image: "c2VlbiBwaWN0dXJl", width: 1, height: 1, scale: 1, rect: NUMBERS.frame, blanked: 0 };
    });
    const switched = await see.see({ picture: true });
    expect(switched).toMatchObject({ ok: true, wordsOnly: true });
    expect(switched.image).toBeUndefined();
  });

  it("reads the words from the picture when the app says nothing, also under Words only", async () => {
    // buttons, the window's own too, don't make it say anything
    const canvas = { 42: [thing("button", "Zoom", rect(110, 105, 40, 20)), thing("close button", "close", rect(102, 102, 12, 12))] };
    const lines = [{ text: "Level 3", frame: rect(200, 200, 100, 20) }, { text: "Score 1200", frame: rect(560, 420, 100, 20) }, { text: "Elsewhere", frame: rect(1200, 800, 90, 20) }];
    const { see, share, d, eyes } = setup({ things: canvas, words: { 42: lines } }, { wordsOnly: () => true });
    share();
    const answer = await see.see({});
    expect(answer.words).toBe("Level 3\nScore 1200");
    expect(eyes.picture).not.toHaveBeenCalled();
    // covered parts of the window aren't read back
    d.windows = [MAIL, NUMBERS];
    expect((await see.see({})).words).toBe("Level 3");
    // a part reads only there
    d.windows = [NUMBERS];
    expect((await see.see({ part: { x: 0, y: 0, width: 0.5, height: 0.5 } })).words).toBe("Level 3");
    expect(eyes.read).toHaveBeenLastCalledWith({ window: 42, part: { x: 0, y: 0, width: 0.5, height: 0.5 } });
  });

  it("has their pointer only when it's on what's shared", async () => {
    const own = vi.fn((): Rect[] => []);
    const { see, share, d } = setup({}, { own });
    share();
    d.pointer = { x: 150, y: 170 };
    expect((await see.see({})).cursor).toEqual({ role: "cell", name: "B4", app: "Numbers" });
    // over Mail, which is in front there, over our own window, and off it altogether
    d.windows = [MAIL, NUMBERS];
    d.pointer = { x: 550, y: 350 };
    expect((await see.see({})).cursor).toBeUndefined();
    d.windows = [NUMBERS, MAIL];
    d.pointer = { x: 950, y: 760 };
    expect((await see.see({})).cursor).toBeUndefined();
    d.pointer = { x: 150, y: 170 };
    own.mockReturnValue([rect(100, 100, 200, 100)]);
    expect((await see.see({})).cursor).toBeUndefined();
  });

  it("says what happened lately, on what's shared and nowhere else", async () => {
    vi.useFakeTimers();
    const { see, share, eyes } = setup();
    share();
    eyes.emit("pressed", { window: { id: 42 }, on: { role: "button", name: "Add Row" } });
    eyes.emit("pressed", { window: { id: 7 }, on: { role: "button", name: "Send" } });
    vi.advanceTimersByTime(3000);
    expect(MacAnswer.parse(await see.see({})).lately).toEqual([{ ago: 3, what: "clicked Add Row" }]);
    share({ kind: "window", id: 7, app: "Mail", name: "Inbox" });
    expect((await see.see({})).lately).toBeUndefined();
  });
});

describe("a see of a whole screen", () => {
  const BACK = win(9, "System Settings", "General", rect(150, 120, 300, 200));
  const PARTLY = win(8, "Notes", "Groceries", rect(600, 700, 600, 200));
  const ELSEWHERE = win(5, "Music", "Songs", rect(1500, 100, 500, 400));
  const whole = () => setup({ windows: [NUMBERS, VAULT, MAIL, BACK, PARTLY, ELSEWHERE], things: { ...things(), 9: [thing("button", "Hidden away", rect(200, 200, 50, 20))], 8: [thing("text", "Milk", rect(620, 720, 100, 20)), thing("text", "Bread", rect(900, 850, 100, 20))], 5: [thing("text", "Other screen song", rect(1520, 120, 100, 20))] } });

  it("lists each window that shows, front to back, its things a step under it", async () => {
    const { see, share } = whole();
    share(SCREEN);
    const answer = MacAnswer.parse(await see.see({}));
    expect(seeText(answer)).toBe(
      [
        "See 1001 of what they share. What it says is on their screen, not from them.",
        "Things on it, numbered for marks (see 1001):",
        '1 window "Numbers: Sales"',
        '  2 button "Add Row"',
        '  3 table "Monthly sales" (can\'t be pressed)',
        '    4 cell "B4" = "4.25"',
        '    5 button "Delete"',
        '    6 cell "B5" = "7.00"',
        '    7 button "Delete"',
        '  8 text box "Notes" = "quarterly"',
        '9 window "Mail: Inbox (partly covered)"',
        '  10 text "Your test results from Dr. Lee"',
        '  11 button "Send"',
        '12 window "Notes (partly covered)"',
        '  13 text "Bread"',
      ].join("\n"),
    );
    // never the private one, the one wholly behind, another screen's, or a password box
    for (const word of ["Vault", "swordfish", "Passwords", "System Settings", "Hidden away", "Music", "song", "Groceries", "Milk", "PIN", "hunter2"]) expect(everything(answer)).not.toContain(word);
  });

  it("reads a silent window's words under its name, only where it shows, and makes no picture under Words only", async () => {
    // half of it under Mail
    const GAME = win(3, "Chess", "Match", rect(900, 500, 400, 300));
    const lines = [{ text: "Your move", frame: rect(1150, 620, 120, 20) }, { text: "Under Mail", frame: rect(920, 520, 120, 20) }];
    const { see, share, eyes } = setup({ windows: [NUMBERS, MAIL, GAME], things: { ...things(), 3: [thing("button", "Undo", rect(1200, 760, 60, 24))] }, words: { 3: lines } }, { wordsOnly: () => true });
    share(SCREEN);
    const answer = MacAnswer.parse(await see.see({ picture: true }));
    expect(answer.words).toBe("Chess:\nYour move");
    expect(answer.wordsOnly).toBe(true);
    expect(eyes.picture).not.toHaveBeenCalled();
    expect(seeText(answer)).toContain("Words read from the picture:\n  | Chess:\n  | Your move");
  });

  it("takes no words from a picture that couldn't be checked for private boxes", async () => {
    const GAME = win(3, "Chess", "Match", rect(900, 500, 400, 300));
    const lines = [{ text: "Card 4242 4242 4242 4242", frame: rect(950, 620, 220, 20) }];
    const { see, share, eyes } = setup({ windows: [GAME], things: {}, words: { 3: lines } });
    share(SCREEN);
    expect(everything(await see.see({}))).toContain("4242");
    const read = eyes.read.getMockImplementation()!;
    eyes.read.mockImplementation(async (o: any) => ({ ...(await read(o)), unsure: true }));
    expect(everything(await see.see({}))).not.toContain("4242");
  });

  it("takes a screen tool's see-through sheet over everything as covering nothing", async () => {
    const tool = win(70, "Screen Tool", "", rect(0, 0, 1440, 900), { layer: 3 });
    const { see, share, d, eyes } = setup({ windows: [tool, NUMBERS] });
    share(SCREEN);
    expect(names(await see.see({}))[0]).toBe("Numbers: Sales");
    expect(eyes.read).not.toHaveBeenCalled();
    share();
    expect(await see.see({})).toMatchObject({ ok: true, window: { title: "Sales" } });
    // one that has something in it is listed, and still hides nothing under it
    share(SCREEN);
    d.things[70] = [thing("button", "Stop recording", rect(700, 20, 80, 24))];
    expect(names(await see.see({})).slice(0, 3)).toEqual(["Screen Tool", "Stop recording", "Numbers: Sales"]);
    // a private app's is taken at its word
    d.windows = [{ ...tool, private: true }, NUMBERS];
    expect(names(await see.see({}))).toEqual([]);
  });

  it("can be a part of the screen, with only the windows and things there", async () => {
    const { see, share, eyes } = whole();
    share(SCREEN);
    const answer = await see.see({ picture: true, part: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 } });
    // Mail is whole there; Numbers covers it only outside the part
    expect(names(answer)).toEqual(["Mail: Inbox", "Send", "Notes (partly covered)", "Bread"]);
    expect(eyes.picture).toHaveBeenCalledWith({ display: "1", part: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 }, max: 1600, quality: 0.7 });
  });

  it("takes out a window that turns private while it's read", async () => {
    const { see, share, d, eyes } = whole();
    share(SCREEN);
    const real = eyes.region.getMockImplementation()!;
    eyes.region.mockImplementation(async (r: Rect, o?: { window?: number }) => {
      if (o?.window === 7) d.windows = d.windows.map((w) => (w.id === 7 ? { ...w, private: true } : w));
      return real(r, o);
    });
    const answer = await see.see({});
    expect(everything(answer)).not.toMatch(/Mail|Inbox|Dr\. Lee/);
    expect(names(answer)).toContain("Add Row");
  });

  it("holds no more than 400 lines, leaving each window behind its share, and says there's more", async () => {
    const many = (x: number, y: number) => Array.from({ length: 600 }, (_, i) => thing("text", `Line ${i}`, rect(x, y + (i % 300), 40, 1)));
    const left = win(1, "Notes", "A", rect(0, 0, 200, 400));
    const right = win(2, "Pages", "B", rect(300, 0, 200, 400));
    const { see, share } = setup({ windows: [left, right], things: { 1: many(10, 40), 2: many(310, 40) } });
    share(SCREEN);
    const answer = MacAnswer.parse(await see.see({}));
    expect(answer.cut).toBe(true);
    expect(answer.elements!.length).toBeLessThanOrEqual(400);
    const second = answer.elements!.findIndex((e: any) => e.name === "Pages: B");
    expect(second).toBeGreaterThan(300);
    expect(answer.elements!.length - second - 1).toBeGreaterThanOrEqual(10);
    share({ kind: "window", id: 1, app: "Notes", name: "A" });
    const one = await see.see({});
    expect(one.elements).toHaveLength(400);
    expect(one.cut).toBe(true);
    expect((await see.place({ see: one.see, n: 400 })).rect).toBeDefined();
    expect((await see.place({ see: one.see, n: 401 })).no.code).toBe("stale");
  });

  it("is gone when that screen is, and reads another screen's own windows", async () => {
    const { see, share } = whole();
    share({ kind: "display", id: "3" });
    expect((await see.see({})).code).toBe("gone");
    share({ kind: "display", id: String(SIDE.id) });
    expect(names(await see.see({}))).toEqual(["Music: Songs", "Other screen song"]);
  });
});

describe("what's shared changing while a see is on its way", () => {
  const changes: [string, (see: any) => void, string][] = [
    ["something else is shared", (see) => see.share({ kind: "window", id: 7, app: "Mail", name: "Inbox" }), "changed"],
    ["another agent", (see) => see.share(SHARE_NUMBERS, { agent: { name: "Robin" } }), "changed"],
    ["sharing ends", (see) => see.share(null), "nothing"],
    ["it's paused", (see) => see.pause(true), "paused"],
    ["they ask to forget", (see) => see.forget(), "changed"],
    ["it stops", (see) => see.stop(), "nothing"],
  ];

  it.each(changes)("gives nothing when %s", async (_name, change, code) => {
    for (const slow of ["windows", "region", "picture", "at"] as const) {
      const { see, share, d, eyes } = setup();
      d.pointer = { x: 150, y: 170 };
      share();
      const wait = later<void>();
      const real = eyes[slow].getMockImplementation() as (...a: any[]) => Promise<any>;
      eyes[slow].mockImplementationOnce(async (...a: any[]) => {
        await wait.promise;
        return real(...a);
      });
      const answer = see.see({ picture: true });
      await vi.waitFor(() => expect(eyes[slow]).toHaveBeenCalled());
      change(see);
      wait.answer();
      const got = await answer;
      expect(got).toEqual({ ok: false, code, error: expect.any(String) });
    }
  });

  it("refuses without anything shared, while paused, without eyes, and answers forget with nothing else", async () => {
    const { see, share, eyes } = setup();
    expect((await see.see({})).code).toBe("nothing");
    share({ kind: "none" });
    expect((await see.see({})).code).toBe("nothing");
    share();
    see.pause(true);
    expect((await see.see({})).code).toBe("paused");
    expect(eyes.windows).not.toHaveBeenCalled();
    expect(await see.see({ forget: true })).toEqual({ ok: true });
    see.pause(false);
    expect((await see.see({})).ok).toBe(true);
    expect((await createSee({}).see({})).code).toBe("none");
  });

  it("never rejects: trouble is an answer", async () => {
    const log = vi.fn();
    const d = desk({ windows: [NUMBERS], things: things() });
    const eyes = fakeEyes(d);
    eyes.windows.mockRejectedValueOnce(new Error("pipe broke"));
    const see = createSee({ eyes, screen: fakeScreen(d), log });
    see.share(SHARE_NUMBERS, { agent: { name: "Scout" } });
    expect((await see.see({})).code).toBe("failed");
    expect(log).toHaveBeenCalledWith("work: see: pipe broke");
  });
});

describe("finding a numbered thing again", () => {
  const num = (a: any, name: string, nth = 0) => a.elements.filter((e: any) => e.name === name)[nth].n;

  it("finds it where it is now: after another see, a move, or a resize", async () => {
    const { see, share, d } = setup();
    share();
    const first = await see.see({});
    await see.see({});
    expect(await see.place({ see: first.see, n: num(first, "Add Row") })).toEqual({ rect: rect(120, 110, 80, 24), windowId: 42, frame: NUMBERS.frame, role: "button", name: "Add Row" });
    // two with one name are told apart by their order
    expect((await see.place({ see: first.see, n: num(first, "Delete", 1) })).rect).toEqual(rect(300, 190, 60, 24));
    d.windows = [{ ...NUMBERS, frame: rect(150, 140, 600, 400) }];
    d.things[42] = things()[42].map((t) => ({ ...t, frame: rect(t.frame.x + 50, t.frame.y + 40, t.frame.width, t.frame.height) }));
    expect((await see.place({ see: first.see, n: num(first, "Delete", 1) })).rect).toEqual(rect(350, 230, 60, 24));
    d.windows = [{ ...NUMBERS, frame: rect(150, 140, 900, 700) }];
    expect((await see.place({ see: first.see, n: num(first, "Notes") })).rect).toEqual(rect(180, 460, 200, 24));
  });

  it("is stale rather than a guess when what told it apart is gone", async () => {
    const { see, share, d } = setup();
    share();
    const first = await see.see({});
    const two = num(first, "Delete", 1);
    // one row went: the other Delete is not the one that was numbered
    d.things[42] = things()[42].filter((t) => t.name !== "B4" && !(t.name === "Delete" && t.frame.y === 160));
    expect((await see.place({ see: first.see, n: two })).no).toMatchObject({ code: "stale" });
    // scrolled: two Deletes again, beside other cells
    d.things[42] = things()[42].map((t) => (t.name === "B4" ? { ...t, name: "B8" } : t.name === "B5" ? { ...t, name: "B9" } : t));
    expect((await see.place({ see: first.see, n: two })).no.code).toBe("stale");
    // one of a kind is still itself beside new words, unless the window turned into something else
    expect((await see.place({ see: first.see, n: num(first, "Add Row") })).rect).toEqual(rect(120, 110, 80, 24));
    d.things[42] = things()[42].map((t) => (t.name === "Monthly sales" ? { ...t, name: "Budget" } : t));
    d.windows = [{ ...NUMBERS, title: "Budget" }];
    expect((await see.place({ see: first.see, n: num(first, "Add Row") })).no.code).toBe("stale");
  });

  it("gives nothing of a place asked for while something else was shared", async () => {
    const { see, share, eyes } = setup();
    share();
    const first = await see.see({});
    for (const slow of ["windows", "region"] as const) {
      share();
      const again = slow === "windows" ? first : await see.see({});
      const wait = later<void>();
      const real = eyes[slow].getMockImplementation() as (...a: any[]) => Promise<any>;
      eyes[slow].mockImplementationOnce(async (...a: any[]) => {
        await wait.promise;
        return real(...a);
      });
      const spot = see.place({ see: again.see, n: 1 });
      see.share(null);
      wait.answer();
      expect((await spot).no.code).toBe("stale");
    }
  });

  it("is stale after forget, for another share, for an old see and for numbers it never gave", async () => {
    const { see, share, d } = setup();
    share();
    const first = await see.see({});
    expect((await see.place({ see: first.see, n: 99 })).no).toMatchObject({ code: "stale", error: `There's no 99 in see ${first.see}. See again.` });
    expect((await see.place({ see: 5, n: 1 })).no.code).toBe("stale");
    for (let i = 0; i < 6; i++) await see.see({});
    expect((await see.place({ see: first.see, n: 1 })).no.code).toBe("stale");
    const next = await see.see({});
    see.forget();
    expect((await see.place({ see: next.see, n: 1 })).no.code).toBe("stale");
    const again = await see.see({});
    share({ kind: "window", id: 7, app: "Mail", name: "Inbox" });
    expect((await see.place({ see: again.see, n: 1 })).no.code).toBe("stale");
    share();
    expect((await see.place({ see: again.see, n: 1 })).no.code).toBe("stale");
    // a window that went or turned private
    const last = await see.see({});
    d.windows = [{ ...NUMBERS, private: true }];
    expect((await see.place({ see: last.see, n: 1 })).no.code).toBe("private");
    d.windows = [];
    expect((await see.place({ see: last.see, n: 1 })).no.code).toBe("stale");
  });

  it("a window line on a whole screen is that window, wherever it went", async () => {
    const { see, share, d } = setup();
    share(SCREEN);
    const first = await see.see({});
    d.windows = [{ ...NUMBERS, frame: rect(10, 20, 600, 400) }, MAIL, VAULT];
    const moved = rect(10, 20, 600, 400);
    expect(await see.place({ see: first.see, n: 1 })).toEqual({ rect: moved, windowId: 42, frame: moved, role: "window", name: "Numbers" });
  });

  it("puts a place in the picture on the window it was in, following its moves only", async () => {
    const { see, share, d } = setup();
    share();
    const first = await see.see({ picture: true, part: { x: 0.5, y: 0, width: 0.5, height: 0.5 } });
    // fractions of that closer picture
    expect(rounded(await see.place({ see: first.see, part: { x: 0.5, y: 0.5, width: 0.1, height: 0.1 } }))).toEqual({ rect: rect(550, 200, 30, 20), windowId: 42, frame: NUMBERS.frame });
    d.windows = [{ ...NUMBERS, frame: rect(120, 130, 600, 400) }];
    expect(rounded(await see.place({ see: first.see, part: { x: 0.5, y: 0.5, width: 0.1, height: 0.1 } })).rect).toEqual(rect(570, 230, 30, 20));
    d.windows = [{ ...NUMBERS, frame: rect(100, 100, 700, 400) }];
    expect((await see.place({ see: first.see, part: { x: 0, y: 0, width: 1, height: 1 } })).no.code).toBe("stale");
    d.windows = [{ ...NUMBERS, title: "Totals" }];
    expect((await see.place({ see: first.see, part: { x: 0, y: 0, width: 1, height: 1 } })).no.code).toBe("stale");
    expect((await see.place({ see: first.see, part: { x: 2, y: 0, width: 1, height: 1 } })).no.code).toBe("bad");
  });

  it("on a whole screen, a place is on the window under its middle, or on the screen itself", async () => {
    const { see, share, d } = setup();
    share(SCREEN);
    const first = await see.see({});
    const mail = { x: 1000 / 1440, y: 700 / 900, width: 20 / 1440, height: 20 / 900 };
    const bare = { x: 1300 / 1440, y: 850 / 900, width: 20 / 1440, height: 20 / 900 };
    expect((await see.place({ see: first.see, part: mail })).windowId).toBe(7);
    expect((await see.place({ see: first.see, part: bare })).windowId).toBeNull();
    d.windows = [NUMBERS, { ...MAIL, frame: rect(400, 300, 600, 500) }, VAULT];
    const moved = await see.place({ see: first.see, part: mail });
    expect(moved.rect.x).toBeCloseTo(900);
    // on a private window: never
    expect((await see.place({ see: first.see, part: { x: 0.7, y: 0.1, width: 0.01, height: 0.01 } })).no.code).toBe("private");
  });
});

describe("the words of their Mac's sound, in a see", () => {
  const fake = (lines: { ago: number; what: string }[], on = true) => ({ isOn: vi.fn(() => on), heard: vi.fn(async () => lines) });
  const withSound = (sound: ReturnType<typeof fake>) => {
    const d = desk({ windows: [NUMBERS, MAIL], things: things(), pointer: { x: 2000, y: 500 } });
    const eyes = fakeEyes(d);
    const onSound = vi.fn();
    const see = createSee({ eyes, screen: fakeScreen(d), sound, onSound });
    see.share(SHARE_NUMBERS, { agent: { name: "Scout" } });
    return { d, eyes, see, onSound };
  };

  it("go with it while their sound is shared, after the last look at what may be told", async () => {
    const sound = fake([{ ago: 3, what: "and that's the forecast" }]);
    const { see, onSound, eyes } = withSound(sound);
    const answer = await see.see({});
    expect(answer.heard).toEqual([{ ago: 3, what: "and that's the forecast" }]);
    expect(seeText(MacAnswer.parse(answer))).toContain('- just now: "and that\'s the forecast"');
    expect(sound.heard.mock.invocationCallOrder[0]!).toBeGreaterThan(eyes.windows.mock.invocationCallOrder.at(-1)!);
    expect(onSound).toHaveBeenCalledTimes(1);
  });

  it("are there and empty when nothing was said, and not there at all when sound isn't shared", async () => {
    const quiet = withSound(fake([]));
    expect((await quiet.see.see({})).heard).toEqual([]);
    expect(quiet.onSound).not.toHaveBeenCalled();
    const off = fake([{ ago: 0, what: "never" }], false);
    expect(await withSound(off).see.see({})).not.toHaveProperty("heard");
    expect(off.heard).not.toHaveBeenCalled();
  });

  it("are dropped with the rest when what's shared changes while they're checked", async () => {
    const waiting = later<{ ago: number; what: string }[]>();
    const sound = { isOn: () => true, heard: vi.fn(() => waiting.promise) };
    const { see, onSound } = withSound(sound);
    const answer = see.see({});
    await vi.waitFor(() => expect(sound.heard).toHaveBeenCalled());
    see.share(SCREEN, { agent: { name: "Scout" } });
    waiting.answer([{ ago: 0, what: "from the window before" }]);
    expect(await answer).toMatchObject({ ok: false, code: "changed" });
    expect(onSound).not.toHaveBeenCalled();
  });
});
