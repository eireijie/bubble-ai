/** A window's title as it may be said: never past the "?" or "#" of one that's an address. */
export const saidTitle = (title: string) => title.replace(ADDRESS, "$1");
const ADDRESS = /^((?:[a-z][\w+.-]*:\/\/)?[^\s\/?#]*\/[^?#]*)[?#][^]*$/i;

/**
 * The windows on a VM's screen, as `xprop` and `xwininfo` describe them, and which of them a point or
 * a dragged place is in. Source text, because it runs in the VM's Node (look-script.ts); it reads and
 * chooses only, so tests can feed it recorded output.
 *
 * `shown` windows are the ones on screen now; the list runs front to back.
 */
export const X11_WINDOWS = String.raw`(() => {
  const APPS = { thunar: "Thunar", mousepad: "Mousepad", "xfce4-terminal": "Terminal", ristretto: "Ristretto", "xfce4-panel": "Panel", xfdesktop: "Desktop", "google-chrome": "Google Chrome", chromium: "Chromium", "chromium-browser": "Chromium", "microsoft-edge": "Microsoft Edge", "brave-browser": "Brave Browser" };
  const BROWSER = /^(google-chrome|chromium|chromium-browser|microsoft-edge|brave-browser)\b/i;
  const PROPS = ["WM_CLASS", "_NET_WM_NAME", "WM_NAME", "_NET_WM_PID", "_NET_WM_STATE", "_NET_WM_WINDOW_TYPE", "_NET_FRAME_EXTENTS", "_GTK_FRAME_EXTENTS", "_NET_WM_DESKTOP"];

  const unquote = (s) => s.replace(/((?:\\[0-7]{3})+)|\\(.)/g, (_, octal, c) => (octal ? Buffer.from(octal.split("\\").slice(1).map((o) => parseInt(o, 8))).toString("utf8") : c === "n" ? "\n" : c === "t" ? "\t" : c));
  // what follows the name of one property in xprop's output, or ""
  const prop = (text, name) => {
    const found = new RegExp("^" + name + "(?:\\([A-Z0-9_]+\\))?(?: =|:)[ \\t]*(.*)$", "m").exec(text);
    return found && !/not found\.$/.test(found[1]) ? found[1] : "";
  };
  const strings = (value) => Array.from(value.matchAll(/"((?:[^"\\]|\\.)*)"/g), (m) => unquote(m[1]));
  const numbers = (value) => (value.match(/\d+/g) || []).map(Number);

  // the root window: every managed window, bottom first, and the workspace in front
  const parseRoot = (text) => {
    const ids = (prop(text, "_NET_CLIENT_LIST_STACKING").match(/0x[0-9a-f]+/gi) || []).map(Number);
    return ids.length ? { ids, desktop: numbers(prop(text, "_NET_CURRENT_DESKTOP"))[0] ?? null } : null;
  };
  // "xwininfo -root -children": the root's own children, top first; named: it says its app
  const parseChildren = (text) =>
    Array.from(text.matchAll(/^\s+(0x[0-9a-f]+) .*: \(("(?:[^"\\]|\\.)*" "(?:[^"\\]|\\.)*")?\)\s+(\d+)x(\d+)/gim), (m) => ({ id: Number(m[1]), width: Number(m[3]), height: Number(m[4]), named: !!m[2] }));
  const pidOf = (props) => numbers(prop(props, "_NET_WM_PID"))[0] ?? 0;

  const parseWindow = (id, props, info) => {
    // the title comes first in this, and a page can put anything in it: only the last line that says so counts
    const line = (name) => (Array.from(info.matchAll(new RegExp("^\\s+" + name + ":\\s+(\\S+)", "gm"))).pop() || [])[1];
    const at = (name) => Number(line(name));
    const [x, y, width, height] = [at("Absolute upper-left X"), at("Absolute upper-left Y"), at("Width"), at("Height")];
    if (![x, y, width, height].every(Number.isFinite)) return null;
    const names = strings(prop(props, "WM_CLASS"));
    return {
      id,
      names,
      title: (strings(prop(props, "_NET_WM_NAME"))[0] ?? strings(prop(props, "WM_NAME"))[0] ?? "").replace(/\s+/g, " ").trim().slice(0, 300),
      pid: pidOf(props),
      states: prop(props, "_NET_WM_STATE"),
      type: prop(props, "_NET_WM_WINDOW_TYPE"),
      frame: numbers(prop(props, "_NET_FRAME_EXTENTS")),
      shadow: numbers(prop(props, "_GTK_FRAME_EXTENTS")),
      desktop: numbers(prop(props, "_NET_WM_DESKTOP"))[0] ?? null,
      x, y, width, height,
      drawn: line("Map State") === "IsViewable" && line("Class") !== "InputOnly",
    };
  };

  // a page with no title has its address for one, and what comes after "?" or "#" there can be a sign-in code or a key
  const saidTitle = (title) => title.replace(${ADDRESS}, "$1");
  const appName = (names) => {
    for (const n of names) {
      const known = APPS[n.toLowerCase().split(" ")[0]];
      if (known) return known;
    }
    const last = names[names.length - 1] || "";
    return last.split(/[-_ ]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
  };

  // one window as the rest of the look knows it: client is its own contents, rect with its title bar and border
  const describe = (w, managed, current) => {
    // a program that draws its own shadow around itself: not part of what's seen
    const [sl = 0, sr = 0, st = 0, sb = 0] = w.shadow;
    const client = { x: w.x + sl, y: w.y + st, width: w.width - sl - sr, height: w.height - st - sb };
    const [l = 0, r = 0, t = 0, b = 0] = w.frame;
    const rect = { x: client.x - l, y: client.y - t, width: client.width + l + r, height: client.height + t + b };
    const kind = /TYPE_DESKTOP/.test(w.type) ? "desktop" : /TYPE_DOCK/.test(w.type) ? "dock" : !managed || /TYPE_(MENU|DROPDOWN_MENU|POPUP_MENU|TOOLTIP|COMBO|NOTIFICATION)/.test(w.type) ? "popup" : "window";
    // no box to type in: the desktop, its panels, a menu, a tooltip
    const boxless = kind === "desktop" || kind === "dock" || /TYPE_(MENU|DROPDOWN_MENU|POPUP_MENU|TOOLTIP)/.test(w.type);
    const here = w.desktop === null || current === null || w.desktop === current || w.desktop === 0xffffffff;
    // its own dialogs (Open File, Print) are in no page: they're looked at like any other app
    const browser = w.names.some((n) => BROWSER.test(n)) && !/TYPE_DIALOG/.test(w.type);
    return { id: w.id, pid: w.pid, title: w.title, app: appName(w.names), browser, kind, boxless, client, rect, shown: w.drawn && here && !/_STATE_HIDDEN/.test(w.states) };
  };
  // front to back: what the window manager doesn't stack (menus, pop-ups) lies over what it does
  const stack = (managed, loose, current) => {
    // a pop-up that doesn't say whose it is (Chrome's list of what to fill in) is its program's; the window manager's frames are no program's
    const named = (w) => (w.names.length || !w.pid ? w : { ...w, names: (managed.find((m) => m.pid === w.pid) || w).names });
    const extra = loose.map(named).filter((w) => w.names.length).map((w) => describe(w, false, current));
    return [...extra.filter((w) => w.kind !== "desktop"), ...managed.map((w) => describe(w, true, current)).reverse(), ...extra.filter((w) => w.kind === "desktop")];
  };

  const inter = (a, b) => {
    const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
    const width = Math.min(a.x + a.width, b.x + b.width) - x, height = Math.min(a.y + a.height, b.y + b.height) - y;
    return width > 0 && height > 0 ? { x, y, width, height } : null;
  };
  const area = (r) => r.width * r.height;
  const has = (r, x, y) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;
  const frontAt = (windows, x, y) => windows.find((w) => w.shown && has(w.rect, x, y)) || null;
  // what of a is left beside b: up to four strips
  const without = (a, b) => {
    const o = inter(a, b);
    if (!o) return [a];
    return [
      { x: a.x, y: a.y, width: a.width, height: o.y - a.y },
      { x: a.x, y: o.y + o.height, width: a.width, height: a.y + a.height - o.y - o.height },
      { x: a.x, y: o.y, width: o.x - a.x, height: o.height },
      { x: o.x + o.width, y: o.y, width: a.x + a.width - o.x - o.width, height: o.height },
    ].filter((r) => r.width > 0 && r.height > 0);
  };
  // the parts of a place in a window that nothing lies over
  const visibleParts = (windows, w, place) => {
    const inside = w.shown && inter(w.rect, place);
    let parts = inside ? [inside] : [];
    for (const above of windows) {
      if (above === w) break;
      if (above.shown) parts = parts.flatMap((p) => without(p, above.rect));
    }
    return parts;
  };
  // the window a person would say something is in: a menu belongs to its program's window, the desktop and panels to none
  const ownerOf = (windows, w) => (!w || w.kind === "desktop" || w.kind === "dock" ? null : w.kind === "window" ? w : windows.find((o) => o.kind === "window" && o.shown && o.pid === w.pid) || null);
  // the front window that shows nearly all of a place
  const holding = (windows, place) => ownerOf(windows, windows.find((w) => visibleParts(windows, w, place).reduce((sum, p) => sum + area(p), 0) >= 0.9 * area(place) && area(place) > 0) || null);

  /**
   * Which page is in a browser window, by where the page says its window is on the screen. pages: the
   * visible ones, { m: its window's measures, title }. With several browser windows the title has to agree.
   */
  const matchPage = (w, pages, windows) => {
    const near = (p) => {
      const z = p.m.zoom > 0 ? p.m.zoom : p.m.dpr > 0 ? p.m.dpr : 1, s = p.m.dpr > 0 ? p.m.dpr / z : 1;
      const o = { x: p.m.screenX * s, y: p.m.screenY * s, width: p.m.outerWidth * s, height: p.m.outerHeight * s };
      return Math.min(...[w.client, w.rect].map((r) => Math.max(Math.abs(o.x - r.x), Math.abs(o.y - r.y), Math.abs(o.x + o.width - r.x - r.width), Math.abs(o.y + o.height - r.y - r.height))));
    };
    const close = pages.map((p) => [near(p), p]).filter(([d]) => d <= 40).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
    const titled = close.find((p) => {
      const t = p.title.replace(/\s+/g, " ").trim();
      return t && (w.title === t || w.title.startsWith(t + " - "));
    });
    if (titled) return titled;
    if (windows.filter((o) => o.shown && o.browser && o.kind === "window").length === 1) return close[0] || null;
    return close.find((p) => !p.title) || null;
  };

  return { PROPS, parseRoot, parseChildren, pidOf, parseWindow, saidTitle, appName, stack, inter, area, has, frontAt, visibleParts, ownerOf, holding, matchPage };
})()`;
