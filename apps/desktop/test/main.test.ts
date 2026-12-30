import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

function fixture(pending = false, saved: Record<string, any> = {}, migrationDone: Promise<unknown> = Promise.resolve(), savedText?: string) {
  const handlers = new Map<string, (...args: any[]) => any>();
  const listeners = new Map<string, (...args: any[]) => any>();
  let ready: () => Promise<void> = async () => {};
  const app = Object.assign(new EventEmitter(), {
    getPath: () => "/desktop-test", getVersion: () => "0.0.1", getAppMetrics: () => [{ pid: 4242 }], requestSingleInstanceLock: () => true, quit: vi.fn(),
    setName: vi.fn(), setPath: vi.fn(), setAsDefaultProtocolClient: vi.fn(), setAboutPanelOptions: vi.fn(), isReady: () => false, whenReady: () => ({ then: (fn: () => Promise<void>) => { ready = fn; return { catch: vi.fn() }; } }),
  });
  const loadFile = vi.fn();
  const writeFileSync = vi.fn();
  const windows: Window[] = [];
  let time = 0;
  const executeJavaScript = vi.fn(async (): Promise<string | null> => "session-token");
  const showNotification = vi.fn();
  /** every notification made, to press */
  const notes: any[] = [];
  const showMessageBox = vi.fn();
  const showMessageBoxSync = vi.fn(() => 0);
  // the app's own question window: false is "Cancel", or nobody answering
  const question = vi.fn(async (_words: string, _yes?: string, _signal?: AbortSignal) => false);
  /** a dialog of macOS's that an agent's marks were put away for is over */
  const dialogOver = vi.fn();
  const work = { question, sharing: vi.fn(() => false), pointing: vi.fn(), pause: vi.fn(), asking: vi.fn(() => dialogOver), available: () => false, ready: vi.fn(), stop: vi.fn(), watch: vi.fn(), onEnd: vi.fn(), seeing: vi.fn(() => false), menu: () => [], allowed: { list: () => [], remove: vi.fn() } };
  const workMade: any[] = [];
  /** the real recorder, and what it was handed */
  const taught: { given?: any; teach?: any } = {};
  const trays: any[] = [];
  /** "Hey Bubble" (wake.cjs): what it was handed, and a stand-in that never listens */
  const woken: { given?: any; wake: any } = { wake: { state: vi.fn(() => ({ on: false })), turnOn: vi.fn(), turnOff: vi.fn(), fix: vi.fn(), ready: vi.fn(), check: vi.fn(), stop: vi.fn(), onChange: vi.fn() } };
  const systemPreferences = { isTrustedAccessibilityClient: vi.fn(() => false), getMediaAccessStatus: vi.fn(() => "granted") };
  const desktopCapturer = { getSources: vi.fn(async () => []) };
  const openExternal = vi.fn(async (_url: string) => {});
  const pointGiven: any[] = [];
  const askGiven: any[] = [];
  const updater = { menu: () => [], status: vi.fn(() => ({ state: "current", detail: "", version: null, current: "1.0.0" })), checkQuietly: vi.fn(async () => ({ state: "checking", detail: "", version: null, current: "1.0.0" })), restart: vi.fn(), start: vi.fn(), stop: vi.fn(), installOnQuit: vi.fn(() => false) };
  const buddy = { menu: () => ({ label: "Desk buddy" }), connect: vi.fn(), ready: vi.fn(), destroy: vi.fn(), state: vi.fn(() => ({ available: false, shown: true, agentId: null, agents: [], overFullscreen: null })), set: vi.fn(),
    agents: vi.fn(() => [{ id: "ada", name: "Ada", color: "#ff8800" }]), agentId: vi.fn(() => "ada"), rect: vi.fn((): object | null => null), signal: vi.fn(), chatsMoved: vi.fn(), page: vi.fn(() => false) };
  const globalShortcut = { register: vi.fn(() => true), unregister: vi.fn(), isRegistered: vi.fn(() => false), unregisterAll: vi.fn() };
  class Window extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: { url: "https://hub/" },
      getURL: () => this.webContents.mainFrame.url, executeJavaScript, setWindowOpenHandler: vi.fn(), send: vi.fn(),
    });
    loadFile = loadFile;
    loadURL = vi.fn(() => Promise.resolve());
    isMinimized = () => false;
    destroyed = false;
    isDestroyed = () => this.destroyed;
    close = vi.fn(() => { this.destroyed = true; this.emit("closed"); });
    show = vi.fn(); focus = vi.fn(); hide = vi.fn(); setAlwaysOnTop = vi.fn(); setMenuBarVisibility = vi.fn();
    showInactive = vi.fn(); setBounds = vi.fn(); destroy = vi.fn(() => this.close());
    setVisibleOnAllWorkspaces = vi.fn(); setAspectRatio = vi.fn(); invalidateShadow = vi.fn();
    getBounds = () => ({ x: 0, y: 0, width: 420, height: 620 });
    constructor(public options: any = {}) { super(); windows.push(this); }
  }
  const cfg: Record<string, any> = { hub: "https://old", token: "old-token", name: "device" };
  const engine = {
    env: () => ({}),
    localSetupCode: vi.fn(() => null as string | null),
    Child: class {
      constructor(_name: string, _logDir: string, onChange: () => void) { this.onChange = onChange; }
      onChange: () => void;
      state = "starting";
      log = "/desktop-test/device.log";
      running = vi.fn(() => true);
      stop = vi.fn();
      start = vi.fn();
    },
    readNodeConfig: () => ({ ...cfg }),
    writeNodeConfig: vi.fn((patch: object, _o?: { keep?: boolean }) => Object.assign(cfg, patch)),
    sameOrigin: createRequire(import.meta.url)("../src/engine.cjs").sameOrigin as (a: string, b: string) => boolean,
    restoreSignIn: vi.fn(async (_origin: string, _o?: { hubId?: string; beside?: string; among?: () => Promise<string[]> }): Promise<Record<string, any> | null> => null),
    dropUnused: vi.fn(async (_origin: string, _token: string) => {}),
    hubUp: vi.fn().mockResolvedValue(true),
    lanAddresses: () => [],
    serviceRunning: vi.fn().mockResolvedValue(true),
    restartService: vi.fn().mockResolvedValue(false),
    runtime: () => ({ node: "node", wispDir: "/runtime" }),
    deviceConnected: vi.fn().mockResolvedValue(false),
    tokenRejected: vi.fn().mockResolvedValue(false),
    deviceLogConnected: vi.fn(() => false),
    otherDevices: vi.fn().mockResolvedValue([] as number[]),
    stopProcesses: vi.fn().mockResolvedValue(undefined),
  };
  const server = { id: 42, name: "pending", ip: "203.0.113.7", type: "cx23", location: "fsn1" };
  const cloud = { deleteServer: vi.fn().mockResolvedValue(undefined) };
  const defaultSession = Object.assign(new EventEmitter(), { setPermissionRequestHandler: vi.fn() });
  const downloads = { ...createRequire(import.meta.url)("../src/downloads.cjs"), saveFile: vi.fn(async (dir: string, name: string) => `${dir}/${name}`), handleDownloads: vi.fn() };
  const downloadFinished = vi.fn();
  Object.assign(app, { dock: { downloadFinished } });
  const popups: any[] = [];
  const buddyGiven: any[] = [];
  const updaterGiven: any[] = [];
  const later = vi.fn();
  const installCommand = vi.fn(async (_given: any) => "written");
  const eyesMade: { rules: () => any }[] = [];
  const eyes = { available: vi.fn(() => true), status: vi.fn(async () => ({ accessibility: false, screen: false, keys: false, reading: "fast" })), setRules: vi.fn(async (_rules: () => any) => {}), stop: vi.fn(), on: vi.fn(() => () => {}), asks: vi.fn(async (_name: string) => ({ ok: true })) };
  const listen = { available: vi.fn(() => true), start: vi.fn(() => ({ id: 1 })), audio: vi.fn(async () => true), stop: vi.fn(), stopAll: vi.fn() };
  const config = { ...(pending ? { cloudPending: { server, key: "secret-key" } } : {}), ...saved };
  const filename = fileURLToPath(new URL("../src/main.cjs", import.meta.url));
  const require = createRequire(filename);
  const module = { exports: {} as any };
  const fetch = vi.fn(async (_url, init) => {
    expect(init.signal).toBeInstanceOf(AbortSignal);
    return { ok: true, json: async () => ({ token: "new-token", node: { id: "n" } }) };
  });
  const code = readFileSync(filename, "utf8") + `\nmodule.exports = { teach, createWindow, startDevice, readDeviceStatus, deviceLine, trayMenu, appMenu, showPendingCloud, device, desktopSettings, openInMain, chatWindows, computerWindows, deliverPicks, notePicks, privacy, hideOwn, pointer, askBubble,
    mac() { process.platform = 'darwin'; },
    init() { win = new BrowserWindow(); hubOrigin = 'https://hub'; config.device = true; }, deviceRejected,
    switchTo(next) { return switchTo(next); }, openHub, companionSignal: () => companion.signal(),
    realWindow() { win = null; createWindow(); },
    service() { deviceBy = 'service'; }, byApp() { deviceBy = 'app'; }, config };`;
  runInNewContext(code, {
    module, __dirname: path.dirname(filename), URL, AbortSignal, fetch, Date: class extends Date { static now() { return Date.now() + time; } },
    process: { ...process, platform: "linux" }, setTimeout: later, clearTimeout: vi.fn(), setInterval: vi.fn(), clearInterval: vi.fn(), setImmediate,
    require: (name: string) => {
      if (name === "electron") return { app, BrowserWindow: Window,
        ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn), on: (name: string, fn: (...args: any[]) => any) => listeners.set(name, fn) },
        dialog: { showMessageBox, showMessageBoxSync }, Menu: { buildFromTemplate: (items: unknown[]) => Object.defineProperty(items, "popup", { value: (o: any) => popups.push({ items, ...o }) }), setApplicationMenu: vi.fn() },
        nativeImage: { createFromPath: () => ({ resize: vi.fn() }), createFromBuffer: vi.fn(() => ({ dot: true })) }, Tray: class { on = vi.fn(); setContextMenu = vi.fn(); setToolTip = vi.fn(); constructor() { trays.push(this); } },
        globalShortcut,
        screen: { on: vi.fn(), getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 } }), getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 } }) },
        Notification: class extends EventEmitter { static isSupported = () => true; show = showNotification; close = vi.fn(); constructor(public options: any = {}) { super(); notes.push(this); } },
        session: { defaultSession }, systemPreferences, desktopCapturer, shell: { openExternal },
      };
      if (name === "node:fs") return { readFileSync: () => savedText ?? JSON.stringify(config), mkdirSync: vi.fn(), writeFileSync, existsSync: () => false, appendFile: vi.fn() };
      if (name === "./migration.cjs") return { createMigration: () => ({ prepare: () => ({ userData: "/desktop-test" }), migrateServices: () => migrationDone }) };
      if (name === "./engine.cjs") return engine;
      if (name === "./cloud.cjs") return cloud;
      if (name === "./buddy.cjs") return (given: any) => { buddyGiven.push(given); return buddy; };
      if (name === "./teach.cjs") return { createTeach: (given: any) => { taught.given = given; return (taught.teach = require(name).createTeach(given)); } };
      if (name === "./point-and-chat.cjs") return { createPointAndChat: (given: any) => { pointGiven.push(given); return require(name).createPointAndChat(given); } };
      if (name === "./removal.cjs") return { ...require(name), createRemoval: () => ({ start: async () => ({ steps: [], app: false, setupGone: false }) }) };
      if (name === "./wake.cjs") return { createWake: (given: any) => { woken.given = given; return woken.wake; } };
      if (name === "./ask-bubble.cjs") return { ...require(name), createAskBubble: (given: any) => { askGiven.push(given); return require(name).createAskBubble(given); } };
      if (name === "./work.cjs") return (given: any) => { workMade.push(given); return work; };
      if (name === "./commands.cjs") return { ...require(name), installCommand };
      if (name === "./updater.cjs") return { createUpdater: (given: any) => { updaterGiven.push(given); return updater; } };
      if (name === "./downloads.cjs") return downloads;
      if (name === "./listen.cjs") return { createListenBridge: () => listen, helperPath: () => "/helper" };
      if (name === "./eyes.cjs") return { createEyes: (o: any) => { eyesMade.push(o); return eyes; }, eyesPath: () => "/bubble-eyes" };
      return require(name);
    },
  });
  return { installCommand, dialogOver, updaterGiven, taught, askGiven, woken, trays, pointGiven, buddyGiven, systemPreferences, desktopCapturer, openExternal, popups, setTimeout: later, notes, question, eyes, eyesMade, listen, work, workMade, main: module.exports, cfg, app, updater, cloud, buddy, globalShortcut, engine, handlers, listeners, downloads, downloadFinished, defaultSession, fetch, loadFile, showNotification, showMessageBox, showMessageBoxSync, ready: () => ready(), server, windows, executeJavaScript,
    later: (ms: number) => { time += ms; },
    savedConfig: () => JSON.parse(writeFileSync.mock.calls.at(-1)![1]),
    setupEvent: () => {
      const window = windows.at(-1)!;
      window.webContents.mainFrame.url = new URL("../src/setup.html", import.meta.url).href;
      return { sender: window.webContents, senderFrame: window.webContents.mainFrame };
    },
  };
}

describe("teaching a task on this computer", () => {
  it("lets go of what was recorded when another server opens, and not when the same one does", async () => {
    const f = fixture();
    f.main.init();
    const quit = vi.spyOn(f.taught.teach, "quit");
    expect(f.taught.given.origin()).toBe("https://hub");
    f.main.openHub("https://hub/");
    expect(quit).not.toHaveBeenCalled();
    f.main.openHub("https://another.example/");
    expect(quit).toHaveBeenCalledTimes(1);
    // the setup page is up by then, but a small chat of the old server may have started sharing the screen since
    f.work.stop.mockClear();
    f.main.switchTo({ mode: "remote", hubUrl: "https://bubble.example:8443" });
    expect(quit).toHaveBeenCalledTimes(2);
    expect(f.work.stop).toHaveBeenCalledTimes(1);
  });

  it("hears that they're pointing, as sharing does", () => {
    const f = fixture();
    const pointing = vi.spyOn(f.taught.teach, "pointing");
    f.pointGiven[0].onUp(true);
    expect(pointing).toHaveBeenCalledWith(true);
    expect(f.work.pointing).toHaveBeenCalledWith(true);
  });

  it("asks macOS before it opens System Settings, and nothing when they said not now", async () => {
    const f = fixture();
    f.showMessageBox.mockResolvedValueOnce({ response: 1 });
    await f.taught.given.askSettings("screen");
    expect(f.desktopCapturer.getSources).not.toHaveBeenCalled();
    f.showMessageBox.mockResolvedValue({ response: 0 });
    await f.taught.given.askSettings("screen");
    await f.taught.given.askSettings("accessibility");
    expect(f.desktopCapturer.getSources).toHaveBeenCalledTimes(1);
    expect(f.systemPreferences.isTrustedAccessibilityClient).toHaveBeenCalledWith(true);
    expect(f.openExternal.mock.calls.map(([url]: any[]) => url.split("?")[1])).toEqual(["Privacy_ScreenCapture", "Privacy_Accessibility"]);
    expect(f.desktopCapturer.getSources.mock.invocationCallOrder[0]).toBeLessThan(f.openExternal.mock.invocationCallOrder[0]);
  });

  it("answers its main window's page only, and ends with whatever ends work here", async () => {
    const f = fixture();
    f.main.realWindow();
    f.main.init();
    const { webContents } = f.windows.at(-1)!;
    webContents.mainFrame.url = "https://hub/#/c/1";
    const page = { sender: webContents, senderFrame: webContents.mainFrame };
    expect(await f.handlers.get("teach:status")!(page)).toEqual({ ok: false, why: "Not on Linux yet" });
    expect(await f.handlers.get("teach:status")!({ sender: {}, senderFrame: { url: "https://hub/" } })).toBeNull();
    expect(await f.handlers.get("teach:take")!(page)).toBeNull();
    // pointing, and recording
    expect(f.work.onEnd).toHaveBeenCalledTimes(2);
    for (const [end] of f.work.onEnd.mock.calls as unknown as [() => void][]) expect(() => end()).not.toThrow();
  });

  it("answers every channel the preload has for it, so no page asks into nothing", () => {
    const f = fixture();
    const preload = readFileSync(new URL("../src/preload.cjs", import.meta.url), "utf8");
    const used = (how: string) => [...preload.matchAll(new RegExp(`ipcRenderer\\.${how}\\("(teach(?:-bar)?:[a-z-]+)"`, "g"))].map((m) => m[1]);
    const asked = used("invoke"), sent = used("send");
    expect(asked).toEqual(expect.arrayContaining(["teach:status", "teach:start", "teach:stop", "teach:take", "teach-bar:audio"]));
    expect(sent.length).toBeGreaterThan(3);
    expect(asked.filter((channel) => !f.handlers.has(channel))).toEqual([]);
    expect(sent.filter((channel) => !f.listeners.has(channel))).toEqual([]);
  });
});

describe("new shortcut keys", () => {
  it("takes back the question about the keys before when they start over, in the question window itself", async () => {
    const f = fixture();
    f.main.init();
    f.question.mockImplementation((_words, _yes, signal) => new Promise<boolean>((resolve) => signal?.addEventListener("abort", () => resolve(false))));
    const contents = new EventEmitter();
    const press = async (code: string) => {
      await f.main.desktopSettings.act("recordShortcut", "point", { page: true, window: { webContents: contents } });
      contents.emit("before-input-event", { preventDefault: vi.fn() }, { type: "keyDown", code, alt: true });
      await new Promise(setImmediate);
    };
    await press("Digit1");
    await press("Digit2");
    const asked = f.question.mock.calls;
    expect(asked.map(([words]) => words)).toEqual(["Use Alt+1 for Point and Chat?", "Use Alt+2 for Point and Chat?"]);
    expect(asked.map(([, , signal]) => signal?.aborted)).toEqual([true, false]);
  });
});

describe("leaving a page that would lose something", () => {
  it("asks, keeps the page unless they say leave, and never holds up quitting", () => {
    const f = fixture();
    f.main.realWindow();
    const { webContents } = f.windows.at(-1)!;
    const leave = () => {
      const e = { preventDefault: vi.fn() };
      webContents.emit("will-prevent-unload", e);
      return e.preventDefault.mock.calls.length === 1;
    };
    expect(leave()).toBe(false);
    f.showMessageBoxSync.mockReturnValueOnce(1);
    expect(leave()).toBe(true);
    expect(f.showMessageBoxSync).toHaveBeenCalledTimes(2);
    f.app.emit("before-quit", { preventDefault: vi.fn() });
    expect(leave()).toBe(true);
    expect(f.showMessageBoxSync).toHaveBeenCalledTimes(2);
  });

  it("does the same for a chat opened in a new window, which would otherwise call quitting off halfway", () => {
    const f = fixture();
    f.main.realWindow();
    const child = { webContents: Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() }) };
    f.windows.at(-1)!.webContents.emit("did-create-window", child);
    const leave = () => {
      const e = { preventDefault: vi.fn() };
      child.webContents.emit("will-prevent-unload", e);
      return e.preventDefault.mock.calls.length === 1;
    };
    expect(leave()).toBe(false);
    // asked on that window, which also no longer ignores a close without a word
    expect(f.showMessageBoxSync).toHaveBeenLastCalledWith(child, expect.objectContaining({ message: "Leave this page?" }));
    f.showMessageBoxSync.mockReturnValueOnce(1);
    expect(leave()).toBe(true);
    f.app.emit("before-quit", { preventDefault: vi.fn() });
    expect(leave()).toBe(true);
    expect(f.showMessageBoxSync).toHaveBeenCalledTimes(2);
  });
});

