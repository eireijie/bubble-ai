// The Mac app's own floating windows (the bar, the question, the two signs, the marks an agent draws,
// the share picker) are all made here, the same locked-down way: a local page of this app's, sandboxed,
// that can't go anywhere or open anything, and whose messages count only when they come from that page.
const path = require("node:path");
const { isPage, mainFrameUrl } = require("./trust.cjs");

/** Frameless and see-through: the page draws everything that shows. */
const FLOATING = { frame: false, transparent: true, backgroundColor: "#00000000", hasShadow: false, resizable: false, maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, show: false };

/** A Mac panel takes clicks and keys without bringing this app to the front. */
const PANEL = process.platform === "darwin" ? { type: "panel" } : {};

/** A page that lives next to this file. */
const pageFile = (name) => path.join(__dirname, name);

/** Whether `e` came from `win`'s own main frame showing the page at `file`, and from nowhere else. */
const sentBy = (e, win, file) => !!win && isPage(mainFrameUrl(e, win) ?? "", file);

function createWindow(BrowserWindow, preload, options) {
  const win = new BrowserWindow({ ...FLOATING, title: "Bubble AI", ...options, webPreferences: { preload, contextIsolation: true, sandbox: true, spellcheck: false, backgroundThrottling: false } });
  win.setMenu?.(null);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  return win;
}

/**
 * What sits above what (docs/everywhere.md, "The signs"). Windows showing the hub's page (the bubble, pinned
 * chats) never go above "floating", so none can cover a sign, Stop or a question; an agent's marks can't
 * cover those either. As Electron's setAlwaysOnTop takes them: a level, and how far from it.
 */
const LEVELS = { marks: ["status", -1], signs: ["status", 0], bar: ["status", 0], question: ["pop-up-menu", 0] };

/** Point and Chat covers every screen with a still picture ("screen-saver"): the bar and the signs go over it meanwhile. */
const ABOVE_POINTING = ["screen-saver", 1];

/** Above other apps' windows at one of LEVELS, on every space, full-screen ones too. */
function float(win, level) {
  win.setAlwaysOnTop(true, ...level);
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
}

const destroy = (win) => { if (win && !win.isDestroyed()) win.destroy(); };

/** A rectangle in screen points in whole numbers, at least `min` each way, or null for anything else. */
function rectOf(r, min = 1) {
  const ok = r && [r.x, r.y, r.width, r.height].every((n) => Number.isFinite(n) && Math.abs(n) < 100_000);
  return ok && r.width >= min && r.height >= min ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : null;
}

/** "#rrggbb", or null. */
const colorOf = (c) => (typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? c : null);

/** A few words from outside, never endless: cut with "…" past `max`. */
function clip(s, max) {
  const chars = [...String(s ?? "")];
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : chars.join("");
}

/** A small picture as a data: URL of the given kinds ("png", "jpeg"), or null. */
function pictureOf(s, kinds, max) {
  return typeof s === "string" && s.length <= max && new RegExp(`^data:image/(${kinds});base64,[A-Za-z0-9+/]+={0,2}$`).test(s) ? s : null;
}

module.exports = { ABOVE_POINTING, LEVELS, PANEL, pageFile, sentBy, createWindow, float, destroy, rectOf, colorOf, clip, pictureOf };
