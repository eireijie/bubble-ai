// The bar over this Mac while an agent sees or works here: this app's own page in a see-through window you
// can drag, clicks around it passing through. The hub's page only sends the words to show; it can't draw it or
// press it. If it can't show or goes away, whoever opened it hears: it must never go on unseen.
const { ABOVE_POINTING, LEVELS, PANEL, pageFile, sentBy, createWindow, float, destroy } = require("./work-windows.cjs");

const PAGE = pageFile("work-bar.html");
/** The window is this big whatever shows in it: the bar, with room for its shadow, menu and question. */
const WINDOW = { width: 640, height: 420 };
/** What shows, by size: the full bar, or the small one at its widest. */
const SHAPE = { full: { width: 580, height: 108 }, small: { width: 344, height: 48 } };
/** Room below the bar its menu (full) or a question (small) needs; without it they open above. */
const BELOW = { full: 300, small: 130 };
/** What a question of the agent's adds under the bar. */
const QUESTION = 58;
/** 12 under the menu bar the first time and never closer, and this far above the bottom. */
const TOP = 12;
const FOOT = 8;
/** A click right as a question appears under the bar was meant for what was there before it. */
const READ_MS = 500;

const CLOSED = "The strip at the top closed, so the work on this Mac ended.";
const FAILED = "The strip at the top couldn't open, so nothing was started.";

/** What the bar may ask for without saying more. */
const PLAIN = new Set(["open", "mute", "speaker", "point", "pause", "resume", "stop", "next"]);
const MODES = new Set(["watch", "guide", "together", "own"]);

const within = (n, min, max) => Math.max(min, Math.min(n, max));

