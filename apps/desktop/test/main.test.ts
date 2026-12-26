import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

function fixture(pending = false, saved: Record<string, any> = {}, migrationDone: Promise<unknown> = Promise.resolve()) {
  const handlers = new Map<string, (...args: any[]) => any>();
  let ready: () => Promise<void> = async () => {};
  const app = Object.assign(new EventEmitter(), {
    getPath: () => "/desktop-test", getVersion: () => "0.0.1", requestSingleInstanceLock: () => true,
    setName: vi.fn(), setPath: vi.fn(), setAsDefaultProtocolClient: vi.fn(), setAboutPanelOptions: vi.fn(), isReady: () => false, whenReady: () => ({ then: (fn: () => Promise<void>) => { ready = fn; return { catch: vi.fn() }; } }),
  });
  const loadFile = vi.fn();
  const writeFileSync = vi.fn();
  const windows: Window[] = [];
  const executeJavaScript = vi.fn(async (): Promise<string | null> => "session-token");
  const showNotification = vi.fn();
  const showMessageBox = vi.fn();
  const updater = { menu: () => [], start: vi.fn(), stop: vi.fn(), installOnQuit: vi.fn(() => false) };
  const buddy = { menu: () => ({ label: "Desk buddy" }), connect: vi.fn(), ready: vi.fn(), destroy: vi.fn() };
  class Window extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: { url: "https://hub/" },
      getURL: () => this.webContents.mainFrame.url, executeJavaScript, setWindowOpenHandler: vi.fn(),
    });
    loadFile = loadFile;
    loadURL = vi.fn();
    isMinimized = () => false;
    show = vi.fn(); focus = vi.fn(); hide = vi.fn();
    constructor() { super(); windows.push(this); }
  }
  const cfg: Record<string, any> = { hub: "https://old", token: "old-token", name: "device" };
  const engine = {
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
    writeNodeConfig: (patch: object) => Object.assign(cfg, patch),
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
  const defaultSession = new EventEmitter();
  const downloads = { ...createRequire(import.meta.url)("../src/downloads.cjs"), saveFile: vi.fn(async (dir: string, name: string) => `${dir}/${name}`), handleDownloads: vi.fn() };
  const downloadFinished = vi.fn();
  Object.assign(app, { dock: { downloadFinished } });
  const config = { ...(pending ? { cloudPending: { server, key: "secret-key" } } : {}), ...saved };
  const filename = fileURLToPath(new URL("../src/main.cjs", import.meta.url));
  const require = createRequire(filename);
  const module = { exports: {} as any };
  const fetch = vi.fn(async (_url, init) => {
    expect(init.signal).toBeInstanceOf(AbortSignal);
    return { ok: true, json: async () => ({ token: "new-token", node: { id: "n" } }) };
  });
  const code = readFileSync(filename, "utf8") + `\nmodule.exports = { startDevice, readDeviceStatus, deviceLine, trayMenu, appMenu, showPendingCloud, device,
    init() { win = new BrowserWindow(); hubOrigin = 'https://hub'; config.device = true; },
    service() { deviceBy = 'service'; }, byApp() { deviceBy = 'app'; }, config };`;
  runInNewContext(code, {
    module, __dirname: path.dirname(filename), URL, AbortSignal, fetch,
    process: { ...process, platform: "linux" }, setTimeout: vi.fn(), clearTimeout: vi.fn(), setInterval: vi.fn(), clearInterval: vi.fn(),
    require: (name: string) => {
      if (name === "electron") return { app, BrowserWindow: Window,
        ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn), on: vi.fn() },
        dialog: { showMessageBox }, Menu: { buildFromTemplate: (items: unknown[]) => items, setApplicationMenu: vi.fn() },
        nativeImage: { createFromPath: () => ({ resize: vi.fn() }) }, Tray: class { on = vi.fn(); },
        Notification: class { static isSupported = () => true; show = showNotification; },
        session: { defaultSession },
      };
      if (name === "node:fs") return { readFileSync: () => JSON.stringify(config), mkdirSync: vi.fn(), writeFileSync, existsSync: () => false };
      if (name === "./migration.cjs") return { createMigration: () => ({ prepare: () => ({ userData: "/desktop-test" }), migrateServices: () => migrationDone }) };
      if (name === "./engine.cjs") return engine;
      if (name === "./cloud.cjs") return cloud;
      if (name === "./buddy.cjs") return () => buddy;
      if (name === "./updater.cjs") return { createUpdater: () => updater };
      if (name === "./downloads.cjs") return downloads;
      return require(name);
    },
  });
  return { main: module.exports, cfg, app, updater, cloud, buddy, engine, handlers, downloads, downloadFinished, defaultSession, fetch, loadFile, showNotification, showMessageBox, ready: () => ready(), server, windows, executeJavaScript,
    savedConfig: () => JSON.parse(writeFileSync.mock.calls.at(-1)![1]),
    setupEvent: () => {
      const window = windows.at(-1)!;
      window.webContents.mainFrame.url = new URL("../src/setup.html", import.meta.url).href;
      return { sender: window.webContents, senderFrame: window.webContents.mainFrame };
    },
  };
}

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
    // the screen switches still work: the other copy reads them from node.json
    expect((f.main.trayMenu() as { label?: string; visible?: boolean }[]).find((i) => i.label === "Let Me Use This Screen from Bubble AI")?.visible).toBe(true);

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
  const labels = (f: ReturnType<typeof fixture>) => (f.main.trayMenu() as { label?: string }[]).map((i) => i.label);

  it("stays removed when it was forgotten there, and offers to connect again", async () => {
    const f = await added();
    exits(f, "forgotten");
    expect(f.main.config.device).toBe(false);
    expect(f.savedConfig().device).toBe(false);
    expect(f.cfg.token).toBeUndefined();
    expect(f.main.deviceLine()).toBe("This computer: not a device");
    expect(labels(f)).toContain("Connect This Computer for Agents…");
    expect((await f.handlers.get("desktop:info")!(hubPage(f))).nodeId).toBeNull();
  });

  it("is a new device after Add, and the page hears which one", async () => {
    const f = await added();
    exits(f, "forgotten");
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
    expect(f.main.deviceLine()).toBe("This computer: becomes a device when you sign in");
  });

  it("lets the tray connect again when the service's device was forgotten", async () => {
    const f = fixture();
    f.main.init();
    Object.assign(f.cfg, { hub: "https://hub", token: "t", nodeId: "mac" });
    await f.main.startDevice({ quiet: true });
    f.main.device.running.mockReturnValue(false);
    f.engine.tokenRejected.mockResolvedValue(true);
    await f.main.readDeviceStatus();
    expect(labels(f)).toContain("Connect This Computer for Agents…");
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
    const entry = relaunched.main.trayMenu().find((i: any) => i.label === "Unfinished Cloud Server…");
    entry.click();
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
    expect(f.main.trayMenu().some((i: any) => i.label === "Unfinished Cloud Server…")).toBe(false);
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
    expect(f.main.trayMenu().some((i: any) => i.label === "Unfinished Cloud Server…")).toBe(false);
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
    expect(open({ url: "about:blank" })).toEqual({ action: "allow" });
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

describe("this computer's screen for agents", () => {
  const hubEvent = (f: ReturnType<typeof fixture>) => ({ sender: f.windows[0].webContents, senderFrame: f.windows[0].webContents.mainFrame });

  it("asks once before agents can use this screen, and turns it on only after Allow", async () => {
    const f = fixture();
    f.main.init();
    f.showMessageBox.mockResolvedValue({ response: 0 });
    const r = await f.handlers.get("permissions:status")!(hubEvent(f));
    expect(f.showMessageBox).toHaveBeenCalledOnce();
    expect(f.showMessageBox.mock.calls[0][1]).toMatchObject({ message: "Allow this device to be used in Bubble AI", buttons: ["Allow", "Not now"] });
    expect(r).toMatchObject({ platform: "linux", screenOn: true });
    expect(f.cfg.screenConsent).toBe(true);
    expect(f.cfg.shareScreen).toBe(true);
    // answered: never asked again
    await f.handlers.get("permissions:status")!(hubEvent(f));
    expect(f.showMessageBox).toHaveBeenCalledOnce();
    expect(f.windows).toHaveLength(1);
  });

  it("asks a device an older version turned on without asking, and turns it off on Turn off", async () => {
    const f = fixture();
    f.cfg.shareScreen = true; // screenOnByDefault wrote this before the question existed
    f.main.init();
    f.showMessageBox.mockResolvedValue({ response: 1 });
    expect(await f.handlers.get("permissions:status")!(hubEvent(f))).toMatchObject({ screenOn: false });
    expect(f.showMessageBox.mock.calls[0][1]).toMatchObject({ buttons: ["Keep on", "Turn off"] });
    expect(f.cfg).toMatchObject({ screenConsent: false, shareScreen: false });
    await f.handlers.get("permissions:status")!(hubEvent(f));
    expect(f.showMessageBox).toHaveBeenCalledOnce();
  });

  it("keeps an older device's screen on after Keep on", async () => {
    const f = fixture();
    f.cfg.shareScreen = true;
    f.main.init();
    f.showMessageBox.mockResolvedValue({ response: 0 });
    expect(await f.handlers.get("permissions:status")!(hubEvent(f))).toMatchObject({ screenOn: true });
    expect(f.cfg).toMatchObject({ screenConsent: true, shareScreen: true });
  });

  it("stays off when the person says Not now, and doesn't ask again", async () => {
    const f = fixture();
    f.main.init();
    f.showMessageBox.mockResolvedValue({ response: 1 });
    expect(await f.handlers.get("permissions:status")!(hubEvent(f))).toMatchObject({ screenOn: false });
    expect(f.cfg.screenConsent).toBe(false);
    expect(f.cfg.shareScreen).toBeUndefined();
    await f.handlers.get("permissions:status")!(hubEvent(f));
    expect(f.showMessageBox).toHaveBeenCalledOnce();
  });

  it("a device joining later asks too (connecting it asks before its screen turns on)", async () => {
    const f = fixture();
    f.main.init();
    f.showMessageBox.mockResolvedValue({ response: 1 });
    await f.main.startDevice({ quiet: true, confirmed: true });
    expect(f.showMessageBox.mock.calls.some((c: any[]) => c[1]?.message === "Allow this device to be used in Bubble AI")).toBe(true);
    expect(f.cfg.shareScreen).toBeUndefined();
  });

  it("stays off when someone at the device turned it off", async () => {
    const f = fixture();
    f.main.init();
    f.cfg.shareScreen = false;
    expect(await f.handlers.get("permissions:status")!(hubEvent(f))).toMatchObject({ screenOn: false });
    expect(f.cfg.shareScreen).toBe(false);
  });

  it("shows the screen switches while this server's device token is saved here, whichever process runs it", () => {
    const f = fixture();
    f.main.init();
    Object.assign(f.cfg, { hub: "https://hub", token: "t", shareScreen: true });
    f.main.device.running.mockReturnValue(false); // the app's own device stopped: another process connected in its place
    const visible = (label: string) => (f.main.trayMenu() as { label?: string; visible?: boolean }[]).find((i) => i.label === label)?.visible;
    expect(visible("Let Me Use This Screen from Bubble AI")).toBe(true);
    expect(visible("Pick a Screen Code…")).toBe(true);
    expect(visible("Pause Agents on This Computer")).toBe(true);
    // the app isn't running it, so the menu still offers to connect (which takes it back)
    expect((f.main.trayMenu() as { label?: string }[]).some((i) => i.label === "Connect This Computer for Agents…")).toBe(true);
    f.cfg.hub = "https://another-server";
    expect(visible("Let Me Use This Screen from Bubble AI")).toBe(false);
    Object.assign(f.cfg, { hub: "https://hub" });
    f.main.config.device = false; // disconnected here: the token stays in node.json, the switches go
    expect(visible("Let Me Use This Screen from Bubble AI")).toBe(false);
  });

  it("turning it on from the tray doesn't pop up the screen code window", () => {
    const f = fixture();
    f.main.init();
    f.cfg.shareScreen = false;
    const item = (f.main.trayMenu() as { label?: string; click?: (i: { checked: boolean }) => void }[]).find((i) => i.label === "Let Me Use This Screen from Bubble AI")!;
    item.click!({ checked: true });
    expect(f.cfg.shareScreen).toBe(true);
    expect(f.windows).toHaveLength(1);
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
    item().click!({ checked: false });
    expect(f.cfg).toMatchObject({ allowFullAccess: false, fullAccessOff: true });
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
