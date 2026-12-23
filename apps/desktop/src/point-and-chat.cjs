// Point and Chat (Option+Space on a Mac, Alt+Space elsewhere): a still of the screen under the
// cursor, shown full screen; drag a region or click a window, and a small chat opens beside it with
// that picture attached, ready to type. Esc or a right-click cancels.
const { PANE } = require("./permissions.cjs");

/** Smaller than this, a drag was a click. */
const MIN_DRAG = 6;

/** Two corners of a drag → a rectangle with a positive size. */
function normalizeRect(a, b) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

/** A rectangle cut to fit inside `size` (both in the overlay's own coordinates). */
function clampRect(r, size) {
  const x = Math.max(0, Math.min(r.x, size.width));
  const y = Math.max(0, Math.min(r.y, size.height));
  return { x, y, width: Math.max(0, Math.min(r.x + r.width, size.width) - x), height: Math.max(0, Math.min(r.y + r.height, size.height) - y) };
}

/**
 * What the overlay sent, made safe: a rectangle on the display (in its own DIPs), or the whole
 * display for anything that isn't one, or too small to be a region.
 */
function selectionRect(sel, displaySize) {
  const whole = { x: 0, y: 0, width: displaySize.width, height: displaySize.height };
  if (!sel || typeof sel !== "object" || ![sel.x, sel.y, sel.width, sel.height].every(Number.isFinite)) return whole;
  const r = clampRect(normalizeRect({ x: sel.x, y: sel.y }, { x: sel.x + sel.width, y: sel.y + sel.height }), displaySize);
  return r.width < MIN_DRAG || r.height < MIN_DRAG ? whole : { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
}

/** The same rectangle in the still's pixels (it may be larger than the display's DIPs on a high-density screen). */
function cropRect(r, imageSize, displaySize) {
  const sx = imageSize.width / displaySize.width;
  const sy = imageSize.height / displaySize.height;
  const x = Math.max(0, Math.min(Math.round(r.x * sx), imageSize.width - 1));
  const y = Math.max(0, Math.min(Math.round(r.y * sy), imageSize.height - 1));
  return { x, y, width: Math.max(1, Math.min(Math.round(r.width * sx), imageSize.width - x)), height: Math.max(1, Math.min(Math.round(r.height * sy), imageSize.height - y)) };
}

/** A display-local rectangle in screen coordinates, where the chat window is placed beside it. */
const toScreen = (r, displayBounds) => ({ x: r.x + displayBounds.x, y: r.y + displayBounds.y, width: r.width, height: r.height });

/**
 * Other apps' windows on this display, in its own coordinates, front to back, so the overlay can
 * pick the one under the cursor. An unordered list (Linux) goes smallest first: the inner window wins.
 */
function displayWindows({ windows, ordered }, displayBounds) {
  const local = windows
    .map((w) => clampRect({ x: w.x - displayBounds.x, y: w.y - displayBounds.y, width: w.width, height: w.height }, displayBounds))
    .filter((w) => w.width >= 40 && w.height >= 40);
  return ordered ? local : local.sort((a, b) => a.width * a.height - b.width * b.height);
}

/** The first window under a point, or null. */
function windowAt(windows, p) {
  return windows.find((w) => p.x >= w.x && p.x < w.x + w.width && p.y >= w.y && p.y < w.y + w.height) ?? null;
}

/**
 * The screen source for a display: by its id, else the only source when there is only one display.
 * Never a guess: with several screens and no matching id, null (the wrong monitor would be shown and cropped).
 */
function sourceFor(sources, display, displayCount = 1) {
  const byId = sources.find((s) => s.display_id === String(display.id));
  if (byId) return byId;
  return sources.length === 1 && displayCount === 1 ? sources[0] : null;
}

/**
 * Can Bubble AI look at the screen? Only macOS asks (Screen Recording); there it is "granted",
 * "not-determined" (it has never asked), or no ("denied", "restricted"…).
 */
function screenAccess(platform, systemPreferences) {
  if (platform !== "darwin") return "granted";
  try {
    return systemPreferences.getMediaAccessStatus("screen") || "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * @param {{
 *   BrowserWindow: any, screen: any, desktopCapturer: any, systemPreferences: any, dialog: any, shell: any, ipcMain: any,
 *   platform: string, preload: string, page: string,
 *   windowBounds: () => Promise<{ windows: any[], ordered: boolean }>,
 *   onCapture: (shot: { png: Buffer, rect: { x: number, y: number, width: number, height: number }, display: any }) => void,
 *   activate?: () => void,
 *   log?: (line: string) => void,
 * }} d
 */
function createPointAndChat(d) {
  /** the overlay while it's up: its window, the still, the display and the windows on it */
  let active = null;
  let starting = false;
  /** bumped by cancel(), so a start() still waiting on a dialog or the screen knows it was called off */
  let generation = 0;
  const log = d.log ?? (() => {});

  /** macOS: ask once (looking at the screen is what makes it ask), else offer System Settings, kindly. */
  async function allowed() {
    let status = screenAccess(d.platform, d.systemPreferences);
    if (status === "granted") return true;
    if (status === "not-determined") {
      await d.desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }).catch(() => []);
      status = screenAccess(d.platform, d.systemPreferences);
      if (status === "granted") return true;
    }
    await offerSettings();
    return false;
  }

  async function offerSettings() {
    const { response } = await d.dialog.showMessageBox({
      type: "info",
      message: "Let Bubble AI see your screen",
      detail: "Point and Chat takes a picture of the part of the screen you point at, for your agent. Allow Bubble AI under Screen Recording in System Settings, then try again. If macOS asks, quit and reopen Bubble AI.",
      buttons: ["Open System Settings", "Not Now"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) await d.shell.openExternal(PANE.screen);
  }

  function close() {
    const a = active;
    active = null;
    if (a && !a.win.isDestroyed()) a.win.destroy();
  }

  /** Call off pointing: close the overlay, and any start() still waiting never opens one. */
  function cancel() {
    generation++;
    starting = false;
    close();
  }

  /** Start pointing: a still of the cursor's display, and the overlay over it. */
  async function start() {
    if (active && !active.win.isDestroyed()) return active.win.focus();
    if (starting) return;
    starting = true;
    const gen = ++generation;
    const stale = () => gen !== generation;
    try {
      const ok = await allowed();
      if (stale() || !ok) return;
      const display = d.screen.getDisplayNearestPoint(d.screen.getCursorScreenPoint());
      const scale = display.scaleFactor || 1;
      const thumbnailSize = { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) };
      // the screen's own picture (windows' thumbnails carry no positions, so their bounds come from the system)
      const [sources, found] = await Promise.all([
        d.desktopCapturer.getSources({ types: ["screen"], thumbnailSize }),
        d.windowBounds().catch(() => ({ windows: [], ordered: false })),
      ]);
      if (stale()) return;
      const source = sourceFor(sources, display, d.screen.getAllDisplays().length);
      if (!source && sources.length) {
        // several screens and none is clearly this one: don't show or crop another monitor's picture
        log("Point and Chat: couldn't tell which screen to capture");
        await d.dialog.showMessageBox({ type: "warning", message: "Couldn't tell which screen to capture", detail: "Bubble AI couldn't match the screen under your cursor to a picture. Try again, or drag a file onto the bubble instead.", buttons: ["OK"] });
        return;
      }
      const image = source?.thumbnail;
      if (!image || image.isEmpty()) {
        log("Point and Chat: the screen picture came back empty");
        if (d.platform === "darwin") await offerSettings();
        else await d.dialog.showMessageBox({ type: "warning", message: "Couldn't see the screen", detail: "Bubble AI couldn't take a picture of this screen. Try again, or drag a file onto the bubble instead.", buttons: ["OK"] });
        return;
      }
      if (stale()) return;
      open(display, image, displayWindows(found, display.bounds));
    } catch (err) {
      log(`Point and Chat: ${err.message}`);
      if (!stale()) close();
    } finally {
      if (!stale()) starting = false;
    }
  }

  function open(display, image, windows) {
    const win = new d.BrowserWindow({
      ...display.bounds,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      enableLargerThanScreen: true,
      show: false,
      title: "Point and Chat",
      webPreferences: { preload: d.preload, contextIsolation: true, sandbox: true, spellcheck: false },
    });
    active = { win, image, display, windows };
    // over everything, the menu bar and full-screen apps too
    win.setAlwaysOnTop(true, "screen-saver");
    win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
    win.setBounds(display.bounds);
    win.setMenuBarVisibility?.(false);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    let focused = false;
    win.on("focus", () => (focused = true));
    // switching to another app cancels, as Esc does
    win.on("blur", () => focused && active?.win === win && close());
    win.once("ready-to-show", () => {
      if (win.isDestroyed()) return;
      // the keys were pressed in another app: come forward so Esc and clicks reach the overlay
      d.activate?.();
      win.show();
      win.focus();
    });
    win.on("closed", () => {
      if (active?.win === win) active = null;
    });
    win.loadFile(d.page).catch(() => close());
  }

  const fromOverlay = (e) => !!active && !active.win.isDestroyed() && e.sender === active.win.webContents;

  // the overlay's page asks for the still (a JPEG to show; the crop comes from the full picture) and the windows
  d.ipcMain.handle("point:init", (e) => {
    if (!fromOverlay(e)) return null;
    const { image, display, windows } = active;
    return { image: `data:image/jpeg;base64,${image.toJPEG(88).toString("base64")}`, width: display.bounds.width, height: display.bounds.height, windows };
  });
  // a region dragged, a window clicked (or nothing under the click: the whole display)
  d.ipcMain.handle("point:pick", (e, sel) => {
    if (!fromOverlay(e)) return false;
    const { image, display } = active;
    const size = { width: display.bounds.width, height: display.bounds.height };
    const rect = selectionRect(sel, size);
    const png = image.crop(cropRect(rect, image.getSize(), size)).toPNG();
    close();
    d.onCapture({ png, rect: toScreen(rect, display.bounds), display });
    return true;
  });
  d.ipcMain.on("point:cancel", (e) => fromOverlay(e) && close());

  return { start, cancel, isOpen: () => !!active };
}

module.exports = { MIN_DRAG, normalizeRect, clampRect, selectionRect, cropRect, toScreen, displayWindows, windowAt, sourceFor, screenAccess, createPointAndChat };
