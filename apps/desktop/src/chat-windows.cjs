// Small single-chat windows: a chat torn out of the main window, an agent picked from the launcher,
// a click on the desktop bubble or files dropped on it, things pointed at. Each shows the hub's own page
// in compact mode (`?compact=1`): the same chat, store and composer as the main window, no sidebar. Point
// and Chat's message box is one too (`box=1`): only the box, beside what was pointed at.
const path = require("node:path");
const { mainFrameUrl, onOrigin, isPage, stayPut } = require("./trust.cjs");
const { MAX_LAUNCH, cleanPicks, typedText } = require("./point-picks.cjs");
const { cleanAsked } = require("./ask-bubble.cjs");

const SIZE = { width: 360, height: 520 };
const MIN = { width: 320, height: 400 };
const GAP = 12;
/** How many closed windows' untaken requests are kept for the next open of the same chat. */
const KEPT_MAX = 5;
/** A window's place is saved this long after it stops moving. */
const SAVE_AFTER = 400;
/** The message box beside what was pointed at: this wide, and as tall as its page says. */
const BOX = { width: 440, min: 44, max: 520 };
/** A box whose page hasn't said how tall it is by now becomes the small chat. */
const FIT_WAIT = 4000;
/** As long as a message may be. */
const MAX_WORDS = 40_000;
/** A window closed while a message is still on its way waits this long, out of sight, for it to go. */
const LEAVE_WAIT = 60_000;
/** How long after a real click or key in a window its page may ask to start pointing (as work.cjs does). */
const CLICK_MS = 5000;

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
 * its right edge; level with its top, or with `level: "bottom"` its bottom (beside the bubble), and
 * always on the screen.
 */
function besideRect(rect, size, area, gap = GAP, level = "top") {
  const w = Math.min(size.width, area.width);
  const right = rect.x + rect.width + gap;
  const left = rect.x - gap - w;
  const x = right + w <= area.x + area.width ? right : left >= area.x ? left : rect.x + rect.width - w - gap;
  const y = level === "bottom" ? rect.y + rect.height - Math.min(size.height, area.height) : rect.y;
  return clampToArea({ x, y, width: w, height: size.height }, area);
}

/** The keys a request can be found by: its chat, and the agent whose chat it is. */
function requestKeys({ channelId, agentId }) {
  return [channelId ? `chat:${channelId}` : null, agentId ? `agent:${agentId}` : null].filter(Boolean);
}

/** A chat's address (the chat, a new session, a thread, a message in one), as Expand and Pop out hand it over. */
const CHAT_ROUTE = /^#\/c\/[^?#\s/]+(?:\/new|(?:\/(?:t|m)\/[^?#\s/]+)*)$/;

/** Any address of Bubble AI's own a small chat may ask the main window for: nothing that could end up outside it. */
const APP_ROUTE = /^#\/[^\s"'`<>\\\p{C}]*$/u;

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

/** Which of a chat's message boxes: a thread's (its id) or a new session's; else null, the chat's own. */
const boxId = (v) => (v === "new" ? "new" : plainId(v));

/** More typed words after others: straight on when they `follow` (they may be inside a word), else with a space between them. */
const joinWords = (a, b, follows) => (follows || !a || !b || /\s$/.test(a) || /^[\s.,!?;:)]/.test(b) ? a + b : `${a} ${b}`);