describe("desktop update shutdown", () => {
  it("defers shutdown cleanup while the updater waits for the installer", () => {
    const f = fixture();
    const event = { preventDefault: vi.fn() };
    f.updater.installOnQuit.mockReturnValueOnce(true);
    f.app.emit("before-quit", event);
    expect(f.updater.installOnQuit).toHaveBeenCalledWith(event);
    expect(f.updater.stop).not.toHaveBeenCalled();
    expect(f.buddy.destroy).not.toHaveBeenCalled();
    f.app.emit("before-quit", event);
    expect(f.updater.stop).toHaveBeenCalledOnce();
    expect(f.buddy.destroy).toHaveBeenCalledOnce();
  });

  describe("until the quit goes through", () => {
    const CALL = { agentId: "ada", channelId: "c1", phase: "listening", level: 0, line: "", muted: false, startedAt: 5 };
    /** signed in, on a call, and quitting: the page is saving, and nothing has quit yet */
    const quitting = () => {
      const f = fixture();
      f.main.realWindow();
      f.main.init();
      const w = f.windows.at(-1)!;
      const page = { sender: w.webContents, senderFrame: w.webContents.mainFrame };
      f.listeners.get("desktop:signed-in")!(page, true);
      f.listeners.get("desktop:workspace")!(page, "ready");
      f.listeners.get("companion:call")!(page, CALL);
      w.webContents.send.mockClear();
      w.show.mockClear();
      w.showInactive.mockClear();
      f.app.emit("before-quit", { preventDefault: vi.fn() });
      return { f, w, page };
    };

    it("starts nothing that sees, hears or acts here, and doesn't bring the window up", async () => {
      const { f, w, page } = quitting();
      // the page's own call is hung up: it holds the microphone
      expect(w.webContents.send).toHaveBeenCalledWith("companion:command", "end");
      expect(await f.handlers.get("listen:start")!(page, {})).toBeNull();
      expect(f.listen.start).not.toHaveBeenCalled();
      expect(f.workMade[0].closing()).toBe(true);
      expect(f.taught.given.closing()).toBe(true);
      expect(f.askGiven[0].ready()).toBe(false);
      const start = vi.spyOn(f.main.pointer, "start");
      f.globalShortcut.register.mockClear();
      f.main.trayMenu().find((i: any) => i.label?.startsWith("Point and Chat")).click();
      expect(start).not.toHaveBeenCalled();
      w.webContents.send.mockClear();
      f.listeners.get("companion:talk")!(page, { agentId: "ada" });
      expect(w.webContents.send).not.toHaveBeenCalled();
      // what ended here gives its window back only if the app stays
      f.workMade[0].show({ focus: false });
      f.taught.given.page.show();
      expect(w.show).not.toHaveBeenCalled();
      expect(w.showInactive).not.toHaveBeenCalled();
    });

    it("waits for “Hey Bubble” again when an update that couldn't go in called it off, and gives the window back", async () => {
      const { f, w, page } = quitting();
      f.workMade[0].show({ focus: false });
      expect(f.woken.wake.ready).not.toHaveBeenCalled();
      f.updaterGiven[0].stayed();
      expect(f.woken.wake.ready).toHaveBeenCalledTimes(1);
      expect(w.showInactive).toHaveBeenCalledTimes(1);
      expect(f.workMade[0].closing()).toBe(false);
      expect(await f.handlers.get("listen:start")!(page, {})).toEqual({ id: 1 });
      // an update that fails with no quit under way (Restart to Update) changes nothing
      f.updaterGiven[0].stayed();
      expect(f.woken.wake.ready).toHaveBeenCalledTimes(1);
    });
  });
});

describe("an agent on this screen, and what's asked in macOS's own dialogs", () => {
  const device = () => {
    const f = fixture(false, { mode: "remote", hubUrl: "https://hub", device: true });
    f.main.init();
    f.cfg.hub = "https://hub";
    const w = f.windows[0];
    return { f, page: { sender: w.webContents, senderFrame: w.webContents.mainFrame } };
  };

  it("puts an agent's marks away before the question is up, and lets them back once it's answered", async () => {
    const { f, page } = device();
    const asks: [string, () => unknown][] = [
      ["one agent's full access", () => f.handlers.get("device:full-access")!(page, { agentId: "agt_1", name: "Scout", approvalId: "apr_1" })],
      ["commands from Bubble AI", () => f.handlers.get("commands:allow")!(page)],
      ["full access for all", () => f.main.trayMenu().find((i: any) => i.label === "Allow Full Access on This Computer").click({ checked: true })],
    ];
    for (const [what, ask] of asks) {
      f.work.asking.mockClear();
      f.dialogOver.mockClear();
      f.showMessageBox.mockClear();
      let answer: (a: { response: number }) => void = () => {};
      f.showMessageBox.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
      const asked = ask();
      expect(f.showMessageBox, what).toHaveBeenCalledTimes(1);
      expect(f.work.asking, what).toHaveBeenCalledTimes(1);
      expect(f.work.asking.mock.invocationCallOrder[0]).toBeLessThan(f.showMessageBox.mock.invocationCallOrder[0]);
      expect(f.dialogOver, what).not.toHaveBeenCalled();
      answer({ response: 9 });
      await asked;
      await new Promise(setImmediate);
      expect(f.dialogOver, what).toHaveBeenCalledTimes(1);
    }
  });

  it("pauses what an agent sees and does here when its person pauses agents, and never carries it on", () => {
    const { f } = device();
    const pause = () => f.main.trayMenu().find((i: any) => i.label === "Pause Agents on This Computer");
    pause().click({ checked: true });
    expect(f.cfg.paused).toBe(true);
    expect(f.work.pause).toHaveBeenCalledTimes(1);
    pause().click({ checked: false });
    expect(f.cfg.paused).toBe(false);
    expect(f.work.pause).toHaveBeenCalledTimes(1);
  });
});

describe("desktop approval IPC", () => {
  it("saves the approved computer credential and restarts the existing device service", async () => {
    const f = fixture();
    f.main.init();
    f.engine.restartService.mockResolvedValue(true);
    const event = f.setupEvent();
    f.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ requestId: "request", secret: "join-secret", code: "482913", expiresAt: new Date(Date.now() + 600000).toISOString() }) });
    const request = await f.handlers.get("setup:request-join")!(event, "http://192.168.1.2:4747/join/invite");
    expect(request).toMatchObject({ ok: true, code: "482913" });
    expect(JSON.stringify(request)).not.toContain("join-secret");
    f.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ status: "approved", nodeId: "approved-device", nodeToken: "approved-token", hubUrl: "http://localhost:4747", workspaceName: "My Bubble AI" }) });
    const result = await f.handlers.get("setup:poll-join")!(event);
    expect(result).toEqual({ ok: true, status: "approved" });
    expect(f.cfg).toMatchObject({ hub: "http://192.168.1.2:4747", token: "approved-token", nodeId: "approved-device" });
    expect(f.main.config).toMatchObject({ mode: "remote", hubUrl: "http://192.168.1.2:4747", device: true });
    expect(f.engine.restartService).toHaveBeenCalledWith("node");
    expect(f.windows[0].loadURL).toHaveBeenCalledWith("http://192.168.1.2:4747/");
    expect(f.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(result)).not.toContain("approved-token");
  });

  it.each(["setup:discover", "setup:request-join", "setup:poll-join", "setup:cancel-join"])("rejects %s from a web page", async (channel) => {
    const f = fixture();
    f.main.init();
    const window = f.windows[0];
    expect(await f.handlers.get(channel)!({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, "http://home:4747")).toBeNull();
    expect(f.fetch).not.toHaveBeenCalled();
  });

  it("starts the app-managed device with the approved credential when no service exists", async () => {
    const f = fixture();
    f.main.init();
    f.engine.serviceRunning.mockResolvedValue(false);
    const event = f.setupEvent();
    f.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ requestId: "r", secret: "s", code: "012345", expiresAt: new Date(Date.now() + 600000).toISOString() }) });
    await f.handlers.get("setup:request-join")!(event, "http://home:4747");
    f.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ status: "approved", nodeId: "n", nodeToken: "t" }) });
    expect(await f.handlers.get("setup:poll-join")!(event)).toEqual({ ok: true, status: "approved" });
    expect(f.main.device.start).toHaveBeenCalledWith("node", "/runtime", ["node", "start"], { BUBBLE_EXIT_IF_REJECTED: "1", BUBBLE_EXIT_IF_REPLACED: "1" });
    expect(f.cfg).toMatchObject({ hub: "http://home:4747", token: "t", nodeId: "n" });
    expect(f.fetch).toHaveBeenCalledTimes(2);
  });

  it("waits for Continue, then opens web onboarding", async () => {
    const f = fixture();
    f.main.init();
    expect(await f.handlers.get("setup:create")!(f.setupEvent())).toEqual({ ok: true });
    expect(f.windows[0].loadURL).not.toHaveBeenCalledWith("http://localhost:4747/#/welcome/intro");
    await f.handlers.get("setup:open")!(f.setupEvent());
    await vi.waitFor(() => expect(f.windows[0].loadURL).toHaveBeenCalledWith("http://localhost:4747/#/welcome/intro"));
  });

  it("opens a new Bubble AI's setup link, so making the account doesn't ask for its code", async () => {
    const f = fixture();
    f.engine.localSetupCode.mockReturnValue("k7qm-29xd-hp4c");
    f.main.init();
    expect(await f.handlers.get("setup:create")!(f.setupEvent())).toEqual({ ok: true });
    await f.handlers.get("setup:open")!(f.setupEvent());
    await vi.waitFor(() => expect(f.windows[0].loadURL).toHaveBeenCalledWith("http://localhost:4747/#/setup/k7qm-29xd-hp4c"));
  });
});

describe("another process running this computer's device", () => {
  /** An app-run device for https://hub, as after "Connect This Computer for Agents…". */
  async function appDevice(others: number[]) {
    const f = fixture();
    f.main.init();
    f.engine.serviceRunning.mockResolvedValue(false);
    Object.assign(f.cfg, { hub: "https://hub", token: "t" });
    f.engine.otherDevices.mockResolvedValue(others);
    await f.main.startDevice({ quiet: true });
    return f;
  }
  const replaced = (f: ReturnType<typeof fixture>) => {
    f.main.device.running.mockReturnValue(false);
    f.main.device.state = "replaced";
    f.main.device.onChange();
  };

  it("stops one left from earlier before starting the app's own", async () => {
    const f = await appDevice([4242]);
    expect(f.engine.stopProcesses).toHaveBeenCalledWith([4242], { log: "/desktop-test/device.log" });
    expect(f.engine.stopProcesses.mock.invocationCallOrder[0]).toBeLessThan(f.main.device.start.mock.invocationCallOrder[0]);
    expect(f.main.device.start).toHaveBeenCalledWith("node", "/runtime", ["node", "start"], { BUBBLE_EXIT_IF_REJECTED: "1", BUBBLE_EXIT_IF_REPLACED: "1" });
  });

  it("stops the one that took the app's place on the hub, then runs the app's own again", async () => {
    const f = await appDevice([]);
    expect(f.engine.stopProcesses).not.toHaveBeenCalled();
    f.engine.otherDevices.mockResolvedValue([5151]);
    replaced(f);
    await vi.waitFor(() => expect(f.main.device.start).toHaveBeenCalledTimes(2));
    expect(f.engine.stopProcesses).toHaveBeenCalledWith([5151], expect.anything());
    expect(f.main.device.state).toBe("stopped");
    expect(f.main.deviceLine()).not.toMatch(/another copy/);
  });

  it("says so, instead of fighting, when the other one isn't on this computer or keeps coming back", async () => {
    const f = await appDevice([]);
    replaced(f);
    await vi.waitFor(() => expect(f.main.deviceLine()).toBe("This computer: another copy of Bubble AI is connected in its place"));
    expect(f.main.device.start).toHaveBeenCalledTimes(1);
    // the switches still work: the other copy reads them from node.json; nothing here opens this screen
    expect(f.main.desktopSettings.state().device.isDevice).toBe(true);
    expect(f.main.desktopSettings.state().device).not.toHaveProperty("shareScreen");

    const g = await appDevice([]);
    g.engine.otherDevices.mockResolvedValue([6161]);
    replaced(g);
    await vi.waitFor(() => expect(g.main.device.start).toHaveBeenCalledTimes(2));
    replaced(g); // replaced again within a minute
    await vi.waitFor(() => expect(g.main.deviceLine()).toBe("This computer: another copy of Bubble AI keeps connecting in its place"));
    expect(g.engine.stopProcesses).toHaveBeenCalledTimes(1);
    expect(g.main.device.start).toHaveBeenCalledTimes(2);
  });

  it("leaves it alone once this computer was disconnected", async () => {
    const f = await appDevice([]);
    f.main.config.device = false;
    f.engine.otherDevices.mockResolvedValue([7171]);
    replaced(f);
    await new Promise((r) => setImmediate(r));
    expect(f.engine.otherDevices).toHaveBeenCalledTimes(1);
    expect(f.main.device.start).toHaveBeenCalledTimes(1);
  });
});

describe("removing this computer in Bubble AI and adding it again", () => {
  /** An app-run device for https://hub, connected. */
  async function added() {
    const f = fixture();
    f.main.init();
    f.engine.serviceRunning.mockResolvedValue(false);
    Object.assign(f.cfg, { hub: "https://hub", token: "t", nodeId: "mac" });
    await f.main.startDevice({ quiet: true });
    return f;
  }
  const exits = (f: ReturnType<typeof fixture>, state: string) => {
    f.main.device.running.mockReturnValue(false);
    f.main.device.state = state;
    f.main.device.onChange();
  };
  const hubPage = (f: ReturnType<typeof fixture>) => ({ sender: f.windows[0].webContents, senderFrame: f.windows[0].webContents.mainFrame });
  const inSettings = (f: ReturnType<typeof fixture>) => f.main.desktopSettings.state().device;

  it("stays removed when it was forgotten there, and offers to connect again", async () => {
    const f = await added();
    exits(f, "forgotten");
    expect(f.main.config.device).toBe(false);
    expect(f.savedConfig().device).toBe(false);
    expect(f.cfg.token).toBeUndefined();
    expect(f.main.deviceLine()).toBe("This computer: not a device");
    expect(inSettings(f)).toMatchObject({ on: false, canConnect: true });
    expect((await f.handlers.get("desktop:info")!(hubPage(f))).nodeId).toBeNull();
  });

  it("is a new device after Add, once the app's own question says so, and the page hears which one", async () => {
    const f = await added();
    exits(f, "forgotten");
    // the page asks; only a yes here puts agents back on a computer that was taken out
    await f.handlers.get("desktop:connect-device")!(hubPage(f));
    expect(f.fetch).not.toHaveBeenCalled();
    f.question.mockResolvedValueOnce(true);
    await f.handlers.get("desktop:connect-device")!(hubPage(f));
    expect(f.fetch).toHaveBeenCalledTimes(1);
    expect(f.cfg).toMatchObject({ hub: "https://hub", token: "new-token", nodeId: "n" });
    expect(f.main.config.device).toBe(true);
    expect(f.main.device.start).toHaveBeenCalledTimes(2);
    expect((await f.handlers.get("desktop:info")!(hubPage(f))).nodeId).toBe("n");
  });

  it("asks for a new token when the saved one no longer works, instead of starting with it", async () => {
    const f = await added();
    f.main.device.running.mockReturnValue(false);
    f.main.config.device = false; // Disconnect This Computer, then forgotten in Bubble AI while it was off
    f.engine.tokenRejected.mockResolvedValue(true);
    await f.main.startDevice();
    expect(f.engine.tokenRejected).toHaveBeenCalledWith("https://hub", "t");
    expect(f.cfg).toMatchObject({ token: "new-token", nodeId: "n" });
    // it's the same Bubble AI: no "This computer is a device of another Bubble AI"
    expect(f.showMessageBox.mock.calls.map(([, box]) => box.message)).not.toContain("This computer is a device of another Bubble AI");
  });

  it("stops a process still running on the dead token first (an older Bubble AI leaves it connected)", async () => {
    const f = await added();
    f.engine.tokenRejected.mockResolvedValue(true);
    f.main.device.stop.mockImplementation(() => f.main.device.running.mockReturnValue(false));
    await f.main.startDevice();
    expect(f.main.device.stop).toHaveBeenCalledTimes(1);
    expect(f.cfg.token).toBe("new-token");
    expect(f.main.device.start).toHaveBeenCalledTimes(2);
  });

  it("keeps the saved token while it works", async () => {
    const f = await added();
    await f.main.startDevice();
    expect(f.fetch).not.toHaveBeenCalled();
    expect(f.cfg.token).toBe("t");
  });

  it("still adds itself again when the token is only from an old setup", async () => {
    const f = await added();
    exits(f, "rejected");
    expect(f.main.config.device).toBe(true);
    await vi.waitFor(() => expect(f.main.deviceLine()).toBe("This computer: becomes a device when you sign in"));
  });

  it("lets Settings connect again when the service's device was forgotten", async () => {
    const f = fixture();
    f.main.init();
    Object.assign(f.cfg, { hub: "https://hub", token: "t", nodeId: "mac" });
    await f.main.startDevice({ quiet: true });
    f.main.device.running.mockReturnValue(false);
    f.engine.tokenRejected.mockResolvedValue(true);
    await f.main.readDeviceStatus();
    expect(inSettings(f)).toMatchObject({ on: false, canConnect: true });
    f.engine.restartService.mockResolvedValue(true);
    await f.main.startDevice();
    expect(f.cfg.token).toBe("new-token");
    expect(f.engine.restartService).toHaveBeenCalledWith("node");
  });
});

