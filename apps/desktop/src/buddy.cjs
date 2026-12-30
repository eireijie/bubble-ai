// Native shell for the web app's bubble: its floating window, where it rests on each screen, who sees
// it, and what its page hears (the cursor over it, which way the cursor is, what's going on here).
// The page draws it, from the existing hub stream.
const { BrowserWindow, ipcMain, screen, systemPreferences } = require("electron");
const path = require("node:path");
const { mainFrameUrl, onOrigin, stayPut } = require("./trust.cjs");
const { cleanFiles } = require("./attachments.cjs");
const { plainId, watchTouches } = require("./chat-windows.cjs");

const COLOR = /^#[0-9a-f]{6}$/i;
const SIZES = [40, 56, 72];
/** The bubble rests EDGE inside its screen's work area; its window reaches MARGIN past it all round. */
const EDGE = 14;
const MARGIN = 24;
/** With a message to show, the window is the bubble and `width` more, and `height` tall. */
const MESSAGE = { width: 320, height: 200 };
/** Where it first rests: the right side, near the bottom. */
const FIRST_PLACE = { side: "right", y: 0.82 };
/** An older hub's page: a 140 × 160 window (300 × 300 with a message), its bubble drawn in the bottom right corner. */
const OLD = { width: 140, height: 160, message: 300, bubble: 116, inset: 12 };
/** How far that old bubble's middle is from its window's right and bottom edges. */
const OLD_MIDDLE = OLD.inset + OLD.bubble / 2;
/** A dropped bubble glides to its side in 180 ms. */
const GLIDE = { steps: 12, every: 15 };
/** How often the way to the cursor is checked while something here watches or records. */
const TOWARD_MS = 120;

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const within = (v, low, high) => Math.max(low, Math.min(v, high));
const rounded = ({ x, y }) => ({ x: Math.round(x), y: Math.round(y) });

/**
 * How long until the cursor is looked at again, in ms: often at the window (that's where a dragged
 * file lands), rarely far from it, and twice as long for each look it has rested (`still`, 0 when it
 * moved). `distance` is px from the window, 0 inside it.
 */
function nextLook(distance, still = 0) {
  const base = Math.min(500, 80 + distance / 2);
  // a second at most, however long it rested: that's as long as a file dragged here fast has to wait
  return Math.min(base * 2 ** Number(still), distance > 0 ? 1000 : 250);
}

/**
 * `launcher(win, done)` pops the shared launcher menu over the bubble and calls `done` once it closed;
 * `dropped(agentId, files)` opens a chat with files dropped on the bubble already attached;
 * `chat(agentId, rect, real)` is a click on the bubble at `rect`: pointing, or its small chat. `real`: the
 * system saw the person click there, so it isn't only its page (the server's) saying so;
 * `chatsInUse()` gives where the small chats being used are, which a message mustn't cover.
 */
