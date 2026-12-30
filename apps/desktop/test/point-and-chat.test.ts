import { pathToFileURL } from "node:url";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pickName, ScreenPick } from "../../../packages/core/src/screen.ts";

const require = createRequire(import.meta.url);
const { normalizeRect, clampRect, cropRect, toScreen, displayWindows, windowAt, sourceFor, screenAccess, createPointAndChat } = require("../src/point-and-chat.cjs");
const P = require("../src/point-picks.cjs");
const { createMarks } = require("../src/work-marks.cjs");
const { besideRect } = require("../src/chat-windows.cjs");
const { windowBounds, parseWmctrl, cleanBounds } = require("../src/window-bounds.cjs");

const MAIN = { id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 25, width: 1440, height: 875 }, size: { width: 1440, height: 900 }, scaleFactor: 1 };
const DISPLAY = { id: 2, bounds: { x: 1440, y: 0, width: 1280, height: 800 }, workArea: { x: 1440, y: 25, width: 1280, height: 775 }, size: { width: 1280, height: 800 }, scaleFactor: 2 };
const PIXELS: Record<number, [number, number]> = { 1: [1440, 900], 2: [2560, 1600] };
type Rect = { x: number; y: number; width: number; height: number };

/**
 * A picture that knows its size and which parts of it are one flat colour (`flat`, in its source's
 * pixels), so tests can see where it was cut, how big it came out and whether there's anything in it.
 */
function fakeImage(width: number, height: number, cuts: any[] = [], flat: Rect[] = [], region: Rect = { x: 0, y: 0, width, height }): any {
  const sx = region.width / width;
  const sy = region.height / height;
  return {
    isEmpty: () => false,
    getSize: () => ({ width, height }),
    toJPEG: () => Buffer.from(`jpeg ${width}x${height}`),
    crop: (r: Rect) => (cuts.push(r), fakeImage(r.width, r.height, cuts, flat, { x: region.x + r.x * sx, y: region.y + r.y * sy, width: r.width * sx, height: r.height * sy })),
    resize: (o: any) => fakeImage(o.width ?? Math.round((width * o.height) / height), o.height ?? Math.round((height * o.width) / width), cuts, flat, region),
    toBitmap: () => {
      const pixels = Buffer.alloc(width * height * 4, 255);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const at = { x: region.x + (x + 0.5) * sx, y: region.y + (y + 0.5) * sy };
          const value = flat.some((f) => P.inside(f, at)) ? 24 : ((Math.floor(at.x) * 37 + Math.floor(at.y) * 91) % 200) + 30;
          pixels.fill(value, (y * width + x) * 4, (y * width + x) * 4 + 3);
        }
      }
      return pixels;
    },
  };
}

// ---------------------------------------------------------------- a screen, as the helper would tell it

const SAFARI = { id: 10, pid: 100, app: "com.apple.Safari", name: "Safari", title: "Monthly sales", frame: { x: 1500, y: 50, width: 680, height: 460 }, layer: 0, private: false };
const NUMBERS = { id: 11, pid: 101, app: "com.apple.Numbers", name: "Numbers", title: "Prices", frame: { x: 100, y: 100, width: 500, height: 300 }, layer: 0, private: false };
const EXPORT = { role: "button", name: "Export CSV", frame: { x: 1700, y: 120, width: 100, height: 32 }, path: ["Monthly sales", "toolbar"], can: ["press"] };
const TOOLBAR = { role: "toolbar", name: "", frame: { x: 1560, y: 112, width: 580, height: 48 }, path: [], can: [] };
const GROUP = { role: "group", name: "", frame: TOOLBAR.frame, path: [], can: [] };
const TABLE = { role: "table", name: "Monthly sales", frame: { x: 1520, y: 180, width: 640, height: 200 }, path: [], can: [] };
const CELL = { role: "cell", name: "38.50", value: "38.50", frame: { x: 200, y: 200, width: 90, height: 28 }, path: ["Prices"], can: ["edit"] };
const PASSWORD = { role: "password box", name: "Password", value: "hunter2", secret: true, frame: { x: 1590, y: 400, width: 200, height: 30 }, path: [], can: [] };
/** What's at a point, innermost first, with the window it's in. */
const CHAINS = [
  { window: SAFARI, chain: [EXPORT, TOOLBAR, GROUP, { role: "window", name: "Monthly sales", frame: SAFARI.frame, path: [], can: [] }] },
  { window: SAFARI, chain: [TABLE, { role: "window", name: "Monthly sales", frame: SAFARI.frame, path: [], can: [] }] },
  { window: SAFARI, chain: [PASSWORD] },
  { window: NUMBERS, chain: [CELL, { role: "window", name: "Prices", frame: NUMBERS.frame, path: [], can: [] }] },
];
const POINTS = { export: { x: 1750, y: 130 }, table: { x: 1600, y: 300 }, password: { x: 1600, y: 410 }, cell: { x: 220, y: 210 }, safari: { x: 2100, y: 480 }, desktop: { x: 900, y: 700 } };
const local = (p: { x: number; y: number }, d = DISPLAY) => ({ x: p.x - d.bounds.x, y: p.y - d.bounds.y });

/** An answer to `at`, as eyes.cjs rebuilds it. */
function answerAt({ x, y }: { x: number; y: number }, up: number, windows: any[]) {
  const answer = (w: any, element: any, level: number) => ({ ok: true, app: { name: w.name, id: w.app }, window: { id: w.id, title: w.title, frame: w.frame }, element, url: "https://till.maplestreet.example/sales", sure: 1, up: level });
  const found = CHAINS.find(({ chain }) => P.inside(chain[0].frame, { x, y }));
  if (found) return answer(found.window, found.chain[Math.min(up, found.chain.length - 1)], up);
  const w = windows.find((w) => P.inside(w.frame, { x, y }));
  return w ? answer(w, { role: "window", name: w.title, frame: w.frame, path: [], can: [] }, 0) : { ok: false, code: "nothing", error: "Nothing there" };
}

function fakeEyes(over: Record<string, any> = {}) {
  const eyes = {
    windowList: (over.windows ?? [SAFARI, NUMBERS]) as any[],
    /** flat parts of pictures (a display's, or `w<id>` a window's), and how many things were blanked in them */
    flat: {} as Record<string, Rect[]>,
    blanked: {} as Record<string, number>,
    unsure: false,
    available: () => true,
    status: vi.fn(async () => ({ accessibility: over.accessibility ?? true, screen: true, keys: true, reading: "fast" })),
    at: vi.fn(async (point: any, options?: any) => answerAt(point, options?.up ?? 0, eyes.windowList) as any),
    region: vi.fn(async (_rect: any, _options?: any) => ({ ok: true, text: "Week Orders Total", readBy: "app", elements: [], windows: [] }) as any),
    windows: vi.fn(async () => ({ ok: true, windows: eyes.windowList }) as any),
    text: vi.fn(async (_of?: any) => over.text ?? { ok: false, code: "none", error: "Nothing selected" }),
    /** what tells a picked thing apart (nothing, unless a test says), and where each shows now */
    things: [] as any[],
    found: [] as any[],
    know: vi.fn(async (_of: any) => ({ ok: true, things: eyes.things }) as any),
    find: vi.fn(async (_window: number, _things: any[]) => ({ ok: true, found: eyes.found }) as any),
    follow: vi.fn(async (_windows: number[]) => ({ ok: true })),
    person: vi.fn(async () => ({ ok: true, idle: 60 })),
    listeners: new Map<string, (e: any) => void>(),
    on: (event: string, fn: (e: any) => void) => void eyes.listeners.set(event, fn),
    emit: (event: string, payload: any) => eyes.listeners.get(event)?.(payload),
    picture: vi.fn(async (r: any) => {
      const key = r.window ? `w${r.window}` : String(r.display);
      const [width, height] = r.window ? [1000, 600] : PIXELS[r.display];
      const rect = r.window ? eyes.windowList.find((w) => w.id === r.window)?.frame : [MAIN, DISPLAY][r.display - 1].bounds;
      const image = Buffer.from(JSON.stringify({ width, height, flat: eyes.flat[key] ?? [] })).toString("base64");
      // without Accessibility nothing in it could be checked
      return { ok: true, image, width, height, scale: 1, rect, blanked: eyes.blanked[key] ?? 0, ...(over.accessibility === false || eyes.unsure ? { unsure: true } : {}) } as any;
    }),
  };
  return eyes;
}
const still = (display: number) => `data:image/jpeg;base64,${Buffer.from(JSON.stringify({ width: PIXELS[display][0], height: PIXELS[display][1], flat: [] })).toString("base64")}`;

// ---------------------------------------------------------------- the app around it

function fixture(over: Record<string, any> = {}) {
  const handlers = new Map<string, (...args: any[]) => any>();
  const listeners = new Map<string, (...args: any[]) => any>();
  const windows: Win[] = [];
  let focused: any = null;
  class Win extends EventEmitter {
    static getFocusedWindow = () => focused;
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn(), send: vi.fn(), mainFrame: { url: pathToFileURL("/point-and-chat.html").href } });
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    setBounds = vi.fn();
    setMenuBarVisibility = vi.fn();
    setIgnoreMouseEvents = vi.fn();
    setOpacity = vi.fn();
    loadFile = vi.fn(async () => {});
    show = vi.fn();
    showInactive = vi.fn();
    focus = vi.fn(() => {
      if (focused === this) return;
      const before = focused;
      focused = this;
      // a Mac panel over another app hears nothing: focus and blur follow the app's main window
      if (over.silent) return;
      before?.emit?.("blur");
      this.emit("focus");
    });
    isFocused = () => focused === this;
    constructor(public options: any) { super(); windows.push(this); }
    isDestroyed() { return this.destroyed; }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      if (focused === this) focused = null;
      this.emit("closed");
    }
  }
  const cuts: any[] = [];
  const image: any = fakeImage(2560, 1600, cuts);
  if (over.empty) image.isEmpty = () => true;
  let status = over.status ?? "granted";
  const desktopCapturer = { getSources: vi.fn(async () => (over.noSources ? [] : over.sources ?? [{ display_id: "1", thumbnail: fakeImage(1440, 900, cuts) }, { display_id: "2", thumbnail: image }])) };
  const systemPreferences = { getMediaAccessStatus: vi.fn(() => status) };
  const dialog = { showMessageBox: vi.fn(async () => ({ response: over.response ?? 1 })) };
  const shell = { openExternal: vi.fn(async () => {}) };
  const onPicks = vi.fn((r: any) => r.to ?? over.to ?? { box: false });
  const onTiming = vi.fn();
  const activate = vi.fn();
  const log = vi.fn();
  const restore = vi.fn();
  const hideOwn = over.hideOwn ?? vi.fn(() => restore);
  const displays = over.displays ?? [MAIN, DISPLAY];
  let cursor = over.cursor ?? POINTS.export;
  const displayFor = (p: any) => displays.find((d: any) => P.inside(d.bounds, p)) ?? displays[0];
  const screen = Object.assign(new EventEmitter(), { getCursorScreenPoint: () => cursor, getDisplayNearestPoint: displayFor, getAllDisplays: () => displays });
  const powerMonitor = new EventEmitter();
  let clock = 1000;
  const eyes = over.eyes === undefined ? fakeEyes(over) : over.eyes;
  const options = {
    BrowserWindow: Win, screen, desktopCapturer, systemPreferences, dialog, shell, powerMonitor,
    ipcMain: { handle: (n: string, fn: any) => handlers.set(n, fn), on: (n: string, fn: any) => listeners.set(n, fn) },
    nativeImage: { createFromBitmap: vi.fn((bitmap: Buffer, size: any) => Object.assign(fakeImage(size.width, size.height, cuts), { bitmap })), createFromBuffer: (b: Buffer) => { const p = JSON.parse(b.toString()); return fakeImage(p.width, p.height, cuts, p.flat); } },
    platform: over.platform ?? "darwin", preload: "/preload.cjs", page: "/point-and-chat.html",
    windowBounds: vi.fn(async () => ({ windows: over.bounds ?? [{ x: 1500, y: 50, width: 600, height: 400 }], ordered: true })),
    eyes, privacy: over.privacy, hideOwn, device: () => "Test Mac", onPicks, onTiming, onSent: over.onSent, onUp: over.onUp, agents: over.agents, agent: over.agent, activate, log, now: () => clock,
  };
  const p = createPointAndChat(options);
  const from = (w: any) => ({ sender: w.webContents, senderFrame: w.webContents.mainFrame });
  const say = (w: any, channel: string, arg?: any) => listeners.get(channel)!(from(w), arg);
  const live = () => windows.filter((w) => !w.destroyed);
  /** The overlay over one screen. */
  const on = (display = DISPLAY) => live().find((w) => w.options.x === display.bounds.x)!;
  const view = (w: any) => w.webContents.send.mock.calls.filter((c: any) => c[0] === "point:view").at(-1)?.[1] as any;
  const stills = (w: any) => w.webContents.send.mock.calls.filter((c: any) => c[0] === "point:still").map((c: any) => c[1]);
  const load = () => live().forEach((w) => w.emit("ready-to-show"));
  const takeFocus = (w: any) => { const before = focused; focused = w; before?.emit?.("blur"); };
  return {
    p, options, image, cuts, eyes, windows, handlers, listeners, desktopCapturer, systemPreferences, dialog, shell, onPicks, onTiming, activate, log, hideOwn, restore, screen, powerMonitor, Win,
    from, say, live, on, view, stills, load, takeFocus,
    at: (ms: number) => (clock = ms),
    time: () => clock,
    moveCursor: (point: any) => (cursor = point),
    grant: () => { status = "granted"; },
    get focused() { return focused; },
    /** another app takes the keys */
    leave: () => { const w = focused; focused = null; w?.emit?.("blur"); },
    /** the message box that opens beside what was pointed at, as chat-windows.cjs has it */
    box(bounds: Rect = { x: 2000, y: 400, width: 440, height: 200 }) {
      const box = {
        destroyed: false,
        isDestroyed: () => box.destroyed,
        isFocused: () => focused === box,
        focus: vi.fn(() => takeFocus(box)),
        moveTop: vi.fn(),
        getBounds: () => bounds,
        close: vi.fn(() => { box.destroyed = true; if (focused === box) focused = null; p.boxClosed(box); }),
      };
      return box;
    },
  };
}
type Fixture = ReturnType<typeof fixture>;

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
/** Start pointing, let every overlay load, and pass the first moments that ignore clicks. */
async function begin(f: Fixture, options: Record<string, any> = {}) {
  const done = f.p.start(options) as Promise<boolean>;
  await tick(60);
  f.load();
  await tick();
  f.at(f.time() + 1000);
  return { done };
}
/** Move the pointer on a screen, to a place given in screen points. */
async function move(f: Fixture, point: { x: number; y: number }, display = DISPLAY, shift = false) {
  f.moveCursor(point);
  f.say(f.on(display), "point:move", { ...local(point, display), shift });
  await tick();
}
async function click(f: Fixture, point: { x: number; y: number }, display = DISPLAY, shift = false) {
  await move(f, point, display, shift);
  const at = local(point, display);
  f.say(f.on(display), "point:down");
  f.say(f.on(display), "point:up", { from: at, to: at, shift });
  await tick();
}
async function drag(f: Fixture, a: { x: number; y: number }, b: { x: number; y: number }, display = DISPLAY) {
  f.say(f.on(display), "point:up", { from: local(a, display), to: local(b, display), shift: false });
  await tick();
}
async function key(f: Fixture, name: string, display = DISPLAY) {
  f.say(f.on(display), "point:key", name);
  await tick();
}
async function type(f: Fixture, value: string, composing = false, display = DISPLAY) {
  f.say(f.on(display), "point:type", { value, composing });
  await tick();
}
/** Return, what was delivered, and the message box taking it (no box). */
async function finish(f: Fixture, display = DISPLAY) {
  await key(f, "Enter", display);
  await tick(1600);
  const result = f.onPicks.mock.calls.at(-1)?.[0] as any;
  f.p.handover();
  return result;
}
const parsed = (result: any) => result.picks.map((p: any) => ScreenPick.parse(p.pick));
const names = (w: any, f: Fixture) => f.view(w).picks.map((p: any) => [p.n, p.name]);

