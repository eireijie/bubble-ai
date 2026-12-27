// Bubble AI desktop: the workspace in its own window, plus what only an app on this computer can do:
// run a hub here, connect this computer as a device for agents (one click, no token to copy), and
// keep both going from the menu bar after the window closes.
const { app, BrowserWindow, Menu, Tray, clipboard, desktopCapturer, dialog, ipcMain, nativeImage, nativeTheme, powerMonitor, session, shell, Notification, systemPreferences } = require("electron");
const permissions = require("./permissions.cjs");
const fullAccess = require("./full-access.cjs");
const { desktopVersion } = require("./version.cjs");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
// It works from the Windows folder, wherever it was started. Not from its own: updating and removing it
// leave a helper running, which would keep that folder in use.
if (process.platform === "win32" && app.isPackaged) process.chdir(process.env.SystemRoot || "C:\\Windows");
// first: which Bubble this is. A beta sets its own folder and port for everything below
const { identity } = (() => { const id = require("./identity.cjs"); return { identity: id.start() }; })();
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
const { onOrigin, isPage, mainFrameUrl, isRemoteDesktopLink, openRemoteDesktop, isObsidianLink } = require("./trust.cjs");
const downloads = require("./downloads.cjs");
const { createQuitSave } = require("./quit-save.cjs");
const { createListenBridge, helperPath } = require("./listen.cjs");
const { handsPath } = require("./hands.cjs");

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
  open: (route) => {
    if (!hubOrigin) return;
    showWindow();
    if (onOrigin(win.webContents.getURL(), hubOrigin)) win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(route)}`);
    else win.loadURL(`${hubOrigin}/${route}`);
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
  send: (event) => mainWin()?.webContents.send("listen:event", event),
  log: (line) => fs.appendFile(path.join(logDir, "listen.log"), `${new Date().toISOString()} ${line}\n`, () => {}),
});

// An agent working in this Mac's apps while you're at it: started here, each app allowed here.
const work = require("./work.cjs")({
  helper: handsPath({ platform: process.platform, packaged: !!app.isPackaged }),
  mainWindow: mainWin,
  origin: () => hubOrigin,
  show: () => { if (!quitting) showWindow(); },
  changed: () => refresh(),
  log: (line) => fs.appendFile(path.join(logDir, "work.log"), `${new Date().toISOString()} ${line}\n`, () => {}),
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
    title: identity.name,
    icon: ICON,
    show: false,
    backgroundColor: "#ffffff",
    ...TITLE_BAR,
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, spellcheck: true, backgroundThrottling: false, additionalArguments: [...(listen.available() ? ["--bubble-listen"] : []), ...(work.available() ? ["--bubble-hands"] : [])] }, // so notifications keep coming while the window is hidden
  }));
  work.watch(win);
  win.once("ready-to-show", () => win?.show());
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
  // already given time to save (quit-save.cjs): what's left is kept on this device, so don't stay open for it
  win.webContents.on("will-prevent-unload", (e) => { if (quitting) e.preventDefault(); });
  // closing the window keeps Bubble AI (and its hub and device) running from the menu bar
  win.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    // a call doesn't go on listening in a window that was closed
    listen.stopAll("The window was closed, so the call stopped listening.");
    work.stop();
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
    if (isExternalAppLink(url)) void openInApp(url);
    else if (/^https?:|^mailto:/.test(url)) shell.openExternal(url);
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
  // a reload, another page or a crashed page ends its call's listening (a hash change doesn't)
  win.webContents.on("did-start-navigation", (details, _url, isInPlace, isMainFrame) => {
    if ((details.isMainFrame ?? isMainFrame) && !(details.isSameDocument ?? isInPlace)) { listen.stopAll(); work.stop(); }
  });
  win.webContents.on("render-process-gone", () => { listen.stopAll(); work.stop(); });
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
  hubOrigin = new URL(url).origin;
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

/** Someone forgot this computer in Bubble AI: it stays out until it's added again (Add there, or the menu here). */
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
  refresh();
  // the code stays optional: "Pick a Screen Code…" in the same menu, never a window that pops up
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
    const { response } = await dialog.showMessageBox({ type: "warning", ...permissions.fullAccessPrompt() });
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
      const { response } = await dialog.showMessageBox({ type: "warning", ...permissions.ownCommandsPrompt() });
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
 * its screen is on for them, unless someone at the device already chose (the tray's checkbox).
 */
function screenOnByDefault() { return false; }

let consentAsking = null;

/**
 * Windows and Linux have no system prompt for agents using the screen, so ask once per device (a
 * second device joining later asks too) before it turns on. Not now leaves it off until the tray's checkbox.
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

/** Where other computers join a server running here: copy it from the menu to send to them. */
function serverAddressItems() {
  if (config.mode !== "local" || !hubOrigin) return [];
  const addrs = reachableAddresses(PORT);
  if (!addrs.length) return [];
  return [
    {
      label: "Copy Bubble AI Address",
      submenu: addrs.map((a) => ({ label: a.replace(/^http:\/\//, ""), click: () => (clipboard.writeText(a), notify("Bubble AI address copied", "Share this address with your other computers.")) })),
    },
  ];
}

function trayMenu() {
  const n = engine.readNodeConfig();
  const running = deviceBy === "service" || device.running();
  const isDevice = running || deviceHere(n);
  return Menu.buildFromTemplate([
    ...work.menu(),
    { label: hubLine(), enabled: false },
    { label: deviceLine(), enabled: false },
    { type: "separator" },
    { label: `Open ${identity.name}`, click: () => (switchingFrom ? returnToServer() : showWindow()) },
    ...serverAddressItems(),
    buddy.menu(),
    { type: "separator" },
    running || deviceWaiting
      ? { label: deviceWaiting ? "Don't Make This Computer a Device" : "Disconnect This Computer for Agents…", enabled: deviceBy !== "service", click: () => stopDevice() }
      : { label: "Connect This Computer for Agents…", enabled: !!hubOrigin, click: () => startDevice() },
    { label: "Let Me Run Commands from Bubble AI", type: "checkbox", visible: isDevice, checked: n.ownCommands === true, click: (i) => void setOwnCommands(i.checked) },
    { label: "Allow Full Access on This Computer", type: "checkbox", visible: isDevice, checked: n.allowFullAccess === true, click: (i) => void setFullAccess(i.checked) },
    { label: "Pause Agents on This Computer", type: "checkbox", visible: isDevice, checked: !!n.paused, click: (i) => setDeviceFlag("paused", i.checked) },
    { type: "separator" },
    ...(config.cloudPending ? [{ label: "Unfinished Cloud Server…", click: () => showPendingCloud() }] : []),
    { label: "Create or Join Another Server…", click: () => showAnotherServer() },
    ...updater.menu(),
    { label: "Update Automatically", type: "checkbox", checked: config.autoUpdate !== false, click: (i) => ((config.autoUpdate = i.checked), save()) },
    { label: "Show Logs", click: () => shell.openPath(logDir) },
    { type: "separator" },
    { label: `Quit ${identity.name}`, accelerator: "CmdOrCtrl+Q", click: () => app.quit() },
  ]);
}

function appMenu() {
  const go = (route) => () => {
    if (!hubOrigin) return;
    showWindow();
    if (onOrigin(win.webContents.getURL(), hubOrigin)) win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(`#/${route}`)}`);
    else win.loadURL(`${hubOrigin}/#/${route}`);
  };
  const mac = process.platform === "darwin";
  return Menu.buildFromTemplate([
    ...(mac
      ? [{ label: identity.name, submenu: [{ role: "about" }, { label: "Check for Updates…", click: () => updater.check() }, { type: "separator" }, { label: "Settings…", accelerator: "Cmd+,", click: go("settings") }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] }]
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
/** Device calls only from the hub the window opened, in its main frame. */
const fromHub = (e) => onOrigin(mainFrameUrl(e, mainWin()) ?? "", hubOrigin);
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
ipcMain.handle("desktop:info", async () => {
  const connected = await readDeviceStatus();
  const n = engine.readNodeConfig();
  // which of the devices in Bubble AI this computer is, or null when it isn't one
  return { version: desktopVersion(app), platform: process.platform, device: connected, nodeId: (deviceHere(n) && n.nodeId) || null };
});
// A setup screen that couldn't open because commands are off here: the page asks for the question, on this computer only.
ipcMain.handle("commands:allow", (e) => (fromHub(e) && deviceHere(engine.readNodeConfig()) ? (engine.readNodeConfig().ownCommands === true ? true : setOwnCommands(true)) : false));
// Microphone for calls: macOS asks once, then only System Settings can change the answer.
ipcMain.handle("microphone:status", (e) => (fromHub(e) && process.platform === "darwin" ? systemPreferences.getMediaAccessStatus("microphone") : "unknown"));
ipcMain.handle("microphone:request", async (e) => (fromHub(e) && process.platform === "darwin" ? systemPreferences.askForMediaAccess("microphone") : false));
ipcMain.handle("microphone:open-settings", async (e) => {
  if (!fromHub(e)) return;
  if (process.platform === "darwin") await shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone");
  else if (process.platform === "win32") await shell.openExternal("ms-settings:privacy-microphone");
});
// Call listening on this Mac: the hub's page only, like the microphone.
ipcMain.handle("listen:start", (e, options) => (fromHub(e) ? listen.start(options) : null));
ipcMain.handle("listen:audio", (e, id, bytes) => (fromHub(e) ? listen.audio(id, bytes) : false));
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
ipcMain.handle("device:pause", async (e, paused) => {
  const now = () => !!engine.readNodeConfig().paused;
  if (!fromHub(e) || typeof paused !== "boolean" || !deviceHere(engine.readNodeConfig()) || paused === now()) return now();
  if (!paused) {
    const { response } = await dialog.showMessageBox(mainWin(), { type: "question", buttons: ["Let Them", "Cancel"], defaultId: 0, cancelId: 1, message: "Let agents use this computer again?" });
    if (response !== 0 || !deviceHere(engine.readNodeConfig())) return now();
  }
  setDeviceFlag("paused", paused);
  return paused;
});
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
    const { response } = await dialog.showMessageBox(mainWin(), q.box);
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
ipcMain.handle("desktop:connect-device", (e, claim) => (fromHub(e) ? startDevice({ confirmed: !!claim, claim: claim && typeof claim.token === "string" ? { token: claim.token, name: String(claim.name || ""), nodeId: typeof claim.nodeId === "string" ? claim.nodeId : undefined } : null }) : null));

// ---------------------------------------------------------------- lifecycle

/** A file saved into Downloads: the Dock's Downloads stack bounces (macOS); a failure says so. */
function downloaded(file, ok) {
  if (ok) app.dock?.downloadFinished?.(file);
  else notify("Couldn’t save the file", path.basename(file));
}

// the web app's Download: the bytes come over, get a free name in Downloads, and the page hears the name it got (or null)
ipcMain.handle("file:save", async (e, name, bytes) => {
  const data = fromHub(e) ? downloads.toBuffer(bytes) : null;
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
  if (!identity.beta) await migration.migrateServices(() => engine.runtime(config.wispDir));
  if (process.platform === "darwin" && fs.existsSync(ICON)) app.dock?.setIcon(nativeImage.createFromPath(ICON));
  Menu.setApplicationMenu(appMenu());
  makeTray();
  buddy.ready();
  work.ready();
  createWindow();
  startupComplete = true;
  if (config.cloudPending && !config.cloudPending.dismissed) showPendingCloud();
  else connect();
  updater.start();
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
app.on("before-quit", (event) => {
  if (removalRunning) return event.preventDefault();
  if (!removing && holdQuit(event)) return;
  if (!removing && updater.installOnQuit(event)) return;
  quitting = true;
  discovery.cancel();
  joinClient.cancel();
  clearInterval(deviceStatusTimer);
  updater.stop();
  buddy.destroy();
  listen.stopAll();
  work.stop();
  hub.stop();
  device.stop();
});
