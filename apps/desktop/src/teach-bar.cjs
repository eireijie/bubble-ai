// The recording bar while a task is taught: this app's own page in a see-through window at the top of the
// screen being recorded. It drags, lets clicks around it through and never brings Bubble AI to the front;
// it has the keys only while a note or a question is open under it. It only says what was pressed, which
// teach.cjs decides about. If it can't show or goes away, teach.cjs hears: nothing is recorded unseen.
const path = require("node:path");

/** The bar's page (the app allows it the microphone, for voice notes). */
const PAGE = path.join(__dirname, "teach-bar.html");
/** The window is this big whatever shows in it: the bar, with room below for a note or a question. */
const WINDOW = { width: 800, height: 160 };
/** The bar at its widest, 12 down in the window. */
const SHAPE = { width: 720, height: 48 };
/** 12 under the menu bar the first time and never closer, and this far above the bottom. */
const TOP = 12;
const FOOT = 8;

/** What the bar may ask for without saying more. */
const PLAIN = new Set(["pause", "resume", "mic", "mic-failed", "undo", "important", "note-open", "note-close", "close", "keep", "discard", "use"]);
const MAX_NOTE = 1000;

/**
 * @param {{ BrowserWindow: any, ipcMain: any, screen: any, preload: string, log?: (line: string) => void,
 *   onCommand: (command: { type: string, text?: string }) => void, onClosed: () => void, onHidden?: () => void,
 *   onAudio: (chunk: ArrayBuffer) => Promise<boolean>, windows?: any }} d
 */
function createTeachBar({ BrowserWindow, ipcMain, screen, preload, log = () => {}, onCommand, onClosed, onHidden = () => {}, onAudio, windows = require("./work-windows.cjs") }) {
  const { ABOVE_POINTING, LEVELS, PANEL, createWindow, float, destroy, sentBy } = windows;
  let win = null;
  /** what it was last told to show */
  let last = null;
  /** where the bar's own top left is, and a drag under way */
  let at = null, drag = null;
  let keys = false, watching = false;
  /** they're pointing at something: a picture of the screen covers everything, and the bar goes above it */
  let raised = false;

  const clamp = (n, min, max) => Math.max(min, Math.min(n, max));
  /** The same spot, moved as little as it takes for the bar to be on the screen whose free area is `a`. */
  const onScreen = (p, a) => ({
    x: clamp(p.x, a.x, Math.max(a.x, a.x + a.width - SHAPE.width)),
    y: clamp(p.y, a.y + TOP, Math.max(a.y + TOP, a.y + a.height - SHAPE.height - FOOT)),
  });
  const around = (p) => ({ x: Math.round(p.x - (WINDOW.width - SHAPE.width) / 2), y: p.y - TOP, ...WINDOW });

  function send() {
    if (win && !win.isDestroyed() && last) win.webContents.send("teach-bar:state", last);
  }
  /** Where it was left, on a screen that's there now. */
  function place() {
    at = onScreen(at, screen.getDisplayMatching({ ...at, ...SHAPE }).workArea);
    win.setBounds(around(at));
    send();
  }

  /** Top centre of `area`, the free part of the screen that's recorded. */
  function open(area) {
    if (win) return;
    if (!watching) {
      watching = true;
      for (const change of ["display-added", "display-removed", "display-metrics-changed"]) screen.on(change, () => { if (win) place(); });
    }
    at = onScreen({ x: Math.round(area.x + (area.width - SHAPE.width) / 2), y: area.y + TOP }, area);
    keys = false;
    const w = (win = createWindow(BrowserWindow, preload, { ...PANEL, ...around(at), focusable: false, acceptFirstMouse: true, enableLargerThanScreen: true }));
    // with the other bars and signs: above what an agent draws, under the app's own questions
    float(w, LEVELS.bar);
    if (raised) w.setAlwaysOnTop(true, ...ABOVE_POINTING);
    w.setIgnoreMouseEvents(true, { forward: true });
    w.once("ready-to-show", () => { if (win === w) w.showInactive(); });
    // macOS hid the whole app with it, or something merely covers it
    w.on("hide", () => { if (win === w) onHidden(); });
    w.webContents.on("render-process-gone", () => lose(w));
    w.once("closed", () => lose(w));
    w.loadFile(PAGE).catch((e) => {
      log(`teach: ${e.message}`);
      lose(w);
    });
  }

  /** It went without being asked. */
  function lose(w) {
    if (win !== w) return;
    win = drag = last = null;
    destroy(w);
    onClosed();
  }

  function close() {
    const w = win;
    win = drag = last = null;
    destroy(w);
  }

  /** The keys, for a note or a question; taken back the moment it closes. */
  function focus(on) {
    if (!win || on === keys) return;
    keys = on;
    win.setFocusable(on);
    if (on) win.focus();
    else win.blur();
  }

  /** What the page asked for, in a shape the rest may trust, or null. */
  function command(c) {
    if (!c || typeof c !== "object") return null;
    if (PLAIN.has(c.type)) return { type: c.type };
    if (c.type !== "note" && c.type !== "done") return null;
    if (c.text !== undefined && typeof c.text !== "string") return null;
    const text = (c.text ?? "").trim();
    if (text.length > MAX_NOTE || (c.type === "note" && !text)) return null;
    return text ? { type: c.type, text } : { type: c.type };
  }

  const fromBar = (e) => sentBy(e, win, PAGE);
  ipcMain.on("teach-bar:ready", (e) => { if (fromBar(e)) send(); });
  ipcMain.on("teach-bar:command", (e, c) => {
    const asked = fromBar(e) ? command(c) : null;
    if (asked) onCommand(asked);
  });
  ipcMain.on("teach-bar:ignore", (e, ignore) => { if (fromBar(e) && typeof ignore === "boolean") win.setIgnoreMouseEvents(ignore, { forward: true }); });
  // the app follows the pointer itself, as it does for its other bars
  ipcMain.on("teach-bar:drag", (e, phase) => {
    if (!fromBar(e)) return;
    if (phase === "start") {
      drag = { cursor: screen.getCursorScreenPoint(), from: at };
      win.setIgnoreMouseEvents(false);
    } else if (drag && (phase === "move" || phase === "end")) {
      const p = screen.getCursorScreenPoint();
      at = onScreen({ x: drag.from.x + p.x - drag.cursor.x, y: drag.from.y + p.y - drag.cursor.y }, screen.getDisplayNearestPoint(p).workArea);
      win.setBounds(around(at));
      if (phase === "end") drag = null;
    }
  });
  ipcMain.handle("teach-bar:audio", (e, chunk) => (fromBar(e) ? onAudio(chunk) : false));

  return {
    open,
    close,
    isOpen: () => !!win,
    /** What records is never out of sight, nor its Pause and Done, while they point at something else. */
    raise(on) {
      raised = on;
      if (win && !win.isDestroyed()) win.setAlwaysOnTop(true, ...(on ? ABOVE_POINTING : LEVELS.bar));
    },
    isVisible: () => !!win && !win.isDestroyed() && win.isVisible(),
    tell(state) {
      last = state;
      send();
    },
    focus,
  };
}

module.exports = { createTeachBar, PAGE };
