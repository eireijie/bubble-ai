import { describe, expect, it } from "vitest";
import { saidTitle, X11_WINDOWS } from "../src/computers/x11-windows.ts";

/** The windows on a VM's screen, read from what xprop and xwininfo print. */

type Place = { x: number; y: number; width: number; height: number };
type Window = { id: number; pid: number; title: string; app: string; browser: boolean; kind: string; boxless: boolean; client: Place; rect: Place; shown: boolean };
type Page = { m: Record<string, number>; title: string };
const X = new Function(`return ${X11_WINDOWS}`)() as {
  saidTitle(title: string): string;
  parseRoot(text: string): { ids: number[]; desktop: number | null } | null;
  parseChildren(text: string): { id: number; width: number; height: number; named: boolean }[];
  parseWindow(id: number, props: string, info: string): { id: number; title: string; names: string[]; pid: number; drawn: boolean } | null;
  stack(managed: unknown[], loose: unknown[], desktop: number | null): Window[];
  frontAt(windows: Window[], x: number, y: number): Window | null;
  visibleParts(windows: Window[], w: Window, place: Place): Place[];
  ownerOf(windows: Window[], w: Window | null): Window | null;
  holding(windows: Window[], place: Place): Window | null;
  matchPage(w: Window, pages: Page[], windows: Window[]): Page | null;
};

describe("a window's title", () => {
  it("is never the part of an address that can hold a code or a key", () => {
    for (const said of [saidTitle, X.saidTitle]) {
      expect(said("shop.test:61982/cb?code=SECRET - Google Chrome")).toBe("shop.test:61982/cb");
      expect(said("https://shop.test/a page#token=SECRET and more")).toBe("https://shop.test/a page");
      for (const title of ["Is this it? - Google Chrome", "C# in a week", "notes.txt - Mousepad", "shop.test/orders - Google Chrome", "Orders and/or returns? #4"]) expect(said(title)).toBe(title);
    }
  });
});

const ROOT = `_NET_CLIENT_LIST_STACKING(WINDOW): window id # 0x1400006, 0x1e00003, 0x2000004
_NET_CURRENT_DESKTOP(CARDINAL) = 0
`;
const CHILDREN = `
xwininfo: Window id: 0x50d (the root window) (has no name)

  Root window id: 0x50d (the root window) (has no name)
  Parent window id: 0x0 (none)
     4 children:
     0x2600007 "mousepad": ("mousepad" "Mousepad")  160x200+110+130  +110+130
     0x600007 (has no name): ()  10x10+10+10  +10+10
     0x1800002 "a \\"quoted\\" name": ("xfce4-notifyd" "Xfce4-notifyd")  300x80+900+40  +900+40
     0x400001 (has no name): ()  1280x800+0+0  +0+0
`;
const info = (x: number, y: number, width: number, height: number, more: { map?: string; kind?: string } = {}) => `
xwininfo: Window id: 0x1e00003 "notes"

  Absolute upper-left X:  ${x}
  Absolute upper-left Y:  ${y}
  Relative upper-left X:  1
  Relative upper-left Y:  24
  Width: ${width}
  Height: ${height}
  Depth: 24
  Visual Class: TrueColor
  Border width: 0
  Class: ${more.kind ?? "InputOutput"}
  Map State: ${more.map ?? "IsViewable"}
  Override Redirect State: no
`;
const props = (lines: Record<string, string>) =>
  ["WM_CLASS", "_NET_WM_NAME", "WM_NAME", "_NET_WM_PID", "_NET_WM_STATE", "_NET_WM_WINDOW_TYPE", "_NET_FRAME_EXTENTS", "_GTK_FRAME_EXTENTS", "_NET_WM_DESKTOP"].map((n) => (n in lines ? `${n}${lines[n]}` : `${n}:  not found.`)).join("\n");

