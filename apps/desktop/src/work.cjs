// What you see while an agent works in the apps on this Mac: the strip at the top, an outline around
// the window it's in, and the questions. All three are this app's own pages, never the hub's: the
// hub's page only sends the words of the call to show, so it can't hide the strip, fake its Stop or
// answer a question. Starting needs a real click in Bubble AI's window.
const { BrowserWindow, app, ipcMain, powerMonitor, screen } = require("electron");
const path = require("node:path");
const { createHands } = require("./hands.cjs");
const { familiarLanguage, shown } = require("./final-step.cjs");
const { isPage, mainFrameUrl, onOrigin } = require("./trust.cjs");

const ASK_PAGE = path.join(__dirname, "work-ask.html");
const OUTLINE_PAGE = path.join(__dirname, "work-outline.html");
const BAR_PAGE = path.join(__dirname, "work-bar.html");
const BAR = { width: 900, height: 380 };
const ASK = { width: 660, height: 150 };
/** Starting counts as asked for by the person this soon after they clicked or pressed a key in Bubble AI. */
const CLICK_MS = 5000;
/** After Stop here, starting again is this app's own question for a while: any click in the page would do otherwise. */
const STOPPED_MS = 10 * 60_000;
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

/** The words of the call as the strip may show them: nothing else from the page gets through. */
function words(state) {
  const b = state?.bar ?? {}, a = state?.ask;
  const color = (c) => (typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? c : undefined);
  return {
    said: shown(b.said, 200), line: shown(b.line, 300), muted: b.muted === true, ready: b.ready === true, types: b.types === true, offline: b.offline === true, talking: b.talking === true,
    level: Number.isFinite(b.level) ? Math.max(0, Math.min(1, b.level)) : 0, color: color(b.look?.color), color2: color(b.look?.color2),
    ask: a && typeof a.id === "string" && a.id.length <= 100 ? { id: a.id, summary: shown(a.summary, 200), plain: a.plain === true, spoken: a.spoken === true } : null,
  };
}

