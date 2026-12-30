// Bubble AI desktop: the workspace in its own window, plus what only an app on this computer can do:
// run a hub here, connect this computer as a device for agents (one click, no token to copy), and
// keep both going from the menu bar after the window closes.
const { app, BrowserWindow, Menu, Tray, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, nativeImage, nativeTheme, powerMonitor, screen, session, shell, Notification, systemPreferences } = require("electron");
const permissions = require("./permissions.cjs");
const fullAccess = require("./full-access.cjs");
const passwordReset = require("./password-reset.cjs");
const { desktopVersion } = require("./version.cjs");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
// It works from the Windows folder, wherever it was started. Not from its own: updating and removing it
// leave a helper running, which would keep that folder in use.
if (process.platform === "win32" && app.isPackaged) process.chdir(process.env.SystemRoot || "C:\\Windows");
// first: which Bubble this is. A beta sets its own folder and port for everything below
const { identity, RELEASE, BETA } = (() => { const id = require("./identity.cjs"); return { identity: id.start(), RELEASE: id.RELEASE, BETA: id.BETA }; })();
const migration = require("./migration.cjs").createMigration({ appData: app.getPath("appData") });
app.setName(identity.name);
// a beta has no older self to move over, and leaves the released app's folders alone
const migrated = identity.beta ? { userData: path.join(app.getPath("appData"), identity.name), actions: [] } : migration.prepare();
fs.mkdirSync(migrated.userData, { recursive: true });
app.setPath("userData", migrated.userData);
const engine = require("./engine.cjs");
const { GITHUB_URL } = require("./repo.cjs");
const { isPairingLink, registerProtocols } = require("./protocol.cjs");
const cloud = require("./cloud.cjs");
const doSignIn = require("./cloud-providers/do-sign-in.cjs");
const { hasBattery } = require("./machine.cjs");
const { reachableAddresses } = require("./addresses.cjs");
const { Discovery, JoinClient } = require("./join.cjs");
const { createRemoval, WORD: REMOVAL_WORD } = require("./removal.cjs");
const { onOrigin, isPage, mainFrameUrl, stayPut, PLAIN_WINDOW, isRemoteDesktopLink, openRemoteDesktop, isObsidianLink } = require("./trust.cjs");
const downloads = require("./downloads.cjs");
const commands = require("./commands.cjs");
const { createQuitSave } = require("./quit-save.cjs");
const { guardPages } = require("./page-permissions.cjs");
const { createListenBridge, helperPath, earFiles } = require("./listen.cjs");
const { handsPath } = require("./hands.cjs");
const { createDesktopSettings } = require("./desktop-settings.cjs");
const { createCompanion } = require("./companion.cjs");
const { createShortcuts, NAMES: SHORTCUT_NAMES } = require("./shortcuts.cjs");
const { createPrivacy } = require("./privacy.cjs");
const { createEyes, eyesPath } = require("./eyes.cjs");
const { createWake } = require("./wake.cjs");
const { soundPath } = require("./sound.cjs");
const { createTeach } = require("./teach.cjs");
const { createBrackets } = require("./teach-brackets.cjs");
const { createSeenWindow } = require("./seen-window.cjs");
const launcherMenu = require("./launcher-menu.cjs");
const { createChatWindows, handoffReplies, handoffPicks, routeChat, mergeRequests, plainId, boxId, watchTouches } = require("./chat-windows.cjs");
const { createPointAndChat } = require("./point-and-chat.cjs");
const { createComputerWindows } = require("./computer-windows.cjs");
const { createWindowShown } = require("./window-shown.cjs");
const { cleanPicks, typedText } = require("./point-picks.cjs");
const { createAskBubble, cleanAsked } = require("./ask-bubble.cjs");
const { windowBounds } = require("./window-bounds.cjs");

// links that hand off to another app on this computer: remote desktop apps, and Obsidian for the vault
const isExternalAppLink = (url) => isRemoteDesktopLink(url) || isObsidianLink(url);
const APP_FOR = { "rustdesk:": "RustDesk", "anydesk:": "AnyDesk", "teamviewer10:": "TeamViewer", "rdp:": process.platform === "linux" ? "Remmina" : "Microsoft's Windows App", "vnc:": "a VNC viewer", "obsidian:": "Obsidian" };
/** Open a link in the app it's for, and say so when this computer has none: the page can't tell. */
async function openInApp(url) {
  const to = isRemoteDesktopLink(url) ? openRemoteDesktop(url) : { link: url };
  try {
    if (!to.program) return await shell.openExternal(to.link);
    const { spawn } = require("node:child_process");
    await new Promise((done, failed) => spawn(to.program, to.args, { detached: true, stdio: "ignore" }).once("error", failed).once("spawn", done).unref());
  } catch {
    dialog.showMessageBox(win, { type: "info", message: "No app on this computer opens that", detail: `Install ${APP_FOR[new URL(url).protocol]} first, then try again.` });
  }
}

const PORT = Number(process.env.PORT || identity.port);
const LOCAL_HUB = `http://localhost:${PORT}`;
const CONFIG = path.join(app.getPath("userData"), "desktop.json");
const ICON = path.join(__dirname, "..", "build", "icon.png");
const SETUP_PAGE = path.join(__dirname, "setup.html");
/** This computer's own switches, in a window of the app's own: no server, sign-in or workspace role needed. */
const THIS_COMPUTER_PAGE = path.join(__dirname, "this-computer.html");
const joinClient = new JoinClient({ fetchImpl: (...args) => fetch(...args), name: () => deviceName(), platform: process.platform });
const discovery = new Discovery(() => {
  // Built apps carry production dependencies in Resources/wisp, outside app.asar.
  const bundled = engine.runtime(config.wispDir);
  return bundled.bundled
    ? require("node:module").createRequire(path.join(bundled.wispDir, "package.json"))("bonjour-service")
    : require("bonjour-service");
});
let joining = null;
let openOnboarding = false;

/** @type {{ autoUpdate?: boolean, mode?: "local" | "remote", hubUrl?: string, cloud?: { provider: "digitalocean" | "hetzner" | "vultr", id: number | string, name: string, ip: string, location: string, type: string }, cloudPending?: { server: { provider?: string, id: number | string, name: string, ip: string, location: string, type: string }, key: string, dismissed?: boolean }, wispDir?: string, device?: boolean, bounds?: Electron.Rectangle, buddyEnabled?: boolean, buddyOverFullscreen?: boolean, buddyAgents?: Record<string, string | null>, buddyPosition?: { x: number, y: number } }} */
let config = {};
try {
  config = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
} catch (err) {
  // there, but it can't be read: whether pictures of the screen may be sent isn't known, so they aren't
  if (err.code !== "ENOENT") config = { pictures: "words" };
}
const save = () => {
  fs.mkdirSync(path.dirname(CONFIG), { recursive: true });
  fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2), { mode: 0o600 });
};

/** @type {BrowserWindow | null} */
let win = null;
/** Whether the person just clicked or typed in the main window: what its page may only start from a real one. */
let mainTouched = () => false;
/** The main window while it's alive: null once it's gone (a page's window.close() destroys it). */
const mainWin = () => (win && !win.isDestroyed?.() ? win : null);
/** @type {Tray | null} */
let tray = null;
let quitting = false;
/** they asked to quit, and the page is saving or an update going in first: nothing that sees, hears or acts here begins now. It may still be called off (stayedOpen) */
let leaving = false;
/** ending what was on here would have brought the main window back, had the app not been quitting */
let owesWindow = false;
let pendingCloudOpen = false;
let resumeOnShow = false;
let hubOrigin = null; // the hub the window shows, once it's reachable
let hubBy = ""; // "app" | "service" | "already running" | "remote"
let deviceBy = ""; // "app" | "service"
let deviceError = "";
let deviceOnline = false;
let deviceSignedOut = false;
let deviceStatusTimer = null;
let deviceWaiting = false; // added as soon as someone signs in
const buddy = require("./buddy.cjs")({
  config, save, mainWindow: mainWin,
  refresh: () => {
    refresh();
    pointer.agentsChanged();
  },
  // a message on the bubble opens where it was said: a chat beside the bubble, anything else in the main window
  open: (route) => (routeChat(route) ? openChatWindow({ channelId: routeChat(route), route }, besideBubble()) : openRoute(route)),
  // a right-click on the bubble: the same launcher as the menu bar icon, over the bubble
  launcher: (w, done) => Menu.buildFromTemplate(launcherItems({ over: true })).popup({ window: w, callback: done }),
  chat: (_agentId, _rect, real) => bubbleClick(real),
  chatsInUse: () => chatWindows.inUse(),
  dropped: (agentId, files) => openChatWindow({ agentId, files }, besideBubble()),
});
// small single-chat windows: popped out of the main window, or opened from the launcher
const chatWindows = createChatWindows({
  BrowserWindow, screen, ipcMain,
  preload: path.join(__dirname, "preload.cjs"), icon: ICON, platform: process.platform,
  config, save,
  origin: () => hubOrigin,
  fromMain: (e) => fromHub(e),
  // Expand: the same chat in the main window, at the same place in it (a thread, a message)
  openInMain: ({ channelId, route, replies, handed }) => openInMain({ channelId, route, replies, handed }),
  boxClosed: (win) => pointer.boxClosed(win),
  openRoute: (route) => openRoute(route),
  call: (channelId) => talk({ channelId }),
  moved: () => buddy.chatsMoved(),
  quitting: () => quitting,
  openExternal: (url) => shell.openExternal(url),
  background: () => (nativeTheme?.shouldUseDarkColors ? "#191919" : "#ffffff"),
});
// an agent's computer in a small window above other apps, opened from the app, a small chat or the bubble's menu
const computerWindows = createComputerWindows({
  BrowserWindow, screen, ipcMain,
  preload: path.join(__dirname, "preload.cjs"), icon: ICON, platform: process.platform,
  config, save,
  origin: () => hubOrigin,
  // only right after a real click or key in the window that asks: the main window's page, or a small chat's
  clear: () => buddy.rect(),
  touched: (e) => (chatWindows.windowOf(e) ? chatWindows.touched(e) : fromHub(e) && mainTouched()),
  openRoute: (route) => openRoute(route),
  // what was pointed at in it goes to that agent's small chat beside it, as other picks do
  ask: ({ agentId, picks, text }, near) =>
    !!hubOrigin && !removing && !!chatWindows.open(launchRequest({ agentId: agentId ?? bubbleAgent(), picks, text }), { near, level: "bottom", pin: true }),
  openExternal: (url) => shell.openExternal(url),
  background: () => (nativeTheme?.shouldUseDarkColors ? "#1f1f1f" : "#ffffff"),
});
// whether each of them can be seen, for its page: the main window's can't tell that it's closed to the menu bar
createWindowShown({ ipcMain, powerMonitor, windowOf: (e) => (fromHub(e) ? mainWin() : (chatWindows.windowOf(e) ?? computerWindows.windowOf(e))) });
// what's going on here, for the bubble and the small chats. The modules that see, act or record say so
// through companion.setSignal; the call is what the main window's page reports
const companion = createCompanion({
  send: (signal) => {
    buddy.signal(signal);
    chatWindows.broadcast("companion:signal", signal);
    computerWindows.broadcast("companion:signal", signal);
  },
});

