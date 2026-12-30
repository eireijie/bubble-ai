import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createSharePicker } = require("../src/share-picker.cjs");
const src = (name: string) => fileURLToPath(new URL(`../src/${name}`, import.meta.url));
const ICON = "data:image/png;base64,iVBORw0KGgo=";
const SHOT = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";

const LIST = {
  displays: [{ key: "screen:1", name: "Built-in Retina Display" }],
  windows: [{ key: "window:7", app: "Numbers", title: "Prices", icon: ICON }, { key: "window:9", app: "Safari", title: "Monthly sales", icon: "https://evil.example/x.png" }, { app: "No key" }],
  never: [{ name: "Passwords", icon: ICON, key: "window:1" }],
};

function fixture(o: { broken?: boolean } = {}) {
  const handlers = new Map<string, (...a: any[]) => any>();
  const ipc = Object.assign(new EventEmitter(), { handle: (name: string, fn: any) => void handlers.set(name, fn) });
  const windows: Win[] = [];
  class Win extends EventEmitter {
    dead = false;
    webContents = Object.assign(new EventEmitter(), { mainFrame: { url: "" }, send: vi.fn(), setWindowOpenHandler: vi.fn() });
    setMenu = vi.fn(); setAlwaysOnTop = vi.fn(); setVisibleOnAllWorkspaces = vi.fn(); show = vi.fn(); focus = vi.fn();
    loadFile = vi.fn(async (file: string) => {
      if (o.broken) throw new Error("gone");
      this.webContents.mainFrame.url = pathToFileURL(file).href;
    });
    constructor(public options: any) { super(); windows.push(this); }
    isDestroyed() { return this.dead; }
    destroy() { if (this.dead) return; this.dead = true; this.emit("closed"); }
    pictures() { return this.webContents.send.mock.calls.filter((c) => c[0] === "share-picker:picture").map((c) => c[1]); }
  }
  const screen = { getCursorScreenPoint: () => ({ x: 2000, y: 300 }), getDisplayNearestPoint: () => ({ workArea: { x: 1440, y: 25, width: 1920, height: 1055 } }) };
  const log = vi.fn();
  const picker = createSharePicker({ BrowserWindow: Win, ipcMain: ipc, screen, preload: "/preload.cjs", area: () => ({ x: 0, y: 28, width: 1440, height: 872 }), log });
  const win = () => windows.at(-1)!;
  const from = (w: Win = win()) => ({ sender: w.webContents, senderFrame: w.webContents.mainFrame });
  const init = (w?: Win) => handlers.get("share-picker:init")!(from(w));
  const choose = (key: unknown, w?: Win) => ipc.emit("share-picker:choose", from(w), key);
  const picture = vi.fn(async (key: string) => (key === "window:9" ? null : SHOT));
  const pick = (more: object = {}) => picker.pick({ agentName: "Scout", list: async () => LIST, picture, ...more });
  return { picker, pick, picture, windows, win, from, init, choose, ipc, log, Win };
}

