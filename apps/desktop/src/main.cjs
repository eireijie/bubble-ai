// Bubble AI desktop: the workspace in its own window, plus what only an app on this computer can do:
// run a hub here, connect this computer as a device for agents (one click, no token to copy), and
// keep both going from the menu bar after the window closes.
const { app, BrowserWindow, Menu, Tray, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, nativeImage, nativeTheme, screen, session, shell, Notification, systemPreferences } = require("electron");
const permissions = require("./permissions.cjs");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const migration = require("./migration.cjs").createMigration({ appData: app.getPath("appData") });
app.setName("Bubble AI");
const migrated = migration.prepare();
fs.mkdirSync(migrated.userData, { recursive: true });
app.setPath("userData", migrated.userData);
const engine = require("./engine.cjs");
const { GITHUB_URL } = require("./repo.cjs");
const { isPairingLink, registerProtocols } = require("./protocol.cjs");
const cloud = require("./cloud.cjs");
const doSignIn = require("./cloud-providers/do-sign-in.cjs");
const rustdesk = require("./rustdesk.cjs");
const { hasBattery } = require("./machine.cjs");
const screenCode = require("./screen-code.cjs");
const { reachableAddresses } = require("./addresses.cjs");
const { Discovery, JoinClient } = require("./join.cjs");
const { createRemoval, WORD: REMOVAL_WORD } = require("./removal.cjs");
const { onOrigin, isPage, mainFrameUrl, isRemoteDesktopLink, isObsidianLink } = require("./trust.cjs");
const downloads = require("./downloads.cjs");
const { createDesktopSettings } = require("./desktop-settings.cjs");
const launcherMenu = require("./launcher-menu.cjs");
const { createChatWindows, handoffReplies, routeChat } = require("./chat-windows.cjs");
const { createPointAndChat } = require("./point-and-chat.cjs");
const { windowBounds } = require("./window-bounds.cjs");

// links that hand off to another app on this computer: remote desktop apps, and Obsidian for the vault
const isExternalAppLink = (url) => isRemoteDesktopLink(url) || isObsidianLink(url);

const PORT = Number(process.env.PORT || 4747);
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
} catch {}
const save = () => {
  fs.mkdirSync(path.dirname(CONFIG), { recursive: true });
  fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2), { mode: 0o600 });
};

/** @type {BrowserWindow | null} */
let win = null;
/** The main window while it's alive: null once it's gone (a page's window.close() destroys it). */
const mainWin = () => (win && !win.isDestroyed?.() ? win : null);
/** @type {Tray | null} */
let tray = null;
let quitting = false;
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
  config, save, mainWindow: mainWin, refresh,
  open: (route) => openRoute(route),
  // a click on the bubble: the same launcher as the menu bar icon, over the bubble
  launcher: (w) => Menu.buildFromTemplate(launcherItems()).popup({ window: w }),
  dropped: (agentId, files) => openChatWindow({ agentId, files }),
});
// small single-chat windows: popped out of the main window, or opened from the launcher
const chatWindows = createChatWindows({
  BrowserWindow, screen, ipcMain,
  preload: path.join(__dirname, "preload.cjs"), icon: ICON, platform: process.platform,
  config, save,
  origin: () => hubOrigin,
  fromMain: (e) => fromHub(e),
  // Expand: the same chat in the main window, at the same place in it (a thread, a message)
  openInMain: ({ channelId, route, replies }) => openInMain({ channelId, route, replies }),
  openExternal: (url) => shell.openExternal(url),
  background: () => (nativeTheme?.shouldUseDarkColors ? "#191919" : "#ffffff"),
});

