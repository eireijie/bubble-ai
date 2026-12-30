// What teach.cjs's and the bar's tests stand on: the real bridge to bubble-eyes over a made-up helper, the
// real privacy list and signs, and stand-ins for Electron, the picker, the microphone and the listening
// helper. Nothing here looks at this computer's screen or microphone.
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { vi } from "vitest";

const require = createRequire(import.meta.url);
const { createTeach } = require("../src/teach.cjs");
const { createTeachBar } = require("../src/teach-bar.cjs");
const { createEyes } = require("../src/eyes.cjs");
const { createCompanion } = require("../src/companion.cjs");
const { createPrivacy } = require("../src/privacy.cjs");
const { isPage, mainFrameUrl } = require("../src/trust.cjs");

export type Rect = { x: number; y: number; width: number; height: number };
export const AREA: Rect = { x: 0, y: 28, width: 1440, height: 872 };
export const SECOND: Rect = { x: 1440, y: 25, width: 1920, height: 1055 };

/** team LIVE's work-windows.cjs, as much of it as the bar uses. */
export const windowsStandIn = {
  ABOVE_POINTING: ["screen-saver", 1],
  LEVELS: { bar: ["status", 0] },
  PANEL: { type: "panel" },
  createWindow(BrowserWindow: any, preload: string, options: object) {
    const win = new BrowserWindow({ frame: false, transparent: true, show: false, ...options, webPreferences: { preload, contextIsolation: true, sandbox: true } });
    win.setMenu?.(null);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e: any) => e.preventDefault());
    return win;
  },
  float(win: any, level: [string, number]) {
    win.setAlwaysOnTop(true, ...level);
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  },
  destroy: (win: any) => { if (win && !win.isDestroyed()) win.destroy(); },
  sentBy: (e: any, win: any, file: string) => !!win && isPage(mainFrameUrl(e, win) ?? "", file),
};

export function fakeWindows(o: { broken?: () => boolean } = {}) {
  const made: any[] = [];
  class Win extends EventEmitter {
    dead = false;
    bounds: Rect;
    webContents = Object.assign(new EventEmitter(), { mainFrame: { url: "" }, send: vi.fn(), setWindowOpenHandler: vi.fn(), isDestroyed: () => this.dead });
    setMenu = vi.fn(); setAlwaysOnTop = vi.fn(); setVisibleOnAllWorkspaces = vi.fn(); setIgnoreMouseEvents = vi.fn(); setFocusable = vi.fn(); focus = vi.fn(); blur = vi.fn(); showInactive = vi.fn();
    loadFile = vi.fn(async (file: string) => {
      if (o.broken?.()) throw new Error("couldn't load");
      this.webContents.mainFrame.url = pathToFileURL(file).href;
    });
    constructor(public options: any) {
      super();
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      made.push(this);
    }
    setBounds(b: Rect) { this.bounds = b; }
    /** macOS hid the app, and this with it */
    hidden = false;
    isVisible() { return !this.dead && !this.hidden; }
    isDestroyed() { return this.dead; }
    destroy() { if (this.dead) return; this.dead = true; this.emit("closed"); }
  }
  return { Win, made, last: () => made.at(-1)! as InstanceType<typeof Win> };
}

export function fakeIpc() {
  const handlers = new Map<string, (...a: any[]) => any>();
  const ipc = Object.assign(new EventEmitter(), { handle: (name: string, fn: any) => void handlers.set(name, fn) });
  return { ipc, handlers };
}

export function fakeScreen() {
  const displays = [{ id: 1, workArea: AREA, bounds: { x: 0, y: 0, width: 1440, height: 900 } }, { id: 2, workArea: SECOND, bounds: { x: 1440, y: 0, width: 1920, height: 1080 } }];
  const cursor = { x: 700, y: 60 };
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: () => displays,
    getPrimaryDisplay: () => displays[0],
    getDisplayMatching: (r: Rect) => (r.x >= 1440 ? displays[1] : displays[0]),
    getDisplayNearestPoint: (p: { x: number }) => (p.x >= 1440 ? displays[1] : displays[0]),
    getCursorScreenPoint: () => ({ ...cursor }),
  });
  return { screen, cursor, displays };
}