function createBar({ BrowserWindow, ipcMain, screen, preload, area, config, save, log = () => {}, onCommand, onClosed, onHidden = () => {} }) {
  let win = null;
  /** what it was last told to show */
  let last = null;
  /** its menu and question open above it */
  let up = false;
  let drag = null;
  /** the top left of the full bar, now */
  let here = null;
  let watching = false;
  let askId = null;
  /** pointing covers the screen: the bar, with its Stop, stays over that */
  let raised = false;
  let askedAt = 0;

  const small = () => config.workBar?.small === true;
  const size = () => (small() ? "small" : "full");

  /** Where it is, as the top left of the full bar (the small one sits centred in that). */
  function spot() {
    const s = config.workBar;
    if (Number.isFinite(s?.x) && Number.isFinite(s?.y)) return { x: Math.round(s.x), y: Math.round(s.y) };
    const a = area();
    return { x: Math.round(a.x + (a.width - SHAPE.full.width) / 2), y: a.y + TOP };
  }
  /** What of it shows. */
  const visible = (at) => ({ x: at.x + (SHAPE.full.width - SHAPE[size()].width) / 2, y: at.y, ...SHAPE[size()] });
  const areaOf = (at) => screen.getDisplayMatching(visible(at)).workArea;
  /** The same spot, moved as little as it takes for all of it to be on the screen whose free area is `a`. */
  function onScreen(at, a = areaOf(at)) {
    const v = visible(at);
    return { x: at.x + within(v.x, a.x, a.x + a.width - v.width) - v.x, y: within(v.y, a.y + TOP, a.y + a.height - v.height - FOOT) };
  }
  const fitsAbove = (at, a) => at.y + SHAPE[size()].height + TOP - WINDOW.height >= a.y;
  const wantsAbove = (at, a) => at.y + BELOW[size()] > a.y + a.height && fitsAbove(at, a);
  /** The window round it. */
  const around = (at, above) => ({
    x: at.x - (WINDOW.width - SHAPE.full.width) / 2,
    y: above ? at.y + SHAPE[size()].height + TOP - WINDOW.height : at.y - TOP,
    ...WINDOW,
  });

  function send() {
    if (win && !win.isDestroyed() && last) win.webContents.send("work-bar:state", { ...last, small: small(), up });
  }
  /** Where it was left, on a screen that's there now. */
  function place() {
    const at = onScreen(spot());
    here = at;
    up = wantsAbove(at, areaOf(at));
    win.setBounds(around(at, up));
    send();
  }
  /** What of it shows on the screen, its question included, for what must keep clear of it; null when it isn't up. */
  function bounds() {
    if (!win || !here) return null;
    const v = visible(here), more = last?.ask ? QUESTION : 0;
    return { x: v.x, y: up ? v.y - more : v.y, width: v.width, height: v.height + more };
  }
  function keep(at, isSmall = small()) {
    config.workBar = { x: at.x, y: at.y, small: isSmall };
    save();
  }

  function open() {
    if (win) return;
    if (!watching) {
      watching = true;
      for (const change of ["display-added", "display-removed", "display-metrics-changed"]) screen.on(change, () => { if (win) place(); });
    }
    const at = onScreen(spot());
    here = at;
    up = wantsAbove(at, areaOf(at));
    const w = (win = createWindow(BrowserWindow, preload, { ...PANEL, ...around(at, up), acceptFirstMouse: true, enableLargerThanScreen: true }));
    float(w, LEVELS.bar);
    w.setIgnoreMouseEvents(true, { forward: true });
    w.once("ready-to-show", () => { if (win === w) w.showInactive(); });
    // macOS hid the whole app with it (Hide, Hide Others), or something merely covers it
    w.on("hide", () => { if (win === w) onHidden(); });
    if (raised) w.setAlwaysOnTop(true, ...ABOVE_POINTING);
    w.webContents.on("render-process-gone", () => lose(w, CLOSED));
    w.once("closed", () => lose(w));
    w.loadFile(PAGE).catch((e) => { log(`work: ${e.message}`); lose(w, FAILED); });
  }

  /** It went without being asked: whoever opened it hears, once. */
  function lose(w, why) {
    if (win !== w) return;
    // what it showed goes with it: the next one is told afresh
    win = drag = last = askId = null;
    destroy(w);
    onClosed(why);
  }

  function close() {
    const w = win;
    win = drag = last = askId = null;
    destroy(w);
  }

  function tell(state) {
    const id = state.ask?.id ?? null;
    if (id !== askId) {
      askId = id;
      askedAt = Date.now();
    }
    last = state;
    send();
  }

  /** What the bar's page asked for, in a shape the rest may trust, or null. */
  function command(c) {
    if (!c || typeof c !== "object") return null;
    if (PLAIN.has(c.type)) return { type: c.type };
    if (c.type === "mode") return MODES.has(c.mode) ? { type: "mode", mode: c.mode } : null;
    if (c.type === "place") return last?.places?.some((p) => p.key === c.key) ? { type: "place", key: c.key } : null;
    // only with a sound row on show, and on only when that row can be pressed
    if (c.type === "sound") return last?.sound && typeof c.on === "boolean" && !(c.on && last.sound.blocked) ? { type: "sound", on: c.on } : null;
    if (c.type === "sound-fix") return last?.sound?.fix ? { type: "sound-fix" } : null;
    if (c.type === "say") {
      const text = typeof c.text === "string" ? c.text.trim() : "";
      return text && text.length <= 4000 ? { type: "say", text } : null;
    }
    if (c.type === "answer") {
      const ask = last?.ask;
      return ask?.plain && c.id === ask.id && typeof c.yes === "boolean" && Date.now() - askedAt >= READ_MS ? { type: "answer", id: ask.id, yes: c.yes } : null;
    }
    return null;
  }

  const fromBar = (e) => sentBy(e, win, PAGE);
  ipcMain.on("work-bar:ready", (e) => { if (fromBar(e)) send(); });
  ipcMain.on("work-bar:ignore", (e, ignore) => { if (fromBar(e) && typeof ignore === "boolean") win.setIgnoreMouseEvents(ignore, { forward: true }); });
  ipcMain.on("work-bar:small", (e, value) => {
    if (!fromBar(e) || typeof value !== "boolean") return;
    keep(spot(), value);
    place();
  });
  // the app follows the pointer itself, as it does for the desktop bubble
  ipcMain.on("work-bar:drag", (e, phase) => {
    if (!fromBar(e)) return;
    if (phase === "start") {
      drag = { cursor: screen.getCursorScreenPoint(), from: onScreen(spot()) };
      win.setIgnoreMouseEvents(false);
    } else if (drag && (phase === "move" || phase === "end")) {
      const p = screen.getCursorScreenPoint();
      const a = screen.getDisplayNearestPoint(p).workArea;
      const at = onScreen({ x: drag.from.x + p.x - drag.cursor.x, y: drag.from.y + p.y - drag.cursor.y }, a);
      if (phase === "end") {
        drag = null;
        keep(at);
        return place();
      }
      // which way it opens is settled when it's dropped, unless the window wouldn't fit where it is
      if (up && !fitsAbove(at, a)) { up = false; send(); }
      here = at;
      win.setBounds(around(at, up));
    }
  });
  ipcMain.on("work-bar:command", (e, c) => {
    const asked = fromBar(e) ? command(c) : null;
    if (asked) onCommand(asked);
  });

  /** While they point at something, over the picture that covers the screen; back where it was after. */
  function raise(on) {
    raised = on;
    if (win && !win.isDestroyed()) win.setAlwaysOnTop(true, ...(on ? ABOVE_POINTING : LEVELS.bar));
  }

  return { open, close, isOpen: () => !!win, tell, bounds, raise, isVisible: () => !!win && !win.isDestroyed() && win.isVisible() };
}

module.exports = { createBar };