/** A request added to one not taken yet: the newer says where to go, and the earlier one's call, files, picks and typed words come along. */
function mergeRequests(prev, next) {
  const picks = [...(prev?.picks ?? []), ...(next.picks ?? [])].slice(0, MAX_LAUNCH);
  const text = typedText(joinWords(prev?.text ?? "", next.text ?? "", next.follows));
  const handed = [...(prev?.handed ?? []), ...(next.handed ?? [])];
  const asked = cleanAsked([...(prev?.asked ?? []), ...(next.asked ?? [])]);
  // the message box they're for: the newest pointing's, else the one an earlier one was for
  const box = next.picks?.length || next.asked?.length || next.text ? next.threadId : prev?.threadId;
  const { threadId: _, follows: _follows, said, ...rest } = next;
  return {
    ...rest,
    call: !!(prev?.call || next.call),
    files: [...(prev?.files ?? []), ...(next.files ?? [])],
    ...(picks.length ? { picks } : {}),
    ...(asked.length ? { asked } : {}),
    ...(text ? { text } : {}),
    // whether they go on from words the page has already
    // for what's said next on a call only while all of it is
    ...(said && (!prev || prev.said) ? { said: true } : {}),
    ...((prev?.text ? prev.follows : next.follows) && text ? { follows: true } : {}),
    ...(box ? { threadId: box } : {}),
    ...(handed.length ? { handed } : {}),
  };
}

/** What each of the chat's message boxes held of the screen, checked like picks, for the main window's. */
function handoffPicks(handoff) {
  const list = handoff && typeof handoff === "object" && Array.isArray(handoff.picks) ? handoff.picks : [];
  return list.slice(0, 10).flatMap((h) => {
    const threadId = h?.threadId === null ? null : boxId(h?.threadId);
    const picks = cleanPicks(h?.picks);
    const asked = cleanAsked(h?.asked);
    if ((!picks.length && !asked.length) || (threadId === null && h.threadId !== null)) return [];
    // the words and files that were with them: a whole message's
    const text = typedText(h.text, MAX_WORDS);
    const files = (Array.isArray(h.files) ? h.files : []).slice(0, 20).flatMap((f) => (plainId(f?.id) && shortText(f?.name, 500) ? [{ id: f.id, name: f.name, ...(Number.isFinite(f.size) ? { size: f.size } : {}) }] : []));
    return [{ threadId, picks, ...(asked.length ? { asked } : {}), ...(text ? { text } : {}), ...(files.length ? { files } : {}) }];
  });
}

/**
 * Listen for the person's own clicks and keys in a window: what the system gave it, never what its page
 * made up. The answer says, once for each, whether there was one just now.
 */
