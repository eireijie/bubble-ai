// What you see while an agent works in the apps on this Mac: the strip at the top (the web app's
// own page, like the desk buddy), an outline around the window it's in, and the question about each
// new app. The question is this file's own page, never the hub's, so only a click here allows an app.
const { BrowserWindow, ipcMain, powerMonitor, screen } = require("electron");
const path = require("node:path");
const { createHands } = require("./hands.cjs");
const { isPage, mainFrameUrl, onOrigin } = require("./trust.cjs");

const ASK_PAGE = path.join(__dirname, "work-ask.html");
const OUTLINE_PAGE = path.join(__dirname, "work-outline.html");
const BAR = { width: 900, height: 380 };
const ASK = { width: 620, height: 92 };
/** A question nobody answers goes away; the agent asks out loud instead. */
const ASK_MS = 120_000;
/** A click right as the question appears was meant for what was there before it. */
const READ_MS = 500;
/** The outline leaves when nothing has happened for a while, so it never marks the wrong place for long. */
const OUTLINE_MS = 6000;

/** Whole numbers a window can have, or null. */
function rect(f) {
  const ok = f && [f.x, f.y, f.width, f.height].every((n) => Number.isFinite(n) && Math.abs(n) < 100_000);
  return ok && f.width >= 40 && f.height >= 40 ? { x: Math.round(f.x), y: Math.round(f.y), width: Math.round(f.width), height: Math.round(f.height) } : null;
}

