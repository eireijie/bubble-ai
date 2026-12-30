import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const { createSeenWindow } = createRequire(import.meta.url)("../src/seen-window.cjs");
const html = readFileSync(new URL("../src/seen.html", import.meta.url), "utf8");
const script = readFileSync(new URL("../src/seen.js", import.meta.url), "utf8");
const PAGE = pathToFileURL(fileURLToPath(new URL("../src/seen.html", import.meta.url))).href;

function fixture(o: { response?: number } = {}) {
  const handlers = new Map<string, (...args: any[]) => any>();
  const windows: Window[] = [];
  class Window extends EventEmitter {
    dead = false;
    webContents = Object.assign(new EventEmitter(), { mainFrame: { url: "" }, send: vi.fn(), setWindowOpenHandler: vi.fn() });
    show = vi.fn(); focus = vi.fn(); restore = vi.fn(); setMenuBarVisibility = vi.fn();
    isMinimized = () => false;
    loadFile = vi.fn(async (file: string) => { this.webContents.mainFrame.url = pathToFileURL(file).href; });
    constructor(public options: any) { super(); windows.push(this); }
    isDestroyed() { return this.dead; }
    close() { this.dead = true; this.emit("closed"); }
  }
  let change: (what: string) => void = () => {};
  const privacy = {
    entries: vi.fn(() => [{ id: "1", text: "x" }]),
    clear: vi.fn(),
    onChange: vi.fn((fn) => { change = fn; return () => {}; }),
  };
  const dialog = { showMessageBox: vi.fn(async () => ({ response: o.response ?? 0 })) };
  const seen = createSeenWindow({ BrowserWindow: Window, ipcMain: { handle: (name: string, fn: any) => handlers.set(name, fn) }, dialog, preload: "/preload.cjs", icon: "/icon.png", dark: () => true, privacy });
  const from = (w: Window, frame?: unknown) => ({ sender: w.webContents, senderFrame: frame ?? w.webContents.mainFrame });
  const invoke = (name: string, event: unknown) => handlers.get(name)!(event);
  return { seen, windows, privacy, dialog, from, invoke, change: (what: string) => change(what) };
}

describe("the window of what Bubble saw and did", () => {
  it("opens one window of the app's own, and brings it forward when asked again", () => {
    const f = fixture();
    expect(f.seen.isOpen()).toBe(false);
    f.seen.open();
    const [win] = f.windows;
    expect(win!.options).toMatchObject({ width: 480, height: 640, minWidth: 360, minHeight: 360, title: "What Bubble saw and did", icon: "/icon.png", show: false, backgroundColor: "#191919" });
    expect(win!.options.webPreferences).toEqual({ preload: "/preload.cjs", contextIsolation: true, sandbox: true, spellcheck: false });
    expect(win!.webContents.mainFrame.url).toBe(PAGE);
    expect(win!.webContents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: "deny" });
    const navigate = { preventDefault: vi.fn() };
    win!.webContents.emit("will-navigate", navigate);
    expect(navigate.preventDefault).toHaveBeenCalled();
    win!.emit("ready-to-show");
    expect(win!.show).toHaveBeenCalledOnce();
    f.seen.open();
    expect(f.windows).toHaveLength(1);
    expect(win!.focus).toHaveBeenCalled();
    win!.close();
    expect(f.seen.isOpen()).toBe(false);
    f.seen.open();
    expect(f.windows).toHaveLength(2);
  });

  it("answers only its own page, in its main frame", async () => {
    const f = fixture();
    f.seen.open();
    const [win] = f.windows;
    expect(await f.invoke("seen:entries", f.from(win!))).toEqual([{ id: "1", text: "x" }]);
    const other = { webContents: { mainFrame: { url: PAGE } } } as any;
    // another window, a frame inside this one, another page in this one
    expect(await f.invoke("seen:entries", f.from(other))).toBeNull();
    expect(await f.invoke("seen:clear", f.from(win!, { url: PAGE }))).toBeNull();
    win!.webContents.mainFrame.url = "https://evil.example/";
    expect(await f.invoke("seen:entries", f.from(win!))).toBeNull();
    expect(await f.invoke("seen:clear", f.from(win!))).toBeNull();
    expect(f.dialog.showMessageBox).not.toHaveBeenCalled();
    expect(f.privacy.clear).not.toHaveBeenCalled();
    expect(f.privacy.entries).toHaveBeenCalledOnce();
  });

  it("asks on that window before clearing", async () => {
    const no = fixture({ response: 1 });
    no.seen.open();
    expect(await no.invoke("seen:clear", no.from(no.windows[0]!))).toEqual([{ id: "1", text: "x" }]);
    expect(no.dialog.showMessageBox).toHaveBeenCalledWith(no.windows[0], expect.objectContaining({ message: "Clear the list?", buttons: ["Clear", "Cancel"], cancelId: 1 }));
    expect(no.privacy.clear).not.toHaveBeenCalled();
    const yes = fixture({ response: 0 });
    yes.seen.open();
    const event = yes.from(yes.windows[0]!);
    const [first, second] = await Promise.all([yes.invoke("seen:clear", event), yes.invoke("seen:clear", event)]);
    expect(second).toBeNull();
    expect(first).toEqual([{ id: "1", text: "x" }]);
    expect(yes.dialog.showMessageBox).toHaveBeenCalledOnce();
    expect(yes.privacy.clear).toHaveBeenCalledOnce();
  });

  it("tells its page when the list changes, and only then", () => {
    const f = fixture();
    f.change("seen");
    f.seen.open();
    const { send } = f.windows[0]!.webContents;
    f.change("settings");
    expect(send).not.toHaveBeenCalled();
    f.change("seen");
    expect(send).toHaveBeenCalledWith("seen:changed");
  });
});

