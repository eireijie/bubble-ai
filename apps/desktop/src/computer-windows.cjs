// An agent's computer in a small window of its own that stays above other apps (board ComputerFloating), one
// per computer. It shows the hub's own page (`?computer=1`, views/FloatingComputer.tsx) and is built and
// guarded as a small chat is (chat-windows.cjs). It never takes the keyboard by itself, it's always on a
// screen, and it gets nothing a small chat doesn't: it can close, ask for a page of Bubble AI in the main
// window, send what was pointed at to a small chat, and be moved by the person pressing on it.
const path = require("node:path");
const { mainFrameUrl, onOrigin, isPage, stayPut } = require("./trust.cjs");
const { plainId, SAVE_AFTER } = require("./chat-windows.cjs");
const { cleanPicks, typedText } = require("./point-picks.cjs");

/** The picture is 16:10, with the bar under it. */
const RATIO = 1.6;
const BAR = 46;
const WIDTH = { first: 400, min: 380, max: 960 };
/** The first time, this far in from the bottom right of the screen the pointer is on. */
const GAP = 16;
/** How many computers' places are remembered. */
const PLACES_MAX = 50;
/** A see-through window's shadow is taken again this long after its page changes, once that is drawn. */
const REDRAWN = 100;
/** How long until the pointer is looked at again, ms: at once by the time it gets here, rarely while it's far. */
const nextLook = (away) => Math.min(1000, 80 + away / 3);
/** Any address of Bubble AI's own, as chat-windows.cjs lets a small chat ask for: nothing that could end up outside it. */
const APP_ROUTE = /^#\/[^\s"'`<>\\\p{C}]*$/u;

const heightFor = (width) => Math.round(width / RATIO) + BAR;
const within = (v, low, high) => Math.max(low, Math.min(v, high));

/** A window about `width` wide on the screen whose free area is `area`: all of it there, as near `x`, `y` as that allows. */
function onArea(area, x, y, width) {
  const w = Math.round(within(width, WIDTH.min, Math.min(WIDTH.max, area.width, (area.height - BAR) * RATIO)));
  const height = heightFor(w);
  return { x: Math.round(within(x, area.x, area.x + area.width - w)), y: Math.round(within(y, area.y, area.y + area.height - height)), width: w, height };
}

/** The page of a window: the computer's screen, or one agent's there. */
const addressOf = (origin, computerId, agentId) => `${origin}/?computer=1#/computers/${encodeURIComponent(computerId)}/watch${agentId ? `/${encodeURIComponent(agentId)}` : ""}`;

/**
 * `touched(e)`: the call came from the main window's page or a small chat's, right after a real click or key there.
 * `clear`: the bubble, which a window opened for the first time doesn't cover.
 * `openRoute` shows an address in the main window; `ask` opens the small chat with what was pointed at, beside `near`.
 * @param {{
 *   BrowserWindow: any, screen: any, ipcMain: any,
 *   preload: string, icon?: string, platform: string,
 *   config: Record<string, any>, save: () => void,
 *   origin: () => string | null,
 *   touched: (e: any) => boolean,
 *   openRoute: (route: string) => void,
 *   ask: (request: { agentId: string | null, picks: object[], text: string }, near: { x: number, y: number, width: number, height: number }) => boolean,
 *   openExternal: (url: string) => void,
 *   clear?: () => { x: number, y: number, width: number, height: number } | null,
 *   background?: () => string,
 *   offlinePage?: string,
 * }} d
 */