describe("pointing at part of the screen", () => {
  it("turns a drag either way into a rectangle with a positive size", () => {
    expect(normalizeRect({ x: 300, y: 200 }, { x: 100, y: 50 })).toEqual({ x: 100, y: 50, width: 200, height: 150 });
  });

  it("keeps a region on the screen, and takes anything too small for a click", () => {
    const size = { width: 1280, height: 800 };
    expect(clampRect({ x: -50, y: 700, width: 200, height: 300 }, size)).toEqual({ x: 0, y: 700, width: 150, height: 100 });
    expect(P.dragRect({ x: 1200, y: 10 }, { x: 1700, y: 110 }, size)).toEqual({ x: 1200, y: 10, width: 80, height: 100 });
    expect(P.dragRect({ x: 10, y: 60 }, { x: -90, y: 10 }, size)).toEqual({ x: 0, y: 10, width: 10, height: 50 });
    expect(P.dragRect({ x: 5, y: 5 }, { x: 7, y: 7 }, size)).toBeNull();
    expect(P.dragRect({ x: 5, y: 5 }, { x: 200, y: 8 }, size)).toBeNull();
  });

  it("crops in the picture's own pixels on a high-density screen, never outside it", () => {
    expect(cropRect({ x: 100, y: 50, width: 200, height: 100 }, { width: 2560, height: 1600 }, { width: 1280, height: 800 })).toEqual({ x: 200, y: 100, width: 400, height: 200 });
    expect(cropRect({ x: 1270, y: 790, width: 100, height: 100 }, { width: 2560, height: 1600 }, { width: 1280, height: 800 })).toEqual({ x: 2540, y: 1580, width: 20, height: 20 });
  });

  it("places the chat beside what was pointed at, on that display", () => {
    const rect = toScreen({ x: 100, y: 100, width: 300, height: 200 }, DISPLAY.bounds);
    expect(rect).toEqual({ x: 1540, y: 100, width: 300, height: 200 });
    expect(besideRect(rect, { width: 420, height: 620 }, DISPLAY.workArea)).toEqual({ x: 1852, y: 100, width: 420, height: 620 });
    // a region at the right edge: the chat goes to its left
    const edge = toScreen({ x: 1000, y: 300, width: 280, height: 200 }, DISPLAY.bounds);
    expect(besideRect(edge, { width: 420, height: 620 }, DISPLAY.workArea).x).toBe(1440 + 1000 - 12 - 420);
  });

  it("finds the window under the cursor, front to back, or the innermost when the order is unknown", () => {
    const front = displayWindows({ windows: [{ x: 1500, y: 50, width: 300, height: 300 }, { x: 1440, y: 0, width: 1280, height: 800 }], ordered: true }, DISPLAY.bounds);
    expect(windowAt(front, { x: 100, y: 100 })).toEqual({ x: 60, y: 50, width: 300, height: 300 });
    const unordered = displayWindows({ windows: [{ x: 1440, y: 0, width: 1280, height: 800 }, { x: 1500, y: 50, width: 300, height: 300 }], ordered: false }, DISPLAY.bounds);
    expect(windowAt(unordered, { x: 100, y: 100 })).toEqual({ x: 60, y: 50, width: 300, height: 300 });
    expect(windowAt(front, { x: 5000, y: 5000 })).toBeNull();
    // windows on another display aren't on this one
    expect(displayWindows({ windows: [{ x: 0, y: 0, width: 800, height: 600 }], ordered: true }, DISPLAY.bounds)).toEqual([]);
  });

  it("takes the cursor's display's own picture", () => {
    const a = { display_id: "1" };
    const b = { display_id: "2" };
    expect(sourceFor([a, b], DISPLAY)).toBe(b);
    expect(sourceFor([{ display_id: "" }], DISPLAY, 1)).toEqual({ display_id: "" });
    expect(sourceFor([], DISPLAY, 1)).toBeNull();
  });

  it("never guesses a screen: no id match with several sources is null", () => {
    expect(sourceFor([{ display_id: "" }, { display_id: "" }], DISPLAY, 1)).toBeNull();
    expect(sourceFor([{ display_id: "7" }, { display_id: "8" }], DISPLAY, 2)).toBeNull();
  });

  it("takes the only source only when it is the only display too", () => {
    const only = { display_id: "9" };
    expect(sourceFor([only], DISPLAY, 1)).toBe(only);
    expect(sourceFor([only], DISPLAY, 2)).toBeNull();
  });

  it("names a pick in the same words the hub and the page use", () => {
    const cases = [
      { kind: "element", element: { role: "button", name: "  Export\n CSV " }, app: { name: "Safari" } },
      { kind: "element", element: { role: "cell", name: "" }, app: { name: "Numbers" } },
      { kind: "element", element: { role: "cell", name: "" } },
      { kind: "window", window: { title: "Prices" }, app: { name: "Numbers" } },
      { kind: "window", app: { name: "Numbers" } },
      { kind: "window" },
      { kind: "region", app: { name: "Preview" } },
      { kind: "text", text: "Total due\n$668.20" },
      { kind: "display" },
    ];
    for (const c of cases) expect(P.pickName(c)).toBe(pickName(c as any));
  });

  it("says what's outlined, and offers the first words of a selection", () => {
    expect(P.tagText({ kind: "element", role: "button", name: "Export CSV" })).toBe("Button · Export CSV");
    expect(P.tagText({ kind: "element", role: "picture", name: "" })).toBe("Picture");
    expect(P.tagText({ kind: "window", app: "Numbers" })).toBe("Numbers window");
    expect(P.tagText({ kind: "window" })).toBe("Window");
    expect(P.tagText({ private: true, kind: "element", role: "password box", name: "Password" })).toBe("Private");
    expect(P.offerText("short\nwords")).toBe("Selected text · “short words”");
    expect(P.offerText("Nov 22 to 30   523 orders 12,480 and drinks")).toBe("Selected text · “Nov 22 to 30 523 orders 12,480…”");
  });

  it("keeps typed words as words, and no more than a message takes", () => {
    expect(P.typedText("a\r\nb\u0007c\u202Ed\te")).toBe("a\nbcd\te");
    expect(P.typedText(`${"x".repeat(1999)}🙂`)).toBe("x".repeat(1999));
    expect(P.typedText(7)).toBe("");
  });
});

describe("Screen Recording on a Mac", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("goes to the bubble's agent, or the one Tab goes on to, and round again", async () => {
    const agents = [{ id: "a", name: "Ada", color: "#ff8800" }, { id: "b", name: "Bo", color: "red" }];
    const f = fixture({ agents: () => agents, agent: () => "a" });
    await begin(f);
    expect(f.view(f.on()).who).toEqual({ name: "Ada", color: "#ff8800", more: true });
    f.say(f.on(), "point:key", "Tab");
    expect(f.view(f.on()).who).toEqual({ name: "Bo", color: null, more: true });
    f.say(f.on(), "point:key", "Tab");
    f.say(f.on(), "point:key", "Tab");
    f.say(f.on(), "point:up", { from: local(POINTS.export), to: local(POINTS.export), shift: false });
    await tick(60);
    f.say(f.on(), "point:finish");
    await tick(60);
    expect(f.onPicks).toHaveBeenCalledTimes(1);
    expect(f.onPicks.mock.calls[0][0]).toMatchObject({ agentId: "b" });
  });

  it("never sends what a chat asked for to another agent", async () => {
    const f = fixture({ agents: () => [{ id: "a", name: "Ada" }, { id: "b", name: "Bo" }], agent: () => "a" });
    await begin(f, { channelId: "c1", agentId: "a" });
    expect(f.view(f.on()).who).toBeNull();
    f.say(f.on(), "point:key", "Tab");
    f.say(f.on(), "point:up", { from: local(POINTS.export), to: local(POINTS.export), shift: false });
    await tick(60);
    f.say(f.on(), "point:finish");
    await tick(60);
    expect(f.onPicks.mock.calls[0][0]).toMatchObject({ agentId: "a", channelId: "c1" });
  });

  it("stays with whose bubble it was when they began, and with whose it is once that one is gone", async () => {
    let agents = [{ id: "a", name: "Ada" }, { id: "b", name: "Bo" }, { id: "c", name: "Cy" }];
    let its = "a";
    const f = fixture({ agents: () => agents.map((a) => ({ ...a })), agent: () => its });
    await begin(f);
    // a call with someone else began meanwhile
    its = "c";
    f.say(f.on(), "point:key", "Tab");
    expect(f.view(f.on()).who.name).toBe("Bo");
    agents = agents.filter((a) => a.id !== "b");
    f.p.agentsChanged();
    expect(f.view(f.on()).who.name).toBe("Cy");
    f.say(f.on(), "point:key", "Tab");
    expect(f.view(f.on()).who.name).toBe("Ada");
    agents = [agents[1]];
    f.p.agentsChanged();
    expect(f.view(f.on()).who).toMatchObject({ name: "Cy", more: false });
    await click(f, POINTS.export);
    expect((await finish(f)).agentId).toBe("c");
  });

  it("asks someone who clicked the bubble once, then gives them its chat instead", async () => {
    const f = fixture({ status: "denied", response: 1 });
    const instead = vi.fn();
    expect(await f.p.start({ instead })).toBe(false);
    expect(f.dialog.showMessageBox).toHaveBeenCalledOnce();
    expect(instead).toHaveBeenCalledOnce();
    expect(await f.p.start({ instead })).toBe(false);
    expect(f.dialog.showMessageBox).toHaveBeenCalledOnce();
    expect(instead).toHaveBeenCalledTimes(2);
    // the keys and the menu are for pointing and nothing else: they still say why it can't
    await f.p.start();
    expect(f.dialog.showMessageBox).toHaveBeenCalledTimes(2);
    expect(instead).toHaveBeenCalledTimes(2);
    // allowed since: a click points
    f.grant();
    await begin(f, { instead });
    expect(f.live()).toHaveLength(2);
    expect(instead).toHaveBeenCalledTimes(2);
  });

  it("opens no chat over the settings they went to, nor once pointing was called off", async () => {
    const instead = vi.fn();
    const went = fixture({ status: "denied", response: 0 });
    await went.p.start({ instead });
    expect(went.shell.openExternal).toHaveBeenCalledOnce();
    const off = fixture({ status: "denied" });
    let answer: (r: object) => void = () => {};
    off.dialog.showMessageBox.mockImplementationOnce(() => new Promise((r) => (answer = r as never)));
    void off.p.start({ instead });
    await tick(1);
    off.p.cancel();
    answer({ response: 1 });
    await tick(1);
    expect(instead).not.toHaveBeenCalled();
  });

  it("gives them the chat too when the screen can't be pictured, elsewhere than on a Mac", async () => {
    const f = fixture({ platform: "win32", noSources: true, eyes: null });
    const instead = vi.fn();
    for (const times of [1, 2]) {
      const done = f.p.start({ instead });
      await tick(60);
      expect(await done).toBe(false);
      expect(instead).toHaveBeenCalledTimes(times);
      expect(f.dialog.showMessageBox).toHaveBeenCalledOnce();
    }
  });

  it("only matters on a Mac", () => {
    expect(screenAccess("win32", null)).toBe("granted");
    expect(screenAccess("linux", null)).toBe("granted");
    expect(screenAccess("darwin", { getMediaAccessStatus: () => "denied" })).toBe("denied");
    expect(screenAccess("darwin", { getMediaAccessStatus: () => { throw new Error("x"); } })).toBe("unknown");
  });

  it("offers System Settings instead of an overlay when it's turned off", async () => {
    const f = fixture({ status: "denied", response: 0 });
    expect(await f.p.start()).toBe(false);
    expect(f.windows).toHaveLength(0);
    expect(f.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: "Let Bubble AI see your screen", buttons: ["Open System Settings", "Not Now"] }));
    expect(f.shell.openExternal).toHaveBeenCalledWith(expect.stringContaining("Privacy_ScreenCapture"));
    // Bubble AI's own windows were never put away
    expect(f.hideOwn).not.toHaveBeenCalled();
  });

  it("looks at the screen once when it isn't allowed, so macOS asks and lists Bubble AI, and offers the settings after that", async () => {
    // Electron says "denied" for one never asked too
    const f = fixture({ status: "denied", response: 0 });
    for (const looks of [1, 1]) {
      expect(await (f.p.start() as Promise<boolean>)).toBe(false);
      expect(f.desktopCapturer.getSources).toHaveBeenCalledTimes(looks);
    }
    expect(f.dialog.showMessageBox).toHaveBeenCalledTimes(2);
    // before the settings are offered, or Bubble AI isn't in their list yet
    expect(f.desktopCapturer.getSources.mock.invocationCallOrder[0]).toBeLessThan(f.dialog.showMessageBox.mock.invocationCallOrder[0]);
  });

  it("asks macOS when it never has, and goes on when allowed", async () => {
    const f = fixture({ status: "denied" });
    f.desktopCapturer.getSources.mockImplementationOnce(async () => { f.grant(); return []; });
    await begin(f);
    expect(f.dialog.showMessageBox).not.toHaveBeenCalled();
    expect(f.live()).toHaveLength(2);
  });

  it("says so, kindly, when the picture comes back empty", async () => {
    const f = fixture({ empty: true, eyes: null });
    const done = f.p.start();
    await tick(60);
    expect(await done).toBe(false);
    expect(f.live()).toHaveLength(0);
    expect(f.dialog.showMessageBox).toHaveBeenCalled();
    const pc = fixture({ platform: "win32", noSources: true, eyes: null });
    const pcDone = pc.p.start();
    await tick(60);
    expect(await pcDone).toBe(false);
    expect(pc.live()).toHaveLength(0);
    expect(pc.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: "Couldn't see the screen" }));
  });

  it("never asks on Windows or Linux", async () => {
    const f = fixture({ platform: "linux", status: "denied", eyes: null });
    await begin(f);
    expect(f.systemPreferences.getMediaAccessStatus).not.toHaveBeenCalled();
    expect(f.live()).toHaveLength(2);
  });

  it("never asks for words alone, and then pictures nothing at all", async () => {
    const f = fixture({ status: "denied", privacy: () => ({ pictures: "words", private: [] }) });
    const { done } = await begin(f);
    await click(f, POINTS.export);
    await drag(f, { x: 1520, y: 180 }, { x: 1900, y: 300 });
    const result = await finish(f);
    expect(await done).toBe(true);
    expect(f.dialog.showMessageBox).not.toHaveBeenCalled();
    expect(f.desktopCapturer.getSources).not.toHaveBeenCalled();
    expect(f.eyes.picture).not.toHaveBeenCalled();
    for (const p of result.picks) expect(Object.keys(p)).toEqual(["pick"]);
    expect(parsed(result)[1].text).toBe("Week Orders Total");
    expect(f.windows.flatMap((w) => f.stills(w))).toEqual([]);
  });

  it("makes no picture on a Mac that can't blank the apps never seen", async () => {
    const privacy = () => ({ pictures: "send", private: ["com.apple.Passwords"] });
    const mac = fixture({ eyes: null, privacy });
    await begin(mac);
    await click(mac, POINTS.export);
    const result = await finish(mac);
    expect(mac.desktopCapturer.getSources).not.toHaveBeenCalled();
    expect(result.picks[0].image).toBeUndefined();
    // elsewhere there's no such list to honour
    const pc = fixture({ eyes: null, platform: "win32", privacy });
    await begin(pc);
    await click(pc, POINTS.export);
    expect((await finish(pc)).picks[0].image).toBeDefined();
  });

  it("pictures nothing when the privacy choices can't be read", async () => {
    const f = fixture({ privacy: () => { throw new Error("broken file"); } });
    const { done } = await begin(f);
    await click(f, POINTS.export);
    const result = await finish(f);
    expect(await done).toBe(true);
    expect(f.eyes.picture).not.toHaveBeenCalled();
    expect(result.picks[0].image).toBeUndefined();
  });
});

describe("the overlays", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("cover every screen above everything, a panel on a Mac that never brings Bubble AI forward", async () => {
    const f = fixture();
    await begin(f);
    expect(f.live()).toHaveLength(2);
    for (const [w, d] of [[f.on(DISPLAY), DISPLAY], [f.on(MAIN), MAIN]] as const) {
      expect(w.options).toMatchObject({ ...d.bounds, type: "panel", acceptFirstMouse: true, frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true } });
      expect(w.setAlwaysOnTop).toHaveBeenCalledWith(true, "screen-saver");
      // clear parts still take clicks
      expect(w.setIgnoreMouseEvents).toHaveBeenCalledWith(false);
      expect(w.loadFile).toHaveBeenCalledWith("/point-and-chat.html");
    }
    // the pointer's screen gets the keys; the other only shows
    expect(f.on(DISPLAY).show).toHaveBeenCalled();
    expect(f.on(DISPLAY).focus).toHaveBeenCalled();
    expect(f.on(MAIN).showInactive).toHaveBeenCalled();
    expect(f.on(MAIN).focus).not.toHaveBeenCalled();
    expect(f.activate).not.toHaveBeenCalled();
    const pc = fixture({ platform: "linux", eyes: null });
    await begin(pc);
    expect(pc.on().options.type).toBeUndefined();
    expect(pc.activate).toHaveBeenCalled();
  });

  it("show at once and take the helper's picture under them when it comes", async () => {
    const f = fixture();
    let ready: (v: any) => void = () => {};
    const answer = f.eyes.picture.getMockImplementation()!;
    f.eyes.picture.mockImplementation((r: any) => new Promise((resolve) => { if (r.display === 2) ready = () => resolve(answer(r)); }));
    await begin(f);
    expect(f.on().show).toHaveBeenCalled();
    expect(f.stills(f.on())).toEqual([]);
    ready(null);
    await tick();
    expect(f.eyes.picture).toHaveBeenCalledWith({ display: 2, max: 2560 });
    expect(f.eyes.picture).toHaveBeenCalledWith({ display: 1, max: 1440 });
    expect(f.stills(f.on())).toEqual([still(2)]);
  });

  it("without the helper, picture every screen first, at its full resolution", async () => {
    const f = fixture({ eyes: null });
    await begin(f);
    expect(f.desktopCapturer.getSources).toHaveBeenCalledWith({ types: ["screen"], thumbnailSize: { width: 2560, height: 1600 } });
    const init = await f.handlers.get("point:init")!(f.from(f.on()));
    expect(init.still).toBe(`data:image/jpeg;base64,${Buffer.from("jpeg 2560x1600").toString("base64")}`);
    expect(init.view).toMatchObject({ width: 1280, height: 800, menuBar: 25, picking: true, quiet: false, hint: true, done: false, picks: [] });
  });

  it("keep a spare for each screen ready, and never use one again", async () => {
    const f = fixture();
    f.p.ready();
    await tick(3000);
    f.load();
    const spares = f.live();
    expect(spares).toHaveLength(2);
    expect(spares.every((w) => !w.show.mock.calls.length && !w.showInactive.mock.calls.length)).toBe(true);
    const done = f.p.start() as Promise<boolean>;
    await tick();
    // they're already loaded: no new windows, and shown without waiting
    expect(f.windows).toHaveLength(2);
    expect(f.on().show).toHaveBeenCalled();
    f.say(f.on(), "point:key", "Escape");
    expect(await done).toBe(false);
    expect(spares.every((w) => w.destroyed)).toBe(true);
    await tick(600);
    expect(f.live()).toHaveLength(2);
    expect(f.live().every((w) => !spares.includes(w))).toBe(true);
    f.p.quit();
    expect(f.live()).toHaveLength(0);
    // and none are made after that
    await tick(3000);
    expect(f.live()).toHaveLength(0);
  });

  it("are kept through a Stop, a page loading and a lock, and there again after a pointing called off", async () => {
    const f = fixture();
    f.p.ready();
    // Bubble AI's own page loads just after it starts, which ends whatever is going on
    f.p.away();
    f.p.cancel();
    await tick(3000);
    f.load();
    const spares = f.live();
    expect(spares).toHaveLength(2);
    f.p.cancel();
    f.p.away();
    expect(f.live()).toEqual(spares);
    const done = f.p.start() as Promise<boolean>;
    await tick();
    expect(f.windows).toHaveLength(2);
    f.p.cancel();
    expect(await done).toBe(false);
    await tick(600);
    expect(f.live()).toHaveLength(2);
    f.p.quit();
  });

  it("show even when a see-through window never says it's ready", async () => {
    const f = fixture();
    const done = f.p.start();
    await tick(600);
    expect(f.on().show).toHaveBeenCalled();
    f.p.cancel();
    await done;
  });

  it("make new spares when the screens change", async () => {
    const f = fixture();
    f.p.ready();
    await tick(3000);
    const spares = f.live();
    f.screen.emit("display-metrics-changed", {}, DISPLAY, ["workArea"]);
    expect(spares.every((w) => !w.destroyed)).toBe(true);
    f.screen.emit("display-metrics-changed", {}, DISPLAY, ["scaleFactor"]);
    expect(spares.every((w) => w.destroyed)).toBe(true);
    await tick(3000);
    expect(f.live()).toHaveLength(2);
  });

  it("are there again after the Mac wakes, and after one of them breaks", async () => {
    const f = fixture();
    f.p.ready();
    await tick(1000);
    for (const w of f.live()) w.destroy();
    f.powerMonitor.emit("resume");
    await tick(500);
    f.load();
    expect(f.live()).toHaveLength(2);
    f.live()[0].webContents.emit("render-process-gone", {}, { reason: "crashed" });
    expect(f.live()).toHaveLength(1);
    await tick(1000);
    expect(f.live()).toHaveLength(2);
    f.p.cancel();
  });

  it("say how long showing and outlining took", async () => {
    const f = fixture();
    const done = f.p.start();
    await tick();
    f.at(1040);
    f.load();
    await tick();
    expect(f.onTiming).toHaveBeenCalledWith({ shown: 40 });
    expect(f.log).toHaveBeenCalledWith("Point and Chat: shown in 40 ms");
    let answer: (v: any) => void = () => {};
    f.eyes.at.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    f.at(2000);
    f.say(f.on(), "point:move", { ...local(POINTS.table), shift: false });
    await tick();
    f.at(2030);
    answer(answerAt(POINTS.table, 0, f.eyes.windowList));
    await tick();
    expect(f.onTiming).toHaveBeenCalledWith({ outlined: 30 });
    f.say(f.on(), "point:key", "Escape");
    await done;
  });
});