const logDir = app.getPath("logs");
const updater = require("./updater.cjs").createUpdater({
  app,
  shell,
  notify: (title, body) => notify(title, body),
  refresh: () => refresh(),
  log: (line) => fs.appendFile(path.join(logDir, "updates.log"), `${new Date().toISOString()} ${line}\n`, () => {}),
  enabled: () => config.autoUpdate !== false,
  stayed: () => stayedOpen(),
  byHand: ({ version, page }) => {
    const ask = { type: "warning", message: `${identity.name} couldn't install ${version} by itself`, detail: "Windows didn't start its installer. Download it, then open it: it goes over this one, and nothing you have here is lost.", buttons: ["Open the Download Page", "Not Now"], defaultId: 0, cancelId: 1 };
    void (mainWin() ? dialog.showMessageBox(win, ask) : dialog.showMessageBox(ask)).then(({ response }) => { if (response === 0 && /^https:\/\//.test(page)) void shell.openExternal(page); });
  },
});
const hub = new engine.Child("hub", logDir, () => refresh());
const device = new engine.Child("device", logDir, () => {
  deviceOnline = false;
  if (device.state === "rejected") deviceRejected();
  if (device.state === "forgotten") deviceForgotten();
  if (device.state === "replaced") void deviceReplaced();
  refresh();
});

if (!app.requestSingleInstanceLock()) app.quit();
let startupComplete = false;
let pendingPairing = process.argv?.some(isPairingLink) || false;
function openPairing(input) {
  if (!isPairingLink(input)) return false;
  pendingPairing = true;
  if (startupComplete) showPairing();
  return true;
}
function showPairing() {
  pendingPairing = false;
  showWindow();
  // Pairing is completed on a phone; bring the desktop's pairing instructions into view.
  if (hubOrigin) openHub(hubOrigin, "#/settings/mobile");
}
app.on("second-instance", (_event, argv = []) => {
  if (!argv.some(openPairing) && startupComplete) showWindow();
});
// any other wisp:// link still brings Bubble AI to the front instead of doing nothing
app.on("open-url", (event, url) => { event.preventDefault(); if (!openPairing(url) && startupComplete) showWindow(); });
registerProtocols(app, { schemes: identity.links });

app.setAboutPanelOptions?.({ applicationName: identity.name, copyright: "Apache-2.0", website: GITHUB_URL });

// ---------------------------------------------------------------- window

/**
 * No grey title bar: on a Mac the traffic lights sit inside the sidebar (the page leaves room for
 * them and makes its top strip draggable); on Windows the window buttons float over the page's
 * top-right corner, coloured to match it, in a strip the page leaves free along its top (Windows'
 * usual 32px title bar), so nothing in the page sits under them. Linux keeps its own frame, since
 * window managers there draw very different ones.
 * x 11 centres the Mac buttons (60px wide) over the sidebar's 82px strip (web sidebarWidth.ts).
 */
const TITLE_BAR =
  process.platform === "darwin" ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 11, y: 32 } }
  : process.platform === "win32" ? { titleBarStyle: "hidden", titleBarOverlay: { color: "#ffffff", symbolColor: "#1b1a22", height: 32 } }
  : {};

// the page tells us its colours so the Windows buttons blend in, light or dark
ipcMain.on("titlebar:colors", (e, bg, fg) => {
  if (process.platform !== "win32" || !mainWin() || e.sender !== win.webContents) return;
  if (typeof bg !== "string" || typeof fg !== "string" || !/^#[0-9a-f]{6}$/i.test(bg) || !/^#[0-9a-f]{6}$/i.test(fg)) return;
  try { win.setTitleBarOverlay({ color: bg, symbolColor: fg }); } catch {}
});

// Calls listen on this Mac through the bubble-listen helper, when this build has it.
const listen = createListenBridge({
  helper: helperPath({ platform: process.platform, packaged: !!app.isPackaged }),
  ear: () => earFiles({ packaged: !!app.isPackaged }),
  send: (event) => mainWin()?.webContents.send("listen:event", event),
  log: (line) => fs.appendFile(path.join(logDir, "listen.log"), `${new Date().toISOString()} ${line}\n`, () => {}),
});

/** Where the window was, unless that's on a screen that's gone: then its size alone, and it opens in the middle. */
function savedBounds() {
  const b = config.bounds;
  if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) return b && { width: b.width, height: b.height };
  const area = screen.getDisplayMatching(b).workArea;
  // enough of its top edge to see it and take hold of it
  const across = Math.min(b.x + b.width, area.x + area.width) - Math.max(b.x, area.x);
  const reachable = across >= 100 && b.y >= area.y - 20 && b.y <= area.y + area.height - 40;
  return reachable ? b : { width: b.width, height: b.height };
}

function createWindow() {
  const b = savedBounds();
  const w = (win = new BrowserWindow({
    width: b?.width ?? 1280,
    height: b?.height ?? 820,
    x: b?.x,
    y: b?.y,
    minWidth: 880, // narrower and the web app switches to its phone layout (767px)
    minHeight: 520,
    title: identity.name,
    icon: ICON,
    show: false,
    backgroundColor: "#ffffff",
    ...TITLE_BAR,
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, spellcheck: true, backgroundThrottling: false, additionalArguments: [...(listen.available() ? ["--bubble-listen"] : []), ...(work.available() ? ["--bubble-hands"] : [])] }, // so notifications keep coming while the window is hidden
  }));
  work.watch(win);
  mainTouched = watchTouches(w.webContents);
  win.once("ready-to-show", () => win?.show());
  // a page that never gets there (a server that takes the call and says nothing) still leaves a window to see
  let shown = false;
  w.once("show", () => { shown = true; });
  setTimeout(() => { if (!shown && win === w && !w.isDestroyed() && !quitting && !removing) w.show(); }, 10_000);
  // a new page (a reload, another server) starts over; in-page and hash changes don't
  w.webContents.on("did-navigate", () => { if (win === w) { workspaceState = null; olderServer = false; } });
  const remember = () => {
    if (!win || win.isMinimized() || win.isFullScreen()) return;
    config.bounds = win.getNormalBounds();
    save();
  };
  win.on("resize", remember);
  win.on("move", remember);
  // the page calls itself Bubble AI; a beta's window says which one it is
  if (identity.beta) win.on("page-title-updated", (e, title) => {
    e.preventDefault();
    win.setTitle(title.replaceAll("Bubble AI", identity.name));
  });
  // closing the window keeps Bubble AI (and its hub and device) running from the menu bar
  win.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    // a call or sharing that began elsewhere (the bubble, a small chat, the bar) goes on without this window:
    // they still offer Stop. A call that was in it doesn't go on listening once it's closed
    const elsewhere = quietCall || work.sharing();
    if (!elsewhere) listen.stopAll("The window was closed, so the call stopped listening.");
    // a task being recorded has its own bar too
    if (!elsewhere && !teach.on()) work.stop();
    if (pendingCloudOpen) {
      keepPendingCloud();
      resumeOnShow = true;
    }
    win?.hide();
    if (process.platform === "darwin") app.dock?.hide();
  });
  // A page's window.close() destroys the window without a "close" to stop: forget it at once (so the
  // device check and menus never touch a destroyed window) and open Bubble AI again in a new one.
  const gone = () => {
    if (win !== w) return;
    listen.stopAll();
    work.stop();
    companion.setCall(null);
    win = null;
    if (quitting || removing) return;
    setTimeout(() => { if (!win && !quitting && !removing) showWindow(); }, 0);
  };
  w.webContents.once("destroyed", gone);
  w.once("closed", gone);
  win.webContents.setWindowOpenHandler(({ url }) => {
    // about:blank: setup opens a window first (browsers only allow that right on the click), then points it at a computer's screen
    if (onOrigin(url, hubOrigin) || url === "about:blank") return { action: "allow", overrideBrowserWindowOptions: PLAIN_WINDOW };
    // a device page's Open for RustDesk, AnyDesk and the like opens that app on this computer
    if (isExternalAppLink(url)) void openInApp(url);
    else if (/^https?:|^mailto:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  // a window Bubble AI opened only ever shows Bubble AI; anything else goes to the browser
  stayPut(win.webContents);
  win.webContents.on("did-create-window", (child) => {
    stayPut(child.webContents);
    mayLeave(child);
    child.webContents.on("will-navigate", (e, url) => {
      if (onOrigin(url, hubOrigin)) return;
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    });
    child.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) shell.openExternal(url);
      return { action: "deny" };
    });
  });
  mayLeave(w);
  // a reload, another page or a crashed page ends its call's listening (a hash change doesn't)
  win.webContents.on("did-start-navigation", (details, _url, isInPlace, isMainFrame) => {
    if ((details.isMainFrame ?? isMainFrame) && !(details.isSameDocument ?? isInPlace)) { listen.stopAll(); work.stop(); companion.setCall(null); holding.delete(w.webContents); }
  });
  win.webContents.on("render-process-gone", () => { listen.stopAll(); work.stop(); companion.setCall(null); });
  win.webContents.on("will-navigate", (e, url) => {
    if (isPage(url, SETUP_PAGE) || onOrigin(url, hubOrigin)) return;
    e.preventDefault();
    if (isExternalAppLink(url)) void openInApp(url);
    else if (/^https?:/.test(url)) shell.openExternal(url);
  });
  // a link no browser can read leaves an empty page, and a reload loads that one again: back to where they were
  win.webContents.on("did-navigate", (_e, url) => {
    if (!hubOrigin || !/^about:blank/.test(url)) return;
    const { navigationHistory } = w.webContents;
    if (navigationHistory.canGoBack()) navigationHistory.goBack();
    else w.loadURL(hubOrigin + "/");
  });
  win.webContents.on("did-fail-load", (_e, code, desc, url) => {
    if (code === -3 || removing || !onOrigin(url, hubOrigin)) return; // -3: aborted by a navigation
    showSetup({ step: "unreachable", hubUrl: hubOrigin, error: desc });
  });
}

/**
 * A page that would lose something asks to stay (a recording not sent yet, a note being written), which
 * Electron answers by silently doing nothing, and by calling a quit off: ask, except when Bubble AI is quitting,
 * when it's too late to.
 */
function mayLeave(w) {
  w.webContents.on("will-prevent-unload", (e) => {
    const stay = !quitting && !removing && dialog.showMessageBoxSync(w, { type: "question", message: "Leave this page?", detail: "Something on it hasn’t been sent or saved yet.", buttons: ["Stay", "Leave"], defaultId: 0, cancelId: 0 }) !== 1;
    if (!stay) e.preventDefault();
  });
}

/** Make the main window if there's none (or the old one was destroyed); true when it's new and empty. */
function ensureWindow() {
  if (mainWin()) return false;
  createWindow();
  return true;
}

function showWindow() {
  if (removing) return removeWin?.focus();
  const fresh = ensureWindow();
  if (resumeOnShow) { resumeOnShow = false; connect(); }
  else if (fresh) hubOrigin ? win.loadURL(hubOrigin + "/") : connect();
  if (process.platform === "darwin") app.dock?.show();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/**
 * Whether the workspace page has someone signed in: null until it says, so only a page that said
 * "no" sends Settings to the app's own This computer window on that count.
 */
let signedIn = null;
/**
 * How the main window's workspace page is doing: "loading", "ready" or "failed" (its first load,
 * which is what the "couldn't reach the hub" screen shows). null until it says: a new page, or an
 * older hub's page, which never says.
 */
let workspaceState = null;
/**
 * The server is from before 0.1.24, whose page knows no small chats, launches or picks: a small window would show the
 * whole app squeezed in, without a Close. True only once that page is up ("buddy:agents" below): one still loading,
 * or out of reach, says nothing, and everything goes on as with a newer server.
 */
let olderServer = false;
/** Said instead of opening what an older server's page can't do. */
const updateFirst = (what) => notify("Update your Bubble AI server first", `${what} works after that. If you just updated it, reload Bubble AI.`);

/**
 * Settings, from the launcher or the app menu: the workspace's own only when its page said it is
 * ready. That report is also the page saying it has this computer's switches (Settings › Devices
 * and About): only pages that have them send it, so an older hub's page, whose Settings lacks them,
 * never does. Otherwise (no server, the server unreachable and the window showing setup, nobody
 * signed in, a workspace still loading or failed, or an older hub) the app's own This computer
 * window, so the switches that left the menu bar icon are never out of reach.
 */
function openSettings() {
  const w = mainWin();
  const onHub = !!hubOrigin && (!w || onOrigin(w.webContents.getURL(), hubOrigin));
  if (onHub && signedIn !== false && workspaceState === "ready") return openRoute("#/settings");
  showThisComputer();
}

let thisComputerWin = null;
function showThisComputer() {
  if (thisComputerWin && !thisComputerWin.isDestroyed()) {
    thisComputerWin.show();
    return thisComputerWin.focus();
  }
  const w = (thisComputerWin = new BrowserWindow({
    width: 460,
    height: 640,
    minWidth: 380,
    minHeight: 420,
    title: "This Computer",
    icon: ICON,
    show: false,
    fullscreenable: false,
    backgroundColor: nativeTheme?.shouldUseDarkColors ? "#191919" : "#ffffff",
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, spellcheck: false },
  }));
  w.setMenuBarVisibility?.(false);
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.on("will-navigate", (e) => e.preventDefault());
  w.once("ready-to-show", () => !w.isDestroyed() && w.show());
  w.on("closed", () => {
    if (thisComputerWin === w) thisComputerWin = null;
  });
  if (process.platform === "darwin") app.dock?.show();
  w.loadFile(THIS_COMPUTER_PAGE);
}

/** Show Bubble AI at one of its addresses ("#/settings"), loading the hub first if the window shows something else. */
function openRoute(route) {
  if (!hubOrigin) return showWindow();
  showWindow();
  if (onOrigin(win.webContents.getURL(), hubOrigin)) win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(route)}`);
  else win.loadURL(`${hubOrigin}/${route}`);
}

function showSetup(state = {}) {
  discovery.cancel();
  joinClient.cancel();
  resumeOnShow = false;
  pendingCloudOpen = false;
  ensureWindow();
  win.loadFile(SETUP_PAGE, { query: { state: JSON.stringify(state) } });
  showWindow();
}

// "Create or Join Another Server": the running server stays until a choice is made, so there's a way back
let switchingFrom = null;
function showAnotherServer() {
  switchingFrom = hubOrigin;
  showSetup(hubOrigin ? { canReturn: true } : {});
}
function returnToServer() {
  const origin = switchingFrom;
  switchingFrom = null;
  if (origin) openHub(origin);
  showWindow();
}

function showPendingCloud() {
  if (!config.cloudPending) return;
  showSetup({ step: "cloud", server: config.cloudPending.server });
  pendingCloudOpen = true;
}

function keepPendingCloud() {
  if (config.cloudPending) {
    config.cloudPending.dismissed = true;
    save();
  }
  pendingCloudOpen = false;
  refresh();
}

function openHub(url, route = "") {
  switchingFrom = null;
  pendingCloudOpen = false;
  const next = new URL(url).origin;
  // another server's chats don't belong in this one's windows
  if (hubOrigin && hubOrigin !== next) {
    teach.quit();
    chatWindows.closeAll();
    computerWindows.closeAll();
    signedIn = null;
    workspaceState = null;
  }
  hubOrigin = next;
  // Bubble AI's own pages are never read, and their address just changed
  void eyes.setRules(eyesRules);
  buddy.connect(hubOrigin);
  wake.check();
  ensureWindow();
  const target = hubOrigin + "/" + route;
  // leaving the setup page: its card fades out first (the page waits out its own fade), so the app
  // arrives on a clean page instead of a cut
  const w = win;
  if (w.webContents.getURL().startsWith("file:"))
    Promise.resolve(
      w.webContents.executeJavaScript(
        `document.documentElement.style.transition = "opacity .28s ease"; document.documentElement.style.opacity = "0"; new Promise((r) => setTimeout(r, 300))`,
      ),
    )
      .catch(() => {})
      .then(() => mainWin() === w && w.loadURL(target));
  else w.loadURL(target);
  if (pendingPairing && startupComplete) showPairing();
  refresh();
}

// ---------------------------------------------------------------- hub

async function waitFor(url, ms) {
  const started = Date.now();
  const until = started + ms;
  while (Date.now() < until) {
    if (await engine.hubUp(url)) return true;
    if (hub.state === "error") return false;
    // a server usually answers within a couple of seconds: look often at first, so the window opens as soon as it does
    await new Promise((r) => setTimeout(r, Date.now() - started < 10_000 ? 100 : 700));
  }
  return false;
}

/** Find this computer's server, or start it. Says what went wrong, if anything. */
async function startLocalHub(onStarting = () => {}) {
  if (await engine.hubUp(LOCAL_HUB)) {
    hubBy = (await engine.serviceRunning("hub")) ? "service" : hub.running() ? "app" : "already running";
    return {};
  }
  const found = needs();
  if (found.problem) return { problem: found.problem };
  onStarting();
  hub.start(found.node, found.wispDir, ["hub", "start"], { ...found.env, PORT: String(PORT) });
  hubBy = "app";
  if (await waitFor(LOCAL_HUB, 90_000)) return {};
  // say what happened, not the page's title again
  const problem = hub.state === "error" ? "It stopped while starting." : "It didn't answer within 90 seconds.";
  hub.stop();
  return { problem, log: hub.tail() };
}

/** Find or start the hub for the saved choice, then show it. Whatever goes wrong before that is said on the setup page. */
async function connect(restartDevice = false) {
  let opened;
  try {
    opened = await openSaved();
  } catch (err) {
    desktopLog(`couldn't open the server: ${err.stack ?? err}`);
    return showSetup(config.mode === "remote" ? { step: "unreachable", hubUrl: config.hubUrl, error: err.message } : { step: "create", problem: err.message });
  }
  if (opened === "remote") return restartDevice ? startDevice({ confirmed: true }) : startDeviceIfWanted();
  if (opened === "local") startDeviceIfWanted();
}