const logDir = app.getPath("logs");
const updater = require("./updater.cjs").createUpdater({
  app,
  shell,
  notify: (title, body) => notify(title, body),
  refresh: () => refresh(),
  log: (line) => fs.appendFile(path.join(logDir, "updates.log"), `${new Date().toISOString()} ${line}\n`, () => {}),
  enabled: () => config.autoUpdate !== false,
});
const hub = new engine.Child("hub", logDir, () => refresh());
const device = new engine.Child("device", logDir, () => {
  deviceOnline = false;
  if (device.state === "rejected") deviceRejected();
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
registerProtocols(app);

app.setAboutPanelOptions?.({ applicationName: "Bubble AI", copyright: "Apache-2.0", website: GITHUB_URL });

// ---------------------------------------------------------------- window

/**
 * No grey title bar: on a Mac the traffic lights sit inside the sidebar (the page leaves room for
 * them and makes its top strip draggable); on Windows the window buttons float over the page's
 * top-right corner, coloured to match it, in a strip the page leaves free along its top (Windows'
 * usual 32px title bar), so nothing in the page sits under them. Linux keeps its own frame, since
 * window managers there draw very different ones.
 */
const TITLE_BAR =
  process.platform === "darwin" ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 20, y: 32 } }
  : process.platform === "win32" ? { titleBarStyle: "hidden", titleBarOverlay: { color: "#ffffff", symbolColor: "#1b1a22", height: 32 } }
  : {};