describe("what's under the pointer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is outlined with what it is and its name; Shift outlines the whole window", async () => {
    const f = fixture();
    await begin(f);
    expect(f.view(f.on()).outline).toEqual({ x: 260, y: 120, width: 100, height: 32, label: "Button · Export CSV", private: false });
    expect(f.view(f.on(MAIN)).outline).toBeNull();
    await move(f, POINTS.table);
    expect(f.view(f.on()).outline.label).toBe("Table · Monthly sales");
    f.say(f.on(), "point:shift", true);
    await tick();
    expect(f.view(f.on()).outline).toMatchObject({ x: 60, y: 50, width: 680, height: 460, label: "Safari window" });
    f.say(f.on(), "point:shift", false);
    await tick();
    expect(f.view(f.on()).outline.label).toBe("Table · Monthly sales");
    await move(f, POINTS.desktop, MAIN);
    expect(f.view(f.on(MAIN)).outline).toMatchObject({ x: 0, y: 0, width: 1440, height: 900, label: "Screen" });
    expect(f.view(f.on(DISPLAY)).outline).toBeNull();
  });

  it("asks the helper about every move as a hover, and drops what it gave up on or what no longer holds", async () => {
    const f = fixture();
    const asked: { point: any; options: any; resolve: (v: any) => void }[] = [];
    f.eyes.at.mockImplementation((point: any, options: any) => new Promise((resolve) => asked.push({ point, options, resolve })));
    await begin(f);
    await move(f, POINTS.table);
    await move(f, POINTS.cell, MAIN);
    // (the first place is asked about again once the windows are known)
    expect(asked.map((a) => [a.point, a.options.hover])).toEqual([[POINTS.export, true], [POINTS.export, true], [POINTS.table, true], [POINTS.cell, true]]);
    asked[2].resolve({ ok: false, code: "newer", error: "The pointer moved on before this was read." });
    asked[0].resolve(answerAt(POINTS.export, 0, f.eyes.windowList));
    await tick();
    expect(f.view(f.on()).outline).toBeNull();
    expect(f.view(f.on(MAIN)).outline).toBeNull();
    asked[3].resolve(answerAt(POINTS.cell, 0, f.eyes.windowList));
    await tick();
    expect(f.view(f.on(MAIN)).outline.label).toBe("Cell · 38.50");
  });

  it("falls back to the window when the helper can't say", async () => {
    const f = fixture();
    f.eyes.at.mockImplementation(async () => ({ ok: false, code: "not-yet", error: "Still looking." }));
    await begin(f);
    expect(f.view(f.on()).outline).toMatchObject({ label: "Safari window" });
  });

  it("asks again while the pointer rests when an app has only named its window", async () => {
    const f = fixture();
    const only = async (point: any) => ({ ...answerAt(point, 0, f.eyes.windowList), element: undefined, sure: 0.2 });
    f.eyes.at.mockImplementationOnce(only).mockImplementationOnce(only).mockImplementationOnce(only);
    await begin(f);
    expect(f.view(f.on()).outline.label).toBe("Safari window");
    await tick(150);
    expect(f.view(f.on()).outline.label).toBe("Safari window");
    await tick(350);
    expect(f.view(f.on()).outline.label).toBe("Button · Export CSV");
    expect(f.eyes.at).toHaveBeenCalledTimes(4);
    // only so often: then it's taken as it is
    f.eyes.at.mockImplementation(only);
    await move(f, POINTS.table);
    await tick(2000);
    expect(f.eyes.at).toHaveBeenCalledTimes(7);
    // a click on an answer that unsure asks once more first
    const before = f.eyes.at.mock.calls.length;
    f.say(f.on(), "point:up", { from: local(POINTS.table), to: local(POINTS.table), shift: false });
    await tick();
    expect(f.eyes.at.mock.calls.length).toBe(before + 1);
  });

  it("outlines the window while an app takes its time, and picks only once it has said what's there", async () => {
    const f = fixture();
    await begin(f);
    let say = (_: any) => {};
    f.eyes.at.mockImplementationOnce(() => new Promise((resolve) => (say = resolve)));
    await move(f, POINTS.cell, MAIN);
    await tick(70);
    expect(f.view(f.on(MAIN)).outline).toBeNull();
    await tick(20);
    expect(f.view(f.on(MAIN)).outline.label).toBe("Numbers window");
    // the key asks again and waits: the window that stands in is never what's picked
    await key(f, "Space");
    say(answerAt(POINTS.cell, 0, f.eyes.windowList));
    await tick();
    expect(f.view(f.on(MAIN)).outline.label).toBe("Cell · 38.50");
    expect(f.view(f.on(MAIN)).picks.map((x: any) => x.name)).toEqual(["38.50"]);
  });

  it("widens and narrows one visible step at a time, with the arrows or by scrolling", async () => {
    const f = fixture();
    await begin(f);
    await key(f, "Up");
    expect(f.view(f.on()).outline.label).toBe("Toolbar");
    // the group around it looks the same, so it goes straight to the window
    await key(f, "Up");
    expect(f.view(f.on()).outline.label).toBe("Safari window");
    await key(f, "Down");
    expect(f.view(f.on()).outline.label).toBe("Group");
    await key(f, "Down");
    expect(f.view(f.on()).outline.label).toBe("Button · Export CSV");
    f.say(f.on(), "point:wheel", -100);
    await tick();
    expect(f.view(f.on()).outline.label).toBe("Toolbar");
    f.at(f.time() + 1000);
    f.say(f.on(), "point:wheel", 100);
    await tick();
    expect(f.view(f.on()).outline.label).toBe("Button · Export CSV");
    // moving to something else starts over
    await key(f, "Up");
    await move(f, POINTS.table);
    expect(f.view(f.on()).outline.label).toBe("Table · Monthly sales");
  });

  it("goes on from a window to its whole app, then the whole screen, and back in", async () => {
    // a second Safari window on that screen, one kept private, and one on the other screen
    const more = [
      { ...SAFARI, id: 20, title: "Orders", frame: { x: 2300, y: 300, width: 300, height: 400 } },
      { ...SAFARI, id: 21, title: "Private Browsing", frame: { x: 1500, y: 600, width: 200, height: 100 }, private: true },
      { ...SAFARI, id: 22, title: "Elsewhere", frame: { x: 100, y: 450, width: 300, height: 200 } },
    ];
    const f = fixture({ windows: [SAFARI, NUMBERS, ...more] });
    f.eyes.region.mockImplementation(async (_r: any, o: any) => ({ ok: true, text: `words of ${o.window}`, readBy: "app", elements: [], windows: [] }));
    await begin(f);
    for (let i = 0; i < 3; i++) await key(f, "Up");
    const view = () => f.view(f.on()).outline;
    expect(view()).toMatchObject({ label: "All of Safari", ...local({ x: 1500, y: 50 }), width: 1100, height: 650 });
    await key(f, "Up");
    expect(view()).toMatchObject({ label: "Screen", x: 0, y: 0, width: DISPLAY.bounds.width, height: DISPLAY.bounds.height });
    await key(f, "Up");
    expect(view().label).toBe("Screen");
    await key(f, "Down");
    expect(view().label).toBe("All of Safari");
    // a hand that shakes keeps it, and a click takes it
    await move(f, { x: POINTS.export.x + 1, y: POINTS.export.y });
    expect(view().label).toBe("All of Safari");
    f.say(f.on(), "point:up", { from: local(POINTS.export), to: local(POINTS.export), shift: false });
    await tick();
    const [, size] = f.options.nativeImage.createFromBitmap.mock.calls[0] ?? [];
    expect(size).toBeTruthy();
    // moving on starts over
    await move(f, POINTS.table);
    expect(view().label).toBe("Table · Monthly sales");
    const { picks: [app] } = await finish(f);
    const pick = ScreenPick.parse(app.pick);
    expect(pick).toMatchObject({ kind: "app", name: "Safari", app: { name: "Safari", id: SAFARI.app }, hidden: true, readBy: "app", text: "Monthly sales\nwords of 10\n\nOrders\nwords of 20" });
    expect(pick.window).toBeUndefined();
    expect(app.image).toBeTruthy();
    expect(app.around).toBeUndefined();
  });

  it("takes the whole screen though a window fills it, and says when part of it is private", async () => {
    const f = fixture({ windows: [{ ...SAFARI, private: false }, { ...NUMBERS, id: 30, name: "Passwords", app: "p", frame: { x: 2200, y: 520, width: 200, height: 100 }, private: true }] });
    await begin(f);
    // one window of it here: straight on to the screen
    for (let i = 0; i < 3; i++) await key(f, "Up");
    await key(f, "Space");
    const { picks: [screen] } = await finish(f);
    expect(ScreenPick.parse(screen.pick)).toMatchObject({ kind: "display", name: "Whole screen", hidden: true });
  });

  it("leaves nothing in a whole app's picture but its own windows", () => {
    const image = fakeImage(100, 50);
    const from = image.toBitmap();
    const make = vi.fn((bitmap: Buffer, _size: any) => bitmap);
    const to = P.onlyParts(image, [{ x: 0, y: 0, width: 0.3, height: 1 }, { x: 0.8, y: 0.5, width: 0.4, height: 0.9 }], make);
    const at = (b: Buffer, x: number, y: number) => [...b.subarray((y * 100 + x) * 4, (y * 100 + x) * 4 + 4)];
    for (const [x, y] of [[0, 0], [29, 49], [80, 25], [99, 49]]) expect(at(to, x, y)).toEqual(at(from, x, y));
    for (const [x, y] of [[30, 10], [79, 30], [85, 24]]) expect(at(to, x, y)).toEqual([128, 128, 128, 255]);
    expect(make).toHaveBeenCalledWith(expect.any(Buffer), { width: 100, height: 50 });
  });

  it("outlines something private as Private, never picks it, and none of it leaves this Mac", async () => {
    const f = fixture({ cursor: POINTS.password });
    const { done } = await begin(f);
    expect(f.view(f.on()).outline).toEqual({ x: 150, y: 400, width: 200, height: 30, label: "Private", private: true });
    await click(f, POINTS.password);
    await key(f, "Space");
    await key(f, "Enter");
    expect(f.p.isOpen()).toBe(true);
    expect(f.view(f.on()).picks).toEqual([]);
    const all = JSON.stringify(f.windows.flatMap((w) => w.webContents.send.mock.calls));
    expect(all).not.toContain("hunter2");
    expect(all).not.toContain("Password");
    // a private app: the helper says so, and only where its window is
    f.eyes.at.mockImplementationOnce(async () => ({ ok: true, private: true, window: { id: 12, frame: { x: 1600, y: 600, width: 300, height: 100 } } }));
    await move(f, { x: 1650, y: 650 });
    expect(f.view(f.on()).outline).toMatchObject({ label: "Private", private: true });
    f.say(f.on(), "point:key", "Escape");
    expect(await done).toBe(false);
    expect(f.onPicks).not.toHaveBeenCalled();
  });

  it("shows the pill on the pointer's screen and offers the selected text there", async () => {
    const f = fixture({ text: { ok: true, text: "Nov 22 to 30   523 orders 12,480 and drinks", app: { name: "Safari", id: "com.apple.Safari" } } });
    const { done } = await begin(f);
    expect(f.view(f.on())).toMatchObject({ hint: true, done: false, offer: "Selected text · “Nov 22 to 30 523 orders 12,480…”" });
    expect(f.view(f.on(MAIN))).toMatchObject({ hint: false, offer: null });
    await move(f, POINTS.cell, MAIN);
    expect(f.view(f.on(MAIN))).toMatchObject({ hint: true, offer: "Selected text · “Nov 22 to 30 523 orders 12,480…”" });
    expect(f.view(f.on())).toMatchObject({ hint: false, offer: null });
    // the pill stays after a pick, and so does the offer
    await click(f, POINTS.cell, MAIN);
    expect(f.view(f.on(MAIN))).toMatchObject({ hint: true, done: true, offer: "Selected text · “Nov 22 to 30 523 orders 12,480…”" });
    // clicking it picks it, and pointing goes on
    f.say(f.on(MAIN), "point:text");
    await tick();
    expect(f.p.isOpen()).toBe(true);
    expect(f.view(f.on(MAIN))).toMatchObject({ hint: true, done: true, offer: null });
    // it has no known place of its own, so it sits on the window in front
    expect(f.view(f.on()).picks).toEqual([{ n: 2, name: "Nov 22 to 30 523 orders 12,480 and drinks", x: 60, y: 50, width: 680, height: 460 }]);
    const result = await finish(f, MAIN);
    expect(await done).toBe(true);
    expect(parsed(result)[1]).toMatchObject({ kind: "text", text: "Nov 22 to 30   523 orders 12,480 and drinks", app: { name: "Safari", id: "com.apple.Safari" }, readBy: "app", sure: 1 });
    expect(result.picks[1].image).toBeUndefined();
  });

  it("takes the selected text with Return when nothing is picked yet", async () => {
    const f = fixture({ text: { ok: true, text: "Total due", app: { name: "Safari" }, frame: { x: 1520, y: 300, width: 100, height: 20 } } });
    const { done } = await begin(f);
    const result = await finish(f);
    expect(await done).toBe(true);
    expect(parsed(result)).toEqual([expect.objectContaining({ kind: "text", name: "Total due", rect: { x: 80, y: 300, width: 100, height: 20 } })]);
    expect(result.picks[0].image.toString()).toBe("jpeg 200x40");
  });

  it("ends when the Mac is locked, leaving nothing on screen", async () => {
    const f = fixture();
    const { done } = await begin(f);
    f.eyes.at.mockImplementationOnce(async () => ({ ok: false, code: "locked", error: "This Mac is locked." }));
    await move(f, POINTS.table);
    expect(await done).toBe(false);
    expect(f.live()).toHaveLength(0);
    expect(f.restore).toHaveBeenCalled();
  });
});

