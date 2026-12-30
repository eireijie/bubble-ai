import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { findBrowser } from "../src/computers/agent-window.ts";
import { VM_GEOMETRY } from "../src/computers/inspect-page.ts";
import { hasPython, VmScreen, type FakeNode, type FakeWindow } from "./vm-screen.ts";

/** "What's there?" on a VM's screen in its own apps: the VM's script against a recorded screen. */

const desktop: FakeWindow = { id: 0x1400001, names: ["xfdesktop", "Xfdesktop"], title: "Desktop", pid: 900, rect: [0, 0, 1280, 800], type: "DESKTOP" };
const dock: FakeWindow = { id: 0x1600001, names: ["xfce4-panel", "Xfce4-panel"], title: "xfce4-panel", pid: 901, rect: [400, 752, 480, 48], type: "DOCK" };
const editor: FakeWindow = { id: 0x1e00003, names: ["mousepad", "Mousepad"], title: "notes.txt - Mousepad", pid: 1000, rect: [100, 100, 600, 400], frame: [1, 1, 24, 1] };
const login: FakeWindow = { id: 0x2000004, names: ["wisp-mail", "Wisp-mail"], title: "Sign in", pid: 1100, rect: [800, 100, 400, 300], frame: [1, 1, 24, 1], type: "DIALOG" };
const frameRect = { x: 99, y: 76, width: 602, height: 425 };

const showing = ["enabled", "sensitive"];
const app = (pid: number, ...children: FakeNode[]): FakeNode => ({ role: "application", pid, children });
const NOTES = "the quick brown fox\njumps over the lazy dog";
const editorApp = app(1000, {
  role: "frame", name: editor.title, rect: editor.rect,
  children: [
    { role: "tool bar", rect: [100, 100, 600, 30], children: [{ role: "push button", name: "Save", description: "Save the file", rect: [104, 102, 26, 26] }] },
    { role: "scroll pane", rect: [100, 130, 600, 340], children: [{ role: "text", id: "notes", rect: [100, 130, 600, 340], text: NOTES, states: [...showing, "editable"] }] },
    { role: "label", name: "Ln 2, Col 3", rect: [110, 476, 100, 16] },
  ],
});
const entry = (id: string, by: string, y: number, text: string, role = "text"): FakeNode => ({ role, id, by: [by], rect: [900, y, 200, 24], text, states: [...showing, "editable"] });
const loginApp = app(1100, {
  role: "dialog", name: login.title, rect: login.rect,
  children: [
    { role: "label", name: "User:", rect: [810, 120, 60, 24] },
    entry("user", "User:", 120, "ada"),
    { role: "label", name: "Password:", rect: [810, 160, 80, 24] },
    entry("password", "Password:", 160, "hunter2", "password text"),
    entry("code", "Verification code", 200, "123456"),
    entry("card", "Card number", 240, "4242424242424242"),
    { role: "push button", name: "Cancel", rect: [900, 300, 80, 30] },
  ],
});
const desktopApp = app(900, { role: "desktop frame", rect: desktop.rect });
const boxes = [160, 200, 240].map((y) => ({ x: 900, y, width: 200, height: 24 }));
const PRIVATE = /hunter2|123456|4242/;

