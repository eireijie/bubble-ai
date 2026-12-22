import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const filename = fileURLToPath(new URL("../src/work.cjs", import.meta.url));
const dir = filename.slice(0, filename.lastIndexOf("/"));
const ASK = pathToFileURL(`${dir}/work-ask.html`).href, BAR = pathToFileURL(`${dir}/work-bar.html`).href;

function fixture(o: { helper?: string | null; focused?: boolean } = {}) {
  const handlers = new Map<string, (...a: any[]) => any>();
  const ipc = Object.assign(new EventEmitter(), { handle: (name: string, fn: any) => void handlers.set(name, fn) });
  const windows: Window[] = [];
  class Window extends EventEmitter {
    dead = false; focused = o.focused ?? true;
    webContents = Object.assign(new EventEmitter(), { mainFrame: { url: "" }, send: vi.fn(), setWindowOpenHandler: vi.fn(), isLoading: () => false });
    setAlwaysOnTop = vi.fn(); setVisibleOnAllWorkspaces = vi.fn(); setIgnoreMouseEvents = vi.fn(); setMenu = vi.fn(); setBounds = vi.fn(); moveAbove = vi.fn();
    show = vi.fn(); hide = vi.fn(); showInactive = vi.fn();
    loadURL = vi.fn(async (u: string) => { this.webContents.mainFrame.url = u; });
    loadFile = vi.fn(async (f: string, q?: any) => { this.webContents.mainFrame.url = `${pathToFileURL(f).href}${q ? `?${new URLSearchParams(q.query)}` : ""}`; });
    constructor(public options: any) { super(); windows.push(this); }
    isDestroyed() { return this.dead; }
    isFocused() { return this.focused; }
    getBounds() { return { x: 0, y: 0, width: 1000, height: 700 }; }
    destroy() { if (this.dead) return; this.dead = true; this.emit("closed"); }
  }
  const power = new EventEmitter();
  const screen = { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 28, width: 1440, height: 860 } }), getDisplayMatching: () => ({ workArea: { x: 0, y: 28, width: 1440, height: 860 } }) };
  // the bridge itself, with the pieces this file is about pulled out
  let given: any, current: number | null = null, ids = 0;
  const hands = {
    available: () => o.helper !== null, status: vi.fn(async () => ({ accessibility: true, screen: true })), requestAccess: vi.fn(async () => true),
    start: vi.fn(() => ({ id: (current = ++ids) })), current: () => current, act: vi.fn(async () => ({ ok: true })),
    stop: vi.fn(() => { current = null; return { apps: ["Numbers"] }; }),
  };
  const real = createRequire(filename);
  const module = { exports: null as any };
  runInNewContext(readFileSync(filename, "utf8"), {
    module, URL, URLSearchParams, process: { ...process, platform: "darwin" }, __dirname: dir, setTimeout, clearTimeout, Date,
    require: (name: string) => (name === "electron" ? { BrowserWindow: Window, app: { getPreferredSystemLanguages: () => ["en-US"] }, ipcMain: ipc, powerMonitor: power, screen } : name === "./hands.cjs" ? { createHands: (x: any) => { given = x; return hands; } } : real(name)),
  });
  const main = new Window({});
  main.webContents.mainFrame.url = "http://hub/#/c/dm/screen";
  const show = vi.fn();
  const work = module.exports({ helper: o.helper === undefined ? "/h" : o.helper, mainWindow: () => main, origin: () => "http://hub", show, readMs: 0 });
  work.ready();
  work.watch(main);
  /** the person clicks in Bubble AI's window */
  const click = () => main.webContents.emit("input-event", {}, { type: "mouseUp" });
  const from = (w: Window) => ({ sender: w.webContents, senderFrame: w.webContents.mainFrame });
  const invoke = (name: string, w: Window, ...a: unknown[]) => handlers.get(name)!(from(w), ...a);
  const send = (name: string, w: Window, ...a: unknown[]) => ipc.emit(name, from(w), ...a);
  return { work, main, windows, hands, given, show, invoke, send, power, click, start: () => { click(); return invoke("work:start", main, { agentName: "Scout" }); }, bar: () => windows.find((w) => w.webContents.mainFrame.url === BAR && !w.dead), ask: () => windows.findLast((w) => w.webContents.mainFrame.url.startsWith(ASK) && !w.dead) };
}
afterEach(() => vi.useRealTimers());