/** Which kind of hub it opened; nothing when the setup page is up instead. */
async function openSaved() {
  if (config.mode === "remote" && config.hubUrl) {
    hubBy = "remote";
    if (!(await engine.hubUp(config.hubUrl))) return void showSetup({ step: "unreachable", hubUrl: config.hubUrl });
    openHub(config.hubUrl);
    return "remote";
  }
  if (config.mode !== "local") return void showSetup();

  const started = await startLocalHub(() => showSetup({ step: "starting" }));
  if (started.problem) return void showSetup({ step: "create", ...started });
  // a new Bubble AI here: its setup link, so making the first account doesn't ask for the code
  const setupCode = engine.localSetupCode(config.wispDir);
  openHub(LOCAL_HUB, setupCode ? `#/setup/${setupCode}` : openOnboarding ? "#/welcome/intro" : "");
  openOnboarding = false;
  return "local";
}

/** How to run Bubble AI here: the app's own copy, or from source a Bubble AI folder and Node 22+. */
function needs() {
  const found = engine.runtime(config.wispDir);
  if (!found.problem && !found.bundled && config.wispDir !== found.wispDir) {
    config.wispDir = found.wispDir; // so a copy of the app elsewhere (or a moved one) finds it again
    save();
  }
  return found;
}

// ---------------------------------------------------------------- this computer as a device

/** The session token the web app keeps, so the app can add this device for the person signed in. */
async function sessionToken() {
  const w = mainWin();
  if (!w || !onOrigin(w.webContents.getURL(), hubOrigin)) return null;
  try {
    return await w.webContents.executeJavaScript('localStorage.getItem("wisp.token")', true);
  } catch {
    return null;
  }
}

/**
 * Make this computer a device of the Bubble AI in the window, if the person chose that. A device
 * already set up for this hub just starts; otherwise it's added for whoever signs in, as soon as
 * they do (a hub's first account is made in the window, after the app has opened it).
 */
async function startDeviceIfWanted() {
  if (!config.device || !hubOrigin) return;
  const cfg = engine.readNodeConfig();
  if (cfg.hub && cfg.token && sameOrigin(cfg.hub, hubOrigin)) return startDevice({ quiet: true });
  // on this server before: the same computer again, without anybody signing in
  const origin = hubOrigin;
  const back = await engine.restoreSignIn(origin, { still: () => hubOrigin === origin }).catch(() => null);
  if (!config.device || hubOrigin !== origin) return;
  if (back) return startDevice({ quiet: true, restored: true });
  waitForSignIn();
}

let signInTimer = null;
function waitForSignIn() {
  clearInterval(signInTimer);
  const origin = hubOrigin;
  deviceError = "";
  deviceWaiting = true;
  refresh();
  signInTimer = setInterval(async () => {
    if (!config.device || hubOrigin !== origin || device.running() || deviceBy) return stopWaiting();
    if (!(await sessionToken())) return;
    stopWaiting();
    startDevice({ confirmed: true });
  }, 1500);
}
function stopWaiting() {
  clearInterval(signInTimer);
  signInTimer = null;
  deviceWaiting = false;
  refresh();
}