function watchTouches(contents, now = () => Date.now()) {
  let at = -Infinity;
  const touch = () => (at = now());
  contents.on("input-event", (_e, input) => { if (["mouseDown", "mouseUp", "rawKeyDown", "keyDown"].includes(input?.type)) touch(); });
  contents.on("before-input-event", (_e, input) => { if (input?.type === "keyDown") touch(); });
  return () => {
    const fresh = now() - at <= CLICK_MS;
    at = -Infinity;
    return fresh;
  };
}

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
 *   openInMain: (request: { channelId: string | null, route: string, replies?: ReturnType<typeof handoffReplies>, handed?: ReturnType<typeof handoffPicks> }) => void,
 *   boxClosed?: (win: any) => void,
 *   openRoute?: (route: string) => void,
 *   call?: (channelId: string) => void,
 *   moved?: () => void,
 *   quitting?: () => boolean,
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
  /** key → a request a window closed on before its page took it (files or a call), in memory only */
  const kept = new Map();
  let opened = 0;
  const offlinePage = d.offlinePage ?? path.join(__dirname, "chat-window-offline.html");

  const remembered = () => (d.config.chatWindows ??= {});
  const entryFor = (e) => {
    const entry = byContents.get(e.sender);
    return entry && !entry.win.isDestroyed() && onOrigin(mainFrameUrl(e, entry.win) ?? "", d.origin()) ? entry : null;
  };

  const keysFor = (request) => {
    const keys = requestKeys(request);
    return keys.length ? keys : ["agent:lead"];
  };
  const openFor = (keys) => keys.map((k) => byKey.get(k)).find((e) => e && !e.win.isDestroyed());

  // on a Mac a pinned chat follows you to every desktop, and any of them can open over a full-screen app
  const spaces = (win, pinned) => {
    if (d.platform === "darwin") win.setVisibleOnAllWorkspaces?.(pinned, { visibleOnFullScreen: true, skipTransformProcessType: true });
  };
  // up front with the keyboard: a Mac panel is shown without activating the app, then made key. `quiet`:
  // shown, but the keyboard stays where it is (pointing keeps it until the message box has what it was given)
  const front = (win, quiet = false) => {
    if (d.platform === "darwin" || quiet) win.showInactive();
    else win.show();
    if (!quiet) win.focus();
  };

  /** The error page's own calls: from one of these windows, whose main frame is exactly that page. */
  const offlineEntry = (e) => {
    const entry = byContents.get(e.sender);
    return entry && !entry.win.isDestroyed() && isPage(mainFrameUrl(e, entry.win) ?? "", offlinePage) ? entry : null;
  };

  // what a window closed on before its page took it: the hub page loading isn't enough (the workspace
  // behind it can still fail), so only the page taking it, or a server switch, lets it go
  function keep(entry) {
    const p = entry.pending;
    // what a message box held goes with it
    if (entry.dropPending || entry.box || !p || !(p.files?.length || p.picks?.length || p.asked?.length || p.handed?.length || p.text || p.call)) return;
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
    // a message box's size and place are never kept
    if (entry.box || entry.win.isDestroyed() || entry.win.isMinimized?.() || entry.win.isFullScreen?.()) return;
    const b = entry.win.getBounds();
    remembered()[entry.home] = { x: b.x, y: b.y, width: b.width, height: b.height, pinned: entry.pinned };
    const keys = Object.keys(remembered());
    // a person's window places, not every chat they ever popped out
    if (keys.length > 50) delete remembered()[keys[0]];
    d.save();
  }

  /** Where a new window goes: beside what it's about, where this chat's window was last, or cascaded on the cursor's screen. */
  function placement(home, near, level) {
    const cursor = d.screen.getCursorScreenPoint();
    if (near) return besideRect(near, SIZE, d.screen.getDisplayMatching(near).workArea, GAP, level);
    const last = remembered()[home];
    if (last && Number.isFinite(last.x) && Number.isFinite(last.y)) {
      const b = { x: last.x, y: last.y, width: last.width || SIZE.width, height: last.height || SIZE.height };
      return clampToArea(b, d.screen.getDisplayMatching(b).workArea);
    }
    const area = d.screen.getDisplayNearestPoint(cursor).workArea;
    const step = (opened % 6) * 28;
    return clampToArea({ x: area.x + area.width - SIZE.width - 40 - step, y: area.y + 60 + step, ...SIZE }, area);
  }

  function create(request, keys, { near = null, level, pin, box = false, quiet = false, onReady = null } = {}) {
    const origin = d.origin();
    const earlier = takeKept(keys);
    if (earlier) request = mergeRequests(earlier, request);
    const home = keys[0];
    const last = remembered()[home];
    const pinned = typeof pin === "boolean" ? pin : !!last?.pinned;
    const boxed = box && !!near;
    // a message box is placed once its page says how tall it is
    const bounds = boxed ? { x: Math.round(near.x), y: Math.round(near.y), width: BOX.width, height: BOX.min } : placement(home, near, level);
    const win = new d.BrowserWindow({
      ...bounds,
      ...(boxed
        ? { transparent: true, backgroundColor: "#00000000", resizable: false, minimizable: false, maximizable: false }
        : { minWidth: MIN.width, minHeight: MIN.height, backgroundColor: d.background?.() ?? "#ffffff" }),
      title: "Bubble AI",
      ...(d.icon ? { icon: d.icon } : {}),
      show: false,
      // the page draws its own header and Close everywhere (macOS still rounds the corners); a panel on a
      // Mac, so typing in it doesn't bring the whole app forward
      frame: false,
      ...(d.platform === "darwin" ? { type: "panel" } : {}),
      fullscreenable: false,
      alwaysOnTop: pinned,
      webPreferences: { preload: d.preload, contextIsolation: true, sandbox: true, spellcheck: true },
    });
    const place = request.route ?? (request.channelId ? `#/c/${encodeURIComponent(request.channelId)}` : "#/");
    const url = `${origin}/?compact=1${boxed ? "&box=1" : ""}${place}`;
    // `given`: everything a box was given, for the small chat it may have to become
    const entry = { win, keys: new Set(keys), home, pinned, pending: request, webContents: win.webContents, url, failed: false, seq: 0, box: boxed, near, given: request, side: null, shown: false, quiet, onReady, fitTimer: null, replaced: false, busy: false, leaving: null, touched: watchTouches(win.webContents) };
    const why = (code) => (code === -106 ? "offline" : code === -7 || code === -118 ? "timeout" : "unreachable");
    const showOffline = (code) => {
      if (win.isDestroyed() || entry.failed) return;
      // a message box that can't load is the small chat instead
      if (entry.box && !entry.shown) return becomeChat(entry);
      entry.failed = true;
      Promise.resolve(win.loadFile(offlinePage, { query: { why: why(code) } })).catch(() => {});
    };
    /** (Re)load the hub's page; the pending request stays put until the page takes it. */
    entry.load = () => {
      if (win.isDestroyed()) return;
      entry.failed = entry.busy = false;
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
    // its page crashed. These windows' Close, and the bar they're dragged by, are drawn by the page, so it's
    // the page with Retry and Close instead; a message box is the small chat, with what it was given
    win.webContents.on("render-process-gone", (_e, details) => {
      if (win.isDestroyed() || details?.reason === "clean-exit") return;
      entry.busy = false;
      if (entry.box) return becomeChat(entry, true);
      showOffline(0);
      bringBack(entry);
    });
    opened++;
    for (const k of keys) byKey.set(k, entry);
    byContents.set(win.webContents, entry);
    if (pinned) win.setAlwaysOnTop(true, "floating");
    spaces(win, pinned);
    win.setMenuBarVisibility?.(false);
    stayPut(win.webContents);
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
    // a page stays for a file on its way to an agent's computer, but not when Bubble AI goes to another server, or
    // quits: one window that stays would call the whole quit off, with everything else stopped already
    win.webContents.on("will-prevent-unload", (e) => (entry.dropPending || d.quitting?.()) && e.preventDefault());
    win.once("ready-to-show", () => {
      if (!win.isDestroyed() && !entry.box && !entry.leaving) front(win, entry.quiet);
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
    for (const change of ["show", "hide", "focus", "blur", "move", "resize"]) win.on(change, () => d.moved?.());
    win.on("close", (e) => {
      clearTimeout(settle);
      remember(entry);
      // however it was closed, a message still on its way goes first
      if (!entry.busy || entry.dropPending || d.quitting?.()) return;
      e?.preventDefault?.();
      putAway(entry);
    });
    win.on("closed", () => {
      clearTimeout(settle);
      clearTimeout(entry.fitTimer);
      clearTimeout(entry.leaving);
      keep(entry);
      for (const k of entry.keys) if (byKey.get(k) === entry) byKey.delete(k);
      entry.keys.clear();
      byContents.delete(entry.webContents);
      entry.pending = null;
      if (entry.box && !entry.replaced) d.boxClosed?.(win);
      d.moved?.();
    });
    if (entry.box) {
      entry.fitTimer = setTimeout(() => becomeChat(entry), FIT_WAIT);
      entry.fitTimer.unref?.();
    }
    entry.load();
    return entry;
  }

  /** Closed while a message or a file is still on its way: out of sight, and gone once that has. */
  function putAway(entry) {
    if (entry.leaving) return;
    // taking this long, they see it again instead of it going unsaid; closed again then, it closes
    entry.leaving = setTimeout(() => {
      entry.busy = false;
      bringBack(entry);
    }, LEAVE_WAIT);
    entry.leaving.unref?.();
    entry.win.hide();
    // for whoever pointed at things beside it, it's closed
    if (entry.box) d.boxClosed?.(entry.win);
  }

  /** Not leaving after all: what it was sending didn't go. */
  function bringBack(entry) {
    if (!stay(entry) || entry.win.isDestroyed()) return;
    front(entry.win, true);
  }

  /** It's wanted again: true when it had been put away. */
  function stay(entry) {
    if (!entry.leaving) return false;
    clearTimeout(entry.leaving);
    entry.leaving = null;
    return true;
  }

  /** Whoever gave this window something hears, once, that it has it (a box: that it's up). False when nobody waits. */
  function ready(entry) {
    const fn = entry.onReady;
    entry.onReady = null;
    fn?.(entry.win, { box: entry.box });
    return !!fn;
  }

  /** A message box is as tall as its page says: under the last pick, or above it when there's no room, always on that screen. */
  function fit(entry, height) {
    const near = entry.near;
    const area = d.screen.getDisplayMatching(near).workArea;
    const now = entry.win.getBounds();
    // the side is chosen once; after that the box grows away from the pick
    entry.side ??= near.y + near.height + GAP + height <= area.y + area.height ? "below" : "above";
    const y = entry.shown ? (entry.side === "below" ? now.y : now.y + now.height - height) : entry.side === "below" ? near.y + near.height + GAP : near.y - GAP - height;
    // ending where the pick ends, as the board draws it
    const x = entry.shown ? now.x : Math.max(area.x + GAP, Math.min(near.x + near.width - BOX.width, area.x + area.width - BOX.width - GAP));
    entry.win.setBounds({ x: Math.round(x), y: Math.round(Math.max(area.y, Math.min(y, area.y + area.height - height))), width: BOX.width, height });
    if (entry.shown) return;
    entry.shown = true;
    clearTimeout(entry.fitTimer);
    // pointing sends on what was typed before it shows, and gives it the keyboard; opened any other way, it takes it,
    // unless it's to leave the keyboard where it is: someone may be typing there
    const waited = ready(entry);
    entry.win.showInactive();
    if (!waited && !entry.quiet) entry.win.focus();
  }

  /** The message went out: the box becomes the small chat near the same place, remembered and pinned as usual. */
  function unbox(entry) {
    entry.box = false;
    clearTimeout(entry.fitTimer);
    // loaded again, it's the chat
    entry.url = entry.url.replace("&box=1", "");
    const b = entry.win.getBounds();
    const area = d.screen.getDisplayMatching(b).workArea;
    entry.win.setResizable?.(true);
    entry.win.setMinimumSize?.(MIN.width, MIN.height);
    entry.win.setBackgroundColor?.(d.background?.() ?? "#ffffff");
    // a see-through window has no shadow of its own until it's told
    entry.win.setHasShadow?.(true);
    entry.win.setBounds(clampToArea({ x: b.x + b.width - SIZE.width, y: entry.side === "above" ? b.y + b.height - SIZE.height : b.y, ...SIZE }, area));
    if (!entry.shown) front(entry.win, true);
    entry.shown = true;
    remember(entry);
    // no longer a box beside the picks
    d.boxClosed?.(entry.win);
  }

  /** A box whose page can't load, never says how tall it is, or crashed (once it's up, too) becomes the small chat, shown as that is today. */
  function becomeChat(entry, crashed = false) {
    if (!entry.box || (entry.shown && !crashed) || entry.win.isDestroyed()) return;
    const { given, near, quiet, onReady } = entry;
    const keys = [...entry.keys];
    entry.dropPending = true;
    // one that was up is gone for whoever pointed beside it; one that wasn't is still waited for
    entry.replaced = !entry.shown;
    entry.win.destroy();
    create(given, keys, { near, pin: true, quiet, onReady });
  }

  /**
   * Open a chat in its own small window, or bring back the one already open for it. `near` puts it
   * beside a place on screen (`level: "bottom"`: their bottom edges level), unless it's open and
   * pinned: then it stays where it is. `pin` keeps it above other apps; `into` names the window it goes
   * back to (the one Point and Chat was asked from), whatever it's keyed by. `box`: a new one opens as
   * only the message box beside `near`. `quiet` leaves the keyboard where it is; `onReady(win, { box })`
   * hears once the page has the request (a box: once it's up).
   */
  function open(request, opts = {}) {
    if (!d.origin()) return null;
    const keys = keysFor(request);
    const existing = (opts.into && windows().find((e) => e.win === opts.into)) || openFor(keys);
    if (!existing) return create(request, keys, opts);
    stay(existing);
    if (existing.box) existing.given = mergeRequests(existing.given, request);
    if (opts.onReady) existing.onReady = opts.onReady;
    // already open: it takes the new files, picks, words (or place, or call) on top of any it hasn't taken yet, and comes forward
    if (request.files?.length || request.picks?.length || request.asked?.length || request.handed?.length || request.text || request.call || request.route || opts.onReady) {
      existing.pending = mergeRequests(existing.pending, request);
      if (!existing.failed) existing.win.webContents.send("chat-window:pending");
    }
    // its page never came up: reselecting it tries again
    if (existing.failed) existing.load();
    if (opts.near && !existing.pinned && !existing.box) existing.win.setBounds(besideRect(opts.near, existing.win.getBounds(), d.screen.getDisplayMatching(opts.near).workArea, GAP, opts.level));
    if (typeof opts.pin === "boolean") setPinned(existing, opts.pin);
    if (existing.win.isMinimized()) existing.win.restore();
    // a box not up yet shows once its page says how tall it is
    if (!existing.box || existing.shown) front(existing.win, opts.quiet);
    return existing;
  }

  /** A click on the bubble: the chat in use is put away again (a pinned one stays); else it opens. */
  function toggle(request, opts = {}) {
    const entry = openFor(keysFor(request));
    if (entry && !entry.pinned && entry.win.isFocused()) {
      entry.win.close();
      return null;
    }
    return open(request, opts);
  }

  function setPinned(entry, on) {
    entry.pinned = on;
    entry.win.setAlwaysOnTop(on, "floating");
    spaces(entry.win, on);
    remember(entry);
    return on;
  }

  /** Every window still open, whether or not a chat or agent finds it any more. */
  const windows = () => [...byContents.values()].filter((e) => !e.win.isDestroyed());

  function closeAll() {
    kept.clear();
    for (const entry of windows()) {
      entry.dropPending = true;
      entry.win.close();
    }
  }

  /** Tell every small chat whose page is on the hub (what's going on here). */
  function broadcast(channel, data) {
    for (const { win } of windows()) if (onOrigin(win.webContents.getURL(), d.origin())) win.webContents.send(channel, data);
  }

  // --- what the windows (and the main window's Pop out) may ask ---------------------------------

  // the page takes what it opened for (an agent, files, a call) once it's ready for it
  d.ipcMain.handle("chat-window:take", (e) => {
    const entry = entryFor(e);
    if (!entry) return null;
    const pending = entry.pending;
    entry.pending = null;
    // its page has it (a box not up yet is heard from once it says how tall it is). Heard after the answer
    // is on its way, so what's sent on next can't arrive before it
    if (!entry.box || entry.shown) setImmediate(() => !entry.win.isDestroyed() && ready(entry));
    return { request: pending, pinned: entry.pinned };
  });
  // a message box says how tall it is, and when its message went out
  d.ipcMain.on("chat-window:fit", (e, height) => {
    const entry = entryFor(e);
    if (entry?.box && Number.isFinite(height)) fit(entry, Math.round(Math.max(BOX.min, Math.min(height, BOX.max))));
  });
  d.ipcMain.on("chat-window:unbox", (e) => {
    const entry = entryFor(e);
    // closed meanwhile: nothing left to become
    if (entry?.box && !entry.leaving) unbox(entry);
  });
  // the page says whether a message or a file is still on its way from it, and, once not, whether it failed
  d.ipcMain.on("chat-window:busy", (e, on, failed) => {
    const entry = entryFor(e);
    if (!entry || typeof on !== "boolean") return;
    entry.busy = on;
    if (on || !entry.leaving) return;
    if (failed === true) bringBack(entry);
    else entry.win.close();
  });
  // the page says which chat (and agent) it shows now: the window is found under those, and no longer
  // under what it showed before. Its place is still saved under the one it opened for (home).
  d.ipcMain.on("chat-window:identify", (e, ids) => {
    const entry = entryFor(e);
    if (!entry || !ids || typeof ids !== "object") return;
    const keys = requestKeys({ channelId: typeof ids.channelId === "string" ? ids.channelId : null, agentId: typeof ids.agentId === "string" ? ids.agentId : null });
    if (!keys.length) return;
    for (const k of entry.keys) if (byKey.get(k) === entry) byKey.delete(k);
    entry.keys.clear();
    for (const k of keys) {
      const other = byKey.get(k);
      if (other && !other.win.isDestroyed()) continue; // another window has it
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
    const handed = handoffPicks(handoff);
    d.openInMain({ channelId, route, ...(replies.length ? { replies } : {}), ...(handed.length ? { handed } : {}) });
    entry.win.close();
  });
  // any other address of Bubble AI, in the main window; this one stays open
  d.ipcMain.on("chat-window:open-route", (e, route) => {
    if (entryFor(e) && typeof route === "string" && route.length <= 600 && APP_ROUTE.test(route)) d.openRoute?.(route);
  });
  // a call from here starts in the main window's page, which holds the microphone
  d.ipcMain.on("chat-window:call", (e, channelId) => {
    if (entryFor(e) && plainId(channelId)) d.call?.(channelId);
  });
  d.ipcMain.on("chat-window:close", (e) => entryFor(e)?.win.close());
  // the error page's Retry and Close: only that page, in one of these windows' main frame
  d.ipcMain.on("chat-window:retry", (e) => offlineEntry(e)?.load());
  d.ipcMain.on("chat-window:offline-close", (e) => offlineEntry(e)?.win.close());
  // the main window's Pop out: this chat in a window of its own, at the place in it that was open
  d.ipcMain.handle("chat-window:open", (e, channelId, route, handoff) => {
    if (!d.fromMain(e) || typeof channelId !== "string" || !channelId || channelId.length > 200) return false;
    const handed = handoffPicks(handoff);
    return !!open({ channelId, agentId: null, call: false, files: [], route: routeChat(route) === channelId ? route : null, ...(handed.length ? { handed } : {}) });
  });

  return {
    open,
    toggle,
    closeAll,
    broadcast,
    /** a call from one of these windows' own page, on the hub it was opened for (its main frame only) */
    fromWindow: (e) => !!entryFor(e),
    /** that window, for such a call, else null */
    windowOf: (e) => entryFor(e)?.win ?? null,
    /** whether the person just clicked or typed in the window such a call came from */
    touched: (e) => !!entryFor(e)?.touched(),
    /** whether a window is a message box beside what was pointed at */
    isBox: (win) => windows().some((e) => e.win === win && e.box),
    /** how many are open */
    count: () => windows().length,
    /** where the ones being used are: the one with the keyboard, and any kept on top */
    inUse: () => windows().filter((e) => e.win.isVisible() && (e.pinned || e.win.isFocused())).map((e) => e.win.getBounds()),
    /** the windows themselves */
    windows: () => windows().map((e) => e.win),
    /** the window open for a chat or an agent, if any */
    find: (request) => requestKeys(request).map((k) => byKey.get(k)).find((e) => e && !e.win.isDestroyed())?.win ?? null,
  };
}

module.exports = { SIZE, MIN, BOX, SAVE_AFTER, FIT_WAIT, LEAVE_WAIT, CHAT_ROUTE, plainId, boxId, routeChat, handoffReplies, handoffPicks, mergeRequests, watchTouches, clampToArea, besideRect, requestKeys, createChatWindows };