describe("desktop device status", () => {
  it("reports a failed service restart and allows a subsequent retry", async () => {
    const f = fixture();
    f.main.init();
    await f.main.startDevice({ confirmed: true });
    expect(f.engine.restartService).toHaveBeenCalledTimes(1);
    expect(f.showNotification).not.toHaveBeenCalled();
    expect(f.showMessageBox).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ detail: "The device service couldn't restart. Try connecting again." }));
    expect(f.main.deviceLine()).toMatch(/couldn't restart/);
    expect((await f.handlers.get("desktop:info")!()).device).toBe(false);
    f.engine.restartService.mockResolvedValue(true);
    await f.main.startDevice({ confirmed: true });
    expect(f.engine.restartService).toHaveBeenCalledTimes(2);
    expect(f.showNotification).toHaveBeenCalledTimes(1);
  });

  it("keeps running processes and services disconnected until the hub confirms them", async () => {
    const f = fixture();
    f.main.init();
    await f.main.startDevice({ confirmed: true, quiet: true });
    f.main.service();
    expect((await f.handlers.get("desktop:info")!()).device).toBe(false);
    f.engine.deviceConnected.mockResolvedValue(true);
    // Clear the restart failure by successfully starting the service.
    f.engine.restartService.mockResolvedValue(true);
    await f.main.startDevice({ confirmed: true, quiet: true });
    expect((await f.handlers.get("desktop:info")!()).device).toBe(true);
    expect(f.main.deviceLine()).toContain("connected (as a service)");
    f.engine.deviceConnected.mockResolvedValue(false);
    expect((await f.handlers.get("desktop:info")!()).device).toBe(false);
  });

  it("shows a retryable registration timeout without reporting success", async () => {
    const f = fixture();
    f.main.init();
    f.fetch.mockRejectedValueOnce(Object.assign(new Error("timeout"), { name: "TimeoutError" }));
    await f.main.startDevice({ confirmed: true });
    expect(f.main.deviceLine()).toMatch(/timed out.*Try connecting again/);
    expect(f.showNotification).not.toHaveBeenCalled();
  });

  it.each(["app", "service"])("reports a connected %s device after sign-out only with local evidence", async (by) => {
    const f = fixture();
    f.main.init();
    f.engine.restartService.mockResolvedValue(true);
    if (by === "app") f.engine.serviceRunning.mockResolvedValue(false);
    await f.main.startDevice({ confirmed: true });
    f.executeJavaScript.mockResolvedValue(null);
    f.engine.deviceLogConnected.mockReturnValue(true);
    expect(await f.main.readDeviceStatus()).toBe(true);
    expect(f.main.deviceLine()).toBe("This computer: connected, sign in to manage");
    expect(f.engine.deviceConnected).not.toHaveBeenCalled();
    expect(f.engine.deviceLogConnected).toHaveBeenCalledWith("https://hub", by === "service" ? undefined : "/desktop-test/device.log");
    f.engine.deviceLogConnected.mockReturnValue(false);
    expect(await f.main.readDeviceStatus()).toBe(false);
    expect(f.main.deviceLine()).toBe("This computer: connecting…");
    f.executeJavaScript.mockResolvedValue("session-token");
    f.engine.deviceConnected.mockResolvedValue(true);
    expect(await f.main.readDeviceStatus()).toBe(true);
    expect(f.main.deviceLine()).toBe(by === "service" ? "This computer: connected (as a service)" : "This computer: connected");
    f.executeJavaScript.mockResolvedValue(null);
    f.engine.deviceLogConnected.mockReturnValue(true);
    f.engine.serviceRunning.mockResolvedValue(false);
    f.main.device.running.mockReturnValue(false);
    expect(await f.main.readDeviceStatus()).toBe(false);
  });

  it("puts the places on ⌘1-⌘5 (Computers first) and keeps Needs you pointed at its existing route", () => {
    const f = fixture();
    const go = f.main.appMenu().find((i: any) => i.label === "Go").submenu;
    expect(go[0]).toMatchObject({ label: "Computers", accelerator: "CmdOrCtrl+1" });
    const inbox = go.find((i: any) => i.label === "Needs you");
    f.main.init();
    inbox.click();
    expect(f.executeJavaScript).toHaveBeenCalledWith('location.hash = "#/dashboard"');
  });

  it("has one Go item per page (Devices lives in Computers)", () => {
    const f = fixture();
    const labels = f.main.appMenu().find((i: any) => i.label === "Go").submenu.map((i: any) => i.label).filter(Boolean);
    expect(labels).not.toContain("Devices");
    expect(labels).toContain("Computers");
  });

  it("forgets a window the page closed and opens Bubble AI again in a new one", async () => {
    const f = fixture(false, { mode: "remote", hubUrl: "https://hub", device: false });
    await f.ready();
    await vi.waitFor(() => expect(f.windows[0].loadURL).toHaveBeenCalledWith("https://hub/"));
    // window.close() from the page: the window is destroyed without a "close" event
    Object.assign(f.windows[0], { isDestroyed: () => true });
    f.windows[0].webContents.getURL = () => { throw new Error("Object has been destroyed"); };
    f.windows[0].emit("closed");
    await expect(f.main.readDeviceStatus()).resolves.toBe(false);
    expect(() => f.main.trayMenu()).not.toThrow();
    f.app.emit("activate");
    expect(f.windows).toHaveLength(2);
    expect(f.windows[1].loadURL).toHaveBeenCalledWith("https://hub/");
    expect(f.windows[1].show).toHaveBeenCalled();
  });

  it("says on the setup page what went wrong while opening the server, instead of leaving no window", async () => {
    const here = fixture(false, { mode: "local", device: false });
    here.engine.hubUp.mockResolvedValue(false);
    here.engine.runtime = () => { throw new Error("its files couldn't be read"); };
    await here.ready();
    await vi.waitFor(() => expect(here.windows[0].show).toHaveBeenCalled());
    expect(here.loadFile).toHaveBeenLastCalledWith(expect.anything(), { query: { state: JSON.stringify({ step: "create", problem: "its files couldn't be read" }) } });

    const there = fixture(false, { mode: "remote", hubUrl: "https://hub", device: false });
    there.buddy.connect.mockImplementationOnce(() => { throw new Error("no bubble"); });
    await there.ready();
    await vi.waitFor(() => expect(there.windows[0].show).toHaveBeenCalled());
    expect(there.loadFile).toHaveBeenLastCalledWith(expect.anything(), { query: { state: JSON.stringify({ step: "unreachable", hubUrl: "https://hub", error: "no bubble" }) } });
  });

  it("shows its window after ten seconds when the page never gets that far, and not over one that was closed", async () => {
    const f = fixture(false, { mode: "remote", hubUrl: "https://hub", device: false });
    await f.ready();
    await vi.waitFor(() => expect(f.windows[0].loadURL).toHaveBeenCalled());
    const late = f.setTimeout.mock.calls.find(([, ms]) => ms === 10_000)![0];
    expect(f.windows[0].show).not.toHaveBeenCalled();
    late();
    expect(f.windows[0].show).toHaveBeenCalledOnce();
    // seen once, it's the person's to close
    f.windows[0].emit("show");
    late();
    expect(f.windows[0].show).toHaveBeenCalledOnce();
  });

  it("opens where it was, and in the middle when that screen is gone", () => {
    const at = (bounds: object) => { const f = fixture(false, { bounds }); f.main.realWindow(); return f.windows[0].options; };
    const size = { width: 1000, height: 700 };
    expect(at({ x: 40, y: 30, ...size })).toMatchObject({ x: 40, y: 30, ...size });
    // half off the side, as a person may leave it
    expect(at({ x: -600, y: 30, ...size })).toMatchObject({ x: -600, y: 30 });
    for (const gone of [{ x: 2600, y: 30 }, { x: -1900, y: 30 }, { x: 40, y: -900 }, { x: 40, y: 1500 }])
      expect(at({ ...gone, ...size })).toMatchObject({ x: undefined, y: undefined, ...size });
  });

  it("adds the bubble-ai command a little after an installed app starts, and never for one run from source", async () => {
    const source = fixture(false, { mode: "remote", hubUrl: "https://hub", device: false });
    await source.ready();
    expect(source.setTimeout.mock.calls.filter(([, ms]) => ms === 5000)).toEqual([]);
    const f = fixture(false, { mode: "remote", hubUrl: "https://hub", device: false });
    Object.assign(f.app, { isPackaged: true });
    await f.ready();
    expect(f.installCommand).not.toHaveBeenCalled();
    for (const [run, ms] of f.setTimeout.mock.calls) if (ms === 5000) run();
    expect(f.installCommand).toHaveBeenCalledOnce();
    expect(f.installCommand.mock.calls[0][0]).toMatchObject({ packaged: true, who: { stateDir: ".bubble-ai" }, config: f.main.config });
  });

  it("restores the pending cloud card at startup without exposing the saved key", async () => {
    const f = fixture(true);
    await f.ready();
    expect(f.loadFile).toHaveBeenCalledWith(expect.anything(), { query: { state: JSON.stringify({ step: "cloud", server: f.server }) } });
    expect(JSON.stringify(f.loadFile.mock.calls)).not.toContain("secret-key");
  });
});


describe("pending cloud server dismissal", () => {
  const remote = { mode: "remote", hubUrl: "https://hub", device: false };

  it("keeps the server and setup key after Keep it, returns to the saved hub, and restores access in the tray", async () => {
    const f = fixture(true, remote);
    await f.ready();
    await f.handlers.get("setup:cloud-keep")!(f.setupEvent());
    expect(f.main.config.cloudPending).toMatchObject({ dismissed: true, key: "secret-key", server: f.server });
    expect(f.windows[0].loadURL).toHaveBeenCalledWith("https://hub/");
    const relaunched = fixture(false, f.savedConfig());
    await relaunched.ready();
    await vi.waitFor(() => expect(relaunched.windows[0].loadURL).toHaveBeenCalledWith("https://hub/"));
    expect(relaunched.loadFile).not.toHaveBeenCalled();
    expect(relaunched.main.desktopSettings.state().server.pendingCloud).toBe(true);
    await relaunched.main.desktopSettings.act("pendingCloud");
    expect(relaunched.loadFile).toHaveBeenCalledWith(expect.anything(), { query: { state: JSON.stringify({ step: "cloud", server: f.server }) } });
    expect(JSON.stringify(relaunched.loadFile.mock.calls)).not.toContain("secret-key");
  });

  it("persists window dismissal and opens the saved hub on reactivation", async () => {
    const f = fixture(true, remote);
    await f.ready();
    f.windows[0].emit("close", { preventDefault: vi.fn() });
    expect(f.savedConfig().cloudPending).toMatchObject({ dismissed: true, key: "secret-key" });
    expect(f.windows[0].hide).toHaveBeenCalled();
    f.app.emit("activate");
    await vi.waitFor(() => expect(f.windows[0].loadURL).toHaveBeenCalledWith("https://hub/"));
  });

  it("still lets the person delete a kept server from the reopened card", async () => {
    const f = fixture(true, remote);
    await f.ready();
    await f.handlers.get("setup:cloud-keep")!(f.setupEvent());
    f.main.showPendingCloud();
    expect(await f.handlers.get("setup:cloud-delete")!(f.setupEvent(), "hetzner", "token", 42)).toEqual({ ok: true });
    expect(f.cloud.deleteServer).toHaveBeenCalledWith("token", 42, { provider: "hetzner" });
    expect(f.main.config.cloudPending).toBeUndefined();
    expect(f.main.desktopSettings.state().server.pendingCloud).toBe(false);
  });

  it("does not let a hub page dismiss the pending server", async () => {
    const f = fixture(true, remote);
    f.main.init();
    const window = f.windows[0];
    expect(await f.handlers.get("setup:cloud-keep")!({ sender: window.webContents, senderFrame: window.webContents.mainFrame })).toBeNull();
    expect(f.main.config.cloudPending.dismissed).toBeUndefined();
  });

  it("only shows the pending server entry while the record exists", () => {
    const f = fixture();
    expect(f.main.desktopSettings.state().server.pendingCloud).toBe(false);
  });
});


describe("desktop startup migration ordering", () => {
  it("waits for services before creating windows or connecting, including activation and protocol events", async () => {
    let finish: () => void = () => {};
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const f = fixture(false, { mode: "remote", hubUrl: "https://hub", device: false }, gate);
    const ready = f.ready();
    f.app.emit("activate");
    f.app.emit("second-instance", {}, ["wisp://pair?id=p&s=s"]);
    expect(f.windows).toHaveLength(0);
    expect(f.engine.hubUp).not.toHaveBeenCalled();
    finish();
    await ready;
    await vi.waitFor(() => expect(f.windows[0].loadURL).toHaveBeenCalledWith("https://hub/#/settings/mobile"));
  });

  it.each(["wisp", "warren"])("opens pairing instructions for %s links without following their address", async (scheme) => {
    const f = fixture(false, { mode: "remote", hubUrl: "https://hub", device: false });
    await f.ready();
    await vi.waitFor(() => expect(f.windows[0].loadURL).toHaveBeenCalledWith("https://hub/"));
    const event = { preventDefault: vi.fn() };
    f.app.emit("open-url", event, `${scheme}://pair?id=p&s=s&u=https%3A%2F%2Funtrusted.example`);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(f.windows[0].loadURL).toHaveBeenLastCalledWith("https://hub/#/settings/mobile");
  });
});

describe("the window setup opens for a VM's sign-in", () => {
  it("is allowed, so setup stays where it is, and only ever shows Bubble AI", async () => {
    const f = fixture(false, { mode: "remote", hubUrl: "https://hub", device: false });
    await f.ready();
    await vi.waitFor(() => expect(f.windows[0].loadURL).toHaveBeenCalledWith("https://hub/"));
    const window = f.windows[0];
    const open = window.webContents.setWindowOpenHandler.mock.calls[0][0];
    expect(open({ url: "about:blank" })).toMatchObject({ action: "allow" });
    const child = { webContents: Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() }) };
    window.webContents.emit("did-create-window", child);
    const away = { preventDefault: vi.fn() };
    child.webContents.emit("will-navigate", away, "file:///etc/hosts");
    expect(away.preventDefault).toHaveBeenCalled();
    const hub = { preventDefault: vi.fn() };
    child.webContents.emit("will-navigate", hub, "https://hub/#/computers/cmp_1");
    expect(hub.preventDefault).not.toHaveBeenCalled();
  });
});

describe("a link for another app", () => {
  const open = async () => {
    const f = fixture(false, { mode: "remote", hubUrl: "https://hub", device: false });
    await f.ready();
    await vi.waitFor(() => expect(f.windows[0].loadURL).toHaveBeenCalledWith("https://hub/"));
    return { ...f, window: f.windows[0] };
  };
  it("goes to that app and leaves the page where it is, and says so when there's none", async () => {
    const f = await open();
    const url = "vnc://192.168.1.20";
    const e = { preventDefault: vi.fn() };
    f.window.webContents.emit("will-navigate", e, url);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(f.openExternal).toHaveBeenLastCalledWith(url);
    expect(f.showMessageBox).not.toHaveBeenCalled();
    f.openExternal.mockRejectedValueOnce(new Error("no application"));
    f.window.webContents.emit("will-navigate", e, url);
    await vi.waitFor(() => expect(f.showMessageBox).toHaveBeenCalledWith(f.window, expect.objectContaining({ detail: "Install a VNC viewer first, then try again." })));
  });

  it("that no browser can read doesn't leave the window blank", async () => {
    const f = await open();
    const navigationHistory = { canGoBack: vi.fn(() => true), goBack: vi.fn() };
    Object.assign(f.window.webContents, { navigationHistory });
    f.window.webContents.emit("did-navigate", {}, "https://hub/");
    expect(navigationHistory.goBack).not.toHaveBeenCalled();
    f.window.webContents.emit("did-navigate", {}, "about:blank#blocked");
    expect(navigationHistory.goBack).toHaveBeenCalledOnce();
    navigationHistory.canGoBack.mockReturnValue(false);
    f.window.loadURL.mockClear();
    f.window.webContents.emit("did-navigate", {}, "about:blank#blocked");
    expect(f.window.loadURL).toHaveBeenCalledWith("https://hub/");
  });
});

describe("personal screen control is removed", () => {
  const hubEvent = (f: ReturnType<typeof fixture>) => ({ sender: f.windows[0].webContents, senderFrame: f.windows[0].webContents.mainFrame });
  it("ignores legacy grants without changing local configuration or asking OS permissions", async () => {
    const f = fixture(); f.main.init(); Object.assign(f.cfg, { shareScreen: true, screenConsent: true });
    const before = { ...f.cfg };
    expect(await f.handlers.get("permissions:status")!(hubEvent(f))).toMatchObject({ screenOn: false });
    expect(f.showMessageBox).not.toHaveBeenCalled(); expect(f.cfg).toEqual(before);
    expect(await f.handlers.get("permissions:request")!(hubEvent(f), "screen")).toBeNull();
    // Accessibility is for working in this Mac's apps together: asking macOS for it changes nothing here
    expect(await f.handlers.get("permissions:request")!(hubEvent(f), "accessibility")).toBe("asked");
    expect(f.cfg).toEqual(before);
  });
  it("exposes pause and connection management but no screen or code switch", async () => {
    const f = fixture(); f.main.init(); Object.assign(f.cfg, { hub: "https://hub", token: "t", shareScreen: true });
    f.main.device.running.mockReturnValue(false); // another process connected in its place
    const device = () => f.main.desktopSettings.state().device;
    expect(device()).toMatchObject({ isDevice: true, on: false, paused: false });
    expect(Object.keys(device()).some((k) => /screen/i.test(k))).toBe(false);
    for (const action of ["shareScreen", "screenCode"]) expect(await f.main.desktopSettings.act(action, true)).toBeNull();
    expect(f.main.trayMenu().some((i: any) => /Use This Screen|Screen Code/.test(i.label ?? ""))).toBe(false);
    expect(f.main.trayMenu().some((i: any) => i.label === "Pause Agents on This Computer")).toBe(true);
    f.cfg.hub = "https://another-server";
    expect(device().isDevice).toBe(false);
  });
});

