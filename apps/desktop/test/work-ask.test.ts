import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createAsk } = require("../src/work-ask.cjs");
const src = (name: string) => fileURLToPath(new URL(`../src/${name}`, import.meta.url));
const PAGE = pathToFileURL(src("work-ask.html")).href;
const ICON = "data:image/png;base64,iVBORw0KGgo=";

function fixture(o: { readMs?: number; broken?: boolean } = {}) {
  const ipc = new EventEmitter();
  const windows: Win[] = [];
  class Win extends EventEmitter {
    dead = false;
    query = new URLSearchParams();
    pill = 50;
    webContents = Object.assign(new EventEmitter(), { mainFrame: { url: "" }, setWindowOpenHandler: vi.fn(), executeJavaScript: vi.fn(async () => this.pill) });
    setMenu = vi.fn(); setAlwaysOnTop = vi.fn(); setVisibleOnAllWorkspaces = vi.fn(); showInactive = vi.fn(); setBounds = vi.fn();
    getBounds() { return { x: this.options.x, y: this.options.y, width: this.options.width, height: this.options.height }; }
    loadFile = vi.fn(async (file: string, q: { query: Record<string, string> }) => {
      if (o.broken) throw new Error("gone");
      this.query = new URLSearchParams(q.query);
      this.webContents.mainFrame.url = `${pathToFileURL(file).href}?${this.query}`;
    });
    constructor(public options: any) { super(); windows.push(this); }
    isDestroyed() { return this.dead; }
    destroy() { if (this.dead) return; this.dead = true; this.emit("closed"); }
  }
  const log = vi.fn();
  const asker = createAsk({ BrowserWindow: Win, ipcMain: ipc, preload: "/preload.cjs", area: () => ({ x: 100, y: 28, width: 1440, height: 860 }), askMs: 120_000, readMs: o.readMs ?? 500, log });
  const from = (w: Win) => ({ sender: w.webContents, senderFrame: w.webContents.mainFrame });
  const answer = (w: Win, yes: unknown) => ipc.emit("work-ask:answer", from(w), yes);
  return { asker, windows, answer, ipc, from, log, last: () => windows.at(-1)! };
}
afterEach(() => vi.useRealTimers());