describe("working on this Mac, the windows", () => {
  it("starts only from Bubble AI's own page, in the window that's in use", async () => {
    const f = fixture();
    const stranger = f.windows[0];
    stranger.webContents.mainFrame.url = "https://evil.example/";
    expect(await f.start()).toBeNull();
    stranger.webContents.mainFrame.url = "http://hub/#/c/dm/screen";
    f.main.focused = false;
    expect(await f.start()).toBeNull();
    expect(f.hands.start).not.toHaveBeenCalled();
    f.main.focused = true;
    expect(await f.start()).toEqual({ id: 1 });
    expect(f.main.hide).toHaveBeenCalled();
    expect(f.bar()!.setIgnoreMouseEvents).toHaveBeenCalledWith(true, { forward: true });
  });

  it("starts only right after a real click there, and one click starts one piece of work", async () => {
    vi.useFakeTimers();
    const f = fixture();
    // the page asks by itself (focus it can ask for; a click it can't make)
    expect(await f.invoke("work:start", f.main, { agentName: "Scout" })).toBeNull();
    f.main.webContents.emit("input-event", {}, { type: "mouseMove" });
    expect(await f.invoke("work:start", f.main, { agentName: "Scout" })).toBeNull();
    f.click();
    vi.advanceTimersByTime(6000);
    expect(await f.invoke("work:start", f.main, { agentName: "Scout" })).toBeNull();
    f.main.webContents.emit("before-input-event", {}, { type: "keyDown" });
    expect(await f.invoke("work:start", f.main, { agentName: "Scout" })).toEqual({ id: 1 });
    expect(await f.invoke("work:start", f.main, { agentName: "Other" })).toBeNull();
  });

  it("after Stop, starting again takes a yes to the app's own question, not just any click", async () => {
    const f = fixture();
    await f.start();
    f.send("work-bar:command", f.bar()!, { type: "stop" });
    const again = f.start();
    const ask = f.ask()!;
    expect(new URL(ask.webContents.mainFrame.url).searchParams.get("start")).toBe("1");
    ask.emit("ready-to-show");
    f.send("work-ask:answer", ask, false);
    expect(await again).toEqual({ declined: true });
    expect(f.hands.start).toHaveBeenCalledTimes(1);
    const third = f.start();
    f.ask()!.emit("ready-to-show");
    f.send("work-ask:answer", f.ask()!, true);
    expect(await third).toEqual({ id: 2 });
    // locked, or gone to its own computer instead: a question left up is over, and the next start asks too
    f.send("work-bar:command", f.bar()!, { type: "own" });
    const fourth = f.start(), left = f.ask()!;
    left.emit("ready-to-show");
    f.power.emit("lock-screen");
    expect(left.dead).toBe(true);
    f.send("work-ask:answer", left, true);
    expect(await fourth).toEqual({ declined: true });
    expect(f.hands.start).toHaveBeenCalledTimes(2);
  });

  it("the strip is the app's own page: the hub only fills in the words, and can't draw or replace it", () => {
    const f = fixture();
    f.start();
    const bar = f.bar()!;
    expect(bar.loadURL).not.toHaveBeenCalled();
    const state = { bar: { name: "Someone else", said: "a\u202eb\n" + "x".repeat(900), line: "<b>hi</b>", ready: true, types: true, level: 9, look: { color: "url(http://evil)", photo: "http://evil" }, html: "<script>" }, ask: { id: "a1", summary: "Order?", plain: true, spoken: true }, using: "Nothing" };
    f.send("work:state", f.main, state);
    const [channel, sent] = bar.webContents.send.mock.calls.at(-1)!;
    expect(channel).toBe("work-bar:state");
    expect(sent).toMatchObject({ name: "Scout", using: "", line: "<b>hi</b>", level: 1, color: undefined, ask: { id: "a1", summary: "Order?", plain: true, spoken: true } });
    expect(sent.said).toHaveLength(200);
    expect(sent.said.startsWith("a b x")).toBe(true);
    expect(JSON.stringify(sent)).not.toMatch(/evil|script|Someone else/);
    // which app it's in comes from the work itself
    f.given.onStep({ app: "Numbers" });
    expect(bar.webContents.send.mock.calls.at(-1)![1].using).toBe("Numbers");
    // another page can't speak for the strip or fill it
    const sends = bar.webContents.send.mock.calls.length;
    f.send("work:state", bar, state);
    f.send("work-bar:command", f.main, { type: "stop" });
    expect(bar.webContents.send.mock.calls).toHaveLength(sends);
    expect(f.hands.stop).not.toHaveBeenCalled();
    const js = readFileSync(`${dir}/work-bar.js`, "utf8"), html = readFileSync(`${dir}/work-bar.html`, "utf8");
    expect(js).not.toMatch(/innerHTML|insertAdjacent|outerHTML/);
    expect(js).toContain("e.isTrusted");
    expect(html).toMatch(/default-src 'none'/);
  });

  it("the menu bar has a Stop of its own while it's on", () => {
    const f = fixture();
    expect(f.work.menu()).toEqual([]);
    f.start();
    const [stop] = f.work.menu();
    expect(stop.label).toBe("Stop Scout on This Mac");
    stop.click();
    expect(f.hands.stop).toHaveBeenCalled();
    // the page hears it just as from the strip's own Stop, so the call ends too
    expect(f.main.webContents.send.mock.calls.map((c: any[]) => c[0])).toEqual(["work:over", "work:command"]);
    expect(f.work.menu()).toEqual([]);
  });

  it("only its own question allows an app: not the hub's page, not the strip, not another file", async () => {
    const f = fixture();
    f.start();
    const answered = vi.fn();
    void f.given.askPerson({ agentName: "Scout", appName: "Mail" }).then(answered);
    const ask = f.ask()!;
    expect(new URL(ask.webContents.mainFrame.url).searchParams.get("app")).toBe("Mail");
    f.send("work-ask:answer", ask, true);
    // it wasn't showing yet: that click was meant for something else
    await Promise.resolve(); expect(answered).not.toHaveBeenCalled();
    ask.emit("ready-to-show");
    f.send("work-ask:answer", f.main, true);
    f.send("work-ask:answer", f.bar()!, true);
    f.send("work-ask:answer", ask, "yes");
    await Promise.resolve(); expect(answered).not.toHaveBeenCalled();
    f.send("work-ask:answer", ask, true);
    await vi.waitFor(() => expect(answered).toHaveBeenCalledWith(true));
    expect(ask.dead).toBe(true);
  });

  it("a question nobody answers, or that was closed, isn't a yes", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.start();
    const first = f.given.askPerson({ agentName: "Scout", appName: "Mail" });
    f.ask()!.emit("ready-to-show");
    await vi.advanceTimersByTimeAsync(121_000);
    expect(await first).toBeNull();
    const second = f.given.askPerson({ agentName: "Scout", appName: "Mail" });
    f.ask()!.destroy();
    expect(await second).toBeNull();
  });

  it("stop on the strip lets go of the Mac at once, before the page hears", () => {
    const f = fixture();
    f.start();
    const bar = f.bar()!;
    f.send("work-bar:command", bar, { type: "stop" });
    expect(f.hands.stop).toHaveBeenCalled();
    expect(bar.dead).toBe(true);
    expect(f.show).toHaveBeenCalled();
    expect(f.main.webContents.send.mock.calls.map((c: any[]) => c[0])).toEqual(["work:over", "work:command"]);
    expect(f.main.webContents.send).toHaveBeenCalledWith("work:over", { id: 1, apps: ["Numbers"] });
    // and nothing from a window that isn't the strip counts
    const g = fixture();
    g.start();
    g.hands.stop.mockClear();
    g.send("work-bar:command", g.main, { type: "stop" });
    expect(g.hands.stop).not.toHaveBeenCalled();
  });

  it("ends when the Mac locks or sleeps, and when the strip closes", () => {
    for (const how of ["lock-screen", "suspend", "user-did-resign-active", "closed"] as const) {
      const f = fixture();
      f.start();
      if (how === "closed") f.bar()!.destroy(); else f.power.emit(how);
      expect(f.hands.stop).toHaveBeenCalled();
      expect(f.bar()).toBeUndefined();
      expect(f.main.webContents.send.mock.calls.at(-1)![1].why ?? "").toMatch(how === "lock-screen" ? /locked/ : how === "suspend" ? /sleep/ : how === "closed" ? /^$/ : /signed in/);
    }
  });

  it("draws a line right above the window it's in, and none it can't place", () => {
    const f = fixture();
    f.start();
    const before = f.windows.length;
    f.given.onStep({ app: "Numbers", frame: { x: 100, y: 50, width: 800, height: 600 }, at: { x: 500, y: 300, width: 40, height: 20 } });
    f.given.onStep({ app: "Numbers", frame: { x: 0, y: 0, width: 5, height: 5 }, windowId: 4 });
    f.given.onStep({ app: "Numbers", frame: { x: NaN, y: 0, width: 500, height: 500 }, windowId: 4 });
    expect(f.windows).toHaveLength(before);
    f.given.onStep({ app: "Numbers", frame: { x: 100, y: 50, width: 800, height: 600 }, windowId: 42, at: { x: 500, y: 300, width: 40, height: 20 } });
    const line = f.windows.at(-1)!;
    expect(line.options.focusable).toBe(false);
    expect(line.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
    expect(line.moveAbove).toHaveBeenCalledWith("window:42:0");
    expect(line.webContents.send).toHaveBeenCalledWith("work-outline:draw", { name: "Scout", at: { x: 420, y: 260 } });
    f.work.stop();
    expect(line.dead).toBe(true);
  });

  it("the question shows names as text, and a script can't click it", () => {
    const js = readFileSync(`${dir}/work-ask.js`, "utf8"), html = readFileSync(`${dir}/work-ask.html`, "utf8");
    expect(js).toContain("textContent");
    expect(js).not.toMatch(/innerHTML|insertAdjacent/);
    expect(js).toContain("e.isTrusted");
    expect(html).toMatch(/default-src 'none'/);
  });

  it("offers nothing where the helper isn't there", async () => {
    const f = fixture({ helper: null });
    expect(f.work.available()).toBe(false);
    expect(await f.invoke("work:status", f.main)).toBeNull();
  });
});