describe.skipIf(!hasPython)("a VM's own apps", () => {
  const screen = new VmScreen();
  beforeEach(() => {
    screen.windows([desktop, editor, login, dock]);
    screen.tree([desktopApp, editorApp, loginApp]);
    screen.calls();
  });
  afterAll(() => screen.remove());

  it("says what's under the pointer, in which app and window", async () => {
    expect(await screen.look({ x: 130, y: 140, any: true })).toEqual({
      element: { url: "", app: "Mousepad", title: editor.title, role: "textbox", name: "", value: NOTES, rect: { x: 100, y: 130, width: 600, height: 340 }, path: [], can: ["edit"] },
      window: { id: editor.id, title: editor.title, app: "Mousepad", rect: frameRect },
    });
    // a toolbar's button, and the toolbar it sits in
    expect((await screen.look({ x: 110, y: 110, any: true })).element).toMatchObject({ role: "button", name: "Save", path: ["toolbar"], can: ["press"] });
    expect((await screen.look({ x: 110, y: 110, up: 1, any: true })).element).toMatchObject({ role: "toolbar" });
  });

  it("goes past the outermost thing to the window", async () => {
    const found = await screen.look({ x: 130, y: 140, up: 1, any: true });
    expect(found.element).toBeNull();
    expect(found.window).toMatchObject({ id: editor.id });
  });

  it("answers the old question with nothing for an app that isn't the browser", async () => {
    expect(await screen.look({ x: 130, y: 140 })).toEqual({ element: null });
    expect(screen.calls()).toEqual([]);
  });

  it("gives the window alone for its title bar, and no window for the desktop", async () => {
    expect(await screen.look({ x: 300, y: 85, any: true })).toMatchObject({ element: null, window: { id: editor.id } });
    expect(await screen.look({ x: 30, y: 600, any: true })).toEqual({ element: null, window: null });
  });

  it("never asks a password, code or card box for its text", async () => {
    for (const [y, name] of [[170, "Password:"], [210, "Verification code"], [250, "Card number"]] as const) {
      const found = await screen.look({ x: 950, y, any: true });
      expect(found.element, name).toMatchObject({ role: "textbox", name, secret: true, app: "Wisp Mail" });
      expect(found.element).not.toHaveProperty("value");
      expect(JSON.stringify(found)).not.toMatch(PRIVATE);
    }
    expect(screen.calls()).toEqual([]);
    // an ordinary box beside them is read
    expect((await screen.look({ x: 950, y: 130, any: true })).element).toMatchObject({ name: "User:", value: "ada" });
    expect([...new Set(screen.calls().map((c) => c.split(" ")[0]))]).toEqual(["user"]);
  });

  it("says what's in a dragged place, and where its private boxes are, without reading them", async () => {
    const found = await screen.look({ rect: { x: 800, y: 110, width: 390, height: 230 }, any: true });
    expect(found.window).toMatchObject({ id: login.id, app: "Wisp Mail" });
    expect(found.secrets).toEqual(boxes);
    expect(found.text).toBe("User: ada\nPassword:\nCancel");
    expect(found.things!.map((t) => [t.role, t.name, t.value])).toEqual([
      ["label", "User:", undefined],
      ["textbox", "User:", "ada"],
      ["label", "Password:", undefined],
      ["textbox", "Password:", undefined],
      ["textbox", "Verification code", undefined],
      ["textbox", "Card number", undefined],
      ["button", "Cancel", undefined],
    ]);
    expect(JSON.stringify(found)).not.toMatch(PRIVATE);
    expect([...new Set(screen.calls().map((c) => c.split(" ")[0]))]).toEqual(["user"]);
  });

  it("gives just the words inside the place, line by line", async () => {
    // from "quick" to "brown" on the first line: 8 pixels a letter from 104, 16 a line from 134
    expect((await screen.look({ rect: { x: 136, y: 134, width: 90, height: 16 }, any: true })).text).toBe("quick brown");
    expect((await screen.look({ rect: { x: 100, y: 134, width: 80, height: 32 }, any: true })).text).toBe("the quick\njumps over");
  });

  it("holds nothing of a window that's covered", async () => {
    const cover: FakeWindow = { id: 0x2400006, names: ["ristretto", "Ristretto"], title: "photo.png", pid: 1200, rect: [100, 100, 600, 48] };
    screen.windows([desktop, editor, cover]);
    screen.tree([editorApp, app(1200, { role: "frame", name: "photo.png", rect: cover.rect, children: [{ role: "image", name: "photo.png", rect: cover.rect }] })]);
    expect(await screen.look({ x: 130, y: 140, any: true })).toMatchObject({ element: { app: "Ristretto", role: "image" }, window: { id: cover.id } });
    screen.calls();
    const found = await screen.look({ rect: { x: 100, y: 130, width: 200, height: 70 }, any: true });
    // the first line is under the picture
    expect(found.text).toBe("jumps over the lazy dog");
    // half of the place each: no one window has it
    expect(found.window).toBeNull();
  });

  it("leaves out the box of a covered window, and keeps one that still shows", async () => {
    const cover: FakeWindow = { id: 0x2400006, names: ["ristretto", "Ristretto"], title: "photo.png", pid: 1200, rect: [800, 150, 400, 40] };
    screen.windows([desktop, login, cover]);
    screen.tree([loginApp, app(1200, { role: "frame", name: "photo.png", rect: cover.rect })]);
    // the password box (160–184) is under it, the code box (200–224) isn't
    expect((await screen.look({ rect: { x: 800, y: 110, width: 390, height: 120 }, any: true })).secrets).toEqual([boxes[1]]);
  });

  it("keeps to the window asked about, with every private box all the same", async () => {
    const found = await screen.look({ rect: { x: 100, y: 110, width: 1100, height: 300 }, window: editor.id });
    expect(found.window).toMatchObject({ id: editor.id });
    expect(found.secrets).toEqual(boxes);
    expect(found.text).toContain("jumps over");
    expect(found.text).not.toContain("ada");
    expect(found.things!.every((t) => t.rect.x < 800)).toBe(true);
  });

  it("finds a window again by its id, and says when it's gone", async () => {
    expect(await screen.look({ window: editor.id })).toEqual({ element: null, window: { id: editor.id, title: editor.title, app: "Mousepad", rect: frameRect } });
    expect(await screen.look({ window: 77 })).toEqual({ element: null, window: null });
    // minimised isn't gone, but nothing of it is on the screen
    screen.windows([desktop, { ...editor, hidden: true }]);
    expect((await screen.look({ window: editor.id })).window).toMatchObject({ id: editor.id });
    expect(await screen.look({ x: 130, y: 140, any: true })).toEqual({ element: null, window: null });
  });

  it("reads a menu that lies over its window, which still counts as the window", async () => {
    const menu: FakeWindow = { id: 0x2600007, names: ["mousepad", "Mousepad"], title: "mousepad", pid: 1000, rect: [110, 130, 160, 80], popup: true, type: "POPUP_MENU" };
    screen.windows([desktop, editor, menu]);
    screen.tree([app(1000, ...editorApp.children! as FakeNode[], { role: "window", rect: menu.rect, children: [{ role: "menu item", name: "Copy", rect: [112, 134, 156, 24] }] })]);
    expect(await screen.look({ x: 130, y: 140, any: true })).toMatchObject({ element: { role: "menuitem", name: "Copy" }, window: { id: editor.id } });
  });

  it("gives the window and its title when AT-SPI isn't there, dies or says nothing", async () => {
    for (const [mode, env] of [["missing", { PYTHONPATH: "/nowhere" }], ["dies", { FAKE_MODE: "die" }], ["slow", { FAKE_MODE: "slow" }]] as const) {
      const began = Date.now();
      expect(await screen.look({ x: 130, y: 140, any: true }, env), mode).toEqual({ element: null, window: { id: editor.id, title: editor.title, app: "Mousepad", rect: frameRect } });
      const dragged = await screen.look({ rect: { x: 800, y: 110, width: 390, height: 230 }, any: true }, env);
      // nothing is said of what couldn't be asked: not that it's empty, and not that no box is private. One that only took too long may answer next time
      expect(Object.keys(dragged).sort(), mode).toEqual(mode === "slow" ? ["element", "unsure", "window"] : ["element", "window"]);
      expect(Date.now() - began, mode).toBeLessThan(8000);
    }
  }, 30_000);

  it("says where the private boxes it knows of are, whatever else there can't be asked", async () => {
    const place = { rect: { x: 100, y: 110, width: 1100, height: 300 }, any: true };
    expect((await screen.look(place)).secrets).toEqual(boxes);
    // one of the apps in the place has no AT-SPI: asking again wouldn't change that
    screen.tree([desktopApp, loginApp]);
    const found = await screen.look(place);
    expect(found.secrets).toEqual(boxes);
    expect(found.text).toContain("Password:");
    expect(found.blind).toBe(true);
    expect(found).not.toHaveProperty("unsure");
    // a part of a program's tree doesn't answer
    const dialog = loginApp.children![0]!;
    screen.tree([desktopApp, editorApp, app(1100, { ...dialog, children: [...dialog.children!, null] })]);
    expect(await screen.look(place)).toMatchObject({ secrets: boxes, unsure: true });
  });

  it("says when a window there can't be looked into, and only then", async () => {
    const place = { rect: { x: 100, y: 110, width: 1100, height: 300 }, any: true };
    const frame = (...children: FakeNode[]) => app(1000, { role: "frame", name: editor.title, rect: editor.rect, children });
    const blind = async (...tree: FakeNode[]) => {
      screen.tree(tree);
      const found = await screen.look(place);
      expect(found.secrets).toEqual(boxes);
      expect(found).not.toHaveProperty("unsure");
      return found.blind;
    };
    // the desktop and its panels, which hold no boxes, may say nothing
    expect(await blind(desktopApp, editorApp, loginApp)).toBeUndefined();
    expect(await blind(editorApp, loginApp)).toBeUndefined();
    // it has a window and says nothing of what's in it, or only that something hidden is
    expect(await blind(frame(), loginApp)).toBe(true);
    expect(await blind(frame({ role: "panel", rect: editor.rect, hidden: true }), loginApp)).toBe(true);
    // an app that's a web page inside, before that page says anything
    const page = (more: Partial<FakeNode>) => frame({ role: "panel", rect: editor.rect, children: [{ role: "document web", name: "Checkout", rect: editor.rect, ...more }] });
    expect(await blind(page({}), loginApp)).toBe(true);
    expect(await blind(page({ text: "" }), loginApp)).toBe(true);
    expect(await blind(page({ children: [{ role: "label", name: "Total", rect: [120, 140, 60, 20] }] }), loginApp)).toBeUndefined();
    expect(await blind(page({ text: "Total 12" }), loginApp)).toBeUndefined();
    // what's in it lies outside the place: it did say so
    screen.tree([frame({ role: "label", name: "Ln 2", rect: [110, 476, 100, 16] }), loginApp]);
    expect(await screen.look({ ...place, rect: { ...place.rect, height: 200 } })).not.toHaveProperty("blind");
    // out of sight, or not in the place
    screen.tree([loginApp]);
    expect(await screen.look({ ...place, rect: { x: 800, y: 110, width: 390, height: 230 } })).not.toHaveProperty("blind");
  });

  it("notices a page inside an app that isn't awake yet, which has no size then, and no other empty one", async () => {
    const place = { rect: { x: 100, y: 110, width: 1100, height: 300 }, any: true };
    const inApp = async (...children: FakeNode[]) => {
      screen.tree([app(1000, { role: "frame", name: editor.title, rect: editor.rect, children: [{ role: "panel", rect: editor.rect, children }] }), loginApp]);
      return (await screen.look(place)).blind;
    };
    const page = (rect: FakeNode["rect"], ...children: FakeNode[]): FakeNode => ({ role: "document web", ...(rect ? { rect } : {}), children });
    const total: FakeNode = { role: "label", name: "Total", rect: [120, 140, 60, 20] };
    expect(await inApp(page([100, 100, 0, 0]))).toBe(true);
    expect(await inApp(page(undefined))).toBe(true);
    // awake, with the little empty ones pages are full of
    expect(await inApp(page(editor.rect, total, page([100, 100, 0, 0]), page([130, 180, 1, 1])))).toBeUndefined();
    // one in it that's there to be seen, and says nothing
    expect(await inApp(page(editor.rect, total, page([130, 180, 300, 100])))).toBe(true);
  });

  it("doesn't let a program's one window answer for another of its windows", async () => {
    const pay: FakeWindow = { id: 0x2800008, names: ["mousepad", "Mousepad"], title: "Pay", pid: 1000, rect: [720, 420, 300, 200], type: "DIALOG" };
    const place = { rect: { x: 600, y: 300, width: 600, height: 300 }, any: true };
    screen.windows([desktop, editor, login, pay]);
    expect(await screen.look(place)).toMatchObject({ secrets: [], blind: true });
    screen.tree([desktopApp, app(1000, editorApp.children![0]!, { role: "dialog", name: "Pay", rect: pay.rect, children: [entry("pay", "Card number", 440, "4242424242424242")] }), loginApp]);
    const found = await screen.look(place);
    expect(found.secrets).toEqual([{ x: 900, y: 440, width: 120, height: 24 }]);
    expect(found).not.toHaveProperty("blind");
    // the only window it has is this one, whatever it calls itself
    screen.windows([desktop, { ...editor, title: "Something else", rect: [180, 180, 520, 320] }, login]);
    screen.tree([editorApp, loginApp]);
    expect(await screen.look(place)).not.toHaveProperty("blind");
  });

  it("takes a pop-up its program says nothing of for one it can't look into, whatever lies behind it", async () => {
    const list: FakeWindow = { id: 0x2600007, names: ["mousepad", "Mousepad"], title: "", pid: 1000, rect: [110, 130, 160, 80], popup: true, type: "COMBO" };
    const place = { rect: { x: 100, y: 110, width: 1100, height: 300 }, any: true };
    const behind: FakeNode = { ...editorApp.children![0]!, children: [{ role: "label", name: "Name", rect: [120, 150, 60, 20] }] };
    screen.windows([desktop, editor, login, list]);
    screen.tree([app(1000, behind), loginApp]);
    expect(await screen.look(place)).toMatchObject({ secrets: boxes, blind: true });
    screen.tree([app(1000, behind, { role: "window", rect: list.rect, children: [{ role: "list item", name: "Ada", rect: [112, 134, 156, 24] }] }), loginApp]);
    expect(await screen.look(place)).not.toHaveProperty("blind");
    // a menu and a tooltip have no box to type in
    screen.tree([app(1000, behind), loginApp]);
    for (const type of ["POPUP_MENU", "TOOLTIP"] as const) {
      screen.windows([desktop, editor, login, { ...list, type }]);
      expect(await screen.look(place), type).not.toHaveProperty("blind");
    }
  });

  it("doesn't take a pop-up that's slow to say what it is for one that has gone", async () => {
    const list: FakeWindow = { id: 0x2600007, names: ["mousepad", "Mousepad"], title: "", pid: 1000, rect: [110, 130, 160, 80], popup: true, type: "COMBO" };
    screen.windows([desktop, editor, login, list]);
    expect(await screen.look({ rect: { x: 100, y: 110, width: 1100, height: 300 }, any: true }, { X_SLOW: "2", X_SLOW_ID: "0x2600007" })).toEqual({ element: null, unsure: true });
  });

  it("still finds the boxes beside a sheet of a thousand cells and more", async () => {
    const cells = Array.from({ length: 1600 }, (_, i): FakeNode => ({ role: "table cell", name: `c${i}`, rect: [100 + (i % 40) * 15, 130 + Math.floor(i / 40) * 8, 15, 8] }));
    screen.windows([desktop, login, editor]);
    screen.tree([desktopApp, app(1000, { role: "frame", name: editor.title, rect: editor.rect, children: [{ role: "table", rect: [100, 130, 600, 340], children: cells }] }), loginApp]);
    const found = await screen.look({ rect: { x: 100, y: 110, width: 1100, height: 300 }, any: true });
    expect(found.secrets).toEqual(boxes);
    expect(found).not.toHaveProperty("unsure");
  });

  it("gives the time the small windows left over to the big one", async () => {
    const buttons = Array.from({ length: 150 }, (_, i): FakeNode => ({ role: "push button", name: `b${i}`, rect: [100 + (i % 15) * 40, 130 + Math.floor(i / 15) * 30, 38, 28] }));
    screen.tree([desktopApp, app(1000, { role: "frame", name: editor.title, rect: editor.rect, children: buttons }), loginApp, app(901, { role: "frame", rect: dock.rect })]);
    const found = await screen.look({ rect: { x: 0, y: 0, width: 1280, height: 800 }, any: true }, { FAKE_DELAY: "0.002" });
    expect(found.secrets).toEqual(boxes);
    expect(found).not.toHaveProperty("unsure");
  });

  it("says when a window was too much to look through, and still finds the boxes in the others", async () => {
    const parts = Array.from({ length: 1600 }, (_, i): FakeNode => ({ role: "panel", rect: [100 + (i % 40) * 15, 130 + Math.floor(i / 40) * 8, 15, 8] }));
    const half = [parts.slice(0, 800), parts.slice(800)].map((children): FakeNode => ({ role: "panel", rect: [100, 130, 600, 340], children }));
    screen.windows([desktop, login, editor]);
    screen.tree([desktopApp, app(1000, { role: "frame", name: editor.title, rect: editor.rect, children: half }), loginApp]);
    expect(await screen.look({ rect: { x: 100, y: 110, width: 1100, height: 300 }, any: true })).toMatchObject({ secrets: boxes, unsure: true });
  });

  it("never reads what's under a private box, nor a box that isn't called one until it's looked at", async () => {
    // a read-only GTK 3 entry is "text" with no editable state, and still a box with a name
    const dialog = loginApp.children![0]!;
    screen.tree([desktopApp, app(1100, { ...dialog, children: [{ role: "text", id: "key", by: ["API key"], rect: [900, 160, 200, 24], text: "sk-live-123456", children: [{ role: "label", id: "inside", name: "", rect: [902, 162, 100, 16], text: "sk-live-123456" }] }] })]);
    screen.windows([desktop, login]);
    const found = await screen.look({ rect: { x: 800, y: 110, width: 390, height: 230 }, any: true });
    expect(found.secrets).toEqual([boxes[0]]);
    expect(JSON.stringify(found)).not.toContain("sk-live");
    expect((await screen.look({ x: 950, y: 170, any: true })).element).toMatchObject({ name: "API key", secret: true });
    expect(screen.calls()).toEqual([]);
  });

  it("answers nothing, and no error, when there's no window list and no browser", async () => {
    const env = { X_FIXTURE: "/nowhere" };
    expect(await screen.look({ x: 130, y: 140 }, env)).toEqual({ element: null });
    expect(await screen.look({ x: 130, y: 140, any: true }, env)).toEqual({ element: null });
    expect(await screen.look({ rect: { x: 0, y: 0, width: 100, height: 100 } }, env)).toEqual({ element: null });
  });

  it("doesn't take a busy screen for one with no window list: what's there couldn't be checked", async () => {
    const env = { X_SLOW: "2" };
    expect(await screen.look({ rect: { x: 850, y: 150, width: 300, height: 120 }, any: true }, env)).toEqual({ element: null, unsure: true });
    expect(await screen.look({ x: 130, y: 140, any: true }, env)).toEqual({ element: null });
  });
});