module.exports = function workOnMac({ helper, mainWindow, origin, show, log = () => {}, askMs = ASK_MS, readMs = READ_MS }) {
  let bar = null;
  let ask = null;
  let outline = null;
  let outlineTimer = null;
  let lastState = null;
  let agentName = "";
  /** the app window was put away while the strip is up, and comes back after */
  let hidMain = false;

  const FLOATING = { frame: false, transparent: true, backgroundColor: "#00000000", hasShadow: false, resizable: false, maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, show: false };
  const web = (preload = true) => ({ ...(preload ? { preload: path.join(__dirname, "preload.cjs") } : {}), contextIsolation: true, sandbox: true, spellcheck: false, backgroundThrottling: false });
  const locked = (win, allowed) => {
    win.setMenu?.(null);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e, url) => { if (!allowed?.(url)) e.preventDefault(); });
  };
  const everywhere = (win, level) => {
    win.setAlwaysOnTop(true, level);
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  };
  /** The screen you're working on: the one Bubble AI is on. */
  const area = () => {
    const main = mainWindow();
    return (main ? screen.getDisplayMatching(main.getBounds()) : screen.getPrimaryDisplay()).workArea;
  };
  const gone = (win) => { if (win && !win.isDestroyed()) win.destroy(); };

  // --- the question ---------------------------------------------------------------------------
  /** @type {{ answer: (yes: boolean | null) => void, at: number } | null} */
  let question = null;
  function askPerson({ agentName: agent, appName }) {
    question?.answer(null);
    return new Promise((resolve) => {
      const a = area();
      const win = (ask = new BrowserWindow({ ...FLOATING, ...(process.platform === "darwin" ? { type: "panel" } : {}), width: ASK.width, height: ASK.height, x: Math.round(a.x + (a.width - ASK.width) / 2), y: Math.round(a.y + a.height - ASK.height - 28), acceptFirstMouse: true, title: "Bubble AI", webPreferences: web() }));
      locked(win);
      everywhere(win, "pop-up-menu");
      const timer = setTimeout(() => done(null), askMs);
      const done = (yes) => {
        if (question !== mine) return;
        question = null;
        clearTimeout(timer);
        if (ask === win) ask = null;
        gone(win);
        resolve(yes);
      };
      const mine = (question = { answer: done, at: Infinity });
      win.once("ready-to-show", () => { if (question === mine) { win.showInactive(); mine.at = Date.now(); } });
      win.once("closed", () => done(null));
      win.loadFile(ASK_PAGE, { query: { agent, app: appName } }).catch((e) => { log(`work: ${e.message}`); done(null); });
    });
  }
  ipcMain.on("work-ask:answer", (e, yes) => {
    if (!question || typeof yes !== "boolean" || !isPage(mainFrameUrl(e, ask) ?? "", ASK_PAGE) || Date.now() - question.at < readMs) return;
    question.answer(yes);
  });

  // --- the outline ----------------------------------------------------------------------------
  function hideOutline() {
    clearTimeout(outlineTimer);
    if (outline && !outline.isDestroyed()) outline.hide();
  }
  function onStep(step) {
    const f = step && rect(step.frame);
    // no number: the window is on another desktop or minimized, and there's nothing to put a line around
    if (!f || !Number.isInteger(step.windowId)) return hideOutline();
    if (!outline || outline.isDestroyed()) {
      outline = new BrowserWindow({ ...FLOATING, focusable: false, width: f.width, height: f.height, x: f.x, y: f.y, title: "Bubble AI", webPreferences: web() });
      locked(outline);
      outline.setIgnoreMouseEvents(true);
      outline.loadFile(OUTLINE_PAGE).catch((e) => log(`work: ${e.message}`));
    }
    const win = outline;
    const at = step.at && Number.isFinite(step.at.x) && Number.isFinite(step.at.y) ? { x: step.at.x - f.x + Math.min(step.at.width / 2 || 0, 60), y: step.at.y - f.y + (step.at.height / 2 || 0) } : null;
    const draw = () => {
      if (win.isDestroyed() || !hands.current()) return;
      win.setBounds(f);
      win.webContents.send("work-outline:draw", { name: agentName, at });
      win.showInactive();
      // right above that window, not above everything: what covers it covers the line too
      try { win.moveAbove(`window:${step.windowId}:0`); } catch (e) { log(`work: ${e.message}`); win.hide(); }
    };
    if (win.webContents.isLoading()) win.webContents.once("did-finish-load", draw); else draw();
    clearTimeout(outlineTimer);
    outlineTimer = setTimeout(hideOutline, OUTLINE_MS);
  }

  const hands = createHands({ helper, askPerson, onStep, log });

  // --- the strip ------------------------------------------------------------------------------
  function openBar() {
    const a = area();
    const width = Math.min(BAR.width, a.width);
    bar = new BrowserWindow({ ...FLOATING, ...(process.platform === "darwin" ? { type: "panel" } : {}), width, height: BAR.height, x: Math.round(a.x + (a.width - width) / 2), y: a.y, title: "Bubble AI", webPreferences: web() });
    const win = bar;
    locked(win, (url) => onOrigin(url, origin()));
    everywhere(win, "floating");
    // only the strip itself takes clicks; the page says when the pointer is on it
    win.setIgnoreMouseEvents(true, { forward: true });
    win.once("ready-to-show", () => { if (!win.isDestroyed()) win.showInactive(); });
    win.webContents.on("render-process-gone", () => stop("The strip at the top closed, so the work on this Mac ended."));
    win.once("closed", () => { if (bar === win) stop(); });
    win.loadURL(`${origin()}/#/bar`).catch((e) => log(`work: ${e.message}`));
  }

  /** Over, for whatever reason: nothing more is done here, and Bubble AI's own window comes back. */
  function stop(why) {
    const id = hands.current();
    if (id === null) return { apps: [] };
    const over = hands.stop();
    question?.answer(null);
    hideOutline();
    const b = bar;
    bar = null;
    lastState = null;
    gone(b);
    gone(outline);
    outline = null;
    if (hidMain) { hidMain = false; show(); }
    mainWindow()?.webContents.send("work:over", { id, apps: over.apps, ...(why ? { why } : {}) });
    return over;
  }

  const fromHub = (e) => onOrigin(mainFrameUrl(e, mainWindow()) ?? "", origin());
  const fromBar = (e) => !!bar && onOrigin(mainFrameUrl(e, bar) ?? "", origin());
  ipcMain.handle("work:status", (e) => (fromHub(e) && hands.available() ? hands.status() : null));
  ipcMain.handle("work:access", (e) => (fromHub(e) && hands.available() ? hands.requestAccess() : null));
  ipcMain.handle("work:start", (e, o) => {
    const main = mainWindow();
    // someone has to be here: it starts from Bubble AI's window while it's the one in use
    if (!fromHub(e) || !main || !main.isFocused()) return null;
    stop();
    const work = hands.start({ agentName: o?.agentName });
    if (!work) return null;
    agentName = typeof o?.agentName === "string" ? o.agentName.slice(0, 120) : "";
    openBar();
    hidMain = true;
    main.hide();
    return work;
  });
  ipcMain.handle("work:act", (e, id, request) => (fromHub(e) ? hands.act(id, request) : null));
  ipcMain.handle("work:stop", (e, id) => (fromHub(e) && id === hands.current() ? stop() : { apps: [] }));
  // the call lives in Bubble AI's window; the strip shows it and says what you pressed
  ipcMain.on("work:state", (e, state) => {
    if (!fromHub(e) || !state || typeof state !== "object") return;
    lastState = state;
    bar?.webContents.send("work:state", state);
  });
  ipcMain.on("work:ready", (e) => { if (fromBar(e) && lastState) bar.webContents.send("work:state", lastState); });
  ipcMain.on("work:ignore", (e, ignore) => { if (fromBar(e) && typeof ignore === "boolean") bar.setIgnoreMouseEvents(ignore, { forward: true }); });
  ipcMain.on("work:command", (e, command) => {
    if (!fromBar(e) || !command || typeof command.type !== "string") return;
    // stopping doesn't wait for the page: this Mac is let go of first
    if (command.type === "stop" || command.type === "own") stop();
    if (command.type === "open") { hidMain = false; show(); }
    mainWindow()?.webContents.send("work:command", command);
  });

  return {
    available: hands.available,
    /** this Mac was locked or is going to sleep: whoever is at it next didn't allow anything */
    ready() {
      powerMonitor?.on?.("lock-screen", () => stop("This Mac was locked, so the work on it ended."));
      powerMonitor?.on?.("suspend", () => stop("This Mac went to sleep, so the work on it ended."));
    },
    /** Bubble AI's page went away, or the app is quitting */
    stop,
  };
};
module.exports.rect = rect;