describe("this computer's switches when the workspace can't show them", () => {
  const settingsItem = (f: ReturnType<typeof fixture>) => f.main.trayMenu().find((i: any) => i.label === "Settings…");
  const pageUrl = new URL("../src/this-computer.html", import.meta.url).href;
  const from = (w: any) => ({ sender: w.webContents, senderFrame: w.webContents.mainFrame });

  it("opens the workspace's Settings when its page said it's ready and someone is signed in", () => {
    const f = fixture();
    f.main.init();
    f.listeners.get("desktop:workspace")!(from(f.windows[0]), "ready");
    settingsItem(f).click();
    expect(f.executeJavaScript).toHaveBeenCalledWith('location.hash = "#/settings"');
    expect(f.windows).toHaveLength(1);
    f.listeners.get("desktop:signed-in")!(from(f.windows[0]), true);
    settingsItem(f).click();
    expect(f.windows).toHaveLength(1);
  });

  it("opens the app's own This computer window when signed out, with no server, or with the server unreachable", () => {
    const f = fixture();
    f.main.init();
    // signed out: the workspace page said so
    f.listeners.get("desktop:signed-in")!(from(f.windows[0]), false);
    settingsItem(f).click();
    expect(f.windows).toHaveLength(2);
    expect(f.loadFile).toHaveBeenLastCalledWith(expect.stringMatching(/this-computer\.html$/));
    // a page that isn't the hub can't say who's signed in
    f.listeners.get("desktop:signed-in")!({ sender: {}, senderFrame: { url: "https://elsewhere/" } }, true);
    settingsItem(f).click();
    expect(f.windows).toHaveLength(2); // the same window comes forward
    expect(f.windows[1].focus).toHaveBeenCalled();

    // the hub unreachable: the main window shows the setup page
    const g = fixture();
    g.main.init();
    g.windows[0].webContents.mainFrame.url = new URL("../src/setup.html", import.meta.url).href;
    g.main.trayMenu().find((i: any) => i.label === "Settings…").click();
    expect(g.loadFile).toHaveBeenLastCalledWith(expect.stringMatching(/this-computer\.html$/));
    expect(g.executeJavaScript).not.toHaveBeenCalledWith('location.hash = "#/settings"');
  });

  it("answers the window's own page with this computer's state and changes, and nothing else", async () => {
    const f = fixture();
    f.main.init();
    f.listeners.get("desktop:signed-in")!(from(f.windows[0]), false);
    settingsItem(f).click();
    const local = f.windows[1];
    // its page loading: not yet the page
    expect(await f.handlers.get("this-computer:state")!(from(local))).toBeNull();
    local.webContents.mainFrame.url = pageUrl;
    const state = await f.handlers.get("this-computer:state")!(from(local));
    expect(state).toMatchObject({ device: expect.any(Object), updates: { auto: true } });
    expect(await f.handlers.get("this-computer:act")!(from(local), "autoUpdate", false)).toMatchObject({ updates: { auto: false } });
    expect(await f.handlers.get("this-computer:act")!(from(local), "nonsense", true)).toBeNull();
    // the hub's own page, or the page in another window, can't use it
    expect(await f.handlers.get("this-computer:state")!(from(f.windows[0]))).toBeNull();
    f.windows[0].webContents.mainFrame.url = pageUrl;
    expect(await f.handlers.get("this-computer:act")!(from(f.windows[0]), "autoUpdate", true)).toBeNull();
  });

  it("opens This computer instead of Settings once the workspace reports it failed to load", () => {
    const f = fixture();
    f.main.init();
    const report = (state: any, e = from(f.windows[0])) => f.listeners.get("desktop:workspace")!(e, state);
    report("failed");
    settingsItem(f).click();
    expect(f.windows).toHaveLength(2);
    expect(f.executeJavaScript).not.toHaveBeenCalledWith('location.hash = "#/settings"');
    // still loading (a hub that never answers keeps it so): This computer as well
    report("loading");
    settingsItem(f).click();
    expect(f.executeJavaScript).not.toHaveBeenCalledWith('location.hash = "#/settings"');
    // loaded after a retry: in-app Settings again
    report("ready");
    settingsItem(f).click();
    expect(f.executeJavaScript).toHaveBeenCalledWith('location.hash = "#/settings"');
  });

  it("keeps Settings in the workspace only once its page says it is ready", () => {
    const f = fixture();
    f.main.init();
    f.listeners.get("desktop:workspace")!(from(f.windows[0]), "ready");
    settingsItem(f).click();
    expect(f.executeJavaScript).toHaveBeenCalledWith('location.hash = "#/settings"');
    expect(f.windows).toHaveLength(1);
  });

  it("opens This computer for an older hub's page, which never says it's ready (its Settings lacks this computer's switches)", () => {
    const f = fixture();
    f.main.init();
    // signed in, as far as anyone knows, and on the hub: still not a page that has the switches
    f.listeners.get("desktop:signed-in")!(from(f.windows[0]), true);
    settingsItem(f).click();
    expect(f.executeJavaScript).not.toHaveBeenCalledWith('location.hash = "#/settings"');
    expect(f.windows).toHaveLength(2);
    expect(f.loadFile).toHaveBeenLastCalledWith(expect.stringMatching(/this-computer\.html$/));
  });

  it("ignores workspace reports from other senders and invalid values", () => {
    const f = fixture();
    f.main.init();
    const report = f.listeners.get("desktop:workspace")!;
    // another page can't say this one is ready
    report({ sender: {}, senderFrame: { url: "https://elsewhere/" } }, "ready");
    settingsItem(f).click();
    expect(f.executeJavaScript).not.toHaveBeenCalledWith('location.hash = "#/settings"');
    expect(f.windows).toHaveLength(2);
    f.windows[1].close();
    report(from(f.windows[0]), "ready");
    report({ sender: {}, senderFrame: { url: "https://elsewhere/" } }, "failed");
    report(from(f.windows[0]), "broken");
    report(from(f.windows[0]), true);
    report(from(f.windows[0]), undefined);
    settingsItem(f).click();
    expect(f.windows).toHaveLength(2); // no new This computer window
    expect(f.executeJavaScript).toHaveBeenCalledWith('location.hash = "#/settings"');
  });

  it("forgets the page's ready report when the main window loads a new page", () => {
    const f = fixture();
    f.main.init();
    f.main.realWindow(); // the one createWindow makes, with its navigation listener
    const main = f.windows[1];
    f.listeners.get("desktop:workspace")!(from(main), "ready");
    main.webContents.emit("did-navigate");
    // the new page hasn't said it's ready (it may be an older hub's): This computer
    settingsItem(f).click();
    expect(f.executeJavaScript).not.toHaveBeenCalledWith('location.hash = "#/settings"');
    expect(f.windows).toHaveLength(3);
    f.windows[2].close();
    f.listeners.get("desktop:workspace")!(from(main), "ready");
    settingsItem(f).click();
    expect(f.executeJavaScript).toHaveBeenCalledWith('location.hash = "#/settings"');
    expect(f.windows).toHaveLength(3);
  });

  it("forgets the page's ready report when switching servers", () => {
    const f = fixture();
    f.main.init();
    f.listeners.get("desktop:workspace")!(from(f.windows[0]), "ready");
    try { f.main.switchTo({ mode: "remote", hub: "https://hub" }); } catch {}
    f.main.init();
    const main = f.windows[1];
    // the other server's page hasn't said it's ready yet
    settingsItem(f).click();
    expect(f.executeJavaScript).not.toHaveBeenCalledWith('location.hash = "#/settings"');
    f.listeners.get("desktop:workspace")!(from(main), "ready");
    settingsItem(f).click();
    expect(f.executeJavaScript).toHaveBeenCalledWith('location.hash = "#/settings"');
  });

  it("opens the This computer window from the workspace's error screen, for the hub's windows only", () => {
    const f = fixture();
    f.main.init();
    const open = f.listeners.get("desktop:this-computer")!;
    open({ sender: {}, senderFrame: { url: "https://elsewhere/" } });
    expect(f.windows).toHaveLength(1);
    open(from(f.windows[0]));
    expect(f.windows).toHaveLength(2);
    expect(f.loadFile).toHaveBeenLastCalledWith(expect.stringMatching(/this-computer\.html$/));
  });

  it("answers update calls from the window's own page only", async () => {
    const f = fixture();
    f.main.init();
    f.listeners.get("desktop:signed-in")!(from(f.windows[0]), false);
    settingsItem(f).click();
    const local = f.windows[1];
    for (const c of ["status", "check", "restart"]) expect(await f.handlers.get(`this-computer:updates-${c}`)!(from(local))).toBeNull();
    local.webContents.mainFrame.url = pageUrl;
    expect(await f.handlers.get("this-computer:updates-status")!(from(local))).toMatchObject({ state: "current" });
    expect(await f.handlers.get("this-computer:updates-check")!(from(local))).toMatchObject({ state: "checking" });
    await f.handlers.get("this-computer:updates-restart")!(from(local));
    expect(f.updater.restart).toHaveBeenCalledOnce();
    f.updater.restart.mockClear();
    // the hub's page (even at the same file URL) and unknown senders get nothing
    f.windows[0].webContents.mainFrame.url = pageUrl;
    for (const c of ["status", "check", "restart"]) {
      expect(await f.handlers.get(`this-computer:updates-${c}`)!(from(f.windows[0]))).toBeNull();
      expect(await f.handlers.get(`this-computer:updates-${c}`)!({ sender: {}, senderFrame: { url: "https://elsewhere/" } })).toBeNull();
    }
    expect(f.updater.restart).not.toHaveBeenCalled();
  });

  it("opens from the setup page's unreachable screen", async () => {
    const f = fixture();
    f.main.init();
    await f.handlers.get("setup:this-computer")!(f.setupEvent());
    expect(f.loadFile).toHaveBeenLastCalledWith(expect.stringMatching(/this-computer\.html$/));
  });

  it("a page can have the app ask about commands on this computer, but never answer", async () => {
    const f = fixture();
    f.main.init();
    const call = (e: object) => f.handlers.get("commands:allow")!(e);
    const page = { sender: f.windows[0].webContents, senderFrame: f.windows[0].webContents.mainFrame };
    // not a device of this Bubble AI: nothing to ask about
    f.cfg.hub = "https://another-server";
    expect(await call(page)).toBe(false);
    Object.assign(f.cfg, { hub: "https://hub", token: "t" });
    f.showMessageBox.mockResolvedValue({ response: 1 });
    // asked twice at once, it's one question
    expect(await Promise.all([call(page), call(page)])).toEqual([false, false]);
    expect(f.showMessageBox).toHaveBeenCalledOnce();
    expect(f.cfg.ownCommands).toBeUndefined();
    f.showMessageBox.mockResolvedValue({ response: 0 });
    expect(await call(page)).toBe(true);
    expect(f.cfg.ownCommands).toBe(true);
    expect(await call(page)).toBe(true);
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
    // the menu turns it off without a question, and another site's page gets nothing
    const item = (f.main.trayMenu() as { label?: string; click?: (i: { checked: boolean }) => void }[]).find((i) => i.label === "Let Me Run Commands from Bubble AI")!;
    item.click!({ checked: false });
    expect(f.cfg.ownCommands).toBe(false);
    f.windows[0].webContents.mainFrame.url = "https://elsewhere.example/";
    expect(await call(page)).toBe(false);
  });

  it("a page can have the app ask about full access for one agent, never on its own window, and never answer", async () => {
    const f = fixture();
    f.main.init();
    const call = (e: object, o: object = { agentId: "agt_1", name: "Scout", approvalId: "apr_1" }) => f.handlers.get("device:full-access")!(e, o);
    const page = { sender: f.windows[0].webContents, senderFrame: f.windows[0].webContents.mainFrame };
    // a device of another Bubble AI, another window's page, or no agent: no question
    expect(await call(page)).toBeNull();
    Object.assign(f.cfg, { hub: "https://hub", token: "t" });
    expect(await call({ sender: {}, senderFrame: { url: "https://hub/" } })).toBeNull();
    expect(await call(page, { name: "Scout" })).toBeNull();
    expect(f.showMessageBox).not.toHaveBeenCalled();
    f.showMessageBox.mockResolvedValueOnce({ response: 2 });
    // asked twice at once, it's one question
    expect(await Promise.all([call(page), call(page)])).toEqual([null, null]);
    expect(f.showMessageBox).toHaveBeenCalledOnce();
    // a sheet on the hub's page could be covered by it
    expect(f.showMessageBox.mock.calls[0]).toEqual([expect.objectContaining({ message: expect.stringMatching(/^Give Scout full access to this /) })]);
    expect(f.cfg.fullAccess).toBeUndefined();
    f.showMessageBox.mockResolvedValueOnce({ response: 0 });
    expect(await call(page)).toBe("job");
    expect(f.cfg.fullAccess).toMatchObject({ agt_1: { until: "job", approvalId: "apr_1" } });
    // it went to another Bubble AI while the question was up: that yes was for the one before
    f.showMessageBox.mockImplementationOnce(async () => { f.cfg.hub = "https://another-server"; return { response: 0 }; });
    expect(await call(page, { agentId: "agt_2", name: "Ada" })).toBeNull();
    expect(f.cfg.fullAccess).not.toHaveProperty("agt_2");
  });

  it("full access turns on only with a yes to the app's own question, and off without one", async () => {
    const f = fixture();
    f.main.init();
    Object.assign(f.cfg, { hub: "https://hub", token: "t" });
    const item = () => (f.main.trayMenu() as { label?: string; visible?: boolean; checked?: boolean; click?: (i: { checked: boolean }) => void }[]).find((i) => i.label === "Allow Full Access on This Computer")!;
    expect(item()).toMatchObject({ visible: true, checked: false });
    f.showMessageBox.mockResolvedValue({ response: 1 });
    item().click!({ checked: true });
    await vi.waitFor(() => expect(f.showMessageBox).toHaveBeenCalledOnce());
    expect(f.showMessageBox.mock.calls[0][0].message).toMatch(/^Allow full access on /);
    await new Promise((r) => setTimeout(r, 0));
    expect(f.cfg.allowFullAccess).toBeUndefined();
    f.showMessageBox.mockResolvedValue({ response: 0 });
    item().click!({ checked: true });
    await vi.waitFor(() => expect(item().checked).toBe(true));
    // off is off for everyone: what one agent was given goes with it
    Object.assign(f.cfg, { fullAccess: { agt_1: { until: "off", at: "2026-12-26T00:00:00.000Z" } } });
    item().click!({ checked: false });
    expect(f.cfg).toMatchObject({ allowFullAccess: false, fullAccessOff: true });
    expect(f.cfg.fullAccess).toBeUndefined();
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
  });
});

describe("Download in the desktop app", () => {
  const hubEvent = (f: ReturnType<typeof fixture>) => ({ sender: f.windows[0].webContents, senderFrame: f.windows[0].webContents.mainFrame });

  it("saves the hub page's file into Downloads and answers with the name it got", async () => {
    const f = fixture();
    f.main.init();
    const bytes = new Uint8Array([80, 75, 3, 4]).buffer;
    expect(await f.handlers.get("file:save")!(hubEvent(f), "site files.zip", bytes)).toBe("site files.zip");
    expect(f.downloads.saveFile).toHaveBeenCalledWith("/desktop-test", "site files.zip", Buffer.from([80, 75, 3, 4]));
    expect(f.downloadFinished).toHaveBeenCalledWith("/desktop-test/site files.zip");
  });

  it("says so when the file couldn't be written", async () => {
    const f = fixture();
    f.main.init();
    f.downloads.saveFile.mockRejectedValueOnce(new Error("EACCES"));
    expect(await f.handlers.get("file:save")!(hubEvent(f), "a.zip", new Uint8Array([1]).buffer)).toBeNull();
  });

  it("saves from a pop-out chat window's own page too, but never hands it this computer's settings beyond what its message box shows", async () => {
    const f = fixture();
    f.main.init();
    f.main.chatWindows.open({ agentId: null, channelId: "c1", call: false, files: [] });
    const chat = f.windows[1];
    chat.webContents.mainFrame.url = "https://hub/?compact=1#/c/c1";
    const from = { sender: chat.webContents, senderFrame: chat.webContents.mainFrame };
    expect(await f.handlers.get("file:save")!(from, "a.zip", new Uint8Array([1]).buffer)).toBe("a.zip");
    expect(Object.keys(await f.handlers.get("desktop-settings:state")!(from)).sort()).toEqual(["privacy", "shortcuts"]);
    expect(await f.handlers.get("removal:available")!(from)).toBe(false);
    // a pop-out that wandered off the hub gets nothing
    chat.webContents.mainFrame.url = "https://elsewhere.example/";
    expect(await f.handlers.get("file:save")!(from, "b.zip", new Uint8Array([1]).buffer)).toBeNull();
  });

  it("refuses pages other than the hub, and anything that isn't bytes", async () => {
    const f = fixture();
    f.main.init();
    const window = f.windows[0];
    window.webContents.mainFrame.url = "https://elsewhere.example/";
    expect(await f.handlers.get("file:save")!(hubEvent(f), "a.zip", new Uint8Array([1]).buffer)).toBeNull();
    window.webContents.mainFrame.url = "https://hub/";
    expect(await f.handlers.get("file:save")!(hubEvent(f), "a.zip", "not bytes")).toBeNull();
    expect(f.downloads.saveFile).not.toHaveBeenCalled();
  });

  it("sends every other download straight to Downloads once the app is ready", async () => {
    const f = fixture();
    await f.ready();
    expect(f.downloads.handleDownloads).toHaveBeenCalledWith(f.defaultSession, expect.any(Function), expect.any(Function));
    const [, dir, done] = f.downloads.handleDownloads.mock.calls[0] as unknown as [unknown, () => string, (file: string, ok: boolean) => void];
    expect(dir()).toBe("/desktop-test");
    done("/desktop-test/x.zip", false);
    expect(f.showNotification).toHaveBeenCalled();
  });
});

describe("agents using this computer, from its page", () => {
  const paired = () => {
    const f = fixture();
    f.main.init();
    Object.assign(f.cfg, { hub: "https://hub", token: "t", nodeId: "node_1" });
    const window = f.windows[0];
    return { f, hub: { sender: window.webContents, senderFrame: window.webContents.mainFrame } };
  };
  const pause = (f: ReturnType<typeof fixture>, e: object, on: unknown) => f.handlers.get("device:pause")!(e, on);

  it("says which device this is, to the hub it's a device of and nobody else", async () => {
    const { f, hub } = paired();
    expect(await f.handlers.get("device:id")!(hub)).toBe("node_1");
    expect(await f.handlers.get("device:id")!({ sender: hub.sender, senderFrame: { url: "https://hub/" } })).toBeNull();
    expect(await f.handlers.get("device:id")!(f.setupEvent())).toBeNull();
    f.windows[0].webContents.mainFrame.url = "https://hub/";
    Object.assign(f.cfg, { hub: "https://other" });
    expect(await f.handlers.get("device:id")!(hub)).toBeNull();
  });

  it("stops agents at once, and lets them back only after a yes in the app's own window", async () => {
    const { f, hub } = paired();
    expect(await pause(f, hub, true)).toBe(true);
    expect(f.cfg.paused).toBe(true);
    expect(f.question).not.toHaveBeenCalled();

    f.question.mockResolvedValueOnce(false);
    expect(await pause(f, hub, false)).toBe(true);
    expect(f.cfg.paused).toBe(true);
    f.question.mockResolvedValueOnce(true);
    expect(await pause(f, hub, false)).toBe(false);
    expect(f.cfg.paused).toBe(false);
    // already so: nothing to ask
    expect(await pause(f, hub, false)).toBe(false);
    expect(f.question.mock.calls).toEqual([["Let agents use this computer again?", "Let them"], ["Let agents use this computer again?", "Let them"]]);
    // never a sheet on the hub's page: that one it could cover, and a Return being typed would answer it
    expect(f.showMessageBox).not.toHaveBeenCalled();
  });

  it("ignores other pages, frames, other hubs' devices and anything but yes or no", async () => {
    const { f, hub } = paired();
    f.cfg.paused = true;
    f.question.mockResolvedValue(true);
    for (const e of [{ sender: hub.sender, senderFrame: { url: "https://hub/" } }, f.setupEvent()]) await pause(f, e, false);
    f.windows[0].webContents.mainFrame.url = "https://hub/";
    for (const odd of ["false", 0, null, undefined]) await pause(f, hub, odd);
    f.cfg.hub = "https://other";
    await pause(f, hub, false);
    expect(f.cfg.paused).toBe(true);
    expect(f.question).not.toHaveBeenCalled();
  });
});

describe("call listening IPC", () => {
  it("answers the hub's own page and nothing else", async () => {
    const f = fixture();
    f.main.init();
    const window = f.windows[0];
    const hub = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
    expect(await f.handlers.get("listen:start")!(hub, { language: "en-US" })).toEqual({ id: 1 });
    expect(await f.handlers.get("listen:audio")!(hub, 1, new Uint8Array(2))).toBe(true);
    const frame = { sender: window.webContents, senderFrame: { url: "https://hub/" } };
    expect(await f.handlers.get("listen:start")!(frame, {})).toBeNull();
    const setup = f.setupEvent();
    expect(await f.handlers.get("listen:start")!(setup, {})).toBeNull();
    expect(await f.handlers.get("listen:audio")!(setup, 1, new Uint8Array(2))).toBe(false);
    expect(f.listen.start).toHaveBeenCalledTimes(1);
    expect(f.listen.audio).toHaveBeenCalledTimes(1);
  });
  it("stops listening when the page reloads, crashes or is closed, but not on a hash change", () => {
    const f = fixture();
    f.main.createWindow();
    const window = f.windows[0];
    window.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    window.webContents.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
    expect(f.listen.stopAll).not.toHaveBeenCalled();
    window.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    expect(f.listen.stopAll).toHaveBeenCalledTimes(1);
    window.webContents.emit("render-process-gone");
    expect(f.listen.stopAll).toHaveBeenCalledTimes(2);
    window.emit("close", { preventDefault: vi.fn() });
    expect(f.listen.stopAll).toHaveBeenLastCalledWith(expect.stringContaining("window was closed"));
    window.webContents.emit("destroyed");
    expect(f.listen.stopAll).toHaveBeenCalledTimes(4);
  });
});

describe("the tray's switches in Bubble AI's own Settings", () => {
  const hubEvent = (f: ReturnType<typeof fixture>) => ({ sender: f.windows[0].webContents, senderFrame: f.windows[0].webContents.mainFrame });

  it("answers only the hub's own page", async () => {
    const f = fixture();
    f.main.init();
    f.windows[0].webContents.mainFrame.url = "https://elsewhere.example/";
    expect(await f.handlers.get("desktop-settings:state")!(hubEvent(f))).toBeNull();
    expect(await f.handlers.get("desktop-settings:act")!(hubEvent(f), "paused", true)).toBeNull();
    expect(f.cfg.paused).toBeUndefined();
  });

  it("reports this computer as the tray did, and changes its switches in node.json", async () => {
    const f = fixture();
    f.main.init();
    f.cfg.hub = "https://hub";
    f.main.byApp();
    const state = await f.handlers.get("desktop-settings:state")!(hubEvent(f));
    expect(state.device).toMatchObject({ isDevice: true, on: true, service: false, canConnect: true });
    expect(state.device.status).toBe(f.main.deviceLine());
    const after = await f.handlers.get("desktop-settings:act")!(hubEvent(f), "paused", true);
    expect(f.cfg.paused).toBe(true);
    expect(after.device.paused).toBe(true);
    // fewer updates is less safe: the page can't do that by itself
    f.question.mockResolvedValueOnce(false);
    expect((await f.handlers.get("desktop-settings:act")!(hubEvent(f), "autoUpdate", false)).updates.auto).toBe(true);
    f.question.mockResolvedValueOnce(true);
    await f.handlers.get("desktop-settings:act")!(hubEvent(f), "autoUpdate", false);
    expect(f.savedConfig().autoUpdate).toBe(false);
    expect(await f.handlers.get("desktop-settings:act")!(hubEvent(f), "autoUpdate", "no")).toBeNull();
  });

  it("lets agents back only after a yes in the app's own question, even from Settings", async () => {
    const f = fixture();
    f.main.init();
    Object.assign(f.cfg, { hub: "https://hub", paused: true });
    f.main.byApp();
    f.question.mockResolvedValueOnce(false);
    expect((await f.handlers.get("desktop-settings:act")!(hubEvent(f), "paused", false)).device.paused).toBe(true);
    f.question.mockResolvedValueOnce(true);
    expect((await f.handlers.get("desktop-settings:act")!(hubEvent(f), "paused", false)).device.paused).toBe(false);
    expect(f.question).toHaveBeenCalledTimes(2);
  });
});

