// A made-up Mac app for the tests of work.cjs: the real windows (bar, question, signs, picker) on a stand-in
// BrowserWindow, and stand-ins for everything that would look at or touch a computer (bubble-hands, bubble-eyes,
// what an agent sees and marks, the Mac's own sound, codesign). Every app and window here is invented; nothing real is read.
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { vi } from "vitest";

const filename = fileURLToPath(new URL("../src/work.cjs", import.meta.url));
export const dir = path.dirname(filename);
export const page = (name: string) => pathToFileURL(`${dir}/${name}`).href;
export const ASK = page("work-ask.html"), BAR = page("work-bar.html"), PICKER = page("share-picker.html"), OUTLINE = page("work-outline.html"), BRACKETS = page("work-brackets.html");
export const HUB = "http://hub";

export const DISPLAY = { id: 1, label: "Built-in", bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 28, width: 1440, height: 860 } };

export const WINDOWS = () => [
  { id: 42, pid: 100, app: "com.apple.iWork.Numbers", name: "Numbers", path: "/Applications/Numbers.app", title: "Sales", frame: { x: 100, y: 100, width: 600, height: 400 }, layer: 0, private: false },
  { id: 7, pid: 101, app: "com.apple.mail", name: "Mail", path: "/Applications/Mail.app", title: "Inbox", frame: { x: 800, y: 300, width: 500, height: 400 }, layer: 0, private: false },
  { id: 13, pid: 102, app: "com.example.browser", name: "Browser", path: "/Applications/Browser.app", title: "", frame: { x: 0, y: 40, width: 900, height: 600 }, layer: 0, private: true },
  { id: 5, pid: 999, app: "ai.bubbleai.desktop", name: "Bubble AI", title: "Bubble AI", frame: { x: 0, y: 0, width: 800, height: 600 }, layer: 0, private: false },
  { id: 3, pid: 103, app: "com.apple.dock", name: "Dock", title: "Dock", frame: { x: 0, y: 860, width: 1440, height: 40 }, layer: 20, private: false },
];

export class Window extends EventEmitter {
  dead = false;
  focused = true;
  visible = false;
  bounds = { x: 0, y: 0, width: 1000, height: 700 };
  webContents: any;
  setAlwaysOnTop = vi.fn();
  setVisibleOnAllWorkspaces = vi.fn();
  setIgnoreMouseEvents = vi.fn();
  setMenu = vi.fn();
  moveAbove = vi.fn();
  focus = vi.fn();
  setBounds = vi.fn((b: any) => void (this.bounds = b));
  show = vi.fn(() => void (this.visible = true));
  showInactive = vi.fn(() => void (this.visible = true));
  hide = vi.fn(() => void (this.visible = false));
  loadURL = vi.fn(async (u: string) => void (this.webContents.mainFrame.url = u));
  loadFile = vi.fn(async (f: string, q?: any) => void (this.webContents.mainFrame.url = `${pathToFileURL(f).href}${q ? `?${new URLSearchParams(q.query)}` : ""}`));
  constructor(public options: any = {}, made?: Window[]) {
    super();
    if (options.width) this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width, height: options.height };
    this.webContents = Object.assign(new EventEmitter(), {
      mainFrame: { url: "" }, send: vi.fn(), setWindowOpenHandler: vi.fn(), isLoading: () => false,
      isDestroyed: () => this.dead, executeJavaScript: vi.fn(async () => 50),
    });
    made?.push(this);
  }
  isDestroyed() { return this.dead; }
  isFocused() { return this.focused; }
  isVisible() { return this.visible; }
  getBounds() { return this.bounds; }
  destroy() { if (this.dead) return; this.dead = true; this.emit("closed"); }
}

export const settle = async (times = 4) => { for (let i = 0; i < times; i++) await new Promise((r) => setImmediate(r)); };

export interface Options {
  helper?: string | null;
  focused?: boolean;
  platform?: string;
  windows?: any[];
  eyes?: Record<string, unknown> | null;
  private?: string[];
  pictures?: "send" | "words";
  config?: Record<string, any>;
  permissions?: { accessibility: boolean; screen: boolean };
  /** what the app does to come back after macOS hid it; false: it wasn't hidden */
  unhide?: () => boolean;
  /** a fake bubble-hands: then hands.cjs and what an agent sees and marks are the real ones */
  spawn?: () => unknown;
  /** fake bubble-sound and bubble-listen: then sound.cjs is the real one, on a macOS that has it */
  soundSpawn?: (...args: any[]) => unknown;
}