async function startDevice({ quiet = false, confirmed = false, claim = null, restored = false } = {}) {
  deviceError = "";
  if (!hubOrigin) return;
  const service = await engine.serviceRunning("node");
  // a device card in Bubble AI that never connected: this computer becomes that device
  if (claim?.token) {
    if (device.running()) await stopAndWait();
    engine.writeNodeConfig({ hub: hubOrigin, token: claim.token, nodeId: claim.nodeId, name: claim.name || deviceName() });
    deviceBy = "";
  }
  let cfg = engine.readNodeConfig();
  let sameHub = cfg.hub && cfg.token && sameOrigin(cfg.hub, hubOrigin);
  // forgotten in Bubble AI since it was last connected: its old token never works again, so add it as a new device
  if (sameHub && !claim && !quiet && (await engine.tokenRejected(hubOrigin, cfg.token))) {
    if (device.running()) await stopAndWait();
    // kept: another server answering at this address turns it down too
    cfg = engine.writeNodeConfig({ token: undefined, nodeId: undefined }, { keep: true });
    sameHub = false;
  }
  // a service already running for this server is left alone; a sign-in just brought back needs it restarted
  if (service && sameHub && !claim && quiet && !restored) {
    deviceBy = "service";
    config.device = true;
    save();
    return refresh();
  }
  const found = needs();
  if (!service && found.problem) return fail(found.problem);

  if (cfg.hub && cfg.token && !sameHub && !confirmed) {
    const { response } = await askInDialog(win, {
      type: "question",
      buttons: ["Connect to this Bubble AI", "Cancel"],
      // the page can bring this up while its person is typing: a Return must not be the yes
      defaultId: 1,
      cancelId: 1,
      message: "This computer is a device of another Bubble AI",
      detail: `It's set up for ${cfg.hub}. Connecting it to ${hubOrigin} instead disconnects it from there.`,
    });
    if (response !== 0) return;
  }
  if (!sameHub) {
    const origin = hubOrigin;
    try {
      // for whoever is signed in: a computer of the workspace they're in, not of another one on that server
      const signedIn = await sessionToken();
      const among = async () => {
        const nodes = await hubGet(signedIn, "/api/nodes");
        if (!Array.isArray(nodes)) throw new Error("it didn't answer");
        return nodes.map((n) => n.id);
      };
      const back = await engine.restoreSignIn(origin, { ...(signedIn ? { among } : {}), still: () => hubOrigin === origin });
      if (back) [cfg, sameHub, restored] = [back, true, true];
    } catch (err) {
      return fail(`Couldn't reach the hub: ${err.message}`);
    }
    if (hubOrigin !== origin) return;
  }
  // the app's own may still be running on the sign-in of the server left behind
  if (restored && !service && device.running()) await stopAndWait();
  if (!sameHub) {
    const token = await sessionToken();
    if (!token) return fail("Sign in to Bubble AI first, then connect this computer.");
    try {
      const res = await fetch(new URL("/api/nodes", hubOrigin), {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: deviceName() }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = await res.json().catch((err) => { if (err.name === "TimeoutError" || err.name === "AbortError") throw err; return {}; });
      if (!res.ok) return fail(body.error || `The hub said ${res.status}`);
      cfg = engine.writeNodeConfig({ hub: hubOrigin, token: body.token, nodeId: body.node?.id, name: deviceName() });
    } catch (err) {
      return fail(err.name === "TimeoutError" || err.name === "AbortError" ? "The hub request timed out. Try connecting again." : `Couldn't reach the hub: ${err.message}`);
    }
  }
  // allowed already on a Mac, or said yes to the question on Windows and Linux: agents can use its screen from the start.
  // Not awaited: after a hidden launch at login nobody may see the question for a while, and the device
  // must come online meanwhile (it picks up the answer from node.json).
  void askDeviceConsent().then(screenOnByDefault);
  config.device = true;
  save();
  if (service) {
    // `bubble-ai service install node` runs the device here: point it at this hub instead
    if (!(await engine.restartService("node"))) {
      deviceBy = "";
      deviceOnline = false;
      return fail("The device service couldn't restart. Try connecting again.");
    }
    deviceBy = "service";
    refresh();
    if (!quiet) notify(`${deviceName()} is a device now`, "Agents can run here. Choose what it does for them in Bubble AI → Devices.");
    return;
  }
  deviceBy = "app";
  const origin = hubOrigin;
  // one an older run or a terminal left going would fight this one for the hub, or keep a server it left
  await stopOtherDevices();
  if (!config.device || hubOrigin !== origin || deviceBy !== "app") return refresh();
  launchDevice(found);
  if (!quiet) notify(`${deviceName()} is a device now`, "Agents can run here. Choose what it does for them in Bubble AI → Devices.");

  function fail(msg) {
    deviceError = msg;
    refresh();
    if (!quiet) dialog.showMessageBox(win, { type: "warning", message: "Couldn't connect this computer", detail: msg });
  }
}

/** Run this computer's device from the app; it exits with its own code when turned down or replaced, so the app can act. */
function launchDevice(found) {
  // a beta names its folder on the command line: on Windows that is all the released app can tell its own device by (deviceProcesses)
  device.start(found.node, found.wispDir, ["node", "start", ...(identity.beta ? ["--dir", process.env.BUBBLE_NODE_DIR] : [])], { ...found.env, BUBBLE_EXIT_IF_REJECTED: "1", BUBBLE_EXIT_IF_REPLACED: "1" });
}

/** Stop every other `bubble-ai node start` running this computer's device (never the app's own, nor the service). */
async function stopOtherDevices() {
  const others = await engine.otherDevices({ exclude: [device.proc?.pid] }).catch(() => []);
  if (others.length) await engine.stopProcesses(others, { log: device.log });
  return others.length;
}

let tookBackAt = 0;
/**
 * Another `bubble-ai node start` with this computer's device token kept taking the app's place on
 * the hub (one left over from before a re-join, or started in a terminal), and the app's own gave
 * up. Stop that one and run the app's own again, so Quit, Disconnect and the screen switches act on
 * the device that's really connected. Once a minute at most: if it keeps happening, or the other one
 * isn't on this computer, say so instead of fighting it.
 */
async function deviceReplaced() {
  device.state = "stopped";
  const origin = hubOrigin;
  if (!config.device || !origin || deviceBy !== "app") return refresh();
  const again = Date.now() - tookBackAt < 60_000;
  const stopped = again ? 0 : await stopOtherDevices();
  if (!config.device || hubOrigin !== origin || deviceBy !== "app" || device.running()) return refresh();
  if (!stopped) {
    deviceError = again ? "another copy of Bubble AI keeps connecting in its place" : "another copy of Bubble AI is connected in its place";
    return refresh();
  }
  tookBackAt = Date.now();
  const found = needs();
  if (found.problem) {
    deviceError = found.problem;
    return refresh();
  }
  launchDevice(found);
  refresh();
}

/** Someone forgot this computer in Bubble AI: it stays out until it's added again (Add there, or Settings here). */
function deviceForgotten() {
  device.state = "stopped";
  engine.writeNodeConfig({ token: undefined, nodeId: undefined });
  stopDevice();
}

let rejectedAt = 0;
/**
 * The hub turned this computer's device token down (it's from an old setup, or another server answered
 * at that address): use the one kept for this server, or add this computer again for whoever is signed
 * in, instead of staying dead.
 */
function deviceRejected() {
  device.state = "stopped";
  deviceBy = "";
  engine.writeNodeConfig({ token: undefined }, { keep: true });
  // once a minute at most, so one that's turned down however often it comes back can't loop
  const again = Date.now() - rejectedAt < 60_000;
  rejectedAt = Date.now();
  if (!config.device || !hubOrigin) return;
  if (again) waitForSignIn();
  else void startDeviceIfWanted();
}

async function readDeviceStatus() {
  const origin = hubOrigin;
  const cfg = engine.readNodeConfig();
  const active = () => config.device && !deviceError && (deviceBy === "service" || device.running() || deviceHere(engine.readNodeConfig()));
  const session = await sessionToken();
  const online = !!(active() && cfg.token && origin && sameOrigin(cfg.hub, origin) && (session
    ? await engine.deviceConnected(origin, cfg, session)
    // signed out: only the app's own device log (or the service's) says, so only while that process runs
    : (deviceBy === "service" ? await engine.serviceRunning("node") : device.running()) && engine.deviceLogConnected(origin, deviceBy === "service" ? undefined : device.log)));
  // a service keeps running after its device was forgotten, but only a new token brings it back: offer Connect again
  const dead = !online && deviceBy === "service" && !!cfg.token && !!origin && sameOrigin(cfg.hub, origin) && (await engine.tokenRejected(origin, cfg.token));
  // A server switch or disconnect during the request invalidates its result.
  if (hubOrigin !== origin || engine.readNodeConfig().token !== cfg.token) return false;
  if (dead) deviceBy = "";
  deviceOnline = !!(active() && online);
  deviceSignedOut = !session;
  refresh();
  return deviceOnline;
}

function stopDevice() {
  deviceOnline = false;
  stopWaiting();
  config.device = false;
  save();
  device.stop();
  deviceBy = "";
  refresh();
}

async function stopAndWait() {
  device.stop();
  for (let i = 0; i < 50 && device.running(); i++) await new Promise((r) => setTimeout(r, 200));
}

/** "Alex's MacBook Air" on a Mac; elsewhere the host name without its network domain. */
function deviceName() {
  if (process.platform === "darwin") {
    try {
      const name = require("node:child_process").execFileSync("scutil", ["--get", "ComputerName"], { encoding: "utf8", timeout: 3000 }).trim();
      if (name) return name;
    } catch {}
  }
  return (os.hostname() || "This computer").split(".")[0];
}
const sameOrigin = (a, b) => engine.sameOrigin(a, b);

/**
 * This computer is a device of the Bubble AI in the window: chosen here, with a token for it in
 * node.json. Whichever process runs it (the app's, the service, one left from earlier) reads the
 * screen and pause switches from there every second, so they work for all of them.
 */
const deviceHere = (n) => !!(config.device && n.token && hubOrigin && sameOrigin(n.hub, hubOrigin));

/** Pausing and the yes to commands live in node.json, which a running device picks up on its own. */
function setDeviceFlag(key, on) {
  if (key !== "paused" && key !== "ownCommands") return;
  engine.writeNodeConfig({ [key]: on });
  // an agent on their screen or in their apps is one on this computer too, wherever it runs: only the bar carries it on
  if (key === "paused" && on) work.pause("Agents are paused on this computer");
  refresh();
}

/**
 * One of macOS's own dialogs, for a yes that gives agents or a page more here. An agent's marks lie above such
 * a dialog, and could draw on its words: they're out of sight while it's up, as with the app's own question window.
 */
async function askInDialog(...args) {
  const done = work.asking();
  try {
    return await dialog.showMessageBox(...args);
  } finally {
    done();
  }
}

let accessAsking = false;

/**
 * Full access (any file, any command) for the agents set to it: a yes to the app's own question here,
 * never from the page. The device picks it up from node.json, and stops what used it when it's off.
 */
async function setFullAccess(on) {
  // off is kept as someone's choice, which a start with --allow-full-access doesn't undo; and it's off for everyone,
  // so what single agents were given goes too
  const save = () => (engine.writeNodeConfig(on ? { allowFullAccess: true, fullAccessOff: undefined } : { allowFullAccess: false, fullAccessOff: true, fullAccess: undefined }), refresh());
  if (!on) return save();
  if (accessAsking) return;
  accessAsking = true;
  // the menu ticked itself already: show what is so until there's an answer
  refresh();
  try {
    const { response } = await askInDialog({ type: "warning", ...permissions.fullAccessPrompt() });
    if (response === 0) save();
  } finally {
    accessAsking = false;
    refresh();
  }
}

/** @type {Promise<boolean> | null} */
let commandsAsking = null;

/**
 * Commands its owner starts in Bubble AI (an AI app's own setup screen, their own command apps, checks): a yes to the
 * app's own question here. A page may ask for the question (a setup screen it couldn't open), never answer it.
 */
function setOwnCommands(on) {
  if (!on) return setDeviceFlag("ownCommands", false), Promise.resolve(false);
  commandsAsking ??= (async () => {
    refresh();
    try {
      const { response } = await askInDialog({ type: "warning", ...permissions.ownCommandsPrompt() });
      if (response === 0) setDeviceFlag("ownCommands", true);
      return response === 0;
    } catch {
      return false;
    } finally {
      commandsAsking = null;
      refresh();
    }
  })();
  return commandsAsking;
}

/** Which of the first run's permissions this computer gave Bubble AI. */
const permissionStatus = () => permissions.permissionStatus({ platform: process.platform, systemPreferences, notificationsAsked: !!config.notificationsAsked });

/**
 * Once agents can see and use this computer (a Mac allowed Screen Recording and Accessibility),
 * its screen is on for them, unless someone at the device already chose (its switch in Settings › Devices).
 */
function screenOnByDefault() { return false; }

let consentAsking = null;

/**
 * Windows and Linux have no system prompt for agents using the screen, so ask once per device (a
 * second device joining later asks too) before it turns on. Not now leaves it off until its switch in Settings › Devices.
 */
function askDeviceConsent() { return Promise.resolve(); }

// ---------------------------------------------------------------- removing Bubble AI from this computer

/** @type {BrowserWindow | null} */
let removeWin = null;
let removing = false; // from the final confirmation until Done, or until the app quits
let removalRunning = false;
let removalResult = null;
let removal = null;

/** A folder for tests moves every path; outside the temp folder it switches the feature off. */
function removalEngine() {
  if (removal) return removal;
  const root = process.env.BUBBLE_REMOVAL_ROOT || "";
  removal = createRemoval({
    home: os.homedir(), appData: app.getPath("appData"), root, packaged: app.isPackaged, port: PORT, // os.homedir() follows HOME
    env: root ? process.env : engine.env(),
  });
  return removal;
}

/** A signed-in request to this computer's hub; null when it can't answer. */
async function hubGet(token, route) {
  try {
    const res = await fetch(new URL(route, hubOrigin), { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/**
 * This computer's person, as far as the app can tell: on a computer running the hub, its owner;
 * on one that joined a Bubble AI elsewhere, whoever uses it, since only this computer changes.
 */
async function canRemove() {
  try { removalEngine(); } catch { return false; }
  if (config.mode === "remote") return true;
  const token = await sessionToken();
  return !!token && (await hubGet(token, "/api/me"))?.role === "owner";
}

function showRemovalWindow() {
  if (removeWin) return removeWin.focus();
  removeWin = new BrowserWindow({
    width: 560,
    height: 780,
    minWidth: 480,
    minHeight: 480,
    useContentSize: true,
    minimizable: false,
    fullscreenable: false,
    title: `Remove ${identity.name}`,
    icon: ICON,
    show: false,
    backgroundColor: nativeTheme?.shouldUseDarkColors ? "#191919" : "#ffffff",
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, spellcheck: false },
  });
  removeWin.setMenuBarVisibility(false);
  removeWin.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  removeWin.webContents.on("will-navigate", (e) => e.preventDefault());
  removeWin.once("ready-to-show", () => removeWin?.show());
  removeWin.on("close", (e) => { if (removalRunning) e.preventDefault(); });
  removeWin.on("closed", () => {
    removeWin = null;
    if (removalResult) finishRemoval();
  });
  removeWin.loadFile(path.join(__dirname, "remove-wisp.html"));
}

/** Only the app's own removal window, never a hub's page, gets past opening it. */
const fromRemoval = (e) => !!removeWin && e.sender === removeWin.webContents && isPage(mainFrameUrl(e, removeWin) ?? "", path.join(__dirname, "remove-wisp.html"));
const removalCall = (name, fn) => ipcMain.handle(name, (e, ...args) => (fromRemoval(e) ? fn(...args) : null));

/** What the hub in the window can say about itself: who else relies on it, and what's in it. */
async function removalContext() {
  const local = config.mode === "local";
  const warnings = [];
  const facts = { localHub: local || (await engine.serviceRunning("hub").catch(() => false)) };
  const found = engine.runtime(config.wispDir);
  if (!found.bundled && found.wispDir) facts.wispDir = found.wispDir;
  if (local) {
    const token = await sessionToken();
    const [info, memory, members, nodes] = token ? await Promise.all(["/api/settings/data", "/api/memory/storage", "/api/members", "/api/nodes"].map((route) => hubGet(token, route))) : [];
    if (info) { facts.counts = info; facts.dataDir = info.dataDir; }
    if (memory?.path) facts.memoryPath = memory.path;
    if (Array.isArray(members) && Array.isArray(nodes)) {
      const self = engine.readNodeConfig().nodeId;
      const others = nodes.filter((n) => n.id !== self).length;
      const people = Math.max(0, members.length - 1);
      const uses = [others && `${others} other device${others === 1 ? "" : "s"}`, people && `${people} other ${people === 1 ? "person" : "people"}`].filter(Boolean);
      if (uses.length) warnings.push({ bad: true, text: `This computer runs your Bubble AI. ${others + people === 1 ? `${uses[0]} uses it and loses access.` : `${uses.join(" and ")} use it and lose access.`}` });
    } else warnings.push({ bad: true, text: "This computer runs your Bubble AI. Bubble AI couldn't check who else uses it. Anyone who does loses access." });
  } else if (config.mode === "remote" && config.hubUrl) {
    warnings.push({ text: `Your Bubble AI at ${hostOf(config.hubUrl)} stays as it is, with its chats and memory. This computer shows as offline there until you remove it in Devices.` });
  }
  if (config.cloud) {
    const by = cloud.provider(config.cloud.provider ?? "hetzner").name;
    warnings.push({ bad: true, text: `Your cloud server ${config.cloud.name} keeps running and ${by} keeps billing you. Delete it in your ${by} account if you're done with it.` });
  }
  return { facts, warnings };
}

removalCall("removal:scan", async () => {
  const { facts, warnings } = await removalContext();
  return { ...(await removalEngine().scan(facts)), warnings, word: REMOVAL_WORD };
});

/** A consistent copy of a database a running hub may have open, with the hub's own SQLite. */
function snapshotDb(from, to) {
  const found = engine.runtime(config.wispDir);
  if (found.problem) throw new Error(found.problem);
  const script = `const { createRequire } = require("node:module"); const path = require("node:path");
    const Database = createRequire(path.join(process.argv[1], "apps", "hub", "package.json"))("better-sqlite3");
    const db = new Database(process.argv[2], { readonly: true });
    db.backup(process.argv[3]).then(() => db.close()).catch((err) => { console.error(err.message); process.exit(1); });`;
  return new Promise((resolve, reject) => {
    require("node:child_process").execFile(found.node, ["-e", script, found.wispDir, from, to], { env: engine.env(found.env), timeout: 600_000, windowsHide: true }, (err, _out, stderr) => (err ? reject(new Error(String(stderr).trim() || err.message)) : resolve()));
  });
}

removalCall("removal:backup", async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(removeWin, { title: "Save a backup", buttonLabel: "Save Backup Here", properties: ["openDirectory", "createDirectory"] });
  if (canceled || !filePaths[0]) return null;
  try {
    return { path: await removalEngine().backup(filePaths[0], snapshotDb) };
  } catch (err) {
    return { error: `The backup didn't finish: ${err.message}` };
  }
});

removalCall("removal:start", async (ids, word) => {
  if (removalRunning || removalResult || word !== REMOVAL_WORD || !Array.isArray(ids)) return { error: `Type ${REMOVAL_WORD} to confirm.` };
  removing = true;
  removalRunning = true;
  stopWaiting();
  clearInterval(deviceStatusTimer);
  updater.stop();
  // nothing of it stays open, on a call or waiting to open
  chatWindows.closeAll();
  computerWindows.closeAll();
  pointer.quit();
  askBubble.forget();
  buddy.destroy();
  listen.stopAll();
  wake.stop();
  // before what's shared ends: that would offer the recording on a bar of its own, over the removal
  teach.quit();
  work.stop();
  pendingLaunch = null;
  mainWin()?.hide();
  hub.stop();
  device.stop();
  try {
    removalResult = await removalEngine().start(ids.filter((id) => typeof id === "string"), word, (steps) => removeWin?.webContents.send("removal:steps", steps));
    return removalResult;
  } catch (err) {
    removalResult = { steps: [], app: false, setupGone: false };
    return { error: err.message };
  } finally {
    removalRunning = false;
  }
});

/** Hand over to the helper and quit; or, with the app kept, go back to a Bubble AI or to its start screen. */
function finishRemoval() {
  const result = removalResult;
  removalResult = null;
  if (result.app) {
    const quit = () => { app.quit(); setTimeout(() => app.exit(0), 8000).unref(); };
    // the rest is gone by now: what's left is the app itself
    removalEngine().finish().running
      .catch(() => dialog.showMessageBox({ type: "warning", message: `${identity.name} couldn't remove its own app`, detail: "Windows didn't start what does that. Uninstall it in Settings > Apps." }))
      .then(quit, quit);
    return;
  }
  removing = false;
  if (result.setupGone) {
    Object.assign(config, { mode: undefined, hubUrl: undefined, device: false });
    save();
  }
  hubOrigin = null;
  deviceBy = "";
  updater.start();
  deviceStatusTimer = setInterval(() => void readDeviceStatus().catch(() => {}), 15_000);
  wake.ready();
  connect();
}

removalCall("removal:finish", () => {
  if (removalResult) removeWin?.close();
});
removalCall("removal:close", () => {
  if (!removalRunning) removeWin?.close();
});

// ---------------------------------------------------------------- menus

function hubLine() {
  if (!config.mode) return "Not set up yet";
  if (config.mode === "remote") return `Joined ${hostOf(config.hubUrl)}`;
  if (hub.state === "error") return "Server stopped unexpectedly";
  if (hub.state === "starting" && !hubOrigin) return "Server starting…";
  if (hubBy === "service") return "Server running here (as a service)";
  return hubOrigin ? "Server running on this computer" : "Server not running";
}

function deviceLine() {
  if (deviceError) return `This computer: ${deviceError}`;
  if (deviceOnline && deviceSignedOut) return "This computer: connected, sign in to manage";
  if (deviceOnline && deviceBy === "service") return "This computer: connected (as a service)";
  if (deviceOnline) return "This computer: connected";
  if (deviceBy === "service" || device.running()) return "This computer: connecting…";
  if (device.state === "error") return "This computer: stopped unexpectedly";
  if (deviceWaiting) return "This computer: becomes a device when you sign in";
  return "This computer: not a device";
}

const hostOf = (u) => {
  try {
    return new URL(u).host;
  } catch {
    return u || "";
  }
};

// ---------------------------------------------------------------- the launcher (tray and desktop bubble)

const dotIcon = launcherMenu.dotIcons(nativeImage);

/** The one launcher menu, for the menu bar icon and the desktop bubble alike (`over`: right-clicked on the bubble). */
function launcherItems({ over = false } = {}) {
  const bubble = buddy.state();
  const call = companion.signal().call;
  // the bubble's agent's computer, when it has one with a screen, for "Watch <name>’s Computer"
  const watched = hubOrigin ? buddy.agents().find((a) => a.id === bubbleAgent() && a.computerId) : null;
  return launcherMenu.launcherTemplate({
    platform: process.platform,
    name: identity.name,
    agents: hubOrigin ? buddy.agents() : [],
    bubble: { available: bubble.available, shown: bubble.shown },
    calling: !!call,
    muted: !!call?.muted,
    over: over && hubOrigin ? { agentId: bubbleAgent(), chatOpen: !!openBubbleChat(), chatKeys: shortcuts.keys("chat") } : null,
    pointAndChatKeys: shortcuts.keys("point"),
    watch: watched ? { name: watched.name } : null,
    icon: dotIcon,
    on: {
      pointAndChat: () => pointAndChat({ bubble: over }),
      voiceChat: () => openChatWindow({ agentId: buddy.agentId(), call: true }),
      endVoiceChat: () => callCommand("end"),
      mute: () => callCommand("mute"),
      chat: () => bubbleChat(),
      closeChat: () => openBubbleChat()?.close(),
      pickAgent: (id) => buddy.set({ agentId: id }),
      openAgent: (id) => openChatWindow({ agentId: id }),
      watchComputer: () => computerWindows.open({ computerId: watched.computerId, agentId: watched.id }),
      toggleBubble: (show) => buddy.set({ shown: show }),
      openApp: () => (switchingFrom ? returnToServer() : showWindow()),
      openSettings: () => openSettings(),
      quit: () => app.quit(),
    },
  });
}

/**
 * What someone at this computer switches for its agents, in the menu bar icon's own menu, which no page can press.
 * Not in the launcher the bubble shares: its page can bring that one up under a click. Only while it's a device.
 */
function deviceSwitches() {
  const n = engine.readNodeConfig();
  if (!(deviceBy === "service" || device.running() || deviceHere(n))) return [];
  return [
    { type: "separator" },
    { label: "Let Me Run Commands from Bubble AI", type: "checkbox", visible: true, checked: n.ownCommands === true, click: (i) => void setOwnCommands(i.checked) },
    { label: "Allow Full Access on This Computer", type: "checkbox", visible: true, checked: n.allowFullAccess === true, click: (i) => void setFullAccess(i.checked) },
    { label: "Pause Agents on This Computer", type: "checkbox", visible: true, checked: !!n.paused, click: (i) => setDeviceFlag("paused", i.checked) },
    { type: "separator" },
  ];
}

function trayMenu() {
  const items = launcherItems();
  // above Open, Settings and Quit
  items.splice(items.findIndex((i) => i.id === "open"), 0, ...deviceSwitches());
  // the microphone may be open for it with the bubble hidden: this says so, and ends it
  const hey = wake.state().on ? [{ label: "Stop Listening for “Hey Bubble”", click: () => wake.turnOff() }, { type: "separator" }] : [];
  return Menu.buildFromTemplate([...work.menu(), ...teach.menu(), ...hey, ...items]);
}

const desktopLog = (line) => fs.appendFile(path.join(logDir, "desktop.log"), `${new Date().toISOString()} ${line}\n`, () => {});

/** What's never seen here, pictures or words, and the list of what was seen and done: rules() and note() are for the modules that see and act. */
const privacy = createPrivacy({
  config, save, platform: process.platform, log: desktopLog,
  file: path.join(app.getPath("userData"), "seen.jsonl"),
  own: () => [...new Set([process.pid, ...app.getAppMetrics().map((m) => m.pid)])],
  hosts: ownAddresses,
  chooseApps: async (asker) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(asker, { message: "Choose apps Bubble AI never sees", buttonLabel: "Add", defaultPath: "/Applications", filters: [{ name: "Apps", extensions: ["app"] }], properties: ["openFile", "multiSelections"] });
    return canceled ? [] : filePaths;
  },
  appIcon: (file) => app.getFileIcon(file),
});

/**
 * What sees this Mac's screen (native/eyes), once for the whole app: Point and Chat, live sessions and
 * teaching all use this one, so they can't differ in what's private. It hears the rules before it
 * answers anything, and again the moment one changes: an app made private is private at once.
 */
const eyesRules = () => privacy.rules();
const eyes = createEyes({ helper: eyesPath({ platform: process.platform, packaged: !!app.isPackaged }), rules: eyesRules, log: desktopLog });
privacy.onChange((what) => { if (what !== "seen") void eyes.setRules(eyesRules); });

// Point and Chat: point at anything on screen; what's picked goes to the chat that asked, or a pinned small chat beside it
const pointer = createPointAndChat({
  BrowserWindow, screen, desktopCapturer, nativeImage, systemPreferences, dialog, shell, ipcMain, powerMonitor,
  eyes, privacy: () => privacy.rules(),
  hideOwn,
  device: () => deviceName(),
  platform: process.platform,
  preload: path.join(__dirname, "preload.cjs"),
  page: path.join(__dirname, "point-and-chat.html"),
  // Windows reports physical pixels; Electron places windows in DIPs
  windowBounds: () => windowBounds({ platform: process.platform, toDip: (r) => (process.platform === "win32" && screen.screenToDipRect ? screen.screenToDipRect(null, r) : r) }),
  activate: () => app.focus?.({ steal: true }),
  onPicks: deliverPicks,
  // who it goes to when no chat asked: the bubble's agent, or the one Tab goes on to
  agents: () => buddy.agents(),
  agent: () => bubbleAgent(),
  // the picture it covers the screen with mustn't cover Stop, or an agent at work
  onUp: (on) => {
    work.pointing(on);
    teach.pointing(on);
  },
  onSent: notePicks,
  log: desktopLog,
});

/**
 * While pointing, Bubble AI's own windows are out of sight, so what you see is what you can point at.
 * Opacity 0 is instant and leaves focus and order alone; Linux can't, so there they stay. Returns how to
 * put them back as they were, or null when there was nothing to hide.
 */
function hideOwn() {
  if (process.platform === "linux") return null;
  // the desktop bubble is buddy.cjs's own window, found by the page it shows
  const bubble = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.webContents.getURL().endsWith("#/buddy"));
  const shown = [mainWin(), thisComputerWin, ...chatWindows.windows(), ...computerWindows.windows(), ...bubble].filter((w) => w && !w.isDestroyed() && w.isVisible());
  const before = shown.map((w) => [w, w.getOpacity()]);
  for (const [w] of before) w.setOpacity(0);
  return before.length ? () => { for (const [w, opacity] of before) if (!w.isDestroyed()) w.setOpacity(opacity); } : null;
}

/**
 * Where what was pointed at goes: whoever asked (the main window's composer, or a small chat). From a
 * live session's bar, which has a chat and no window: the call when one is on there (the main window's
 * page holds it, and sends them with what's said next). But not once they've begun to write (`typing`):
 * that window is hidden, so the rest of the words needs one they can see. From the bar otherwise, the
 * keys, the bubble or a menu: the small chat open for it, else on a Mac a message box beside the last
 * pick, elsewhere a small chat there.
 */
function pointTarget({ channelId, agentId, from, typing }) {
  if (from === "main") return { main: true };
  if (from) return { win: from, box: chatWindows.isBox(from) };
  if (!typing && channelId && companion.signal().call?.channelId === channelId) return { main: true, said: true };
  const agent = agentId ?? bubbleAgent();
  const open = chatWindows.find(channelId ? { channelId } : { agentId: agent });
  return { agent, beside: true, win: open, box: open ? chatWindows.isBox(open) : process.platform === "darwin" };
}

/** What went out with a message, in this computer's list of what was seen: the app and its window, never what was in it. */
function notePicks(places, agentId) {
  const agent = buddy.agents().find((a) => a.id === agentId)?.name ?? "An agent";
  for (const { app, title } of places) privacy.note({ agent, what: "saw", app: app ?? "", text: `You pointed at ${title && title !== app ? `${title}${app ? ` in ${app}` : ""}` : (app ?? "your screen")}` });
}

/** The main window's page has what pointing gave it: the keyboard can go there. */
let launchReady = null;

/**
 * Picks, and words typed while pointing, on their way. Pointing keeps the keyboard until the message box
 * has them (its page took them, or a new box is up), then sends on what was typed since and hands the keys
 * over. `to` is where the first of them went, for more of the same.
 */
function deliverPicks({ picks, rect, channelId, agentId, threadId, from, focused, text, follows, typing, to }) {
  const where = to ?? pointTarget({ channelId, agentId, from, typing });
  const request = launchRequest({ channelId, agentId: where.agent ?? agentId, threadId, picks, text, follows, said: where.said });
  if (where.main) {
    // one the page hasn't taken yet comes along
    pendingLaunch = pendingLaunch ? mergeRequests(pendingLaunch, request) : request;
    const w = mainWin();
    // never shown or raised for this; it gets the keys back only if it had them when pointing began
    if (!to) where.focus = () => { if (w && focused === w && !w.isDestroyed()) w.focus(); };
    // (a call's are taken whenever its page likes: pointing is over already)
    if (!to && !where.said) launchReady = () => pointer.handover({ to: where, focus: where.focus });
    if (w && onOrigin(w.webContents.getURL(), hubOrigin)) w.webContents.send("launcher:pending");
    return where;
  }
  // the window they went to, or the one that took its place (a message box that couldn't load is the small chat)
  if (!to) where.focus = () => {
    const win = where.win && !where.win.isDestroyed() ? where.win : chatWindows.find(request);
    win?.showInactive();
    win?.focus();
  };
  const onReady = to ? null : (win, { box }) => {
    where.win = win;
    pointer.handover({ to: where, box: box ? win : null, focus: where.focus });
  };
  const fresh = !where.win;
  const opened = chatWindows.open(request, { quiet: true, onReady, into: where.win, ...(where.beside && !to ? { near: rect, pin: true, box: where.box } : {}) });
  where.win = opened?.win ?? where.win;
  // calling pointing off takes a box it just made with it
  if (fresh && opened?.box) where.drop = () => { if (!where.win.isDestroyed()) where.win.close(); };
  return where;
}

/** "Ask Bubble" in other apps' menus: what it was chosen for, in a message box for the bubble's agent (its small chat, when that's open). */
const askBubble = createAskBubble({
  eyes, name: identity.name, log: desktopLog,
  say: (words) => notify("Ask Bubble", words),
  ready: () => !!hubOrigin && !removing && !leaving && workspaceState === "ready" && signedIn !== false,
  older: () => olderServer,
  writing: () => chatWindows.windows().includes(BrowserWindow.getFocusedWindow?.()),
  chatting: (agentId) => !!chatWindows.find(launchRequest({ agentId })),
  agent: () => bubbleAgent(),
  take: (asked, who) => pointer.take(asked, who),
  pointer: () => screen.getCursorScreenPoint(),
  open: (request, { near, keyboard }) => chatWindows.open(launchRequest(request), { near, pin: true, box: true, quiet: !keyboard }),
});

/** Each window's message box that holds something pointed at already, as its page says. */
const holding = new WeakMap();

/** `bubble`: begun on the bubble itself, so for its agent. `instead`: its chat, should the screen not be there to look at. */
function pointAndChat({ bubble = false, instead = null } = {}) {
  if (leaving) return;
  if (!hubOrigin || removing) return showWindow();
  if (olderServer) return updateFirst("Point and Chat");
  // the window in front has a message with picks in it: these go with them, numbered on
  const front = BrowserWindow.getFocusedWindow?.();
  // (while pointing is up already, the keys bring that forward)
  const held = !pointer.isOpen() && front && holding.get(front.webContents);
  // (a message to someone else isn't what they pressed this agent's bubble for)
  const from = held && (!bubble || held.agentId === bubbleAgent()) && (front === mainWin() ? "main" : chatWindows.windows().includes(front) ? front : null);
  const click = instead ? { instead } : undefined;
  void pointer.start(from ? { ...held, from, byKeys: true, ...click } : click);
}

// ---------------------------------------------------------------- the bubble everywhere: its chat, calls, keys and rules

/** Whose bubble it is now: while a call is on, the agent on the call. */
const bubbleAgent = () => companion.signal().call?.agentId ?? buddy.agentId();
/** Beside the bubble, when it's there: bottom edges level. */
function besideBubble() {
  const near = buddy.rect();
  return near ? { near, level: "bottom" } : {};
}
/** Its agent's small chat, when it's there to be seen (a message box beside picks is pointing's own). */
function openBubbleChat() {
  const win = chatWindows.find({ agentId: bubbleAgent() });
  return win?.isVisible() && !chatWindows.isBox(win) ? win : null;
}
/** The keys, or the bubble's menu: its agent's small chat, or away again when it's the one in use. */
function bubbleChat() {
  if (!hubOrigin || removing) return showWindow();
  if (olderServer) return void openInOlder({ agentId: bubbleAgent() });
  chatWindows.toggle(launchRequest({ agentId: bubbleAgent() }), besideBubble());
}
/**
 * A click on the bubble: Point and Chat with its agent. With its chat open, a call on or an answer asked of them, that chat instead.
 * Only a click the system saw starts pointing: its page is the server's, which may not begin to look at the
 * screen (`real`), so its word alone gets the chat. So does someone who hasn't let Bubble AI see the screen, once they were asked.
 */
function bubbleClick(real) {
  if (!real || companion.signal().call || openBubbleChat()) return bubbleChat();
  pointAndChat({ bubble: true, instead: () => { if (!leaving) bubbleHere(); } });
}

/** a call was started without the main window coming up, and nothing has gone wrong with it yet; "said": by voice */
let quietCall = false;
/** Whether the main window's page is there, signed in and ready to hold a call. */
function callReady() {
  const w = mainWin();
  return !!w && !!hubOrigin && !removing && onOrigin(w.webContents.getURL(), hubOrigin) && workspaceState === "ready" && signedIn !== false;
}
/**
 * Start a call from the bubble or a small chat: in the main window's page, which holds the microphone,
 * without bringing that window up. With no page there to hold it, the window comes up and starts it.
 */
function talk({ agentId, channelId } = {}) {
  if (leaving) return;
  const ready = callReady();
  openInMain({ agentId, channelId, call: true }, { quiet: ready });
  quietCall = ready;
}
/** They said "Hey Bubble" (wake.cjs): what holding the bubble does, or its small chat when a call can't start. */
function calledByVoice() {
  if (olderServer) return updateFirst("Voice chat");
  if (!callReady()) return bubbleHere();
  talk({ agentId: bubbleAgent() });
  quietCall = "said";
}
/** The bubble's agent's small chat beside it: opened, never put away. */
const bubbleHere = () => openChatWindow({ agentId: bubbleAgent() }, besideBubble());
/** Mute or hang up, for the bubble, a small chat or the launcher: the call is the main window's page's. */
const callCommand = (type) => mainWin()?.webContents.send("companion:command", type);

/** The keys that work everywhere. Other modules add what theirs do with shortcuts.on("live" | "stop" | …, fn). */
const shortcuts = createShortcuts({
  globalShortcut, platform: process.platform, config, save, log: desktopLog,
  // Bubble AI and Bubble Beta on one computer tell each other which keys they hold
  claims: { file: path.join(app.getPath("appData"), "Bubble AI shortcuts.json"), name: identity.name },
  // sharing this screen is a Mac's: elsewhere its keys would do nothing
  names: SHORTCUT_NAMES.filter((name) => name !== "live" || (process.platform === "darwin" && eyes.available())),
});
shortcuts.on("point", () => pointAndChat());
shortcuts.on("chat", () => bubbleChat());
// Stop's keys end what's shared, pointed at or taught here (work.cjs, teach.cjs). With none of that on, whoever
// pressed them may mean an agent at work on its own: offer the pause, which lasts, and never set it unasked.
// Heard before the others, while what's on still is.
shortcuts.on("stop", () => {
  const n = engine.readNodeConfig();
  if (work.sharing() || pointer.isOpen() || teach.on()) return;
  // listening for "Hey Bubble" is all that's on: it ends too, until they turn it on again
  const listened = wake.state().on;
  if (listened) wake.turnOff();
  if (deviceHere(n) && !n.paused) return offerPause(listened);
  if (listened) notify("“Hey Bubble” is off", "Turn it on again in Settings.");
});
// the reason goes to the main window's page too, which may be out of sight when keys are used
shortcuts.on("live", () => {
  if (teach.on()) notify("Finish teaching first", "A live session can start after that.");
  else if (olderServer) updateFirst("Sharing your screen");
});
/** The last offer, kept so its button still answers; a new one takes its place. */
let pauseOffer = null;
/** `listened`: the same press turned "Hey Bubble" off, which the offer says too. */
function offerPause(listened = false) {
  if (!Notification.isSupported()) return;
  pauseOffer?.close();
  const here = process.platform === "darwin" ? "this Mac" : "this computer";
  // Linux shows no buttons: there the notification itself is the button, and says so
  const buttons = process.platform !== "linux";
  const pause = `Pause agents on ${here}`;
  const offer = (pauseOffer = new Notification({
    title: listened ? "“Hey Bubble” is off" : buttons ? "Nothing is being shared" : `${pause}?`,
    body: buttons ? `Agents can still work on ${here}.` : "Click to pause them.",
    silent: true, ...(buttons ? { actions: [{ type: "button", text: pause }] } : {}),
  }));
  const yes = () => { if (deviceHere(engine.readNodeConfig())) setDeviceFlag("paused", true); };
  if (buttons) {
    offer.on("action", yes);
    // the notification itself: the switch, where it can also be turned back
    offer.on("click", () => openRoute("#/settings/devices/this-pause"));
  } else offer.on("click", yes);
  offer.show();
}

/**
 * Hide (Cmd+H) or Hide Others took every window of the app, a bar and its signs too. Those come back; the main
 * window, the small chats and a floating computer, which is what they wanted gone, stay away. True when the app had been hidden.
 */
function unhide() {
  if (!app.isHidden?.()) return false;
  for (const w of [mainWin(), ...chatWindows.windows(), ...computerWindows.windows()]) if (w && !w.isDestroyed()) w.hide();
  app.show();
  return true;
}

// Sharing this screen with an agent, and working in this Mac's apps: started here and decided here
// (work.cjs), which also says so to the bubble and hears the Stop and Live session keys.
const work = require("./work.cjs")({
  helper: handsPath({ platform: process.platform, packaged: !!app.isPackaged }),
  // the Mac's own sound: taken by the one, made into words by the other, both on this Mac
  soundHelper: soundPath({ platform: process.platform, packaged: !!app.isPackaged }),
  listenHelper: helperPath({ platform: process.platform, packaged: !!app.isPackaged }),
  mainWindow: mainWin,
  origin: () => hubOrigin,
  show: ({ focus = true } = {}) => {
    if (leaving) return void (owesWindow = true);
    if (focus || !mainWin()) showWindow();
    else mainWin().showInactive();
  },
  unhide,
  onTop: () => {
    const main = mainWin();
    return [...chatWindows.inUse(), buddy.rect(), main?.isVisible() && main.isFocused() ? main.getBounds() : null];
  },
  changed: () => { showSeeing(); refresh(); },
  log: (line) => fs.appendFile(path.join(logDir, "work.log"), `${new Date().toISOString()} ${line}\n`, () => {}),
  config, save, eyes, privacy, shortcuts, companion, point: pointer,
  openChat: (chat) => openChatWindow(chat),
  iconOf: (file) => app.getFileIcon(file),
  fromChat: (e) => fromChat(e),
  bubbleAgent: () => bubbleAgent(),
  isTeaching: () => teach.on(),
  closing: () => leaving || removing,
});
// every window is heard, the small chats too: a click or key in one is what lets it ask to share
app.on("browser-window-created", (_e, window) => work.watch(window));
// pointing ends with a Stop, a lock and the rest; only their own Stop takes what they were typing beside the picks
work.onEnd(({ theirs } = {}) => (theirs ? pointer.cancel() : pointer.away()));
/**
 * Teaching a task on this Mac: what's shown is recorded here, and the page gets it once Done is pressed.
 * Never while an agent is on this Mac, and the other way round (work.cjs asks teach.on): one thing at a
 * time watches this screen.
 */
const teach = createTeach({
  BrowserWindow, ipcMain, screen, powerMonitor, eyes, privacy, companion,
  platform: process.platform, preload: path.join(__dirname, "preload.cjs"),
  choose: work.choose, clicked: work.clicked, sharing: work.sharing, unhide,
  brackets: createBrackets({ BrowserWindow, screen, eyes, preload: path.join(__dirname, "preload.cjs"), log: desktopLog }),
  listenHelper: helperPath({ platform: process.platform, packaged: !!app.isPackaged }),
  microphone: {
    status: () => systemPreferences.getMediaAccessStatus("microphone"),
    ask: () => systemPreferences.askForMediaAccess("microphone"),
    openSettings: () => shell.openExternal(permissions.PANE.microphone),
  },
  origin: () => hubOrigin,
  page: { fromMain: (e) => fromHub(e), window: mainWin, show: () => { if (leaving) owesWindow = true; else showWindow(); }, hide: () => mainWin()?.hide() },
  askSettings: async (kind) => {
    const { response } = await dialog.showMessageBox({
      type: "info", message: "Let Bubble AI record a task",
      detail: `Turn on Bubble AI under ${kind === "screen" ? "Screen Recording" : "Accessibility"} in System Settings, then try again. If macOS asks, quit and reopen Bubble AI.`,
      buttons: ["Open System Settings", "Not now"], defaultId: 0, cancelId: 1,
    });
    if (response !== 0) return;
    await permissions.askFirst(kind, { systemPreferences, desktopCapturer });
    await shell.openExternal(permissions.PANE[kind]);
  },
  device: () => deviceName(),
  closing: () => leaving || removing,
  changed: () => refresh(),
  log: desktopLog,
});
// their Stop keys, the menu bar's Stop and a page that goes away end a recording too; what's there is offered
work.onEnd(() => teach.stop());
/**
 * "Hey Bubble": off until its person turns it on, on the app's own question. bubble-listen opens the microphone
 * and hears the words by itself; nothing it hears comes here, only that they were said.
 */
const wake = createWake({
  platform: process.platform, release: os.release(),
  helper: helperPath({ platform: process.platform, packaged: !!app.isPackaged }),
  own: [RELEASE.bundleId, BETA.bundleId],
  config, save, companion, powerMonitor,
  microphone: {
    status: () => systemPreferences.getMediaAccessStatus("microphone"),
    ask: () => systemPreferences.askForMediaAccess("microphone"),
  },
  openPane: (name) => shell.openExternal(permissions.PANE[name]),
  // signed out, or between two servers, there's no agent to call: the microphone isn't open for nobody
  anyone: () => !!hubOrigin && signedIn !== false,
  onWoke: calledByVoice,
  log: desktopLog,
});
wake.onChange(() => refresh());
/** The menu bar icon turns violet while an agent can see this screen (a Mac only). */
let trayViolet = false;
function showSeeing() {
  const seeing = work.seeing();
  if (!tray || seeing === trayViolet) return;
  const image = nativeImage.createFromPath(path.join(__dirname, "..", "build", seeing ? "traySeeing.png" : "trayTemplate.png"));
  if (image.isEmpty()) return;
  if (!seeing) image.setTemplateImage(true);
  trayViolet = seeing;
  tray.setImage(image);
}

/** Bubble AI's own addresses, as the helpers compare them: what's open there is never read. */
function ownAddresses() {
  const local = ["localhost:4747", "127.0.0.1:4747"];
  if (!hubOrigin) return local;
  const { hostname, host } = new URL(hubOrigin);
  return [hostname === "localhost" || hostname === "127.0.0.1" ? host : hostname, ...local];
}
const seenWindow = createSeenWindow({
  BrowserWindow, ipcMain, dialog, privacy,
  preload: path.join(__dirname, "preload.cjs"), icon: ICON,
  dark: () => !!nativeTheme?.shouldUseDarkColors,
});

/** The bubble's own page, a small chat's, a floating computer's, or the main window's: all of them the open hub's. */
const fromCompanion = (e) => fromChat(e) || buddy.page(e) || computerWindows.fromWindow(e);
ipcMain.handle("companion:state", (e) => (fromCompanion(e) ? companion.signal() : null));
ipcMain.on("companion:call", (e, call) => {
  if (!fromHub(e)) return;
  const before = companion.signal().call;
  const was = !!before;
  companion.setCall(call);
  const now = companion.signal().call;
  // what went wrong with a call nobody sees, and how to fix it, is on the call's own page
  if (quietCall && now?.phase === "error") quietCall === "said" ? bubbleHere() : showWindow();
  if ((was && !now) || now?.phase === "error") quietCall = false;
  // the menu bar icon's menu says Mute or Unmute, and End
  if (was !== !!now || before?.muted !== now?.muted || before?.agentId !== now?.agentId) refresh();
});
ipcMain.on("companion:talk", (e, who) => {
  if (fromCompanion(e) && who && typeof who === "object") talk(who);
});
ipcMain.on("companion:command", (e, type) => {
  if (fromCompanion(e) && (type === "mute" || type === "end")) callCommand(type);
});

/** A chat the launcher asked for, in a small window of its own (the one already open for it comes forward). */
function openChatWindow(request, opts = {}) {
  if (!hubOrigin || removing) return showWindow();
  // a call holds the microphone and the voice, and only the main window's page does that
  if (request.call) return olderServer ? updateFirst("Voice chat") : openInMain(request);
  if (olderServer) return void openInOlder(request);
  chatWindows.open(launchRequest(request), opts);
}

/** On an older server: that chat in the main window, by its address. An agent's own is asked for first, as that server's bubble does. */
async function openInOlder({ agentId, channelId, route }) {
  showWindow();
  const origin = hubOrigin;
  let id = channelId;
  if (!id && agentId) {
    const token = await sessionToken();
    const dm = token && (await fetch(new URL(`/api/dm/${encodeURIComponent(agentId)}`, origin), { method: "POST", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) }).then((res) => (res.ok ? res.json() : null)).catch(() => null));
    if (hubOrigin !== origin || removing || leaving) return;
    id = dm?.id;
  }
  // no answer: the agent's own page, which leads there
  if (id || agentId) openRoute(route ?? (id ? `#/c/${encodeURIComponent(id)}` : `#/agents/${encodeURIComponent(agentId)}`));
}