describe("the launcher: the menu bar icon and the desktop bubble share one small menu", () => {
  const hubEvent = (f: ReturnType<typeof fixture>) => ({ sender: f.windows[0].webContents, senderFrame: f.windows[0].webContents.mainFrame });
  const labels = (items: any[]) => items.map((i) => (i.type === "separator" ? "—" : i.label));

  it("holds only the launcher: Point and Chat, voice, your agents, the bubble, Bubble, Settings and Quit", () => {
    const f = fixture();
    f.main.init();
    f.main.device.running.mockReturnValue(false); // no device here: nothing for agents to switch
    expect(labels(f.main.trayMenu())).toEqual(["Point and Chat…", "Start Voice Chat", "—", "Ada", "—", "Hide Bubble on Desktop", "Open Bubble AI", "Settings…", "Quit Bubble AI"]);
    // nobody to show it for (this fixture's bubble has no agents yet): there, but off
    expect(f.main.trayMenu().find((i: any) => i.id === "bubble").enabled).toBe(false);
    const ada = f.main.trayMenu().find((i: any) => i.label === "Ada");
    expect(ada.icon).toEqual({ dot: true });
    // the device, the server and the switches moved to Settings
    expect(labels(f.main.trayMenu()).some((l) => /Screen|Pause|Connect|Logs|Update/.test(l))).toBe(false);
  });

  it("adds the switches for this computer's agents above Open while it's a device, and never to the bubble's popup", () => {
    const f = fixture();
    f.main.init();
    Object.assign(f.cfg, { hub: "https://hub", token: "t" });
    expect(labels(f.main.trayMenu())).toEqual(["Point and Chat…", "Start Voice Chat", "—", "Ada", "—", "Hide Bubble on Desktop", "—", "Let Me Run Commands from Bubble AI", "Allow Full Access on This Computer", "Pause Agents on This Computer", "—", "Open Bubble AI", "Settings…", "Quit Bubble AI"]);
    f.buddyGiven[0].launcher({}, () => {});
    // over the bubble there's its chat too, and with one agent nobody else to change it to
    expect(labels(f.popups[0].items)).toEqual(["Point and Chat…", "Start Voice Chat", "Open Chat", "—", "Hide Bubble on Desktop", "Open Bubble AI", "Settings…", "Quit Bubble AI"]);
  });

  // this fixture is a Linux computer
  it("takes no keys for the whole computer on Linux by itself, and shows none in the menu", async () => {
    const f = fixture();
    await f.ready();
    expect(f.globalShortcut.register).not.toHaveBeenCalled();
    expect(f.main.trayMenu()[0].label).toBe("Point and Chat…");
    expect(f.main.trayMenu()[0].accelerator).toBeUndefined();
  });

  it("takes the keys their person set, shows them in the menu, and gives them back on quit", async () => {
    const f = fixture(false, { shortcuts: { point: "Alt+K" } });
    await f.ready();
    expect(f.globalShortcut.register.mock.calls).toEqual([["Alt+K", expect.any(Function)]]);
    expect(f.main.trayMenu()[0]).toMatchObject({ accelerator: "Alt+K", registerAccelerator: false });
    f.app.emit("will-quit");
    expect(f.globalShortcut.unregisterAll).toHaveBeenCalled();
    // none when another app has them
    const none = fixture(false, { shortcuts: { point: "Alt+K" } });
    none.globalShortcut.register.mockReturnValue(false);
    await none.ready();
    expect(none.main.trayMenu()[0].label).toBe("Point and Chat…");
    expect(none.main.trayMenu()[0].accelerator).toBeUndefined();
  });

  it("keeps Stop at the top of the menu while an agent works on this computer", () => {
    const f = fixture();
    f.main.init();
    f.work.menu = () => [{ label: "Stop Ada on This Mac" }, { type: "separator" }] as never[];
    expect(labels(f.main.trayMenu()).slice(0, 3)).toEqual(["Stop Ada on This Mac", "—", "Point and Chat…"]);
  });

  it("starts a call in the main window, whose page holds the microphone and the voice", async () => {
    const f = fixture();
    f.main.init();
    f.main.trayMenu().find((i: any) => i.label === "Start Voice Chat").click();
    expect(f.windows).toHaveLength(1);
    expect(await f.handlers.get("launcher:take")!(hubEvent(f))).toMatchObject({ agentId: "ada", call: true });
  });

  it("opens an agent in a small chat window of its own", async () => {
    const f = fixture();
    f.main.init();
    f.main.trayMenu().find((i: any) => i.label === "Ada").click();
    const chat = f.windows[1];
    expect(chat.loadURL).toHaveBeenCalledWith("https://hub/?compact=1#/");
    const take = await f.handlers.get("chat-window:take")!({ sender: chat.webContents, senderFrame: chat.webContents.mainFrame });
    expect(take).toEqual({ request: { agentId: "ada", channelId: null, call: false, files: [], route: null }, pinned: false });
    // the same agent again: the same window
    f.main.trayMenu().find((i: any) => i.label === "Ada").click();
    expect(f.windows).toHaveLength(2);
    expect(f.main.chatWindows.count()).toBe(1);
  });

  it("expands a chat into the main window, whose page takes the request once, only from the hub", async () => {
    const f = fixture();
    f.main.init();
    f.main.openInMain({ channelId: "c1" });
    expect(await f.handlers.get("launcher:take")!({ sender: {}, senderFrame: { url: "https://elsewhere/" } })).toBeNull();
    expect(await f.handlers.get("launcher:take")!(hubEvent(f))).toEqual({ agentId: null, channelId: "c1", call: false, files: [], route: null });
    expect(await f.handlers.get("launcher:take")!(hubEvent(f))).toBeNull();
  });

  it("expands a pop-out's thread into the main window at that thread, not the chat's top", async () => {
    const f = fixture();
    f.main.init();
    f.main.chatWindows.open({ agentId: null, channelId: "c1", call: false, files: [] });
    const chat = f.windows[1];
    chat.webContents.mainFrame.url = "https://hub/?compact=1#/c/c1/t/t1";
    f.listeners.get("chat-window:expand")!({ sender: chat.webContents, senderFrame: chat.webContents.mainFrame }, "#/c/c1/t/t1");
    expect(await f.handlers.get("launcher:take")!(hubEvent(f))).toEqual({ agentId: null, channelId: "c1", call: false, files: [], route: "#/c/c1/t/t1" });
    // an address in another chat never rides along
    f.main.openInMain({ channelId: "c1", route: "#/c/c2/t/t1" });
    expect(await f.handlers.get("launcher:take")!(hubEvent(f))).toMatchObject({ channelId: "c1", route: null });
  });

  it("passes the replies a pop-out's composers picked to the main window's page, checked again", async () => {
    const f = fixture();
    f.main.init();
    f.main.chatWindows.open({ agentId: null, channelId: "c1", call: false, files: [] });
    const chat = f.windows[1];
    chat.webContents.mainFrame.url = "https://hub/?compact=1#/c/c1";
    const replyTo = { id: "m1", name: "Ada", snippet: "hi" };
    f.listeners.get("chat-window:expand")!({ sender: chat.webContents, senderFrame: chat.webContents.mainFrame }, "#/c/c1", { replies: [{ threadId: null, replyTo }, { threadId: 3, replyTo }] });
    expect(await f.handlers.get("launcher:take")!(hubEvent(f))).toEqual({ agentId: null, channelId: "c1", call: false, files: [], route: "#/c/c1", replies: [{ threadId: null, replyTo }] });
    // without a chat, nothing to reply in
    f.main.openInMain({ agentId: "ada", replies: [{ threadId: null, replyTo }] });
    expect(await f.handlers.get("launcher:take")!(hubEvent(f))).not.toHaveProperty("replies");
  });

  it("closes the old server's pop-outs and drops what was about to open when switching servers", async () => {
    const f = fixture();
    f.main.init();
    f.main.chatWindows.open({ agentId: "ada", channelId: null, call: false, files: [] });
    expect(f.main.chatWindows.count()).toBe(1);
    f.main.openInMain({ channelId: "c1" });
    // Create or Join Another Server: the main window shows setup, and a new server is made
    const main = f.windows[0];
    main.webContents.mainFrame.url = new URL("../src/setup.html", import.meta.url).href;
    expect(await f.handlers.get("setup:create")!({ sender: main.webContents, senderFrame: main.webContents.mainFrame })).toEqual({ ok: true });
    expect(f.main.chatWindows.count()).toBe(0);
    expect(f.windows[1].close).toHaveBeenCalled();
    f.windows[0].webContents.mainFrame.url = "http://localhost:4747/";
    expect(await f.handlers.get("launcher:take")!(hubEvent(f))).toBeNull();
  });

  it("shows or hides the bubble from the menu, while the Desk buddy item is added", () => {
    const f = fixture();
    f.main.init();
    f.buddy.state.mockReturnValue({ available: true, shown: true, agentId: null, agents: [], overFullscreen: null });
    const item = f.main.trayMenu().find((i: any) => i.label === "Hide Bubble on Desktop");
    item.click();
    expect(f.buddy.set).toHaveBeenCalledWith({ shown: false });
    f.buddy.state.mockReturnValue({ available: true, shown: false, agentId: null, agents: [], overFullscreen: null });
    expect(labels(f.main.trayMenu())).toContain("Show Bubble on Desktop");
  });
});

