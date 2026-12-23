// Small single-chat windows: a chat torn out of the main window, an agent picked from the launcher,
// files dropped on the desktop bubble, a Point and Chat picture. Each shows the hub's own page in
// compact mode (`?compact=1`): the same chat, store and composer as the main window, no sidebar.
const path = require("node:path");
const { mainFrameUrl, onOrigin, isPage } = require("./trust.cjs");

const SIZE = { width: 420, height: 620 };
const MIN = { width: 340, height: 460 };
const GAP = 12;
/** How many unloaded windows' requests are kept for the next open of the same chat. */
const KEPT_MAX = 5;
/** A window's place is saved this long after it stops moving. */
const SAVE_AFTER = 400;

/** Keep a window inside the screen's usable area, shrinking it only when it can't fit. */
function clampToArea(b, area) {
  const width = Math.round(Math.min(Math.max(b.width, MIN.width), area.width));
  const height = Math.round(Math.min(Math.max(b.height, MIN.height), area.height));
  return {
    x: Math.round(Math.max(area.x, Math.min(b.x, area.x + area.width - width))),
    y: Math.round(Math.max(area.y, Math.min(b.y, area.y + area.height - height))),
    width,
    height,
  };
}

/**
 * Where a chat about something on screen goes: beside it on the right, else on the left, else over
 * its top-right corner; level with its top, and always on the screen.
 */
function besideRect(rect, size, area, gap = GAP) {
  const w = Math.min(size.width, area.width);
  const right = rect.x + rect.width + gap;
  const left = rect.x - gap - w;
  const x = right + w <= area.x + area.width ? right : left >= area.x ? left : rect.x + rect.width - w - gap;
  return clampToArea({ x, y: rect.y, width: w, height: size.height }, area);
}

/** The keys a request can be found by: its chat, and the agent whose chat it is. */
function requestKeys({ channelId, agentId }) {
  return [channelId ? `chat:${channelId}` : null, agentId ? `agent:${agentId}` : null].filter(Boolean);
}

/** A chat address the main window may be sent to (a chat, a thread, a message in one). */
const CHAT_ROUTE = /^#\/c\/[^?#\s/]+(?:\/(?:t|m)\/[^?#\s/]+)*$/;

/** The chat an address is in, or null when it isn't a chat address (or doesn't decode). */
function routeChat(route) {
  if (typeof route !== "string" || !CHAT_ROUTE.test(route)) return null;
  try {
    return decodeURIComponent(route.split("/")[2]) || null;
  } catch {
    return null;
  }
}

/** A short plain string, or null. */
const shortText = (v, max, empty = false) => (typeof v === "string" && (empty || v.length > 0) && v.length <= max ? v : null);
/** An id that's safe in an address: no slash, space or control character. */
const plainId = (v) => {
  const id = shortText(v, 200);
  return id && !/[\/\s\u0000-\u001f\u007f]/.test(id) ? id : null;
};

/**
 * What Expand hands the main window besides the address: the reply each of the chat's composers had
 * picked (it isn't stored while nothing is typed, so it would go with the closing window). Only
 * well-formed ones, a few at most: [{ threadId: string | null, replyTo: { id, name, snippet } }].
 */
function handoffReplies(handoff) {
  const list = handoff && typeof handoff === "object" && Array.isArray(handoff.replies) ? handoff.replies : [];
  const out = [];
  for (const r of list.slice(0, 10)) {
    if (!r || typeof r !== "object" || !r.replyTo || typeof r.replyTo !== "object") continue;
    const threadId = r.threadId === null ? null : plainId(r.threadId);
    if (r.threadId !== null && !threadId) continue;
    const id = plainId(r.replyTo.id);
    const name = shortText(r.replyTo.name, 200, true);
    const snippet = shortText(r.replyTo.snippet, 500, true);
    if (!id || name === null || snippet === null) continue;
    out.push({ threadId, replyTo: { id, name, snippet } });
  }
  return out;
}