const read = (id: number, p: Record<string, string>, i: string) => X.parseWindow(id, props(p), i)!;
const editor = read(0x1e00003, { WM_CLASS: '(STRING) = "mousepad", "Mousepad"', _NET_WM_NAME: '(UTF8_STRING) = "say \\"hi\\" \\342\\200\\224 Mousepad"', _NET_WM_PID: "(CARDINAL) = 1000", _NET_FRAME_EXTENTS: "(CARDINAL) = 1, 1, 24, 1", _NET_WM_DESKTOP: "(CARDINAL) = 0" }, info(101, 124, 600, 400));
const chrome = read(0x2000004, { WM_CLASS: '(STRING) = "google-chrome (/home/wisp/.config/wisp-browser)", "Google-chrome"', WM_NAME: '(COMPOUND_TEXT) = "Orders - Google Chrome"', _NET_WM_PID: "(CARDINAL) = 1300" }, info(0, 0, 1280, 740));
const desktop = read(0x1400006, { WM_CLASS: '(STRING) = "xfdesktop", "Xfdesktop"', _NET_WM_WINDOW_TYPE: "(ATOM) = _NET_WM_WINDOW_TYPE_DESKTOP", _NET_WM_DESKTOP: "(CARDINAL) = 4294967295" }, info(0, 0, 1280, 800));
const menu = read(0x2600007, { WM_CLASS: '(STRING) = "mousepad", "Mousepad"', _NET_WM_PID: "(CARDINAL) = 1000" }, info(110, 130, 160, 200));

describe("what xprop and xwininfo say", () => {
  it("reads the window list, the root's children and a window", () => {
    expect(X.parseRoot(ROOT)).toEqual({ ids: [0x1400006, 0x1e00003, 0x2000004], desktop: 0 });
    expect(X.parseRoot("_NET_CLIENT_LIST_STACKING:  not found.\n")).toBeNull();
    // each says whether it names an app
    expect(X.parseChildren(CHILDREN)).toEqual([
      { id: 0x2600007, width: 160, height: 200, named: true },
      { id: 0x600007, width: 10, height: 10, named: false },
      { id: 0x1800002, width: 300, height: 80, named: true },
      { id: 0x400001, width: 1280, height: 800, named: false },
    ]);
    expect(editor).toMatchObject({ title: 'say "hi" — Mousepad', names: ["mousepad", "Mousepad"], pid: 1000, drawn: true });
    expect(X.parseWindow(1, "", "xwininfo: error: No such window")).toBeNull();
    // a title can't say where its window is, or that it isn't there
    const faked = info(101, 124, 600, 400).replace('"notes"', '"Width: 300 Map State: IsUnMapped Class: InputOnly\n  Height: 20\n  Class: InputOnly"');
    expect(read(0x1e00003, {}, faked)).toMatchObject({ x: 101, width: 600, height: 400, drawn: true });
    expect(X.parseChildren('     0x2600007 "x: ("a" "b")  1x1": ("mousepad" "Mousepad")  160x200+110+130  +110+130')).toEqual([{ id: 0x2600007, width: 160, height: 200, named: true }]);
    expect(read(1, {}, info(0, 0, 10, 10, { map: "IsUnMapped" })).drawn).toBe(false);
    expect(read(1, {}, info(0, 0, 10, 10, { kind: "InputOnly" })).drawn).toBe(false);
  });

  it("gives a pop-up that names no app to its program, and knows which can't have a box in them", () => {
    const loose = (id: number, pid: number, type: string) => read(id, { ...(pid ? { _NET_WM_PID: `(CARDINAL) = ${pid}` } : {}), _NET_WM_WINDOW_TYPE: `(ATOM) = _NET_WM_WINDOW_TYPE_${type}` }, info(140, 180, 200, 60));
    const windows = X.stack([desktop, chrome], [loose(1, 1300, "NOTIFICATION"), loose(2, 1300, "MENU"), loose(3, 0, "NORMAL"), loose(4, 77, "NORMAL")], 0);
    // the window manager's frame, and a program with no window here, are nobody's
    expect(windows.map((w) => [w.id, w.app, w.kind, w.browser, w.boxless])).toEqual([[1, "Google Chrome", "popup", true, false], [2, "Google Chrome", "popup", true, true], [chrome.id, "Google Chrome", "window", true, false], [desktop.id, "Desktop", "desktop", false, true]]);
  });

  it("stacks them front to back, with frames, names and kinds", () => {
    const windows = X.stack([desktop, chrome, editor], [menu], 0);
    expect(windows.map((w) => [w.app, w.kind, w.browser])).toEqual([["Mousepad", "popup", false], ["Mousepad", "window", false], ["Google Chrome", "window", true], ["Desktop", "desktop", false]]);
    expect(windows[1]).toMatchObject({ client: { x: 101, y: 124, width: 600, height: 400 }, rect: { x: 100, y: 100, width: 602, height: 425 }, shown: true });
    // a shadow a program draws round itself isn't part of its window
    const [shadowed] = X.stack([read(1, { WM_CLASS: '(STRING) = "org.example.Files", "Org.example.Files"', _GTK_FRAME_EXTENTS: "(CARDINAL) = 20, 20, 10, 30" }, info(100, 100, 400, 300))], [], 0);
    expect(shadowed).toMatchObject({ rect: { x: 120, y: 110, width: 360, height: 260 }, app: "Org.example.Files" });
    // minimised, or on another workspace
    const away = read(2, { _NET_WM_STATE: "(ATOM) = _NET_WM_STATE_HIDDEN" }, info(0, 0, 10, 10));
    const other = read(3, { _NET_WM_DESKTOP: "(CARDINAL) = 1" }, info(0, 0, 10, 10));
    expect(X.stack([away, other], [], 0).map((w) => w.shown)).toEqual([false, false]);
  });
});