describe("an app newer than its server, whose page knows no small chats", () => {
  const UPDATE = "Update your Bubble AI server first";
  /** Signed in, with the main window's page as it comes: `agents` is what every page sends once it's up. */
  function setup() {
    const f = fixture();
    f.main.realWindow();
    f.main.openHub("https://hub/");
    const main = f.windows[0] as any;
    const page = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
    const agents = (...more: unknown[]) => f.listeners.get("buddy:agents")!(page, [{ id: "ada", name: "Ada" }], "ada", ...more);
    const row = (label: string) => f.main.trayMenu().find((i: any) => i.label === label).click();
    const said = () => f.notes.map((n) => n.options.title);
    const start = vi.spyOn(f.main.pointer, "start").mockResolvedValue(false);
    /** the addresses the main window's page was sent to */
    const went = () => (f.executeJavaScript.mock.calls as unknown as [string][]).map(([js]) => js).filter((js) => js.startsWith("location.hash"));
    main.show.mockClear();
    return { f, main, page, agents, row, said, start, went };
  }
  const dm = (f: ReturnType<typeof fixture>, answer: object | null) =>
    f.fetch.mockImplementation((async () => (answer ? { ok: true, json: async () => answer } : { ok: false })) as never);

  it("opens an agent's chat in the main window, never squeezed into a small one", async () => {
    const { f, main, agents, row, went, said } = setup();
    agents();
    dm(f, { id: "ch_9" });
    row("Ada");
    await vi.waitFor(() => expect(went()).toEqual(['location.hash = "#/c/ch_9"']));
    expect(f.fetch).toHaveBeenCalledExactlyOnceWith(new URL("https://hub/api/dm/ada"), expect.objectContaining({ method: "POST", headers: { authorization: "Bearer session-token" } }));
    expect(main.show).toHaveBeenCalled();
    // without an answer, that agent's own page
    dm(f, null);
    row("Ada");
    await vi.waitFor(() => expect(went().at(-1)).toBe('location.hash = "#/agents/ada"'));
    // a message on its bubble, which opens where it was said
    f.buddyGiven[0].open("#/c/ch_9/t/m1");
    await vi.waitFor(() => expect(went().at(-1)).toBe('location.hash = "#/c/ch_9/t/m1"'));
    expect(f.windows).toHaveLength(1);
    expect(said()).toEqual([]);
  });

  it("does the same for the keys that open the bubble's chat", async () => {
    const { f, went } = setup();
    f.main.config.shortcuts = { chat: "Alt+Shift+Space" };
    await f.ready();
    const at = f.windows.length;
    const { webContents } = f.windows.at(-1)!;
    f.listeners.get("buddy:agents")!({ sender: webContents, senderFrame: webContents.mainFrame }, [], null);
    dm(f, { id: "ch_9" });
    (f.globalShortcut.register.mock.calls as unknown as [string, () => void][]).find(([k]) => k === "Alt+Shift+Space")![1]();
    await vi.waitFor(() => expect(went()).toEqual(['location.hash = "#/c/ch_9"']));
    expect(f.windows).toHaveLength(at);
  });

  it("says to update the server first for Point and Chat and a voice chat, and opens nothing", () => {
    const { f, main, agents, row, said, start } = setup();
    agents();
    row("Point and Chat…");
    row("Start Voice Chat");
    // "Hey Bubble" is a voice chat too
    f.woken.given.onWoke();
    expect(said()).toEqual([UPDATE, UPDATE, UPDATE]);
    expect(f.notes.map((n) => n.options.body)).toEqual([expect.stringMatching(/^Point and Chat works/), expect.stringMatching(/^Voice chat works/), expect.stringMatching(/^Voice chat works/)]);
    expect(start).not.toHaveBeenCalled();
    expect(f.windows).toHaveLength(1);
    expect(main.show).not.toHaveBeenCalled();
    expect(f.askGiven[0].older()).toBe(true);
  });

  it("goes by what the page says: with a newer server, and while it hasn't said anything, all is as always", async () => {
    // still loading, asleep or out of reach: no word yet
    const before = setup();
    before.row("Point and Chat…");
    before.row("Start Voice Chat");
    before.row("Ada");
    expect(before.start).toHaveBeenCalledOnce();
    expect(before.f.windows).toHaveLength(2);
    expect(before.said()).toEqual([]);
    expect(before.f.askGiven[0].older()).toBe(false);
    // a newer page always gives the third value, signed out and before the Desk buddy is added too
    for (const on of [true, false]) {
      const { f, main, page, agents, row, said, start } = setup();
      agents(on);
      row("Point and Chat…");
      row("Start Voice Chat");
      row("Ada");
      expect(start).toHaveBeenCalledOnce();
      expect(await f.handlers.get("launcher:take")!(page)).toMatchObject({ agentId: "ada", call: true });
      expect(f.windows).toHaveLength(2);
      expect(said()).toEqual([]);
      // nor is another window's page believed
      f.listeners.get("buddy:agents")!({ sender: f.windows[1].webContents, senderFrame: { url: "https://hub/" } }, [], null);
      row("Point and Chat…");
      expect(start).toHaveBeenCalledTimes(2);
      expect(main.isDestroyed()).toBe(false);
    }
  });

  it("starts over with each page, so the message is gone once the server was updated", () => {
    const { main, agents, row, said, start } = setup();
    agents();
    row("Point and Chat…");
    expect(said()).toEqual([UPDATE]);
    main.webContents.emit("did-navigate", {}, "https://hub/");
    row("Point and Chat…");
    agents(false);
    row("Point and Chat…");
    expect(said()).toEqual([UPDATE]);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("puts right what was begun before its page was up", async () => {
    const { f, main, agents, row, said, went } = setup();
    dm(f, { id: "ch_9" });
    row("Ada");
    const small = f.windows[1];
    row("Start Voice Chat");
    vi.spyOn(f.main.pointer, "isOpen").mockReturnValue(true);
    const cancel = vi.spyOn(f.main.pointer, "cancel");
    main.show.mockClear();
    agents();
    expect(small.close).toHaveBeenCalled();
    expect(f.main.chatWindows.count()).toBe(0);
    expect(cancel).toHaveBeenCalledOnce();
    expect(main.show).toHaveBeenCalled();
    expect(f.notes.map((n) => n.options.body.split(" works")[0])).toEqual(["Point and Chat", "Voice chat"]);
    // said once, not again each time the page sends its agents
    agents();
    expect(said()).toHaveLength(2);
    expect(went()).toEqual([]);
  });
});

describe("things pointed at go to whoever asked", () => {
  const picks = (n: number) => [{ pick: { id: `p${n}`, n }, image: Buffer.from([n]) }];
  const rect = { x: 100, y: 100, width: 40, height: 20 };
  const hubEvent = (f: ReturnType<typeof fixture>) => ({ sender: f.windows[0].webContents, senderFrame: f.windows[0].webContents.mainFrame });
  const chatEvent = (w: any) => ({ sender: w.webContents, senderFrame: w.webContents.mainFrame });
  const take = async (f: ReturnType<typeof fixture>) => f.handlers.get("launcher:take")!(hubEvent(f));
  /** What waits for an answer to go out first. */
  const after = () => new Promise((r) => setImmediate(r));
  function started() {
    const f = fixture();
    f.main.init();
    const main = f.windows[0] as any;
    main.isFocused = () => true;
    main.focus.mockClear();
    main.show.mockClear();
    return { f, main };
  }

  it("from the keys, the bubble or a menu: a pinned small chat beside the last pick, with the pictures as picks", async () => {
    const { f, main } = started();
    f.main.deliverPicks({ picks: picks(1), rect, channelId: null, agentId: null, from: null, focused: null });
    const chat = f.windows[1];
    expect(chat.options).toMatchObject({ alwaysOnTop: true });
    const request = (await f.handlers.get("chat-window:take")!(chatEvent(chat)));
    expect(request).toEqual({ request: { agentId: "ada", channelId: null, call: false, files: [], route: null, picks: picks(1) }, pinned: true });
    expect(await take(f)).toBeNull();
    expect(main.show).not.toHaveBeenCalled();
  });

  const callIn = (f: ReturnType<typeof fixture>, channelId: string) => f.listeners.get("companion:call")!(hubEvent(f), { agentId: "ada", channelId, phase: "listening", level: 0, line: "", muted: false, startedAt: 5 });

  it("from a live session's bar with no call on in that chat: its small chat, else a message box beside the last pick", async () => {
    const { f, main } = started();
    f.main.mac();
    // a call in another chat isn't this one's
    callIn(f, "c9");
    f.main.deliverPicks({ picks: picks(1), rect, channelId: "c1", agentId: "ada", from: null, focused: null });
    const box = f.windows[1] as any;
    expect(main.webContents.send).not.toHaveBeenCalledWith("launcher:pending");
    expect(await take(f)).toBeNull();
    expect((await f.handlers.get("chat-window:take")!(chatEvent(box))).request).toMatchObject({ channelId: "c1", agentId: "ada", picks: picks(1) });
    expect(box.options.alwaysOnTop).toBe(true);
    expect(f.main.chatWindows.isBox(box)).toBe(true);
    // the small chat they share from takes them, and no other window opens
    const g = started().f;
    const chat = g.main.chatWindows.open({ agentId: null, channelId: "c1", call: false, files: [] }).win;
    g.main.deliverPicks({ picks: picks(2), rect, channelId: "c1", agentId: "ada", from: null, focused: null });
    expect(g.windows).toHaveLength(2);
    expect((await g.handlers.get("chat-window:take")!(chatEvent(chat))).request.picks).toEqual(picks(2));
  });

  it("from that bar during a call in that chat: to the main window's page, for what's said next", async () => {
    const { f, main } = started();
    callIn(f, "c1");
    f.main.deliverPicks({ picks: picks(1), rect, channelId: "c1", agentId: "ada", from: null, focused: null });
    expect(f.windows).toHaveLength(1);
    expect(main.show).not.toHaveBeenCalled();
    // pointing doesn't wait for that page: it's over once they're handed on
    const handover = vi.spyOn(f.main.pointer, "handover");
    expect(await take(f)).toMatchObject({ channelId: "c1", picks: picks(1), said: true });
    await after();
    expect(handover).not.toHaveBeenCalled();
    // the main window's own message box still gets what it asked for
    f.main.deliverPicks({ picks: picks(1), rect, channelId: "c1", agentId: "ada", from: "main", focused: null });
    f.main.deliverPicks({ picks: picks(2), rect, channelId: "c1", agentId: "ada", from: null, focused: null });
    expect(await take(f)).not.toHaveProperty("said");
  });

  it("from that bar during a call once they've begun to write: to a window they can see, never the hidden one", async () => {
    // an input method's first letters aren't words yet: it's still writing
    for (const text of ["w", ""]) {
      const { f, main } = started();
      f.main.mac();
      callIn(f, "c1");
      const handover = vi.spyOn(f.main.pointer, "handover").mockReturnValue(true);
      const to = f.main.deliverPicks({ picks: picks(1), rect, channelId: "c1", agentId: "ada", from: null, focused: null, text, typing: true });
      const box = f.windows[1] as any;
      expect(f.main.chatWindows.isBox(box)).toBe(true);
      expect(await take(f)).toBeNull();
      expect(main.webContents.send).not.toHaveBeenCalledWith("launcher:pending");
      const { request } = await f.handlers.get("chat-window:take")!(chatEvent(box));
      expect(request).toMatchObject({ channelId: "c1", agentId: "ada", picks: picks(1), ...(text ? { text } : {}) });
      expect(request).not.toHaveProperty("said");
      // the keyboard is pointing's until the box is up
      expect(handover).not.toHaveBeenCalled();
      f.listeners.get("chat-window:fit")!(chatEvent(box), 120);
      expect(handover).toHaveBeenCalledExactlyOnceWith({ to, box, focus: expect.any(Function) });
      // the rest of the words follow there, whatever the call does meanwhile
      f.main.deliverPicks({ picks: [], rect, channelId: "c1", agentId: "ada", from: null, focused: null, text: "hy", follows: true, typing: true, to });
      expect((await f.handlers.get("chat-window:take")!(chatEvent(box))).request).toMatchObject({ text: "hy", follows: true });
      expect(f.windows).toHaveLength(2);
    }
    // the small chat they have open for it takes them instead
    const { f } = started();
    callIn(f, "c1");
    const chat = f.main.chatWindows.open({ agentId: null, channelId: "c1", call: false, files: [] }).win;
    const to = f.main.deliverPicks({ picks: picks(1), rect, channelId: "c1", agentId: "ada", from: null, focused: null, text: "w", typing: true });
    expect(f.windows).toHaveLength(2);
    expect((await f.handlers.get("chat-window:take")!(chatEvent(chat))).request).toMatchObject({ picks: picks(1), text: "w" });
    // and the keyboard, even when it's slow to answer
    chat.focus.mockClear();
    to.focus();
    expect(chat.focus).toHaveBeenCalledOnce();
  });

  it("gives the keyboard to the window that took a message box's place", () => {
    const { f } = started();
    f.main.mac();
    const to = f.main.deliverPicks({ picks: picks(1), rect, channelId: "c1", agentId: "ada", from: null, focused: null, text: "w", typing: true });
    const box = f.windows[1] as any;
    box.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    const chat = f.windows[2] as any;
    chat.focus.mockClear();
    to.focus();
    expect(chat.focus).toHaveBeenCalledOnce();
  });

  it("from the main window's composer: back to its page, never shown or raised", async () => {
    const { f, main } = started();
    f.main.deliverPicks({ picks: picks(1), rect, channelId: "c1", agentId: "ada", from: "main", focused: null });
    f.main.deliverPicks({ picks: picks(2), rect, channelId: "c1", agentId: "ada", from: "main", focused: null });
    expect(main.webContents.send).toHaveBeenCalledWith("launcher:pending");
    expect(main.show).not.toHaveBeenCalled();
    expect(main.focus).not.toHaveBeenCalled();
    expect(f.windows).toHaveLength(1);
    // both wait for the page: the first isn't lost
    expect(await take(f)).toEqual({ agentId: "ada", channelId: "c1", call: false, files: [], route: null, picks: [...picks(1), ...picks(2)] });
    // and it gets the keys back only if it had them when pointing began, once its page has the picks
    vi.spyOn(f.main.pointer, "handover").mockImplementation(({ focus }: any) => (focus?.(), true));
    f.main.deliverPicks({ picks: picks(3), rect, channelId: "c1", agentId: null, from: "main", focused: main });
    expect(main.focus).not.toHaveBeenCalled();
    await take(f);
    await after();
    expect(main.focus).toHaveBeenCalledOnce();
    expect(main.show).not.toHaveBeenCalled();
  });

  it("from a small chat: back to that window where it is", async () => {
    const { f, main } = started();
    f.main.chatWindows.open({ agentId: null, channelId: "c1", call: false, files: [] });
    const chat = f.windows[1] as any;
    chat.setBounds = vi.fn();
    f.main.deliverPicks({ picks: picks(1), rect, channelId: "c1", agentId: "ada", from: chat, focused: chat });
    expect(f.windows).toHaveLength(2);
    expect(chat.setBounds).not.toHaveBeenCalled();
    expect((await f.handlers.get("chat-window:take")!(chatEvent(chat))).request.picks).toEqual(picks(1));
    expect(await take(f)).toBeNull();
    expect(main.webContents.send).not.toHaveBeenCalledWith("launcher:pending");
  });

  it("keeps what wasn't taken yet when the main window is asked for something else, and drops anything that isn't a pick", async () => {
    const { f } = started();
    f.main.deliverPicks({ picks: [...picks(1), { pick: { id: "p2" }, image: "text", around: 3 }, null, {}], rect, channelId: "c1", from: "main" });
    f.main.openInMain({ channelId: "c2" });
    expect(await take(f)).toMatchObject({ channelId: "c2", picks: [picks(1)[0], { pick: { id: "p2" } }] });
  });

  it("starts for the hub's page only, after a real click in a window with the keyboard, with plain ids", async () => {
    const { f } = started();
    // the window as the app makes it, which hears the person's own clicks and keys
    f.main.realWindow();
    const main = f.windows.at(-1) as any;
    const hubEvent = () => ({ sender: main.webContents, senderFrame: main.webContents.mainFrame });
    const start = vi.spyOn(f.main.pointer, "start").mockResolvedValue(true);
    const sent = vi.spyOn(f.main.pointer, "sent").mockImplementation(() => {});
    const call = (e: any, o: any) => f.handlers.get("point:start")!(e, o);
    main.isFocused = () => false;
    expect(await call(hubEvent(), { channelId: "c1" })).toBe(false);
    main.isFocused = () => true;
    expect(await call({ sender: {}, senderFrame: { url: "https://elsewhere/" } }, { channelId: "c1" })).toBe(false);
    expect(await call({ sender: main.webContents, senderFrame: { url: "https://hub/" } }, {})).toBe(false);
    const click = (w: any) => w.webContents.emit("input-event", {}, { type: "mouseDown" });
    // nor on the page's own say-so: only right after a real click or key in that window, once
    expect(await call(hubEvent(), { channelId: "c1" })).toBe(false);
    expect(start).not.toHaveBeenCalled();
    click(main);
    expect(await call(hubEvent(), { channelId: "c1", agentId: "a/../b", threadId: "new", next: 3, from: "evil" })).toBe(true);
    expect(start).toHaveBeenLastCalledWith({ channelId: "c1", agentId: null, threadId: "new", next: 3, from: "main" });
    expect(await call(hubEvent(), { channelId: "c1" })).toBe(false);
    f.main.chatWindows.open({ agentId: null, channelId: "c2", call: false, files: [] });
    const chat = f.windows.at(-1) as any;
    chat.isFocused = () => true;
    // a click in the main window isn't one in the chat
    click(main);
    expect(await call(chatEvent(chat), { channelId: "c2" })).toBe(false);
    chat.webContents.emit("before-input-event", {}, { type: "keyDown" });
    await call(chatEvent(chat), { channelId: "c2", agentId: "a1", threadId: "../x", next: 100 });
    expect(start).toHaveBeenLastCalledWith({ channelId: "c2", agentId: "a1", threadId: null, next: 1, from: chat });
    f.listeners.get("point:sent")!(chatEvent(chat), [{ id: "p1", n: 2 }]);
    f.listeners.get("point:sent")!({ sender: {}, senderFrame: { url: "https://hub/" } }, [{ id: "p1", n: 3 }]);
    expect(sent.mock.calls).toEqual([[[{ id: "p1", n: 2 }], chat, null]]);
    const marks = vi.spyOn(f.main.pointer, "marks").mockImplementation(() => {});
    f.listeners.get("point:marks")!(chatEvent(chat), [{ id: "p1", n: 1 }]);
    f.listeners.get("point:marks")!(hubEvent(), [{ id: "p1", n: 2 }]);
    f.listeners.get("point:marks")!({ sender: chat.webContents, senderFrame: { url: "https://elsewhere/" } }, [{ id: "p1", n: 3 }]);
    expect(marks.mock.calls).toEqual([[[{ id: "p1", n: 1 }], chat]]);
  });

  it("from the keys on a Mac: a message box beside the last pick, which gets the keys once it says how tall it is", async () => {
    const { f, main } = started();
    f.main.mac();
    const handover = vi.spyOn(f.main.pointer, "handover").mockReturnValue(true);
    const to = f.main.deliverPicks({ picks: picks(1), rect, channelId: null, agentId: null, from: null, focused: null, text: "hi" });
    const box = f.windows[1] as any;
    expect(box.options).toMatchObject({ width: 440, transparent: true });
    expect(box.loadURL).toHaveBeenCalledWith("https://hub/?compact=1&box=1#/");
    expect((await f.handlers.get("chat-window:take")!(chatEvent(box))).request).toMatchObject({ agentId: "ada", picks: picks(1), text: "hi" });
    expect(handover).not.toHaveBeenCalled();
    f.listeners.get("chat-window:fit")!(chatEvent(box), 200);
    expect(handover).toHaveBeenCalledWith({ to, box, focus: expect.any(Function) });
    expect(box.focus).not.toHaveBeenCalled();
    handover.mock.calls[0][0].focus();
    expect(box.focus).toHaveBeenCalledOnce();
    // more of the same goes into it, and nothing new is waited for
    f.main.deliverPicks({ picks: picks(2), rect, channelId: null, agentId: null, from: null, focused: null, to });
    expect(f.windows).toHaveLength(2);
    expect((await f.handlers.get("chat-window:take")!(chatEvent(box))).request.picks).toEqual(picks(2));
    expect(handover).toHaveBeenCalledOnce();
    expect(main.webContents.send).not.toHaveBeenCalledWith("launcher:pending");
    // calling pointing off takes the box it made with it
    to.drop();
    expect(box.close).toHaveBeenCalled();
  });

  it("from the keys when the agent's small chat is open: into it, with no box and nothing to close", async () => {
    const { f } = started();
    f.main.mac();
    const handover = vi.spyOn(f.main.pointer, "handover").mockReturnValue(true);
    f.main.chatWindows.open({ agentId: "ada", channelId: null, call: false, files: [] });
    const chat = f.windows[1] as any;
    await f.handlers.get("chat-window:take")!(chatEvent(chat));
    const to = f.main.deliverPicks({ picks: picks(1), rect, channelId: null, agentId: null, from: null, focused: null });
    expect(f.windows).toHaveLength(2);
    expect(to.drop).toBeUndefined();
    expect((await f.handlers.get("chat-window:take")!(chatEvent(chat))).request.picks).toEqual(picks(1));
    // not before the page has its answer
    expect(handover).not.toHaveBeenCalled();
    await after();
    expect(handover).toHaveBeenCalledWith({ to, box: null, focus: expect.any(Function) });
  });

  it("keeps pointing's keys until the main window's page has the picks, then gives them back to it", async () => {
    const { f, main } = started();
    const handover = vi.spyOn(f.main.pointer, "handover").mockReturnValue(true);
    const to = f.main.deliverPicks({ picks: picks(1), rect, channelId: "c1", agentId: "ada", threadId: "new", from: "main", focused: main, text: "so" });
    expect(handover).not.toHaveBeenCalled();
    expect(main.focus).not.toHaveBeenCalled();
    expect(await take(f)).toMatchObject({ picks: picks(1), threadId: "new", text: "so" });
    expect(handover).not.toHaveBeenCalled();
    await after();
    expect(handover).toHaveBeenCalledWith({ to, focus: expect.any(Function) });
    handover.mock.calls[0][0].focus();
    expect(main.focus).toHaveBeenCalledOnce();
    // typed after it took its request: sent on, and waits for the page like the rest
    f.main.deliverPicks({ picks: [], rect, channelId: "c1", agentId: "ada", threadId: "new", from: "main", focused: main, text: "ck", follows: true, to });
    expect(await take(f)).toMatchObject({ text: "ck", threadId: "new", follows: true });
    await after();
    expect(handover).toHaveBeenCalledOnce();
  });

  it("hands the main window what a small chat's message boxes held when it expands", async () => {
    const { f } = started();
    f.main.chatWindows.open({ agentId: null, channelId: "c1", call: false, files: [] });
    const chat = f.windows[1] as any;
    f.listeners.get("chat-window:expand")!(chatEvent(chat), "#/c/c1", { replies: [], picks: [{ threadId: "new", picks: picks(1) }] });
    expect(await take(f)).toMatchObject({ channelId: "c1", handed: [{ threadId: "new", picks: picks(1) }] });
  });

  it("opens what Ask Bubble was chosen for in a message box, and gives its files only after a real click in a window of ours", async () => {
    const { f } = started();
    f.main.realWindow();
    const main = f.windows.at(-1) as any;
    const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
    const open = vi.spyOn(f.main.chatWindows, "open").mockReturnValue(null);
    const files = vi.spyOn(f.main.askBubble, "files").mockResolvedValue([]);
    const asked = [{ id: "a1", name: "Prices.csv", size: 3 }];
    f.askGiven[0].open({ agentId: "ada", asked: [{ ...asked[0], path: "/Users/me/Prices.csv" }] }, { near: rect, keyboard: false });
    expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: "ada", asked, files: [] }), { near: rect, pin: true, box: true, quiet: true });
    f.askGiven[0].open({ agentId: "ada", picks: picks(1) }, { near: rect, keyboard: true });
    expect(open.mock.calls[1][1]).toMatchObject({ quiet: false });
    const ask = f.handlers.get("asked:files")!;
    expect(await ask(event, ["a1"])).toBe(false);
    main.webContents.emit("input-event", {}, { type: "mouseDown" });
    expect(await ask({ ...event, senderFrame: { url: "https://evil.example/" } }, ["a1"])).toBe(false);
    expect(files).not.toHaveBeenCalled();
    main.webContents.emit("input-event", {}, { type: "mouseDown" });
    expect(await ask(event, ["a1"])).toEqual([]);
    expect(files).toHaveBeenCalledExactlyOnceWith(["a1"]);
  });

  it("listens for Ask Bubble as soon as it's up: macOS may have opened it for that", async () => {
    const f = fixture();
    await f.ready();
    expect(f.eyes.asks).toHaveBeenCalledExactlyOnceWith("BubbleAIAsk");
  });

  it("takes what Ask Bubble was chosen for only while a workspace is open and someone is signed in", () => {
    const { f } = started();
    f.main.realWindow();
    const main = f.windows.at(-1) as any;
    const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
    const { ready } = f.askGiven[0];
    const [now, forget] = [vi.spyOn(f.main.askBubble, "nowReady"), vi.spyOn(f.main.askBubble, "forget")];
    expect(ready()).toBe(false);
    f.listeners.get("desktop:workspace")!(event, "ready");
    expect(ready()).toBe(true);
    expect(now).toHaveBeenCalledOnce();
    f.listeners.get("desktop:signed-in")!(event, false);
    expect(ready()).toBe(false);
    expect(forget).toHaveBeenCalledOnce();
    f.listeners.get("desktop:signed-in")!(event, true);
    expect(ready()).toBe(true);
    expect(now).toHaveBeenCalledTimes(2);
    // what was named for one server is nobody's on the next
    f.main.switchTo({ mode: "remote", hubUrl: "https://bubble.example:8443" });
    expect(forget).toHaveBeenCalledTimes(2);
    expect(ready()).toBe(false);
  });

  it("knows when they're writing in a small chat, and when that agent has one open", () => {
    const { f, main } = started();
    const { writing, chatting } = f.askGiven[0];
    let front: any = main;
    (main.constructor as any).getFocusedWindow = () => front;
    expect([writing(), chatting("ada")]).toEqual([false, false]);
    const { win } = f.main.chatWindows.open({ agentId: "ada", channelId: null, call: false, files: [] });
    expect([writing(), chatting("ada"), chatting("bo")]).toEqual([false, true, false]);
    front = win;
    expect(writing()).toBe(true);
  });

  it("pictures a pick again only when the person says so in this app's own menu, never because a page asked", async () => {
    const { f } = started();
    f.main.realWindow();
    const main = f.windows.at(-1) as any;
    main.isFocused = () => true;
    const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
    const click = () => main.webContents.emit("input-event", {}, { type: "mouseDown" });
    const refresh = vi.spyOn(f.main.pointer, "refresh").mockResolvedValue({ pick: {} });
    const place = vi.spyOn(f.main.pointer, "place").mockReturnValue({ app: "Numbers", title: "Prices" });
    const ask = (id: unknown = "p1") => f.handlers.get("point:refresh")!(event, id);
    // no real click, or another page
    expect(await ask()).toBe(false);
    click();
    expect(await f.handlers.get("point:refresh")!({ ...event, senderFrame: { url: "https://evil.example/" } }, "p1")).toBe(false);
    expect(f.popups).toEqual([]);
    // the menu names the app; closing it takes nothing
    const closed = ask();
    await after();
    expect(f.popups[0].items.map((i: any) => i.label)).toEqual(["Take a New Picture of Numbers"]);
    f.popups[0].callback();
    f.setTimeout.mock.calls.at(-1)![0]();
    expect(await closed).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
    click();
    const taken = ask();
    await after();
    f.popups[1].items[0].click();
    expect(await taken).toEqual({ pick: {} });
    // a whole app and selected text say what would be read
    for (const [kind, label] of [["app", "Take a New Picture of All of Numbers"], ["text", "Read the Selected Text in Numbers Again"]]) {
      place.mockReturnValueOnce({ app: "Numbers", title: "Prices", kind });
      click();
      void ask();
      await after();
      expect(f.popups.pop().items[0].label).toBe(label);
    }
    expect(refresh).toHaveBeenCalledExactlyOnceWith("p1");
    // nothing known of it any more
    place.mockReturnValue(null);
    click();
    expect(await ask()).toBeNull();
    expect(f.popups).toHaveLength(2);
  });

  it("the keys add to the message box in front that holds picks already, and point for the agent otherwise", () => {
    const { f, main } = started();
    const start = vi.spyOn(f.main.pointer, "start").mockResolvedValue(true);
    const keys = () => f.main.trayMenu().find((i: any) => i.id === "point-and-chat").click();
    const say = f.listeners.get("point:holding")!;
    let front: any = main;
    (main.constructor as any).getFocusedWindow = () => front;
    say({ sender: main.webContents, senderFrame: { url: "https://evil.example/" } }, { channelId: "c1", next: 3 });
    keys();
    expect(start).toHaveBeenLastCalledWith(undefined);
    say(hubEvent(f), { channelId: "c1", agentId: "ada", threadId: "new", next: 3 });
    keys();
    expect(start).toHaveBeenLastCalledWith({ channelId: "c1", agentId: "ada", threadId: "new", next: 3, from: "main", byKeys: true });
    // another app in front, or the message gone: the usual
    front = null;
    keys();
    expect(start).toHaveBeenLastCalledWith(undefined);
    front = main;
    say(hubEvent(f), null);
    keys();
    expect(start).toHaveBeenLastCalledWith(undefined);
  });

  it("only their own Stop takes the message box beside the picks; a lock, sleep or a page loading leaves it", () => {
    const { f } = started();
    const cancel = vi.spyOn(f.main.pointer, "cancel").mockImplementation(() => {}), away = vi.spyOn(f.main.pointer, "away").mockImplementation(() => {});
    const ended = f.work.onEnd.mock.calls[0][0];
    ended({ theirs: false });
    expect([cancel.mock.calls.length, away.mock.calls.length]).toEqual([0, 1]);
    ended({ theirs: true });
    expect([cancel.mock.calls.length, away.mock.calls.length]).toEqual([1, 1]);
  });

  it("writes what went out into this computer's list: the agent, the app and its window", () => {
    const { f } = started();
    f.buddy.agents.mockReturnValue([{ id: "ada", name: "Ada" }]);
    const note = vi.spyOn(f.main.privacy, "note").mockImplementation(() => {});
    f.main.notePicks([{ app: "Safari", title: "Monthly sales" }, { app: "Numbers" }, {}], "ada");
    f.main.notePicks([{ app: "Notes", title: "Notes" }], null);
    expect(note.mock.calls.map(([n]: any) => [n.agent, n.what, n.app, n.text])).toEqual([
      ["Ada", "saw", "Safari", "You pointed at Monthly sales in Safari"],
      ["Ada", "saw", "Numbers", "You pointed at Numbers"],
      ["Ada", "saw", "", "You pointed at your screen"],
      ["An agent", "saw", "Notes", "You pointed at Notes"],
    ]);
  });

  it("puts Bubble AI's own windows out of sight while pointing, and back as they were", () => {
    const { f, main } = started();
    const Window = main.constructor as any;
    const bubble = new Window();
    bubble.webContents.mainFrame.url = "https://hub/#/buddy";
    const hidden = new Window();
    hidden.webContents.mainFrame.url = "https://hub/#/buddy";
    for (const [w, visible, opacity] of [[main, true, 1], [bubble, true, 0.7], [hidden, false, 1]] as const) {
      Object.assign(w, { isVisible: () => visible, getOpacity: () => opacity, setOpacity: vi.fn() });
    }
    Window.getAllWindows = () => f.windows;
    // Linux can't make a window see-through
    expect(f.main.hideOwn()).toBeNull();
    f.main.mac();
    const restore = f.main.hideOwn();
    expect(main.setOpacity).toHaveBeenLastCalledWith(0);
    expect(bubble.setOpacity).toHaveBeenLastCalledWith(0);
    expect(hidden.setOpacity).not.toHaveBeenCalled();
    restore();
    expect(main.setOpacity).toHaveBeenLastCalledWith(1);
    expect(bubble.setOpacity).toHaveBeenLastCalledWith(0.7);
    expect(main.show).not.toHaveBeenCalled();
  });
});