module.exports = function deskBuddy({ config, save, mainWindow, open, refresh, launcher = () => {}, dropped = () => {}, chat = () => {}, chatsInUse = () => [] }) {
  let win = null;
  // whether the person really clicked it just now
  let touched = () => false;
  let origin = null;
  let agents = [];
  let leadId = null;
  // the Desk buddy item is added: without it the page still sends its agents, for the launcher's list
  let feature = false;
  let expanded = false;
  let drag = null;
  let retry = null;
  // the bubble's middle on screen, and the side of the screen it rests on
  let middle = null;
  let side = "right";
  // its page knows sizes and sides; an older hub's never says so
  let newPage = false;
  // what's going on here (companion.cjs), as last heard
  let going = null;
  // what the page last heard: its settings, the cursor over it, which way the cursor is
  let told = "";
  let pointed = "";
  let aimed = null;
  // where the cursor was at the last look, and for how many looks it has been there
  let seen = "";
  let rested = 0;
  let lookTimer = null;
  let glideTimer = null;
  let towardTimer = null;
  // where the glide is headed, while one runs
  let landing = null;

  const choice = () => config.buddyAgents?.[origin] ?? null;
  const agentId = () => agents.find((a) => a.id === choice())?.id ?? agents.find((a) => a.id === leadId)?.id ?? agents[0]?.id ?? null;
  const available = () => agents.length > 0;
  // until the person says (buddyShown), it shows where the Desk buddy item is added, unless it was hidden
  const meant = () => (typeof config.buddyShown === "boolean" ? config.buddyShown : feature && config.buddyEnabled !== false);
  const overFullscreen = () => process.platform === "darwin" && config.buddyOverFullscreen === true;
  const trusted = (e, window) => onOrigin(mainFrameUrl(e, window), origin);

  // --- how it looks and where it rests: config.bubble (a hand-edited file mustn't break it) --------
  const bubble = () => (isObject(config.bubble) ? config.bubble : {});
  const places = () => (isObject(bubble().places) ? bubble().places : {});
  const size = () => (SIZES.includes(bubble().size) ? bubble().size : 56);
  const opacity = () => (Number.isFinite(bubble().opacity) ? within(bubble().opacity, 0.4, 1) : 1);
  const placeOn = (id) => {
    const p = places()[id];
    return (p?.side === "left" || p?.side === "right") && Number.isFinite(p.y) ? { side: p.side, y: within(p.y, 0, 1) } : null;
  };
  /** Its screen (where it was last dropped, if that's connected, else the primary one) and its place there. */
  const home = () => {
    const id = String(bubble().home);
    const display = screen.getAllDisplays().find((d) => String(d.id) === id) ?? screen.getPrimaryDisplay();
    return { display, ...(placeOn(display.id) ?? placeOn(id) ?? FIRST_PLACE) };
  };

  // --- its window ---------------------------------------------------------------------------------
  const areaAt = (point) => screen.getDisplayNearestPoint(rounded(point)).workArea;
  /** Where the middle may be: the bubble on screen, EDGE clear of the top and bottom (an old page's whole window on screen). */
  const onScreen = (point, area = areaAt(point)) => {
    const half = size() / 2;
    const [x, top, bottom] = newPage ? [half, EDGE + half, EDGE + half] : [OLD_MIDDLE, OLD.height - OLD_MIDDLE, OLD_MIDDLE];
    return { x: within(point.x, area.x + x, area.x + area.width - x), y: within(point.y, area.y + top, area.y + area.height - bottom) };
  };
  const findPlace = () => {
    const place = home();
    const a = place.display.workArea;
    const inset = newPage ? EDGE + size() / 2 : OLD_MIDDLE;
    side = place.side;
    middle = onScreen({ x: side === "left" ? a.x + inset : a.x + a.width - inset, y: a.y + place.y * a.height }, a);
  };
  // a message opens above the bubble, or below it when there's no room up there
  const grow = () => (middle.y + size() / 2 + MARGIN - MESSAGE.height >= areaAt(middle).y ? "up" : "down");
  const clamp = (bounds) => {
    const area = screen.getDisplayMatching(bounds).workArea;
    return { ...bounds, x: Math.round(Math.max(area.x, Math.min(bounds.x, area.x + area.width - bounds.width))), y: Math.round(Math.max(area.y, Math.min(bounds.y, area.y + area.height - bounds.height))) };
  };
  const bounds = (message = expanded) => {
    if (!newPage) {
      const width = message ? OLD.message : OLD.width;
      const height = message ? OLD.message : OLD.height;
      return clamp({ x: Math.round(middle.x + OLD_MIDDLE) - width, y: Math.round(middle.y + OLD_MIDDLE) - height, width, height });
    }
    const reach = size() / 2 + MARGIN;
    const width = message ? size() + MESSAGE.width : 2 * reach;
    const height = message ? MESSAGE.height : 2 * reach;
    const x = side === "right" ? middle.x + reach - width : middle.x - reach;
    const y = grow() === "up" ? middle.y + reach - height : middle.y - reach;
    return { x: Math.round(x), y: Math.round(y), width, height };
  };
  /** The bubble's own square on screen, or null when it isn't there. */
  const rect = () => {
    if (!win) return null;
    const b = win.getBounds();
    const s = newPage ? size() : OLD.bubble;
    const inset = newPage ? MARGIN : OLD.inset;
    return {
      x: newPage && side === "left" ? b.x + inset : b.x + b.width - inset - s,
      y: newPage && grow() === "down" ? b.y + inset : b.y + b.height - inset - s,
      width: s,
      height: s,
    };
  };

  /** Is there room for a message? It opens where a chat opened from the bubble sits, and that one already says it. */
  const room = () => {
    const m = bounds(true);
    return !chatsInUse().some((c) => c.x < m.x + m.width && c.x + c.width > m.x && c.y < m.y + m.height && c.y + c.height > m.y);
  };

  // --- what its page hears ------------------------------------------------------------------------
  const settings = () => ({ agentId: agentId(), size: size(), opacity: opacity(), tuck: bubble().tuck === true, side, grow: grow(), room: room() });
  const tell = () => {
    if (!win) return;
    const now = settings();
    if (JSON.stringify(now) === told) return;
    told = JSON.stringify(now);
    win.webContents.send("buddy:settings", now);
  };
  // Linux has no forwarded mousemove while ignoring clicks, and no system forwards them while a file
  // is dragged from another app: look at the cursor, often near the window and rarely far from it, and
  // send where it is over the window when that changes (no renderer idle loop), so a drop is caught.
  const look = () => {
    if (!win) return;
    const p = screen.getCursorScreenPoint();
    const b = win.getBounds();
    rested = `${p.x}:${p.y}` === seen ? rested + 1 : 0;
    seen = `${p.x}:${p.y}`;
    const inside = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
    const key = inside ? `${p.x - b.x}:${p.y - b.y}` : "outside";
    if (!drag && key !== pointed) {
      pointed = key;
      win.webContents.send("buddy:pointer", inside ? { x: p.x - b.x, y: p.y - b.y } : null);
    }
    const away = inside ? 0 : Math.hypot(Math.max(b.x - p.x, 0, p.x - b.x - b.width), Math.max(b.y - p.y, 0, p.y - b.y - b.height));
    lookTimer = setTimeout(look, nextLook(away, rested));
  };
  /** Look again soon: the window moved under the cursor. */
  const wake = () => {
    clearTimeout(lookTimer);
    seen = "";
    lookTimer = setTimeout(look, nextLook(0));
  };
  const glance = () => {
    const r = rect();
    const p = screen.getCursorScreenPoint();
    const dx = p.x - (r.x + r.width / 2);
    const dy = r.y + r.height / 2 - p.y; // up
    const far = Math.hypot(dx, dy);
    const way = far <= r.width / 2 ? [0, 0] : [dx / far || 0, dy / far || 0];
    if (aimed && Math.abs(way[0] - aimed[0]) <= 0.12 && Math.abs(way[1] - aimed[1]) <= 0.12) return;
    aimed = way;
    win.webContents.send("buddy:toward", way);
  };
  // while something here watches or records, the bubble looks toward the cursor
  const aim = () => {
    if (!win || !(going?.watching || going?.recording)) {
      clearInterval(towardTimer);
      towardTimer = null;
    } else if (!towardTimer) {
      aimed = null;
      towardTimer = setInterval(glance, TOWARD_MS);
      glance();
    }
  };

  // --- moving it ----------------------------------------------------------------------------------
  // whatever lays it out next starts from where the glide was headed, not from half way
  const stopGlide = () => {
    clearTimeout(glideTimer);
    glideTimer = null;
    if (landing) middle = landing;
    landing = null;
  };
  /** Where it belongs now, at once. */
  const put = () => {
    stopGlide();
    win.setBounds(bounds());
    wake();
    tell();
  };
  /** Ease the bubble out from `from` to where it belongs now. */
  const glide = (from) => {
    landing = middle;
    const step = (i) => {
      const done = 1 - (1 - i / GLIDE.steps) ** 3;
      middle = { x: from.x + (landing.x - from.x) * done, y: from.y + (landing.y - from.y) * done };
      win.setBounds(bounds());
      tell();
      if (i < GLIDE.steps) glideTimer = setTimeout(step, GLIDE.every, i + 1);
      else {
        landing = null;
        wake();
      }
    };
    step(0);
  };
  // work out where it belongs again: a screen came or went, or its size or page changed
  const relayout = () => {
    if (!win) return;
    stopGlide();
    findPlace();
    put();
  };
  /** This screen, and its side nearer `point`, are home from now on, at that height on it. */
  const keepAt = (point) => {
    const display = screen.getDisplayNearestPoint(rounded(point));
    const a = display.workArea;
    const place = { side: point.x < a.x + a.width / 2 ? "left" : "right", y: within((point.y - a.y) / a.height, 0, 1) };
    config.bubble = { ...bubble(), home: String(display.id), places: { ...places(), [display.id]: place } };
    save();
  };
  // the old bubble kept its window's top left corner: turned into a place, once
  const migrate = () => {
    const old = config.buddyPosition;
    if (bubble().home !== undefined || !Number.isFinite(old?.x) || !Number.isFinite(old?.y)) return;
    delete config.buddyPosition;
    keepAt({ x: old.x + OLD.width - OLD_MIDDLE, y: old.y + OLD.height - OLD_MIDDLE });
  };

  const destroy = () => {
    clearTimeout(retry);
    clearTimeout(lookTimer);
    clearInterval(towardTimer);
    stopGlide();
    retry = lookTimer = towardTimer = null;
    drag = null;
    if (win) { win.destroy(); win = null; }
    expanded = false;
  };
  const sync = () => {
    if (!origin || !available() || !meant()) return destroy();
    if (win) return tell();
    newPage = false;
    told = pointed = "";
    migrate();
    findPlace();
    win = new BrowserWindow({
      // a panel on a Mac, and never focusable: a click on it leaves the app you're in up front
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
      ...bounds(), frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true,
      resizable: false, maximizable: false, minimizable: false, fullscreenable: false, focusable: false, acceptFirstMouse: true,
      hasShadow: false, show: false, backgroundColor: "#00000000", title: "Bubble AI desk buddy",
      webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, spellcheck: false },
    });
    // never higher: this is the hub's page, and the app's own signs, bars and questions sit above it
    win.setAlwaysOnTop(true, "floating");
    // a panel floats over a full screen from here, with no change to the app's kind
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: overFullscreen(), skipTransformProcessType: true });
    win.setIgnoreMouseEvents(true, { forward: true });
    win.setMenu(null);
    win.once("ready-to-show", () => win?.showInactive());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    stayPut(win.webContents);
    touched = watchTouches(win.webContents);
    win.webContents.on("did-fail-load", (_e, code, _description, _url, mainFrame) => {
      if (code === -3 || !mainFrame) return;
      clearTimeout(retry);
      retry = setTimeout(() => win?.loadURL(`${origin}/#/buddy`).catch(() => {}), 10_000);
    });
    win.loadURL(`${origin}/#/buddy`).catch(() => {});
    wake();
    aim();
  };
  ipcMain.on("buddy:agents", (e, list, lead, on) => {
    if (!trusted(e, mainWindow()) || !Array.isArray(list)) return;
    const had = feature && available();
    agents = list
      .filter((a) => a && typeof a.id === "string" && typeof a.name === "string")
      .slice(0, 500)
      // `computerId`: its computer, when that has a screen to watch (older pages don't say)
      .map(({ id, name, color, computerId }) => ({ id, name: name.slice(0, 120), ...(typeof color === "string" && COLOR.test(color) ? { color } : {}), ...(plainId(computerId) ? { computerId } : {}) }));
    leadId = typeof lead === "string" ? lead : null;
    // an older page sends agents only while the item is added, and no third value
    feature = on === undefined ? agents.length > 0 : on === true;
    // Removing the Desk buddy item while the app runs takes the bubble away, and adding it again brings
    // back what that hid (a Hide by the person wrote buddyEnabled too). A sign-out (no agents) is neither.
    if (had && available() && !feature) {
      config.buddyShown = false;
      save();
    } else if (feature && available() && config.buddyShown === false && config.buddyEnabled !== false) {
      delete config.buddyShown;
      save();
    }
    sync();
    refresh();
  });
  ipcMain.handle("buddy:settings", (e) => trusted(e, win) ? settings() : { agentId: null });
  // this page knows sizes and sides: give it its own window, and everything it should know
  ipcMain.on("buddy:ready", (e) => {
    if (!trusted(e, win)) return;
    newPage = true;
    told = pointed = "";
    aimed = null;
    relayout();
    if (going) win.webContents.send("companion:signal", going);
    if (towardTimer) glance();
  });
  ipcMain.on("buddy:ignore", (e, ignore) => {
    if (!trusted(e, win) || typeof ignore !== "boolean" || drag) return;
    win.setIgnoreMouseEvents(ignore, { forward: true });
    // The page has the cursor on the bubble: look where it really is, soon, and say so either way. A
    // quick pass over it can end without the page hearing, and the window would go on taking clicks.
    if (!ignore) {
      pointed = "";
      wake();
    }
  });
  ipcMain.on("buddy:expand", (e, value) => {
    if (!trusted(e, win) || typeof value !== "boolean" || value === expanded) return;
    expanded = value;
    put();
  });
  const reducedMotion = () => systemPreferences?.getAnimationSettings?.().prefersReducedMotion === true;
  // it follows the cursor while held; dropped, it goes to the nearer side (at once when the page says `still`)
  ipcMain.on("buddy:drag", (e, phase, still) => {
    if (!trusted(e, win)) return;
    if (phase === "start") {
      drag = { cursor: screen.getCursorScreenPoint(), from: null };
      win.setIgnoreMouseEvents(false);
    } else if (phase === "move" && drag) {
      if (!drag.from) {
        drag.from = middle; // from wherever it is, even mid-glide
        stopGlide();
      }
      const p = screen.getCursorScreenPoint();
      middle = onScreen({ x: drag.from.x + p.x - drag.cursor.x, y: drag.from.y + p.y - drag.cursor.y });
      win.setBounds(bounds());
      tell();
    } else if (phase === "end" && drag) {
      const moved = !!drag.from;
      drag = null;
      // a click moves nothing, so it changes nothing that was chosen
      if (!moved) return;
      touched(); // nor was it a click
      const from = middle;
      keepAt(from);
      findPlace();
      if (still === true || reducedMotion()) put();
      else glide(from);
    }
  });
  // a right-click on the bubble (a click, on older pages): the same launcher menu as the menu bar icon, at the cursor
  ipcMain.on("buddy:menu", (e) => {
    if (!trusted(e, win) || drag) return;
    touched(); // it was for the menu: no click its page may still speak of
    const over = win;
    // Windows only closes a menu properly over a window that can take focus: it can while the menu is up
    const windows = process.platform === "win32";
    if (windows) { over.setFocusable(true); over.setSkipTaskbar(true); over.focus(); } // focusable mustn't mean on the taskbar
    launcher(over, () => { if (windows && !over.isDestroyed()) over.setFocusable(false); });
  });
  // a click: pointing, or its agent's small chat beside it. The page may say it's the chat they need, never that they clicked
  ipcMain.on("buddy:chat", (e, asks) => {
    if (trusted(e, win) && !drag) chat(agentId(), rect(), touched() && asks !== true);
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
  // screens come and go (a laptop docked, undocked or asleep): the bubble moves, what was chosen stays
  const ready = () => {
    screen.on("display-removed", relayout);
    screen.on("display-added", relayout);
    screen.on("display-metrics-changed", relayout);
  };
  const choose = (id, shown) => {
    // buddyShown decides from now on; buddyEnabled is still written, for older apps reading this file
    if (typeof shown === "boolean") config.buddyShown = config.buddyEnabled = shown;
    config.buddyAgents = { ...config.buddyAgents, [origin]: id };
    save(); sync(); refresh();
  };
  const setOverFullscreen = (on) => {
    config.buddyOverFullscreen = on;
    destroy(); save(); sync(); refresh();
  };
  return {
    ready,
    connect(url) { if (origin !== url) { destroy(); agents = []; leadId = null; feature = false; origin = url; } },
    /** The agents the page sent, for the launcher's list: everyone, whether the bubble shows or not. */
    agents: () => agents.map((a) => ({ ...a })),
    /** Whose bubble it is: the one picked, else the lead, else the first agent. */
    agentId,
    destroy,
    rect,
    /** A small chat came, went, moved or took the keyboard: there may be room for a message now, or none. */
    chatsMoved: () => tell(),
    /** Whether an IPC call comes from the bubble's own page, in its main frame. */
    page: (e) => trusted(e, win),
    /** What's going on here (companion.cjs): its page hears it, and it looks toward the cursor while watched. */
    signal(next) {
      going = next ?? null;
      if (win && going) win.webContents.send("companion:signal", going);
      aim();
    },
    /** What Settings shows: whether there's anyone to show it for, whether it's meant to show, and how. */
    state: () => ({
      available: available(),
      shown: meant(),
      agentId: choice(),
      agents: agents.map(({ id, name }) => ({ id, name })),
      // only a Mac can float it over another app's full screen
      overFullscreen: process.platform === "darwin" ? overFullscreen() : null,
      size: size(),
      opacity: opacity(),
      tuck: bubble().tuck === true,
    }),
    /** Change it from Settings: shown, whose bubble (null: the lead or first), over full screen, size, see-through, tuck. */
    set({ shown, agentId, overFullscreen: over, size: px, opacity: see, tuck } = {}) {
      if (typeof over === "boolean" && process.platform === "darwin" && over !== overFullscreen()) setOverFullscreen(over);
      const changes = {
        ...(SIZES.includes(px) ? { size: px } : {}),
        ...(Number.isFinite(see) ? { opacity: within(see, 0.4, 1) } : {}),
        ...(typeof tuck === "boolean" ? { tuck } : {}),
      };
      if (Object.keys(changes).length) {
        config.bubble = { ...bubble(), ...changes };
        save(); relayout(); refresh();
      }
      if (agentId !== undefined || typeof shown === "boolean") choose(agentId === undefined ? choice() : agentId, shown);
    },
  };
};
module.exports.nextLook = nextLook;