/**
 * @param {{
 *   BrowserWindow: any, screen: any, ipcMain: any,
 *   preload: string, icon?: string, platform: string,
 *   config: Record<string, any>, save: () => void,
 *   origin: () => string | null,
 *   fromMain: (e: any) => boolean,
 *   openInMain: (request: { channelId: string | null, route: string, replies?: ReturnType<typeof handoffReplies> }) => void,
 *   openExternal: (url: string) => void,
 *   background?: () => string,
 *   offlinePage?: string,
 * }} d
 */
function createChatWindows(d) {
  /** key → entry; one entry can be under several keys (its chat and its agent) */
  const byKey = new Map();
  /** webContents → entry, for answering a window's own calls */
  const byContents = new Map();
  /** key → a request a window closed on before its page ever loaded (files or a call), in memory only */
  const kept = new Map();
  let opened = 0;
  const offlinePage = d.offlinePage ?? path.join(__dirname, "chat-window-offline.html");

  const remembered = () => (d.config.chatWindows ??= {});
  const entryFor = (e) => {
    const entry = byContents.get(e.sender);
    return entry && !entry.win.isDestroyed() && onOrigin(mainFrameUrl(e, entry.win) ?? "", d.origin()) ? entry : null;
  };

  /** The error page's own calls: from one of these windows, whose main frame is exactly that page. */
  const offlineEntry = (e) => {
    const entry = byContents.get(e.sender);
    return entry && !entry.win.isDestroyed() && isPage(mainFrameUrl(e, entry.win) ?? "", offlinePage) ? entry : null;
  };

  const mergeRequests = (prev, next) => ({ ...next, call: !!(prev?.call || next.call), files: [...(prev?.files ?? []), ...(next.files ?? [])] });

  function keep(entry) {
    const p = entry.pending;
    if (entry.loaded || entry.dropPending || !p || !(p.files?.length || p.call)) return;
    for (const k of entry.keys) {
      kept.set(k, p);
      if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value);
    }
  }

  function takeKept(keys) {
    const k = keys.find((key) => kept.has(key));
    if (!k) return null;
    const p = kept.get(k);
    for (const [key, v] of [...kept]) if (v === p) kept.delete(key);
    return p;
  }

  function remember(entry) {
    if (entry.win.isDestroyed() || entry.win.isMinimized?.() || entry.win.isFullScreen?.()) return;
    const b = entry.win.getBounds();
    remembered()[entry.home] = { x: b.x, y: b.y, width: b.width, height: b.height, pinned: entry.pinned };
    const keys = Object.keys(remembered());
    // a person's window places, not every chat they ever popped out
    if (keys.length > 50) delete remembered()[keys[0]];
    d.save();
  }

  /** Where a new window goes: beside what it's about, where this chat's window was last, or cascaded on the cursor's screen. */
  function placement(home, near) {
    const cursor = d.screen.getCursorScreenPoint();
    if (near) return besideRect(near, SIZE, d.screen.getDisplayMatching(near).workArea);
    const last = remembered()[home];
    if (last && Number.isFinite(last.x) && Number.isFinite(last.y)) {
      const b = { x: last.x, y: last.y, width: last.width || SIZE.width, height: last.height || SIZE.height };
      return clampToArea(b, d.screen.getDisplayMatching(b).workArea);
    }
    const area = d.screen.getDisplayNearestPoint(cursor).workArea;
    const step = (opened % 6) * 28;
    return clampToArea({ x: area.x + area.width - SIZE.width - 40 - step, y: area.y + 60 + step, ...SIZE }, area);
  }

  function create(request, keys, { near = null, pin } = {}) {
    const origin = d.origin();
    const earlier = takeKept(keys);
    if (earlier) request = mergeRequests(earlier, request);
    const home = keys[0];
    const last = remembered()[home];
    const pinned = typeof pin === "boolean" ? pin : !!last?.pinned;
    const bounds = placement(home, near);
    const mac = d.platform === "darwin";
    const win = new d.BrowserWindow({
      ...bounds,
      minWidth: MIN.width,
      minHeight: MIN.height,
      title: "Bubble AI",
      ...(d.icon ? { icon: d.icon } : {}),
      show: false,
      // macOS keeps its traffic lights over the page's slim header; elsewhere the page draws its own Close
      ...(mac ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 13 } } : { frame: false }),
      fullscreenable: false,
      alwaysOnTop: pinned,
      backgroundColor: d.background?.() ?? "#ffffff",
      webPreferences: { preload: d.preload, contextIsolation: true, sandbox: true, spellcheck: true },
    });
    const url = `${origin}/?compact=1#/${request.channelId ? `c/${encodeURIComponent(request.channelId)}` : ""}`;
    const entry = { win, keys: new Set(keys), home, pinned, pending: request, webContents: win.webContents, url, loaded: false, failed: false, seq: 0 };
    const why = (code) => (code === -106 ? "offline" : code === -7 || code === -118 ? "timeout" : "unreachable");
    const showOffline = (code) => {
      if (win.isDestroyed() || entry.failed) return;
      entry.failed = true;
      Promise.resolve(win.loadFile(offlinePage, { query: { why: why(code), mac: mac ? "1" : "0" } })).catch(() => {});
    };
    /** (Re)load the hub's page; the pending request stays put until the page takes it. */
    entry.load = () => {
      if (win.isDestroyed()) return;
      entry.failed = false;
      const seq = ++entry.seq;
      Promise.resolve(win.loadURL(url)).catch((err) => {
        if (seq !== entry.seq || err?.errno === -3 || err?.code === "ERR_ABORTED") return;
        showOffline(typeof err?.errno === "number" ? err.errno : 0);
      });
    };
    win.webContents.on("did-fail-load", (_e, code, _desc, failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3 || isPage(failedUrl ?? "", offlinePage)) return;
      showOffline(code);
    });
    win.webContents.on("did-finish-load", () => {
      if (onOrigin(win.webContents.getURL?.() ?? win.webContents.mainFrame?.url ?? "", origin)) entry.loaded = true;
    });
    opened++;
    for (const k of keys) byKey.set(k, entry);
    byContents.set(win.webContents, entry);
    if (pinned) win.setAlwaysOnTop(true, "floating");
    win.setMenuBarVisibility?.(false);
    // the page only ever shows the hub; links go to the browser
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:|^mailto:/.test(url) && !onOrigin(url, origin)) d.openExternal(url);
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (e, url) => {
      if (onOrigin(url, origin)) return;
      e.preventDefault();
      if (/^https?:/.test(url)) d.openExternal(url);
    });
    win.once("ready-to-show", () => {
      if (win.isDestroyed()) return;
      win.show();
      win.focus();
    });
    // "moved"/"resized" only fire on macOS and Windows: follow every move and resize (Linux too),
    // saved once it settles, and once more as it closes
    let settle = null;
    const save = () => {
      clearTimeout(settle);
      settle = setTimeout(() => remember(entry), SAVE_AFTER);
    };
    win.on("move", save);
    win.on("resize", save);
    win.on("close", () => {
      clearTimeout(settle);
      remember(entry);
    });
    win.on("closed", () => {
      clearTimeout(settle);
      keep(entry);
      for (const k of entry.keys) if (byKey.get(k) === entry) byKey.delete(k);
      entry.keys.clear();
      byContents.delete(entry.webContents);
      entry.pending = null;
    });
    entry.load();
    return entry;
  }

  /**
   * Open a chat in its own small window, or bring back the one already open for it. `near` puts it
   * beside a place on screen (Point and Chat); `pin` keeps it above other apps.
   */
  function open(request, opts = {}) {
    if (!d.origin()) return null;
    const keys = requestKeys(request);
    if (!keys.length) keys.push("agent:lead");
    const existing = keys.map((k) => byKey.get(k)).find((e) => e && !e.win.isDestroyed());
    if (!existing) return create(request, keys, opts);
    // already open: it takes the new files (or call), and comes forward
    if (request.files?.length || request.call) {
      const prev = existing.pending;
      existing.pending = { ...request, files: [...(prev?.files ?? []), ...(request.files ?? [])] };
      if (!existing.failed) existing.win.webContents.send("chat-window:pending");
    }
    // its page never came up: reselecting it tries again
    if (existing.failed) existing.load();
    if (opts.near) existing.win.setBounds(besideRect(opts.near, existing.win.getBounds(), d.screen.getDisplayMatching(opts.near).workArea));
    if (typeof opts.pin === "boolean") setPinned(existing, opts.pin);
    if (existing.win.isMinimized()) existing.win.restore();
    existing.win.show();
    existing.win.focus();
    return existing;
  }

  function setPinned(entry, on) {
    entry.pinned = on;
    entry.win.setAlwaysOnTop(on, "floating");
    remember(entry);
    return on;
  }

  function closeAll() {
    kept.clear();
    for (const entry of new Set(byKey.values())) {
      entry.dropPending = true;
      if (!entry.win.isDestroyed()) entry.win.close();
    }
  }

  // --- what the windows (and the main window's Pop out) may ask ---------------------------------

  // the page takes what it opened for (an agent, files, a call) once it's ready for it
  d.ipcMain.handle("chat-window:take", (e) => {
    const entry = entryFor(e);
    if (!entry) return null;
    const pending = entry.pending;
    entry.pending = null;
    return { request: pending, pinned: entry.pinned };
  });
  // the page found its chat (an agent's DM): the window is found under it too from now on
  d.ipcMain.on("chat-window:identify", (e, ids) => {
    const entry = entryFor(e);
    if (!entry || !ids || typeof ids !== "object") return;
    const keys = requestKeys({ channelId: typeof ids.channelId === "string" ? ids.channelId : null, agentId: typeof ids.agentId === "string" ? ids.agentId : null });
    for (const k of keys) {
      const other = byKey.get(k);
      if (other && other !== entry && !other.win.isDestroyed()) continue; // another window has it
      byKey.set(k, entry);
      entry.keys.add(k);
    }
  });
  d.ipcMain.handle("chat-window:pin", (e, on) => {
    const entry = entryFor(e);
    return entry && typeof on === "boolean" ? setPinned(entry, on) : null;
  });
  // Expand: the same chat in the main window, with the replies its composers had picked, and this one closes
  d.ipcMain.on("chat-window:expand", (e, route, handoff) => {
    const entry = entryFor(e);
    const channelId = routeChat(route);
    if (!entry || !channelId) return;
    const replies = handoffReplies(handoff);
    d.openInMain({ channelId, route, ...(replies.length ? { replies } : {}) });
    entry.win.close();
  });
  d.ipcMain.on("chat-window:close", (e) => entryFor(e)?.win.close());
  // the error page's Retry and Close: only that page, in one of these windows' main frame
  d.ipcMain.on("chat-window:retry", (e) => offlineEntry(e)?.load());
  d.ipcMain.on("chat-window:offline-close", (e) => offlineEntry(e)?.win.close());
  // the main window's Pop out: this chat in a window of its own
  d.ipcMain.handle("chat-window:open", (e, channelId) => {
    if (!d.fromMain(e) || typeof channelId !== "string" || !channelId || channelId.length > 200) return false;
    return !!open({ channelId, agentId: null, call: false, files: [] });
  });

  return {
    open,
    closeAll,
    /** a call from one of these windows' own page, on the hub it was opened for (its main frame only) */
    fromWindow: (e) => !!entryFor(e),
    /** how many are open (each once, whatever keys it's under) */
    count: () => new Set([...byKey.values()].filter((e) => !e.win.isDestroyed())).size,
    /** the window open for a chat or an agent, if any */
    find: (request) => requestKeys(request).map((k) => byKey.get(k)).find((e) => e && !e.win.isDestroyed())?.win ?? null,
  };
}

module.exports = { SIZE, MIN, SAVE_AFTER, CHAT_ROUTE, routeChat, handoffReplies, clampToArea, besideRect, requestKeys, createChatWindows };
