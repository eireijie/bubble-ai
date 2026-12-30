// The real Mac app (apps/desktop/src/main.cjs, every window its own), started for app.live.ts and pressed by it. What
// would reach past this test is replaced before the app loads: its helpers' paths (guard.cjs stands there),
// the engine's own look at the screen, the system's window list, the microphone, whole-computer shortcuts, links
// out, and focus. Its windows show, but never come in front of what somebody is using or take the keyboard:
// "in front" is only this file's word for the window last pressed. Commands come from app.live.ts over the
// process's own channel, never a port.
const electron = require("electron");
const { app, BrowserWindow } = electron;
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const { LIVE_DIR: dir, LIVE_DESKTOP: desktop, LIVE_EYES: eyes, LIVE_HANDS: hands, LIVE_LID: lidFile } = process.env;
const say = (m) => process.send?.(m);
/** what the app tried that this test doesn't let it, and how long pointing took to show */
const tried = [], timings = [];

// --- kept away from everything real on this Mac ------------------------------------------------------
process.env.BUBBLE_CHANNEL = "beta";
for (const name of ["appdata", "logs"]) fs.mkdirSync(path.join(dir, name), { recursive: true });
app.commandLine.appendSwitch("use-mock-keychain");
app.setPath("appData", path.join(dir, "appdata"));
app.setAppLogsPath(path.join(dir, "logs"));
app.setAsDefaultProtocolClient = () => true;
app.setActivationPolicy("accessory");
if (app.dock) Object.assign(app.dock, { show: async () => {}, hide: () => {}, setIcon: () => {} });

const swap = (file, change) => { const m = require(path.join(desktop, "src", file)); Object.assign(m, change({ ...m })); };
swap("eyes.cjs", () => ({ eyesPath: () => eyes }));
swap("hands.cjs", () => ({ handsPath: () => hands }));
swap("listen.cjs", () => ({ helperPath: () => null }));
swap("window-bounds.cjs", () => ({ windowBounds: async () => { tried.push("the system's window list"); return { windows: [], ordered: false }; } }));
swap("point-and-chat.cjs", (m) => ({ createPointAndChat: (d) => m.createPointAndChat({ ...d, onTiming: (t) => { timings.push(t); d.onTiming?.(t); } }) }));
electron.desktopCapturer.getSources = async () => { tried.push("the engine's picture of the screen"); return []; };
electron.shell.openExternal = async (url) => { tried.push(`open ${url}`); };
electron.shell.openPath = async (file) => { tried.push(`open ${file}`); return ""; };
electron.dialog.showMessageBox = async (...a) => { const o = a.at(-1); tried.push(`ask: ${o.message}`); return { response: o.cancelId ?? 1 }; };
electron.dialog.showMessageBoxSync = (...a) => { tried.push(`ask: ${a.at(-1).message}`); return 1; };
electron.systemPreferences.askForMediaAccess = async () => { tried.push("the microphone"); return false; };
electron.Notification.prototype.show = function () { tried.push("a notification"); };
/** the keys that work everywhere, pressed by name here instead of taken from this Mac */
const keys = new Map();
Object.assign(electron.globalShortcut, { register: (k, fn) => { keys.set(k, fn); return true; }, unregister: (k) => void keys.delete(k), isRegistered: (k) => keys.has(k), unregisterAll: () => keys.clear() });

// --- in front, and the pointer: this test's own, not this Mac's ---------------------------------------
let front = null;
const P = BrowserWindow.prototype;
const showInactive = P.showInactive, hide = P.hide;
function become(w) {
  if (front === w) return;
  const was = front;
  front = w;
  if (was && !was.isDestroyed()) was.emit("blur");
  if (!w) return;
  w.emit("focus");
  app.emit("browser-window-focus", {}, w);
}
P.show = function () { showInactive.call(this); become(this); };
P.focus = function () { become(this); };
P.blur = function () { if (front === this) become(null); };
P.hide = function () { hide.call(this); if (front === this) become(null); };
P.isFocused = function () { return front === this; };
BrowserWindow.getFocusedWindow = () => (front && !front.isDestroyed() ? front : null);
app.focus = () => {};
let pointer = { x: 0, y: 0 };
app.whenReady().then(() => { electron.screen.getCursorScreenPoint = () => ({ ...pointer }); });