describe("picking", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("numbers picks across both screens, each in its own scale, as ScreenPicks", async () => {
    const f = fixture();
    const { done } = await begin(f);
    await click(f, POINTS.export);
    expect(f.view(f.on())).toMatchObject({ hint: true, done: true, picks: [{ n: 1, name: "Export CSV", x: 260, y: 120, width: 100, height: 32 }] });
    await click(f, POINTS.cell, MAIN);
    expect(f.view(f.on(MAIN))).toMatchObject({ picks: [{ n: 2, name: "38.50" }], done: true });
    expect(f.view(f.on())).toMatchObject({ picks: [{ n: 1 }] });
    const result = await finish(f, MAIN);
    expect(await done).toBe(true);
    const [button, cell] = parsed(result);
    expect(button).toMatchObject({
      n: 1, name: "Export CSV", kind: "element", on: { kind: "mine", device: "Test Mac" },
      app: { name: "Safari", id: "com.apple.Safari" }, window: { title: "Monthly sales", id: 10 }, display: { id: "2", scale: 2 },
      url: "https://till.maplestreet.example/sales",
      element: { role: "button", name: "Export CSV", path: ["Monthly sales", "toolbar"], can: ["press"] },
      rect: { x: 260, y: 120, width: 100, height: 32 }, part: { x: 260 / 1280, y: 120 / 800, width: 100 / 1280, height: 32 / 800 }, sure: 1,
    });
    expect(cell).toMatchObject({ n: 2, name: "38.50", display: { id: "1", scale: 1 }, element: { role: "cell", value: "38.50" }, rect: { x: 200, y: 200, width: 90, height: 28 } });
    // crops in each picture's own pixels; around is the window, and no longer than 1280
    expect(result.picks[0].image.toString()).toBe("jpeg 200x64");
    expect(result.picks[0].around.toString()).toBe("jpeg 1280x866");
    expect(result.picks[1].image.toString()).toBe("jpeg 90x28");
    expect(result.picks[1].around.toString()).toBe("jpeg 500x300");
    expect(f.cuts).toContainEqual({ x: 520, y: 240, width: 200, height: 64 });
    // the last pick, in screen coordinates, and its screen
    expect(result.rect).toEqual({ x: 200, y: 200, width: 90, height: 28 });
    expect(result.display).toBe(MAIN);
    expect(f.live()).toHaveLength(0);
  });

  it("starts at `next`, and stops at nine", async () => {
    const f = fixture();
    await begin(f, { next: 8 });
    await click(f, POINTS.export);
    await click(f, POINTS.cell, MAIN);
    await click(f, POINTS.table);
    expect(f.view(f.on()).picks).toEqual([expect.objectContaining({ n: 8 })]);
    const result = await finish(f);
    expect(parsed(result).map((p: any) => p.n)).toEqual([8, 9]);
    expect(await f.p.start({ next: 10 })).toBe(false);
    expect(f.live()).toHaveLength(0);
  });

  it("marks a region by dragging in any direction, with its words and its window", async () => {
    const f = fixture();
    await begin(f);
    await drag(f, { x: 1900, y: 340 }, { x: 1520, y: 180 });
    const result = await finish(f);
    const [region] = parsed(result);
    expect(region).toMatchObject({ kind: "region", name: "Part of Safari", text: "Week Orders Total", readBy: "app", app: { name: "Safari", id: "com.apple.Safari" }, window: { title: "Monthly sales", id: 10 }, rect: { x: 80, y: 180, width: 380, height: 160 }, sure: 1 });
    expect(f.eyes.region).toHaveBeenCalledWith({ x: 1520, y: 180, width: 380, height: 160 }, {});
    expect(result.picks[0].image.toString()).toBe("jpeg 760x320");
  });

  it("says a region over something private is missing part of it", async () => {
    const safe = { id: 13, pid: 103, name: "Passwords", app: "com.apple.Passwords", title: "", private: true, frame: { x: 1800, y: 200, width: 200, height: 200 }, layer: 0 };
    const f = fixture({ windows: [safe, SAFARI, NUMBERS] });
    f.eyes.region.mockImplementation(async (rect: any) => ({ ok: true, text: "", elements: [], windows: [], private: rect.y === 500 || undefined }) as any);
    await begin(f);
    await drag(f, { x: 1520, y: 180 }, { x: 1900, y: 340 });
    await drag(f, { x: 1510, y: 400 }, { x: 1700, y: 480 });
    await drag(f, { x: 1510, y: 500 }, { x: 1700, y: 560 });
    const result = await finish(f);
    const [over, clear, reader] = parsed(result);
    expect(over.hidden).toBe(true);
    expect(over.window).toBeUndefined();
    expect(clear.hidden).toBeUndefined();
    // the reader left part of it out
    expect(reader.hidden).toBe(true);
  });

  it("picks the whole window with Shift-click, what's outlined with Space, and takes the last back with Backspace", async () => {
    const f = fixture();
    await begin(f);
    await click(f, POINTS.table, DISPLAY, true);
    await key(f, "Backspace");
    await move(f, POINTS.export);
    await key(f, "Space");
    await click(f, POINTS.table, DISPLAY, true);
    expect(names(f.on(), f)).toEqual([[1, "Export CSV"], [2, "Monthly sales"]]);
    await key(f, "Backspace");
    await key(f, "Backspace");
    await click(f, POINTS.table, DISPLAY, true);
    const result = await finish(f);
    expect(parsed(result)).toEqual([expect.objectContaining({ kind: "window", window: { title: "Monthly sales", id: 10 }, app: { name: "Safari", id: "com.apple.Safari" }, rect: { x: 60, y: 50, width: 680, height: 460 } })]);
    expect(f.eyes.region).toHaveBeenLastCalledWith(expect.anything(), { window: 10 });
    expect(result.picks[0].around).toBeUndefined();
  });

  it("pictures a covered window on its own, not what's over it", async () => {
    const f = fixture();
    f.eyes.region.mockImplementation(async () => ({ ok: true, text: "Prices", readBy: "page", covered: true, elements: [], windows: [] }));
    await begin(f);
    await click(f, POINTS.safari, DISPLAY, true);
    const result = await finish(f);
    expect(f.eyes.picture).toHaveBeenCalledWith({ window: 10, max: 1600 });
    expect(result.picks[0].image.toString()).toBe("jpeg 1000x600");
  });

  it("takes what's outlined with Return when nothing is picked", async () => {
    const f = fixture();
    const { done } = await begin(f);
    const result = await finish(f);
    expect(await done).toBe(true);
    expect(parsed(result)).toEqual([expect.objectContaining({ n: 1, name: "Export CSV" })]);
  });

  it("makes one pick of the same thing clicked twice", async () => {
    const f = fixture();
    await begin(f);
    await click(f, POINTS.export);
    await click(f, POINTS.export);
    expect(f.view(f.on()).picks).toHaveLength(1);
  });

  it("numbers in the order of the clicks, even when one had to ask first", async () => {
    const f = fixture();
    await begin(f);
    let answer: (v: any) => void = () => {};
    f.eyes.at.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    // a click before the pointer's own question came back: it asks about the click
    f.say(f.on(), "point:up", { from: local(POINTS.table), to: local(POINTS.table), shift: false });
    f.say(f.on(), "point:up", { from: local(POINTS.export), to: local(POINTS.export), shift: false });
    await tick();
    expect(f.view(f.on()).picks).toEqual([]);
    answer(answerAt(POINTS.table, 0, f.eyes.windowList));
    await tick();
    expect(names(f.on(), f)).toEqual([[1, "Monthly sales"], [2, "Export CSV"]]);
  });

  it("waits for a picture still coming, but not for long", async () => {
    const f = fixture();
    const answer = f.eyes.picture.getMockImplementation()!;
    let ready: () => void = () => {};
    f.eyes.picture.mockImplementation((r: any) => new Promise((resolve) => { if (r.display === 2) ready = () => resolve(answer(r)); }));
    await begin(f);
    await click(f, POINTS.export);
    await key(f, "Enter");
    // Bubble AI's own windows are back at once; the overlay keeps the keys
    expect(f.restore).toHaveBeenCalled();
    expect(f.onPicks).not.toHaveBeenCalled();
    await tick(1000);
    ready();
    await tick();
    expect(f.onPicks.mock.calls[0][0].picks[0].image.toString()).toBe("jpeg 200x64");
    // and one that never comes goes without its picture
    const g = fixture();
    g.eyes.picture.mockImplementation(() => new Promise(() => {}));
    await begin(g);
    await click(g, POINTS.export);
    await key(g, "Enter");
    await tick(1400);
    expect(g.onPicks).not.toHaveBeenCalled();
    await tick(200);
    expect(g.onPicks.mock.calls[0][0].picks[0]).toEqual({ pick: expect.objectContaining({ name: "Export CSV" }) });
  });

  it("hands on who asked, which chat and which message box", async () => {
    const f = fixture();
    const window = { id: "the chat window" };
    const { done } = await begin(f, { channelId: "c1", agentId: "a1", threadId: "t1", from: window });
    await click(f, POINTS.export);
    const result = await finish(f);
    expect(result).toMatchObject({ channelId: "c1", agentId: "a1", threadId: "t1", from: window, text: "" });
    expect(await done).toBe(true);
  });
});

describe("a picture that shows nothing", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Where the Export button and Safari's window are in the screen's picture, in its pixels. */
  const BUTTON = { x: 520, y: 240, width: 200, height: 64 };
  const SAFARI_PIXELS = { x: 120, y: 100, width: 1360, height: 920 };

  async function pickExport(flat: Rect[], blanked: number, window: Rect[] = [], windowBlanked = 0) {
    const f = fixture();
    f.eyes.flat = { "2": flat, w10: window };
    f.eyes.blanked = { "2": blanked, w10: windowBlanked };
    await begin(f);
    await click(f, POINTS.export);
    const result = await finish(f);
    return { f, result, pick: parsed(result)[0] };
  }

  it("is left out when blanking emptied it, after trying the window's own once", async () => {
    const { f, result, pick } = await pickExport([SAFARI_PIXELS], 1, [{ x: 0, y: 0, width: 1000, height: 600 }], 1);
    expect(result.picks[0].image).toBeUndefined();
    expect(result.picks[0].around).toBeUndefined();
    // the pick keeps its name and words, and nothing private was left out
    expect(pick).toMatchObject({ name: "Export CSV", element: { name: "Export CSV" } });
    expect(pick.hidden).toBeUndefined();
    expect(f.eyes.picture.mock.calls.filter(([r]: any) => r.window)).toEqual([[{ window: 10, max: 1600 }]]);
  });

  it("comes from the window's own picture when that shows it", async () => {
    const { result } = await pickExport([SAFARI_PIXELS], 1);
    // the button's place in the window's picture, and the window
    expect(result.picks[0].image.toString()).toBe("jpeg 147x42");
    expect(result.picks[0].around.toString()).toBe("jpeg 1000x600");
  });

  it("is kept when only half of it was blanked", async () => {
    const { f, result } = await pickExport([{ ...BUTTON, width: 100 }], 1);
    expect(result.picks[0].image.toString()).toBe("jpeg 200x64");
    expect(f.eyes.picture.mock.calls.filter(([r]: any) => r.window)).toEqual([]);
  });

  it("is kept when it's simply plain and nothing was blanked", async () => {
    const { result } = await pickExport([BUTTON], 0);
    expect(result.picks[0].image.toString()).toBe("jpeg 200x64");
  });

  it("of a window pick is the window's own when the screen's is blank", async () => {
    const f = fixture();
    f.eyes.flat = { "2": [SAFARI_PIXELS] };
    f.eyes.blanked = { "2": 1 };
    await begin(f);
    await click(f, POINTS.safari, DISPLAY, true);
    const result = await finish(f);
    expect(result.picks[0].image.toString()).toBe("jpeg 1000x600");
  });
});