const geometry = new Function(`return ${VM_GEOMETRY}`)() as { area(m: Record<string, number>): { x: number; y: number; scale: number } };
type Place = { x: number; y: number; width: number; height: number };

const shop = (other: string) => `<!doctype html><title>Orders</title><style>body{margin:0;font:16px/20px monospace}.at{position:absolute;margin:0;box-sizing:border-box}input{height:24px}</style>
<p class="at" style="left:20px;top:20px">alpha <span id="from">beta</span> <span id="to">gamma</span> delta</p>
<button class="at" style="left:20px;top:60px;width:120px;height:30px">Send order</button>
<label class="at" for="pw" style="left:20px;top:102px">Password</label><input id="pw" type="password" class="at" style="left:140px;top:100px;width:200px" value="hunter2-secret">
<label class="at" for="card" style="left:20px;top:132px">Card number</label><input id="card" class="at" style="left:140px;top:130px;width:200px" value="4242424242424242">
<label class="at" for="em" style="left:20px;top:162px">Email</label><input id="em" class="at" style="left:140px;top:160px;width:200px" value="ada@example.test">
<div class="at" style="left:20px;top:200px;width:300px;height:40px;overflow:hidden">shown line<br>second line<br>scrolled-out-words</div>
<div class="at" style="left:20px;top:260px">${[1, 2, 3, 4, 5, 6].map((n) => `<input maxlength="1" value="${n}" style="width:20px">`).join("")}</div>
<iframe class="at" style="left:500px;top:100px;width:200px;height:100px;border:0" src="${other}"></iframe>`;