describe("the Mac app's own question", () => {
  it("is this app's page at the bottom of the screen, locked down, above other apps", () => {
    const f = fixture();
    void f.asker.ask({ agentName: "Scout", appName: "Numbers", icon: ICON });
    const w = f.last();
    expect(w.options).toMatchObject({ width: 660, height: 150, x: 490, y: 730, frame: false, transparent: true, webPreferences: { preload: "/preload.cjs", sandbox: true, contextIsolation: true } });
    expect(w.setAlwaysOnTop).toHaveBeenCalledWith(true, "pop-up-menu", 0);
    expect(Object.fromEntries(w.query)).toEqual({ agent: "Scout", app: "Numbers", icon: ICON });
    const open = w.webContents.setWindowOpenHandler.mock.calls[0]![0];
    expect(open()).toEqual({ action: "deny" });
    const nav = { preventDefault: vi.fn() };
    w.webContents.emit("will-navigate", nav, "https://evil.example/");
    expect(nav.preventDefault).toHaveBeenCalled();
    f.asker.cancel();
  });

  it("is as tall as a long question needs, growing upward so the answers stay where they were", async () => {
    const f = fixture();
    void f.asker.ask({ agentName: "Scout", appName: "Numbers" });
    f.last().webContents.emit("did-finish-load");
    await Promise.resolve();
    expect(f.last().setBounds).not.toHaveBeenCalled();
    void f.asker.ask({ agentName: "Scout", appName: "Numbers" });
    f.last().pill = 180;
    f.last().webContents.emit("did-finish-load");
    await vi.waitFor(() => expect(f.last().setBounds).toHaveBeenCalledWith({ x: 490, y: 610, width: 660, height: 270 }));
    f.asker.cancel();
  });

  it("asks this app's own questions in their own words, in the same one window", async () => {
    const f = fixture({ readMs: 0 });
    const app = f.asker.ask({ agentName: "Scout", appName: "Numbers" });
    const own = f.asker.ask({ plain: "Let agents see Slack again?", yes: "Yes", icon: ICON });
    // never two on top of each other: the one before is over, with no answer
    expect(await app).toBeNull();
    expect(Object.fromEntries(f.last().query)).toEqual({ plain: "Let agents see Slack again?", yes: "Yes" });
    expect(f.last().setAlwaysOnTop).toHaveBeenCalledWith(true, "pop-up-menu", 0);
    f.last().emit("ready-to-show");
    // a yes about how long means nothing here
    f.answer(f.last(), "always");
    f.answer(f.last(), true);
    expect(await own).toBe(true);
  });

  it("takes an icon only as a small PNG picture, and none for the question about starting", () => {
    const f = fixture();
    void f.asker.ask({ agentName: "Scout", appName: "Numbers", icon: "https://evil.example/x.png" });
    expect(f.last().query.has("icon")).toBe(false);
    void f.asker.ask({ agentName: "Scout", start: true, icon: ICON });
    expect(Object.fromEntries(f.last().query)).toEqual({ agent: "Scout", start: "1" });
    void f.asker.ask({ agentName: "Scout", appName: "Shop", ask: "press “Place order”", detail: "x".repeat(900), icon: ICON });
    expect(f.last().query.get("what")).toBe("press “Place order”");
    expect(f.last().query.get("detail")).toHaveLength(300);
    expect(f.last().query.get("detail")!.endsWith("…")).toBe(true);
    f.asker.cancel();
  });

  it("counts only a click on its own page, and not one right as it appeared", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const answered = vi.fn();
    void f.asker.ask({ agentName: "Scout", appName: "Mail" }).then(answered);
    const w = f.last();
    // not shown yet: a click now was meant for something else
    f.answer(w, true);
    w.emit("ready-to-show");
    expect(w.showInactive).toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    f.answer(w, true);
    vi.advanceTimersByTime(200);
    // another window, a frame inside it, a different file, or not a yes or no
    const other = fixture();
    void other.asker.ask({ agentName: "Scout", appName: "Mail" });
    f.ipc.emit("work-ask:answer", f.from(other.last()), true);
    f.ipc.emit("work-ask:answer", { sender: w.webContents, senderFrame: { url: PAGE } }, true);
    w.webContents.mainFrame.url = pathToFileURL(src("work-bar.html")).href;
    f.answer(w, true);
    w.webContents.mainFrame.url = `${PAGE}?${w.query}`;
    f.answer(w, "yes");
    await Promise.resolve();
    expect(answered).not.toHaveBeenCalled();
    f.answer(w, true);
    await Promise.resolve();
    expect(answered).toHaveBeenCalledWith(true);
    expect(w.dead).toBe(true);
    other.asker.cancel();
  });

  it("is never a yes when nobody answers, it's closed, it crashes, or it can't open", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const unanswered = f.asker.ask({ agentName: "Scout", appName: "Mail" });
    f.last().emit("ready-to-show");
    await vi.advanceTimersByTimeAsync(120_001);
    expect(await unanswered).toBeNull();
    expect(f.last().dead).toBe(true);
    const closed = f.asker.ask({ agentName: "Scout", appName: "Mail" });
    f.last().destroy();
    expect(await closed).toBeNull();
    const crashed = f.asker.ask({ agentName: "Scout", appName: "Mail" });
    f.last().webContents.emit("render-process-gone");
    expect(await crashed).toBeNull();
    const g = fixture({ broken: true });
    expect(await g.asker.ask({ agentName: "Scout", appName: "Mail" })).toBeNull();
    expect(g.log).toHaveBeenCalledWith("work: gone");
  });

  it("a new question ends the old one, and cancel ends it with no answer", async () => {
    const f = fixture({ readMs: 0 });
    const first = f.asker.ask({ agentName: "Scout", appName: "Mail" });
    const old = f.last();
    const second = f.asker.ask({ agentName: "Scout", appName: "Notes" });
    expect(await first).toBeNull();
    expect(old.dead).toBe(true);
    f.last().emit("ready-to-show");
    f.answer(old, true);
    f.asker.cancel();
    expect(await second).toBeNull();
    expect(() => f.asker.cancel()).not.toThrow();
  });

  it("can be taken back by whoever asked it, which ends that question and no other", async () => {
    const f = fixture({ readMs: 0 });
    const taken = new AbortController();
    const first = f.asker.ask({ plain: "Use ⌥1 for Point and Chat?", yes: "Yes", signal: taken.signal });
    const old = f.last();
    taken.abort();
    expect(await first).toBeNull();
    expect(old.dead).toBe(true);
    // one that another question has replaced since: taking it back then leaves that one up
    const late = new AbortController();
    const second = f.asker.ask({ plain: "Use ⌥2 for Point and Chat?", yes: "Yes", signal: late.signal });
    const step = f.asker.ask({ agentName: "Scout", appName: "Numbers" });
    expect(await second).toBeNull();
    late.abort();
    expect(f.last().dead).toBe(false);
    f.asker.cancel();
    expect(await step).toBeNull();
  });
});