describe("done picking", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is Done on the pill, once something is picked", async () => {
    const f = fixture();
    const { done } = await begin(f);
    f.say(f.on(), "point:finish");
    await tick(100);
    expect(f.onPicks).not.toHaveBeenCalled();
    await click(f, POINTS.export);
    f.say(f.on(), "point:finish");
    await tick();
    expect(await done).toBe(true);
    expect(parsed(f.onPicks.mock.calls[0][0])[0].name).toBe("Export CSV");
  });

  it("is beginning to type, which goes along as text; Space picks until something is picked, then types", async () => {
    const f = fixture();
    const { done } = await begin(f);
    await key(f, "Space");
    expect(f.view(f.on()).picks).toHaveLength(1);
    await type(f, "c");
    expect(await done).toBe(true);
    expect(f.onPicks.mock.calls[0][0]).toMatchObject({ text: "c", picks: [expect.anything()] });
    // Space with something picked is typing (the view may not have said so to the page yet)
    const g = fixture();
    await begin(g);
    await click(g, POINTS.export);
    await key(g, "Space");
    expect(g.onPicks.mock.calls[0][0].text).toBe(" ");
  });

  it("collects what's typed while the screen is still loading, none of it lost", async () => {
    const f = fixture();
    f.eyes.picture.mockImplementation(() => new Promise(() => {}));
    f.eyes.windows.mockImplementation(() => new Promise(() => {}));
    const { done } = await begin(f);
    await type(f, "wh");
    await type(f, "what");
    expect(f.onPicks).not.toHaveBeenCalled();
    expect(f.focused).toBe(f.on());
    await tick(1600);
    expect(f.onPicks.mock.calls[0][0]).toMatchObject({ text: "what", picks: [expect.anything()] });
    await type(f, "what is");
    f.p.handover();
    expect(f.onPicks.mock.calls[1][0]).toMatchObject({ text: " is", picks: [] });
    expect(await done).toBe(true);
  });

  it("lets no key pick anything when a page asked: only a click or a drag does", async () => {
    for (const press of [(f: Fixture) => type(f, "w"), (f: Fixture) => key(f, "Space"), (f: Fixture) => key(f, "Enter")]) {
      const f = fixture();
      f.eyes.text.mockImplementation(async () => ({ ok: true, text: "Account 4471", app: { name: "Safari", id: SAFARI.app }, window: { id: SAFARI.id, title: SAFARI.title, frame: SAFARI.frame } }) as any);
      const { done } = await begin(f, { channelId: "c1", from: "main" });
      // something is outlined and text is on offer: both would be taken for the keys' own pointing
      expect(f.view(f.on()).outline.label).toBe("Button · Export CSV");
      const shown = f.view(f.on());
      expect(shown.offer).toContain("Account 4471");
      await press(f);
      await tick(1600);
      expect(f.onPicks.mock.calls.flatMap(([given]: any) => given.picks.map((p: any) => p.pick.name))).toEqual([]);
      expect(shown.offerKey).toBe(false);
      expect(f.eyes.region).not.toHaveBeenCalled();
      f.p.cancel();
      await done;
    }
    // the person's own keys for that same window aren't its page asking
    const own = fixture();
    await begin(own, { channelId: "c1", from: "main", byKeys: true });
    expect(own.view(own.on())).toMatchObject({ offerKey: true });
    await type(own, "w");
    await tick(1600);
    expect((own.onPicks.mock.calls[0] as any)[0]).toMatchObject({ from: "main", picks: [{ pick: { name: "Export CSV" } }] });
    own.p.cancel();
    // what they were typing goes back to the message box they were typing in, a space too
    const f = fixture();
    await begin(f, { channelId: "c1", from: "main" });
    await key(f, "Space");
    await tick(1600);
    await type(f, "why");
    f.p.handover();
    expect(f.onPicks.mock.calls.map(([g]: any) => [g.picks, g.text, g.from])).toEqual([[[], " ", "main"], [[], "why", "main"]]);
    // a click picks as ever, and then typing goes along
    const g = fixture();
    await begin(g, { channelId: "c1", from: "main" });
    await click(g, POINTS.export);
    await type(g, "w");
    await tick(1600);
    expect((g.onPicks.mock.calls[0] as any)[0]).toMatchObject({ text: "w", picks: [{ pick: { name: "Export CSV" } }] });
    g.p.cancel();
  });

  it("takes what's outlined when typing begins with nothing picked", async () => {
    const f = fixture();
    await begin(f);
    await type(f, "what is this");
    expect(f.onPicks.mock.calls[0][0]).toMatchObject({ text: "what is this" });
    expect(parsed(f.onPicks.mock.calls[0][0])[0].name).toBe("Export CSV");
  });

  it("keeps the keys until the message box has them, then sends on what was typed since", async () => {
    const f = fixture();
    const answer = f.eyes.picture.getMockImplementation()!;
    let ready: () => void = () => {};
    f.eyes.picture.mockImplementation((r: any) => new Promise((resolve) => { if (r.display === 2) ready = () => resolve(answer(r)); else resolve(answer(r)); }));
    await begin(f);
    await click(f, POINTS.export);
    await type(f, "c");
    await type(f, "co");
    ready();
    await tick();
    expect(f.onPicks.mock.calls[0][0]).toMatchObject({ text: "co", follows: false });
    // still the overlay's keys, though nothing shows of it and clicks go through it
    expect(f.on().setOpacity).toHaveBeenCalledWith(0);
    expect(f.on().setIgnoreMouseEvents).toHaveBeenLastCalledWith(true);
    expect(f.focused).toBe(f.on());
    await type(f, "compare");
    const focus = vi.fn(() => expect(f.onPicks).toHaveBeenCalledTimes(2));
    expect(f.p.handover({ focus })).toBe(true);
    expect(f.onPicks.mock.calls[1][0]).toMatchObject({ picks: [], text: "mpare", follows: true, to: { box: false } });
    expect(focus).toHaveBeenCalled();
    expect(f.live()).toHaveLength(0);
    expect(f.p.handover()).toBe(false);
  });

  it("says words go on from earlier ones only when some went before", async () => {
    // Return hands over no words, so the first ones typed after it start afresh
    const f = fixture();
    await begin(f);
    await click(f, POINTS.export);
    await key(f, "Enter");
    await tick(1600);
    expect(f.onPicks.mock.calls[0][0]).toMatchObject({ text: "", follows: false });
    await type(f, "this");
    f.p.handover();
    expect(f.onPicks.mock.calls[1][0]).toMatchObject({ picks: [], text: "this", follows: false });
  });

  describe("the keyboard, from the first letter on", () => {
    /** Every moment an overlay went while it had the keyboard: the next letter would be typed in the app behind. */
    function watched(over: Record<string, any> = {}) {
      const f = fixture(over);
      const lost: string[] = [];
      const destroy = f.Win.prototype.destroy;
      f.Win.prototype.destroy = function (this: any) {
        if (f.focused === this) lost.push("an overlay went with the keyboard");
        destroy.call(this);
      };
      return { f, lost, onOverlay: () => f.windows.includes(f.focused) && !f.focused.destroyed };
    }

    it("is pointing's until the small chat has it, however the letters come", async () => {
      const { f, lost, onOverlay } = watched();
      const chat = f.box();
      f.onPicks.mockImplementation((r: any) => r.to ?? { focus: () => chat.focus() });
      await begin(f);
      await click(f, POINTS.export);
      for (const words of ["w", "wh", "why"]) {
        await type(f, words);
        expect(onOverlay()).toBe(true);
      }
      await tick(1600);
      await type(f, "why is");
      expect(onOverlay()).toBe(true);
      const { to } = f.onPicks.mock.calls[1]?.[0] ?? { to: f.onPicks.mock.results[0].value };
      f.p.handover({ to, focus: to.focus });
      expect(f.focused).toBe(chat);
      expect(lost).toEqual([]);
      expect(f.onPicks.mock.calls.map(([r]: any) => r.text).join("")).toBe("why is");
    });

    it("goes to the small chat when that takes too long, never back to the app they pointed at", async () => {
      const { f, lost, onOverlay } = watched();
      const chat = f.box();
      f.onPicks.mockImplementation((r: any) => r.to ?? { focus: () => chat.focus() });
      await begin(f);
      await click(f, POINTS.export);
      await type(f, "w");
      await tick(5000);
      await type(f, "why is this");
      expect(onOverlay()).toBe(true);
      await tick(2000);
      expect(f.focused).toBe(chat);
      expect(lost).toEqual([]);
      expect(f.live()).toHaveLength(0);
      expect(f.onPicks.mock.calls.map(([r]: any) => r.text).join("")).toBe("why is this");
    });

    it("stays pointing's when the sharing ends, or a screen comes or goes, just then", async () => {
      for (const over of [(f: Fixture) => f.p.away(), (f: Fixture) => f.screen.emit("display-added", {}, DISPLAY)]) {
        const { f, lost, onOverlay } = watched({ to: { box: true } });
        f.p.ready();
        await begin(f);
        await click(f, POINTS.export);
        await type(f, "w");
        over(f);
        expect(onOverlay()).toBe(true);
        await tick(1600);
        await type(f, "why");
        const box = f.box();
        f.p.handover({ box, focus: () => box.focus() });
        expect(f.focused).toBe(box);
        expect(lost).toEqual([]);
        expect(f.onPicks.mock.calls.map(([r]: any) => r.text).join("")).toBe("why");
        expect(box.close).not.toHaveBeenCalled();
        f.p.quit();
      }
      // the lock takes the keyboard itself, and nothing was written yet in the others
      for (const [how, wrote] of [[(f: Fixture) => f.powerMonitor.emit("lock-screen"), true], [(f: Fixture) => f.p.away(), false]] as const) {
        const f = fixture();
        f.p.ready();
        await begin(f);
        await click(f, POINTS.export);
        if (wrote) await type(f, "w");
        how(f);
        expect(f.live()).toHaveLength(0);
        f.p.quit();
      }
    });

    it("leaves the keyboard where they went when they went to another app themselves", async () => {
      const { f } = watched();
      const chat = f.box();
      f.onPicks.mockImplementation((r: any) => r.to ?? { focus: () => chat.focus() });
      await begin(f);
      await tick(200);
      await click(f, POINTS.export);
      await type(f, "w");
      f.leave();
      await tick(7000);
      expect(chat.focus).not.toHaveBeenCalled();
    });
  });

  it("says whether they've begun to write, though there may be no whole letter yet", async () => {
    const wrote: [string, boolean, (f: Fixture) => Promise<unknown>][] = [
      ["a letter", true, (f) => type(f, "w")],
      ["an input method's first keys", true, (f) => type(f, "ni", true)],
      ["a space", true, (f) => key(f, "Space")],
      ["a letter taken back", true, async (f) => { await type(f, "w"); await type(f, ""); }],
      ["Return", false, (f) => key(f, "Enter")],
      ["Return, then a letter before the pictures are in", true, async (f) => { await key(f, "Enter"); await type(f, "w"); }],
    ];
    for (const [what, typing, how] of wrote) {
      const f = fixture();
      const answer = f.eyes.picture.getMockImplementation()!;
      f.eyes.picture.mockImplementation((r: any) => new Promise((resolve) => setTimeout(() => resolve(answer(r)), 500)));
      await begin(f);
      await click(f, POINTS.export);
      await how(f);
      await tick(1600);
      expect([what, f.onPicks.mock.calls[0][0].typing]).toEqual([what, typing]);
      f.p.cancel();
    }
  });

  it("is over the moment a call has what was pointed at, with nothing left to catch or lose a letter", async () => {
    const focus = vi.fn();
    const f = fixture({ to: { main: true, said: true, focus } });
    const { done } = await begin(f);
    await click(f, POINTS.export);
    await key(f, "Enter");
    await tick(1600);
    expect(await done).toBe(true);
    expect(focus).toHaveBeenCalledOnce();
    expect(f.p.isOpen()).toBe(false);
    expect(f.live()).toHaveLength(0);
    expect(f.onPicks).toHaveBeenCalledOnce();
    await tick(7000);
    expect(f.onPicks).toHaveBeenCalledOnce();
  });

  it("waits for an input method to finish its letters before handing over", async () => {
    const f = fixture();
    await begin(f);
    await click(f, POINTS.export);
    await type(f, "", true);
    expect(f.onPicks.mock.calls[0][0].text).toBe("");
    const focus = vi.fn();
    const box = f.box();
    expect(f.p.handover({ box, focus })).toBe(true);
    // the box shows above the screens at once
    expect(f.on().setAlwaysOnTop).toHaveBeenLastCalledWith(true, "floating");
    expect(box.moveTop).toHaveBeenCalled();
    await type(f, "ni", true);
    expect(focus).not.toHaveBeenCalled();
    await type(f, "你", false);
    expect(focus).toHaveBeenCalled();
    expect(f.onPicks.mock.calls.at(-1)![0]).toMatchObject({ text: "你", picks: [] });
    expect(f.view(f.on())).toMatchObject({ picking: false, quiet: true });
  });

  it("sends even an input method's unfinished letters when it has waited long enough", async () => {
    const f = fixture();
    await begin(f);
    await click(f, POINTS.export);
    await type(f, "ni", true);
    await tick(100);
    const focus = vi.fn();
    expect(f.p.handover({ focus })).toBe(true);
    expect(focus).not.toHaveBeenCalled();
    await tick(6000);
    expect(f.onPicks.mock.calls.at(-1)![0]).toMatchObject({ text: "ni", picks: [] });
    expect(focus).toHaveBeenCalled();
    expect(f.live()).toHaveLength(0);
  });

  it("isn't finished by an older pointing's message box", async () => {
    const f = fixture();
    await begin(f);
    await click(f, POINTS.export);
    await key(f, "Enter");
    await tick(100);
    expect(f.p.handover({ to: { an: "older one" } })).toBe(false);
    expect(f.live()).toHaveLength(2);
    expect(f.p.handover({ to: f.onPicks.mock.results[0].value })).toBe(true);
    expect(f.live()).toHaveLength(0);
  });

  it("starts afresh when another app came forward while the box was still coming", async () => {
    const f = fixture();
    await begin(f);
    await click(f, POINTS.export);
    await key(f, "Enter");
    await tick(100);
    f.leave();
    await tick(200);
    void f.p.start();
    await tick(60);
    f.load();
    expect(f.live()).toHaveLength(2);
    expect(f.view(f.on())).toMatchObject({ picking: true, picks: [] });
    expect(f.onPicks).toHaveBeenCalledOnce();
    f.p.cancel();
  });

  it("gives up after a while, sending on what was typed", async () => {
    const f = fixture();
    await begin(f);
    await click(f, POINTS.export);
    await key(f, "Enter");
    await tick(100);
    await type(f, "late words");
    await tick(6000);
    expect(f.onPicks.mock.calls.at(-1)![0]).toMatchObject({ text: "late words", picks: [] });
    expect(f.live()).toHaveLength(0);
  });

  it("lets another app have the keys, keeping the picks going to their box", async () => {
    const f = fixture();
    await begin(f);
    await click(f, POINTS.export);
    await type(f, "hi");
    f.leave();
    await tick(200);
    expect(f.live()).toHaveLength(0);
    const focus = vi.fn();
    expect(f.p.handover({ focus })).toBe(true);
    expect(focus).not.toHaveBeenCalled();
    expect(f.onPicks.mock.calls[0][0].text).toBe("hi");
  });

  it("cancels at once with Esc while the picks are still on their way", async () => {
    const f = fixture({ to: { box: true, drop: vi.fn() } });
    f.eyes.picture.mockImplementation(() => new Promise(() => {}));
    const { done } = await begin(f);
    await click(f, POINTS.export);
    await key(f, "Enter");
    await key(f, "Escape");
    expect(f.live()).toHaveLength(0);
    await tick(2000);
    expect(f.onPicks).not.toHaveBeenCalled();
    expect(await done).toBe(false);
    // and once they've gone, the box made for them goes too
    const g = fixture({ to: { box: true, drop: vi.fn() } });
    await begin(g);
    await click(g, POINTS.export);
    await key(g, "Enter");
    await tick(100);
    await key(g, "Escape");
    expect((g.onPicks.mock.results[0].value as any).drop).toHaveBeenCalled();
    expect(g.live()).toHaveLength(0);
  });
});

describe("pointing beside a message box", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Pick the Export button, press Return, and have a message box come up beside it. */
  async function boxed(over: Record<string, any> = {}) {
    const f = fixture({ to: { box: true, drop: vi.fn() }, ...over });
    const { done } = await begin(f);
    await click(f, POINTS.export);
    await key(f, "Enter");
    await tick(100);
    const box = f.box();
    f.p.handover({ box, focus: () => box.focus() });
    await tick();
    return { f, box, done, overlay: f.on() };
  }

  it("keeps the still and the numbers under the box, with no pill and no outline until the pointer moves", async () => {
    const { f, box, done } = await boxed();
    expect(await done).toBe(true);
    for (const w of [f.on(), f.on(MAIN)]) expect(w.setAlwaysOnTop).toHaveBeenLastCalledWith(true, "floating");
    expect(box.moveTop).toHaveBeenCalled();
    expect(f.focused).toBe(box);
    expect(f.view(f.on())).toMatchObject({ picking: false, quiet: true, hint: false, offer: null, outline: null, picks: [{ n: 1, name: "Export CSV" }] });
    await tick(500);
    expect(f.view(f.on()).outline).toBeNull();
    await move(f, POINTS.table);
    expect(f.view(f.on()).outline.label).toBe("Table · Monthly sales");
    // over the box, nothing
    f.moveCursor({ x: 2100, y: 450 });
    await tick(150);
    expect(f.view(f.on()).outline).toBeNull();
  });

  it("picks more straight into the box, with the next numbers, and gives it back the keys", async () => {
    const { f, box } = await boxed();
    await click(f, POINTS.table);
    expect(box.focus).toHaveBeenCalledTimes(2);
    expect(f.focused).toBe(box);
    expect(names(f.on(), f)).toEqual([[1, "Export CSV"], [2, "Monthly sales"]]);
    const added = f.onPicks.mock.calls.at(-1)![0];
    expect(parsed(added)).toEqual([expect.objectContaining({ n: 2, name: "Monthly sales" })]);
    expect(added.to).toEqual({ box: true, drop: expect.any(Function) });
    // Backspace on the screen leaves what's in the box alone
    await key(f, "Backspace");
    expect(names(f.on(), f)).toHaveLength(2);
    for (let i = 0; i < 9; i++) await drag(f, { x: 1500 + i * 20, y: 500 }, { x: 1515 + i * 20, y: 520 });
    expect(names(f.on(), f).map(([n]: any) => n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("follows the box's numbers, and takes away the outlines of picks taken out", async () => {
    const { f, box } = await boxed();
    await click(f, POINTS.table);
    const [one, two] = f.onPicks.mock.calls.flatMap(([r]: any) => r.picks).map((p: any) => p.pick.id);
    f.p.marks([{ id: two, n: 1 }, { id: one, n: 2 }], { some: "other window" });
    expect(names(f.on(), f)).toEqual([[1, "Export CSV"], [2, "Monthly sales"]]);
    f.p.marks([{ id: two, n: 1 }], box);
    expect(names(f.on(), f)).toEqual([[1, "Monthly sales"]]);
    await click(f, POINTS.export);
    expect(names(f.on(), f)).toEqual([[1, "Monthly sales"], [2, "Export CSV"]]);
  });

  it("goes when the box's message is sent, and leaves the box", async () => {
    const { f, box } = await boxed();
    const [id] = f.onPicks.mock.calls[0][0].picks.map((p: any) => p.pick.id);
    f.p.sent([{ id, n: 1 }], null);
    expect(f.live()).toHaveLength(2);
    f.p.sent([{ id, n: 1 }], box);
    expect(f.live()).toHaveLength(0);
    expect(box.close).not.toHaveBeenCalled();
  });

  it("goes when the box closes, and takes the box with Esc, but a locked Mac leaves what they typed", async () => {
    const a = await boxed();
    a.box.close();
    expect(a.f.live()).toHaveLength(0);
    const b = await boxed();
    await key(b.f, "Escape");
    expect(b.box.close).toHaveBeenCalled();
    expect(b.f.live()).toHaveLength(0);
    // the lock, heard here and as the end of what's shared
    for (const lock of [(f: Fixture) => (f.p.ready(), f.powerMonitor.emit("lock-screen")), (f: Fixture) => f.p.away()]) {
      const c = await boxed();
      lock(c.f);
      expect(c.f.live()).toHaveLength(0);
      expect(c.f.p.isOpen()).toBe(false);
      expect(c.box.close).not.toHaveBeenCalled();
    }
    // their own Stop takes it
    const stopped = await boxed();
    stopped.f.p.cancel();
    expect(stopped.box.close).toHaveBeenCalled();
    // a right-click isn't Esc: the message would be lost
    const d = await boxed();
    d.f.say(d.f.on(), "point:cancel");
    expect(d.box.close).not.toHaveBeenCalled();
    expect(d.f.p.isOpen()).toBe(true);
  });

  it("leaves the box when another app comes to the front", async () => {
    const { f, box } = await boxed();
    await tick(200);
    f.leave();
    await tick(200);
    expect(f.live()).toHaveLength(0);
    expect(box.close).not.toHaveBeenCalled();
    expect(f.p.isOpen()).toBe(false);
  });

  it("sends what's typed onto the screen into the box", async () => {
    const { f, box } = await boxed();
    f.takeFocus(f.on());
    await type(f, "and");
    expect(f.onPicks.mock.calls.at(-1)![0]).toMatchObject({ picks: [], text: "and" });
    expect(f.focused).toBe(box);
  });

  it("starts over for the message box that asks, and leaves the keys in the box for the shortcut", async () => {
    const { f, box } = await boxed();
    expect(await f.p.start()).toBe(false);
    expect(box.focus).toHaveBeenCalledTimes(2);
    expect(f.p.isOpen()).toBe(true);
    const overlays = f.live();
    void f.p.start({ channelId: "c1", from: box });
    await tick(60);
    f.load();
    expect(overlays.every((w) => w.destroyed)).toBe(true);
    expect(box.close).not.toHaveBeenCalled();
    expect(f.view(f.on()).picking).toBe(true);
  });
});

describe("finishing and cancelling", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("answers false on Esc or a right-click, leaving nothing behind and answering nothing after", async () => {
    for (const cancel of [(f: Fixture, w: any) => f.say(w, "point:key", "Escape"), (f: Fixture, w: any) => f.say(w, "point:cancel")]) {
      const f = fixture();
      const { done } = await begin(f);
      const w = f.on();
      await click(f, POINTS.export);
      cancel(f, w);
      expect(await done).toBe(false);
      expect(f.live()).toHaveLength(0);
      expect(f.p.isOpen()).toBe(false);
      expect(f.restore).toHaveBeenCalledOnce();
      expect(await f.handlers.get("point:init")!(f.from(w))).toBeNull();
      f.say(w, "point:key", "Enter");
      f.say(w, "point:finish");
      await tick(2000);
      expect(f.onPicks).not.toHaveBeenCalled();
    }
  });

  it("ignores clicks and drags in its first half second, never keys", async () => {
    const f = fixture();
    const done = f.p.start() as Promise<boolean>;
    await tick(60);
    f.load();
    await tick();
    const w = f.on();
    f.say(w, "point:up", { from: local(POINTS.export), to: local(POINTS.export), shift: false });
    f.say(w, "point:up", { from: { x: 10, y: 10 }, to: { x: 200, y: 200 }, shift: false });
    f.say(w, "point:cancel");
    await tick();
    expect(f.view(w).picks).toEqual([]);
    // a drag begun too soon is ignored when it ends later
    f.say(w, "point:down");
    f.at(f.time() + 600);
    f.say(w, "point:up", { from: { x: 10, y: 10 }, to: { x: 200, y: 200 }, shift: false });
    await tick();
    expect(f.view(w).picks).toEqual([]);
    // and then they count
    await click(f, POINTS.export);
    expect(f.view(w).picks).toHaveLength(1);
    // Esc works at once, even while the still or the helper is slow
    const g = fixture();
    g.eyes.picture.mockImplementation(() => new Promise(() => {}));
    g.eyes.at.mockImplementation(() => new Promise(() => {}));
    const stopped = g.p.start() as Promise<boolean>;
    await tick(60);
    g.load();
    g.say(g.on(), "point:key", "Escape");
    expect(await stopped).toBe(false);
    f.p.cancel();
    await done;
  });

  it("counts each overlay's first half second from when it showed", async () => {
    const f = fixture();
    const done = f.p.start() as Promise<boolean>;
    await tick(60);
    f.on(DISPLAY).emit("ready-to-show");
    await tick();
    f.at(f.time() + 600);
    f.on(MAIN).emit("ready-to-show");
    await tick();
    await click(f, POINTS.cell, MAIN);
    expect(f.view(f.on(MAIN)).picks).toEqual([]);
    f.at(f.time() + 600);
    await click(f, POINTS.cell, MAIN);
    expect(f.view(f.on(MAIN)).picks).toHaveLength(1);
    f.p.cancel();
    await done;
  });

  it("listens only to its own pages", async () => {
    const f = fixture();
    await begin(f);
    const w = f.on();
    f.listeners.get("point:key")!({ sender: {} }, "Escape");
    f.listeners.get("point:key")!({ sender: w.webContents, senderFrame: { url: w.webContents.mainFrame.url } }, "Escape");
    w.webContents.mainFrame.url = "https://elsewhere/";
    f.say(w, "point:key", "Escape");
    f.say(w, "point:type", { value: "x", composing: false });
    expect(await f.handlers.get("point:init")!(f.from(w))).toBeNull();
    expect(f.p.isOpen()).toBe(true);
    // a move or click with numbers that aren't numbers does nothing, nor words that aren't words
    f.say(f.on(MAIN), "point:move", { x: "1", y: 2 });
    f.say(f.on(MAIN), "point:up", { from: { x: NaN, y: 0 }, to: { x: 5, y: 5 } });
    f.say(f.on(MAIN), "point:type", { value: 7 });
    await tick();
    expect(f.view(f.on(MAIN)).picks).toEqual([]);
    expect(f.onPicks).not.toHaveBeenCalled();
  });

  it("cancels when another app takes the keys, not when they move between its own screens", async () => {
    const f = fixture();
    const { done } = await begin(f);
    await move(f, POINTS.cell, MAIN);
    expect(f.focused).toBe(f.on(MAIN));
    await tick(100);
    expect(f.p.isOpen()).toBe(true);
    f.leave();
    await tick(100);
    expect(await done).toBe(false);
    expect(f.live()).toHaveLength(0);
  });

  it("cancels when another app takes the keys even though its panels are never told", async () => {
    const f = fixture({ silent: true });
    const { done } = await begin(f);
    await move(f, POINTS.cell, MAIN);
    await tick(500);
    expect(f.p.isOpen()).toBe(true);
    f.leave();
    await tick(200);
    expect(await done).toBe(false);
    expect(f.live()).toHaveLength(0);
  });

  it("takes the keys back when a chat the last picks opened comes forward", async () => {
    const f = fixture();
    await begin(f);
    await click(f, POINTS.export);
    await finish(f);
    await begin(f);
    const overlay = f.on();
    f.takeFocus({ chat: true });
    await tick(100);
    expect(f.p.isOpen()).toBe(true);
    expect(overlay.focus).toHaveBeenCalledTimes(2);
  });

  it("follows the pointer to another screen even when that screen hears nothing", async () => {
    const f = fixture();
    await begin(f);
    f.moveCursor(POINTS.cell);
    await tick(150);
    expect(f.focused).toBe(f.on(MAIN));
    expect(f.view(f.on(MAIN))).toMatchObject({ hint: true, outline: { label: "Cell · 38.50" } });
  });

  it("cancels when this Mac locks, sleeps or its screens change", async () => {
    for (const change of [(f: Fixture) => f.powerMonitor.emit("lock-screen"), (f: Fixture) => f.powerMonitor.emit("suspend"), (f: Fixture) => f.screen.emit("display-added", {}, MAIN), (f: Fixture) => f.screen.emit("display-removed", {}, MAIN)]) {
      const f = fixture();
      f.p.ready();
      const { done } = await begin(f);
      change(f);
      expect(await done).toBe(false);
      expect(f.restore).toHaveBeenCalled();
      f.p.cancel();
      expect(f.live()).toHaveLength(0);
    }
  });

  it("brings back Bubble AI's own windows after an error too", async () => {
    const f = fixture({ eyes: null });
    f.desktopCapturer.getSources.mockRejectedValueOnce(new Error("no capture"));
    const done = f.p.start();
    await tick(100);
    expect(await done).toBe(false);
    expect(f.restore).toHaveBeenCalledOnce();
    expect(f.log).toHaveBeenCalledWith("Point and Chat: no capture");
    expect(f.live()).toHaveLength(0);
  });

  it("brings back the overlays already up instead of new ones", async () => {
    const f = fixture();
    const { done } = await begin(f);
    expect(await f.p.start()).toBe(false);
    expect(f.live()).toHaveLength(2);
    f.p.cancel();
    expect(await done).toBe(false);
    await begin(f);
    expect(f.live()).toHaveLength(2);
    expect(f.windows).toHaveLength(4);
  });

  it("opens nothing if cancelled during the permission question", async () => {
    const f = fixture({ status: "denied" });
    let release: () => void = () => {};
    f.desktopCapturer.getSources.mockImplementationOnce(() => new Promise((r) => { release = () => { f.grant(); r([]); }; }));
    const started = f.p.start();
    await tick();
    f.p.cancel();
    release();
    expect(await started).toBe(false);
    expect(f.windows).toHaveLength(0);
    expect(f.p.isOpen()).toBe(false);
  });

  it("opens nothing if cancelled while the screen picture is being taken", async () => {
    const f = fixture({ eyes: null });
    let release: (v: any) => void = () => {};
    f.desktopCapturer.getSources.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const started = f.p.start();
    await tick(100);
    f.p.cancel();
    release([{ display_id: "2", thumbnail: f.image }]);
    expect(await started).toBe(false);
    expect(f.windows).toHaveLength(0);
    expect(f.p.isOpen()).toBe(false);
  });

  it("starts again fine after a cancel, even with the old start still pending", async () => {
    const f = fixture({ eyes: null });
    let release: (v: any) => void = () => {};
    f.desktopCapturer.getSources.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const first = f.p.start();
    await tick(100);
    f.p.cancel();
    await begin(f);
    await tick(100);
    f.load();
    expect(f.live()).toHaveLength(2);
    release([{ display_id: "2", thumbnail: f.image }]);
    expect(await first).toBe(false);
    await tick();
    expect(f.live()).toHaveLength(2);
    expect(f.p.isOpen()).toBe(true);
  });
});

describe("an unclear screen", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("opens no overlay and says so when several pictures match none of the displays", async () => {
    const f = fixture({ platform: "linux", eyes: null, sources: [{ display_id: "", thumbnail: {} }, { display_id: "", thumbnail: {} }] });
    const done = f.p.start();
    await tick(100);
    expect(await done).toBe(false);
    expect(f.live()).toHaveLength(0);
    expect(f.log).toHaveBeenCalledWith(expect.stringContaining("couldn't tell which screen"));
    expect(f.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: "Couldn't tell which screen to capture" }));
    expect(f.shell.openExternal).not.toHaveBeenCalled();
  });

  it("gives the same plain message on a Mac that already has permission", async () => {
    const f = fixture({ eyes: null, sources: [{ display_id: "5", thumbnail: {} }, { display_id: "6", thumbnail: {} }] });
    const done = f.p.start();
    await tick(100);
    expect(await done).toBe(false);
    expect(f.live()).toHaveLength(0);
    expect(f.dialog.showMessageBox).toHaveBeenCalledTimes(1);
    expect(f.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: "Couldn't tell which screen to capture" }));
  });

  it("still covers a second screen it can't picture", async () => {
    const f = fixture({ eyes: null, sources: [{ display_id: "2", thumbnail: fakeImage(2560, 1600) }] });
    const done = f.p.start();
    await tick(100);
    f.load();
    expect(f.live()).toHaveLength(2);
    expect(f.stills(f.on(MAIN))).toEqual([]);
    f.say(f.on(), "point:key", "Escape");
    await done;
  });
});

