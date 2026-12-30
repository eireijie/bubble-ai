// Sharing this Mac with an agent, the Mac app's side: its windows (the bar, the signs, the agent's marks, the
// question, the picker), which page may ask for what, and starting. The sharing itself is work-session.cjs.
// Every window here is this app's own page, never the hub's: the hub's page only sends words to show and may
// ask to start (naming the agent and chat), pause or stop. What is shared and how far an agent goes is decided
// only here (docs/everywhere.md, "Who decides"). Starting needs a real click or key in the window that asks.
const { BrowserWindow, app, desktopCapturer, dialog, ipcMain, powerMonitor, screen, shell } = require("electron");
const os = require("node:os");
const path = require("node:path");
const { createHands } = require("./hands.cjs");
const { familiarLanguage, shown } = require("./final-step.cjs");
const { onOrigin, mainFrameUrl } = require("./trust.cjs");
const { PANE } = require("./permissions.cjs");
const { createAsk } = require("./work-ask.cjs");
const { createBar } = require("./work-bar.cjs");
const { createSigns } = require("./work-signs.cjs");
const { createMarksLayer } = require("./work-marks-layer.cjs");
const { createSharePicker } = require("./share-picker.cjs");
const { createOthers } = require("./work-others.cjs");
const { createAllowed, createSigner } = require("./work-allowed.cjs");
const { createYield } = require("./work-yield.cjs");
const { createClicks } = require("./work-clicks.cjs");
const { createSurfaces } = require("./work-surfaces.cjs");
const { createShared } = require("./work-shared.cjs");
const { createActing } = require("./work-acting.cjs");
const { createTimeline } = require("./work-timeline.cjs");
const { createSee } = require("./work-see.cjs");
const { createMarks } = require("./work-marks.cjs");
const { createSound } = require("./sound.cjs");
const { createSession } = require("./work-session.cjs");

/** The main page's answer to a key of theirs is taken as that key press for this long. */
const WANTED_MS = 30_000;

/** An id the hub made: one word, nothing hidden in it. */
const plainId = (v) => (typeof v === "string" && v.length > 0 && v.length <= 200 && !/[\s\p{C}]/u.test(v) ? v : null);

/** What may be said when asking to start: who, and in which chat. Never how far, never what is shared. */
function startOptions(o) {
  const agentId = plainId(o?.agentId), channelId = plainId(o?.channelId);
  if (!agentId || !channelId) return null;
  return { agentId, channelId, agentName: shown(o.agentName, 40) || "Your agent", mention: o.mention === true, voice: o.voice === true };
}

/**
 * Besides what it needs to work (`helper`: bubble-hands), it's handed the pieces other parts of the app make,
 * each of which may be missing (work-others.cjs): `eyes`, `privacy`, `shortcuts`, `companion`, `point`.
 * `soundHelper` (bubble-sound) and `listenHelper` (bubble-listen): for the Mac's own sound (sound.cjs).
 * `fromChat`: a message from the main window's page or a small chat's; `openChat`: the small chat for
 * { agentId, channelId }; `bubbleAgent`: whose bubble it is, for the live session keys. `show({ focus })`: the main
 * window back, with the keyboard or behind; `unhide`: after macOS hid the app, its bars and signs back without its
 * other windows, true when it had been hidden. `onTop`: where the app's other windows (small chats, the bubble) lie over
 * everything now, so what's behind them isn't taken for what they point at. `closing`: the app is quitting or being
 * removed, so nothing begins.
 */