module.exports = function workOnMac({ helper, mainWindow, origin, show, changed = () => {}, log = () => {}, askMs = ASK_MS, readMs = READ_MS }) {
  let bar = null;
  let ask = null;
  let outline = null;
  let outlineTimer = null;
  let lastState = null;
  let agentName = "";
  /** the app it worked in last, for the strip */
  let using = "";
  /** when the person last clicked or pressed a key in Bubble AI's window */
  let touchedAt = 0;
  /** when they last pressed Stop on the strip or in the menu bar */
  let stoppedAt = -Infinity;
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
  function askPerson({ agentName: agent, appName, ask: what, detail, start }) {
    question?.answer(null);
    return new Promise((resolve) => {
      const a = area();
      const win = (ask = new BrowserWindow({ ...FLOATING, ...(process.platform === "darwin" ? { type: "panel" } : {}), width: ASK.width, height: ASK.height, x: Math.round(a.x + (a.width - ASK.width) / 2), y: Math.round(a.y + a.height - ASK.height - 8), acceptFirstMouse: true, title: "Bubble AI", webPreferences: web() }));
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
      win.loadFile(ASK_PAGE, { query: { agent, ...(start ? { start: "1" } : { app: appName }), ...(what ? { what } : {}), ...(detail ? { detail } : {}) } }).catch((e) => { log(`work: ${e.message}`); done(null); });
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
    if (step && step.app !== using) { using = step.app; tellBar(); }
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

  /** Bubble AI's own addresses: an agent must not use Bubble AI itself through a browser. */
  const avoid = () => {
    try { const { hostname, host } = new URL(origin()); return [hostname === "localhost" || hostname === "127.0.0.1" ? host : hostname, "localhost:4747", "127.0.0.1:4747"]; } catch { return ["localhost:4747", "127.0.0.1:4747"]; }
  };
  const hands = createHands({ helper, askPerson, onStep, avoid, familiar: () => familiarLanguage(app?.getPreferredSystemLanguages?.()), log });

  // --- the strip ------------------------------------------------------------------------------
  const fromBar = (e) => !!bar && isPage(mainFrameUrl(e, bar) ?? "", BAR_PAGE);
  function tellBar() {
    if (bar && !bar.isDestroyed()) bar.webContents.send("work-bar:state", { ...words(lastState), name: agentName, using });
  }
  function openBar() {
    const a = area();
    const width = Math.min(BAR.width, a.width);
    bar = new BrowserWindow({ ...FLOATING, ...(process.platform === "darwin" ? { type: "panel" } : {}), width, height: BAR.height, x: Math.round(a.x + (a.width - width) / 2), y: a.y, acceptFirstMouse: true, title: "Bubble AI", webPreferences: web() });
    const win = bar;
    locked(win);
    everywhere(win, "floating");
    // only the strip itself takes clicks; its page says when the pointer is on it
    win.setIgnoreMouseEvents(true, { forward: true });
    win.once("ready-to-show", () => { if (!win.isDestroyed()) win.showInactive(); });
    win.webContents.on("render-process-gone", () => stop("The strip at the top closed, so the work on this Mac ended."));
    win.once("closed", () => { if (bar === win) stop(); });
    // no strip, no work: it must never go on unseen
    win.loadFile(BAR_PAGE).catch((e) => { log(`work: ${e.message}`); if (bar === win) stop("The strip at the top couldn't open, so nothing was started."); });
  }

  /** Over, for whatever reason: nothing more is done here, and Bubble AI's own window comes back. */
  function stop(why) {
    // a question left up is over too, the one about starting as well: whoever answers it later didn't see this
    question?.answer(null);
    const id = hands.current();
    if (id === null) return { apps: [] };
    const over = hands.stop();
    hideOutline();
    const b = bar;
    bar = null;
    lastState = null;
    using = "";
    gone(b);
    gone(outline);
    outline = null;
    if (hidMain) { hidMain = false; show(); }
    changed();
    mainWindow()?.webContents.send("work:over", { id, apps: over.apps, ...(why ? { why } : {}) });
    return over;
  }

  const fromHub = (e) => onOrigin(mainFrameUrl(e, mainWindow()) ?? "", origin());
  ipcMain.handle("work:status", (e) => (fromHub(e) && hands.available() ? hands.status() : null));
  ipcMain.handle("work:access", (e) => (fromHub(e) && hands.available() ? hands.requestAccess() : null));
  ipcMain.handle("work:start", async (e, o) => {
    const main = mainWindow();
    // someone has to be here: it starts right after a real click or key in Bubble AI's window, never by itself
    if (!fromHub(e) || !main || !main.isFocused() || Date.now() - touchedAt > CLICK_MS) return null;
    touchedAt = 0;
    stop();
    if (Date.now() - stoppedAt < STOPPED_MS) {
      const yes = await askPerson({ agentName: shown(o?.agentName, 40) || "your agent", start: true });
      if (yes !== true) return { declined: true };
      if (mainWindow() !== main || !fromHub(e)) return null;
      stoppedAt = -Infinity;
    }
    const work = hands.start({ agentName: o?.agentName });
    if (!work) return null;
    agentName = shown(o?.agentName, 40) || "Your agent";
    openBar();
    hidMain = true;
    main.hide();
    changed();
    return work;
  });
  ipcMain.handle("work:act", (e, id, request) => (fromHub(e) ? hands.act(id, request) : null));
  ipcMain.handle("work:stop", (e, id) => (fromHub(e) && id === hands.current() ? stop() : { apps: [] }));
  // the call lives in Bubble AI's window; the strip shows it and says what you pressed
  ipcMain.on("work:state", (e, state) => {
    if (!fromHub(e) || !state || typeof state !== "object") return;
    lastState = state;
    tellBar();
  });
  ipcMain.on("work-bar:ready", (e) => { if (fromBar(e)) tellBar(); });
  ipcMain.on("work-bar:ignore", (e, ignore) => { if (fromBar(e) && typeof ignore === "boolean") bar.setIgnoreMouseEvents(ignore, { forward: true }); });
  ipcMain.on("work-bar:command", (e, command) => {
    if (!fromBar(e) || !command || typeof command.type !== "string") return;
    // stopping doesn't wait for the page: this Mac is let go of first
    if (command.type === "stop" || command.type === "own") stoppedAt = Date.now();
    if (command.type === "stop" || command.type === "own") stop();
    if (command.type === "open") { hidMain = false; show(); }
    mainWindow()?.webContents.send("work:command", command);
  });

  return {
    available: hands.available,
    /** Hear the person's own clicks and keys in Bubble AI's window (they come from macOS, not from the page). */
    watch(win) {
      const touched = () => { touchedAt = Date.now(); };
      win.webContents.on("input-event", (_e, input) => { if (["mouseDown", "mouseUp", "rawKeyDown", "keyDown"].includes(input?.type)) touched(); });
      win.webContents.on("before-input-event", (_e, input) => { if (input?.type === "keyDown") touched(); });
    },
    /** For the menu bar icon: a Stop that is there whatever the windows show. */
    menu: () => (hands.current() === null ? [] : [{ label: `Stop ${agentName} on This Mac`, click: () => { stoppedAt = Date.now(); stop(); mainWindow()?.webContents.send("work:command", { type: "stop" }); } }, { type: "separator" }]),
    /** this Mac was locked, is going to sleep, or someone else is signing in: whoever is at it next didn't allow anything */
    ready() {
      powerMonitor?.on?.("lock-screen", () => stop("This Mac was locked, so the work on it ended."));
      powerMonitor?.on?.("suspend", () => stop("This Mac went to sleep, so the work on it ended."));
      powerMonitor?.on?.("user-did-resign-active", () => stop("Someone else signed in to this Mac, so the work on it ended."));
    },
    /** Bubble AI's page went away, or the app is quitting */
    stop,
  };
};
module.exports.rect = rect;
module.exports.words = words;
