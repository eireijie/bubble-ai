// Point and Chat (Option+Space on a Mac): point at anything on this computer and
// talk about it. Every screen dims, what's under the pointer is outlined and named, clicks and drags
// pick things (each gets the next number, up to 9), and Done, Return or simply typing hands them to a
// message box. From the keys or the bubble on a Mac that's a box beside the last pick, with the still
// behind it, where pointing goes on. The bubble-eyes helper (`eyes`) says what's under the pointer on a
// Mac; without it, window rectangles and pictures of the screen do. Each screen's overlay only draws and
// passes on what's done: what's there, and what is picked, is worked out and checked here.
const { PANE, askFirst } = require("./permissions.cjs");
const { isPage, mainFrameUrl } = require("./trust.cjs");
const picks = require("./point-picks.cjs");

const { MIN_DRAG, MAX_PICKS, MAX_TYPED, IMAGE_SIDE, AROUND_SIDE, normalizeRect, clampRect, cropRect, toScreen, toLocal, displayWindows, windowAt, sourceFor } = picks;

/** Words and pictures still being read when pointing ends get this long; what's there by then goes. */
const FINISH_WAIT = 1500;
/** The first time, how long to wait to hear whether the helper may read apps. */
const STATUS_WAIT = 400;
/** A question about the screen that isn't answered in this long isn't waited for. */
const ASK_WAIT = 1500;
/** What tells a thing apart is looked for through its whole window, while nobody waits for it. */
const KNOW_WAIT = 4000;
const PICTURE_WAIT = 4000;
/** Bubble AI's own windows, just made see-through, leave the screen before it's pictured. */
const SETTLE_MS = 50;
/** How often the pointer's screen is checked, so the keyboard follows it. */
const FOLLOW_MS = 100;
/** An overlay whose page is in but that never says it's ready is shown anyway, this much later. */
const READY_MS = 500;
/** A blur means another app only when no overlay has the keyboard a moment later. */
const BLUR_MS = 50;
/** Spare overlays are made just after the app is up, and again after each use, a change of screens and waking. */
const WARM_AFTER = 1000;
const REWARM_MS = 500;
/** How far the pointer may wander from where it was widened and keep the wider outline. */
const JITTER = 8;
/** A click takes the outline only if it was answered for this very place (a hand's twitch apart). */
const TWITCH = 2;
/** Clicks and drags in the overlay's first moments were meant for what was there before; keys never are. */
const GRACE_MS = 500;
/** The overlay keeps the keyboard this long at most for the message box to take what it was given. */
const HANDOVER_WAIT = 6000;
/** An app asked for the first time may answer only with its window, this unsure: asked again while the pointer rests. */
const UNSURE = 0.3;
const PLACES = 40; // how many things picked lately can be pictured again
/** Two things that tell where a region went, further apart than this: they don't agree. */
const APART = 2;
const APP_WINDOWS = 4; // how many of a whole app's windows are read
const REST = [150, 350];
/** No answer by then (an app waking up its web page takes most of a second): its window is outlined meanwhile. */
const SLOW_MS = 80;

/**
 * Can Bubble AI look at the screen? Only macOS asks (Screen Recording); there it is "granted", or no
 * ("denied", also when it was never asked).
 */
function screenAccess(platform, systemPreferences) {
  if (platform !== "darwin") return "granted";
  try {
    return systemPreferences.getMediaAccessStatus("screen") || "unknown";
  } catch {
    return "unknown";
  }
}

/** The answer within `ms`, else null (also when it fails). */
const within = (ms, promise) =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(null); },
    );
  });

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const once = (make) => {
  let made;
  return () => (made ??= make());
};
const whole = (display) => ({ x: 0, y: 0, width: display.bounds.width, height: display.bounds.height });
const samePoint = (a, b) => a.x === b.x && a.y === b.y;
/** No answer to go by: the helper was too busy or too slow, or this Mac is locked. */
const missed = (r) => !r || r.code === "busy" || r.code === "locked";
/** The picks a page names with their numbers: plain ids, numbers 1 to 99. */
const named = (list) => list.slice(0, 12).filter((x) => typeof x?.id === "string" && x.id.length <= 60 && Number.isInteger(x.n) && x.n >= 1 && x.n <= 99);

/**
 * @param {{
 *   BrowserWindow: any, screen: any, desktopCapturer: any, nativeImage: any, systemPreferences: any, dialog: any, shell: any, ipcMain: any, powerMonitor?: any,
 *   platform: string, preload: string, page: string,
 *   windowBounds: () => Promise<{ windows: any[], ordered: boolean }>,
 *   eyes?: any,
 *   privacy?: () => { pictures: "send" | "words", private: string[] } | Promise<{ pictures: "send" | "words", private: string[] }>,
 *   hideOwn?: () => (() => void) | null,
 *   device?: () => string,
 *   onPicks: (result: { picks: { pick: any, image?: Buffer, around?: Buffer }[], rect: { x: number, y: number, width: number, height: number }, display: any, text: string, follows: boolean, typing: boolean, channelId: string | null, agentId: string | null, threadId: string | null, from: any, focused: any, to: any }) => { box?: boolean, drop?: () => void, said?: boolean, focus?: () => void } | undefined,
 *   agents?: () => { id: string, name: string, color?: string }[], agent?: () => string | null,
 *   onSent?: (places: { app?: string, title?: string }[], agentId: string | null) => void,
 *   onUp?: (on: boolean) => void,
 *   onTiming?: (timing: { shown?: number, outlined?: number }) => void,
 *   activate?: () => void,
 *   log?: (line: string) => void,
 *   now?: () => number,
 * }} d  `eyes`: the bubble-eyes helper (eyes.cjs), or null. `hideOwn` puts Bubble AI's own windows out
 *   of sight and returns how to put them back. `onPicks`: pointing is over and these are on their way; what
 *   it returns (where they went; `box`: a message box beside them) comes back as `to` with more of the same.
 *   `typing`: they've begun to write, though `text` may be empty yet. `said`, only when they haven't: a call has
 *   them, so pointing is over at once. `focus` gives the keyboard to where they went.
 */