module.exports = function workOnMac({
  helper, mainWindow, origin, show, changed = () => {}, log = () => {}, askMs, readMs, eyes, privacy, shortcuts, companion, point,
  openChat, iconOf, unhide = () => false, onTop = () => [], config = {}, save = () => {}, fromChat, bubbleAgent = () => null, isTeaching = () => false, platform = process.platform,
  soundHelper = null, listenHelper = null, closing = () => false,
}) {
  const others = createOthers({ eyes, privacy, shortcuts, companion, point, log });
  const preload = path.join(__dirname, "preload.cjs");
  /** The screen they're working on: the one Bubble AI is on. */
  const area = () => {
    const main = mainWindow();
    return (main ? screen.getDisplayMatching(main.getBounds()) : screen.getPrimaryDisplay()).workArea;
  };
  const ownPids = () => [process.pid, ...(app?.getAppMetrics?.() ?? []).map((m) => m.pid)];
  /** Bubble AI's own addresses: an agent must not use Bubble AI itself through a browser. */
  const avoid = () => {
    try {
      const { hostname, host } = new URL(origin());
      return [hostname === "localhost" || hostname === "127.0.0.1" ? host : hostname, "localhost:4747", "127.0.0.1:4747"];
    } catch {
      return ["localhost:4747", "127.0.0.1:4747"];
    }
  };

  const clicks = createClicks();
  const yielding = createYield({ eyes: others.eyes });
  const allowed = createAllowed({ config, save, signer: createSigner({ platform }) });
  let session = null;
  const asking = createAsk({ BrowserWindow, ipcMain, preload, area, askMs, readMs, log });
  const bar = createBar({ BrowserWindow, ipcMain, screen, preload, area, config, save, log, onCommand: (c) => session.command(c), onClosed: (why) => session.stop(why), onHidden: () => session.hidden() });
  const signs = createSigns({ BrowserWindow, preload, log });
  const layer = createMarksLayer({ BrowserWindow, ipcMain, screen, preload, log });
  const picker = createSharePicker({ BrowserWindow, ipcMain, screen, preload, area, log });
  /** where this app's own windows show, for marks and for what's under their pointer */
  const ownRects = () => [bar.bounds?.(), asking.bounds?.(), ...onTop()].filter(Boolean);

  const hands = createHands({
    helper, log, avoid, familiar: () => familiarLanguage(app?.getPreferredSystemLanguages?.()),
    askPerson: (q) => session.askPerson(q), onStep: (step) => session.onStep(step),
    isPrivate: others.isPrivate, wordsOnly: others.privacy.wordsOnly,
    picture: (windowId) => others.eyes.picture({ window: windowId, max: 1280, quality: 0.6 }),
    yieldTo: yielding.to, aim: (target) => session.aim(target),
    allowed: {
      has: allowed.has,
      async add(agentId, agentName, target) {
        const kept = await allowed.add(agentId, agentName, target);
        if (!kept) session.remark(`${target.name} can't be remembered, so it's allowed until you press Stop`);
        return kept;
      },
    },
  });
  const sound = createSound({ platform, release: os.release(), helper: soundHelper, listenHelper, eyes: others.eyes, screen, log, onChange: () => session.soundChanged() });
  const see = createSee({ eyes: others.eyes, screen, wordsOnly: others.privacy.wordsOnly, own: ownRects, timeline: createTimeline({ eyes: others.eyes }), sound, onSound: () => session.soundSent(), log });
  const marks = createMarks({
    eyes: others.eyes, screen, layer, place: see.place, thing: ({ look, n }) => hands.thing(look, n), pick: others.point.pick,
    shared: () => session.surface(), keepOut: ownRects, log, changed: () => session.tell(),
  });
  const surfaces = createSurfaces({ eyes: others.eyes, screen, picker, privacy: others.privacy, iconOf, ownPids, config, save, log });
  const shared = createShared({ eyes: others.eyes, screen, signs, see, isPrivate: others.isPrivate, onLost: (why) => session.lost(why) });
  const acting = createActing({ signs, eyes: others.eyes, wait: yielding.sleep });

  // --- which page may ask ---------------------------------------------------------------------
  const fromHub = (e) => onOrigin(mainFrameUrl(e, mainWindow()) ?? "", origin());
  /** The main window's page or a small chat's, on the hub's origin. */
  const chatPage = (e) => (fromChat ? !!fromChat(e) : fromHub(e));

  session = createSession({
    hands, see, marks, layer, signs, shared, acting, bar, asking, picker, surfaces, yielding, others, sound, log,
    send: {
      // to our chat pages only, the work's key with it
      state(now) {
        for (const win of clicks.all()) {
          // one window that's going away mustn't stop the rest, or whatever was ending it
          try {
            if (chatPage({ sender: win.webContents, senderFrame: win.webContents.mainFrame })) win.webContents.send("live:state", now);
          } catch (e) {
            log(`work: ${e.message}`);
          }
        }
      },
      over: (o) => mainWindow()?.webContents.send("work:over", o),
      command: (c) => mainWindow()?.webContents.send("work:command", c),
    },
    desktop: {
      changed: () => changed(),
      // only a window that was showing comes back afterwards, and with the keyboard only if it had that
      hideMain() {
        const main = mainWindow();
        if (!main?.isVisible()) return false;
        const was = main.isFocused() ? "focused" : "shown";
        main.hide();
        return was;
      },
      showMain: (o) => show(o),
      unhide: () => unhide(),
      openChat: (who) => (openChat ? openChat(who) : show()),
      openPane: (name) => void shell.openExternal(PANE[name]),
    },
  });

  // --- sharing this screen ----------------------------------------------------------------------
  /** Why this computer can't share its screen with an agent, in a few words, or null. */
  const notNow = () =>
    platform === "win32" ? "Not on Windows yet" : platform !== "darwin" ? "Not on Linux yet" : closing() ? "Bubble AI is closing" : others.eyes.available() ? null : "This version of Bubble AI can't share your screen";

  async function offerSettings() {
    const { response } = await dialog.showMessageBox({
      type: "info", message: "Let Bubble AI see your screen",
      detail: "To share your screen, turn on Bubble AI under Accessibility in System Settings, then try again. Without it, Bubble AI can't tell what's private. Screen Recording adds pictures.",
      buttons: ["Open System Settings", "Not now"], defaultId: 0, cancelId: 1,
    });
    if (response !== 0) return;
    // asked for at least once, or Bubble AI isn't in that list
    void hands.requestAccess();
    await shell.openExternal(PANE.accessibility);
  }

  let askedForScreen = false;
  /**
   * What macOS lets Bubble AI do here. When it can't see the screen, looking at it (one dot) is what makes macOS
   * ask, and what puts Bubble AI in the list its System Settings show. Once (after a no, macOS doesn't ask again),
   * and only when Accessibility is on: without that nothing is shared, and two questions at a time are one too many.
   */
  async function access() {
    const now = await others.eyes.status();
    if (now.screen || !now.accessibility || others.privacy.wordsOnly() || askedForScreen) return now;
    askedForScreen = true;
    await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }).catch(() => []);
    return others.eyes.status();
  }

  /** how many starts are being chosen (the picker, and what comes before it) */
  let choosing = 0;
  /** a task is being taught, paused or not: bubble-eyes watches one thing at a time, so nothing is shared meanwhile */
  const teaching = () => (isTeaching() ? "Finish teaching first." : null);

  /**
   * Share this screen: the app's own picker opens and names the agent, or, for keys of theirs, what was
   * chosen last for it is used. It always begins at watch. `still`: whoever asked is still there to hear.
   */
  async function start(o, { useLast, still }) {
    const why = notNow() ?? teaching();
    if (why) return { why };
    // one that's on ends first and is picked again: starting never widens
    session.end();
    const mine = session.turn();
    const ready = () => mine === session.turn() && still();
    choosing++;
    try {
      const allowed = await access();
      if (!ready()) return { cancelled: true };
      // Screen Recording alone shows the agent nothing: what's private can't be told apart without Accessibility
      if (!allowed.accessibility) {
        await offerSettings();
        return { needs: true };
      }
      // for a while after a Stop it asks again, which the picker is; and once after the keys for this were changed
      let choice = useLast && !session.recentlyStopped() && !others.shortcuts.liveKeysNew() ? await surfaces.last(o.agentId) : null;
      if (!choice && ready()) choice = await surfaces.pick(o);
      if (!ready() || !choice) return { cancelled: true };
      // teaching may have begun while they were choosing
      if (teaching()) return { why: teaching() };
      surfaces.remember(o.agentId, choice);
      others.shortcuts.liveKeysUsed();
      // their choice was their yes, after a Stop too
      session.forgiveStop();
      const id = session.begin({ ...o, kind: "live", choice });
      if (!allowed.screen && !others.privacy.wordsOnly()) session.remark("No pictures until Screen Recording is on");
      return { id };
    } finally {
      choosing--;
    }
  }

  /** what a key of theirs asked the main page for: { agentId, until, turn } */
  let wanted = null;
  /** A start the main page makes in answer to their key: once, for the agent it meant, and not after a Stop. */
  function takeWanted(e, agentId) {
    if (!wanted || !fromHub(e) || Date.now() > wanted.until || wanted.turn !== session.turn() || (wanted.agentId && wanted.agentId !== agentId)) return false;
    wanted = null;
    return true;
  }

  /**
   * From this app's own keys or menu: a press of theirs, so no click in a page is needed, and what was chosen
   * last for this agent is used. Without the chat, the main window's page is asked for it, and its answer
   * (live:start) counts as that press. Never to be wired to anything a page can send.
   */
  async function begin({ agentId = null, agentName, channelId, mention = false, voice = true } = {}) {
    const o = startOptions({ agentId, agentName, channelId, mention, voice });
    if (o && agentName) return start(o, { useLast: true, still: () => true });
    const why = notNow();
    if (why) return { why };
    wanted = { agentId: plainId(agentId), until: Date.now() + WANTED_MS, turn: session.turn() };
    if (!mainWindow()) show();
    mainWindow()?.webContents.send("work:command", { type: "live", ...(wanted.agentId ? { agentId: wanted.agentId } : {}) });
    return null;
  }

  /** A real click or key just now in that window of ours, while it's in use; each one counts once. */
  const clicked = (contents) => !!clicks.window(contents)?.isFocused?.() && clicks.take(contents);

  /**
   * For teaching a task: the app's own picker, naming the agent, with its own heading and button. What's
   * chosen isn't remembered for sharing, and a Stop or lock meanwhile leaves nothing chosen.
   */
  async function choose({ agentName, title, action } = {}) {
    if (notNow()) return null;
    const mine = session.turn();
    const choice = await surfaces.pick({ agentName: shown(agentName, 40) || "your agent", title, action });
    return mine === session.turn() ? choice : null;
  }

  ipcMain.handle("live:status", (e) => {
    if (!chatPage(e)) return null;
    const why = notNow();
    return why ? { ok: false, why } : { ok: true };
  });
  ipcMain.handle("live:start", async (e, options) => {
    const o = chatPage(e) ? startOptions(options) : null;
    if (!o) return null;
    const contents = e.sender;
    const asked = takeWanted(e, o.agentId);
    // someone has to be here: a real click or key in the very window that asks, and each one counts once
    if (!asked && !clicked(contents)) return null;
    return start(o, { useLast: asked, still: () => !contents.isDestroyed?.() && chatPage(e) });
  });
  ipcMain.handle("live:state", (e) => (chatPage(e) ? session.state() : null));
  // both only ever make things less, so a page may
  ipcMain.on("live:pause", (e, why) => { if (chatPage(e)) session.pause(shown(why, 200)); });
  ipcMain.handle("live:stop", (e, why) => { if (chatPage(e)) session.stop(shown(why, 200) || undefined); });
  ipcMain.on("live:attach", (e, id, work) => { if (fromHub(e)) session.attach(id, work); });
  ipcMain.on("live:speaking", (e, on) => { if (chatPage(e)) session.speaking(on === true); });
  ipcMain.handle("live:glance", (e, channelId) => (chatPage(e) ? session.glance(channelId) : null));

  // --- working in its apps, as older pages ask (and how every page sends the agent's steps) -------
  ipcMain.handle("work:status", (e) => (fromHub(e) && hands.available() ? hands.status() : null));
  ipcMain.handle("work:access", (e) => (fromHub(e) && hands.available() ? hands.requestAccess() : null));
  // together with nothing shared, each app asked about, and Bubble AI's window steps aside
  ipcMain.handle("work:start", async (e, o) => {
    const main = mainWindow();
    // it starts right after a real click or key in Bubble AI's window, never by itself
    if (!fromHub(e) || !main || !main.isFocused() || !clicks.take(main.webContents)) return null;
    // never over a shared screen, or one being chosen: that would go further than the bar was set
    if (session.kind() === "live" || choosing || closing()) return null;
    session.end();
    if (session.recentlyStopped()) {
      const mine = session.turn();
      const yes = await asking.ask({ agentName: shown(o?.agentName, 40) || "your agent", start: true });
      if (yes !== true || mine !== session.turn()) return { declined: true };
      if (mainWindow() !== main || !fromHub(e)) return null;
      session.forgiveStop();
    }
    const id = session.begin({ kind: "work", agentName: o?.agentName });
    return id === null ? null : { id };
  });
  ipcMain.handle("work:act", (e, id, request, requestId) => (fromHub(e) ? session.act(id, request, requestId) : null));
  // only ever makes things less, so a page may
  ipcMain.on("work:withdraw", (e, id, requestId) => { if (fromHub(e)) session.withdraw(id, requestId); });
  ipcMain.handle("work:stop", (e, id) => (fromHub(e) && id === session.id() ? session.stop() : { apps: [] }));
  // the call lives in Bubble AI's window; the bar shows it and says what you pressed
  ipcMain.on("work:state", (e, state) => { if (fromHub(e) && state && typeof state === "object") session.words(state); });

  return {
    available: hands.available,
    /** Hear the person's own clicks and keys in one of this app's windows (they come from macOS, not from the page). */
    watch: clicks.watch,
    /** For the menu bar icon: a Stop that is there whatever the windows show. */
    menu() {
      const name = session.name();
      return name === null ? [] : [{ label: `Stop ${name} on This Mac`, click: () => session.personStop() }, { type: "separator" }];
    },
    /** Once the app is up: a lock, sleep or another user ends it, and their keys reach it. */
    ready() {
      marks.ready();
      powerMonitor?.on?.("lock-screen", () => session.stop("This Mac was locked, so the work on it ended.", "away"));
      powerMonitor?.on?.("suspend", () => session.stop("This Mac went to sleep, so the work on it ended.", "away"));
      powerMonitor?.on?.("user-did-resign-active", () => session.stop("Someone else signed in to this Mac, so the work on it ended.", "away"));
      others.shortcuts.on("stop", () => session.personStop());
      others.shortcuts.on("live", () => void begin({ agentId: others.companion.call()?.agentId ?? bubbleAgent(), voice: true }));
      // stricter at once (bubble-eyes has been told by then): a shared window that became private is let go of,
      // and what was heard is dropped, to be worked out again under the new list
      others.privacy.onChange((what) => {
        if (what === "seen" || what === "icons") return;
        sound.forget();
        void shared.check();
      });
    },
    /** Bubble AI's page went away, or the app is quitting. */
    stop: (why) => session.stop(why),
    /** Agents were paused on this computer: seeing and acting here stop with that, until they carry on, on the bar. */
    pause: (why) => session.pause(why),
    /** A dialog of macOS's for a yes of theirs is up, until what this answers is called: no agent draws on it. */
    asking: () => session.dialogUp(),
    /** They began or stopped pointing at something (Point and Chat covers the screen meanwhile). */
    pointing: (on) => session.pointing(on),
    begin,
    choose,
    clicked,
    /**
     * This app's own question about this computer, where no page can cover it and only a click on it counts:
     * true for yes. The one window for all its questions, so two never lie on top of each other.
     * `signal`: whoever asked can take this one back, which is a no.
     */
    question: async (plain, yes = "Yes", signal) => (await asking.ask({ plain, yes, signal })) === true,
    /** An agent is on this Mac, or one is being chosen to be: nothing else may record it then. */
    sharing: () => session.kind() !== null || choosing > 0,
    /** Point and Chat, recording and the like end with it. */
    onEnd: (fn) => session.onEnd(fn),
    /** Whether an agent can see this screen now, for the menu bar's sign. */
    seeing: () => session.seeing(),
    /** The apps an agent may always use, for Settings. */
    allowed: { list: allowed.list, remove: allowed.remove },
  };
};
module.exports.startOptions = startOptions;