/**
 * A chat in the main window: an agent's (its DM), or one chat, maybe as a call, maybe with files
 * attached. The window's page takes it (launcher:take) as soon as it can, so one that is still
 * loading doesn't miss it. `quiet` leaves the window where it is.
 */
let pendingLaunch = null;
let pendingSince = 0;
/** A call waiting longer than this for the page (the server was away, nobody was signed in) doesn't start by itself any more. */
const CALL_WAITS_MS = 60_000;
function openInMain(request, { quiet = false } = {}) {
  if (!hubOrigin || removing) return showWindow();
  const next = launchRequest(request);
  // things pointed at, or typed, and not taken yet come along
  const held = pendingLaunch?.picks || pendingLaunch?.asked || pendingLaunch?.text || pendingLaunch?.handed;
  pendingLaunch = held ? mergeRequests(pendingLaunch, next) : next;
  pendingSince = Date.now();
  if (!quiet) showWindow();
  const w = mainWin();
  if (w && onOrigin(w.webContents.getURL(), hubOrigin)) w.webContents.send("launcher:pending");
}

/** Only what a page needs to open the chat: ids, a call, files, what was pointed at or typed (and for which message box), and (from Expand) the place in that chat, its composers' picked replies and what they held. */
function launchRequest({ agentId = null, channelId = null, call = false, files = null, route = null, replies = null, picks = null, asked = null, threadId = null, text = "", follows = false, said = false, handed = null } = {}) {
  const chat = typeof channelId === "string" ? channelId : null;
  const picked = chat ? handoffReplies({ replies }) : [];
  const pointed = cleanPicks(picks);
  const waits = cleanAsked(asked);
  const box = boxId(threadId);
  const typed = typedText(text);
  const held = handoffPicks({ picks: handed });
  return {
    ...(picked.length ? { replies: picked } : {}),
    ...(pointed.length ? { picks: pointed } : {}),
    ...(waits.length ? { asked: waits } : {}),
    ...(box ? { threadId: box } : {}),
    ...(typed ? { text: typed } : {}),
    ...(typed && follows === true ? { follows: true } : {}),
    ...(said === true ? { said: true } : {}),
    ...(held.length ? { handed: held } : {}),
    agentId: typeof agentId === "string" ? agentId : null,
    channelId: chat,
    call: call === true,
    files: Array.isArray(files) ? files.map((f) => ({ name: f.name, type: f.type, data: f.data })) : [],
    // only an address inside that same chat
    route: chat && routeChat(route) === chat ? route : null,
  };
}