describe("how long a yes about an app lasts", () => {
  const lasting = () => {
    const f = fixture({ readMs: 0 });
    const said = f.asker.ask({ agentName: "Scout", appName: "Numbers", lasts: true });
    f.last().emit("ready-to-show");
    return { f, said };
  };
  it("is one of three answers, in a window with room for its menu above", async () => {
    for (const how of ["stop", "once", "always", false]) {
      const { f, said } = lasting();
      expect(f.last().options).toMatchObject({ height: 234, y: 646 });
      expect(f.last().query.get("lasts")).toBe("1");
      // a plain yes doesn't say how long, so it isn't an answer here
      f.answer(f.last(), true);
      f.answer(f.last(), "for ever");
      expect(f.last().dead).toBe(false);
      f.answer(f.last(), how);
      expect(await said).toBe(how);
    }
  });
  it("is never offered for one step, or for starting", async () => {
    const f = fixture({ readMs: 0 });
    for (const question of [{ appName: "Shop", ask: "press “Place order”" }, { start: true }]) {
      const said = f.asker.ask({ agentName: "Scout", lasts: true, ...question });
      f.last().emit("ready-to-show");
      expect(f.last().query.has("lasts")).toBe(false);
      f.answer(f.last(), "always");
      expect(f.last().dead).toBe(false);
      f.answer(f.last(), true);
      expect(await said).toBe(true);
    }
  });
  it("says where it is while it's up", () => {
    const { f } = lasting();
    expect(f.asker.bounds()).toEqual({ x: 490, y: 646, width: 660, height: 234 });
    f.asker.cancel();
    expect(f.asker.bounds()).toBeNull();
  });
});

/** The page's script, run over a stand-in document. */
function page(query: string) {
  class Node {
    textContent = ""; hidden = false; src = ""; kids: unknown[] = []; on: Record<string, (e: unknown) => void> = {};
    classes: string[] = []; focused = 0;
    classList = { add: (c: string) => void this.classes.push(c) };
    setAttribute() {}
    focus() { this.focused++; }
    append(...kids: unknown[]) { this.kids.push(...kids); }
    addEventListener(type: string, fn: (e: unknown) => void) { this.on[type] = fn; }
  }
  const nodes: Record<string, Node> = {};
  const $ = (id: string) => (nodes[id] ??= new Node());
  const answers: unknown[] = [];
  runInNewContext(readFileSync(src("work-ask.js"), "utf8"), {
    location: { search: query }, URLSearchParams,
    document: { getElementById: $, createElement: () => new Node(), querySelector: (q: string) => $(q), addEventListener: () => {} },
    window: { wispWorkAsk: { answer: (yes: unknown) => answers.push(yes) }, Look: { setIcon: () => {} }, addEventListener: () => {} },
  });
  const words = (n: unknown): string => (typeof n === "string" ? n : (n as Node).textContent || (n as Node).kids.map(words).join(""));
  return { $, answers, words };
}