describe("without the helper", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("picks windows and regions, with honest names and a picture from the screen", async () => {
    const f = fixture({ eyes: null });
    const { done } = await begin(f);
    expect(f.view(f.on()).outline).toMatchObject({ x: 60, y: 50, width: 600, height: 400, label: "Window" });
    await click(f, POINTS.export);
    await drag(f, { x: 2300, y: 500 }, { x: 2500, y: 600 });
    await click(f, { x: 2600, y: 700 });
    const result = await finish(f);
    expect(await done).toBe(true);
    const [window, region, screen] = parsed(result);
    expect(window).toMatchObject({ kind: "window", sure: 0.4, name: "Part of the screen" });
    expect(window.app).toBeUndefined();
    expect(window.window).toBeUndefined();
    expect(result.picks[0].image.toString()).toBe("jpeg 1200x800");
    expect(region).toMatchObject({ kind: "region", sure: 0.4, name: "Part of the screen" });
    expect(screen).toMatchObject({ kind: "display", name: "Whole screen", rect: { x: 0, y: 0, width: 1280, height: 800 } });
    expect(result.picks[2].image.toString()).toBe("jpeg 1600x1000");
  });

  it("uses an app's name where the system gives one", async () => {
    const f = fixture({ eyes: null, bounds: [{ x: 1500, y: 50, width: 600, height: 400, name: "Numbers" }] });
    await begin(f);
    expect(f.view(f.on()).outline.label).toBe("Numbers window");
    await click(f, POINTS.export);
    expect(parsed(await finish(f))[0]).toMatchObject({ app: { name: "Numbers" }, name: "Numbers", sure: 0.7 });
  });

  it("without Accessibility: offers the setting once, says why a browser is private, and sends no picture nothing was checked in", async () => {
    // a browser that can't be looked into counts as private
    const f = fixture({ accessibility: false, windows: [{ ...SAFARI, title: "", private: true }, NUMBERS] });
    await begin(f);
    expect(f.dialog.showMessageBox).toHaveBeenCalledTimes(1);
    expect(f.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: "Let Bubble AI read what you point at", detail: expect.stringMatching(/Accessibility in System Settings/) }));
    expect(f.shell.openExternal).not.toHaveBeenCalled();
    expect(f.view(f.on()).outline).toMatchObject({ label: "Private · Accessibility is off", private: true });
    await click(f, POINTS.export);
    await click(f, POINTS.cell, MAIN);
    const result = await finish(f, MAIN);
    expect(f.eyes.at).not.toHaveBeenCalled();
    expect(f.desktopCapturer.getSources).not.toHaveBeenCalled();
    expect(parsed(result)).toHaveLength(1);
    expect(parsed(result)[0]).toMatchObject({ kind: "window", app: { name: "Numbers" }, window: { title: "Prices", id: 11 } });
    expect(result.picks[0].image).toBeUndefined();
    expect(result.picks[0].around).toBeUndefined();
    // a whole region of the screen is no different, and they aren't asked twice
    await begin(f);
    await drag(f, { x: 1490, y: 40 }, { x: 2100, y: 400 });
    expect((await finish(f)).picks[0].image).toBeUndefined();
    expect(f.dialog.showMessageBox).toHaveBeenCalledTimes(1);
  });

  it("without Accessibility, Open System Settings goes to it and ends pointing", async () => {
    const f = fixture({ accessibility: false, response: 0 });
    const asks = ((f.systemPreferences as any).isTrustedAccessibilityClient = vi.fn((_ask: boolean) => false));
    void f.p.start({});
    await tick(60);
    // macOS's own question first: it's what puts Bubble AI in the list that opens
    expect(asks).toHaveBeenCalledWith(true);
    expect(f.shell.openExternal).toHaveBeenCalledWith(expect.stringContaining("Privacy_Accessibility"));
    expect(f.p.isOpen()).toBe(false);
  });

  it("with Accessibility, what couldn't be checked was painted over: the rest of the picture still goes, and nobody is asked", async () => {
    const f = fixture();
    f.eyes.unsure = true;
    await begin(f);
    await click(f, POINTS.export);
    expect((await finish(f)).picks[0].image.toString()).toMatch(/^jpeg/);
    expect(f.dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it("doesn't say Accessibility is off when the helper was only slow and macOS says it's on", async () => {
    const f = fixture({ accessibility: false });
    (f.systemPreferences as any).isTrustedAccessibilityClient = () => true;
    await begin(f);
    expect(f.dialog.showMessageBox).not.toHaveBeenCalled();
  });
});

describe("finding a pick again", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function picked(f: Fixture) {
    await begin(f);
    await click(f, POINTS.export);
    await click(f, POINTS.cell, MAIN);
    return (await finish(f, MAIN)).picks.map((p: any) => p.pick.id) as string[];
  }

  it("pictures a pick again where its window is now, with what it says now, until it's sent", async () => {
    const f = fixture();
    await begin(f);
    await click(f, POINTS.export);
    const { picks: [first] } = await finish(f);
    const id = first.pick.id;
    expect(f.p.place(id)).toEqual({ app: "Safari", title: "Monthly sales", kind: "element" });
    // its window moved, and what's in it changed
    const moved = { ...SAFARI, frame: { ...SAFARI.frame, x: 1540, y: 90 } };
    f.eyes.windowList = [moved, NUMBERS];
    f.eyes.at.mockResolvedValue({ ok: true, app: { name: "Safari", id: SAFARI.app }, window: { id: 10, title: SAFARI.title, frame: moved.frame }, element: { ...EXPORT, value: "Done", frame: { x: 1740, y: 160, width: 100, height: 32 } }, sure: 1 });
    f.eyes.region.mockResolvedValue({ ok: true, text: "Exported", readBy: "app", elements: [], windows: [] });
    f.eyes.picture.mockClear();
    const again: any = await f.p.refresh(id);
    expect(f.eyes.at).toHaveBeenLastCalledWith({ x: 1790, y: 176 }, expect.objectContaining({ up: 0 }));
    // only its own window is looked at, never the whole screen
    expect(f.eyes.picture.mock.calls.map(([o]: any) => o.window ?? "screen")).toEqual([10]);
    expect(ScreenPick.parse({ ...first.pick, ...again.pick })).toMatchObject({ id, n: 1, name: "Export CSV", text: "Exported", rect: { x: 300, y: 160, width: 100, height: 32 }, element: { value: "Done" } });
    expect([again.image, again.around].every(Boolean)).toBe(true);
    // a picture nothing could be checked in stays on this Mac
    f.eyes.status.mockResolvedValue({ accessibility: false, screen: true, keys: true, reading: "fast" });
    f.eyes.picture.mockResolvedValueOnce({ ok: true, image: Buffer.from(JSON.stringify({ width: 1000, height: 600, flat: [] })).toString("base64"), rect: moved.frame, blanked: 0, unsure: true });
    const unchecked: any = await f.p.refresh(id);
    expect([unchecked.pick.text, unchecked.image, unchecked.around]).toEqual(["Exported", undefined, undefined]);
    // something else is in its place: only what's read there
    f.eyes.at.mockResolvedValue({ ok: true, app: { name: "Safari" }, element: { ...EXPORT, frame: { x: 0, y: 0, width: 5, height: 5 } }, sure: 1 });
    expect(((await f.p.refresh(id)) as any).pick.element).toBeUndefined();
    // it became private, or its window is gone or another size
    f.eyes.at.mockResolvedValue({ ok: true, private: true });
    expect(await f.p.refresh(id)).toBeNull();
    f.eyes.windowList = [{ ...moved, frame: { ...moved.frame, width: 500 } }];
    expect(await f.p.refresh(id)).toBeNull();
    f.eyes.windowList = [moved];
    // sent: it's not a draft any more
    f.p.sent([{ id, n: 1 }]);
    expect(f.p.place(id)).toBeNull();
    expect(await f.p.refresh(id)).toBeNull();
  });

  it("takes no new picture where pictures aren't sent", async () => {
    const f = fixture({ privacy: () => ({ pictures: "words", private: [] }), windows: [SAFARI, { ...SAFARI, id: 20, frame: { x: 2300, y: 300, width: 300, height: 400 } }] });
    await begin(f);
    await click(f, POINTS.export);
    for (let i = 0; i < 3; i++) await key(f, "Up");
    await click(f, POINTS.export);
    const given = (await finish(f)).picks.map((p: any) => p.pick);
    expect(given.map((p: any) => p.kind)).toEqual(["element", "app"]);
    f.eyes.picture.mockClear();
    const again: any = await f.p.refresh(given[0].id);
    expect(again.image).toBeUndefined();
    expect(f.eyes.picture).not.toHaveBeenCalled();
  });

  it("answers where it is now, moving with its window, and null when it can't say", async () => {
    const f = fixture();
    const [one, two] = await picked(f);
    expect(await f.p.pick(one)).toEqual({ rect: { x: 1700, y: 120, width: 100, height: 32 }, windowId: 10, display: DISPLAY, loose: true });
    expect(await f.p.pick("pk-nothing")).toBeNull();
    f.eyes.windowList = [{ ...SAFARI, frame: { ...SAFARI.frame, x: 1540, y: 90 } }, NUMBERS];
    expect((await f.p.pick(one))!.rect).toEqual({ x: 1740, y: 160, width: 100, height: 32 });
    f.eyes.windowList = [{ ...SAFARI, frame: { ...SAFARI.frame, width: 700 } }, NUMBERS];
    expect(await f.p.pick(one)).toBeNull();
    f.eyes.windowList = [NUMBERS];
    expect(await f.p.pick(one)).toBeNull();
    f.eyes.windows.mockImplementationOnce(async () => ({ ok: false, code: "busy", error: "no" }));
    expect(await f.p.pick(two)).toBeNull();
    expect((await f.p.pick(two))!.windowId).toBe(11);
  });

  it("forgets when new pointing starts, when asked, and when the screens change", async () => {
    const f = fixture();
    let [one] = await picked(f);
    await begin(f);
    expect(await f.p.pick(one)).toBeNull();
    f.say(f.on(), "point:key", "Escape");
    // cancelled pointing brings nothing back
    expect(await f.p.pick(one)).toBeNull();
    [one] = await picked(f);
    f.p.forget();
    expect(await f.p.pick(one)).toBeNull();
    [one] = await picked(f);
    f.screen.getAllDisplays = () => [MAIN, { ...DISPLAY, scaleFactor: 1 }];
    expect(await f.p.pick(one)).toBeNull();
    const g = fixture();
    g.p.ready();
    const [, two] = await picked(g);
    g.screen.emit("display-added", {}, MAIN);
    expect(await g.p.pick(two)).toBeNull();
  });

  it("says when it's up and when it's over, once each, however it ends", async () => {
    const onUp = vi.fn();
    const f = fixture({ onUp });
    await picked(f);
    expect(onUp.mock.calls).toEqual([[true], [false]]);
    onUp.mockClear();
    void f.p.start({ channelId: null, agentId: null });
    expect(onUp.mock.calls).toEqual([[true]]);
    f.p.cancel();
    f.p.cancel();
    expect(onUp.mock.calls).toEqual([[true], [false]]);
  });

  it("tells the list of what was seen where the ones that went out were, once, and never what was there", async () => {
    const onSent = vi.fn();
    const f = fixture({ onSent });
    const [one, two] = await picked(f);
    f.p.sent([{ id: two, n: 1 }], null, "ada");
    f.p.sent([{ id: two, n: 1 }], null, "ada");
    expect(onSent.mock.calls).toEqual([[[{ app: "Numbers", title: "Prices" }], "ada"]]);
    f.p.sent([{ id: one, n: 1 }]);
    expect(onSent).toHaveBeenLastCalledWith([{ app: "Safari", title: "Monthly sales" }], null);
  });

  it("finds only the picks the message went out with", async () => {
    const f = fixture();
    const [one, two] = await picked(f);
    f.p.sent([{ id: two, n: 1 }, { id: "nonsense", n: 2 }]);
    expect((await f.p.pick(two))!.windowId).toBe(11);
    expect(await f.p.pick(one)).toBeNull();
  });

  it("keeps a place with no window of its own only while nothing has come over it", async () => {
    const f = fixture();
    await begin(f);
    await drag(f, { x: 800, y: 600 }, { x: 1000, y: 700 }, MAIN);
    const [id] = (await finish(f, MAIN)).picks.map((p: any) => p.pick.id);
    expect(await f.p.pick(id)).toEqual({ rect: { x: 800, y: 600, width: 200, height: 100 }, windowId: null, display: MAIN });
    f.eyes.windowList = [{ ...NUMBERS, frame: { x: 850, y: 650, width: 300, height: 200 } }, SAFARI];
    expect(await f.p.pick(id)).toBeNull();
    // nor once a window that was partly under it has gone
    const h = fixture();
    await begin(h);
    await drag(h, { x: 500, y: 350 }, { x: 800, y: 450 }, MAIN);
    const [partly] = (await finish(h, MAIN)).picks.map((p: any) => p.pick.id);
    expect((await h.p.pick(partly))!.windowId).toBeNull();
    h.eyes.windowList = [SAFARI];
    expect(await h.p.pick(partly)).toBeNull();
    // and without the helper there is no telling
    const g = fixture({ eyes: null });
    await begin(g);
    await click(g, POINTS.export);
    const [none] = (await finish(g)).picks.map((p: any) => p.pick.id);
    expect(await g.p.pick(none)).toBeNull();
  });
});