function createPointAndChat(d) {
  const log = d.log ?? (() => {});
  const now = d.now ?? (() => performance.now());
  const mac = d.platform === "darwin";
  const helper = () => (d.eyes?.available?.() ? d.eyes : null);
  /** the pointing going on */
  let session = null;
  /** one loaded, hidden overlay per screen, so the next pointing shows at once */
  const spare = new Map();
  let warming = false;
  let warmTimer = null;
  let deliveredAt = -Infinity;
  /** the last finished picks, so an agent can mark one again: in memory only */
  let last = null;
  /** "Ask Bubble"'s picks: beside `last`, so neither they nor the last pointing's push the other out */
  const taken = new Map();
  /** where each thing picked lately was, to picture it again while its message isn't sent: in memory only, never its words */
  const places = new Map();
  /** whether the helper may read apps, as last answered */
  let reads = null;
  let made = 0;

  // ---------------------------------------------------------------- what's asked first

  let askedForScreen = false;
  /**
   * macOS: ask once since Bubble AI opened, else offer System Settings, kindly. Looking at the screen is what
   * makes macOS ask, and what puts Bubble AI in the list those settings show. Electron can't say whether it was
   * ever asked (a "no" is all it knows), so it's tried whatever the answer: after a real no, nothing shows.
   */
  async function allowed() {
    let status = screenAccess(d.platform, d.systemPreferences);
    if (status === "granted") return true;
    if (!askedForScreen) {
      askedForScreen = true;
      await d.desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }).catch(() => []);
      status = screenAccess(d.platform, d.systemPreferences);
      if (status === "granted") return true;
    }
    return false;
  }

  /** whether a click on the bubble was told that the screen can't be looked at, since Bubble AI opened */
  let toldClick = false;
  /**
   * The screen can't be looked at: `say` tells them why (true: they went to the settings for it), and pointing is
   * over. A click on the bubble may have wanted only its chat: it's told once, and gets that (`instead`).
   */
  async function cantSee(s, say) {
    const quiet = s.instead && toldClick;
    if (s.instead) toldClick = true;
    const went = quiet ? false : await say();
    end(s);
    if (!went && !s.aborted) s.instead?.();
  }

  /** True when they went to the settings. */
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
    return response === 0;
  }

  const tell = (words) => d.dialog.showMessageBox({ type: "warning", ...words, buttons: ["OK"] }).then(() => false);

  /** macOS's own word on Accessibility: the helper says no as well when it was only too slow to answer. */
  const trusted = () => {
    try {
      return d.systemPreferences.isTrustedAccessibilityClient(false);
    } catch {
      return undefined;
    }
  };
  /** whether they were offered the Accessibility setting since Bubble AI opened: once is enough */
  let offeredReading = false;
  /** Without Accessibility nothing private can be told apart: says so, and whether to go on as it is. */
  async function goOnUnread() {
    if (offeredReading) return true;
    offeredReading = true;
    const { response } = await d.dialog.showMessageBox({
      type: "info",
      message: "Let Bubble AI read what you point at",
      detail: "Without Accessibility, Bubble AI can't tell a private window or a password box from any other. So your agent gets no pictures, and browsers count as private. Allow Bubble AI under Accessibility in System Settings, then try again.",
      buttons: ["Open System Settings", "Go on without it"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) {
      await askFirst("accessibility", d);
      await d.shell.openExternal(PANE.accessibility);
    }
    return response !== 0;
  }

  /**
   * May this picture from the helper leave this Mac? One that's unsure had something in it that couldn't be
   * checked. With Accessibility on that was painted over; without it nothing was looked for, so it stays here.
   */
  const checked = async (r) => !r.unsure || (await within(STATUS_WAIT, helper()?.status()))?.accessibility === true;

  /** Pictures or words only, and the apps never seen. When that can't be read, no pictures. */
  async function readPrivacy() {
    try {
      const p = await d.privacy?.();
      return { words: p?.pictures === "words", private: Array.isArray(p?.private) ? p.private.filter((x) => typeof x === "string") : [] };
    } catch (err) {
      log(`Point and Chat: couldn't read the privacy choices, so no pictures: ${err.message}`);
      return { words: true, private: [] };
    }
  }

  /** Whether the helper may read apps (Accessibility): last time's answer, checked again on the side. */
  async function accessible() {
    const eyes = helper();
    if (!eyes) return false;
    const check = () => within(5 * STATUS_WAIT, eyes.status()).then((r) => (reads = r?.accessibility === true));
    if (reads === null) await within(STATUS_WAIT, check());
    else void check();
    return reads === true;
  }

  /** What the helper answers, within `ms`. A locked Mac answers "locked" to everything: pointing ends, as when it locks. */
  const heard = (ms, answer) => within(ms, answer).then((r) => {
    if (r?.code === "locked" && session) leave(session);
    return r;
  });

  // ---------------------------------------------------------------- windows

  /** The helper's windows, front to back: whole frames on screen, Bubble AI's own left out. Null when it can't say. */
  async function helperWindows() {
    const r = await heard(ASK_WAIT, helper()?.windows());
    if (!r?.ok) return null;
    return r.windows
      .filter((w) => w.layer === 0 && w.pid !== process.pid)
      .map((w) => ({ ...w.frame, frame: w.frame, id: w.id, title: w.title, ...picks.appNames(w), private: w.private }));
  }

  /** The windows on screen: the helper's (with names and numbers), else the system's rectangles. */
  async function listWindows() {
    const own = await helperWindows();
    if (own) return { windows: own, ordered: true, listed: true };
    const found = await d.windowBounds().catch(() => ({ windows: [], ordered: false }));
    const windows = found.windows.map((w) => {
      const frame = { x: w.x, y: w.y, width: w.width, height: w.height };
      return { ...frame, frame, name: w.name };
    });
    return { windows, ordered: found.ordered, listed: false };
  }

  // ---------------------------------------------------------------- the overlays

  const destroy = (win) => {
    if (win && !win.isDestroyed()) win.destroy();
  };
  const forgetSpare = (view) => {
    if (spare.get(view.display.id) === view) spare.delete(view.display.id);
  };

  /** One screen's overlay: hidden while it loads, until a pointing covers that screen with it. */
  function overlay(display) {
    const win = new d.BrowserWindow({
      ...display.bounds,
      // a panel takes the keyboard without bringing Bubble AI forward, so what you point at stays in front
      ...(mac ? { type: "panel", acceptFirstMouse: true, hiddenInMissionControl: true } : {}),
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
      roundedCorners: false,
      enableLargerThanScreen: true,
      show: false,
      title: "Point and Chat",
      webPreferences: { preload: d.preload, contextIsolation: true, sandbox: true, spellcheck: false, backgroundThrottling: false },
    });
    const view = { win, display, loaded: false, shown: false, sent: "" };
    /** the pointing this overlay is part of, if any */
    const mine = () => (session?.views.get(view.display.id) === view ? session : null);
    const broken = () => {
      const s = mine();
      if (s) return end(s, { all: true });
      forgetSpare(view);
      destroy(win);
      warmSoon(WARM_AFTER);
    };
    // over everything, the menu bar and full-screen apps too
    win.setAlwaysOnTop(true, "screen-saver");
    win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    // the whole screen takes clicks, even where it's see-through (a Mac lets those through otherwise)
    win.setIgnoreMouseEvents?.(false);
    win.setBounds(display.bounds);
    win.setMenuBarVisibility?.(false);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.on("render-process-gone", broken);
    win.on("focus", () => {
      const s = mine();
      if (s) s.hadFocus = true;
    });
    // switching to another app cancels, as Esc does
    win.on("blur", () => {
      const s = mine();
      if (s?.hadFocus) blurred(s);
    });
    const loaded = () => {
      if (view.loaded || win.isDestroyed()) return;
      view.loaded = true;
      const s = mine();
      if (s) reveal(s, view);
    };
    win.once("ready-to-show", loaded);
    win.on("closed", () => {
      const s = mine();
      if (s) end(s);
      forgetSpare(view);
    });
    win.loadFile(d.page).then(
      // a see-through window that never says it's ready mustn't leave pointing up and unseen
      () => setTimeout(loaded, READY_MS),
      (err) => {
        log(`Point and Chat: ${err.message}`);
        broken();
      },
    );
    return view;
  }

  /** The overlay for a screen: the spare one if it still fits it, else a new one. */
  function overlayFor(display) {
    const view = spare.get(display.id);
    spare.delete(display.id);
    if (view && !view.win.isDestroyed() && picks.sameRect(view.display.bounds, display.bounds, 0)) {
      view.display = display;
      return view;
    }
    destroy(view?.win);
    return overlay(display);
  }

  function warmSoon(ms) {
    if (!warming) return;
    clearTimeout(warmTimer);
    warmTimer = setTimeout(() => {
      if (session) return;
      for (const display of d.screen.getAllDisplays?.() ?? []) if (!spare.has(display.id)) spare.set(display.id, overlay(display));
    }, ms);
    warmTimer.unref?.();
  }

  /** An overlay over every screen, the pointer's first; each shows as soon as it has loaded. */
  function cover(s) {
    for (const display of [...s.displays].sort((a, b) => (b.id === s.displayId) - (a.id === s.displayId))) {
      const view = overlayFor(display);
      s.views.set(display.id, view);
      if (view.loaded) reveal(s, view);
    }
  }

  function reveal(s, view) {
    if (s !== session || view.shown || view.win.isDestroyed()) return;
    view.shown = true;
    view.shownAt = now();
    view.win.setBounds(view.display.bounds);
    // the page is measured in screen points, so no zoom left over from elsewhere
    view.win.webContents.setZoomFactor?.(1);
    send(s, view);
    const still = s.data.get(view.display.id);
    if (still) view.win.webContents.send("point:still", still);
    if (view.display.id !== s.displayId) return view.win.showInactive();
    // elsewhere the keys were pressed in another app: come forward, so Esc and clicks reach the overlay (a Mac panel needn't)
    if (!mac) d.activate?.();
    view.win.show();
    view.win.focus();
    if (s.timedShown) return;
    s.timedShown = true;
    const shown = Math.round(view.shownAt - s.t0);
    d.onTiming?.({ shown });
    log(`Point and Chat: shown in ${shown} ms`);
  }

  const displayFor = (s, id) => s.displays.find((x) => x.id === id);

  /** The keyboard goes with the pointer. */
  function focusHere(s) {
    const view = s.views.get(s.displayId);
    if (view?.shown && !view.win.isDestroyed() && !view.win.isFocused()) view.win.focus();
  }

  /** Whether the keyboard is pointing's: on an overlay, or on the message box beside them. */
  const keyed = (s) => [...s.views.values()].some((v) => !v.win.isDestroyed() && v.win.isFocused()) || !!(s.box && !s.box.isDestroyed?.() && s.box.isFocused());

  function blurred(s) {
    setTimeout(() => {
      if (s !== session || keyed(s)) return;
      // a chat that the last picks just opened may come forward: that isn't switching to another app
      if (s.phase === "pointing" && d.BrowserWindow.getFocusedWindow?.() && now() - deliveredAt < 3000) return focusHere(s);
      leave(s);
    }, BLUR_MS);
  }

  /** Something else is in front, the Mac locked, or its screens changed: only the overlays go. A message box stays, and nothing takes the keys. */
  function leave(s) {
    if (s.phase !== "handing") return end(s);
    // what's on its way to the message box still gets there
    s.keys = false;
    close(s);
  }

  /** Whether who this goes to is still theirs to choose: no chat or message box asked. */
  const anyones = (s) => !s.from && !s.channelId && !s.threadId;
  /** The agent it goes to then: the one Tab went on to, else whose bubble it was when they began. One that's gone since gives way to whose it is now. */
  function chosen(s) {
    const agents = (anyones(s) && d.agents?.()) || [];
    const now = d.agent?.();
    return agents.find((a) => a.id === s.agentId) ?? agents.find((a) => a.id === now) ?? null;
  }
  /** As the pill says it. */
  function forWhom(s) {
    const agent = chosen(s);
    return agent && { name: String(agent.name).slice(0, 60), color: /^#[0-9a-f]{6}$/i.test(agent.color ?? "") ? agent.color : null, more: d.agents().length > 1 };
  }

  /** What one screen's overlay draws. */
  function viewState(s, view) {
    const { display } = view;
    const picking = s.phase === "pointing";
    const here = picking && display.id === s.displayId;
    const h = s.phase === "handing" || s.held ? null : s.hover;
    return {
      width: display.bounds.width,
      height: display.bounds.height,
      menuBar: Math.max(0, (display.workArea?.y ?? display.bounds.y) - display.bounds.y),
      picking,
      // behind a message box the screen is dimmed less, as the board draws it
      quiet: s.phase === "box",
      hint: here,
      // who it's for, and whether Tab has another to go on to; a chat that asked keeps its own
      who: here ? forWhom(s) : null,
      done: s.items.length > 0,
      // Return takes the offered text, unless a page asked: then it's clicked
      offerKey: !s.asked,
      offer: here && offered(s) ? picks.offerText(s.text.text) : null,
      outline: h && h.display.id === display.id ? { ...h.rect, label: h.label, private: !!h.private } : null,
      picks: s.items.flatMap((item, i) => (item.display.id === display.id ? [{ n: item.n ?? s.next + i, name: item.name, ...item.rect }] : [])),
    };
  }

  function send(s, view) {
    const state = viewState(s, view);
    const said = JSON.stringify(state);
    if (said === view.sent) return;
    view.sent = said;
    view.win.webContents.send("point:view", state);
  }

  function push(s) {
    if (s !== session) return;
    for (const view of s.views.values()) if (view.shown && !view.win.isDestroyed()) send(s, view);
  }

  // ---------------------------------------------------------------- pictures

  /** A screen's picture from the helper, which leaves Bubble AI's own windows out and blanks private things. */
  function helperStill(s, display) {
    const max = Math.round(Math.max(display.bounds.width, display.bounds.height) * (display.scaleFactor || 1));
    s.stills.set(display.id, heard(PICTURE_WAIT, helper().picture({ display: display.id, max })).then(async (r) => {
      if (!r?.ok) {
        s.missed ||= missed(r);
        log(`Point and Chat: no picture of screen ${display.id}${r?.error ? `: ${r.error}` : ""}`);
        return null;
      }
      // parts of it were blanked, or couldn't be checked: a crop of it may show nothing
      if (r.blanked > 0 || r.unsure) s.blank.add(display.id);
      const data = `data:image/jpeg;base64,${r.image}`;
      s.data.set(display.id, data);
      const view = s.views.get(display.id);
      if (s === session && view?.shown && !view.win.isDestroyed()) view.win.webContents.send("point:still", data);
      if (!(await checked(r))) return null;
      // decoded only if something is picked on it: it takes a moment the outline shouldn't wait for
      return once(() => d.nativeImage.createFromBuffer(Buffer.from(r.image, "base64")));
    }));
  }

  /** Every screen pictured before the overlay shows (it would be in them after). False when the pointer's screen can't be, after saying why. */
  async function capture(s, here) {
    const thumbnailSize = s.displays.reduce((most, x) => ({ width: Math.max(most.width, Math.round(x.size.width * (x.scaleFactor || 1))), height: Math.max(most.height, Math.round(x.size.height * (x.scaleFactor || 1))) }), { width: 0, height: 0 });
    const sources = await d.desktopCapturer.getSources({ types: ["screen"], thumbnailSize });
    if (s !== session) return false;
    for (const display of s.displays) {
      const image = sourceFor(sources, display, s.displays.length)?.thumbnail;
      if (!image || image.isEmpty()) continue;
      s.stills.set(display.id, Promise.resolve(() => image));
      s.data.set(display.id, `data:image/jpeg;base64,${image.toJPEG(88).toString("base64")}`);
    }
    if (s.stills.has(here.id)) return true;
    end(s);
    if (sources.length && !sourceFor(sources, here, s.displays.length)) {
      // several screens and none is clearly this one: don't show or crop another monitor's picture
      log("Point and Chat: couldn't tell which screen to capture");
      await cantSee(s, () => tell({ message: "Couldn't tell which screen to capture", detail: "Bubble AI couldn't match the screen under your cursor to a picture. Try again, or drag a file onto the bubble instead." }));
    } else {
      log("Point and Chat: the screen picture came back empty");
      await cantSee(s, mac ? offerSettings : () => tell({ message: "Couldn't see the screen", detail: "Bubble AI couldn't take a picture of this screen. Try again, or drag a file onto the bubble instead." }));
    }
    return false;
  }

  /** For parts of a picture: the part, unless blanking (`doubtful`) left nothing in it. */
  const shows = (doubtful) => (part) => (part && !(doubtful && picks.oneColour(part)) ? part : null);

  /** A window's own picture, for one that's covered or blank on the screen's. `missed`: the helper didn't get to it. */
  async function windowPicture(id) {
    const r = await heard(PICTURE_WAIT, helper()?.picture({ window: id, max: IMAGE_SIDE }));
    if (missed(r)) return { missed: true };
    if (!r.ok || !(await checked(r))) return null;
    return { image: d.nativeImage.createFromBuffer(Buffer.from(r.image, "base64")), rect: r.rect, seen: shows(r.blanked > 0 || r.unsure) };
  }

  /** A pick's picture cut out of its window's own (`frame`: where that is), and the window as what's around it. */
  function cutOut(image, frame, rect, seen) {
    const inside = clampRect(toLocal(rect, frame), frame);
    const part = inside.width >= 1 && inside.height >= 1 ? seen(image.crop(cropRect(inside, image.getSize(), frame))) : null;
    const around = rect.width * rect.height < frame.width * frame.height * 0.9 ? seen(image) : null;
    return { ...(part ? { image: picks.jpeg(part, IMAGE_SIDE) } : {}), ...(around ? { around: picks.jpeg(around, AROUND_SIDE) } : {}) };
  }

  /** A pick's picture and what's around it, from the screen's still (or its window's own). */
  async function picture(s, item, words) {
    if (item.crop === false) return;
    const decode = await s.stills.get(item.display.id);
    await words; // whether something covers its window
    const still = decode?.();
    const size = item.display.bounds;
    // the reader blanks what it couldn't check in time: a picture that's nothing but that isn't sent
    const seen = shows(s.blank.has(item.display.id));
    const cut = (rect) => seen(still?.crop(cropRect(rect, still.getSize(), size)));
    const window = item.window?.frame && clampRect(toLocal(item.window.frame, size), size);
    const beyond = item.kind === "app" ? null : picks.aroundRect(item.rect, window, size);
    let image = cut(item.rect);
    if (image && item.kind === "app") {
      // its own windows and nothing between them
      const { x, y, width, height } = toScreen(item.rect, size);
      const parts = item.windows.map(({ frame: f }) => ({ x: (f.x - x) / width, y: (f.y - y) / height, width: f.width / width, height: f.height / height }));
      image = picks.onlyParts(picks.shrunk(image, IMAGE_SIDE), parts, (bitmap, whole) => d.nativeImage.createFromBitmap(bitmap, whole));
    }
    let around = beyond && cut(beyond);
    const blank = !!still && (!image || (!!beyond && !around));
    const covered = item.kind === "window" && item.covered;
    if (item.window?.id !== undefined && (covered || (blank && item.kind !== "region"))) {
      const own = await windowPicture(item.window.id);
      if (own?.image && item.kind === "window") image = own.seen(own.image) ?? image;
      else if (own?.image) {
        const frame = own.rect ?? item.window.frame;
        const inside = clampRect(toLocal(toScreen(item.rect, size), frame), frame);
        if (!image && inside.width >= 1 && inside.height >= 1) image = own.seen(own.image.crop(cropRect(inside, own.image.getSize(), frame)));
        around ||= beyond && own.seen(own.image);
      }
    }
    if (image) item.image = picks.jpeg(image, IMAGE_SIDE);
    if (around) item.around = picks.jpeg(around, AROUND_SIDE);
  }

  // ---------------------------------------------------------------- what's under the pointer

  /** The thing at a point (`up` levels out), or nothing when the helper can't say. `hover`: only passing over, so only the newest waits. */
  const thingAt = (point, up, hover = false) => heard(ASK_WAIT, helper()?.at(point, { up, hover }));

  const displayHover = (s, display, point) => ({ display, point, up: s.up, frame: display.bounds, rect: whole(display), kind: "display", label: "Screen" });

  /** The windows an app has on a screen: those that may be seen, and whether some of it is private there. */
  function appWindows(windows, app, bounds) {
    const own = windows.filter((w) => (app.id && w.bundle ? w.bundle === app.id : w.name === app.name) && picks.overlap(w.frame, bounds));
    const shown = own.filter((w) => !w.private);
    return { windows: shown, some: shown.length < own.length };
  }

  /** The rectangle round these windows, on their screen, in its own points. */
  function roundAll(windows, bounds) {
    const sides = windows.map((w) => clampRect(toLocal(w.frame, bounds), bounds));
    const x = Math.min(...sides.map((r) => r.x)), y = Math.min(...sides.map((r) => r.y));
    return picks.roundRect({ x, y, width: Math.max(...sides.map((r) => r.x + r.width)) - x, height: Math.max(...sides.map((r) => r.y + r.height)) - y });
  }

  /** Something private lies over one of these (`all` front to back): it's blank in their picture. */
  const overlaid = (all, windows) => windows.some((w) => all.indexOf(w) > 0 && picks.touchesPrivate(all, w.frame, all.indexOf(w)));

  /** The whole app a window is of, when it has more than one on this screen: what's around all of them. */
  function appHover(s, h) {
    const app = h.app ?? (h.window?.name ? { name: h.window.name, ...(h.window.bundle ? { id: h.window.bundle } : {}) } : null);
    if (!app?.name) return null;
    const { bounds } = h.display;
    const { windows, some } = appWindows(s.windows ?? [], app, bounds);
    if (windows.length < 2) return null;
    const rect = roundAll(windows, bounds);
    return { display: h.display, point: s.point, up: s.up, frame: toScreen(rect, bounds), rect, kind: "app", label: picks.tagText({ kind: "app", app: app.name }), app, windows, some };
  }

  /** The whole window under a point (or the screen, where there's none). */
  function windowHover(s, display, point) {
    const local = { x: point.x - display.bounds.x, y: point.y - display.bounds.y };
    const w = windowAt(displayWindows({ windows: s.windows ?? [], ordered: s.ordered }, display.bounds), local);
    if (!w) return displayHover(s, display, point);
    return {
      display, point, up: s.up, frame: w.frame, kind: "window", private: !!w.private,
      rect: picks.roundRect({ x: w.x, y: w.y, width: w.width, height: w.height }),
      label: picks.tagText({ private: w.private, unread: mac && !s.reads, kind: "window", app: w.name }),
      window: w.private ? null : w,
    };
  }

  /** The thing the helper says is there. Nothing about something private is kept: not its name, not its words. */
  function thingHover(s, display, asked, answer) {
    if (!answer?.ok) return windowHover(s, display, asked.point);
    const el = answer.element;
    const secret = !!(answer.private || el?.secret);
    const known = s.windows?.find((w) => w.id !== undefined && w.id === answer.window?.id);
    const spot = { x: asked.point.x - 20, y: asked.point.y - 12, width: 40, height: 24 };
    const frame = [el?.frame, answer.window?.frame, known?.frame, secret ? spot : null].find(picks.isRect);
    const rect = frame && clampRect(toLocal(frame, display.bounds), display.bounds);
    if (!rect || rect.width < 1 || rect.height < 1) return windowHover(s, display, asked.point);
    const kind = !el || el.role === "window" ? "window" : "element";
    const app = picks.appOf(answer.app, known);
    return {
      display, point: asked.point, up: asked.up, frame, rect: picks.roundRect(rect), kind, private: secret, app,
      label: picks.tagText({ private: secret, kind, role: el?.role, name: el?.name, app: app?.name }),
      answer: secret ? null : answer,
      unsure: !secret && !el && answer.sure <= UNSURE,
    };
  }

  function show(s, h) {
    s.hover = h;
    push(s);
    if (h.waiting || s.movedAt === s.timedAt) return;
    s.timedAt = s.movedAt;
    const outlined = Math.round(now() - s.movedAt);
    s.outlined.push(outlined);
    d.onTiming?.({ outlined });
  }

  /** What to outline where the pointer is: the thing there (asking the helper), or the whole window. */
  function hover(s) {
    const display = displayFor(s, s.displayId);
    // a whole app or screen stays until the pointer goes somewhere else
    if (!display || s.wider.length) return;
    if (s.reads && !s.shift) return ask(s);
    if (s.windows) show(s, windowHover(s, display, s.point));
  }

  /** Is an answer still true where the pointer is now? */
  const holds = (s, h) => h.display.id === s.displayId && (samePoint(h.point, s.point) || picks.inside(h.frame, s.point));

  /** One question per move (the helper keeps only the newest waiting). A late answer that no longer holds is dropped. */
  function ask(s, rested = 0) {
    const asked = { point: s.point, up: s.up, displayId: s.displayId };
    clearTimeout(s.slowTimer);
    s.slowTimer = setTimeout(() => {
      if (s !== session || s.phase === "handing" || s.point !== asked.point || s.shift || !s.windows || (s.hover && holds(s, s.hover))) return;
      show(s, { ...windowHover(s, displayFor(s, asked.displayId), asked.point), unsure: true, waiting: true });
    }, SLOW_MS);
    void thingAt(asked.point, asked.up, true).then((answer) => {
      if (s !== session || answer?.code === "newer" || s.shift || s.wider.length || asked.up !== s.up) return;
      if (s.point === asked.point) clearTimeout(s.slowTimer);
      const h = thingHover(s, displayFor(s, asked.displayId), asked, answer);
      if (!holds(s, h)) return;
      show(s, h);
      // an app asked for the first time may only name its window: ask again while the pointer rests there
      clearTimeout(s.restTimer);
      if (h.unsure && rested < REST.length) s.restTimer = setTimeout(() => s === session && s.point === asked.point && ask(s, rested + 1), REST[rested]);
    });
  }

  /** The keyboard goes with the pointer, and widening is about what was under it: moving on starts over. */
  function moved(s, display, point, shift) {
    const elsewhere = display.id !== s.displayId;
    // (beside the message box, nothing is outlined until the pointer really moves)
    if (!elsewhere && samePoint(point, s.point) && (s.held || s.shift === shift)) return;
    if ((s.up || s.wider.length) && Math.hypot(point.x - s.anchor.x, point.y - s.anchor.y) > JITTER) Object.assign(s, { up: 0, wider: [] });
    if (elsewhere || s.shift !== shift) s.wider = [];
    clearTimeout(s.restTimer);
    clearTimeout(s.slowTimer);
    Object.assign(s, { point, shift, displayId: display.id, movedAt: now(), held: false });
    // beside a message box, the keys stay in it
    if (elsewhere && s.phase === "pointing") focusHere(s);
    hover(s);
    push(s);
  }

  /** No outline while the pointer is over the message box. */
  function hold(s) {
    if (s.held) return;
    s.held = true;
    push(s);
  }

  /** Past a window: its whole app, then the whole screen. `h`: the window or app to go out from. */
  function further(s, h) {
    const next = (h.kind === "window" && appHover(s, h)) || (h.kind !== "display" && displayHover(s, h.display, s.point));
    if (!next) return;
    clearTimeout(s.restTimer);
    clearTimeout(s.slowTimer);
    s.wider.push(s.hover);
    s.anchor = s.point;
    show(s, next);
  }

  /** Out to what holds the thing, or back in: one visible step, past levels that look the same. */
  async function widen(s, step) {
    if (s.shift || s.widening || !s.hover || s.hover.private) return;
    if (s.wider.length) return step > 0 ? further(s, s.hover) : show(s, s.wider.pop());
    if (step > 0 && s.hover.kind === "window") return further(s, s.hover);
    if (!s.reads || s.hover.kind === "display") return;
    const from = s.hover;
    const point = s.point;
    s.widening = true;
    let found = false;
    for (let up = s.up + step, tries = 0; up >= 0 && up <= 20 && tries < 6; up += step, tries++) {
      const answer = await thingAt(point, up);
      if (s !== session || s.point !== point || s.shift) break;
      const h = answer?.ok ? thingHover(s, from.display, { point, up }, answer) : null;
      if (h && !picks.sameRect(h.frame, from.frame)) {
        Object.assign(s, { up, anchor: point });
        show(s, h);
        found = true;
        break;
      }
    }
    s.widening = false;
    // it fills its window: on from there
    if (!found && step > 0 && s === session && s.point === point && !s.shift && !s.wider.length) further(s, windowHover(s, from.display, point));
  }

  /** Scrolling widens and narrows, one step for each real notch or swipe. */
  function wheel(s, dy) {
    s.scrolled = Math.sign(dy) === Math.sign(s.scrolled) ? s.scrolled + dy : dy;
    if (Math.abs(s.scrolled) < 40 || now() - s.scrolledAt < 80) return;
    const step = s.scrolled < 0 ? 1 : -1;
    Object.assign(s, { scrolled: 0, scrolledAt: now() });
    void widen(s, step);
  }

  // ---------------------------------------------------------------- picking

  /** Picks happen in the order they were made, even when one waits for the helper's answer. */
  function inOrder(s, fn) {
    const run = () => (s === session ? fn() : undefined);
    const result = s.chain ? s.chain.then(run) : run();
    if (!result?.then) return;
    const chain = (s.chain = result
      .catch((err) => log(`Point and Chat: ${err.message}`))
      .then(() => { if (s.chain === chain) s.chain = null; }));
  }

  /** A drag marks a region; a click takes what's outlined there, Shift the whole window. */
  function press(s, display, from, to, shift) {
    const rect = picks.dragRect(from, to, display.bounds);
    if (rect) return inOrder(s, () => pickRegion(s, display, rect));
    const point = { x: display.bounds.x + to.x, y: display.bounds.y + to.y };
    if (shift) return inOrder(s, () => pickHover(s, windowHover(s, display, point)));
    return inOrder(s, () => pickAt(s, display, point));
  }

  /** What's outlined for this very place, picked; when nothing is yet, or it isn't certain, looked for there first. */
  function pickAt(s, display, point) {
    const h = s.hover;
    if (h && s.wider.length && h.display.id === display.id) return pickHover(s, h);
    if (h && !h.unsure && !s.shift && h.up === s.up && h.display.id === display.id && Math.hypot(h.point.x - point.x, h.point.y - point.y) <= TWITCH && picks.inside(h.frame, point)) return pickHover(s, h);
    if (!s.reads) return pickHover(s, windowHover(s, display, point));
    const up = s.up;
    return thingAt(point, up).then((answer) => {
      if (s === session) pickHover(s, thingHover(s, display, { point, up }, answer));
    });
  }

  /** The same where the pointer is, for the keys. */
  function pickHere(s) {
    const display = displayFor(s, s.displayId);
    if (!display) return;
    return s.shift ? pickHover(s, windowHover(s, display, s.point)) : pickAt(s, display, s.point);
  }

  /** A whole window as a pick: its app and title, and its own words. */
  function windowItem(s, display, rect, w) {
    const windows = s.windows ?? [];
    const behind = windows.findIndex((x) => (w.id === undefined ? x.frame === w.frame : x.id === w.id));
    return {
      display,
      rect,
      kind: "window",
      app: w.name ? { name: w.name, ...(w.bundle ? { id: w.bundle } : {}) } : undefined,
      window: { id: w.id, title: w.title, frame: w.frame },
      // a window nothing names is only a guess
      sure: w.name ? (w.id !== undefined ? 1 : 0.7) : 0.4,
      // something private in front of it is blank in its picture
      hidden: behind > 0 && picks.touchesPrivate(windows, w.frame, behind),
      unread: true,
    };
  }

  /** What's outlined, picked. Something private can't be. */
  function pickHover(s, h) {
    if (!h || h.private) return;
    const { display, rect } = h;
    const windows = s.windows ?? [];
    if (h.kind === "display") return add(s, { display, rect, kind: "display", hidden: picks.touchesPrivate(windows, display.bounds) });
    if (h.kind === "app") return add(s, { display, rect, kind: "app", app: h.app, windows: h.windows, sure: 1, hidden: h.some || overlaid(windows, h.windows), unread: true });
    if (h.kind === "window") {
      const a = h.answer;
      return add(s, windowItem(s, display, rect, h.window ?? { name: h.app?.name, bundle: h.app?.id, id: a.window?.id, title: a.window?.title, frame: a.window?.frame ?? h.frame }));
    }
    const a = h.answer;
    const element = picks.elementOf(a.element);
    add(s, {
      display, rect, kind: "element", element, app: h.app, up: h.up, point: h.point,
      window: a.window && { id: a.window.id, title: a.window.title, frame: a.window.frame ?? s.windows?.find((w) => w.id === a.window.id)?.frame },
      url: a.url,
      text: a.text,
      readBy: a.url ? "page" : "app",
      sure: a.sure,
      // nothing said about it yet: what's in it is read
      unread: !a.text && !element.value && !element.name,
    });
  }

  /** A dragged region: in the frontmost window under it when that holds nearly all of it. */
  function pickRegion(s, display, rect) {
    const place = toScreen(rect, display.bounds);
    const windows = s.windows ?? [];
    const top = windows.find((w) => picks.overlap(w.frame, place));
    const home = top && !top.private && picks.share(place, top.frame) >= 0.9 ? top : null;
    add(s, {
      display, rect, kind: "region",
      app: home?.name ? { name: home.name, ...(home.bundle ? { id: home.bundle } : {}) } : undefined,
      window: home ? { id: home.id, title: home.title, frame: home.frame } : undefined,
      sure: 1,
      hidden: picks.touchesPrivate(windows, place),
      unread: true,
    });
  }

  /** The selected text on offer, until it's picked. */
  const offered = (s) => (s.items.some((x) => x.kind === "text") ? null : s.text);

  /** Where selected text is, by the first of `frames` that's known: else the whole of `here`. */
  function textPlace(displays, here, ...frames) {
    const frame = frames.find(picks.isRect);
    const display = (frame && picks.displayAt(displays, frame)) || here;
    return { display, rect: frame ? picks.roundRect(clampRect(toLocal(frame, display.bounds), display.bounds)) : whole(display) };
  }

  /** The selected text in the app in front, picked. */
  function pickText(s) {
    const t = offered(s);
    if (!t) return;
    const found = t.window ? (s.windows?.find((w) => w.id === t.window.id) ?? t.window) : s.windows?.[0];
    const window = found?.private ? undefined : found;
    add(s, {
      ...textPlace(s.displays, displayFor(s, s.displayId), t.frame, window?.frame),
      kind: "text",
      text: t.text,
      readBy: "app",
      app: picks.appOf(t.app, window),
      window: window && { id: window.id, title: window.title, frame: window.frame },
      // where the selection is isn't known: the words are the pick, no picture
      crop: picks.isRect(t.frame),
      placed: picks.isRect(t.frame),
    });
  }

  const newId = () => `pk${Date.now().toString(36)}${(++made).toString(36)}`;

  /**
   * What tells the picked thing from others like it, and how the pick lay to each: so it's found again after its
   * window scrolls or changes. Asked for one with a known place in a window, and kept in memory only. None when
   * nothing there says what it is, false when that couldn't be told.
   */
  function know(item) {
    const window = item.window?.id;
    if (window === undefined || !helper() || !(item.kind === "element" || item.kind === "region" || (item.kind === "text" && item.placed))) return [];
    const rect = toScreen(item.rect, item.display.bounds);
    const asked = item.kind === "element" ? { window, point: item.point, up: item.up } : { window, rect };
    return heard(KNOW_WAIT, helper().know(asked)).then((r) => !!r?.ok && !r.unsure && r.things.slice(0, 2).map((known) => ({ known, dx: rect.x - known.frame.x, dy: rect.y - known.frame.y })));
  }

  function add(s, item) {
    // numbers follow the order, until the message box has its own: then each new one takes the next
    const n = s.phase === "box" ? Math.max(s.next - 1, ...s.items.map((x) => x.n)) + 1 : s.next + s.items.length;
    if (n > MAX_PICKS) return;
    // the same thing twice would only stack two numbers on one corner
    if (s.items.some((x) => x.display.id === item.display.id && x.kind === item.kind && picks.sameRect(x.rect, item.rect))) return;
    Object.assign(item, {
      id: newId(),
      at: new Date().toISOString(),
      name: picks.pickName(item),
      // what was over its place then, so it can tell later whether something else has come over it
      under: s.listed ? s.windows.filter((w) => picks.overlap(w.frame, toScreen(item.rect, item.display.bounds))) : null,
      ...(s.phase === "box" ? { n } : {}),
    });
    s.items.push(item);
    item.knows = know(item);
    item.done = gather(s, item).catch((err) => log(`Point and Chat: ${err.message}`));
    push(s);
    if (s.phase === "box") sendOn(s, item);
  }

  /** The words in a pick, its pictures and what finds it again: they may come after its number is on screen. */
  async function gather(s, item) {
    const words = item.unread && helper() ? read(item) : null;
    await Promise.all([words, s.words ? null : picture(s, item, words), item.knows]);
  }

  async function read(item) {
    if (item.kind === "app") return readApp(item);
    const rect = toScreen(item.rect, item.display.bounds);
    const window = item.kind === "window" ? item.window.id : undefined;
    const r = await heard(ASK_WAIT, helper()?.region(rect, window === undefined ? {} : { window }));
    if (!r?.ok) return;
    if (r.text) Object.assign(item, { text: r.text, readBy: r.readBy });
    item.covered = !!r.covered;
    // part of it was private and left out
    if (r.private || r.elements.some((e) => e.secret) || r.windows.some((w) => w.private)) item.hidden = true;
  }

  /** The words in an app's windows, each under its title. The front ones: more wouldn't fit. False when one couldn't be read. */
  async function readApp(item) {
    const said = await Promise.all(item.windows.slice(0, APP_WINDOWS).map(async (w) => ({ w, r: await heard(ASK_WAIT, helper()?.region(w.frame, w.id === undefined ? {} : { window: w.id })) })));
    const read = said.filter(({ r }) => r?.ok);
    if (read.some(({ r }) => r.private || r.elements.some((e) => e.secret) || r.windows.some((w) => w.private))) item.hidden = true;
    const words = read.filter(({ r }) => r.text);
    if (words.length) Object.assign(item, { text: words.map(({ w, r }) => [w.title, r.text].filter(Boolean).join("\n")).join("\n\n"), readBy: words.some(({ r }) => r.readBy === "picture") ? "picture" : "app" });
    return read.length === said.length;
  }

  // ---------------------------------------------------------------- handing over

  /** What's been typed that the message box doesn't have yet. */
  function typedSince(s) {
    const all = s.lead + s.typed;
    const more = all.slice(s.handed);
    // these go on right where the ones already handed over stopped, maybe inside a word
    s.follows = s.handed > 0 && !!more;
    s.handed = all.length;
    return picks.typedText(more);
  }

  /** For the message box: picks and words typed, to where the first of them went. */
  function hand(s, items, text) {
    const place = items.at(-1) ?? s.hover;
    const display = place?.display ?? displayFor(s, s.displayId);
    const device = d.device?.();
    return d.onPicks({
      picks: items.map((item) => ({ pick: picks.makePick(item, item.n, device), ...(item.image ? { image: item.image } : {}), ...(item.around ? { around: item.around } : {}) })),
      rect: place ? toScreen(place.rect, display.bounds) : { ...s.point, width: 1, height: 1 },
      display,
      text,
      follows: !!text && s.follows,
      typing: s.typing,
      channelId: s.channelId,
      agentId: anyones(s) && d.agents ? (chosen(s)?.id ?? null) : s.agentId,
      threadId: s.threadId,
      from: s.from,
      focused: s.focused,
      to: s.to,
    });
  }

  /**
   * Done, Return or typing. With nothing picked, the selected text offered, or what's outlined, is taken
   * first; but not when a page asked (`asked`): it could have asked while someone was typing to it, and
   * their next letter must never pick what's behind. Then only a click or a drag picks, and what they
   * typed goes back where they were typing.
   */
  function finish(s) {
    const go = () => {
      if (s === session && s.phase === "pointing" && (s.items.length || s.typed || s.lead || s.composing)) deliver(s);
    };
    inOrder(s, () => {
      if (s.phase !== "pointing") return;
      const first = s.items.length || s.asked ? null : offered(s) ? pickText(s) : pickHere(s);
      return first?.then ? first.then(go) : go();
    });
  }

  /** Picking is over: the picks go to the message box, and the overlay keeps the keyboard until it has them. */
  function deliver(s) {
    s.phase = "handing";
    clearTimeout(s.restTimer);
    s.items.forEach((item, i) => (item.n = s.next + i));
    // Bubble AI's own windows come back: the message box may be one of them
    restoreOwn(s);
    push(s);
    remember(s);
    s.handTimer = setTimeout(() => settle(s), HANDOVER_WAIT);
    const items = [...s.items];
    void within(FINISH_WAIT, Promise.all(items.map((item) => item.done)))
      .then(() => {
        if (s.aborted) return s.done(false);
        items.forEach((item) => (item.sent = true));
        s.to = hand(s, items, s.composing ? "" : typedSince(s));
        s.delivered = true;
        deliveredAt = now();
        s.done(true);
        // a call has them, and nothing was typed: nobody to wait for, and nowhere for a letter typed now to
        // go, so the keyboard is given back this instant
        if (s.to?.said) {
          if (s.keys) s.to.focus?.();
          return end(s);
        }
        // no message box beside the picks: the screen is theirs again, and the overlay only keeps the keys
        if (!s.to?.box) {
          for (const view of s.views.values()) {
            view.win.setOpacity?.(0);
            view.win.setIgnoreMouseEvents?.(true);
          }
        }
      })
      .catch((err) => {
        log(`Point and Chat: ${err.message}`);
        s.done(false);
      });
  }

  /**
   * The message box has what it was given: its page took it, or a new box said how tall it is (`box`).
   * What was typed since goes on, then it gets the keyboard (`focus`), and pointing goes on beside a box.
   * `to`: what onPicks answered, so an older pointing's box can't finish a newer one's. False when no
   * pointing was waiting for it.
   */
  function handover({ to = null, box = null, focus = null } = {}) {
    const s = session;
    if (s?.phase !== "handing" || (to && s.to !== to)) return false;
    // an input method's letters go along once they're whole (the box shows meanwhile)
    if (s.composing) {
      s.ready = { to, box, focus };
      if (box) under(s, box);
      return true;
    }
    clearTimeout(s.handTimer);
    const more = typedSince(s);
    if (more) hand(s, [], more);
    if (s.keys) focus?.();
    if (box && !box.isDestroyed?.() && s.views.size && !s.stale) boxed(s, box);
    else end(s);
    return true;
  }

  /**
   * Waited long enough: what was typed goes on as it is (letters an input method hasn't finished too), and the
   * overlay goes. They may be in the middle of a word, so the keyboard still goes where the words do, ready
   * or not: left alone it would fall back to the app they pointed at, and the rest would be typed in there.
   */
  function settle(s) {
    if (s !== session || s.phase !== "handing") return;
    s.composing = false;
    if (s.ready) return handover(s.ready);
    // picks still being read take the words with them; else the words follow where the picks went
    const more = s.delivered ? typedSince(s) : "";
    if (more) hand(s, [], more);
    if (s.keys) s.to?.focus?.();
    end(s);
  }

  /** A page's window goes no higher than "floating": the overlays come down to it, under the box. */
  function under(s, box) {
    s.box = box;
    for (const view of s.views.values()) view.win.setAlwaysOnTop(true, "floating");
    box.moveTop?.();
  }

  /** A message box is up beside the picks: the still stays behind it, and pointing goes on. */
  function boxed(s, box) {
    const point = d.screen.getCursorScreenPoint();
    Object.assign(s, { phase: "box", held: true, hover: null, hadFocus: false, point, displayId: d.screen.getDisplayNearestPoint(point).id });
    under(s, box);
    push(s);
  }

  /** A pick made beside the message box goes into it once its words and pictures are in, in the order made. */
  function sendOn(s, item) {
    s.sending = s.sending
      .then(async () => {
        await within(FINISH_WAIT, item.done);
        if (s.aborted || s.box.isDestroyed?.() || !s.items.includes(item)) return;
        item.sent = true;
        hand(s, [item], "");
        remember(s);
      })
      .catch((err) => log(`Point and Chat: ${err.message}`));
  }

  /** The message box is gone (closed, or now the small chat): what's drawn goes with it. */
  function boxClosed(win) {
    const s = session;
    if (s && (s.box === win || (s.phase === "handing" && s.to?.box))) end(s);
  }

  /** The picks in the message box beside them now: the numbers follow, and removed ones' outlines go. */
  function marks(list, from) {
    const s = session;
    if (s?.phase !== "box" || from !== s.box || !Array.isArray(list)) return;
    const n = new Map(named(list).map((x) => [x.id, x.n]));
    // one just picked may not have reached the box yet
    s.items = s.items.filter((item) => n.has(item.id) || !item.sent);
    for (const item of s.items) if (n.has(item.id)) item.n = n.get(item.id);
    push(s);
  }

  // ---------------------------------------------------------------- the end

  function restoreOwn(s) {
    const restore = s.restore;
    s.restore = null;
    try {
      restore?.();
    } catch (err) {
      log(`Point and Chat: ${err.message}`);
    }
  }

  function close(s) {
    clearInterval(s.follow);
    restoreOwn(s);
    const views = [...s.views.values()];
    s.views.clear();
    for (const view of views) destroy(view.win);
  }

  /** Over: the screen as it was (`all`: a message box goes with it). */
  function end(s, { all = false } = {}) {
    if (session === s) {
      session = null;
      d.onUp?.(false);
    }
    clearTimeout(s.handTimer);
    clearTimeout(s.restTimer);
    clearTimeout(s.slowTimer);
    if (all) {
      s.aborted = true;
      if (s.phase === "handing") s.to?.drop?.();
      if (s.box && !s.box.isDestroyed?.()) s.box.close();
    }
    close(s);
    if (s.outlined.length) {
      const times = s.outlined.splice(0).sort((a, b) => a - b);
      log(`Point and Chat: outlined in ${times[times.length >> 1]} ms, ${times.at(-1)} ms at most`);
    }
    // picks already on their way still get there
    s.done(s.phase === "handing" && !s.aborted);
    warmSoon(REWARM_MS);
  }

  // ---------------------------------------------------------------- finding a pick again

  /** A pick as it's found again: where it was and what tells it apart, never its words. */
  function kept({ id, kind, rect, display, window, under, app, up, knows }) {
    const known = window && window.id !== undefined && picks.isRect(window.frame) ? { id: window.id, frame: window.frame } : null;
    return {
      id,
      kind,
      up,
      app,
      knows,
      windowId: window?.id,
      // for the list of what was seen: where, never what
      place: { app: app?.name, title: window?.title },
      rect: toScreen(rect, display.bounds),
      window: known,
      // in a window whose place was never known, there's no telling later
      under: window && !known ? null : under,
      display: { id: display.id, bounds: { ...display.bounds }, scale: display.scaleFactor ?? 1 },
    };
  }

  /** Kept among the newest PLACES. */
  function keep(map, item) {
    map.set(item.id, item);
    while (map.size > PLACES) map.delete(map.keys().next().value);
  }

  function remember(s) {
    last = { only: null, items: s.items.map(kept) };
    for (const item of last.items) keep(places, item);
  }

  /**
   * "Ask Bubble": the text another app's menu gave (`asked`: eyes' event), as a pick of its own: `{ pick, image?,
   * around?, rect, display }`, or null when there's none to make. It's certain where the text is only when the
   * app it came from said so (`app`, `window`, `frame`); else it's just the words, at the pointer. Pointing that's
   * going on, and the last one's picks, stay as they are.
   */
  async function take(asked) {
    if (asked?.private || !asked?.text?.trim()) return null;
    const { words } = await readPrivacy();
    const point = d.screen.getCursorScreenPoint();
    const here = d.screen.getDisplayNearestPoint(point);
    const { app, window, frame } = asked;
    const certain = !!(app || window);
    const item = {
      ...(certain ? textPlace(d.screen.getAllDisplays(), here, frame, window?.frame) : { display: here, rect: picks.roundRect(toLocal({ ...point, width: 1, height: 1 }, here.bounds)) }),
      id: newId(),
      at: new Date().toISOString(),
      kind: "text",
      text: asked.text,
      readBy: "app",
      app: app && picks.appOf(app),
      window: window && { id: window.id, title: window.title, frame: window.frame },
      url: asked.url,
      sure: certain ? 1 : 0.5,
      placed: picks.isRect(frame) && window?.id !== undefined,
    };
    // a program that calls this by itself gets no picture made of what's on the screen
    item.crop = item.placed && asked.chosen === true;
    item.name = picks.pickName(item);
    item.knows = know(item);
    const own = kept(item);
    keep(taken, own);
    keep(places, own);
    let pictures = {};
    const pictured = !words && item.crop ? windowPicture(window.id).then((shot) => {
      if (shot?.image) pictures = cutOut(shot.image, shot.rect, toScreen(item.rect, item.display.bounds), shot.seen);
    }) : null;
    await within(FINISH_WAIT, Promise.all([pictured, item.knows]));
    return { pick: picks.makePick(item, 1, d.device?.()), ...pictures, rect: toScreen(item.rect, item.display.bounds), display: item.display };
  }

  /**
   * Where the pick `id` (of the last finished pointing, or "Ask Bubble"'s) is now: `{ rect, windowId, display }` in
   * screen points (`loose`: only its window says so, not what's in it); `{ away }` when its thing shows nowhere for now ("unseen": scrolled away, "busy": its app didn't
   * answer); null when that can't be said for sure. It asks for the windows again, so it answers a promise.
   */
  async function pick(id) {
    const pointed = last;
    const own = taken.get(id);
    const item = own ?? (pointed?.only && !pointed.only.has(id) ? null : pointed?.items.find((x) => x.id === id));
    if (!item) return null;
    const found = await placeNow(item);
    // forgotten while it was looked for
    if (own ? taken.get(id) !== own : last !== pointed) return null;
    return found;
  }

  /** The screen it was on, while that's still the size and scale it was. */
  const sameDisplay = (displays, item) =>
    displays.find((x) => x.id === item.display.id && picks.sameRect(x.bounds, item.display.bounds, 0) && (x.scaleFactor ?? 1) === item.display.scale);

  /** `again`: only for picturing its place again, which its person sees: then its window is enough to go by. */
  async function placeNow(item, again = false) {
    const displays = d.screen.getAllDisplays();
    const display = sameDisplay(displays, item);
    if (!display) return null;
    if (item.kind === "display") return { rect: { ...item.rect }, windowId: null, display };
    const windows = await helperWindows();
    if (!windows) return null;
    if (item.window) {
      const w = windows.find((x) => x.id === item.window.id);
      if (!w) return null;
      const things = await item.knows;
      if (things === false && !again) return null;
      // what's in its window tells where it is, whatever scrolled; a drawing has nothing to tell by
      if (things.length) return foundNow(item, w, things, displays, display);
      if (!picks.sameSize(w.frame, item.window.frame)) return null;
      const rect = { x: item.rect.x + w.frame.x - item.window.frame.x, y: item.rect.y + w.frame.y - item.window.frame.y, width: item.rect.width, height: item.rect.height };
      return { rect, windowId: w.id, display: picks.displayAt(displays, rect) ?? display, ...(item.kind === "window" || picks.sameRect(item.rect, item.window.frame) ? {} : { loose: true }) };
    }
    // a place with no window of its own: still there only while the same windows are over it, unmoved
    const over = windows.filter((w) => picks.overlap(w.frame, item.rect));
    if (!item.under || over.length !== item.under.length || !over.every((w) => item.under.some((u) => u.id === w.id && picks.sameRect(u.frame, w.frame)))) return null;
    return { rect: { ...item.rect }, windowId: null, display };
  }

  /**
   * Its things, looked for in its window `w` wherever they are by now. An element is what shows of it; a region or text moves as far as the things in it did, and only when they agree on how far.
   */
  async function foundNow(item, w, things, displays, display) {
    const r = await heard(ASK_WAIT, helper()?.find(w.id, things.map((t) => t.known)));
    if (!r || r.code === "busy") return { away: "busy" };
    if (!r.ok || r.found.length !== things.length) return null;
    if (r.found.some((f) => f.why === "unseen")) return { away: "unseen" };
    if (r.found.some((f) => f.why)) return null;
    // where it was last is where it's looked for first
    r.found.forEach((f, i) => { things[i].known = { ...things[i].known, frame: f.frame }; });
    let rect = r.found[0].view;
    if (item.kind !== "element") {
      const at = r.found.map((f, i) => ({ x: f.frame.x + things[i].dx, y: f.frame.y + things[i].dy }));
      if (at.some((p) => Math.abs(p.x - at[0].x) > APART || Math.abs(p.y - at[0].y) > APART)) return null;
      rect = { ...at[0], width: item.rect.width, height: item.rect.height };
    }
    return { rect, windowId: w.id, display: picks.displayAt(displays, rect) ?? display };
  }

  /** The app a pick is in and its kind, for asking whether to take it again: null when it can't be. */
  function place(id) {
    const item = places.get(id);
    // a whole app and selected text are looked for by their app
    const can = item && (item.kind === "app" ? !!item.app?.id : item.kind !== "text" || !!item.app);
    return can && helper() ? { ...item.place, kind: item.kind } : null;
  }

  /** What taking a pick again changes in it: its number and name stay. */
  const changes = (display, local, { hidden, text, readBy }) => ({
    at: new Date().toISOString(), rect: local,
    part: { x: local.x / display.bounds.width, y: local.y / display.bounds.height, width: local.width / display.bounds.width, height: local.height / display.bounds.height },
    hidden,
    text: text ? String(text).slice(0, picks.MAX_TEXT) : undefined,
    readBy: text ? readBy : undefined,
  });

  /**
   * The pick `id` as it is now: a new picture and what it says. Null when it isn't there any more, or the helper
   * couldn't look: never half a pick. For the person's own click only: a page can't be let ask for it.
   */
  async function refresh(id) {
    if (!place(id)) return null;
    const item = places.get(id);
    const { words } = await readPrivacy();
    if (item.kind === "app") return appAgain(item, words);
    if (item.kind === "text") return textAgain(item, words);
    return spotAgain(item, words);
  }

  /** A whole app: the windows it has on that screen now, pictured and read as picking does. */
  async function appAgain(item, words) {
    const display = sameDisplay(d.screen.getAllDisplays(), item);
    const all = await helperWindows();
    if (!display || !all) return null;
    const { windows, some } = appWindows(all, item.app, display.bounds);
    if (!windows.length) return null;
    const rect = roundAll(windows, display.bounds);
    const now = { display, rect, kind: "app", app: item.app, windows, hidden: some || overlaid(all, windows) };
    const still = { stills: new Map(), data: new Map(), views: new Map(), blank: new Set(), missed: false };
    if (!words) helperStill(still, display);
    const [read] = await Promise.all([readApp(now), words ? null : picture(still, now)]);
    if (!read || still.missed) return null;
    const over = all.filter((w) => picks.overlap(w.frame, toScreen(rect, display.bounds)));
    Object.assign(item, kept({ ...now, id: item.id, under: over }));
    return { pick: changes(display, rect, now), ...(now.image ? { image: now.image } : {}) };
  }

  /** Selected text, read anew from the same app: only while that app still says it has a selection to see. */
  async function textAgain(item, words) {
    const r = await heard(ASK_WAIT, helper()?.text({ window: item.windowId, app: item.app.id }));
    if (!r?.ok || r.private || !r.text?.trim()) return null;
    if (!(item.app.id && r.app?.id ? r.app.id === item.app.id : item.windowId !== undefined && r.window?.id === item.windowId)) return null;
    const all = await helperWindows();
    const found = r.window && (all?.find((w) => w.id === r.window.id) ?? r.window);
    if (!all || found?.private) return null;
    const window = found && { id: found.id, title: found.title, frame: found.frame };
    const displays = d.screen.getAllDisplays();
    const { display, rect } = textPlace(displays, displays.find((x) => x.id === item.display.id) ?? displays[0], r.frame, window?.frame);
    const crop = picks.isRect(r.frame) && window?.id !== undefined;
    let pictures = {};
    if (!words && crop) {
      // its own window's picture: it needn't be in front any more
      const shot = await windowPicture(window.id);
      if (shot?.missed) return null;
      if (shot) pictures = cutOut(shot.image, shot.rect, toScreen(rect, display.bounds), shot.seen);
    }
    const now = { id: item.id, kind: "text", display, rect, app: item.app, window, placed: crop };
    Object.assign(item, kept({ ...now, knows: know(now) }));
    return {
      pick: {
        ...changes(display, rect, { hidden: false, text: r.text, readBy: "app" }),
        display: { id: String(display.id), scale: Math.max(0.5, Math.min(8, display.scaleFactor || 1)) },
        window: window && { title: String(window.title ?? "").slice(0, 300), ...(Number.isInteger(window.id) ? { id: window.id } : {}) },
        url: r.url,
      },
      ...pictures,
    };
  }

  /** A thing, a region, a window or a screen: the same place, wherever it has got to. */
  async function spotAgain(item, words) {
    const at = await placeNow(item, true);
    if (!at || at.away) return null;
    const { rect, windowId, display } = at;
    const inWindow = windowId === null ? {} : { window: windowId };
    const size = display.bounds;
    const local = picks.roundRect(clampRect(toLocal(rect, size), size));
    if (local.width < 1 || local.height < 1) return null;
    const [thing, said, shot] = await Promise.all([
      item.kind === "element" ? thingAt({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }, item.up ?? 0) : null,
      item.kind === "display" ? null : heard(ASK_WAIT, helper()?.region(rect, inWindow)),
      words ? null : heard(PICTURE_WAIT, helper()?.picture({ ...(windowId !== null ? inWindow : item.kind === "display" ? { display: display.id } : { rect }), max: IMAGE_SIDE })),
    ]);
    // it became something private meanwhile
    if (thing?.private || thing?.element?.secret) return null;
    if ((item.kind === "element" && missed(thing)) || (item.kind !== "display" && !said?.ok) || (!words && missed(shot))) return null;
    const pick = changes(display, local, {
      hidden: said?.ok ? !!(said.private || said.elements.some((e) => e.secret) || said.windows.some((w) => w.private)) : item.kind === "display" && shot?.blanked > 0,
      text: said?.text,
      readBy: said?.readBy,
    });
    if (item.kind === "element") {
      // what's there now, when it's still that very thing; else only what's read in its place
      const same = thing?.ok && picks.isRect(thing.element?.frame) && picks.sameRect(thing.element.frame, rect);
      pick.element = same ? picks.elementOf(thing.element) : undefined;
    }
    if (!shot?.ok || !(await checked(shot))) return { pick };
    const image = d.nativeImage.createFromBuffer(Buffer.from(shot.image, "base64"));
    const seen = shows(shot.blanked > 0 || shot.unsure);
    if (windowId === null || item.kind === "window") {
      const own = seen(image);
      return { pick, ...(own ? { image: picks.jpeg(own, IMAGE_SIDE) } : {}) };
    }
    return { pick, ...cutOut(image, shot.rect ?? rect, rect, seen) };
  }

  /** The message went out with these: only they can be found again, and what's drawn goes (the box stays). */
  function sent(list, from = null, agentId = null) {
    if (!Array.isArray(list)) return;
    const ids = new Set(named(list).map((x) => x.id));
    for (const id of ids) places.delete(id);
    const own = [...ids].flatMap((id) => taken.get(id) ?? []);
    // a message with only "Ask Bubble"'s says nothing about the last pointing's: those stay as they were
    if (last && (!own.length || last.items.some((x) => ids.has(x.id)))) last.only = ids;
    const told = [...(last?.items ?? []), ...own].filter((x) => ids.has(x.id) && !x.told).map((x) => { x.told = true; return x.place; });
    if (told.length) d.onSent?.(told, agentId);
    if (session?.phase === "box" && from === session.box) end(session);
  }

  function forget() {
    last = null;
    taken.clear();
  }

  // ---------------------------------------------------------------- starting and stopping

  /** Get the overlays up: what each screen needs first depends on where its picture comes from. */
  async function open(s) {
    const privacy = await readPrivacy();
    if (s !== session) return;
    // without the helper, nothing can blank the apps never seen on a Mac: then no picture is made at all
    Object.assign(s, { words: privacy.words || (mac && !helper() && privacy.private.length > 0) });
    // pictures need macOS's Screen Recording; words alone never ask for it
    if (!s.words && !(await allowed())) return cantSee(s, offerSettings);
    if (s !== session) return;
    s.reads = await accessible();
    if (s !== session) return;
    if (mac && helper() && !s.reads && trusted() !== true && !(await goOnUnread())) return end(s);
    if (s !== session) return;
    const point = d.screen.getCursorScreenPoint();
    const here = d.screen.getDisplayNearestPoint(point);
    s.displays = d.screen.getAllDisplays();
    Object.assign(s, { phase: "pointing", point, displayId: here.id, movedAt: s.t0 });
    try {
      s.restore = d.hideOwn?.() ?? null;
    } catch (err) {
      log(`Point and Chat: ${err.message}`);
    }
    if (helper()) {
      cover(s);
      // the helper's pictures leave Bubble AI's own windows out, so the overlay needn't wait for them
      if (!s.words) for (const display of s.displays) helperStill(s, display);
      look(s);
    } else {
      // the overlay would be in a picture taken after it shows
      if (s.restore) await delay(SETTLE_MS);
      const [, found] = await Promise.all([s.words ? true : capture(s, here), listWindows()]);
      if (s !== session) return;
      Object.assign(s, found);
      cover(s);
      hover(s);
    }
    if (s === session) follow(s);
  }

  /** The windows, the selected text and what's under the pointer, as they come in. */
  function look(s) {
    void listWindows().then((found) => {
      if (s !== session) return;
      Object.assign(s, found);
      hover(s);
    });
    if (s.reads) {
      void heard(ASK_WAIT, helper()?.text()).then((r) => {
        if (s !== session || !r?.ok || r.private || !r.text?.trim()) return;
        s.text = r;
        push(s);
      });
    }
    hover(s);
  }

  /** The keyboard follows the pointer to another screen (even if that screen's overlay hears nothing), and leaving cancels. */
  function follow(s) {
    s.follow = setInterval(() => {
      if (s !== session) return;
      // a Mac panel over another app isn't told when it loses the keys, so it's asked
      if (keyed(s)) s.hadFocus = true;
      else if (s.hadFocus) blurred(s);
      if (s.dragging || s.phase === "handing") return;
      const point = d.screen.getCursorScreenPoint();
      const display = d.screen.getDisplayNearestPoint(point);
      if (s.phase === "pointing") {
        if (display.id !== s.displayId) moved(s, display, point, s.shift);
      } else if (s.box.isDestroyed?.()) end(s);
      else if (picks.inside(s.box.getBounds(), point)) hold(s);
      else if (!samePoint(point, s.point)) moved(s, display, point, s.shift);
    }, FOLLOW_MS);
    s.follow.unref?.();
  }

  /**
   * Start pointing. `channelId`/`agentId`/`threadId`: the chat and message box that asked. `next`: the number
   * the first pick gets. `from`: who asked (handed back with the picks). Answers once pointing is over: true
   * when picks are on their way, false when it was cancelled or couldn't start. `byKeys`: the person's own
   * keys or a menu began it for that window, not its page. `instead`: a click on the bubble began it, and
   * this opens its chat should the screen not be there to look at.
   */
  function start({ channelId = null, agentId = null, threadId = null, next = 1, from = null, byKeys = false, instead = null } = {}) {
    let up = session;
    // one left waiting after another app came forward: its words go on, and pointing starts afresh
    if (up?.phase === "handing" && !up.keys) {
      settle(up);
      up = session;
    }
    if (up) {
      // asked from a message box while another is up beside the picks: this pointing is for the one that asked
      if (up.phase === "box" && (from || channelId)) end(up);
      else {
        if (up.phase === "box") up.box.focus?.();
        else focusHere(up);
        return Promise.resolve(false);
      }
    }
    const first = Number.isInteger(next) && next >= 1 ? next : 1;
    if (first > MAX_PICKS) return Promise.resolve(false);
    // the last pointing's marks go with a new one; what "Ask Bubble" took is its own
    last = null;
    const s = (session = {
      // whose bubble it is as they begin: a call that starts or ends meanwhile changes neither the pill nor where it goes
      channelId, agentId: agentId ?? (from || channelId || threadId ? null : (d.agent?.() ?? null)), threadId, from, instead, asked: !!from && !byKeys, next: first, t0: now(), focused: d.BrowserWindow.getFocusedWindow?.() ?? null, phase: "starting",
      views: new Map(), stills: new Map(), data: new Map(), blank: new Set(), displays: [], windows: null, ordered: true, listed: false, items: [],
      hover: null, up: 0, wider: [], anchor: null, shift: false, scrolled: 0, scrolledAt: -Infinity, text: null, reads: false, words: false,
      point: null, displayId: null, movedAt: 0, timedAt: null, timedShown: false, outlined: [], chain: null, held: false,
      hadFocus: false, dragging: false, downEarly: false, widening: false,
      typed: "", lead: "", handed: 0, follows: false, typing: false, stale: false, composing: false, delivered: false, to: null, box: null, keys: true, ready: null, sending: Promise.resolve(), aborted: false,
      restore: null, follow: null, handTimer: null, restTimer: null, slowTimer: null, done: null,
    });
    d.onUp?.(true);
    const over = new Promise((resolve) => (s.done = resolve));
    open(s).catch((err) => {
      log(`Point and Chat: ${err.message}`);
      if (s === session) end(s);
    });
    return over;
  }

  /** Call off pointing (their Stop, another server): the overlays and a message box go, and nothing more is delivered. */
  function cancel() {
    if (session) end(session, { all: true });
  }

  /**
   * They're writing, and the window the words go to isn't up yet: the overlay has the keyboard for that moment.
   * Without it the next letters would be typed in the app behind, so only a lock, or they themselves, end it.
   */
  const writing = (s) => s.phase === "handing" && s.typing && s.keys;

  /** What was shared ended, or Bubble AI's page went away: what they were typing in the message box stays. */
  function away() {
    if (session && !writing(session)) leave(session);
  }

  /** Quitting, or being removed: the overlays kept ready go too, for good. */
  function quit() {
    warming = false;
    places.clear();
    taken.clear();
    cancel();
    clearTimeout(warmTimer);
    for (const view of spare.values()) destroy(view.win);
    spare.clear();
  }

  /** Once the app is up: hear screens change and this Mac lock, and keep spare overlays ready. */
  function ready() {
    if (warming) return;
    warming = true;
    const changed = (_event, _display, metrics) => {
      // the Dock or the menu bar making room isn't another screen
      if (Array.isArray(metrics) && metrics.every((m) => m === "workArea")) return;
      // (a box that comes up now stands alone: the overlays are the old screens')
      if (session && writing(session)) session.stale = true;
      else if (session) leave(session);
      forget();
      for (const view of spare.values()) destroy(view.win);
      spare.clear();
      warmSoon(WARM_AFTER);
    };
    for (const event of ["display-added", "display-removed", "display-metrics-changed"]) d.screen.on?.(event, changed);
    for (const event of ["lock-screen", "suspend", "user-did-resign-active"]) d.powerMonitor?.on?.(event, () => session && leave(session));
    for (const event of ["resume", "unlock-screen", "user-did-become-active"]) d.powerMonitor?.on?.(event, () => warmSoon(REWARM_MS));
    void accessible(); // so it's known by the first pointing
    warmSoon(WARM_AFTER);
  }

  // ---------------------------------------------------------------- what the overlays say

  /** The pointing and overlay a message came from: that window's own page, in its main frame. */
  function overlayOf(e) {
    for (const view of session?.views.values() ?? []) {
      if (view.win.isDestroyed() || view.win.webContents !== e.sender) continue;
      return isPage(mainFrameUrl(e, view.win) ?? "", d.page) ? { s: session, view } : null;
    }
    return null;
  }
  const on = (channel, fn) => d.ipcMain.on(channel, (e, arg) => {
    const from = overlayOf(e);
    if (!from) return;
    try {
      fn(from.s, from.view, arg);
    } catch (err) {
      // an unexpected answer must never reach Electron's "a JavaScript error occurred" box
      log(`Point and Chat: ${err.message}`);
    }
  });
  /** A spot on a screen as its page said it: numbers only, and kept on that screen. */
  const spot = (display, p) =>
    p && Number.isFinite(p.x) && Number.isFinite(p.y)
      ? { x: Math.max(0, Math.min(p.x, display.bounds.width)), y: Math.max(0, Math.min(p.y, display.bounds.height)) }
      : null;
  /** Clicks in the overlay's first moments were meant for what was there before it. */
  const early = (s, view) => s.phase === "pointing" && !(now() - view.shownAt >= GRACE_MS);

  d.ipcMain.handle("point:init", (e) => {
    const from = overlayOf(e);
    return from ? { view: viewState(from.s, from.view), still: from.s.data.get(from.view.display.id) ?? null } : null;
  });
  on("point:move", (s, view, p) => {
    // a move means no button is held, even if the drag that began was let go elsewhere
    s.dragging = false;
    const at = s.phase !== "handing" && spot(view.display, p);
    if (at) moved(s, view.display, { x: view.display.bounds.x + at.x, y: view.display.bounds.y + at.y }, p.shift === true);
  });
  on("point:down", (s, view) => {
    s.dragging = true;
    s.downEarly = early(s, view);
    // the message box stays in front of the overlay just clicked
    if (s.phase === "box") s.box.moveTop?.();
  });
  on("point:up", (s, view, g) => {
    s.dragging = false;
    const ignored = s.downEarly || early(s, view) || s.phase === "handing";
    s.downEarly = false;
    if (ignored) return;
    const from = spot(view.display, g?.from);
    const to = spot(view.display, g?.to);
    if (from && to) press(s, view.display, from, to, g.shift === true);
    // and the keyboard goes back into it
    if (s.phase === "box") {
      s.box.moveTop?.();
      s.box.focus?.();
    }
  });
  on("point:key", (s, _view, key) => {
    if (key === "Escape") return end(s, { all: true });
    if (s.phase !== "pointing") return;
    if (key === "Tab") {
      const now = chosen(s);
      if (!now) return;
      const agents = d.agents();
      s.agentId = agents[(agents.findIndex((a) => a.id === now.id) + 1) % agents.length].id;
      return push(s);
    }
    if (key === "Enter") finish(s);
    else if (key === "Space" && (s.items.length || s.asked)) {
      // once something is picked, or when a page asked, Space is typing
      s.lead += " ";
      s.typing = true;
      finish(s);
    } else if (key === "Space") inOrder(s, () => pickHere(s));
    else if (key === "Backspace") inOrder(s, () => { s.items.pop(); push(s); });
    else if (key === "Up" || key === "Down") void widen(s, key === "Up" ? 1 : -1);
  });
  on("point:type", (s, _view, typed) => {
    if (typeof typed?.value !== "string") return;
    s.typed = typed.value.slice(0, MAX_TYPED);
    s.composing = typed.composing === true;
    // from the first letter on, taken back or not, or an input method's not whole yet
    if (s.typed || s.composing) s.typing = true;
    // beginning to type ends picking
    if (s.phase === "pointing") return (s.typed || s.composing) && finish(s);
    if (s.composing) return;
    if (s.phase === "box") {
      const more = typedSince(s);
      if (more) hand(s, [], more);
      s.box.focus?.();
    } else if (s.ready) handover(s.ready);
  });
  on("point:shift", (s, _view, held) => {
    if (s.phase === "handing" || s.shift === (held === true)) return;
    s.shift = held === true;
    s.wider = [];
    hover(s);
  });
  on("point:wheel", (s, _view, dy) => Number.isFinite(dy) && s.phase !== "handing" && wheel(s, dy));
  on("point:finish", (s, view) => s.phase === "pointing" && !early(s, view) && s.items.length && finish(s));
  on("point:text", (s, view) => s.phase === "pointing" && !early(s, view) && inOrder(s, () => pickText(s)));
  // a right-click or the Esc key cap (the key itself is "point:key", at once)
  on("point:cancel", (s, view) => s.phase === "pointing" && !early(s, view) && end(s, { all: true }));

  /** Agents came, went or changed: the pill says who it goes to now. */
  const agentsChanged = () => session && push(session);

  return { start, cancel, away, quit, agentsChanged, take, pick, place, refresh, sent, marks, forget, ready, handover, boxClosed, isOpen: () => !!session };
}

module.exports = { MIN_DRAG, normalizeRect, clampRect, cropRect, toScreen, displayWindows, windowAt, sourceFor, screenAccess, createPointAndChat };