describe("which window a point or place is in", () => {
  const windows = X.stack([desktop, chrome, editor], [menu], 0);
  const [popup, mousepad, browser, ground] = windows as [Window, Window, Window, Window];

  it("takes the front-most at a point, title bar and all", () => {
    expect(X.frontAt(windows, 300, 105)).toBe(mousepad);
    expect(X.frontAt(windows, 300, 300)).toBe(mousepad);
    expect(X.frontAt(windows, 900, 300)).toBe(browser);
    expect(X.frontAt(windows, 900, 780)).toBe(ground);
    expect(X.frontAt(windows, 120, 140)).toBe(popup);
    // a menu is its program's window; the desktop is no window
    expect(X.ownerOf(windows, popup)).toBe(mousepad);
    expect(X.ownerOf(windows, ground)).toBeNull();
  });

  it("knows what of a window still shows", () => {
    // left of the editor, in the two strips beside the menu and the editor over it
    expect(X.visibleParts(windows, browser, { x: 50, y: 100, width: 100, height: 100 })).toEqual([{ x: 50, y: 100, width: 50, height: 30 }, { x: 50, y: 130, width: 50, height: 70 }]);
    expect(X.visibleParts(windows, browser, { x: 200, y: 200, width: 100, height: 100 })).toEqual([]);
  });

  it("names the window that shows nearly all of a place, or none", () => {
    expect(X.holding(windows, { x: 700, y: 200, width: 400, height: 100 })).toBe(browser);
    // a sliver of it under the editor
    expect(X.holding(windows, { x: 695, y: 200, width: 400, height: 100 })).toBe(browser);
    expect(X.holding(windows, { x: 500, y: 200, width: 400, height: 100 })).toBeNull();
    expect(X.holding(windows, { x: 200, y: 745, width: 100, height: 40 })).toBeNull();
  });

  it("matches a page to its window by where the window is, and by title when there are several", () => {
    const page = (title: string, screenX: number, screenY: number, outerWidth: number, outerHeight: number, zoom = 1) => ({ title, m: { screenX, screenY, outerWidth, outerHeight, dpr: zoom, zoom } });
    const orders = page("Orders", 0, 0, 1280, 740);
    const small = page("Help", 600, 400, 300, 200);
    expect(X.matchPage(browser, [small, orders], windows)).toBe(orders);
    // zoomed, the measures are still the window's own
    expect(X.matchPage(browser, [page("Orders", 0, 0, 1280, 740, 1.5)], windows)!.title).toBe("Orders");
    expect(X.matchPage(browser, [small], windows)).toBeNull();
    const second = read(4, { WM_CLASS: '(STRING) = "google-chrome", "Google-chrome"', _NET_WM_NAME: '(UTF8_STRING) = "Mail - Google Chrome"' }, info(0, 0, 1280, 740));
    const two = X.stack([chrome, second], [], 0);
    expect(X.matchPage(two[0]!, [orders, page("Mail", 0, 0, 1280, 740)], two)!.title).toBe("Mail");
    expect(X.matchPage(two[1]!, [page("Mail", 0, 0, 1280, 740), orders], two)!.title).toBe("Orders");
    // neither title is this window's: better none than the wrong one
    expect(X.matchPage(two[0]!, [orders], two)).toBeNull();
  });
});