// --- its windows, by what they show --------------------------------------------------------------------
const FILES = { "work-bar.html": "bar", "work-ask.html": "question", "share-picker.html": "picker", "work-brackets.html": "brackets", "work-outline.html": "frame", "work-marks.html": "marks", "point-and-chat.html": "pointing", "teach-bar.html": "teaching" };
function nameOf(w) {
  const url = w.webContents.getURL();
  if (url.startsWith("file:")) return FILES[path.basename(new URL(url).pathname)] ?? path.basename(new URL(url).pathname);
  return url.includes("#/buddy") ? "bubble" : /[?&]box=1/.test(url) ? "box" : /[?&]compact=1/.test(url) ? "chat" : "main";
}
const all = () => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
const showing = (name) => all().filter((w) => nameOf(w) === name && w.isVisible());
function one(name) {
  const w = showing(name).at(-1);
  if (!w) throw new Error(`no ${name} window is showing`);
  return w;
}
/** A window by what it shows, on screen or not. */
function made(name) {
  const w = all().filter((x) => nameOf(x) === name).at(-1);
  if (!w) throw new Error(`there's no ${name} window`);
  return w;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** flour.ts's plain window over one of the app's, while there's one */
let lid = null;

/** The middle of what matches in a window's page: `css`, and of those the one that says `text`. Null when there's none. */
const spot = (w, { css = "button, a, input, textarea, [role], [contenteditable]", text = null }) => w.webContents.executeJavaScript(`((css, text) => {
  const words = (e) => (e.getAttribute("aria-label") || e.textContent || "").trim();
  const seen = [...document.querySelectorAll(css)].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== "hidden"; });
  const e = text === null ? seen[0] : seen.find((x) => words(x) === text) ?? seen.find((x) => words(x).startsWith(text));
  if (!e) return null;
  e.scrollIntoView({ block: "nearest" });
  const r = e.getBoundingClientRect();
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), words: words(e).slice(0, 200), disabled: e.disabled === true || e.getAttribute("aria-disabled") === "true" };
})(${JSON.stringify(css)}, ${JSON.stringify(text)})`);

function press(w, at) {
  const b = w.getContentBounds();
  pointer = { x: b.x + at.x, y: b.y + at.y };
  const e = { x: at.x, y: at.y, button: "left", clickCount: 1, globalX: pointer.x, globalY: pointer.y };
  // a click brings a window to the front, unless it can't be
  if (w.isFocusable()) become(w);
  w.webContents.sendInputEvent({ ...e, type: "mouseMove" });
  w.webContents.sendInputEvent({ ...e, type: "mouseDown" });
  w.webContents.sendInputEvent({ ...e, type: "mouseUp" });
}

const does = {
  /** every window showing, back to front as made: what it is and where */
  windows: () => all().filter((w) => w.isVisible()).map((w) => ({ name: nameOf(w), ...w.getBounds(), top: w.isAlwaysOnTop() })),
  find: async ({ name, ...target }) => (showing(name).length ? spot(one(name), target) : null),
  async click({ name, ...target }) {
    const w = one(name), at = await spot(w, target);
    if (!at) throw new Error(`nothing in the ${name} window says ${target.text ?? target.css}`);
    if (at.disabled) throw new Error(`${at.words || target.css} can't be pressed now`);
    press(w, at);
    return at.words;
  },
  /** a click or a move at a point of the screen, in the window named */
  at({ name, x, y, move }) {
    const w = one(name), b = w.getContentBounds();
    if (!move) return press(w, { x: x - b.x, y: y - b.y });
    pointer = { x, y };
    w.webContents.sendInputEvent({ type: "mouseMove", x: x - b.x, y: y - b.y, globalX: x, globalY: y });
  },
  pointer({ x, y }) { pointer = { x, y }; },
  /** they go to an app that isn't this one, with the pointer there */
  elsewhere({ x, y }) { become(null); pointer = { x, y }; },
  async type({ name, text }) {
    const w = one(name);
    for (const c of text) { w.webContents.sendInputEvent({ type: "char", keyCode: c }); await wait(4); }
  },
  key({ name, key, modifiers = [] }) {
    const w = one(name);
    w.webContents.sendInputEvent({ type: "keyDown", keyCode: key, modifiers });
    if (key === "Return") w.webContents.sendInputEvent({ type: "char", keyCode: "\r", modifiers });
    w.webContents.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
  },
  /** read something in a window's page */
  read: ({ name, js }) => one(name).webContents.executeJavaScript(js),
  shortcut: ({ key }) => { if (!keys.has(key)) throw new Error(`no such keys: ${[...keys.keys()].join(", ")}`); keys.get(key)(); },
  shortcuts: () => [...keys.keys()],
  /** the page of a window, signed in as the test's person */
  signIn: async ({ token }) => {
    const w = one("main");
    await w.webContents.executeJavaScript(`localStorage.setItem("wisp.token", ${JSON.stringify(token)})`);
    w.webContents.reload();
  },
  close: ({ name }) => one(name).close(),
  minimise: ({ name }) => made(name).minimize(),
  restore: ({ name }) => made(name).restore(),
  /** the big window back, as a click on the app's icon does it */
  activate: () => void app.emit("activate", {}, true),
  /** covers a window whole with a plain one of another process (macOS doesn't count one of the app's own), or takes that away */
  async cover({ name }) {
    // it goes when its input ends, and so also when this process does
    lid?.stdin.end();
    lid = null;
    if (!name) return;
    const b = made(name).getBounds();
    lid = spawn(lidFile, [b.x - 20, b.y - 20, b.width + 40, b.height + 40].map(String), { stdio: ["pipe", "pipe", "inherit"] });
    await new Promise((up, failed) => {
      lid.once("error", failed);
      lid.once("exit", (code) => failed(new Error(`the lid ended (${code})`)));
      lid.stdout.once("data", up);
    });
  },
  /** whether the big bubble in a window's page moves, over two and a half seconds; and whether Electron calls the window visible (it does a covered one) */
  moves: async ({ name }) => ({
    visible: made(name).isVisible(),
    ...(await made(name).webContents.executeJavaScript(`new Promise((done) => {
      const eyes = () => [...document.querySelectorAll(".bub-big .bub-e")].map((e) => e.getAttribute("d")).join();
      const was = eyes(), t0 = Date.now(); let first = 0;
      const t = setInterval(() => { if (!first && eyes() !== was) first = Date.now() - t0; }, 50);
      setTimeout(() => { clearInterval(t); done({ bubbles: document.querySelectorAll(".bub-big").length, moves: !!first, after: first }); }, 2500);
    })`)),
  }),
  put: ({ name, ...bounds }) => one(name).setBounds(bounds),
  /** as macOS says it when this Mac locks */
  lock: () => void electron.powerMonitor.emit("lock-screen"),
  tried: () => tried.splice(0),
  timings: () => timings.splice(0),
  async picture({ name, file }) { fs.writeFileSync(file, (await one(name).webContents.capturePage()).toPNG()); },
  /** whether every pixel of a picture outside `keep` (in its own pixels) is one colour, and how much is inside */
  blank({ file, keep }) {
    const image = electron.nativeImage.createFromPath(file), { width, height } = image.getSize(), px = image.toBitmap();
    const first = [px[0], px[1], px[2]];
    let other = 0, held = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const same = [0, 1, 2].every((c) => Math.abs(px[i + c] - first[c]) <= 10);
      if (same) continue;
      if (x >= keep.x && x <= keep.x + keep.width && y >= keep.y && y <= keep.y + keep.height) held++;
      else other++;
    }
    return { width, height, colour: first.reverse(), other, held };
  },
  /** its processes, a page's by the window it shows */
  pids: () => {
    const pages = new Map(all().map((w) => [w.webContents.getOSProcessId(), nameOf(w)]));
    return app.getAppMetrics().map((m) => ({ pid: m.pid, what: pages.get(m.pid) ?? (m.type === "Browser" ? "the app itself" : m.type === "Tab" ? "a page not showing" : m.type) }));
  },
  quit: () => void app.quit(),
};
process.on("message", async ({ id, act, ...o }) => {
  try { say({ id, value: (await does[act](o)) ?? null }); } catch (e) { say({ id, error: e.message }); }
});
// the test went away, or was killed: so does this, at once and with every window
const parent = process.ppid;
const leave = () => process.kill(process.pid, "SIGKILL");
process.on("disconnect", leave);
setInterval(() => { if (process.ppid !== parent) leave(); }, 500);
process.on("unhandledRejection", (e) => say({ event: "problem", what: String(e?.stack ?? e) }));
app.whenReady().then(() => {
  const { bounds, workArea, scaleFactor } = electron.screen.getPrimaryDisplay();
  say({ event: "ready", bounds, workArea, scaleFactor, displays: electron.screen.getAllDisplays().length });
});
app.on("quit", () => say({ event: "quit" }));
require(path.join(desktop, "src/main.cjs"));