ipcMain.handle("launcher:take", (e) => {
  if (!fromHub(e)) return null;
  const r = pendingLaunch;
  pendingLaunch = null;
  // pointing waits for this: heard after the answer is on its way, so what it sends next can't arrive first
  if (r && launchReady) {
    setImmediate(launchReady);
    launchReady = null;
  }
  // the chat still opens, with its files
  return r?.call && Date.now() - pendingSince > CALL_WAITS_MS ? { ...r, call: false } : r;
});

function appMenu() {
  const go = (route) => () => { if (hubOrigin) openRoute(`#/${route}`); };
  const mac = process.platform === "darwin";
  return Menu.buildFromTemplate([
    ...(mac
      ? [{ label: identity.name, submenu: [{ role: "about" }, { label: "Check for Updates…", click: () => updater.check() }, { type: "separator" }, { label: "Settings…", accelerator: "Cmd+,", click: () => openSettings() }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] }]
      : []),
    { label: "File", submenu: [{ label: "Create or Join Another Server…", click: () => showAnotherServer() }, { type: "separator" }, mac ? { role: "close" } : { role: "quit" }] },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [{ role: "reload" }, { role: "forceReload" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }],
    },
    {
      label: "Go",
      submenu: [
        // ⌘1 to ⌘5: the places the Profile and the web app's keys open (Tasks shows its mod while it's off)
        { label: "Computers", accelerator: "CmdOrCtrl+1", click: go("computers") },
        { label: "Vault", accelerator: "CmdOrCtrl+2", click: go("vault") },
        { label: "Marketplace", accelerator: "CmdOrCtrl+3", click: go("marketplace") },
        { label: "Tasks", accelerator: "CmdOrCtrl+4", click: go("tasks") },
        { label: "Code", accelerator: "CmdOrCtrl+5", click: go("code") },
        { type: "separator" },
        { label: "Needs you", click: go("dashboard") },
        { label: "Chats", click: go("chats") },
        { label: "Agents", click: go("agents") },
        { type: "separator" },
        { label: "Back", accelerator: "CmdOrCtrl+[", click: () => mainWin()?.webContents.navigationHistory.goBack() },
        { label: "Forward", accelerator: "CmdOrCtrl+]", click: () => mainWin()?.webContents.navigationHistory.goForward() },
      ],
    },
    { role: "windowMenu" },
    { role: "help", submenu: [{ label: "Bubble AI on GitHub", click: () => shell.openExternal(GITHUB_URL) }, ...(mac ? [] : [{ label: "Check for Updates…", click: () => updater.check() }]), { label: "Show Logs", click: () => shell.openPath(logDir) }] },
  ]);
}

function refresh() {
  const n = engine.readNodeConfig();
  companion.setPaused(deviceHere(n) && !!n.paused);
  if (!app.isReady()) return;
  tray?.setContextMenu(trayMenu());
  tray?.setToolTip(`${identity.name}: ${hubLine()}`);
}

function notify(title, body) {
  if (Notification.isSupported()) new Notification({ title, body, silent: true }).show();
}