/** The helper's process: answers what's asked, and says what the test tells it to. */
class Helper extends EventEmitter {
  heard: any[] = [];
  held: any[] = [];
  stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  stderr = new EventEmitter();
  kill = vi.fn();
  stdin = Object.assign(new EventEmitter(), {
    end: vi.fn(),
    write: (line: string) => {
      const request = JSON.parse(line);
      this.heard.push(request);
      if (this.script.hold.has(request.op)) this.held.push(request);
      else queueMicrotask(() => this.answer(request));
      return true;
    },
  });
  constructor(readonly script: Script) { super(); }
  answer(request: any) {
    this.say({ ok: true, ...this.script.says[request.op]?.(request), id: request.id });
  }
  /** Answers what was held, oldest first. */
  release(op: string) {
    const at = this.held.findIndex((r) => r.op === op);
    if (at >= 0) this.answer(this.held.splice(at, 1)[0]);
  }
  say(message: object) { this.stdout.emit("data", Buffer.from(`${JSON.stringify(message)}\n`)); }
  event(event: string, more: object = {}) { this.say({ event, ...more }); }
  die() { this.emit("exit", 1); }
  ops() { return this.heard.map((r) => r.op); }
  count(op: string) { return this.heard.filter((r) => r.op === op).length; }
}
interface Script { hold: Set<string>; says: Record<string, (r: any) => object> }

/** Each picture carries its number, so a test can tell which one a step was given. */
export const pictureNumber = (bytes: Uint8Array) => Number(Buffer.from(bytes).toString().replace("picture ", ""));

/** The listening helper (bubble-listen): hears sound, says events. */
export class Ears extends EventEmitter {
  written: Buffer[] = [];
  stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  stderr = new EventEmitter();
  ended = false;
  stdin = Object.assign(new EventEmitter(), {
    write: vi.fn((data: Buffer, done: (e?: Error) => void) => { this.written.push(data); done(); return true; }),
    end: vi.fn(() => { this.ended = true; }),
  });
  kill = vi.fn();
  say(event: object) { this.stdout.emit("data", `${JSON.stringify(event)}\n`); }
}

export const WINDOW_CHOICE = { surface: { kind: "window", id: 7, app: "Safari", name: "Monthly sales" }, bundle: "com.apple.Safari", frame: { x: 200, y: 120, width: 900, height: 640 } };
export const DISPLAY_CHOICE = { surface: { kind: "display", id: "2", name: "This whole screen" }, bundle: null };

export interface Options {
  platform?: string;
  helper?: boolean;
  listen?: boolean;
  microphone?: string;
  choice?: any;
  config?: Record<string, any>;
  broken?: () => boolean;
  access?: { accessibility?: boolean; screen?: boolean };
}