// the page tells us its colours so the Windows buttons blend in, light or dark
ipcMain.on("titlebar:colors", (e, bg, fg) => {
  if (process.platform !== "win32" || !mainWin() || e.sender !== win.webContents) return;
  if (typeof bg !== "string" || typeof fg !== "string" || !/^#[0-9a-f]{6}$/i.test(bg) || !/^#[0-9a-f]{6}$/i.test(fg)) return;
  try { win.setTitleBarOverlay({ color: bg, symbolColor: fg }); } catch {}
});

function createWindow() {
  const b = config.bounds;
  const w = (win = new BrowserWindow({
    width: b?.width ?? 1280,
    height: b?.height ?? 820,
    x: b?.x,
    y: b?.y,
    minWidth: 880, // narrower and the web app switches to its phone layout (767px)
    minHeight: 520,
    title: "Bubble AI",
    icon: ICON,
    show: false,
    backgroundColor: "#ffffff",
    ...TITLE_BAR,
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, spellcheck: true, backgroundThrottling: false }, // so notifications keep coming while the window is hidden
  }));
  win.once("ready-to-show", () => win?.show());
  // a new page (a reload, another server) starts over; in-page and hash changes don't
  w.webContents.on("did-navigate", () => { if (win === w) workspaceState = null; });
  const remember = () => {
    if (!win || win.isMinimized() || win.isFullScreen()) return;
    config.bounds = win.getNormalBounds();
    save();
  };
  win.on("resize", remember);
  win.on("move", remember);
  // closing the window keeps Bubble AI (and its hub and device) running from the menu bar
  win.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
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
    win = null;
    if (quitting || removing) return;
    setTimeout(() => { if (!win && !quitting && !removing) showWindow(); }, 0);
  };
  w.webContents.once("destroyed", gone);
  w.once("closed", gone);
  win.webContents.setWindowOpenHandler(({ url }) => {
    // about:blank: setup opens a window first (browsers only allow that right on the click), then points it at a computer's screen
    if (onOrigin(url, hubOrigin) || url === "about:blank") return { action: "allow" };
    // a device page's Open for RustDesk, AnyDesk and the like opens that app on this computer
    if (/^https?:|^mailto:/.test(url) || isExternalAppLink(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  // a window Bubble AI opened only ever shows Bubble AI; anything else goes to the browser
  win.webContents.on("did-create-window", (child) => {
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
  win.webContents.on("will-navigate", (e, url) => {
    if (isPage(url, SETUP_PAGE) || onOrigin(url, hubOrigin)) return;
    e.preventDefault();
    if (/^https?:/.test(url) || isExternalAppLink(url)) shell.openExternal(url);
  });
  win.webContents.on("did-fail-load", (_e, code, desc, url) => {
    if (code === -3 || removing || !onOrigin(url, hubOrigin)) return; // -3: aborted by a navigation
    showSetup({ step: "unreachable", hubUrl: hubOrigin, error: desc });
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
    chatWindows.closeAll();
    signedIn = null;
    workspaceState = null;
  }
  hubOrigin = next;
  buddy.connect(hubOrigin);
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

/** Find or start the hub for the saved choice, then show it. */
async function connect(restartDevice = false) {
  if (config.mode === "remote" && config.hubUrl) {
    hubBy = "remote";
    if (!(await engine.hubUp(config.hubUrl))) return showSetup({ step: "unreachable", hubUrl: config.hubUrl });
    openHub(config.hubUrl);
    return restartDevice ? startDevice({ confirmed: true }) : startDeviceIfWanted();
  }
  if (config.mode !== "local") return showSetup();

  const started = await startLocalHub(() => showSetup({ step: "starting" }));
  if (started.problem) return showSetup({ step: "create", ...started });
  // a new Bubble AI here: its setup link, so making the first account doesn't ask for the code
  const setupCode = engine.localSetupCode(config.wispDir);
  openHub(LOCAL_HUB, setupCode ? `#/setup/${setupCode}` : openOnboarding ? "#/welcome/intro" : "");
  openOnboarding = false;
  startDeviceIfWanted();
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

async function startDevice({ quiet = false, confirmed = false, claim = null } = {}) {
  deviceError = "";
  if (!hubOrigin) return;
  const service = await engine.serviceRunning("node");
  // a device card in Bubble AI that never connected: this computer becomes that device
  if (claim?.token) {
    if (device.running()) await stopAndWait();
    engine.writeNodeConfig({ hub: hubOrigin, token: claim.token, nodeId: undefined, name: claim.name || deviceName() });
    deviceBy = "";
  }
  let cfg = engine.readNodeConfig();
  const sameHub = cfg.hub && cfg.token && sameOrigin(cfg.hub, hubOrigin);
  if (service && sameHub && !claim && quiet) {
    deviceBy = "service";
    config.device = true;
    save();
    return refresh();
  }
  const found = needs();
  if (!service && found.problem) return fail(found.problem);

  if (cfg.hub && cfg.token && !sameHub && !confirmed) {
    const { response } = await dialog.showMessageBox(win, {
      type: "question",
      buttons: ["Connect to this Bubble AI", "Cancel"],
      defaultId: 0,
      cancelId: 1,
      message: "This computer is a device of another Bubble AI",
      detail: `It's set up for ${cfg.hub}. Connecting it to ${hubOrigin} instead disconnects it from there.`,
    });
    if (response !== 0) return;
  }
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
  device.start(found.node, found.wispDir, ["node", "start"], { ...found.env, BUBBLE_EXIT_IF_REJECTED: "1", BUBBLE_EXIT_IF_REPLACED: "1" });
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

/**
 * The hub turned this computer's device token down (it was removed there, or the token is from an
 * old setup): forget it and add this computer again for whoever is signed in, instead of staying dead.
 */
function deviceRejected() {
  device.state = "stopped";
  deviceBy = "";
  engine.writeNodeConfig({ token: undefined });
  if (config.device && hubOrigin) waitForSignIn();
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
  // A server switch or disconnect during the request invalidates its result.
  if (hubOrigin !== origin || engine.readNodeConfig().token !== cfg.token) return false;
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
const sameOrigin = (a, b) => {
  try {
    const x = new URL(a);
    const y = new URL(b);
    const host = (h) => (h === "127.0.0.1" ? "localhost" : h);
    return x.protocol === y.protocol && host(x.hostname) === host(y.hostname) && x.port === y.port;
  } catch {
    return false;
  }
};

/**
 * This computer is a device of the Bubble AI in the window: chosen here, with a token for it in
 * node.json. Whichever process runs it (the app's, the service, one left from earlier) reads the
 * screen and pause switches from there every second, so they work for all of them.
 */
const deviceHere = (n) => !!(config.device && n.token && hubOrigin && sameOrigin(n.hub, hubOrigin));

/** Screen sharing and pausing live in node.json, which a running device picks up on its own. */
function setDeviceFlag(key, on) {
  engine.writeNodeConfig(key === "shareScreen" ? { shareScreen: on, noScreen: on ? undefined : engine.readNodeConfig().noScreen } : { [key]: on });
  refresh();
  // the code stays optional: Settings › Devices › Screen code, never a window that pops up
}

/** Which of the first run's permissions this computer gave Bubble AI. */
const permissionStatus = () => permissions.permissionStatus({ platform: process.platform, systemPreferences, notificationsAsked: !!config.notificationsAsked });

/**
 * Once agents can see and use this computer (a Mac allowed Screen Recording and Accessibility),
 * its screen is on for them, unless someone at the device already chose (its switch in Settings › Devices).
 */
function screenOnByDefault() {
  if (!permissions.screenShouldTurnOn({ platform: process.platform, node: engine.readNodeConfig(), perms: permissionStatus() })) return false;
  engine.writeNodeConfig({ shareScreen: true });
  refresh();
  return true;
}

let consentAsking = null;

/**
 * Windows and Linux have no system prompt for agents using the screen, so ask once per device (a
 * second device joining later asks too) before it turns on. Not now leaves it off until its switch in Settings › Devices.
 */
function askDeviceConsent() {
  const kind = permissions.consentNeeded({ platform: process.platform, node: engine.readNodeConfig() });
  if (!kind) return Promise.resolve();
  consentAsking ??= (async () => {
    try {
      const { buttons, ...text } = permissions.consentPrompt(kind);
      const { response } = await dialog.showMessageBox(win, { type: "question", buttons, defaultId: 0, cancelId: 1, ...text });
      const yes = response === 0;
      // a screen an older version turned on without asking stays on only on a yes
      engine.writeNodeConfig(kind === "existing" ? { screenConsent: yes, shareScreen: yes } : { screenConsent: yes });
      if (kind === "existing") refresh();
    } catch {
      // no answer, no consent: asked again next time
    } finally {
      consentAsking = null;
    }
  })();
  return consentAsking;
}

/** @type {BrowserWindow | null} */
let codeWin = null;
let codeSaved = false;

/** Pick (or change) the code that opens this screen from Bubble AI, in a small window of its own. */
function showCodeWindow(change) {
  if (codeWin) return codeWin.focus();
  codeSaved = false;
  codeWin = new BrowserWindow({
    width: 420,
    height: 540,
    useContentSize: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title: change ? "Change Screen Code" : "Screen Code",
    icon: ICON,
    show: false,
    backgroundColor: nativeTheme?.shouldUseDarkColors ? "#191919" : "#ffffff",
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, spellcheck: false },
  });
  codeWin.setMenuBarVisibility(false);
  codeWin.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  codeWin.webContents.on("will-navigate", (e) => e.preventDefault());
  codeWin.once("ready-to-show", () => codeWin?.show());
  codeWin.on("closed", () => {
    codeWin = null;
    if (!codeSaved && !change && !engine.readNodeConfig().screenCode)
      notify("No code for this screen", "Your Bubble AI sign-in alone opens it. Pick one in Settings › Devices › Screen code.");
  });
  codeWin.loadFile(path.join(__dirname, "screen-code.html"), { query: { state: JSON.stringify({ change }) } });
}

// only the code window can save a code; the code itself is hashed here and goes nowhere else
ipcMain.handle("screen-code:save", (e, input) => {
  if (!codeWin || e.sender !== codeWin.webContents) return null;
  const r = screenCode.pick(input);
  if (r.error) return { error: r.error };
  engine.writeNodeConfig({ screenCode: r.screenCode });
  codeSaved = true;
  notify("Screen code saved", `You'll enter this ${r.screenCode.kind === "pin" ? "PIN" : "password"} in Bubble AI to watch this screen.`);
  codeWin.close();
  refresh();
  return { ok: true };
});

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
    title: "Remove Bubble AI",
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
    removalEngine().finish();
    app.quit();
    setTimeout(() => app.exit(0), 8000).unref();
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

/** Point and Chat's keys, once the whole computer's shortcut was had (null: another app holds them). */
let pointAndChatKeys = null;
const dotIcon = launcherMenu.dotIcons(nativeImage);

/** The one launcher menu, for the menu bar icon and the desktop bubble alike. */
function launcherItems() {
  const bubble = buddy.state();
  return launcherMenu.launcherTemplate({
    platform: process.platform,
    agents: hubOrigin ? buddy.agents() : [],
    bubble: { available: bubble.available, shown: bubble.shown },
    pointAndChatKeys,
    icon: dotIcon,
    on: {
      pointAndChat: () => pointAndChat(),
      voiceChat: () => openChatWindow({ agentId: buddy.agentId(), call: true }),
      openAgent: (id) => openChatWindow({ agentId: id }),
      toggleBubble: (show) => buddy.set({ shown: show }),
      openApp: () => (switchingFrom ? returnToServer() : showWindow()),
      openSettings: () => openSettings(),
      quit: () => app.quit(),
    },
  });
}

function trayMenu() {
  return Menu.buildFromTemplate(launcherItems());
}

const desktopLog = (line) => fs.appendFile(path.join(logDir, "desktop.log"), `${new Date().toISOString()} ${line}\n`, () => {});

/** "Screenshot 2026-12-23 at 14.05.09.png", the way the systems name their own. */
function shotName(at = new Date()) {
  const two = (n) => String(n).padStart(2, "0");
  return `Screenshot ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} at ${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())}.png`;
}

// Point and Chat: point at part of the screen, and a pinned chat opens beside it with that picture attached
const pointer = createPointAndChat({
  BrowserWindow, screen, desktopCapturer, systemPreferences, dialog, shell, ipcMain,
  platform: process.platform,
  preload: path.join(__dirname, "preload.cjs"),
  page: path.join(__dirname, "point-and-chat.html"),
  // Windows reports physical pixels; Electron places windows in DIPs
  windowBounds: () => windowBounds({ platform: process.platform, toDip: (r) => (process.platform === "win32" && screen.screenToDipRect ? screen.screenToDipRect(null, r) : r) }),
  activate: () => app.focus?.({ steal: true }),
  onCapture: ({ png, rect }) => openChatWindow({ agentId: buddy.agentId(), files: [{ name: shotName(), type: "image/png", data: png }] }, { near: rect, pin: true }),
  log: desktopLog,
});

function pointAndChat() {
  if (!hubOrigin) return showWindow();
  void pointer.start();
}

/** A chat the launcher asked for, in a small window of its own (the one already open for it comes forward). */
function openChatWindow(request, opts = {}) {
  if (!hubOrigin) return showWindow();
  chatWindows.open(launchRequest(request), opts);
}

/**
 * A chat in the main window: an agent's (its DM), or one chat, maybe as a call, maybe with files
 * attached. The window's page takes it (launcher:take) as soon as it can, so one that is still
 * loading doesn't miss it.
 */
let pendingLaunch = null;
function openInMain(request) {
  if (!hubOrigin) return showWindow();
  pendingLaunch = launchRequest(request);
  showWindow();
  const w = mainWin();
  if (w && onOrigin(w.webContents.getURL(), hubOrigin)) w.webContents.send("launcher:pending");
}

/** Only what a page needs to open the chat: ids, a call, files, and (from Expand) the place in that chat and its composers' picked replies. */
function launchRequest({ agentId = null, channelId = null, call = false, files = null, route = null, replies = null } = {}) {
  const chat = typeof channelId === "string" ? channelId : null;
  const picked = chat ? handoffReplies({ replies }) : [];
  return {
    ...(picked.length ? { replies: picked } : {}),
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
  return r;
});

function appMenu() {
  const go = (route) => () => { if (hubOrigin) openRoute(`#/${route}`); };
  const mac = process.platform === "darwin";
  return Menu.buildFromTemplate([
    ...(mac
      ? [{ label: "Bubble AI", submenu: [{ role: "about" }, { label: "Check for Updates…", click: () => updater.check() }, { type: "separator" }, { label: "Settings…", accelerator: "Cmd+,", click: () => openSettings() }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] }]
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
        { label: "Memory", accelerator: "CmdOrCtrl+2", click: go("vault") },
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
  if (!app.isReady()) return;
  tray?.setContextMenu(trayMenu());
  tray?.setToolTip(`Bubble AI: ${hubLine()}`);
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
      switchTo({ mode: "remote", hubUrl: result.hubUrl, cloud: sameOrigin(result.hubUrl, config.hubUrl ?? "") ? config.cloud : undefined, device: true });
      // hubId lets this computer find its Bubble AI again if the address changes; undefined clears one from an earlier Bubble AI
      engine.writeNodeConfig({ hub: result.hubUrl, token: result.nodeToken, nodeId: result.nodeId, name: deviceName(), hubId: typeof result.hubId === "string" ? result.hubId : undefined });
      joinClient.cancel();
      await connect(true);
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
setup("setup:rustdesk-status", () => ({ installed: rustdesk.installed(), id: engine.readNodeConfig().rustdesk?.id ?? null }));
setup("setup:rustdesk-install", async () => {
  const r = await rustdesk.install();
  if (!r.ok) return r;
  const id = await rustdesk.startAndReadId();
  if (!id) return { ok: false, error: "RustDesk is installed but hasn't shown an ID yet. Open RustDesk once, then press Check again." };
  engine.writeNodeConfig({ rustdesk: { id } });
  return { ok: true, id };
});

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
  pointer.cancel();
  pendingLaunch = null;
  signedIn = null;
  workspaceState = null;
  deviceOnline = false;
  stopWaiting();
  if (config.mode === "local" && next.mode !== "local") hub.stop();
  if (deviceBy === "app") device.stop();
  deviceBy = "";
  deviceError = "";
  hubOrigin = null;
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
ipcMain.handle("desktop:info", async () => ({ version: app.getVersion(), platform: process.platform, device: await readDeviceStatus() }));
// Microphone for calls: macOS asks once, then only System Settings can change the answer.
ipcMain.handle("microphone:status", (e) => (fromChat(e) && process.platform === "darwin" ? systemPreferences.getMediaAccessStatus("microphone") : "unknown"));
ipcMain.handle("microphone:request", async (e) => (fromChat(e) && process.platform === "darwin" ? systemPreferences.askForMediaAccess("microphone") : false));
ipcMain.handle("microphone:open-settings", async (e) => {
  if (!fromChat(e)) return;
  if (process.platform === "darwin") await shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone");
  else if (process.platform === "win32") await shell.openExternal("ms-settings:privacy-microphone");
});
// Notifications: after "Don't Allow", only the system's own switch turns them back on; open exactly that one.
ipcMain.handle("notifications:open-settings", async (e) => {
  if (!fromHub(e)) return;
  if (process.platform === "darwin") await shell.openExternal("x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=ai.bubbleai.desktop");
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
  return { platform: process.platform, name: deviceName(), statuses: permissionStatus(), screenOn: !!n.shareScreen && !n.noScreen };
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
  setDeviceFlag,
  screenCode: (change) => showCodeWindow(change),
  pendingCloud: () => showPendingCloud(),
  anotherServer: () => showAnotherServer(),
  showLogs: () => shell.openPath(logDir),
  copy: (text) => clipboard.writeText(text),
  buddy,
});
ipcMain.handle("desktop-settings:state", (e) => (fromHub(e) ? desktopSettings.state() : null));
ipcMain.handle("desktop-settings:act", (e, action, value) => (fromHub(e) ? desktopSettings.act(action, value) : null));
// the same switches from the app's own This computer window, whatever the server or sign-in
ipcMain.handle("this-computer:state", (e) => (fromThisComputer(e) ? desktopSettings.state() : null));
ipcMain.handle("this-computer:act", (e, action, value) => (fromThisComputer(e) ? desktopSettings.act(action, value) : null));
// the workspace page says whether someone is signed in (an older hub's page never says, nor that it's ready: This computer then)
ipcMain.on("desktop:signed-in", (e, on) => {
  if (fromHub(e) && typeof on === "boolean") signedIn = on;
});
// the workspace says how its load is going; until it says "ready", Settings goes to the This computer window (an older hub's page never says, and its Settings lacks this computer's switches)
ipcMain.on("desktop:workspace", (e, state) => {
  if (fromHub(e) && ["loading", "ready", "failed"].includes(state)) workspaceState = state;
});
// the "couldn't reach the hub" screen's way to this computer's switches
ipcMain.on("desktop:this-computer", (e) => {
  if (fromChat(e)) showThisComputer();
});
setup("setup:this-computer", () => showThisComputer());
ipcMain.handle("desktop:connect-device", (e, claim) => (fromHub(e) ? startDevice({ confirmed: !!claim, claim: claim && typeof claim.token === "string" ? { token: claim.token, name: String(claim.name || "") } : null }) : null));

// ---------------------------------------------------------------- lifecycle

/** A file saved into Downloads: the Dock's Downloads stack bounces (macOS); a failure says so. */
function downloaded(file, ok) {
  if (ok) app.dock?.downloadFinished?.(file);
  else notify("Couldn’t save the file", path.basename(file));
}

// the web app's Download: the bytes come over, get a free name in Downloads, and the page hears the name it got (or null)
ipcMain.handle("file:save", async (e, name, bytes) => {
  const data = fromChat(e) ? downloads.toBuffer(bytes) : null;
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
  // any other download a page starts (a link with `download`) goes straight to Downloads too, never Electron's own panel
  downloads.handleDownloads(session.defaultSession, () => app.getPath("downloads"), downloaded);
  // Do not start or connect while old services are still using the migrated data.
  await migration.migrateServices(() => engine.runtime(config.wispDir));
  if (process.platform === "darwin" && fs.existsSync(ICON)) app.dock?.setIcon(nativeImage.createFromPath(ICON));
  Menu.setApplicationMenu(appMenu());
  pointAndChatKeys = launcherMenu.registerShortcut(globalShortcut, launcherMenu.pointAndChatKeys(process.platform), () => pointAndChat(), desktopLog);
  makeTray();
  buddy.ready();
  createWindow();
  startupComplete = true;
  if (config.cloudPending && !config.cloudPending.dismissed) showPendingCloud();
  else connect();
  updater.start();
  deviceStatusTimer = setInterval(() => void readDeviceStatus().catch(() => {}), 15_000);
}).catch((err) => {
  dialog.showErrorBox("Couldn’t migrate Bubble AI", err.message);
  app.quit();
});

app.on("activate", () => { if (startupComplete) showWindow(); });
app.on("window-all-closed", () => {}); // stays in the menu bar
// the whole computer's shortcuts go back as Bubble AI goes
app.on("will-quit", () => globalShortcut?.unregisterAll());
app.on("before-quit", (event) => {
  if (removalRunning) return event.preventDefault();
  if (!removing && updater.installOnQuit(event)) return;
  quitting = true;
  discovery.cancel();
  joinClient.cancel();
  clearInterval(deviceStatusTimer);
  updater.stop();
  buddy.destroy();
  pointer.cancel();
  hub.stop();
  device.stop();
});