function makeTray() {
  const file = path.join(__dirname, "..", "build", process.platform === "darwin" ? "trayTemplate.png" : "icon.png");
  let img = nativeImage.createFromPath(file);
  if (process.platform !== "darwin") img = img.resize({ width: 18, height: 18 });
  else img.setTemplateImage(true);
  tray = new Tray(img);
  tray.on("click", () => (process.platform === "darwin" ? tray.popUpContextMenu() : showWindow()));
  refresh();
}

// ---------------------------------------------------------------- setup page and the web app

/** Setup calls only from the app's own setup page in the main window, never from a hub's pages. */
const fromSetup = (e) => isPage(mainFrameUrl(e, mainWin()) ?? "", SETUP_PAGE);
/** This computer's calls only from its own window's own page. */
const fromThisComputer = (e) => isPage(mainFrameUrl(e, thisComputerWin) ?? "", THIS_COMPUTER_PAGE);
/** Device calls only from the hub the window opened, in its main frame. */
const fromHub = (e) => onOrigin(mainFrameUrl(e, mainWin()) ?? "", hubOrigin);
/**
 * What a chat needs from the app (saving a download, the microphone for a call): the main window, or
 * a small chat window's own page on the same hub. Settings, devices and removal stay main-window only.
 */
const fromChat = (e) => fromHub(e) || chatWindows.fromWindow(e);
// Point and Chat from a chat's + menu: the hub's page only, right after a real click or key in a window that
// has the keyboard (the keys and menus start it themselves), by plain ids
ipcMain.handle("point:start", (e, o) => {
  const chat = chatWindows.windowOf(e);
  const asking = chat ?? (fromHub(e) ? mainWin() : null);
  if (!hubOrigin || leaving || !asking?.isFocused() || !(chat ? chatWindows.touched(e) : mainTouched())) return false;
  return pointer.start({ ...pointFrom(o), from: chat ?? "main" });
});
/** The message box a page names: its chat, which box of it, and the number its next pick gets. */
const pointFrom = (o) => ({ channelId: plainId(o?.channelId), agentId: plainId(o?.agentId), threadId: boxId(o?.threadId), next: Number.isInteger(o?.next) && o.next >= 1 && o.next <= 99 ? o.next : 1 });
// a pick pictured again: the page only asks. It's taken when the person says so in a menu of this app's own,
// which no page can press, so a page can't use their clicks to watch a window they pointed at once
ipcMain.handle("point:refresh", async (e, id) => {
  const chat = chatWindows.windowOf(e);
  const asking = chat ?? (fromHub(e) ? mainWin() : null);
  if (!asking?.isFocused() || !(chat ? chatWindows.touched(e) : mainTouched())) return false;
  const place = typeof id === "string" ? pointer.place(id) : null;
  if (!place) return null;
  const app = place.app ?? "the Screen";
  const label = place.kind === "text" ? `Read the Selected Text in ${app} Again` : `Take a New Picture of ${place.kind === "app" ? `All of ${app}` : app}`;
  const yes = await new Promise((resolve) => {
    // the menu may say it closed before it says what was chosen
    Menu.buildFromTemplate([{ label, click: () => resolve(true) }]).popup({ window: asking, callback: () => setTimeout(() => resolve(false), 200) });
  });
  return yes && pointer.refresh(id);
});
// files "Ask Bubble" was chosen for: read when their message is sent, right after that click or key, for a window the
// ids were given to (they can't be guessed)
ipcMain.handle("asked:files", (e, ids) => {
  const chat = chatWindows.windowOf(e);
  if (!(chat ? chatWindows.touched(e) : fromHub(e) && mainTouched())) return false;
  return askBubble.files(ids);
});
ipcMain.on("point:holding", (e, o) => {
  if (!fromChat(e)) return;
  if (plainId(o?.channelId)) holding.set(e.sender, pointFrom(o));
  else holding.delete(e.sender);
});
// the picks in the message box beside them (their numbers), and those a message went out with
ipcMain.on("point:marks", (e, list) => { const box = chatWindows.windowOf(e); if (box) pointer.marks(list, box); });
ipcMain.on("point:sent", (e, list, agentId) => { if (fromChat(e)) pointer.sent(list, chatWindows.windowOf(e), plainId(agentId)); });
const setup = (name, fn) => ipcMain.handle(name, (e, ...args) => (fromSetup(e) ? fn(...args) : null));

setup("setup:check", async () => {
  const found = engine.runtime(config.wispDir);
  // a laptop sleeps and travels, so the first question starts on "No" there
  const laptop = await hasBattery();
  return { problem: found.problem ?? null, platform: process.platform, hubUrl: config.hubUrl ?? "", mode: config.mode ?? null, device: config.device ?? true, deviceName: deviceName(), laptop };
});

/** Create: run a server on this computer; the setup page says when, then opens it (setup:open). */
setup("setup:create", async ({ device: asDevice = true } = {}) => {
  const found = needs();
  if (found.problem) return { ok: false, error: found.problem };
  switchTo({ mode: "local", hubUrl: undefined, cloud: undefined, device: !!asDevice });
  openOnboarding = true;
  const started = await startLocalHub();
  return started.problem ? { ok: false, error: started.problem, log: started.log } : { ok: true };
});

/** Open the server that's now running (the window makes the first account). */
setup("setup:return", () => returnToServer());
setup("setup:open", () => connect());

setup("setup:discover", () => discovery.browse());
setup("setup:cancel-join", () => { discovery.cancel(); joinClient.cancel(); return { ok: true }; });
setup("setup:request-join", async (input) => {
  discovery.cancel();
  try { return await joinClient.request(input); }
  catch (err) { return { ok: false, error: err.message }; }
});
setup("setup:poll-join", () => {
  // Approval contains a one-use credential; finish saving it even if a renderer reloads.
  if (joining) return joining;
  joining = (async () => {
    try {
      const result = await joinClient.poll();
      if (result.status !== "approved") return { ok: true, status: result.status };
      // hubId lets this computer find its Bubble AI again if the address changes; undefined clears one from an earlier Bubble AI
      const hubId = typeof result.hubId === "string" ? result.hubId : undefined;
      // Joined before: the same computer there as then, so the agents on it answer again. When that can't
      // be asked, nothing changes: the approval is still held, and the next look tries again.
      const asked = joinClient.generation;
      const back = await engine.restoreSignIn(result.hubUrl, { hubId, beside: result.nodeId, still: () => joinClient.generation === asked });
      if (joinClient.generation !== asked) return { ok: true, status: "expired" };
      switchTo({ mode: "remote", hubUrl: result.hubUrl, cloud: sameOrigin(result.hubUrl, config.hubUrl ?? "") ? config.cloud : undefined, device: true });
      if (!back) engine.writeNodeConfig({ hub: result.hubUrl, token: result.nodeToken, nodeId: result.nodeId, name: deviceName(), hubId });
      joinClient.cancel();
      await connect(true);
      if (back && back.nodeId !== result.nodeId) void engine.dropUnused(result.hubUrl, result.nodeToken);
      return { ok: true, status: "approved" };
    } catch (err) { return { ok: false, error: "Couldn't check approval; trying again…" }; }
    finally { joining = null; }
  })();
  return joining;
});

/**
 * Cloud: a server in the person's own account at a cloud provider, which the provider bills them
 * for. The API token (or signed-in token) comes from the setup page with each call and is never
 * kept here: not in memory after the call, not in desktop.json. Only where the server is gets saved.
 */
setup("setup:cloud-providers", () =>
  cloud.PROVIDERS.map((p) => ({ id: p.id, name: p.name, signIn: !!p.signIn, signInUrl: p.signInUrl, billingUrl: p.billingUrl })));

/** "Sign in with DigitalOcean": the browser signs in and comes back with a token for setup. */
let signingIn = null;
setup("setup:cloud-sign-in", async () => {
  signingIn?.cancel();
  const handle = doSignIn.signIn({ openExternal: (url) => shell.openExternal(url) });
  signingIn = handle;
  try {
    const token = await handle.done;
    win?.show();
    win?.focus();
    return { ok: true, token };
  } catch (err) {
    return { ok: false, error: err.message, cancelled: !!err.cancelled };
  } finally {
    if (signingIn === handle) signingIn = null;
  }
});
setup("setup:cloud-sign-in-cancel", () => { signingIn?.cancel(); return { ok: true }; });

/**
 * A token the person just copied, if it looks like this provider's: checked only while the token
 * screen asks (when its window comes back into focus), and nothing else on the clipboard is kept.
 */
setup("setup:clipboard-token", async (providerId) => {
  try {
    // newer Electron reads the clipboard asynchronously
    const text = String((await clipboard.readText()) ?? "").trim();
    return cloud.provider(providerId).looksLikeToken(text) ? text : null;
  } catch {
    return null;
  }
});