describe.skipIf(!hasPython || !findBrowser())("a VM's browser among its windows", () => {
  const screen = new VmScreen();
  let dir: string, site: http.Server, other: http.Server, child: ChildProcess, url: string;
  let env: Record<string, string>;
  let browser: FakeWindow;
  /** A box of the page, where it is on the screen. */
  let at: (x: number, y: number, width?: number, height?: number) => Place;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-look-"));
    const listen = async (server: http.Server) => {
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/`;
    };
    other = http.createServer((q, r) => r.setHeader("content-type", "text/html").end("<input type=password>"));
    const embedded = await listen(other);
    site = http.createServer((q, r) => r.setHeader("content-type", "text/html").end(shop(embedded)));
    url = await listen(site);
    const profile = path.join(dir, "profile");
    child = spawn(findBrowser()!.bin, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1280,800", "--use-mock-keychain", "--password-store=basic", "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-background-networking", "--disable-component-update", `${url}?key=tok-in-address#tok-after`], { stdio: "ignore" });
    let port = 0;
    for (let i = 0; i < 200 && !port; i++) {
      await new Promise((r) => setTimeout(r, 50));
      port = Number((await fs.readFile(path.join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0]);
    }
    env = { CDP_PORT: String(port) };
    type Page = { type: string; title: string; webSocketDebuggerUrl: string };
    let page: Page | undefined;
    for (let i = 0; i < 100 && !page; i++) {
      page = ((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Page[]).find((p) => p.type === "page" && p.title === "Orders");
      if (!page) await new Promise((r) => setTimeout(r, 50));
    }
    debug = page!.webSocketDebuggerUrl;
    const ws = new WebSocket(debug);
    await new Promise((r) => ws.addEventListener("open", r, { once: true }));
    const measures = await new Promise<Record<string, number>>((resolve) => {
      ws.addEventListener("message", (m) => resolve(JSON.parse(String(m.data)).result.result.value), { once: true });
      ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { awaitPromise: true, returnByValue: true, expression: "new Promise((done) => (document.readyState === 'complete' ? done() : addEventListener('load', done))).then(() => ({ screenX, screenY, outerWidth, outerHeight, innerWidth, innerHeight, dpr: devicePixelRatio, zoom: 0, from: document.getElementById('from').getBoundingClientRect().left, to: document.getElementById('to').getBoundingClientRect().right }))" } }));
    });
    ws.close();
    const a = geometry.area(measures);
    at = (x, y, width = 0, height = 0) => ({ x: Math.round(a.x + x * a.scale), y: Math.round(a.y + y * a.scale), width: Math.round(width * a.scale), height: Math.round(height * a.scale) });
    words = { from: measures.from!, to: measures.to! };
    browser = { id: 0x2200005, names: ["google-chrome (/home/wisp/.config/wisp-browser)", "Google-chrome"], title: "Orders - Google Chrome", pid: 1300, rect: [measures.screenX!, measures.screenY!, measures.outerWidth!, measures.outerHeight!] };
  }, 40_000);
  afterAll(async () => {
    const gone = new Promise((r) => child.once("exit", r));
    child.kill();
    await gone;
    site.close();
    other.close();
    screen.remove();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }, 20_000);
  let words: { from: number; to: number };
  let debug: string;
  beforeEach(() => {
    screen.windows([browser]);
    screen.tree([]);
    screen.calls();
  });

  /** A window of another program, over a box of the page. */
  const cover = (r: Place): FakeWindow => ({ id: 0x2400006, names: ["mousepad", "Mousepad"], title: "notes - Mousepad", pid: 1000, rect: [r.x, r.y, r.width, r.height] });
  const coveredBy = (r: Place) => {
    screen.windows([browser, cover(r)]);
    screen.tree([app(1000, { role: "frame", name: "notes - Mousepad", rect: [r.x, r.y, r.width, r.height] })]);
  };
  /** Keeps the page's own thread busy for so long; done when it's free again. */
  const block = async (ms: number, page = debug) => {
    const ws = new WebSocket(page);
    await new Promise((r) => ws.addEventListener("open", r, { once: true }));
    const free = new Promise((r) => ws.addEventListener("message", r, { once: true }));
    ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: `for (const end = Date.now() + ${ms}; Date.now() < end;);` } }));
    return { free: free.then(() => ws.close()) };
  };
  /** A screen whose list names a window that no longer answers. */
  const goneWindow = async () => {
    const at = await fs.mkdtemp(path.join(dir, "gone-"));
    await fs.writeFile(path.join(at, "root.xprop"), "_NET_CLIENT_LIST_STACKING(WINDOW): window id # 0x99\n_NET_CURRENT_DESKTOP(CARDINAL) = 0\n");
    await fs.writeFile(path.join(at, "root.children"), "");
    return at;
  };
  const point = (x: number, y: number, extra: object = {}) => screen.look({ ...at(x, y), ...extra }, env);
  const drag = (x: number, y: number, width: number, height: number, extra: object = {}) => screen.look({ rect: at(x, y, width, height), any: true, ...extra }, env);

  it("says the element, and the window with the page's address", async () => {
    const found = await point(80, 75, { any: true });
    expect(found.element).toMatchObject({ role: "button", name: "Send order", url });
    expect(found.window).toEqual({ id: browser.id, title: browser.title, app: "Google Chrome", rect: { x: browser.rect[0], y: browser.rect[1], width: browser.rect[2], height: browser.rect[3] }, url });
    expect(JSON.stringify(found)).not.toContain("tok-");
  });

  it("doesn't let the browser answer for what's behind another window", async () => {
    expect((await point(80, 75)).element).toMatchObject({ name: "Send order" });
    coveredBy(at(0, 40, 100, 100));
    expect(await point(80, 75)).toEqual({ element: null });
    // beside the window it's the page again
    expect((await point(130, 75)).element).toMatchObject({ name: "Send order" });
    // a window over a window the browser has no page for is no page's either
    screen.windows([browser, { ...browser, id: 0x2200009, title: "Another - Google Chrome", rect: [600, 400, 300, 200] }]);
    expect(await screen.look({ x: 700, y: 500, any: true }, env)).toMatchObject({ element: null, window: { title: "Another - Google Chrome" } });
  });

  it("names what was right-clicked in a recording, under the menu that opened there", async () => {
    const corner = at(80, 75);
    const menu: FakeWindow = { id: 0x220000c, title: "", pid: browser.pid, rect: [corner.x, corner.y, 260, 320], popup: true, type: "POPUP_MENU" };
    screen.windows([browser, menu]);
    expect((await point(80, 75)).element).toMatchObject({ name: "Send order" });
    // somebody who points sees the menu there, and it's in no page
    expect(await point(80, 75, { any: true })).toMatchObject({ element: null, window: { id: browser.id } });
    // another program's window under the menu, or a pop-up that isn't one: neither is the page
    screen.windows([browser, cover(at(0, 40, 200, 100)), menu]);
    expect(await point(80, 75)).toEqual({ element: null });
    screen.windows([browser, { ...menu, type: "NOTIFICATION" }]);
    expect(await point(80, 75)).toEqual({ element: null });
  });

  it("goes by the windows that did answer when a recording meets a slow one, never by what's behind them", async () => {
    const slow: FakeWindow = { id: 0x260000d, names: ["mousepad", "Mousepad"], title: "", pid: 1000, rect: [0, 0, 200, 200], popup: true, hidden: true };
    screen.windows([browser, cover(at(0, 40, 200, 100)), slow]);
    expect(await screen.look({ ...at(80, 75) }, { ...env, X_SLOW: "2", X_SLOW_ID: "0x260000d" })).toEqual({ element: null });
  });

  it("still answers a recording when the page can't be told from the window, or the windows can't be read", async () => {
    // a page that says its window is somewhere else than X does
    screen.windows([{ ...browser, title: "Something else", rect: [browser.rect[0], browser.rect[1], browser.rect[2] + 300, browser.rect[3] + 300] }, { ...browser, id: 0x2200009, title: "Another - Google Chrome", rect: [3000, 3000, 300, 200] }]);
    expect((await point(80, 75)).element).toMatchObject({ name: "Send order" });
    expect(await point(80, 75, { any: true })).toMatchObject({ element: null, window: { title: "Something else" } });
    // one of the listed windows has gone
    screen.windows([browser]);
    const root = await screen.look({ ...at(80, 75) }, { ...env, X_FIXTURE: await goneWindow() });
    expect(root.element).toMatchObject({ name: "Send order" });
  });

  it("waits for a busy page when recording, and says a place there couldn't be checked", async () => {
    let { free } = await block(2200);
    expect((await point(80, 75)).element).toMatchObject({ name: "Send order" });
    await free;
    ({ free } = await block(3500));
    const found = await drag(0, 90, 400, 200);
    expect(found.unsure).toBe(true);
    expect(found).not.toHaveProperty("secrets");
    await free;
    expect(await drag(0, 90, 400, 200)).not.toHaveProperty("unsure");
  }, 30_000);

  it("doesn't wait for a busy tab behind the page, when recording", async () => {
    const list = `http://127.0.0.1:${env.CDP_PORT}/json`;
    const tab = (await (await fetch(`${list}/new?${encodeURIComponent("data:text/html,<title>Behind</title>")}`, { method: "PUT" })).json()) as { id: string; webSocketDebuggerUrl: string };
    try {
      // behind the page again, and busy
      await fetch(`${list}/activate/${debug.split("/").pop()}`);
      const { free } = await block(2500, tab.webSocketDebuggerUrl);
      const began = Date.now();
      expect((await point(80, 75)).element).toMatchObject({ name: "Send order" });
      expect(Date.now() - began).toBeLessThan(2000);
      await free;
    } finally {
      await fetch(`${list}/close/${tab.id}`);
    }
  }, 30_000);

  it("looks at the browser's own dialogs as at any app, so they leave nothing in doubt", async () => {
    const open: FakeWindow = { id: 0x2200008, names: ["google-chrome", "Google-chrome"], title: "Open File", pid: 1300, rect: [browser.rect[0] + 100, browser.rect[1] + 200, 300, 200], type: "DIALOG" };
    screen.windows([browser, open]);
    screen.tree([app(1300, { role: "file chooser", name: "Open File", rect: open.rect, children: [{ role: "push button", name: "Cancel", rect: [open.rect[0] + 10, open.rect[1] + 10, 80, 30] }] })]);
    const found = await screen.look({ rect: { x: open.rect[0], y: open.rect[1], width: 300, height: 200 }, any: true }, env);
    expect(found).not.toHaveProperty("unsure");
    expect(found.things!.map((t) => t.name)).toContain("Cancel");
  });

  it("goes past the outermost thing to the window only when asked about windows", async () => {
    expect((await point(80, 75, { up: 20, any: true })).element).toBeNull();
    expect((await point(80, 75, { up: 20 })).element).toMatchObject({ name: "Send order" });
  });

  it("names a box that's cut off only by what shows of it", async () => {
    expect((await point(250, 210, { any: true })).element!.name).toBe("shown line second line");
    // without asking about windows, the answer stays as it was
    expect((await point(250, 210)).element!.name).toContain("scrolled-out-words");
  });

  it("gives the two words a dragged line is over", async () => {
    expect((await drag(words.from, 20, words.to - words.from, 20)).text).toBe("beta gamma");
  });

  it("lists what's in the place, with the private boxes and without what they hold", async () => {
    const found = await drag(0, 90, 400, 200);
    expect(found.window).toMatchObject({ id: browser.id, url });
    // the password, the card, and the six boxes a code is typed into
    expect(found.secrets).toHaveLength(8);
    expect(found.secrets!.slice(0, 2)).toEqual([at(140, 100, 200, 24), at(140, 130, 200, 24)]);
    expect(found.things).toEqual(expect.arrayContaining([{ role: "textbox", name: "Email", value: "ada@example.test", rect: at(140, 160, 200, 24) }, { role: "textbox", name: "Password", rect: at(140, 100, 200, 24) }]));
    expect(found.text).toContain("Email ada@example.test");
    expect(found.text).toContain("shown line\nsecond line");
    expect(JSON.stringify(found)).not.toMatch(/hunter2|4242|scrolled-out/);
  });

  it("still says where the page's own boxes are beside another site's frame", async () => {
    const found = await drag(0, 90, 600, 100);
    expect(found.secrets).toEqual(expect.arrayContaining([at(140, 100, 200, 24), at(140, 130, 200, 24)]));
    expect(found.text).toContain("Password");
  });

  it("leaves out what another window lies over, boxes and all", async () => {
    coveredBy(at(0, 96, 400, 30));
    const found = await drag(0, 90, 400, 90);
    expect(found.secrets).toEqual([at(140, 130, 200, 24)]);
    expect(found.text).not.toContain("Password");
    expect(found.text).toContain("Card number");
    expect(found.things!.map((t) => t.name)).not.toContain("Password");
  });

  it("says so when the browser, or a pop-up of its own, is there and can't be looked into", async () => {
    const beside: FakeWindow = { ...cover(at(420, 0, 60, 60)), title: "notes - Mousepad" };
    screen.windows([browser, beside]);
    screen.tree([app(1000, { role: "frame", name: beside.title, rect: beside.rect, children: [{ role: "label", name: "notes", rect: beside.rect }] })]);
    const place = { rect: at(0, 10, 480, 170), any: true };
    expect(await screen.look(place, env)).not.toHaveProperty("blind");
    // nothing listens where the browser is asked: the page's boxes aren't known, and the answer says so
    const down = await screen.look(place, { CDP_PORT: "9" });
    expect(down).toMatchObject({ secrets: [], blind: true });
    expect(down).not.toHaveProperty("unsure");
    // what it offers to fill in is a window of its own, in no page, and doesn't say whose it is; a frame is no program's
    const offer: FakeWindow = { id: 0x220000a, title: "", pid: browser.pid, rect: [at(140, 154).x, at(140, 154).y, 200, 60], popup: true, type: "NOTIFICATION" };
    const frame: FakeWindow = { id: 0x40000b, title: "", pid: 0, rect: [0, 0, 1280, 800], popup: true };
    screen.windows([browser, beside, frame, offer]);
    const offered = await screen.look(place, env);
    expect(offered.blind).toBe(true);
    expect(offered.secrets).toContainEqual(at(140, 100, 200, 24));
    screen.windows([browser, beside, frame, { ...offer, type: "TOOLTIP" }]);
    expect(await screen.look(place, env)).not.toHaveProperty("blind");
    screen.windows([browser, beside, frame]);
    expect(await screen.look(place, env)).not.toHaveProperty("blind");
  });

  it("gives the window alone, and says nothing of boxes, when the browser can't be asked", async () => {
    const down = { CDP_PORT: "9" };
    // a page with no title has its address for one
    screen.windows([{ ...browser, title: "shop.test:61982/cb?code=SECRET code#more - Google Chrome" }]);
    expect((await screen.look({ ...at(80, 75), any: true }, down)).window!.title).toBe("shop.test:61982/cb");
    screen.windows([browser]);
    expect(await screen.look({ ...at(80, 75), any: true }, down)).toMatchObject({ element: null, window: { id: browser.id } });
    expect(Object.keys(await screen.look({ rect: at(0, 90, 400, 90) }, down))).toEqual(["element", "window"]);
  });
});