export function setup(o: Options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "teach-"));
  const script: Script = {
    hold: new Set(),
    says: {
      status: () => ({ accessibility: true, screen: true, keys: true, reading: "fast", ...o.access }),
      record: () => ({ keys: true }),
      watch: () => ({}),
      person: () => ({ idle: 3, front: world.front }),
      windows: () => ({ windows: world.windows }),
      picture: () => ({ image: Buffer.from(`picture ${++pictures}`).toString("base64"), width: 1280, height: 800, scale: 1, rect: { x: 0, y: 0, width: 1280, height: 800 }, blanked: 0 }),
    },
  };
  let pictures = 0;
  /** what's on this Mac: the window in front, and the open ones */
  const frame = { x: 200, y: 120, width: 900, height: 640 };
  const world = {
    origin: "https://hub" as string | null,
    front: { app: "com.apple.Safari", pid: 4, window: 7 } as { app: string; pid: number; window?: number },
    windows: [{ id: 7, pid: 4, app: "com.apple.Safari", name: "Safari", title: "Monthly sales", frame, layer: 0, private: false }] as any[],
  };
  const helpers: Helper[] = [];
  const eyes = createEyes({
    helper: o.helper === false ? null : "/app/bubble-eyes",
    rules: () => privacy.rules(),
    spawn: () => { const h = new Helper(script); helpers.push(h); return h; },
  });
  const config = o.config ?? {};
  const privacy = createPrivacy({ config, save: () => {}, platform: "darwin", file: path.join(dir, "seen.log"), own: () => [42], hosts: () => [], chooseApps: async () => [] });
  const noted: any[] = [];
  const note = privacy.note;
  privacy.note = (e: any) => { noted.push(e); note(e); };
  const signals: boolean[] = [];
  const companion = createCompanion();
  companion.onChange((s: any) => signals.push(s.recording));

  const { ipc, handlers } = fakeIpc();
  const bars = fakeWindows({ broken: o.broken });
  const { screen, cursor } = fakeScreen();
  const powerMonitor = new EventEmitter();
  let visible = true;
  const main = {
    webContents: { send: vi.fn(), mainFrame: {}, isDestroyed: () => false },
    isVisible: () => visible,
    isDestroyed: () => false,
  };
  const page = {
    fromMain: (e: any) => e?.sender === main.webContents,
    window: () => main,
    show: vi.fn(() => { visible = true; }),
    hide: vi.fn(() => { visible = false; }),
  };
  let lost: (why?: string) => void = () => {};
  const brackets = { show: vi.fn(), hide: vi.fn(), pause: vi.fn(), raise: vi.fn(), onLost: vi.fn((fn: any) => { lost = fn; }) };
  let micStatus = o.microphone ?? "granted";
  const microphone = { status: vi.fn(() => micStatus), ask: vi.fn(async () => { micStatus = "granted"; }), openSettings: vi.fn() };
  const ears: Ears[] = [];
  const spawn = vi.fn(() => { const e = new Ears(); ears.push(e); return e; });
  const choose = vi.fn(async (_who: object): Promise<any> => ("choice" in o ? o.choice : WINDOW_CHOICE));
  const clicked = vi.fn(() => true);
  const askSettings = vi.fn();
  const changed = vi.fn();
  let shared = false;
  let closing = false;
  const unhide = vi.fn(() => true);
  const logs: string[] = [];

  const teach = createTeach({
    BrowserWindow: bars.Win, ipcMain: ipc, screen, preload: "/preload.cjs", platform: o.platform ?? "darwin", eyes, privacy, companion, powerMonitor,
    choose, clicked, origin: () => world.origin, sharing: () => shared, closing: () => closing, unhide, brackets, listenHelper: o.listen === false ? null : "/app/bubble-listen", microphone, page, askSettings,
    device: () => "Ada's Mac", spawn, log: (line: string) => logs.push(line), changed,
    createBar: (d: any) => createTeachBar({ ...d, windows: windowsStandIn }),
  });
  teach.ready();

  const from = (contents: any) => ({ sender: contents, senderFrame: contents.mainFrame });
  /** What the main window's page calls (through the preload). */
  const call = async (channel: string, ...args: unknown[]) => handlers.get(channel)!(from(main.webContents), ...args);
  const flush = async (ms = 0) => void (await vi.advanceTimersByTimeAsync(ms));
  const helper = () => helpers.at(-1)!;
  const bar = () => bars.last();
  /** The last thing the bar was told to show. */
  const shows = () => bar().webContents.send.mock.calls.filter((c: any) => c[0] === "teach-bar:state").at(-1)?.[1];
  const press = async (type: string, more: object = {}) => {
    ipc.emit("teach-bar:command", from(bar().webContents), { type, ...more });
    await flush();
  };
  const step = async (s: object, ms = 0) => {
    if (ms) await flush(ms);
    helper().event("step", { step: s });
    await flush();
  };
  const start = async (more: object = {}) => {
    const answer = call("teach:start", { agentId: "a1", agentName: "Scout", ...more });
    await flush();
    return answer;
  };
  const take = (whose?: unknown) => call("teach:take", whose);
  /** Everything sent to the main window's page. */
  const sent = () => main.webContents.send.mock.calls;
  return {
    teach, unhide, world, eyes, helpers, helper, privacy, config, noted, signals, companion, ipc, handlers, bars, bar, shows, press, step, start, take, sent, call, flush, from,
    screen, cursor, powerMonitor, page, main, brackets, lost: (why?: string) => lost(why), microphone, ears, spawn, choose, clicked, askSettings, changed, logs,
    share: (on: boolean) => { shared = on; }, setClosing: (on: boolean) => { closing = on; }, script, dir, visible: () => visible,
  };
}

/** A click on a button, as bubble-eyes tells it. `at` is from when recording began. */
export const click = (name: string, at: number, more: object = {}) => ({ kind: "click", at, on: { app: "Safari", window: "Monthly sales", role: "button", name }, ...more });