/** The sizes the setup page offers, per location, with the nearest location and the recommended size. */
setup("setup:cloud-plans", async (providerId, token) => {
  try {
    const r = await cloud.plans(String(token || "").trim(), { provider: providerId });
    const choices = Object.fromEntries(r.locations.map((l) => [l.name, cloud.sizeChoices(r.plans, l.name)]));
    const locations = r.locations.filter((l) => choices[l.name].length);
    return { ok: true, currency: r.currency, locations, choices, nearest: cloud.nearestLocation(locations) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

const pendingFor = (server) => ({ provider: server.provider, id: server.id, name: server.name, ip: server.ip, location: server.location, type: server.type });

/**
 * A server that was created but didn't finish setting up keeps its setup key here (`cloudPending`),
 * even across restarts: only that key can make its first account, so "Keep waiting" (`resume`, the
 * server's id) picks it up again instead of leaving it unusable. When it's done, the setup page
 * opens Bubble AI itself (setup:open), after the RustDesk step if there is one.
 */
setup("setup:cloud-create", async (providerId, token, { type, location, account, device: asDevice = false, resume = null } = {}) => {
  const pending = resume != null && config.cloudPending?.server?.id === resume ? config.cloudPending : undefined;
  const which = pending ? (pending.server.provider ?? "hetzner") : providerId;
  try {
    const r = await cloud.createWisp(
      { provider: which, token: String(token || "").trim(), type, location, account },
      { onStep: (step) => mainWin()?.webContents.send("setup:cloud-step", step), resume: pending },
    );
    const { id, name, ip } = r.server;
    config.cloudPending = undefined;
    switchTo({ mode: "remote", hubUrl: r.url, device: !!asDevice, cloud: { provider: which, id, name, ip, location: r.server.location, type: r.server.type } });
    signInOnOpen(r.url, r.session);
    // a signed-in token is only for setup; end it now rather than in an hour
    if (cloud.provider(which).signIn) doSignIn.revoke(String(token || "").trim());
    return { ok: true, url: r.url };
  } catch (err) {
    if (err.server && err.key) {
      config.cloudPending = { server: pendingFor(err.server), key: err.key };
      pendingCloudOpen = true;
      save();
      refresh();
    }
    return { ok: false, error: err.message, server: err.server ? pendingFor(err.server) : null };
  }
});

setup("setup:cloud-keep", () => {
  keepPendingCloud();
  return connect();
});

setup("setup:cloud-delete", async (providerId, token, id) => {
  const which = config.cloudPending?.server?.id === id ? (config.cloudPending.server.provider ?? "hetzner") : providerId;
  try {
    await cloud.deleteServer(String(token || "").trim(), id, { provider: which });
    if (config.cloudPending?.server?.id === id) {
      config.cloudPending = undefined;
      pendingCloudOpen = false;
      save();
      refresh();
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

/**
 * RustDesk, offered when agents will use this computer: installed here (asked on the page), its
 * ID saved in node.json so the device shows it on its page.
 */
setup("setup:rustdesk-status", () => ({ installed: false, id: null }));
setup("setup:rustdesk-install", () => ({ ok: false, error: "Configure and sign into your own remote-desktop app. Bubble AI does not install or control it." }));

/** The account was made by the app, so hand its session to the web app when the hub first opens. */
function signInOnOpen(url, session) {
  ensureWindow();
  const w = win;
  const origin = new URL(url).origin;
  w.webContents.once("did-finish-load", () => {
    if (w.isDestroyed?.() || !onOrigin(w.webContents.getURL(), origin)) return;
    w.webContents.executeJavaScript(`localStorage.setItem("wisp.token", ${JSON.stringify(session)}); location.hash = "#/welcome/intro"; location.reload();`);
  });
}

/** Leave the current server for another: stop what this app runs for it first. */
function switchTo(next) {
  // the old server's chats, and anything about to open in one, go before its address does
  chatWindows.closeAll();
  computerWindows.closeAll();
  pointer.cancel();
  askBubble.forget();
  // what was shown for the old server isn't the next one's, nor is a screen shared from one of its small chats
  teach.quit();
  work.stop();
  pendingLaunch = null;
  launchReady = null;
  signedIn = null;
  workspaceState = null;
  deviceOnline = false;
  stopWaiting();
  if (config.mode === "local" && next.mode !== "local") hub.stop();
  if (deviceBy === "app") device.stop();
  deviceBy = "";
  deviceError = "";
  hubOrigin = null;
  wake.check();
  Object.assign(config, next);
  save();
}

setup("setup:retry", () => connect());

ipcMain.on("desktop:focus", (e) => {
  if (fromHub(e)) showWindow();
});
ipcMain.on("badge", (_e, n) => {
  const count = Math.max(0, Math.floor(Number(n) || 0));
  app.setBadgeCount?.(count);
  if (process.platform === "darwin") app.dock?.setBadge(count ? String(count) : "");
});
ipcMain.handle("desktop:info", async () => {
  const connected = await readDeviceStatus();
  const n = engine.readNodeConfig();
  // which of the devices in Bubble AI this computer is, or null when it isn't one
  return { version: desktopVersion(app), platform: process.platform, device: connected, nodeId: (deviceHere(n) && n.nodeId) || null };
});
// A setup screen that couldn't open because commands are off here: the page asks for the question, on this computer only.
ipcMain.handle("commands:allow", (e) => (fromHub(e) && deviceHere(engine.readNodeConfig()) ? (engine.readNodeConfig().ownCommands === true ? true : setOwnCommands(true)) : false));
// Forgot password, only for the server on this computer and only from its own page. A server somewhere else
// never gets a code: it could be for the one here.
const atOwnServer = (e) => fromHub(e) && engine.sameOrigin(hubOrigin, LOCAL_HUB);
let resetting = null;
ipcMain.handle("password:reset", async (e) => {
  if (!atOwnServer(e)) return null;
  const ask = async (box) => (await dialog.showMessageBox(mainWin(), box)).response;
  resetting ??= passwordReset
    .reset({ dirs: engine.localDataDirs(config.wispDir), server: LOCAL_HUB, prove: () => passwordReset.proven({ systemPreferences, ask }) })
    .finally(() => (resetting = null));
  const answer = await resetting;
  // they may have gone to another server while the question was up
  return atOwnServer(e) ? answer : null;
});
// Microphone for calls: macOS asks once, then only System Settings can change the answer.
ipcMain.handle("microphone:status", (e) => (fromChat(e) && process.platform === "darwin" ? systemPreferences.getMediaAccessStatus("microphone") : "unknown"));
ipcMain.handle("microphone:request", async (e) => (fromChat(e) && process.platform === "darwin" ? systemPreferences.askForMediaAccess("microphone") : false));
ipcMain.handle("microphone:open-settings", async (e) => {
  if (!fromChat(e)) return;
  if (process.platform === "darwin") await shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone");
  else if (process.platform === "win32") await shell.openExternal("ms-settings:privacy-microphone");
});
// Call listening on this Mac: the hub's page only, like the microphone.
ipcMain.handle("listen:start", (e, options) => (fromHub(e) && !leaving ? listen.start(options) : null));
ipcMain.handle("listen:audio", (e, id, bytes) => (fromHub(e) ? listen.audio(id, bytes) : false));
ipcMain.on("listen:sent", (e, id) => { if (fromHub(e) && typeof id === "number") listen.sent(id); });
ipcMain.on("listen:stop", (e, id) => { if (fromHub(e) && typeof id === "number") listen.stop(id); });
// Notifications: after "Don't Allow", only the system's own switch turns them back on; open exactly that one.
ipcMain.handle("notifications:open-settings", async (e) => {
  if (!fromHub(e)) return;
  if (process.platform === "darwin") await shell.openExternal("x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=" + identity.bundleId);
  else if (process.platform === "win32") await shell.openExternal("ms-settings:notifications");
});
// First run: "Let your agents use this Mac". Live statuses, an Allow per permission, and the screen
// turns on for agents once they can use it.
const permissionsAsked = new Set();
ipcMain.handle("permissions:status", async (e) => {
  if (!fromHub(e)) return null;
  await askDeviceConsent();
  screenOnByDefault();
  const n = engine.readNodeConfig();
  return { platform: process.platform, name: deviceName(), statuses: permissionStatus(), screenOn: false };
});
ipcMain.handle("permissions:request", async (e, id) => {
  if (!fromHub(e) || !permissions.IDS.includes(id)) return null;
  if (id === "notifications") {
    config.notificationsAsked = true;
    save();
  }
  const how = await permissions.requestPermission(id, { platform: process.platform, systemPreferences, shell, desktopCapturer, notify, asked: permissionsAsked });
  screenOnByDefault();
  return how;
});
ipcMain.handle("device:id", (e) => {
  const n = engine.readNodeConfig();
  return fromHub(e) && deviceHere(n) && typeof n.nodeId === "string" ? n.nodeId : null;
});
/**
 * "Agents can use this Mac", from its page in Bubble AI. Off works at once. On is a yes someone at this
 * computer has to give in the app's own question: the page comes from the hub, which must never be able
 * to put agents back on a computer its person took them off.
 */
async function setPaused(paused) {
  const now = () => !!engine.readNodeConfig().paused;
  if (typeof paused !== "boolean" || !deviceHere(engine.readNodeConfig()) || paused === now()) return now();
  if (!paused) {
    const yes = await work.question("Let agents use this computer again?", "Let them");
    if (!yes || !deviceHere(engine.readNodeConfig())) return now();
  }
  setDeviceFlag("paused", paused);
  return paused;
}
ipcMain.handle("device:pause", (e, paused) => (fromHub(e) ? setPaused(paused) : !!engine.readNodeConfig().paused));
/**
 * Full access to this computer for one agent, asked in the app's own question. Resolves to how long it
 * was given for ("job", "off": until it's turned off) or null. The device sees the change and tells the hub.
 */
let askingFullAccess = false;
ipcMain.handle("device:full-access", async (e, o) => {
  const w = fromHub(e) && deviceHere(engine.readNodeConfig()) ? fullAccess.wanted(o) : null;
  if (!w || askingFullAccess) return null;
  askingFullAccess = true;
  try {
    const q = fullAccess.question(w);
    // not on the window that asked: it shows the hub's page, which could cover a sheet on it
    const { response } = await askInDialog(q.box);
    const until = q.until(response);
    const now = engine.readNodeConfig();
    if (!until || !deviceHere(now)) return null;
    engine.writeNodeConfig({ fullAccess: fullAccess.given(now.fullAccess, w, until) });
    return until;
  } finally {
    askingFullAccess = false;
  }
});
ipcMain.handle("removal:available", (e) => (fromHub(e) ? canRemove() : false));
ipcMain.handle("removal:open", async (e) => {
  if (fromHub(e) && (await canRemove())) showRemovalWindow();
});
ipcMain.handle("updates:status", (e) => (fromHub(e) ? updater.status() : null));
ipcMain.handle("updates:check", (e) => (fromHub(e) ? updater.checkQuietly() : null));
ipcMain.handle("updates:restart", (e) => (fromHub(e) ? updater.restart() : null));
// the same from the app's own This computer window, which isn't the hub's page
ipcMain.handle("this-computer:updates-status", (e) => (fromThisComputer(e) ? updater.status() : null));
ipcMain.handle("this-computer:updates-check", (e) => (fromThisComputer(e) ? updater.checkQuietly() : null));
ipcMain.handle("this-computer:updates-restart", (e) => (fromThisComputer(e) ? updater.restart() : null));
// Settings › Devices and Settings › About: everything the menu bar icon used to hold, read and changed here
const desktopSettings = createDesktopSettings({
  platform: process.platform,
  config, save, refresh, hubLine, deviceLine,
  hubOrigin: () => hubOrigin,
  addresses: () => reachableAddresses(PORT),
  node: () => engine.readNodeConfig(),
  deviceRunning: () => device.running(),
  deviceBy: () => deviceBy,
  deviceWaiting: () => deviceWaiting,
  deviceHere: () => deviceHere(engine.readNodeConfig()),
  connectDevice: () => startDevice(),
  disconnectDevice: () => stopDevice(),
  setPaused,
  name: identity.name,
  shortcuts, privacy, wake,
  // apps an agent always may use, as its person said on the app's own question
  allowed: work.allowed,
  openSeen: () => seenWindow.open(),
  // in the app's own question window, not on the window that asked: that one shows the hub's page, which could
  // cover a sheet on it, or raise one just as its person presses Return
  ask: (question, signal) => work.question(question, undefined, signal),
  pendingCloud: () => showPendingCloud(),
  anotherServer: () => showAnotherServer(),
  showLogs: () => shell.openPath(logDir),
  copy: (text) => clipboard.writeText(text),
  buddy,
});
ipcMain.handle("desktop-settings:state", async (e) => {
  if (fromHub(e)) return desktopSettings.state();
  if (!chatWindows.fromWindow(e)) return null;
  // a small chat hears only what its message box shows: Point and Chat's keys, and whether pictures go out
  return { shortcuts: { list: shortcuts.list().filter((s) => s.name === "point"), recording: null }, privacy: { pictures: privacy.state().pictures } };
});
/** Who is asking: the hub's page can't loosen anything by itself, so the app asks its person. Its choosers go on the window that asked. */
const askedByHub = () => ({ page: true, window: mainWin() });
ipcMain.handle("desktop-settings:act", (e, action, value) => (fromHub(e) ? desktopSettings.act(action, value, askedByHub()) : null));
desktopSettings.onChange(() => {
  mainWin()?.webContents.send("desktop-settings:changed");
  chatWindows.broadcast("desktop-settings:changed");
  // the menu shows Point and Chat's keys
  refresh();
});
// the same switches from the app's own This computer window, whatever the server or sign-in
ipcMain.handle("this-computer:state", (e) => (fromThisComputer(e) ? desktopSettings.state() : null));
ipcMain.handle("this-computer:act", (e, action, value) => (fromThisComputer(e) ? desktopSettings.act(action, value, { page: false, window: thisComputerWin }) : null));
// the workspace page says whether someone is signed in (an older hub's page never says, nor that it's ready: This computer then)
ipcMain.on("desktop:signed-in", (e, on) => {
  if (!fromHub(e) || typeof on !== "boolean") return;
  signedIn = on;
  wake.check();
  if (on) askBubble.nowReady();
  else askBubble.forget();
});
// the workspace says how its load is going; until it says "ready", Settings goes to the This computer window (an older hub's page never says, and its Settings lacks this computer's switches)
ipcMain.on("desktop:workspace", (e, state) => {
  if (fromHub(e) && ["loading", "ready", "failed"].includes(state)) workspaceState = state;
  askBubble.nowReady();
});
// the page sends its agents as soon as it's up (buddy.cjs): one from before 0.1.24 without the third value, which every later one gives
ipcMain.on("buddy:agents", (e, _agents, _lead, on) => {
  if (!fromHub(e) || olderServer === (on === undefined)) return;
  olderServer = on === undefined;
  if (!olderServer) return;
  // what was begun before it was known
  if (pointer.isOpen()) {
    pointer.cancel();
    updateFirst("Point and Chat");
  }
  if (chatWindows.count()) {
    chatWindows.closeAll();
    showWindow();
  }
  const asked = pendingLaunch;
  pendingLaunch = null;
  if (asked) openChatWindow(asked);
});
// the "couldn't reach the hub" screen's way to this computer's switches
ipcMain.on("desktop:this-computer", (e) => {
  if (fromChat(e)) showThisComputer();
});
setup("setup:this-computer", () => showThisComputer());
ipcMain.handle("desktop:connect-device", async (e, claim) => (fromHub(e) && (await desktopSettings.connectAsked(askedByHub())) ? startDevice({ confirmed: !!claim, claim: claim && typeof claim.token === "string" ? { token: claim.token, name: String(claim.name || ""), nodeId: typeof claim.nodeId === "string" ? claim.nodeId : undefined } : null }) : null));

// ---------------------------------------------------------------- lifecycle

/** A file saved into Downloads: the Dock's Downloads stack bounces (macOS); a failure says so. */
function downloaded(file, ok) {
  if (ok) app.dock?.downloadFinished?.(file);
  else notify("Couldn’t save the file", path.basename(file));
}

// the web app's Download: the bytes come over, get a free name in Downloads, and the page hears the name it got (or null)
ipcMain.handle("file:save", async (e, name, bytes) => {
  // a screenshot from the floating computer window's menu is saved the same way
  const data = fromChat(e) || computerWindows.fromWindow(e) ? downloads.toBuffer(bytes) : null;
  if (!data) return null;
  try {
    const file = await downloads.saveFile(app.getPath("downloads"), name, data);
    downloaded(file, true);
    return path.basename(file);
  } catch {
    return null;
  }
});

app.whenReady().then(async () => {
  // before any page is loaded: none of them ever gets the screen or the computer's sound
  guardPages(session.defaultSession, () => hubOrigin, desktopLog);
  // any other download a page starts (a link with `download`) goes straight to Downloads too, never Electron's own panel
  downloads.handleDownloads(session.defaultSession, () => app.getPath("downloads"), downloaded);
  // Do not start or connect while old services are still using the migrated data.
  if (!identity.beta) await migration.migrateServices(() => engine.runtime(config.wispDir));
  if (process.platform === "darwin" && fs.existsSync(ICON)) app.dock?.setIcon(nativeImage.createFromPath(ICON));
  Menu.setApplicationMenu(appMenu());
  void shortcuts.ready();
  // keys another app held may be free by now
  app.on("browser-window-focus", (_e, w) => { if (w === mainWin()) void shortcuts.check(); });
  makeTray();
  buddy.ready();
  // first: a lock or sleep ends both, and the recording says which it was
  teach.ready();
  work.ready();
  wake.ready();
  pointer.ready();
  askBubble.start();
  createWindow();
  startupComplete = true;
  if (config.cloudPending && !config.cloudPending.dismissed) showPendingCloud();
  else connect();
  updater.start();
  // the `bubble-ai` command, as the terminal installers make it: a little later, so it isn't part of starting
  if (app.isPackaged)
    setTimeout(() => void commands.installCommand({ packaged: true, who: identity, home: os.homedir(), logs: logDir, config, save, log: desktopLog, ownPath: engine.loginShellPath }), 5000);
  deviceStatusTimer = setInterval(() => void readDeviceStatus().catch(() => {}), 15_000);
}).catch((err) => {
  dialog.showErrorBox(`Couldn’t start ${identity.name}`, err.message);
  app.quit();
});

app.on("activate", () => { if (startupComplete) showWindow(); });
app.on("window-all-closed", () => {}); // stays in the menu bar
let shutdownAt = 0; // when this Mac last began to log out or shut down
if (process.platform === "darwin") powerMonitor?.on?.("shutdown", () => { shutdownAt = Date.now(); });
const holdQuit = createQuitSave({
  page: () => (mainWin() && onOrigin(win.webContents.getURL(), hubOrigin) ? win.webContents : null),
  quit: () => app.quit(),
  hurry: () => Date.now() - shutdownAt < 60_000,
});
/** The quit was called off: an update that was to go in first couldn't. What was on has ended and stays so; what waits here for its person waits again. */
function stayedOpen() {
  if (!leaving || quitting) return;
  leaving = false;
  wake.ready();
  if (owesWindow) mainWin()?.showInactive();
  owesWindow = false;
}
// the whole computer's shortcuts go back as Bubble AI goes
app.on("will-quit", () => { shortcuts.release(); globalShortcut?.unregisterAll(); });
app.on("before-quit", (event) => {
  if (removalRunning) return event.preventDefault();
  // at once, not when the page has saved (holdQuit, up to four seconds): nothing sees or hears once they quit
  leaving = true;
  wake.stop();
  // the call is the page's own, microphone and all: hung up, not left without its ears should the quit be called off
  if (companion.signal().call) callCommand("end");
  listen.stopAll();
  if (teach.quit("Stopped when Bubble AI was quitting")) owesWindow = true;
  work.stop();
  if (!removing && holdQuit(event)) return;
  if (!removing && updater.installOnQuit(event)) return;
  quitting = true;
  discovery.cancel();
  joinClient.cancel();
  clearInterval(deviceStatusTimer);
  updater.stop();
  buddy.destroy();
  computerWindows.closeAll();
  pointer.quit();
  askBubble.forget();
  eyes.stop();
  hub.stop();
  device.stop();
});