// ---------------------------------------------------------------- a whole app and selected text, taken again

/** A second Safari window on the same screen. */
const ORDERS = { ...SAFARI, id: 20, title: "Orders", frame: { x: 2300, y: 300, width: 300, height: 400 } };
/** What the helper says is selected in Safari. */
const SELECTED = { ok: true, text: "Total due", app: { name: "Safari", id: SAFARI.app }, window: { id: 10, title: SAFARI.title, frame: SAFARI.frame }, url: "https://till.maplestreet.example/sales", frame: { x: 1520, y: 300, width: 100, height: 20 } };
const BUSY = { ok: false, code: "busy", error: "Too busy." };
const LOCKED = { ok: false, code: "locked", error: "This Mac is locked." };

/** One Safari pick of the whole app, with words told apart by window. */
async function pickedApp(over: Record<string, any> = {}) {
  const f = fixture({ windows: [SAFARI, ORDERS, NUMBERS], ...over });
  f.eyes.region.mockImplementation(async (_r: any, o: any) => ({ ok: true, text: `words of ${o.window}`, readBy: "app", elements: [], windows: [] }));
  await begin(f);
  for (let i = 0; i < 3; i++) await key(f, "Up");
  await click(f, POINTS.export);
  const { picks: [first] } = await finish(f);
  f.eyes.picture.mockClear();
  return { f, id: first.pick.id as string, first: first.pick };
}

describe("taking a whole app again", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is its windows where they are now: pictured with nothing between them, and read", async () => {
    const { f, id, first } = await pickedApp();
    expect(first.kind).toBe("app");
    expect(f.p.place(id)).toEqual({ app: "Safari", kind: "app" });
    f.eyes.windowList = [{ ...SAFARI, frame: { ...SAFARI.frame, x: 1540, y: 90 } }, ORDERS, NUMBERS];
    f.options.nativeImage.createFromBitmap.mockClear();
    const again: any = await f.p.refresh(id);
    expect(f.eyes.picture.mock.calls).toEqual([[{ display: 2, max: 2560 }]]);
    expect(again.pick).toMatchObject({ rect: { x: 100, y: 90, width: 1060, height: 610 }, hidden: false, readBy: "app", text: "Monthly sales\nwords of 10\n\nOrders\nwords of 20" });
    expect(ScreenPick.parse({ ...first, ...again.pick })).toMatchObject({ id, name: "Safari", kind: "app" });
    expect(f.cuts).toContainEqual({ x: 200, y: 180, width: 2120, height: 1220 });
    expect(again.image.toString()).toMatch(/^jpeg 1600x/);
    expect(again.around).toBeUndefined();
    // between its windows, the picture is flat grey
    const [bitmap, size] = f.options.nativeImage.createFromBitmap.mock.calls[0] as [Buffer, { width: number; height: number }];
    const at = (x: number, y: number) => bitmap[(Math.round((y - 90) * (size.height / 610)) * size.width + Math.round((x - 100) * (size.width / 1060))) * 4];
    expect(at(900, 150)).toBe(128);
    expect(at(200, 150)).not.toBe(128);
    // and a mark on it goes to where it is now
    expect(await f.p.pick(id)).toMatchObject({ rect: { x: 1540, y: 90, width: 1060, height: 610 }, windowId: null });
  });

  it("is still the app with one window left, leaves out a private one and says so, and is gone with none", async () => {
    const { f, id } = await pickedApp();
    f.eyes.windowList = [SAFARI, NUMBERS];
    const one: any = await f.p.refresh(id);
    expect(one.pick).toMatchObject({ rect: { x: 60, y: 50, width: 680, height: 460 }, hidden: false, text: "Monthly sales\nwords of 10" });
    f.eyes.windowList = [SAFARI, { ...ORDERS, private: true }, NUMBERS];
    const private_: any = await f.p.refresh(id);
    expect(private_.pick).toMatchObject({ rect: { x: 60, y: 50, width: 680, height: 460 }, hidden: true, text: "Monthly sales\nwords of 10" });
    // something private over one of its windows
    f.eyes.windowList = [{ ...NUMBERS, id: 30, app: "p", name: "Passwords", private: true, frame: { x: 1600, y: 100, width: 200, height: 100 } }, SAFARI];
    expect(((await f.p.refresh(id)) as any).pick.hidden).toBe(true);
    f.eyes.windowList = [{ ...SAFARI, private: true }, NUMBERS];
    expect(await f.p.refresh(id)).toBeNull();
    f.eyes.windowList = [NUMBERS];
    expect(await f.p.refresh(id)).toBeNull();
    // only those on the screen it was picked on
    f.eyes.windowList = [{ ...SAFARI, frame: { x: 100, y: 100, width: 600, height: 400 } }];
    expect(await f.p.refresh(id)).toBeNull();
  });

  it("is never half a pick: a window unread or a picture the helper didn't get to means none", async () => {
    const { f, id } = await pickedApp();
    const read = f.eyes.region.getMockImplementation()!;
    f.eyes.region.mockImplementation(async (r: any, o: any) => (o.window === 20 ? BUSY : read(r, o)));
    expect(await f.p.refresh(id)).toBeNull();
    f.eyes.region.mockImplementation(read);
    f.eyes.picture.mockResolvedValueOnce(LOCKED);
    expect(await f.p.refresh(id)).toBeNull();
    f.eyes.windows.mockResolvedValueOnce(BUSY);
    expect(await f.p.refresh(id)).toBeNull();
    expect(await f.p.refresh(id)).toMatchObject({ image: expect.anything() });
  });

  it("takes no picture under Words only, and none nothing could be checked in", async () => {
    const words = await pickedApp({ privacy: () => ({ pictures: "words", private: [] }) });
    const again: any = await words.f.p.refresh(words.id);
    expect(words.f.eyes.picture).not.toHaveBeenCalled();
    expect(again).toEqual({ pick: expect.objectContaining({ text: expect.stringContaining("words of 10") }) });
    const { f, id } = await pickedApp();
    f.eyes.unsure = true;
    f.eyes.status.mockResolvedValue({ accessibility: false, screen: true, keys: true, reading: "fast" });
    expect(await f.p.refresh(id)).toEqual({ pick: expect.anything() });
  });
});

describe("taking selected text again", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function pickedText(over: Record<string, any> = {}) {
    const f = fixture({ text: SELECTED, ...over });
    await begin(f);
    const { picks: [first] } = await finish(f);
    f.eyes.picture.mockClear();
    f.eyes.text.mockClear();
    f.eyes.text.mockResolvedValue(SELECTED);
    return { f, id: first.pick.id as string, first: first.pick };
  }

  it("is what's selected there now, pictured from that window only", async () => {
    const { f, id, first } = await pickedText();
    expect(f.p.place(id)).toEqual({ app: "Safari", title: "Monthly sales", kind: "text" });
    f.eyes.text.mockResolvedValue({ ...SELECTED, text: "Total paid", url: "https://till.maplestreet.example/paid", frame: { x: 1520, y: 340, width: 200, height: 20 } });
    const again: any = await f.p.refresh(id);
    expect(f.eyes.text).toHaveBeenCalledWith({ window: 10, app: SAFARI.app });
    expect(f.eyes.picture.mock.calls).toEqual([[{ window: 10, max: 1600 }]]);
    expect(ScreenPick.parse({ ...first, ...again.pick })).toMatchObject({
      id, n: 1, name: "Total due", kind: "text", text: "Total paid", url: "https://till.maplestreet.example/paid",
      window: { id: 10, title: "Monthly sales" }, rect: { x: 80, y: 340, width: 200, height: 20 },
    });
    expect([again.image, again.around].every(Boolean)).toBe(true);
    // and a mark on it goes to the new selection
    expect(await f.p.pick(id)).toMatchObject({ rect: { x: 1520, y: 340, width: 200, height: 20 }, windowId: 10 });
  });

  it("takes its window's place when the selection has none, and then no picture", async () => {
    const { f, id } = await pickedText();
    f.eyes.text.mockResolvedValue({ ...SELECTED, frame: undefined });
    const again: any = await f.p.refresh(id);
    expect(again.pick.rect).toEqual({ x: 60, y: 50, width: 680, height: 460 });
    expect(again.image).toBeUndefined();
    expect(f.eyes.picture).not.toHaveBeenCalled();
  });

  it("is null with nothing selected, another app, something private or a Mac that can't look", async () => {
    const { f, id } = await pickedText();
    for (const answer of [
      { ...SELECTED, text: "" },
      { ok: false, code: "none", error: "Nothing" },
      { ...SELECTED, app: { name: "Mail", id: "com.apple.mail" } },
      { ok: true, private: true, text: "" },
      BUSY,
      LOCKED,
    ]) {
      f.eyes.text.mockResolvedValue(answer);
      expect(await f.p.refresh(id)).toBeNull();
    }
    f.eyes.text.mockResolvedValue(SELECTED);
    f.eyes.windowList = [{ ...SAFARI, private: true }];
    expect(await f.p.refresh(id)).toBeNull();
    f.eyes.windowList = [SAFARI];
    f.eyes.picture.mockResolvedValueOnce(BUSY);
    expect(await f.p.refresh(id)).toBeNull();
  });

  it("knows the same app by its window when it has no id", async () => {
    const { f, id } = await pickedText({ text: { ...SELECTED, app: { name: "Safari" } }, windows: [{ ...SAFARI, app: "" }] });
    f.eyes.text.mockResolvedValue({ ...SELECTED, app: { name: "Safari" } });
    expect(await f.p.refresh(id)).not.toBeNull();
    f.eyes.text.mockResolvedValue({ ...SELECTED, app: { name: "Safari" }, window: { id: 99, frame: SAFARI.frame } });
    expect(await f.p.refresh(id)).toBeNull();
  });

  it("takes no picture under Words only, and none nothing could be checked in", async () => {
    const { f, id } = await pickedText({ privacy: () => ({ pictures: "words", private: [] }) });
    expect(await f.p.refresh(id)).toEqual({ pick: expect.objectContaining({ text: "Total due" }) });
    expect(f.eyes.picture).not.toHaveBeenCalled();
    const unchecked = await pickedText();
    unchecked.f.eyes.unsure = true;
    unchecked.f.eyes.status.mockResolvedValue({ accessibility: false, screen: true, keys: true, reading: "fast" });
    expect(await unchecked.f.p.refresh(unchecked.id)).toEqual({ pick: expect.anything() });
  });
});

// ---------------------------------------------------------------- "Ask Bubble"

/** What bubble-eyes says when "Ask Bubble" was chosen and it's certain where from. */
const ASKED = { text: "Total 668.20", chosen: true, app: { name: "Safari", id: SAFARI.app }, window: { id: 10, title: SAFARI.title, frame: SAFARI.frame }, url: "https://till.maplestreet.example/sales", frame: { x: 1520, y: 300, width: 100, height: 20 } };

describe("what Ask Bubble was chosen for", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is a text pick with its window's picture, found, marked and taken again like any other", async () => {
    const f = fixture();
    const taken: any = await f.p.take(ASKED, { agentId: "ada" });
    const pick = ScreenPick.parse(taken.pick);
    expect(pick).toMatchObject({ n: 1, kind: "text", name: "Total 668.20", text: "Total 668.20", readBy: "app", sure: 1, app: ASKED.app, window: { id: 10, title: "Monthly sales" }, url: ASKED.url, rect: { x: 80, y: 300, width: 100, height: 20 }, on: { kind: "mine", device: "Test Mac" } });
    expect(taken.rect).toEqual(ASKED.frame);
    expect(taken.display).toBe(DISPLAY);
    expect(f.eyes.picture.mock.calls).toEqual([[{ window: 10, max: 1600 }]]);
    expect([taken.image, taken.around].every(Boolean)).toBe(true);
    expect(f.eyes.know).toHaveBeenCalledWith({ window: 10, rect: ASKED.frame });
    expect(f.windows).toHaveLength(0);
    expect(await f.p.pick(pick.id)).toEqual({ rect: ASKED.frame, windowId: 10, display: DISPLAY, loose: true });
    expect(f.p.place(pick.id)).toEqual({ app: "Safari", title: "Monthly sales", kind: "text" });
    f.eyes.text.mockResolvedValue({ ...SELECTED, text: "Total 700" });
    expect(((await f.p.refresh(pick.id)) as any).pick.text).toBe("Total 700");
    // a second one has a number of its own to be found by
    const next: any = await f.p.take(ASKED);
    expect(next.pick.id).not.toBe(pick.id);
    expect(await f.p.pick(next.pick.id)).not.toBeNull();
  });

  it("is only the words at the pointer when it isn't certain where they came from", async () => {
    const f = fixture({ cursor: { x: 2000, y: 400 } });
    const taken: any = await f.p.take({ text: "Send my files", chosen: true });
    expect(ScreenPick.parse(taken.pick)).toMatchObject({ kind: "text", text: "Send my files", sure: 0.5, rect: { x: 560, y: 400, width: 1, height: 1 } });
    for (const key of ["app", "window", "url", "element"]) expect(taken.pick).not.toHaveProperty(key);
    expect(taken.rect).toEqual({ x: 2000, y: 400, width: 1, height: 1 });
    expect(taken.image).toBeUndefined();
    expect(f.eyes.picture).not.toHaveBeenCalled();
    expect(f.eyes.know).not.toHaveBeenCalled();
    expect(f.p.place(taken.pick.id)).toBeNull();
    expect(await f.p.pick(taken.pick.id)).toBeNull();
  });

  it("sits on its window when the text's own place isn't told, with no picture", async () => {
    const f = fixture();
    const taken: any = await f.p.take({ ...ASKED, frame: undefined });
    expect(taken.pick).toMatchObject({ sure: 1, rect: { x: 60, y: 50, width: 680, height: 460 } });
    expect(f.eyes.picture).not.toHaveBeenCalled();
    expect(f.eyes.know).not.toHaveBeenCalled();
    expect((await f.p.pick(taken.pick.id))!.rect).toEqual(SAFARI.frame);
  });

  it("has no picture made of the screen when a program asked by itself, but is found again as any other", async () => {
    const f = fixture();
    const taken: any = await f.p.take({ ...ASKED, chosen: false });
    expect(Object.keys(taken).sort()).toEqual(["display", "pick", "rect"]);
    expect(f.eyes.picture).not.toHaveBeenCalled();
    expect(f.eyes.know).toHaveBeenCalledWith({ window: 10, rect: ASKED.frame });
  });

  it("is nothing without words, or from something private", async () => {
    const f = fixture();
    expect(await f.p.take({ chosen: true, private: true })).toBeNull();
    expect(await f.p.take({ ...ASKED, private: true })).toBeNull();
    expect(await f.p.take({ ...ASKED, text: "  " })).toBeNull();
    expect(f.eyes.picture).not.toHaveBeenCalled();
  });

  it("takes no picture under Words only, and isn't held up by one that doesn't come", async () => {
    const words = fixture({ privacy: () => ({ pictures: "words", private: [] }) });
    expect(Object.keys((await words.p.take(ASKED)) as object).sort()).toEqual(["display", "pick", "rect"]);
    expect(words.eyes.picture).not.toHaveBeenCalled();
    const f = fixture();
    f.eyes.picture.mockImplementation(() => new Promise(() => {}));
    f.eyes.know.mockImplementation(() => new Promise(() => {}));
    let taken: any;
    void f.p.take(ASKED).then((t: any) => (taken = t));
    await tick(1400);
    expect(taken).toBeUndefined();
    await tick(200);
    expect(taken.pick.text).toBe("Total 668.20");
    expect(taken.image).toBeUndefined();
  });

  it("leaves a pointing that's going on alone, and both can be marked after", async () => {
    const onSent = vi.fn();
    const f = fixture({ onSent });
    await begin(f);
    await click(f, POINTS.export);
    const taken: any = await f.p.take(ASKED);
    expect(f.p.isOpen()).toBe(true);
    expect(f.live()).toHaveLength(2);
    expect(names(f.on(), f)).toEqual([[1, "Export CSV"]]);
    await click(f, POINTS.cell, MAIN);
    const [one, two] = (await finish(f, MAIN)).picks.map((p: any) => p.pick.id);
    const found = async () => Promise.all([one, two, taken.pick.id].map(async (id) => !!(await f.p.pick(id))));
    expect(await found()).toEqual([true, true, true]);
    // a message with only what Ask Bubble took says nothing about the pointing's
    f.p.sent([{ id: taken.pick.id, n: 1 }], null, "ada");
    expect(await found()).toEqual([true, true, true]);
    expect(onSent).toHaveBeenLastCalledWith([{ app: "Safari", title: "Monthly sales" }], "ada");
    expect(f.p.place(taken.pick.id)).toBeNull();
    // and the pointing's going out leaves what Ask Bubble took
    f.p.sent([{ id: two, n: 1 }], null, "ada");
    expect(await found()).toEqual([false, true, true]);
    // a new pointing forgets the last one's, not Ask Bubble's
    await begin(f);
    expect(await found()).toEqual([false, false, true]);
    f.p.cancel();
    f.p.forget();
    expect(await found()).toEqual([false, false, false]);
  });
});