function createComputerWindows(d) {
  /** webContents → entry, for answering a window's own calls */
  const byContents = new Map();
  const offlinePage = d.offlinePage ?? path.join(__dirname, "chat-window-offline.html");
  let watching = false;

  // a hand-edited file mustn't break it
  const places = () => {
    const kept = d.config.computerWindows;
    return kept && typeof kept === "object" && !Array.isArray(kept) ? kept : (d.config.computerWindows = {});
  };
  const entries = () => [...byContents.values()].filter((e) => !e.win.isDestroyed());
  const entryFor = (e) => {
    const entry = byContents.get(e.sender);
    return entry && !entry.win.isDestroyed() && onOrigin(mainFrameUrl(e, entry.win) ?? "", d.origin()) ? entry : null;
  };
  /** The error page's own calls: from one of these windows, whose main frame is exactly that page. */
  const offlineEntry = (e) => {
    const entry = byContents.get(e.sender);
    return entry && !entry.win.isDestroyed() && isPage(mainFrameUrl(e, entry.win) ?? "", offlinePage) ? entry : null;
  };

  /** Where a computer's window opens: where it was last, else the bottom right of the screen the pointer is on. */
  function placement(computerId) {
    const last = Object.hasOwn(places(), computerId) ? places()[computerId] : null;
    if (last && Number.isFinite(last.x) && Number.isFinite(last.y)) {
      const width = Number.isFinite(last.width) ? Math.round(last.width) : WIDTH.first;
      const at = { x: Math.round(last.x), y: Math.round(last.y), width, height: heightFor(width) };
      return onArea(d.screen.getDisplayMatching(at).workArea, at.x, at.y, width);
    }
    const area = d.screen.getDisplayNearestPoint(d.screen.getCursorScreenPoint()).workArea;
    const at = onArea(area, area.x + area.width - WIDTH.first - GAP, area.y + area.height - heightFor(WIDTH.first) - GAP, WIDTH.first);
    const bubble = d.clear?.();
    const over = bubble && bubble.x < at.x + at.width && bubble.x + bubble.width > at.x && bubble.y < at.y + at.height && bubble.y + bubble.height > at.y;
    return over ? onArea(area, bubble.x - GAP - at.width, at.y, at.width) : at;
  }

  function remember(entry) {
    if (entry.win.isDestroyed() || entry.win.isMinimized?.()) return;
    const { x, y, width, height } = entry.win.getBounds();
    places()[entry.computerId] = { x, y, width, height };
    const ids = Object.keys(places());
    if (ids.length > PLACES_MAX) delete places()[ids[0]];
    d.save();
  }

  /** A screen went away or changed: each window stays on one that's there. */
  function keepOnScreen() {
    for (const { win } of entries()) {
      const b = win.getBounds();
      const next = onArea(d.screen.getDisplayMatching(b).workArea, b.x, b.y, b.width);
      if (next.x !== b.x || next.y !== b.y || next.width !== b.width) win.setBounds(next);
    }
  }

  /**
   * Whether the pointer is over a window is looked at and told: macOS says nothing of it to a window without
   * the keyboard, and this one never takes that. Its page hears only yes or no, and only when it changes.
   */
  function look(entry) {
    clearTimeout(entry.looking);
    if (entry.win.isDestroyed()) return;
    const p = d.screen.getCursorScreenPoint(), b = entry.win.getBounds();
    const away = Math.hypot(Math.max(b.x - p.x, 0, p.x - b.x - b.width + 1), Math.max(b.y - p.y, 0, p.y - b.y - b.height + 1));
    const over = entry.win.isVisible() && away === 0;
    if (over !== entry.over && onOrigin(entry.win.webContents.getURL(), d.origin())) entry.win.webContents.send("computer-window:pointer", (entry.over = over));
    entry.looking = setTimeout(() => look(entry), nextLook(away));
    entry.looking.unref?.();
  }

  /** A drag under way: the window goes with the pointer, kept on the screen it's over. */
  function follow(entry) {
    const { cursor, from } = entry.drag;
    const p = d.screen.getCursorScreenPoint();
    entry.win.setBounds(onArea(d.screen.getDisplayNearestPoint(p).workArea, from.x + p.x - cursor.x, from.y + p.y - cursor.y, from.width));
  }

  function create(origin, computerId, url) {
    // asked only once there's a window: Electron has no screen to hear from before the app is ready
    if (!watching) {
      watching = true;
      for (const change of ["display-removed", "display-metrics-changed"]) d.screen.on?.(change, keepOnScreen);
    }
    const mac = d.platform === "darwin";
    const win = new d.BrowserWindow({
      ...placement(computerId),
      minWidth: WIDTH.min,
      minHeight: heightFor(WIDTH.min),
      maxWidth: WIDTH.max,
      maxHeight: heightFor(WIDTH.max),
      title: "Bubble AI",
      ...(d.icon ? { icon: d.icon } : {}),
      show: false,
      frame: false,
      // on a Mac a see-through panel: round corners, nothing under the picture, and pressing it doesn't bring Bubble AI forward
      ...(mac ? { type: "panel", transparent: true, hasShadow: true, backgroundColor: "#00000000" } : { backgroundColor: d.background?.() ?? "#ffffff" }),
      alwaysOnTop: true,
      acceptFirstMouse: true,
      skipTaskbar: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      webPreferences: { preload: d.preload, contextIsolation: true, sandbox: true, spellcheck: true },
    });
    // above other apps, on every desktop and over full-screen ones; never higher, so the app's own signs and questions stay on top
    win.setAlwaysOnTop(true, "floating");
    win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    win.setAspectRatio(RATIO, { width: 0, height: BAR });
    win.setMenuBarVisibility?.(false);

    const entry = { win, computerId, url, webContents: win.webContents, failed: false, seq: 0, pressed: false, drag: null, shadow: null, ending: false, over: null, looking: null };
    const why = (code) => (code === -106 ? "offline" : code === -7 || code === -118 ? "timeout" : "unreachable");
    const showOffline = (code) => {
      if (win.isDestroyed() || entry.failed) return;
      entry.failed = true;
      Promise.resolve(win.loadFile(offlinePage, { query: { why: why(code) } })).catch(() => {});
    };
    /** (Re)load the hub's page. */
    entry.load = () => {
      if (win.isDestroyed()) return;
      entry.failed = false;
      const seq = ++entry.seq;
      Promise.resolve(win.loadURL(entry.url)).catch((err) => {
        if (seq !== entry.seq || err?.errno === -3 || err?.code === "ERR_ABORTED") return;
        showOffline(typeof err?.errno === "number" ? err.errno : 0);
      });
    };
    win.webContents.on("did-fail-load", (_e, code, _desc, failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3 || isPage(failedUrl ?? "", offlinePage)) return;
      showOffline(code);
    });
    // its page draws the bar it's moved by and its Close: when that's gone, the error page has Retry and Close
    win.webContents.on("render-process-gone", () => showOffline(0));
    // the page stays for a file on its way to the computer, but not when Bubble AI quits or goes to another server
    win.webContents.on("will-prevent-unload", (e) => entry.ending && e.preventDefault());
    byContents.set(win.webContents, entry);
    stayPut(win.webContents);
    // the page only ever shows the hub; links go to the browser
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:|^mailto:/.test(url) && !onOrigin(url, origin)) d.openExternal(url);
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (e, url) => {
      if (onOrigin(url, origin)) return;
      e.preventDefault();
      if (/^https?:/.test(url)) d.openExternal(url);
    });
    // whether the button is down on it, as the system says (never what its page says): only then may the page move it
    win.webContents.on("input-event", (_e, input) => {
      if (input?.type === "mouseDown" && (input.button ?? "left") === "left") entry.pressed = true;
      else if (input?.type === "mouseUp") {
        // it lands where it was let go
        if (entry.drag) follow(entry);
        entry.pressed = false;
        entry.drag = null;
      }
    });
    // shown once the page's own script has run (its first paint, before that, is a solid page: index.html)
    win.webContents.once("did-finish-load", () => {
      if (!win.isDestroyed()) win.showInactive();
    });
    let settle = null;
    const save = () => {
      clearTimeout(settle);
      settle = setTimeout(() => remember(entry), SAVE_AFTER);
    };
    win.on("move", save);
    win.on("resize", save);
    win.on("close", () => {
      clearTimeout(settle);
      remember(entry);
    });
    win.on("closed", () => {
      clearTimeout(settle);
      clearTimeout(entry.shadow);
      clearTimeout(entry.looking);
      byContents.delete(entry.webContents);
    });
    entry.load();
    return entry;
  }

  /**
   * Open a computer's window, or bring back the one open for it, on `agentId`'s screen there. It never
   * takes the keyboard. Null: there's no server open, or that isn't a computer's id.
   */
  function open(who) {
    const origin = d.origin();
    const computerId = plainId(who?.computerId);
    const agentId = who?.agentId == null ? null : plainId(who.agentId);
    if (!origin || !computerId || (who.agentId != null && !agentId)) return null;
    const url = addressOf(origin, computerId, agentId);
    const there = entries().find((e) => e.computerId === computerId);
    if (!there) return create(origin, computerId, url);
    // another agent's screen on the same computer (or a page that never came up) is loaded into it
    if (there.url !== url || there.failed) {
      there.url = url;
      there.load();
    }
    there.win.showInactive();
    return there;
  }

  function closeAll() {
    for (const entry of entries()) {
      entry.ending = true;
      entry.win.close();
    }
  }

  /** Tell every window whose page is on the hub (what's going on here). */
  function broadcast(channel, data) {
    for (const { win } of entries()) if (onOrigin(win.webContents.getURL(), d.origin())) win.webContents.send(channel, data);
  }

  // --- what the floating window (and the pages that open it) may ask ------------------------------

  // the main window's page or a small chat's, right after a real click there (main answers that)
  d.ipcMain.handle("computer-window:open", (e, who) => (d.touched(e) ? !!open(who) : false));
  // the rest only the floating window's own page may ask
  d.ipcMain.on("computer-window:close", (e) => entryFor(e)?.win.close());
  d.ipcMain.on("computer-window:route", (e, route) => {
    if (entryFor(e) && typeof route === "string" && route.length <= 600 && APP_ROUTE.test(route)) d.openRoute(route);
  });
  d.ipcMain.handle("computer-window:ask", (e, request) => {
    const entry = entryFor(e);
    const agentId = request?.agentId == null ? null : plainId(request.agentId);
    if (!entry || !request || (request.agentId != null && !agentId)) return false;
    const picks = cleanPicks(request.picks);
    const text = typedText(request.text);
    return picks.length || text ? !!d.ask({ agentId, picks, text }, entry.win.getBounds()) : false;
  });
  d.ipcMain.on("computer-window:bar", (e, shown) => {
    const entry = entryFor(e);
    // a see-through window's shadow follows what's drawn: the picture alone, or the picture and its bar
    if (!entry || typeof shown !== "boolean" || d.platform !== "darwin") return;
    entry.win.invalidateShadow();
    clearTimeout(entry.shadow);
    entry.shadow = setTimeout(() => !entry.win.isDestroyed() && entry.win.invalidateShadow(), REDRAWN);
  });
  // its page listens for the pointer from here on, and is told how it is now
  d.ipcMain.on("computer-window:watch", (e) => {
    const entry = entryFor(e);
    if (!entry) return;
    entry.over = null;
    look(entry);
  });
  d.ipcMain.on("computer-window:drag", (e, phase) => {
    const entry = entryFor(e);
    if (!entry) return;
    if (phase === "start") {
      if (entry.pressed) entry.drag = { cursor: d.screen.getCursorScreenPoint(), from: entry.win.getBounds() };
    } else if (entry.drag && (phase === "move" || phase === "end")) {
      follow(entry);
      if (phase === "end") entry.drag = null;
    }
  });
  // the error page is the small chat's (chat-window-offline.html): its Retry and Close are heard here for these windows too
  d.ipcMain.on("chat-window:retry", (e) => offlineEntry(e)?.load());
  d.ipcMain.on("chat-window:offline-close", (e) => offlineEntry(e)?.win.close());

  return {
    open,
    closeAll,
    broadcast,
    /** a call from one of these windows' own page, on the hub it was opened for (its main frame only) */
    fromWindow: (e) => !!entryFor(e),
    /** that window, for such a call, else null */
    windowOf: (e) => entryFor(e)?.win ?? null,
    /** the windows themselves */
    windows: () => entries().map((e) => e.win),
  };
}

module.exports = { BAR, RATIO, WIDTH, GAP, onArea, createComputerWindows };
