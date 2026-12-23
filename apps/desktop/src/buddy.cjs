// Native shell for the web app's real Ghost. The renderer uses the existing hub stream.
const { BrowserWindow, ipcMain, screen } = require("electron");
const path = require("node:path");
const { mainFrameUrl, onOrigin } = require("./trust.cjs");
const { cleanFiles } = require("./attachments.cjs");

const COLOR = /^#[0-9a-f]{6}$/i;

/**
 * `launcher(win)` pops the shared launcher menu over the bubble; `dropped(agentId, files)` opens a
 * chat with files dropped on the bubble already attached.
 */
module.exports = function deskBuddy({ config, save, mainWindow, open, refresh, launcher = () => {}, dropped = () => {} }) {
  let win = null;
  let origin = null;
  let agents = [];
  let leadId = null;
  // the Desk buddy item is added: without it the page still sends its agents, for the launcher's list
  let feature = false;
  let expanded = false;
  let drag = null;
  let retry = null;
  let pointerTimer = null;
  const choice = () => config.buddyAgents?.[origin] ?? null;
  const agentId = () => agents.find((a) => a.id === choice())?.id ?? agents.find((a) => a.id === leadId)?.id ?? agents[0]?.id ?? null;
  const overFullscreen = () => process.platform === "darwin" && config.buddyOverFullscreen === true;
  const settings = () => ({ agentId: agentId() });
  const trusted = (e, window) => onOrigin(mainFrameUrl(e, window), origin);
  const clamp = (bounds) => {
    const area = screen.getDisplayMatching(bounds).workArea;
    return { ...bounds, x: Math.round(Math.max(area.x, Math.min(bounds.x, area.x + area.width - bounds.width))), y: Math.round(Math.max(area.y, Math.min(bounds.y, area.y + area.height - bounds.height))) };
  };
  const remember = () => {
    if (!win) return;
    const b = win.getBounds();
    // Store the resting 140 × 160 footprint, independent of a visible bubble.
    config.buddyPosition = { x: b.x + b.width - 140, y: b.y + b.height - 160 };
    save();
  };
  const destroy = () => {
    clearTimeout(retry);
    clearInterval(pointerTimer);
    pointerTimer = null;
    retry = null;
    drag = null;
    if (win) { win.destroy(); win = null; }
    expanded = false;
  };
  const available = () => feature && agents.length > 0;
  const sync = () => {
    if (config.buddyEnabled === false || !origin || !available()) return destroy();
    if (win) { win.webContents.send("buddy:settings", settings()); return; }
    const area = screen.getPrimaryDisplay().workArea;
    const p = config.buddyPosition;
    const bounds = clamp({ x: Number.isFinite(p?.x) ? p.x : area.x + area.width - 160, y: Number.isFinite(p?.y) ? p.y : area.y + area.height - 180, width: 140, height: 160 });
    win = new BrowserWindow({
      ...(overFullscreen() ? { type: "panel" } : {}),
      ...bounds, frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true,
      resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
      hasShadow: false, show: false, backgroundColor: "#00000000", title: "Bubble AI desk buddy",
      webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, spellcheck: false },
    });
    win.setAlwaysOnTop(true, overFullscreen() ? "screen-saver" : "floating");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: overFullscreen(), skipTransformProcessType: !overFullscreen() });
    win.setIgnoreMouseEvents(true, { forward: true });
    // Linux has no forwarded mousemove while ignoring clicks, and no system forwards them while a
    // file is dragged from another app: sample only the cursor, sending hit tests when it moves
    // within this tiny window (no renderer idle loop), so the bubble can catch a drop anywhere.
    {
      let last = "";
      pointerTimer = setInterval(() => {
        if (!win || drag) return;
        const p = screen.getCursorScreenPoint();
        const b = win.getBounds();
        const inside = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
        const key = inside ? `${p.x - b.x}:${p.y - b.y}` : "outside";
        if (key === last) return;
        last = key;
        win.webContents.send("buddy:pointer", inside ? { x: p.x - b.x, y: p.y - b.y } : null);
      }, 125);
    }
    win.setMenu(null);
    win.once("ready-to-show", () => win?.showInactive());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.on("did-fail-load", (_e, code, _description, _url, mainFrame) => {
      if (code === -3 || !mainFrame) return;
      clearTimeout(retry);
      retry = setTimeout(() => win?.loadURL(`${origin}/#/buddy`).catch(() => {}), 10_000);
    });
    win.loadURL(`${origin}/#/buddy`).catch(() => {});
  };
  ipcMain.on("buddy:agents", (e, list, lead, on) => {
    if (!trusted(e, mainWindow()) || !Array.isArray(list)) return;
    agents = list
      .filter((a) => a && typeof a.id === "string" && typeof a.name === "string")
      .slice(0, 500)
      .map(({ id, name, color }) => ({ id, name: name.slice(0, 120), ...(typeof color === "string" && COLOR.test(color) ? { color } : {}) }));
    leadId = typeof lead === "string" ? lead : null;
    // an older page sends agents only while the item is added, and no third value
    feature = on === undefined ? agents.length > 0 : on === true;
    sync();
    refresh();
  });
  ipcMain.handle("buddy:settings", (e) => trusted(e, win) ? settings() : { agentId: null });
  ipcMain.on("buddy:ignore", (e, ignore) => {
    if (trusted(e, win) && typeof ignore === "boolean" && !drag) win.setIgnoreMouseEvents(ignore, { forward: true });
  });
  ipcMain.on("buddy:expand", (e, value) => {
    if (!trusted(e, win) || typeof value !== "boolean" || value === expanded) return;
    const b = win.getBounds();
    const width = value ? 300 : 140;
    const height = value ? 300 : 160;
    expanded = value;
    win.setBounds(clamp({ x: b.x + b.width - width, y: b.y + b.height - height, width, height }));
  });
  ipcMain.on("buddy:drag", (e, phase) => {
    if (!trusted(e, win)) return;
    if (phase === "start") {
      drag = { cursor: screen.getCursorScreenPoint(), bounds: win.getBounds() };
      win.setIgnoreMouseEvents(false);
    } else if (phase === "move" && drag) {
      const p = screen.getCursorScreenPoint();
      win.setBounds(clamp({ ...drag.bounds, x: drag.bounds.x + p.x - drag.cursor.x, y: drag.bounds.y + p.y - drag.cursor.y }));
    } else if (phase === "end" && drag) { drag = null; remember(); }
  });
  // a click (or right-click) on the bubble: the same launcher menu as the menu bar icon, at the cursor
  ipcMain.on("buddy:menu", (e) => {
    if (!trusted(e, win) || drag) return;
    launcher(win);
  });
  // files dropped on the bubble: a chat with its agent, the files already attached
  ipcMain.on("buddy:drop", (e, files) => {
    if (!trusted(e, win)) return;
    const clean = cleanFiles(files);
    if (clean) dropped(agentId(), clean);
  });
  ipcMain.on("buddy:open", (e, route) => {
    if (!trusted(e, win) || typeof route !== "string" || !/^#\/(?:c\/[^?#\s]+|agents(?:\/[^?#\s]+)?|tasks)$/.test(route)) return;
    open(route);
  });
  const reposition = () => { if (win) { win.setBounds(clamp(win.getBounds())); remember(); } };
  // Displays may disappear while a laptop sleeps or is undocked.
  const ready = () => {
    screen.on("display-removed", reposition);
    screen.on("display-metrics-changed", reposition);
  };
  const choose = (id, enabled = true) => {
    config.buddyEnabled = enabled;
    config.buddyAgents = { ...config.buddyAgents, [origin]: id };
    save(); sync(); refresh();
  };
  const setOverFullscreen = (on) => {
    config.buddyOverFullscreen = on;
    remember(); destroy(); save(); sync(); refresh();
  };
  return {
    ready,
    connect(url) { if (origin !== url) { destroy(); agents = []; leadId = null; feature = false; origin = url; } },
    /** The agents the page sent, for the launcher's list: everyone, whether the bubble shows or not. */
    agents: () => agents.map((a) => ({ ...a })),
    /** Whose bubble it is: the one picked, else the lead, else the first agent. */
    agentId,
    destroy,
    /** What Settings shows: whether there is a bubble to show (the mod is on), whether it shows, and for whom. */
    state: () => ({
      available: available(),
      shown: config.buddyEnabled !== false,
      agentId: choice(),
      agents: agents.map(({ id, name }) => ({ id, name })),
      // only a Mac can float it over another app's full screen
      overFullscreen: process.platform === "darwin" ? overFullscreen() : null,
    }),
    /** Change it from Settings: shown or hidden, whose bubble (null: the lead or first agent), over full screen. */
    set({ shown, agentId, overFullscreen: over } = {}) {
      if (typeof over === "boolean" && process.platform === "darwin" && over !== overFullscreen()) setOverFullscreen(over);
      if (agentId !== undefined || typeof shown === "boolean") choose(agentId === undefined ? choice() : agentId, typeof shown === "boolean" ? shown : config.buddyEnabled !== false);
    },
  };
};