describe("what sees this Mac's screen", () => {
  const hubEvent = (f: ReturnType<typeof fixture>) => ({ sender: f.windows[0].webContents, senderFrame: f.windows[0].webContents.mainFrame });

  it("is one for the whole app, and knows what's private before it's asked anything", () => {
    const f = fixture(false, { privateApps: [{ id: "com.example.diary", name: "Diary" }], pictures: "words" });
    expect(f.eyesMade).toHaveLength(1);
    expect(f.eyesMade[0].rules()).toMatchObject({ private: ["com.example.diary"], pictures: "words" });
    expect(f.eyesMade[0].rules().own).toContain(process.pid);
  });

  it("hears at once when pictures are turned off, with the rules as they are then", async () => {
    const f = fixture();
    f.main.init();
    f.eyes.setRules.mockClear();
    await f.handlers.get("desktop-settings:act")!(hubEvent(f), "pictures", "words");
    expect(f.eyes.setRules).toHaveBeenCalledTimes(1);
    // asked for again each time it starts: a function, never a copy that goes stale
    const rules = f.eyes.setRules.mock.calls[0][0];
    expect(rules()).toMatchObject({ pictures: "words" });
  });

  it("learns Bubble AI's own address when another server opens, so its page is never read", async () => {
    const f = fixture();
    f.main.init();
    f.main.switchTo({ mode: "remote", hubUrl: "https://bubble.example:8443" });
    // connecting to it is what the setup page's Retry does
    await f.handlers.get("setup:retry")!(f.setupEvent());
    expect(f.eyes.setRules).toHaveBeenCalled();
    expect(f.eyes.setRules.mock.calls.at(-1)![0]().avoid).toContain("bubble.example");
  });

  it("stops with the app", () => {
    const f = fixture();
    f.app.emit("before-quit", { preventDefault: vi.fn() });
    expect(f.eyes.stop).toHaveBeenCalled();
  });
});

describe("the bubble everywhere", () => {
  it("offers no keys for a live session where this computer can't share its screen", async () => {
    // this fixture is a Linux computer
    const f = fixture();
    f.main.init();
    const state = await f.handlers.get("desktop-settings:state")!({ sender: f.windows[0].webContents, senderFrame: f.windows[0].webContents.mainFrame });
    expect(state.shortcuts.list.map((s: any) => s.name)).toEqual(["point", "chat", "stop"]);
  });

  const hubEvent = (f: ReturnType<typeof fixture>) => ({ sender: f.windows[0].webContents, senderFrame: f.windows[0].webContents.mainFrame });
  const CALL = { agentId: "ada", channelId: "c1", phase: "listening", level: 0.2, line: "", muted: false, startedAt: 5 };
  const ready = () => {
    const f = fixture();
    f.main.init();
    f.listeners.get("desktop:signed-in")!(hubEvent(f), true);
    f.listeners.get("desktop:workspace")!(hubEvent(f), "ready");
    return f;
  };
  /** a small chat open on the hub, and its page */
  const chat = (f: ReturnType<typeof fixture>) => {
    f.main.chatWindows.open({ agentId: null, channelId: "c1", call: false, files: [] });
    const w = f.windows.at(-1)!;
    w.webContents.mainFrame.url = "https://hub/?compact=1#/c/c1";
    return { w, page: { sender: w.webContents, senderFrame: w.webContents.mainFrame } };
  };

  it("starts a small chat's call in the main window's page, and leaves that window where it is", async () => {
    const f = ready();
    const { page } = chat(f);
    f.listeners.get("chat-window:call")!(page, "c1");
    expect(f.windows[0].webContents.send).toHaveBeenCalledWith("launcher:pending");
    expect(f.windows[0].show).not.toHaveBeenCalled();
    expect(await f.handlers.get("launcher:take")!(hubEvent(f))).toMatchObject({ channelId: "c1", call: true });
    // a call with trouble (no microphone, say) is put right on its own page
    f.listeners.get("companion:call")!(hubEvent(f), { ...CALL, phase: "error", line: "No microphone" });
    expect(f.windows[0].show).toHaveBeenCalledTimes(1);
  });

  it("closing the big window leaves a call or a sharing that began elsewhere alone, and it stays closed", () => {
    const close = (f: ReturnType<typeof fixture>, w = f.windows[0]) => w.emit("close", { preventDefault: vi.fn() });
    const begun = (f: ReturnType<typeof fixture>) => {
      f.main.realWindow();
      const w = f.windows.at(-1)!;
      w.webContents.mainFrame.url = "https://hub/";
      f.listeners.get("desktop:signed-in")!({ sender: w.webContents, senderFrame: w.webContents.mainFrame }, true);
      f.listeners.get("desktop:workspace")!({ sender: w.webContents, senderFrame: w.webContents.mainFrame }, "ready");
      return w;
    };
    // started in a small chat, so it's quiet in the main window's page
    const f = ready();
    const big = begun(f);
    f.listeners.get("chat-window:call")!(chat(f).page, "c1");
    f.listeners.get("companion:call")!({ sender: big.webContents, senderFrame: big.webContents.mainFrame }, CALL);
    big.show.mockClear();
    close(f, big);
    expect(big.hide).toHaveBeenCalled();
    expect(f.listen.stopAll).not.toHaveBeenCalled();
    expect(f.work.stop).not.toHaveBeenCalled();
    expect(big.show).not.toHaveBeenCalled();
    // once it's over, or for one begun in that window, closing ends it as before
    f.listeners.get("companion:call")!({ sender: big.webContents, senderFrame: big.webContents.mainFrame }, null);
    close(f, big);
    expect(f.listen.stopAll).toHaveBeenCalledTimes(1);
    // a shared screen goes on too: its bar says so and has Stop
    const g = ready();
    const other = begun(g);
    g.work.sharing.mockReturnValue(true);
    close(g, other);
    expect(g.work.stop).not.toHaveBeenCalled();
    g.work.sharing.mockReturnValue(false);
    // and a task being recorded, whose bar has Done
    const recording = vi.spyOn(g.main.teach, "on").mockReturnValue(true);
    close(g, other);
    expect(g.work.stop).not.toHaveBeenCalled();
    recording.mockReturnValue(false);
    close(g, other);
    expect(g.work.stop).toHaveBeenCalledTimes(1);
  });

  it("comes back from Hide without its big window or small chats, and shows itself behind when asked to", () => {
    const f = ready();
    const { w } = chat(f);
    const { unhide, show } = f.workMade[0];
    const app = f.app as any;
    app.show = vi.fn();
    app.isHidden = vi.fn(() => false);
    // merely covered by something: nothing to do
    expect(unhide()).toBe(false);
    expect(app.show).not.toHaveBeenCalled();
    app.isHidden = () => true;
    expect(unhide()).toBe(true);
    expect(f.windows[0].hide).toHaveBeenCalled();
    expect(w.hide).toHaveBeenCalled();
    expect(app.show).toHaveBeenCalledOnce();
    show({ focus: false });
    expect(f.windows[0].showInactive).toHaveBeenCalledOnce();
    expect(f.windows[0].focus).not.toHaveBeenCalled();
    show({ focus: true });
    expect(f.windows[0].focus).toHaveBeenCalled();
  });

  it("tells the sharing where its own windows lie on top, so what's behind them isn't what they point at", () => {
    const f = ready();
    const { w } = chat(f);
    const { onTop } = f.workMade[0];
    const at = (b: object) => ({ x: 10, y: 10, width: 360, height: 480, ...b });
    f.buddy.rect.mockReturnValue(at({ width: 76, height: 76 }));
    w.isVisible = () => true;
    w.isFocused = () => true;
    w.getBounds = () => at({});
    f.windows[0].isVisible = () => true;
    f.windows[0].getBounds = () => at({ width: 1200 });
    // the big window may well be behind other apps, unless they're in it
    f.windows[0].isFocused = () => false;
    expect(onTop().filter(Boolean)).toEqual([at({}), at({ width: 76, height: 76 })]);
    w.isFocused = () => false;
    f.windows[0].isFocused = () => true;
    expect(onTop().filter(Boolean)).toEqual([at({ width: 76, height: 76 }), at({ width: 1200 })]);
  });

  it("brings the main window up for a call when no page there can hold it", async () => {
    const f = fixture();
    f.main.init();
    const { page } = chat(f);
    f.listeners.get("companion:talk")!(page, { agentId: "ada" });
    expect(f.windows[0].show).toHaveBeenCalled();
    expect(await f.handlers.get("launcher:take")!(hubEvent(f))).toMatchObject({ agentId: "ada", call: true });
  });

  it("doesn't start a call by itself long after it was asked for: the chat opens, the microphone doesn't", async () => {
    const f = ready();
    f.main.openInMain({ agentId: "ada", call: true, files: [{ name: "a", type: "", data: new Uint8Array([1]) }] });
    f.later(61_000);
    expect(await f.handlers.get("launcher:take")!(hubEvent(f))).toMatchObject({ agentId: "ada", call: false, files: [{ name: "a" }] });
  });

  it("passes the call from the main window's page to the bubble and the small chats, and their Mute and End back", async () => {
    const f = ready();
    const { w, page } = chat(f);
    f.listeners.get("companion:call")!(page, CALL);
    expect((await f.handlers.get("companion:state")!(page)).call).toBeNull();
    f.listeners.get("companion:call")!(hubEvent(f), CALL);
    expect(f.buddy.signal).toHaveBeenLastCalledWith(expect.objectContaining({ call: CALL, watching: false, acting: false }));
    expect(w.webContents.send).toHaveBeenCalledWith("companion:signal", expect.objectContaining({ call: CALL }));
    expect(f.main.trayMenu().find((i: any) => i.id === "voice-chat").label).toBe("End Voice Chat");
    f.listeners.get("companion:command")!(page, "end");
    expect(f.windows[0].webContents.send).toHaveBeenLastCalledWith("companion:command", "end");
    f.listeners.get("companion:command")!(page, "open");
    expect(f.windows[0].webContents.send).not.toHaveBeenCalledWith("companion:command", "open");
    // nobody else is told or heard
    const stranger = { sender: w.webContents, senderFrame: { url: "https://hub/" } };
    expect(await f.handlers.get("companion:state")!(stranger)).toBeNull();
  });

  it("asks before the hub's page puts agents back on a computer they were taken off, whichever way it asks", async () => {
    const f = ready();
    Object.assign(f.cfg, { hub: "https://hub", token: "t" });
    const act = f.handlers.get("desktop-settings:act")!;
    f.engine.serviceRunning.mockResolvedValue(false);
    await act(hubEvent(f), "disconnectDevice");
    expect(f.main.config.device).toBe(false);
    f.question.mockResolvedValue(false);
    await act(hubEvent(f), "connectDevice");
    await f.handlers.get("desktop:connect-device")!(hubEvent(f));
    await f.handlers.get("desktop:connect-device")!(hubEvent(f), { token: "x", name: "mac" });
    expect(f.question).toHaveBeenCalledTimes(3);
    expect(f.main.config.device).toBe(false);
    expect(f.main.device.start).not.toHaveBeenCalled();
    f.question.mockResolvedValue(true);
    await act(hubEvent(f), "connectDevice");
    expect(f.main.config.device).toBe(true);
  });

  it("asks in the app's own question window, and not at all for what the person does in This Computer", async () => {
    const f = ready();
    Object.assign(f.cfg, { hub: "https://hub", paused: true });
    f.main.byApp();
    f.listeners.get("desktop:this-computer")!(hubEvent(f));
    const own = f.windows.at(-1)!;
    own.webContents.mainFrame.url = new URL("../src/this-computer.html", import.meta.url).href;
    const here = { sender: own.webContents, senderFrame: own.webContents.mainFrame };
    f.question.mockResolvedValue(true);
    await f.handlers.get("this-computer:act")!(here, "paused", false);
    expect(f.question).toHaveBeenCalledWith("Let agents use this computer again?", "Let them");
    await f.handlers.get("this-computer:act")!(here, "autoUpdate", false);
    expect(f.question).toHaveBeenCalledTimes(1);
    expect(f.showMessageBox).not.toHaveBeenCalled();
    expect(f.savedConfig().autoUpdate).toBe(false);
  });

  it("sends no pictures of the screen when its own settings can't be read", async () => {
    const f = fixture(false, {}, undefined, '{"pictures": "words", "privateA');
    f.main.init();
    expect((await f.handlers.get("desktop-settings:state")!(hubEvent(f))).privacy.pictures).toBe("words");
    const fine = fixture();
    fine.main.init();
    expect((await fine.handlers.get("desktop-settings:state")!(hubEvent(fine))).privacy.pictures).toBe("send");
  });

  it("tells a small chat only what its message box shows, and when that changes", async () => {
    const f = ready();
    const { w, page } = chat(f);
    const state = await f.handlers.get("desktop-settings:state")!(page);
    expect(Object.keys(state).sort()).toEqual(["privacy", "shortcuts"]);
    expect(state.privacy).toEqual({ pictures: "send" });
    expect(state.shortcuts.list.map((s: any) => s.name)).toEqual(["point"]);
    f.main.privacy.setPictures("words");
    expect(w.webContents.send).toHaveBeenCalledWith("desktop-settings:changed", undefined);
    expect((await f.handlers.get("desktop-settings:state")!(page)).privacy.pictures).toBe("words");
  });

  describe("Stop's keys with nothing shared", () => {
    const pressed = async (over: Record<string, unknown> = {}) => {
      const f = ready();
      Object.assign(f.cfg, { hub: "https://hub", token: "t" }, over);
      f.main.config.shortcuts = { stop: "Control+Alt+." };
      await f.ready();
      const calls = f.globalShortcut.register.mock.calls as unknown as [string, () => void][];
      return { f, stop: calls.find(([k]) => k === "Control+Alt+.")![1] };
    };

    it("offer to pause agents here, and pause only when that's pressed", async () => {
      const { f, stop } = await pressed();
      stop();
      const [offer] = f.notes;
      // this fixture is a Linux computer: the notification itself is the button there, and says so
      expect(offer.options).toMatchObject({ title: "Pause agents on this computer?", body: "Click to pause them." });
      expect(f.cfg.paused).toBeUndefined();
      offer.emit("click");
      expect(f.cfg.paused).toBe(true);
      // paused now: nothing more to offer
      stop();
      expect(f.notes).toHaveLength(1);
    });

    it("keep to one offer, however often they're pressed", async () => {
      const { f, stop } = await pressed();
      stop();
      stop();
      expect(f.notes).toHaveLength(2);
      expect(f.notes[0].close).toHaveBeenCalled();
    });

    it("offer nothing while a task is being taught, a paused one too", async () => {
      const { f, stop } = await pressed();
      f.taught.teach.on = () => true;
      expect(f.main.companionSignal().recording).toBe(false);
      stop();
      expect(f.notes).toHaveLength(0);
      // the same answer refuses sharing
      expect(f.workMade[0].isTeaching()).toBe(true);
    });

    it("offer nothing where there was something to stop, or no agent can work here", async () => {
      const sharing = await pressed();
      sharing.f.work.sharing.mockReturnValue(true);
      sharing.stop();
      expect(sharing.f.notes).toHaveLength(0);
      const elsewhere = await pressed({ hub: "https://other" });
      elsewhere.stop();
      expect(elsewhere.f.notes).toHaveLength(0);
    });
  });

  describe("“Hey Bubble”", () => {
    const main = (f: ReturnType<typeof fixture>, on = true) => {
      const w = f.windows[0];
      const page = { sender: w.webContents, senderFrame: w.webContents.mainFrame };
      f.listeners.get("desktop:signed-in")!(page, on);
      f.listeners.get("desktop:workspace")!(page, "ready");
      return { w, page };
    };

    it("starts a call with the bubble's agent, without the big window coming up", async () => {
      const f = ready();
      const { w, page } = main(f);
      f.woken.given.onWoke();
      expect(w.show).not.toHaveBeenCalled();
      expect(await f.handlers.get("launcher:take")!(page)).toMatchObject({ agentId: "ada", call: true });
    });

    it("opens the small chat when a call can't start, and when one that was started fails", async () => {
      const out = ready();
      const chats = out.main.chatWindows.count();
      main(out, false);
      out.woken.given.onWoke();
      expect(out.main.chatWindows.count()).toBe(chats + 1);
      expect(await out.handlers.get("launcher:take")!(main(out).page)).toBeNull();
      const f = ready();
      const { w, page } = main(f);
      const before = f.main.chatWindows.count();
      f.woken.given.onWoke();
      expect(f.main.chatWindows.count()).toBe(before);
      f.listeners.get("companion:call")!(page, { ...CALL, phase: "error" });
      expect(f.main.chatWindows.count()).toBe(before + 1);
      expect(w.show).not.toHaveBeenCalled();
    });

    it("ends with the app's Stop keys when nothing else is on, and says so", async () => {
      const f = ready();
      f.main.config.shortcuts = { stop: "Control+Alt+." };
      await f.ready();
      const stop = (f.globalShortcut.register.mock.calls as unknown as [string, () => void][]).find(([k]) => k === "Control+Alt+.")![1];
      f.woken.wake.state.mockReturnValue({ on: true });
      // a shared screen is what they mean while there is one
      f.work.sharing.mockReturnValue(true);
      stop();
      expect(f.woken.wake.turnOff).not.toHaveBeenCalled();
      f.work.sharing.mockReturnValue(false);
      stop();
      expect(f.woken.wake.turnOff).toHaveBeenCalledTimes(1);
      expect(f.notes.at(-1).options.title).toContain("is off");
    });

    it("has a row in the menu bar menu while it's on, which ends it: the bubble may be hidden", async () => {
      const f = ready();
      f.app.isReady = () => true;
      await f.ready();
      const tray = () => f.trays[0].setContextMenu.mock.calls.at(-1)![0] as { label?: string; click?: () => void }[];
      const row = () => tray().find((i) => i.label?.includes("Hey Bubble"));
      const changed = () => { for (const [fn] of f.woken.wake.onChange.mock.calls) fn(); };
      changed();
      expect(row()).toBeUndefined();
      f.woken.wake.state.mockReturnValue({ on: true });
      changed();
      row()!.click!();
      expect(f.woken.wake.turnOff).toHaveBeenCalledTimes(1);
    });

    it("is let go of for a removal, and taken up again when the app was kept", async () => {
      const f = fixture(false, { mode: "remote", hubUrl: "https://hub", device: false });
      f.main.init();
      const { page } = main(f);
      await f.handlers.get("removal:open")!(page);
      const w = f.windows.at(-1)!;
      w.webContents.mainFrame.url = pathToFileURL(fileURLToPath(new URL("../src/remove-wisp.html", import.meta.url))).href;
      const from = { sender: w.webContents, senderFrame: w.webContents.mainFrame };
      const dropped = vi.spyOn(f.taught.teach, "quit");
      const result = await f.handlers.get("removal:start")!(from, [], createRequire(import.meta.url)("../src/removal.cjs").WORD);
      expect(result).toMatchObject({ app: false });
      // a recording goes with it: ending what's shared would offer it, on a bar over the removal
      expect(dropped).toHaveBeenCalledTimes(1);
      expect(dropped.mock.invocationCallOrder[0]).toBeLessThan(f.work.stop.mock.invocationCallOrder.at(-1)!);
      expect(f.workMade[0].closing()).toBe(true);
      expect(f.woken.wake.stop).toHaveBeenCalledTimes(1);
      expect(f.woken.wake.ready).not.toHaveBeenCalled();
      f.handlers.get("removal:finish")!(from);
      expect(f.woken.wake.ready).toHaveBeenCalledTimes(1);
    });

    it("has someone to call only on a server, and not once signed out; it's told each time that changes", () => {
      const f = fixture();
      const { anyone } = f.woken.given;
      const told = f.woken.wake.check;
      expect(anyone()).toBe(false);
      f.main.openHub("https://hub/");
      expect(anyone()).toBe(true);
      expect(told).toHaveBeenCalledTimes(1);
      f.windows[0].webContents.mainFrame.url = "https://hub/";
      const { page } = main(f);
      expect(anyone()).toBe(true);
      f.listeners.get("desktop:signed-in")!(page, false);
      expect(anyone()).toBe(false);
      expect(told).toHaveBeenCalledTimes(3);
      f.listeners.get("desktop:signed-in")!(page, true);
      f.main.switchTo({ mode: "remote", hubUrl: "https://bubble.example:8443" });
      expect(anyone()).toBe(false);
      expect(told).toHaveBeenCalledTimes(5);
    });

    it("is let go of when the app quits", () => {
      const f = ready();
      const quitting = { preventDefault: vi.fn() };
      f.app.emit("before-quit", quitting);
      // the quit waits for the page to save, but nothing hears or sees this Mac meanwhile
      expect(quitting.preventDefault).toHaveBeenCalled();
      expect(f.woken.wake.stop).toHaveBeenCalled();
      expect(f.listen.stopAll).toHaveBeenCalled();
      expect(f.work.stop).toHaveBeenCalled();
    });
  });

  it("makes any window a page opens an ordinary one, whatever it asked for", () => {
    const f = fixture();
    f.main.init();
    f.main.createWindow();
    const open = f.windows.at(-1)!.webContents.setWindowOpenHandler.mock.calls[0][0];
    for (const url of ["about:blank", "https://hub/#/c/1"]) {
      const answer = open({ url, features: "frame=no,opacity=0.5,alwaysOnTop=yes" });
      expect(answer.action, url).toBe("allow");
      // nothing unseen, without a title bar, or that can't be closed may lie over another window
      expect(answer.overrideBrowserWindowOptions).toMatchObject({ frame: true, titleBarStyle: "default", transparent: false, opacity: 1, alwaysOnTop: false, focusable: true, closable: true, movable: true, kiosk: false, fullscreen: false, modal: false, skipTaskbar: false });
    }
  });

  it("lets no page showing the hub move its own window", () => {
    const f = fixture();
    f.main.createWindow();
    const e = { preventDefault: vi.fn() };
    f.windows[0].webContents.emit("content-bounds-updated", e, {});
    const child = { webContents: Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() }) };
    f.windows[0].webContents.emit("did-create-window", child);
    child.webContents.emit("content-bounds-updated", e, {});
    expect(e.preventDefault).toHaveBeenCalledTimes(2);
  });

  it("opens the bubble's agent beside it with the keys, and puts it away again", async () => {
    const f = ready();
    f.buddy.rect.mockReturnValue({ x: 1210, y: 600, width: 56, height: 56 });
    f.main.config.shortcuts = { chat: "Alt+Shift+Space" };
    await f.ready();
    const press = (keys: string) => (f.globalShortcut.register.mock.calls as unknown as [string, () => void][]).find(([k]) => k === keys)![1]();
    press("Alt+Shift+Space");
    const small = f.windows.at(-1)!;
    // bottom edges level, 12 px to its left
    expect(small.options).toMatchObject({ x: 838, y: 136, width: 360, height: 520 });
    Object.assign(small, { isFocused: () => true });
    press("Alt+Shift+Space");
    expect(small.close).toHaveBeenCalled();
  });
});