describe("choosing what to share", () => {
  it("opens at once on the pointer's screen, a locked-down page of this app's", () => {
    const f = fixture();
    let listed = false;
    void f.pick({ list: () => new Promise(() => { listed = true; }) });
    const w = f.win();
    expect(w.options).toMatchObject({ width: 800, height: 640, x: 2000, y: 233, frame: false, transparent: true, webPreferences: { preload: "/preload.cjs", sandbox: true, contextIsolation: true } });
    expect(w.setAlwaysOnTop).toHaveBeenCalledWith(true, "pop-up-menu", 0);
    expect(w.loadFile).toHaveBeenCalledWith(src("share-picker.html"));
    w.emit("ready-to-show");
    expect(w.show).toHaveBeenCalled();
    expect(w.focus).toHaveBeenCalled();
    expect(listed).toBe(false);
    f.picker.cancel();
  });

  it("hands its page the list first and the pictures as they come, everything bounded", async () => {
    const f = fixture();
    void f.pick();
    const got = await f.init();
    expect(got).toEqual({
      agentName: "Scout",
      displays: [{ key: "screen:1", name: "Built-in Retina Display" }],
      windows: [{ key: "window:7", app: "Numbers", title: "Prices", icon: ICON }, { key: "window:9", app: "Safari", title: "Monthly sales", icon: null }],
      never: [{ name: "Passwords", icon: ICON }],
    });
    await vi.waitFor(() => expect(f.win().pictures()).toHaveLength(3));
    expect(f.win().pictures()).toEqual(expect.arrayContaining([{ key: "screen:1", picture: SHOT }, { key: "window:7", picture: SHOT }, { key: "window:9", picture: null }]));
    f.picker.cancel();
  });

  it("sends no picture that isn't one, and none once it's gone", async () => {
    const f = fixture();
    const held: ((shot: string) => void)[] = [];
    const odd = vi.fn(async (key: string) => (key === "screen:1" ? "file:///etc/passwd" : new Promise<string>((r) => held.push(r))));
    void f.pick({ picture: odd });
    await f.init();
    await vi.waitFor(() => expect(f.win().pictures()).toHaveLength(1));
    expect(f.win().pictures()).toEqual([{ key: "screen:1", picture: null }]);
    const first = f.win();
    f.picker.cancel();
    held.forEach((r) => r(SHOT));
    await new Promise((r) => setTimeout(r, 5));
    expect(first.pictures()).toHaveLength(1);
  });

  it("only takes a key it listed, from its own page", async () => {
    const f = fixture();
    const chosen = vi.fn();
    void f.pick().then(chosen);
    const w = f.win();
    // nothing to choose before the list has gone out
    f.choose("window:7");
    await f.init();
    for (const key of ["window:1", "window:2", "screen:2", 7, null, "__proto__"]) f.choose(key);
    const stranger = new f.Win({});
    stranger.webContents.mainFrame.url = w.webContents.mainFrame.url;
    f.choose("window:7", stranger);
    f.ipc.emit("share-picker:choose", { sender: w.webContents, senderFrame: { url: w.webContents.mainFrame.url } }, "window:7");
    f.ipc.emit("share-picker:cancel", f.from(stranger));
    await new Promise((r) => setTimeout(r, 0));
    expect(chosen).not.toHaveBeenCalled();
    expect(await f.init(stranger)).toBeNull();
    f.choose("window:7", w);
    await vi.waitFor(() => expect(chosen).toHaveBeenCalledWith("window:7"));
    expect(w.dead).toBe(true);
    // gone: a late choice is nobody's
    expect(() => f.ipc.emit("share-picker:choose", f.from(w), "window:7")).not.toThrow();
  });

  it("is nothing chosen when cancelled, closed, crashed or it can't open", async () => {
    const f = fixture();
    const cancelled = f.pick();
    f.ipc.emit("share-picker:cancel", f.from());
    expect(await cancelled).toBeNull();
    const closed = f.pick();
    f.win().destroy();
    expect(await closed).toBeNull();
    const crashed = f.pick();
    f.win().webContents.emit("render-process-gone");
    expect(await crashed).toBeNull();
    const g = fixture({ broken: true });
    expect(await g.pick()).toBeNull();
    expect(g.log).toHaveBeenCalledWith("share: gone");
  });

  it("a new one ends the old, and a list that can't be had says so until it's closed", async () => {
    const f = fixture();
    const first = f.pick();
    const old = f.win();
    const second = f.pick({ list: async () => { throw new Error("no windows"); } });
    expect(await first).toBeNull();
    expect(old.dead).toBe(true);
    expect(await f.init()).toEqual({ agentName: "Scout", failed: true });
    expect(f.log).toHaveBeenCalledWith("share: no windows");
    f.picker.cancel();
    expect(await second).toBeNull();
  });

  it("has a strict page that shows names as text and only real clicks and keys share", () => {
    const html = readFileSync(src("share-picker.html"), "utf8"), js = readFileSync(src("share-picker.js"), "utf8");
    expect(html).toContain("default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src data:");
    expect(js).not.toMatch(/innerHTML|insertAdjacent|outerHTML|document\.write/);
    // every way to choose or share checks it was really the person
    const listeners = js.match(/addEventListener\("(click|dblclick|keydown)"[^\n]*/g)!;
    expect(listeners).toHaveLength(5);
    for (const line of listeners) expect(line).toMatch(/isTrusted|\{$/);
    expect(js).toContain('document.addEventListener("keydown", (e) => {\n    if (!e.isTrusted) return;');
    expect(js).toContain('button.addEventListener("dblclick", (e) => {\n      if (!e.isTrusted) return;');
  });
});