export function app(o: Options = {}) {
  const handlers = new Map<string, (...a: any[]) => any>();
  const ipc = Object.assign(new EventEmitter(), { handle: (name: string, fn: any) => void handlers.set(name, fn) });
  const windows: Window[] = [];
  class Made extends Window { constructor(options: any) { super(options, windows); this.focused = o.focused ?? true; } }
  const power = new EventEmitter();
  const screen = Object.assign(new EventEmitter(), {
    getPrimaryDisplay: () => DISPLAY, getDisplayMatching: () => DISPLAY, getDisplayNearestPoint: () => DISPLAY,
    getAllDisplays: () => [DISPLAY], getCursorScreenPoint: () => ({ x: 10, y: 10 }),
  });
  const dialog = { showMessageBox: vi.fn(async () => ({ response: 1 })) };
  const shell = { openExternal: vi.fn(async () => {}) };
  /** looking at the screen is what makes macOS ask for Screen Recording */
  const desktopCapturer = { getSources: vi.fn(async (_o: object) => []) };
  const electron = { BrowserWindow: Made, desktopCapturer, app: { getPreferredSystemLanguages: () => ["en-US"], getAppMetrics: () => [{ pid: 999 }] }, dialog, ipcMain: ipc, powerMonitor: power, screen, shell };

  // --- bubble-hands ------------------------------------------------------------------------------
  let given: any;
  let current: number | null = null;
  let ids = 0;
  let allowedApps: { id: string; name: string }[] = [];
  const hands = {
    available: () => o.helper !== null,
    status: vi.fn(async () => o.permissions ?? { accessibility: true, screen: true }),
    requestAccess: vi.fn(async () => true),
    start: vi.fn((_o: any): { id: number } | null => ({ id: (current = ++ids) })),
    current: () => current,
    act: vi.fn(async (_id: number, _r: any): Promise<any> => ({ ok: true })), withdraw: vi.fn(() => false), wanted: vi.fn(() => true),
    stop: vi.fn(() => { current = null; return { apps: ["Numbers"] }; }),
    hold: vi.fn(), forget: vi.fn(), thing: vi.fn(() => null),
    apps: vi.fn(() => allowedApps),
  };

  // --- bubble-eyes -------------------------------------------------------------------------------
  const listeners = new Map<string, Set<(e: any) => void>>();
  const desk = { windows: o.windows ?? WINDOWS() };
  const eyes = o.eyes === null ? null : {
    available: () => true,
    status: vi.fn(async () => o.permissions ?? { accessibility: true, screen: true }),
    windows: vi.fn(async (): Promise<any> => ({ ok: true, windows: desk.windows })),
    picture: vi.fn(async (): Promise<any> => ({ ok: true, image: "aW1hZ2U=" })),
    watch: vi.fn(async (_s: any) => ({ ok: true })),
    unwatch: vi.fn(async () => ({ ok: true })),
    person: vi.fn(async (): Promise<any> => ({ ok: true, idle: 60 })),
    // shaped as eyes.cjs's answers, which always carry these lists
    at: vi.fn(async () => ({ ok: true, sure: 0, up: 0 })), text: vi.fn(async () => ({ ok: true, text: "" })),
    region: vi.fn(async () => ({ ok: true, text: "", elements: [], windows: [] })), read: vi.fn(async () => ({ ok: true, text: "", lines: [], blanked: 0 })),
    setRules: vi.fn(async () => {}),
    // as the helper judges it: the window named, else the app's window in front
    isPrivate: vi.fn(async ({ app, window }: { app: string; window?: number }) => !!desk.windows.find((w) => (window === undefined ? w.app === app && w.layer === 0 : w.id === window))?.private),
    on(event: string, fn: (e: any) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
      return () => void listeners.get(event)!.delete(fn);
    },
    ...o.eyes,
  };
  const emit = (event: string, payload: any) => { for (const fn of [...(listeners.get(event) ?? [])]) fn(payload); };
  const listening = () => [...listeners.values()].reduce((n, set) => n + set.size, 0);

  // --- what an agent sees and marks (work-see.cjs, work-marks.cjs, work-timeline.cjs) -------------
  const see = {
    share: vi.fn(), see: vi.fn(async (_r: any): Promise<any> => ({ ok: true, see: 1001, app: "Numbers", window: { title: "Sales" } })),
    glance: vi.fn(async (): Promise<string> => "Sharing: Numbers, window \"Sales\""), speaking: vi.fn(), place: vi.fn(), forget: vi.fn(), pause: vi.fn(), stop: vi.fn(),
  };
  const marks = {
    ready: vi.fn(), mark: vi.fn(async (_r: any, _agent: any): Promise<any> => ({ ok: true })), clear: vi.fn(), next: vi.fn(), hide: vi.fn(), end: vi.fn(),
    waiting: vi.fn((): { step: any; next: boolean } => ({ step: null, next: false })),
  };
  const made: Record<string, any> = {};
  const signer = { requirementFor: vi.fn(async (): Promise<string | null> => "made-up requirement"), meets: vi.fn(async () => true) };

  // --- the Mac's own sound (sound.cjs) ------------------------------------------------------------
  /** a stand-in that does as it's told: what it does by itself, a test says through `made.sound.onChange` */
  const sound = {
    on_: false, paused: false, fault: null as null | { why: string; fix?: string; again?: boolean }, apps: [] as string[], said: "",
    why: vi.fn(() => sound.fault),
    on: vi.fn((_surface: any, _o?: any) => ((sound.on_ = true), true)),
    off: vi.fn(() => { sound.on_ = false; sound.fault = null; sound.apps = []; }),
    pause: vi.fn((on: boolean) => void (sound.paused = on)),
    isOn: vi.fn(() => sound.on_),
    hears: vi.fn(() => sound.on_ && !sound.paused && sound.apps.length > 0),
    names: vi.fn(() => sound.apps), from: vi.fn(() => sound.apps), note: vi.fn(() => sound.said),
    heard: vi.fn(async (): Promise<any[]> => []), forget: vi.fn(), fix: vi.fn(() => sound.fault?.fix ?? null),
  };

  // --- the rest of the app -----------------------------------------------------------------------
  const rules = { private: o.private ?? [], pictures: o.pictures ?? ("send" as string) };
  let rulesChanged: (what: string) => void = () => {};
  const privacy = {
    rules: vi.fn(() => ({ op: "rules", private: rules.private, own: [999], avoid: [], pictures: rules.pictures })),
    note: vi.fn(), state: () => ({ apps: rules.private.map((id) => ({ id, name: id.split(".").at(-1), icon: null })) }),
    onChange: vi.fn((fn: (what: string) => void) => { rulesChanged = fn; return () => {}; }),
  };
  const keys: Record<string, () => unknown> = {};
  /** the live session keys were just changed: a test sets it */
  const liveKeys = { fresh: false };
  const shortcuts = { on: vi.fn((name: string, fn: () => unknown) => { keys[name] = fn; return () => {}; }), liveKeysNew: () => liveKeys.fresh, liveKeysUsed: vi.fn(() => { liveKeys.fresh = false; }) };
  let call: any = null;
  let teaching = false;
  let closing = false;
  const companion = { setSignal: vi.fn(), signal: () => ({ call }) };
  const point = { start: vi.fn(), pick: vi.fn(() => null), forget: vi.fn() };
  const config = o.config ?? {};
  const save = vi.fn();
  const show = vi.fn();
  const openChat = vi.fn();
  const changed = vi.fn();
  /** what it wrote to work.log */
  const logged: string[] = [];
  const log = (line: string) => void logged.push(line);

  const real = createRequire(filename);
  const module = { exports: null as any };
  runInNewContext(readFileSync(filename, "utf8"), {
    module, URL, URLSearchParams, process: { ...process, platform: o.platform ?? "darwin", pid: 998 }, __dirname: dir, setTimeout, clearTimeout, Date,
    require: (name: string) => {
      if (name === "electron") return electron;
      if (o.spawn && name === "./hands.cjs") return { createHands: (x: any) => { given = x; return real(name).createHands({ ...x, spawn: o.spawn }); } };
      if (o.spawn && ["./work-see.cjs", "./work-marks.cjs", "./work-timeline.cjs"].includes(name)) return real(name);
      if (name === "./hands.cjs") return { createHands: (x: any) => { given = x; return hands; } };
      if (name === "./work-see.cjs") return { createSee: (x: any) => { made.see = x; return see; } };
      if (name === "./work-marks.cjs") return { createMarks: (x: any) => { made.marks = x; return marks; } };
      if (name === "./work-timeline.cjs") return { createTimeline: (x: any) => { made.timeline = x; return {}; } };
      if (name === "./work-allowed.cjs") return { ...real(name), createSigner: () => signer };
      if (name === "./sound.cjs" && o.soundSpawn) return { createSound: (x: any) => real(name).createSound({ ...x, spawn: o.soundSpawn, release: "24.0.0" }) };
      if (name === "./sound.cjs") return { createSound: (x: any) => { made.sound = x; return sound; } };
      return real(name);
    },
  });

  const main = new Made({});
  main.webContents.mainFrame.url = `${HUB}/#/c/ch_dm`;
  main.visible = true;
  /** small chat windows, which the app trusts like the main one (main.cjs fromChat) */
  const chats: Window[] = [];
  const { onOrigin, mainFrameUrl } = real("./trust.cjs");
  const fromChat = (e: any) => [main, ...chats].some((w) => onOrigin(mainFrameUrl(e, w) ?? "", HUB));
  const work = module.exports({
    helper: o.helper === undefined ? "/h" : o.helper, ...(o.soundSpawn ? { soundHelper: "/sound", listenHelper: "/listen" } : {}), mainWindow: () => (main.dead ? null : main), origin: () => HUB, show, changed, askMs: undefined, readMs: 0,
    eyes, privacy, shortcuts, companion, point, openChat, isTeaching: () => teaching, closing: () => closing, iconOf: async () => ({ isEmpty: () => false, toDataURL: () => "data:image/png;base64,aWNvbg==" }),
    unhide: o.unhide, config, save, fromChat, bubbleAgent: () => "agent_scout", log,
  });
  work.ready();
  work.watch(main);

  const from = (w: Window) => ({ sender: w.webContents, senderFrame: w.webContents.mainFrame });
  const invoke = (name: string, w: Window, ...a: unknown[]) => handlers.get(name)!(from(w), ...a);
  const send = (name: string, w: Window, ...a: unknown[]) => void ipc.emit(name, from(w), ...a);
  /** the person clicks in a window */
  const click = (w: Window = main) => void w.webContents.emit("input-event", {}, { type: "mouseUp" });
  const chat = () => {
    const w = new Made({});
    w.webContents.mainFrame.url = `${HUB}/?compact=1#/c/ch_dm`;
    chats.push(w);
    work.watch(w);
    return w;
  };
  const windowAt = (url: string) => windows.findLast((w) => !w.dead && w.webContents.mainFrame.url.startsWith(url));
  const bar = () => windowAt(BAR);
  const ask = () => windowAt(ASK);
  const picker = () => windowAt(PICKER);
  /** what the bar was last told to show */
  const shown = (): any => bar()?.webContents.send.mock.calls.filter((c: any[]) => c[0] === "work-bar:state").at(-1)?.[1];
  /** the bar's own page sends a command, as a trusted click there does */
  const command = (c: object) => send("work-bar:command", bar()!, c);
  /** everything sent to a page on a channel */
  const heard = (channel: string, w: Window = main) => w.webContents.send.mock.calls.filter((c: any[]) => c[0] === channel).map((c: any[]) => c[1]);

  const START = { agentId: "agent_scout", agentName: "Scout", channelId: "ch_dm", voice: false };
  /** ask to share, from a click in that window; answers when the choosing is over */
  const live = (options: object = {}, w: Window = main) => {
    click(w);
    return invoke("live:start", w, { ...START, ...options }) as Promise<any>;
  };
  /** the person chooses in the picker */
  const choose = async (key: string) => {
    await vi.waitFor(() => { if (!picker()) throw new Error("no picker yet"); });
    const w = picker()!;
    await invoke("share-picker:init", w);
    send("share-picker:choose", w, key);
  };
  /** share a window (Numbers, unless said) and answer the session's id */
  const share = async (key = "window:42", options: object = {}) => {
    const starting = live(options);
    await choose(key);
    return (await starting).id as number;
  };
  const act = (id: number, request: object) => invoke("work:act", main, id, request) as Promise<any>;
  /** an older page's "work on this Mac", after a click */
  const start = () => { click(); return invoke("work:start", main, { agentName: "Scout" }) as Promise<any>; };
  /** the hands helper reports a step, as hands.cjs does */
  const step = (s: object | null) => given.onStep(s);

  return {
    work, main, windows, chat, chats, handlers, ipc, power, screen, dialog, shell, hands, sound, eyes: eyes!, emit, listening, desk, see, marks, made, signer,
    privacy, rules, changeRules: (what = "settings") => rulesChanged(what), keys, liveKeys, shortcuts, companion, point, config, save, show, openChat, changed,
    setCall: (c: unknown) => (call = c), setTeaching: (on: boolean) => (teaching = on), setClosing: (on: boolean) => (closing = on), setAllowed: (apps: { id: string; name: string }[]) => (allowedApps = apps),
    logged, desktopCapturer, given: () => given, invoke, send, click, live, choose, share, act, start, step, command, heard, bar, ask, picker, shown, windowAt, from, START,
  };
}
export type App = ReturnType<typeof app>;