describe("a click on the bubble", () => {
  const hubEvent = (f: ReturnType<typeof fixture>) => ({ sender: f.windows[0].webContents, senderFrame: f.windows[0].webContents.mainFrame });
  const CALL = { agentId: "bo", channelId: "c1", phase: "listening", level: 0.2, line: "", muted: false, startedAt: 5 };
  const setup = () => {
    const f = fixture();
    f.main.init();
    f.buddy.agents.mockReturnValue([{ id: "ada", name: "Ada", color: "#ff8800" }, { id: "bo", name: "Bo", color: "#0088ff" }]);
    const start = vi.spyOn(f.main.pointer, "start").mockResolvedValue(false);
    const click = (real = true) => f.buddyGiven[0].chat("ada", null, real);
    const call = (now: object | null) => f.listeners.get("companion:call")!(hubEvent(f), now);
    return { f, start, click, call };
  };

  it("points, and has its chat ready should the screen not be there to look at", () => {
    const { f, start, click } = setup();
    click();
    expect(start).toHaveBeenCalledExactlyOnceWith({ instead: expect.any(Function) });
    expect(f.windows).toHaveLength(1);
    (start.mock.calls[0] as any)[0].instead();
    expect(f.windows).toHaveLength(2);
    // quitting meanwhile: nothing new comes up
    f.windows[1].close();
    f.app.emit("before-quit", { preventDefault: vi.fn() });
    (start.mock.calls[0] as any)[0].instead();
    expect(f.windows).toHaveLength(2);
  });

  it("is the chat on its page's word alone, on a call, and while that chat is there to be seen", () => {
    const { f, start, click, call } = setup();
    click(false);
    const small = f.windows[1] as any;
    small.isFocused = () => false;
    small.isVisible = () => true;
    click();
    expect(f.windows).toHaveLength(2);
    expect(start).not.toHaveBeenCalled();
    // hidden, or on another desktop: it points
    small.isVisible = () => false;
    click();
    expect(start).toHaveBeenCalledOnce();
    call(CALL);
    click();
    expect(start).toHaveBeenCalledOnce();
    // the agent on the call's
    expect(f.windows).toHaveLength(3);
  });

  it("adds to the message in front only when that's to the bubble's agent; the keys add to it whoever it's to", () => {
    const { f, start, click } = setup();
    const Window = f.windows[0].constructor as any;
    Window.getFocusedWindow = () => f.windows[0];
    const holds = (agentId: string) => f.listeners.get("point:holding")!(hubEvent(f), { channelId: "c9", agentId, next: 3 });
    const menu = () => { f.buddyGiven[0].launcher({}, () => {}); return f.popups.at(-1).items.find((i: any) => i.id === "point-and-chat"); };
    holds("bo");
    click();
    expect(start).toHaveBeenLastCalledWith({ instead: expect.any(Function) });
    menu().click();
    expect(start).toHaveBeenLastCalledWith(undefined);
    f.main.trayMenu().find((i: any) => i.id === "point-and-chat").click();
    expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ from: "main", agentId: "bo", next: 3 }));
    holds("ada");
    click();
    expect(start).toHaveBeenLastCalledWith({ channelId: "c9", agentId: "ada", threadId: null, next: 3, from: "main", byKeys: true, instead: expect.any(Function) });
  });

  it("points for the agent on the call during one, as the bubble shows, and its picks go there", async () => {
    const { f, call } = setup();
    expect(f.pointGiven[0].agent()).toBe("ada");
    call(CALL);
    expect(f.pointGiven[0].agent()).toBe("bo");
    f.main.deliverPicks({ picks: [], rect: { x: 1, y: 1, width: 1, height: 1 }, text: "hi", channelId: null, agentId: null, from: null, focused: null });
    const small = f.windows[1];
    expect((await f.handlers.get("chat-window:take")!({ sender: small.webContents, senderFrame: small.webContents.mainFrame })).request.agentId).toBe("bo");
  });

  it("keeps Mute in the menu bar icon's menu in step with the call, without making it anew for every level", async () => {
    const { f } = setup();
    (f.app as any).isReady = () => true;
    await f.ready();
    f.main.init();
    const { webContents } = f.windows.at(-1)!;
    const call = (now: object | null) => f.listeners.get("companion:call")!({ sender: webContents, senderFrame: webContents.mainFrame }, now);
    const mute = () => f.trays[0].setContextMenu.mock.calls.at(-1)[0].find((i: any) => i.id === "mute")?.label;
    call(CALL);
    expect(mute()).toBe("Mute");
    const made = f.trays[0].setContextMenu.mock.calls.length;
    call({ ...CALL, level: 0.6 });
    expect(f.trays[0].setContextMenu).toHaveBeenCalledTimes(made);
    call({ ...CALL, phase: "muted", muted: true });
    expect(mute()).toBe("Unmute");
    call(null);
    expect(mute()).toBeUndefined();
  });

  it("says who pointing goes to anew when the agents change", () => {
    const { f } = setup();
    const changed = vi.spyOn(f.main.pointer, "agentsChanged");
    f.buddyGiven[0].refresh();
    expect(changed).toHaveBeenCalledOnce();
  });
});

describe("an agent's computer floating above other apps", () => {
  const CALL = { agentId: "ada", channelId: "c1", phase: "listening", level: 0.2, line: "", muted: false, startedAt: 5 };
  const hubEvent = (f: ReturnType<typeof fixture>) => ({ sender: f.windows[0].webContents, senderFrame: f.windows[0].webContents.mainFrame });
  const pageOf = (w: ReturnType<typeof fixture>["windows"][number]) => ({ sender: w.webContents, senderFrame: w.webContents.mainFrame });
  /** a floating window on the hub, and its page */
  const floating = (f: ReturnType<typeof fixture>) => {
    f.main.computerWindows.open({ computerId: "c1", agentId: "ada" });
    const w: ReturnType<typeof fixture>["windows"][number] = f.main.computerWindows.windows()[0];
    w.webContents.mainFrame.url = "https://hub/?computer=1#/computers/c1/watch/ada";
    return { w, page: pageOf(w) };
  };
  const menuRow = (f: ReturnType<typeof fixture>) => f.main.trayMenu().find((i: any) => i.id === "watch-computer");

  it("is offered on the bubble's menu for its agent, when that agent has a computer with a screen", () => {
    const f = fixture();
    f.main.init();
    expect(menuRow(f)).toBeUndefined();
    f.buddy.agents.mockReturnValue([{ id: "ada", name: "Ada", color: "#ff8800", computerId: "c1" }] as never);
    const row = menuRow(f);
    expect(row.label).toBe("Watch Ada’s Computer");
    row.click();
    expect(f.windows[1].loadURL).toHaveBeenCalledWith("https://hub/?computer=1#/computers/c1/watch/ada");
  });

  it("opens from the main window's page or a small chat's only right after a click there", async () => {
    const f = fixture();
    f.main.init();
    // made as the app makes it, so its clicks are heard
    f.main.realWindow();
    const main = f.windows.at(-1)!;
    const who = { computerId: "c1", agentId: "ada" };
    const open = (e: unknown) => f.handlers.get("computer-window:open")!(e, who);
    const click = (w: typeof main) => w.webContents.emit("input-event", {}, { type: "mouseDown" });
    expect(open(pageOf(main))).toBe(false);
    click(main);
    // not a frame in the page, nor a page that isn't the hub's
    expect(open({ sender: main.webContents, senderFrame: { url: "https://hub/" } })).toBe(false);
    main.webContents.mainFrame.url = "https://elsewhere.example/";
    expect(open(pageOf(main))).toBe(false);
    main.webContents.mainFrame.url = "https://hub/";
    expect(open(pageOf(main))).toBe(true);
    // one click, one window
    expect(open(pageOf(main))).toBe(false);
    f.main.chatWindows.open({ agentId: null, channelId: "c1", call: false, files: [] });
    const chat = f.windows.at(-1)!;
    chat.webContents.mainFrame.url = "https://hub/?compact=1#/c/c1";
    expect(open(pageOf(chat))).toBe(false);
    click(chat);
    expect(open(pageOf(chat))).toBe(true);
    // never from the floating window itself, or anything else
    const { w, page } = floating(f);
    click(w);
    expect(await open(page)).toBe(false);
    expect(await open({ sender: {}, senderFrame: { url: "https://hub/" } })).toBe(false);
  });

  it("hears the call, mutes it, asks for one and saves a screenshot, and gets nothing else", async () => {
    const f = fixture();
    f.main.init();
    const { w, page } = floating(f);
    f.listeners.get("companion:call")!(hubEvent(f), CALL);
    expect(w.webContents.send).toHaveBeenCalledWith("companion:signal", expect.objectContaining({ call: expect.objectContaining({ agentId: "ada" }) }));
    expect(f.handlers.get("companion:state")!(page)).toMatchObject({ call: { agentId: "ada" } });
    f.listeners.get("companion:command")!(page, "mute");
    expect(f.windows[0].webContents.send).toHaveBeenCalledWith("companion:command", "mute");
    f.listeners.get("companion:talk")!(page, { agentId: "ada" });
    expect(await f.handlers.get("launcher:take")!(hubEvent(f))).toMatchObject({ agentId: "ada", call: true });
    expect(await f.handlers.get("file:save")!(page, "shot.jpg", new Uint8Array([1]).buffer)).toBe("shot.jpg");
    // not its settings, this computer, listening, the microphone or removing Bubble AI
    expect(await f.handlers.get("desktop-settings:state")!(page)).toBeNull();
    expect(f.handlers.get("desktop-settings:act")!(page, "pause", true)).toBeNull();
    expect(f.handlers.get("device:id")!(page)).toBeNull();
    expect(await f.handlers.get("removal:available")!(page)).toBe(false);
    expect(f.handlers.get("listen:start")!(page, {})).toBeNull();
    expect(await f.handlers.get("microphone:request")!(page)).toBe(false);
    expect(f.handlers.get("point:start")!(page, {})).toBe(false);
    expect(await f.handlers.get("launcher:take")!(page)).toBeNull();
    f.listeners.get("companion:call")!(page, null);
    expect(f.handlers.get("companion:state")!(page)).toMatchObject({ call: { agentId: "ada" } });
  });

  it("goes with the server it shows", async () => {
    const f = fixture();
    f.main.init();
    const { w } = floating(f);
    f.main.switchTo({ mode: "remote", hubUrl: "http://elsewhere:4747" });
    expect(w.close).toHaveBeenCalled();
    expect(f.main.computerWindows.windows()).toEqual([]);
  });
});

describe("coming back to a server this computer was on", () => {
  /** node.json holds another server's sign-in, and https://hub knows the one kept for it. */
  function away(service = false) {
    const f = fixture();
    f.main.init();
    f.engine.serviceRunning.mockResolvedValue(service);
    f.engine.restartService.mockResolvedValue(true);
    f.engine.restoreSignIn.mockImplementation(async (origin: string) => Object.assign(f.cfg, { hub: origin, token: "mine", nodeId: "mac" }));
    return f;
  }

  it("uses the same sign-in, with nobody signed in and no new computer", async () => {
    const f = away();
    f.executeJavaScript.mockResolvedValue(null);
    f.main.device.running.mockReturnValue(false);
    await f.main.startDevice({ confirmed: true });
    expect(f.engine.restoreSignIn).toHaveBeenCalledWith("https://hub", expect.anything());
    expect(f.fetch).not.toHaveBeenCalled();
    expect(f.main.device.start).toHaveBeenCalledTimes(1);
    expect(f.cfg.token).toBe("mine");
  });

  it("is the computer of the workspace someone is signed in to, not of another one on that server", async () => {
    const f = away();
    f.main.device.running.mockReturnValue(false);
    await f.main.startDevice({ confirmed: true });
    const { among } = f.engine.restoreSignIn.mock.calls[0]![1]!;
    f.fetch.mockResolvedValueOnce({ ok: true, json: async () => [{ id: "mac" }, { id: "other" }] });
    expect(await among!()).toEqual(["mac", "other"]);
    expect(String(f.fetch.mock.calls.at(-1)![0])).toBe("https://hub/api/nodes");
    f.fetch.mockResolvedValueOnce({ ok: false, json: async () => ({}) });
    await expect(among!()).rejects.toThrow();
  });

  it("restarts the service, which still runs on the other server's", async () => {
    const f = away(true);
    // Continue with that server: the window opens it, and this computer goes along by itself
    Object.assign(f.main.config, { mode: "remote", hubUrl: "https://hub", device: true });
    await f.handlers.get("setup:open")!(f.setupEvent());
    await vi.waitFor(() => expect(f.engine.restartService).toHaveBeenCalledWith("node"));
    expect(f.fetch).not.toHaveBeenCalled();
    expect(f.showMessageBox).not.toHaveBeenCalled();
  });

  it("adds nothing when the server can't be asked", async () => {
    const f = away();
    f.engine.restoreSignIn.mockRejectedValue(new Error("fetch failed"));
    await f.main.startDevice({ confirmed: true });
    expect(f.fetch).not.toHaveBeenCalled();
    expect(f.main.device.start).not.toHaveBeenCalled();
    expect(f.main.deviceLine()).toMatch(/Couldn't reach the hub/);
  });

  it("keeps the earlier sign-in when joining that server again, not the one the approval made", async () => {
    const f = away(true);
    f.engine.restoreSignIn.mockImplementation(async (origin: string) => Object.assign(f.cfg, { hub: origin, token: "mine", nodeId: "mac" }));
    const event = f.setupEvent();
    f.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ requestId: "r", secret: "s", code: "012345", expiresAt: new Date(Date.now() + 600000).toISOString() }) });
    await f.handlers.get("setup:request-join")!(event, "http://home:4747");
    f.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ status: "approved", nodeId: "spare", nodeToken: "spare-token", hubId: "hub-home" }) });
    expect(await f.handlers.get("setup:poll-join")!(event)).toEqual({ ok: true, status: "approved" });
    // only one in the workspace that approved it, and the computer the approval made isn't left behind
    expect(f.engine.restoreSignIn).toHaveBeenCalledWith("http://home:4747", expect.objectContaining({ hubId: "hub-home", beside: "spare" }));
    expect(f.engine.dropUnused).toHaveBeenCalledWith("http://home:4747", "spare-token");
    expect(f.cfg).toMatchObject({ token: "mine", nodeId: "mac" });
  });

  it("writes nothing when the server can't be asked while joining again, and tries once more", async () => {
    const f = away(true);
    const event = f.setupEvent();
    f.engine.restoreSignIn.mockRejectedValueOnce(new Error("the server said 502"));
    Object.assign(f.cfg, { hub: "https://elsewhere", token: "theirs", nodeId: "n" });
    f.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ requestId: "r", secret: "s", code: "012345", expiresAt: new Date(Date.now() + 600000).toISOString() }) });
    await f.handlers.get("setup:request-join")!(event, "http://home:4747");
    f.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ status: "approved", nodeId: "spare", nodeToken: "spare-token" }) });
    expect(await f.handlers.get("setup:poll-join")!(event)).toMatchObject({ ok: false });
    expect(f.cfg.token).toBe("theirs");
    // the approval is still held, so the next look finishes the job
    expect(await f.handlers.get("setup:poll-join")!(event)).toEqual({ ok: true, status: "approved" });
    expect(f.cfg).toMatchObject({ token: "mine", nodeId: "mac" });
  });

  it("goes back to its own sign-in when the one in use is turned down, with nobody signed in", async () => {
    const f = away();
    f.executeJavaScript.mockResolvedValue(null);
    f.main.device.running.mockReturnValue(false);
    Object.assign(f.cfg, { hub: "https://hub", token: "another-servers", nodeId: "other" });
    f.main.deviceRejected();
    expect(f.engine.writeNodeConfig).toHaveBeenCalledWith({ token: undefined }, { keep: true });
    await vi.waitFor(() => expect(f.main.device.start).toHaveBeenCalledTimes(1));
    expect(f.cfg.token).toBe("mine");
  });
});