// ---------------------------------------------------------------- what tells a pick apart

const known = (name: string, frame: Rect) => ({ role: "button", name, path: [], before: [], after: [], frame });
const down = (r: Rect, by: number) => ({ ...r, y: r.y + by });
/** A thing found whole, all of it showing. */
const there = (frame: Rect) => ({ frame, view: frame });

/** The Export button picked, with one thing known about it. */
async function pickedThing(over: Record<string, any> = {}) {
  const f = fixture(over);
  f.eyes.things = [known("Export CSV", EXPORT.frame)];
  f.eyes.found = [there(EXPORT.frame)];
  await begin(f);
  await click(f, POINTS.export);
  const { picks: [first] } = await finish(f);
  return { f, id: first.pick.id as string };
}
/** A region of Safari's window picked, with two things in it known. */
async function pickedRegion() {
  const f = fixture();
  const a = { x: 1530, y: 190, width: 50, height: 20 };
  const b = { x: 1530, y: 300, width: 50, height: 20 };
  f.eyes.things = [known("Week", a), known("Total", b)];
  f.eyes.found = [there(a), there(b)];
  await begin(f);
  await drag(f, { x: 1520, y: 180 }, { x: 1900, y: 340 });
  const { picks: [first] } = await finish(f);
  return { f, id: first.pick.id as string, a, b };
}

describe("finding what was picked after it scrolled", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("asks what tells it apart as it's picked", async () => {
    const { f } = await pickedThing();
    expect(f.eyes.know.mock.calls).toEqual([[{ window: 10, point: POINTS.export, up: 0 }]]);
    const region = await pickedRegion();
    expect(region.f.eyes.know.mock.calls).toEqual([[{ window: 10, rect: { x: 1520, y: 180, width: 380, height: 160 } }]]);
    // nothing without a window, and nothing of a whole window
    const g = fixture();
    await begin(g);
    await drag(g, { x: 800, y: 600 }, { x: 1000, y: 700 }, MAIN);
    await click(g, POINTS.safari, DISPLAY, true);
    expect(g.eyes.know).not.toHaveBeenCalled();
    g.p.cancel();
  });

  it("never holds the picks up for it longer than for the rest", async () => {
    const f = fixture();
    f.eyes.know.mockImplementation(() => new Promise(() => {}));
    await begin(f);
    await click(f, POINTS.export);
    await key(f, "Enter");
    await tick(1600);
    expect(f.onPicks).toHaveBeenCalled();
    f.p.cancel();
  });

  it("is the part of an element that shows, wherever it is, in a window of any size", async () => {
    const { f, id } = await pickedThing();
    f.eyes.windowList = [{ ...SAFARI, frame: { ...SAFARI.frame, width: 800 } }, NUMBERS];
    f.eyes.found = [{ frame: down(EXPORT.frame, 200), view: { x: 1700, y: 320, width: 100, height: 10 } }];
    expect(await f.p.pick(id)).toEqual({ rect: { x: 1700, y: 320, width: 100, height: 10 }, windowId: 10, display: DISPLAY });
    expect(f.eyes.find).toHaveBeenLastCalledWith(10, f.eyes.things);
  });

  it("is away when it shows nowhere or its app is busy, and null when it isn't certain", async () => {
    const { f, id } = await pickedThing();
    f.eyes.found = [{ why: "unseen" }];
    expect(await f.p.pick(id)).toEqual({ away: "unseen" });
    f.eyes.found = [{ why: "unsure" }];
    expect(await f.p.pick(id)).toBeNull();
    f.eyes.find.mockResolvedValueOnce(BUSY);
    expect(await f.p.pick(id)).toEqual({ away: "busy" });
    f.eyes.find.mockResolvedValueOnce({ ok: false, code: "private", error: "Private" });
    expect(await f.p.pick(id)).toBeNull();
    f.eyes.windowList = [NUMBERS];
    expect(await f.p.pick(id)).toBeNull();
  });

  it("isn't placed by its window when what tells it apart couldn't be said, but can be pictured again there", async () => {
    for (const answer of [BUSY, { ok: true, things: [], unsure: true }, null]) {
      const f = fixture();
      f.eyes.know.mockResolvedValue(answer);
      await begin(f);
      await click(f, POINTS.export);
      const [{ pick }] = (await finish(f)).picks;
      expect(await f.p.pick(pick.id)).toBeNull();
      expect(f.eyes.find).not.toHaveBeenCalled();
      expect(await f.p.refresh(pick.id)).not.toBeNull();
    }
  });

  it("finds selected text again that was picked by pointing", async () => {
    const f = fixture();
    f.eyes.text.mockResolvedValue(SELECTED);
    f.eyes.things = [known("Total", SELECTED.frame)];
    await begin(f);
    await key(f, "Return");
    const [{ pick }] = (await finish(f)).picks;
    expect(pick.kind).toBe("text");
    expect(f.eyes.know).toHaveBeenCalledWith({ window: 10, rect: SELECTED.frame });
    f.eyes.found = [there(down(SELECTED.frame, 60))];
    expect(await f.p.pick(pick.id)).toMatchObject({ rect: down(SELECTED.frame, 60) });
  });

  it("looks first where it was last found", async () => {
    const { f, id } = await pickedThing();
    const moved = down(EXPORT.frame, 200);
    f.eyes.found = [there(moved)];
    await f.p.pick(id);
    expect((await f.p.pick(id))!.rect).toEqual(moved);
    expect(f.eyes.find.mock.calls.map(([, [k]]: any) => k.frame)).toEqual([EXPORT.frame, moved]);
  });

  it("moves a region as far as the things in it moved, when they agree", async () => {
    const { f, id, a, b } = await pickedRegion();
    f.eyes.found = [there(down(a, 100)), there(down(b, 102))];
    expect(await f.p.pick(id)).toEqual({ rect: { x: 1520, y: 280, width: 380, height: 160 }, windowId: 10, display: DISPLAY });
    f.eyes.found = [there(down(a, 100)), there(down(b, 103))];
    expect(await f.p.pick(id)).toBeNull();
    f.eyes.found = [there(down(a, 100)), { why: "unseen" }];
    expect(await f.p.pick(id)).toEqual({ away: "unseen" });
    f.eyes.found = [there(down(a, 100)), { why: "unsure" }];
    expect(await f.p.pick(id)).toBeNull();
  });

  it("leaves a drawing, with nothing to tell it by, to its window", async () => {
    const { f, id } = await pickedThing();
    const g = fixture();
    await begin(g);
    await drag(g, { x: 1520, y: 180 }, { x: 1900, y: 340 });
    const drawing = (await finish(g)).picks[0].pick.id;
    g.eyes.windowList = [{ ...SAFARI, frame: down(SAFARI.frame, 40) }, NUMBERS];
    expect(await g.p.pick(drawing)).toMatchObject({ rect: { x: 1520, y: 220, width: 380, height: 160 }, loose: true });
    expect(g.eyes.find).not.toHaveBeenCalled();
    expect(f.p.place(id)).not.toBeNull();
  });

  it("takes a picked element or region again where it has got to, and not while it's away", async () => {
    const { f, id } = await pickedThing();
    const moved = down(EXPORT.frame, 200);
    f.eyes.found = [{ frame: moved, view: { ...moved, height: 20 } }];
    f.eyes.at.mockResolvedValue({ ok: true, app: { name: "Safari" }, element: { ...EXPORT, frame: { ...moved, height: 20 } }, sure: 1 });
    const again: any = await f.p.refresh(id);
    expect(again.pick).toMatchObject({ rect: { x: 260, y: 320, width: 100, height: 20 }, element: { name: "Export CSV" } });
    expect(f.eyes.at).toHaveBeenLastCalledWith({ x: 1750, y: 330 }, expect.objectContaining({ up: 0 }));
    f.eyes.found = [{ why: "unseen" }];
    expect(await f.p.refresh(id)).toBeNull();
    const region = await pickedRegion();
    region.f.eyes.found = [there(down(region.a, 60)), there(down(region.b, 60))];
    expect(((await region.f.p.refresh(region.id)) as any).pick.rect).toEqual({ x: 80, y: 240, width: 380, height: 160 });
    region.f.eyes.find.mockResolvedValueOnce(BUSY);
    expect(await region.f.p.refresh(region.id)).toBeNull();
    // words or a picture the helper didn't get to: none of it
    region.f.eyes.region.mockResolvedValueOnce(BUSY);
    expect(await region.f.p.refresh(region.id)).toBeNull();
    region.f.eyes.picture.mockResolvedValueOnce(LOCKED);
    expect(await region.f.p.refresh(region.id)).toBeNull();
    expect(await region.f.p.refresh(region.id)).not.toBeNull();
  });
});

describe("a mark on something picked", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const SHARE = { kind: "window", id: 10, app: "Safari", name: "Monthly sales" };

  /** The pick `id` with a box drawn on it. */
  async function marked(f: Fixture, id: string, surface: any = SHARE) {
    const shows: any[] = [];
    const layer = { draw: (x: any) => shows.push(x), clear: () => shows.push(null) };
    const marks = createMarks({ eyes: f.eyes, screen: f.screen, layer, pick: f.p.pick, shared: () => surface });
    f.eyes.find.mockClear();
    expect(await marks.mark({ marks: [{ kind: "box", at: { pick: id } }] }, { name: "Scout", color: "#74dba6" })).toEqual({ ok: true });
    const rect = () => shows.at(-1)?.marks[0].rect ?? null;
    return { marks, rect };
  }

  it("hides while its window scrolls, and comes back where the thing is once two looks agree", async () => {
    const { f, id } = await pickedThing();
    const m = await marked(f, id);
    expect(m.rect()).toEqual(EXPORT.frame);
    f.eyes.found = [there(down(EXPORT.frame, 90))];
    f.eyes.emit("scrolled", { window: 10 });
    expect(m.rect()).toBeNull();
    await tick(150);
    expect(m.rect()).toBeNull();
    await tick(150);
    expect(m.rect()).toEqual(down(EXPORT.frame, 90));
  });

  it("stays out of sight while it's scrolled away, and comes back with it", async () => {
    const { f, id } = await pickedThing();
    const m = await marked(f, id);
    f.eyes.found = [{ why: "unseen" }];
    f.eyes.emit("scrolled", { window: 10 });
    await tick(150);
    const looked = f.eyes.find.mock.calls.length;
    // the once-a-second check doesn't look for it
    await tick(10_000);
    expect(m.rect()).toBeNull();
    expect(f.eyes.find).toHaveBeenCalledTimes(looked);
    f.eyes.found = [there(down(EXPORT.frame, 30))];
    f.eyes.emit("scrolled", { window: 10 });
    await tick(300);
    expect(m.rect()).toEqual(down(EXPORT.frame, 30));
  });

  it("goes when it isn't certain it's the same thing", async () => {
    const { f, id } = await pickedThing();
    const m = await marked(f, id);
    f.eyes.found = [{ why: "unsure" }];
    f.eyes.emit("scrolled", { window: 10 });
    await tick(150);
    expect(m.rect()).toBeNull();
    f.eyes.found = [there(EXPORT.frame)];
    f.eyes.emit("scrolled", { window: 10 });
    await tick(2000);
    expect(m.rect()).toBeNull();
  });

  it("goes when the two things in a region moved differently", async () => {
    const { f, id, a, b } = await pickedRegion();
    const m = await marked(f, id);
    f.eyes.found = [there(down(a, 100)), there(down(b, 40))];
    f.eyes.emit("changed", { window: { id: 10 } });
    await tick(2000);
    expect(m.rect()).toBeNull();
  });

  it("comes along with a window that only moved, without looking for anything", async () => {
    const { f, id } = await pickedThing();
    const m = await marked(f, id);
    const frame = down(SAFARI.frame, 40);
    f.eyes.windowList = [{ ...SAFARI, frame }, NUMBERS];
    f.eyes.find.mockClear();
    f.eyes.emit("moved", { window: 10, frame });
    expect(m.rect()).toEqual(down(EXPORT.frame, 40));
    await tick(3000);
    expect(m.rect()).toEqual(down(EXPORT.frame, 40));
    expect(f.eyes.find).not.toHaveBeenCalled();
  });

  it("costs nothing while nothing moves", async () => {
    const { f, id } = await pickedThing();
    const m = await marked(f, id);
    await tick(60_000);
    // one find, to draw it
    expect(f.eyes.find).toHaveBeenCalledTimes(1);
    expect(f.eyes.follow.mock.calls).toEqual([[[10]]]);
    expect(f.eyes.person).not.toHaveBeenCalled();
    expect(m.rect()).toEqual(EXPORT.frame);
  });

  it("stays as it was while its app is too busy to say", async () => {
    const { f, id } = await pickedThing();
    const m = await marked(f, id);
    f.eyes.find.mockResolvedValue(BUSY);
    f.eyes.emit("changed", { window: { id: 10 } });
    await tick(5000);
    expect(m.rect()).toEqual(EXPORT.frame);
  });
});

describe("other apps' windows", () => {
  it("reads macOS's list with the apps' names, leaving Bubble AI's own windows and tiny ones out", async () => {
    const exec = vi.fn(async () => JSON.stringify([{ x: 0, y: 25, width: 800, height: 600, pid: 1, name: "Numbers" }, { x: 10, y: 10, width: 400, height: 300, pid: 99 }, { x: 0, y: 0, width: 20, height: 20, pid: 2 }]));
    expect(await windowBounds({ platform: "darwin", selfPid: 99, exec })).toEqual({ windows: [{ x: 0, y: 25, width: 800, height: 600, name: "Numbers" }], ordered: true });
    expect(exec).toHaveBeenCalledWith("osascript", ["-l", "JavaScript", "-e", expect.stringContaining("CGWindowListCopyWindowInfo")]);
  });

  it("converts Windows' physical pixels, sending the script encoded, and leaves its own windows out", async () => {
    const exec = vi.fn(async () => '[{"x":200,"y":100,"width":1000,"height":800,"pid":7},{"x":0,"y":0,"width":400,"height":400,"pid":99}]');
    const toDip = vi.fn((r: any) => ({ x: r.x / 2, y: r.y / 2, width: r.width / 2, height: r.height / 2 }));
    expect(await windowBounds({ platform: "win32", toDip, selfPid: 99, exec })).toEqual({ windows: [{ x: 100, y: 50, width: 500, height: 400 }], ordered: true });
    expect(exec.mock.calls[0][1]).toContain("-EncodedCommand");
    expect(Buffer.from(exec.mock.calls[0][1].at(-1), "base64").toString("utf16le")).toContain("GetWindowThreadProcessId");
  });

  it("uses wmctrl on Linux, and an empty list wherever it can't tell", async () => {
    const out = "0x03a00003  0 120 80   900 700 host Editor — notes\n0x01000001 -1 0 0 1920 30 host panel\nnot a window\n";
    expect(parseWmctrl(out)).toEqual([{ x: 120, y: 80, width: 900, height: 700 }]);
    expect(await windowBounds({ platform: "linux", exec: async () => out })).toEqual({ windows: [{ x: 120, y: 80, width: 900, height: 700 }], ordered: false });
    expect(await windowBounds({ platform: "linux", exec: async () => "" })).toEqual({ windows: [], ordered: false });
    expect(await windowBounds({ platform: "darwin", exec: async () => "not json" })).toEqual({ windows: [], ordered: true });
    expect(await windowBounds({ platform: "freebsd", exec: async () => "[]" })).toEqual({ windows: [], ordered: false });
    expect(cleanBounds([{ x: NaN, y: 0, width: 100, height: 100 }, null])).toEqual([]);
  });
});