/** The few DOM pieces the page uses; nothing here parses markup, so injected HTML can only ever be text. */
class Node {
  attrs: Record<string, string> = {};
  children: Node[] = [];
  listeners: Record<string, () => unknown> = {};
  className = "";
  title = "";
  dateTime = "";
  disabled = false;
  private own = "";
  constructor(public tag: string) {}
  get textContent(): string { return this.own + this.children.map((c) => c.textContent).join(""); }
  set textContent(v: string) { this.own = String(v); this.children = []; }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  append(...kids: Node[]) { this.children.push(...kids); }
  replaceChildren(...kids: Node[]) { this.own = ""; this.children = kids; }
  addEventListener(name: string, fn: () => unknown) { this.listeners[name] = fn; }
  all(tag?: string): Node[] { return [this, ...this.children.flatMap((c) => c.all())].filter((n) => !tag || n.tag === tag); }
}

async function flush() { for (let i = 0; i < 6; i++) await Promise.resolve(); }

async function load(entries: any[]) {
  const list = new Node("main");
  const clear = new Node("button");
  let changed = () => {};
  const bridge = { entries: vi.fn(async () => entries), clear: vi.fn(async () => (entries = [])), onChange: (fn: () => void) => (changed = fn) };
  const document = { getElementById: (id: string) => (id === "list" ? list : clear), createElement: (tag: string) => new Node(tag), createElementNS: (_ns: string, tag: string) => new Node(tag) };
  const on: Record<string, () => void> = {};
  runInNewContext(script, { window: { wispSeen: bridge, addEventListener: (name: string, fn: () => void) => (on[name] = fn) }, document, Intl, Date });
  await flush();
  return { list, clear, bridge, on, set: (next: any[]) => (entries = next), changed: () => changed() };
}

const daysAgo = (days: number) => {
  const d = new Date();
  d.setHours(12, 5, 0, 0);
  d.setDate(d.getDate() - days);
  return d.getTime();
};

describe("the seen page", () => {
  it("has a strict CSP, its own script, and never writes markup", () => {
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'self'" />`);
    expect(html).toContain(`<script src="seen.js"></script>`);
    expect(html).toContain("<title>What Bubble saw and did</title>");
    expect(script).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
  });

  it("shows days, then rows: time, icon, one sentence, and who did it on hover and read out", async () => {
    const page = await load([
      { id: "3", at: daysAgo(0), agent: "Scout", what: "saw", app: "Safari", text: "Read <b>Monthly sales</b> in Safari", how: "Point and Chat" },
      { id: "2", at: daysAgo(1), agent: "Scout", what: "did", app: "Numbers", text: "Filled in 6 prices in Numbers", how: "" },
      { id: "1", at: daysAgo(5), agent: "Juno", what: "saw", app: "Mail", text: "Read an email in Mail", how: "Live session" },
    ]);
    expect(page.list.all("h2").map((h) => h.textContent)).toEqual(["Today", "Yesterday", new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" }).format(daysAgo(5))]);
    const [first, second] = page.list.all("li");
    expect(first!.title).toBe("Scout · Point and Chat");
    expect(second!.title).toBe("Scout");
    const [time, icon, text, who] = first!.children;
    expect(time!.textContent).toBe(new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(daysAgo(0)));
    expect(icon!.attrs).toMatchObject({ width: "16", "stroke-width": "1.8", "aria-hidden": "true" });
    expect(icon!.children).toHaveLength(6); // scan-eye
    expect(second!.children[1]!.children).toHaveLength(1); // mouse-pointer-2
    expect(text!.textContent).toBe("Read <b>Monthly sales</b> in Safari");
    expect(who!.textContent).toBe("Scout · Point and Chat");
    expect(page.clear.disabled).toBe(false);
  });

  it("says Nothing yet with Clear off, and follows changes, focus and Clear", async () => {
    const page = await load([]);
    expect(page.list.textContent).toBe("Nothing yet");
    expect(page.clear.disabled).toBe(true);
    page.set([{ id: "1", at: daysAgo(0), agent: "a", what: "saw", app: "", text: "Read a page", how: "" }]);
    page.changed();
    await flush();
    expect(page.list.textContent).toContain("Read a page");
    page.on.focus!();
    await flush();
    expect(page.bridge.entries).toHaveBeenCalledTimes(3);
    page.clear.listeners.click!();
    await flush();
    expect(page.bridge.clear).toHaveBeenCalledOnce();
    expect(page.list.textContent).toBe("Nothing yet");
    expect(page.clear.disabled).toBe(true);
  });
});