describe("the question's page", () => {
  it("asks about an app until Stop, about one step with its own line, and about starting in today's words", () => {
    const app = page("?agent=Scout&app=Numbers");
    expect(app.words(app.$("q"))).toBe("Let Scout use Numbers?");
    expect(app.$("detail").textContent).toBe("Until you press Stop");
    expect(app.$(".ask").classes).toContain("bare");
    const step = page(`?${new URLSearchParams({ agent: "Scout", app: "Shop", what: "press “Place order”", detail: "<b>2 cases</b>", icon: ICON })}`);
    expect(step.words(step.$("q"))).toBe("Let Scout press “Place order” in Shop?");
    expect(step.$("detail").textContent).toBe("“<b>2 cases</b>”");
    expect(step.$("icon")).toMatchObject({ src: ICON, hidden: false });
    const noLine = page("?agent=Scout&app=Shop&what=press+Buy");
    expect(noLine.$("detail")).toMatchObject({ textContent: "", hidden: true });
    const own = page(`?${new URLSearchParams({ plain: "Send pictures of your <b>screen</b> again?", yes: "Yes" })}`);
    expect(own.words(own.$("q"))).toBe("Send pictures of your <b>screen</b> again?");
    expect([own.$("yes").textContent, own.$("no").textContent, own.$("detail").hidden]).toEqual(["Yes", "Cancel", true]);
    const start = page("?agent=Scout&start=1");
    expect(start.words(start.$("q"))).toBe("Let Scout work on this Mac?");
    expect(start.$("detail").hidden).toBe(true);
  });

  it("answers only to a real click", () => {
    const p = page("?agent=Scout&app=Numbers");
    p.$("yes").on.click!({ isTrusted: false });
    p.$("no").on.click!({ isTrusted: false });
    expect(p.answers).toEqual([]);
    p.$("no").on.click!({ isTrusted: true });
    p.$("yes").on.click!({ isTrusted: true });
    expect(p.answers).toEqual([false, true]);
    expect(p.$("how").on.click).toBeUndefined();
  });

  it("has the shorter and the longer yes in a menu, which only a real click opens", () => {
    const p = page("?agent=Scout&app=Numbers&lasts=1");
    p.$("lasts").hidden = true;
    const real = { isTrusted: true };
    p.$("how").on.click!({ isTrusted: false });
    expect(p.$("lasts").hidden).toBe(true);
    p.$("how").on.click!(real);
    expect(p.$("lasts").hidden).toBe(false);
    expect(p.$("always").textContent).toBe("Always for Scout");
    for (const id of ["once", "always"]) p.$(id).on.click!({ isTrusted: false });
    expect(p.answers).toEqual([]);
    for (const id of ["once", "always", "yes", "no"]) p.$(id).on.click!(real);
    expect(p.answers).toEqual(["once", "always", "stop", false]);
  });

  it("has a strict policy, shows names as text only, and has no default button", () => {
    const html = readFileSync(src("work-ask.html"), "utf8"), js = readFileSync(src("work-ask.js"), "utf8");
    expect(html).toContain("default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src data:");
    expect(js).not.toMatch(/innerHTML|insertAdjacent|outerHTML|document\.write/);
    expect(html).not.toMatch(/autofocus|type="submit"/);
    // nothing has the keyboard until its menu is opened with a real click, and only that menu hears keys
    const beforeMenu = js.slice(0, js.indexOf("if (!timed) return;"));
    expect(beforeMenu).not.toMatch(/keydown|keyup|\.focus\(/);
    expect(js.match(/keydown/g)).toHaveLength(1);
    expect(js).toContain('menu.addEventListener("keydown"');
  });
});
