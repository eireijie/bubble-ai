// Teach a task, on the Mac app's side. Someone shows a task once: what they click, what a box says once
// they leave it, where they go, what they say and note, with a picture from just before each step. The
// app keeps all of it and hands it to Bubble AI's page only once they press Done. What's recorded is
// chosen in the app's own picker, a bar and red corners stay up while it goes on, and what goes into a
// private box is never kept (docs/everywhere.md, "Who decides").
const { shown } = require("./final-step.cjs");
const { stepWords } = require("./teach-words.cjs");
const { createSteps } = require("./teach-steps.cjs");
const { createShots } = require("./teach-shots.cjs");
const { createVoice } = require("./teach-voice.cjs");

/** About 1280 px on the long side. */
const PICTURE = { max: 1280, quality: 0.6 };
const HOW = "Teach a task";
/** Finished recordings the page hasn't taken yet: it takes each at once, so only for a page still loading. */
const WAITING = 3;

/** Why it stopped by itself, as the bar says it. */
const STOPPED = {
  asked: "Stopped",
  lock: "Stopped when this Mac locked",
  sleep: "Stopped when this Mac went to sleep",
  user: "Stopped when someone else signed in",
  full: "That's 500 steps, the most it can hold",
  bar: "Stopped when the recording bar closed",
  helper: "Stopped when it couldn't read the screen any more",
  closed: "Stopped when the window closed",
};

const plainId = (v) => (typeof v === "string" && v.length > 0 && v.length <= 200 && !/[\s\p{C}]/u.test(v) ? v : null);
const usable = (c) => c?.surface?.kind === "display" || (c?.surface?.kind === "window" && Number.isInteger(c.surface.id));
/** Only the end of a long thing being said: the bar shows the newest words of it. */
const tail = (s, max) => {
  const chars = [...s];
  return chars.length > max ? `…${chars.slice(1 - max).join("").trimStart()}` : s;
};

/** After the app was hidden, its bar is back within this long, or the recording pauses. */
const BACK_MS = 1000;

/**
 * @param {{
 *   BrowserWindow: any, ipcMain: any, screen: any, preload: string, platform?: string,
 *   eyes: any, privacy: any, companion: any, powerMonitor?: any,
 *   choose: (o: { agentId: string, agentName: string, title: string, action: string }) => Promise<{ surface: any, bundle: string | null, frame?: any } | null>,
 *   clicked: (contents: any) => boolean, origin?: () => string | null, sharing?: () => boolean, unhide?: () => boolean,
 *   brackets: { show: (choice: any) => void, hide: () => void, pause: (on: boolean) => void, raise: (on: boolean) => void, onLost: (fn: (why?: string) => void) => void },
 *   listenHelper?: string | null, microphone: { status: () => any, ask: () => any, openSettings: () => any },
 *   page: { fromMain: (e: any) => any, window: () => any, show: () => void, hide: () => void },
 *   askSettings: (kind: "accessibility" | "screen") => void, device?: () => string,
 *   closing?: () => boolean,   // the app is quitting or being removed: nothing begins
 *   spawn?: any, now?: () => number, log?: (line: string) => void,
 *   changed?: () => void,      // menu() or on() may have changed
 *   createBar?: (d: any) => any, timers?: { setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout },
 * }} d
 */
function createTeach({
  BrowserWindow, ipcMain, screen, preload, platform = process.platform, eyes, privacy, companion, powerMonitor,
  choose, clicked, origin = () => null, sharing = () => false, unhide = () => false, brackets, listenHelper = null, microphone, page, askSettings, device = () => "", closing = () => false,
  spawn, now = Date.now, log = () => {}, changed = () => {}, timers = globalThis,
  createBar = require("./teach-bar.cjs").createTeachBar,
}) {
  /** the recording going on, or being offered: null when there's none */
  let s = null;
  /** the picker, or what comes before it, is up */
  let choosing = false;
  /** moves on at Stop, a lock and quitting: a start still under way comes to nothing */
  let turn = 0;
  let ids = 0;
  /** finished ones the page hasn't taken yet */
  let waiting = [];

  const wordsOnly = () => privacy.state().pictures === "words";
  const voice = createVoice({ helper: listenHelper, spawn, log, onWords: speaking, onSaid: said, onFail: deaf });
  const bar = createBar({ BrowserWindow, ipcMain, screen, preload, log, onCommand: command, onClosed: barLost, onHidden: barHidden, onAudio: (chunk) => voice.audio(chunk) });

  const live = () => s?.phase === "recording" || s?.phase === "paused";
  /** How long it has been recording: pauses left out. */
  const elapsed = (r) => r.done + (r.since === null ? 0 : now() - r.since);
  /** To the main window's page, when it's there. */
  function tell(channel, ...args) {
    const win = page.window();
    if (win && !win.isDestroyed?.()) win.webContents.send(channel, ...args);
  }

  /** What's recorded is in front of them: not another app, and its window isn't put away. */
  const here = (r) => !r.elsewhere && !r.away;
  /** they're pointing at something for a chat (Point and Chat) */
  let pointed = false;
  /** Whether what they say is for the recording: not while they're elsewhere, nor pointing for something else. */
  const hears = (r) => here(r) && !pointed;

  // --- what the bar shows ----------------------------------------------------------------------

  function view(r) {
    const count = r.steps.count();
    const last = r.steps.last();
    const talking = r.phase === "recording" && hears(r) && !!r.words;
    let line = "Do the task as you always do";
    if (r.phase === "offer") line = r.why;
    else if (r.phase === "paused") line = r.refused || "Paused";
    else if (!here(r)) line = "Not recorded";
    else if (talking) line = tail(shown(r.words, 4000), 80);
    else if (last) line = shown(stepWords(last), 80);
    return {
      mode: r.phase === "offer" ? "offer" : r.phase === "paused" ? "paused" : r.phase === "stopping" ? "ending" : "recording",
      name: r.agentName, count, line, speaking: talking,
      important: r.steps.marked(), canImportant: r.steps.canMark(),
      noting: r.noting, asking: r.asking, mic: r.mic, listen: r.phase === "recording" && hears(r) && r.mic === "on",
    };
  }
  const push = () => { if (s) bar.tell(view(s)); };
  /** Steps were added: at 500 it stops by itself, and says so. */
  function grown(r) {
    if (r.steps.full() && live()) return void end(STOPPED.full);
    push();
  }

  // --- what bubble-eyes and the microphone say --------------------------------------------------

  /** A step bubble-eyes told of, with a picture from before it when it's one that has one. */
  function onStep(r, step) {
    // the helper counts from where each stretch of recording began
    const at = r.base + step.at, when = r.began + step.at;
    const on = step.on ?? {};
    const shows = { app: on.app, url: on.url, title: on.window };
    if (step.secret) {
      r.shots.secret(shows);
      r.steps.forget(when);
    } else r.shots.shows(shows);
    const added = r.steps.add(step, at);
    if (!added) return;
    const shot = r.steps.pictured(added) && !wordsOnly() ? r.shots.before(when) : null;
    if (shot) r.steps.picture(added.id, shot);
    r.shots.past(when);
    grown(r);
  }

  /** They went to something that isn't recorded, or came back: what they say there isn't either. */
  function went(r, where) {
    const was = hears(r);
    Object.assign(r, where);
    heard(r, was);
  }
  /** The microphone follows whether what they say is for the recording; what was half said till now is kept. */
  function heard(r, was) {
    if (hears(r) !== was && r.phase === "recording" && r.mic === "on") {
      if (was) r.steps.say(stopMic(r), elapsed(r));
      else startMic(r);
    }
    grown(r);
  }

  /**
   * As it begins and carries on: is what's recorded in front? bubble-eyes tells only when that changes, so it's
   * asked once, and the microphone opens after the answer. Bubble AI itself in front (its window just went) is
   * nowhere else yet.
   */
  async function lookAround(r) {
    const mine = r.turn;
    r.told = false;
    const [person, listed] = await Promise.all([eyes.person(), eyes.windows()]);
    if (s !== r || r.turn !== mine || r.phase !== "recording") return;
    const front = person.ok ? person.front : null;
    if (!r.told && front && !privacy.rules().own.includes(front.pid)) r.elsewhere = !recorded(r.choice.surface, front, listed.ok ? listed.windows : []);
    if (r.mic === "on") startMic(r);
    push();
  }
  /** Is the window in front the recorded one, or on the recorded screen and not private? */
  function recorded({ kind, id }, front, windows) {
    if (kind === "window") return front.window === undefined ? windows.some((w) => w.id === id && w.pid === front.pid) : front.window === id;
    const w = windows.find((x) => (front.window === undefined ? x.pid === front.pid : x.id === front.window));
    const bounds = screen.getAllDisplays().find((d) => String(d.id) === id)?.bounds;
    if (!w || !bounds) return true;
    const x = w.frame.x + w.frame.width / 2, y = w.frame.y + w.frame.height / 2;
    return !w.private && x >= bounds.x && x < bounds.x + bounds.width && y >= bounds.y && y < bounds.y + bounds.height;
  }

  function speaking(words) {
    if (s?.phase !== "recording" || !hears(s)) return;
    s.words = words;
    push();
  }
  function said(text) {
    if (s?.phase !== "recording" || !hears(s)) return;
    s.words = "";
    s.steps.say(text, elapsed(s));
    grown(s);
  }
  /** Listening can't go on: the recording does, without it, keeping what was being said. */
  function deaf(words) {
    if (s?.phase !== "recording") return;
    s.words = "";
    s.steps.say(words, elapsed(s));
    s.mic = "failed";
    grown(s);
  }

  /** What's recorded closed or turned private. */
  function lost(why) {
    if (!live()) return;
    const app = shown(s.choice.surface.app, 40) || "the app";
    const lines = { private: "Stopped when the window turned private", quit: `Stopped when ${app} quit`, stopped: STOPPED.helper };
    void end(lines[why] ?? (s.choice.surface.kind === "display" ? "Stopped when that screen was unplugged" : STOPPED.closed));
  }
  function gone(r, e) {
    if (e.why === "stopped") return lost("stopped");
    const { kind, id } = r.choice.surface;
    if (kind === "window" ? e.window !== id : e.display !== id) return;
    // put away, not closed: nothing is recorded until it's back
    if (e.why !== "hidden") return lost(e.why);
    went(r, { away: true });
  }

  function subscribe(r) {
    // only while it records, and for the box's step still coming as it stops
    const mine = (fn) => (e) => { if (s === r && (r.phase === "recording" || r.flushing)) fn(e); };
    r.offs = [
      eyes.on("step", mine((e) => onStep(r, e.step))),
      eyes.on("window", mine((e) => {
        // told when it's back on screen, and when its page changes behind another app: not that they're in it
        went(r, { away: false });
        r.shots.shows({ app: e.app?.name, url: e.url, title: e.window?.title });
        r.shots.want();
      })),
      eyes.on("changed", mine(() => r.shots.want())),
      eyes.on("front", mine((e) => {
        r.told = true;
        went(r, e.shared === false ? { elsewhere: true } : { elsewhere: false, away: false });
      })),
      eyes.on("gone", mine((e) => gone(r, e))),
      eyes.on("restarted", mine(() => r.shots.want())),
    ];
  }

  /** The red corners, which watch what's recorded (teach-brackets.cjs), and the recording sign. Taken down only if they're up. */
  function signs(r, up) {
    if (up === r.signs) return;
    r.signs = up;
    if (up) brackets.show(r.choice);
    else brackets.hide();
    companion.setSignal({ recording: up });
  }

  /** bubble-eyes stops recording: the last box's step still comes while it does. */
  async function halt(r) {
    r.flushing++;
    await eyes.unrecord();
    r.flushing--;
  }

  /** A picture of what's recorded, or null: none of what couldn't be checked. */
  async function picture(r) {
    const { surface } = r.choice;
    const shot = await eyes.picture({ ...(surface.kind === "window" ? { window: surface.id } : { display: Number(surface.id) }), ...PICTURE });
    if (shot.ok) return shot.unsure ? null : new Uint8Array(Buffer.from(shot.image, "base64"));
    // the rest are answers (private, gone, not allowed), and asking again changes none of them
    return shot.code === "busy" || shot.code === "failed" ? "again" : null;
  }

  // --- the microphone ----------------------------------------------------------------------------

  /** What it can be as a recording begins: macOS is asked now if it never was, never in the middle of one. */
  async function microphoneNow() {
    if (!voice.available()) return null;
    let status = await microphone.status();
    if (status === "not-determined") {
      await microphone.ask();
      status = await microphone.status();
    }
    return status === "granted" ? "on" : status === "restricted" ? null : "blocked";
  }
  /** Only while what's in front is recorded: it opens by itself when they're back. */
  function startMic(r) {
    if (!hears(r)) return;
    if (!voice.start()) r.mic = "failed";
  }
  /** Ends listening and answers the words of a turn still being said, which are kept. */
  function stopMic(r) {
    r.words = "";
    return voice.stop();
  }
  /** Listening ends and what was being said is kept. */
  function muteMic(r, how) {
    r.steps.say(stopMic(r), elapsed(r));
    r.mic = how;
    grown(r);
  }
  async function pressMic(r) {
    if (r.mic === null) return;
    if (r.mic === "on") return muteMic(r, "off");
    let status = "blocked";
    try {
      status = await microphone.status();
      if (status === "not-determined") {
        await microphone.ask();
        status = await microphone.status();
      } else if (status !== "granted") await microphone.openSettings();
    } catch (e) {
      log(`teach: ${e.message}`);
    }
    if (s !== r || !live()) return;
    r.mic = status === "granted" ? "on" : "blocked";
    if (r.mic === "on" && r.phase === "recording") startMic(r);
    push();
  }

  // --- starting ------------------------------------------------------------------------------------

  /** A line in the list of what was seen here: the app, never anything from inside a window. */
  const note = (r, text) => privacy.note({ agent: r.agentName, what: "saw", app: r.choice.surface.app ?? "", text, how: HOW });

  /** Why this computer can't record a task, in a few words, or null. */
  function notNow() {
    if (platform !== "darwin") return platform === "win32" ? "Not on Windows yet" : "Not on Linux yet";
    if (closing()) return "Bubble AI is closing";
    return eyes.available() ? null : "This version of Bubble AI can't record a task";
  }

  /** Where on the screen the bar goes: the top of what's recorded. */
  function areaOf({ surface, frame }) {
    if (surface.kind === "window" && frame) return screen.getDisplayMatching(frame).workArea;
    const display = screen.getAllDisplays().find((d) => String(d.id) === surface.id);
    return (display ?? screen.getPrimaryDisplay()).workArea;
  }

  async function start({ agentId, agentName, whose }, sender) {
    const why = notNow();
    if (why) return { why };
    if (sharing()) return { why: "Stop sharing your screen first" };
    if (s || choosing) return { why: "You're already showing a task" };
    const mine = ++turn;
    const here = () => mine === turn && !sender.isDestroyed?.();
    choosing = true;
    // from here on, before the picker: sharing the screen is refused while this is on (work.cjs)
    companion.setSignal({ recording: true });
    changed();
    try {
      const access = await eyes.status();
      if (!here()) return { cancelled: true };
      const missing = !access.accessibility ? "accessibility" : !access.screen && !wordsOnly() ? "screen" : null;
      if (missing) {
        askSettings(missing);
        return { needs: true };
      }
      const choice = await choose({ agentId, agentName, title: `Show ${agentName} a task`, action: "Start" });
      if (!here() || !usable(choice)) return { cancelled: true };
      const mic = await microphoneNow();
      if (!here()) return { cancelled: true };
      if (sharing()) return { why: "Stop sharing your screen first" };
      return await record({ agentId, agentName, whose, choice, mic });
    } catch (e) {
      log(`teach: ${e.message}`);
      // nothing half-made stays behind
      if (s) {
        const r = s;
        drop(r);
        if (r.hid) page.show();
      }
      return { why: "It couldn't start. Try again" };
    } finally {
      choosing = false;
      if (!s?.signs) companion.setSignal({ recording: false });
      changed();
    }
  }

  async function record({ agentId, agentName, whose, choice, mic }) {
    const at = now();
    const r = (s = {
      origin: origin(), whose, agentId, agentName, choice, mic, phase: "recording", turn: 0,
      steps: createSteps(), done: 0, since: at, base: 0, began: at,
      flushing: 0, stopped: null, offs: [],
      elsewhere: false, away: false, told: false, refused: "", words: "", noting: false, asking: false, why: "", hid: false, retried: false, signs: false,
    });
    r.shots = createShots({ take: () => picture(r), now, timers });
    r.shots.wordsOnly(wordsOnly());
    // Bubble AI's window goes away so the task can be done, and the signs come up before anything is recorded
    r.hid = !!page.window()?.isVisible?.();
    page.hide();
    bar.open(areaOf(choice));
    signs(r, true);
    subscribe(r);
    push();
    // asked for first (the helper takes it meanwhile), so even a quick first step has a picture from before it
    r.shots.start();
    const answer = await eyes.record(choice.surface);
    if (s !== r) return { cancelled: true };
    if (!answer.ok && r.phase === "recording") {
      drop(r);
      if (r.hid) page.show();
      return refused(answer);
    }
    note(r, "Started recording a task you're showing");
    if (r.phase === "recording") {
      void lookAround(r);
      push();
    }
    return { id: ++ids };
  }

  /** Why bubble-eyes wouldn't record it. */
  function refused({ code }) {
    if (code === "no-permission") {
      askSettings("accessibility");
      return { needs: true };
    }
    const why = { private: "That window is private", gone: "That window isn't open any more", locked: "This Mac is locked" }[code];
    return { why: why ?? "It couldn't start. Try again" };
  }

  // --- pausing, stopping and ending -----------------------------------------------------------------

  function pause() {
    const r = s;
    if (r?.phase !== "recording") return;
    r.turn++;
    r.done = elapsed(r);
    r.since = null;
    r.phase = "paused";
    const at = r.done, left = stopMic(r);
    r.shots.stop();
    brackets.pause(true);
    companion.setSignal({ recording: false });
    r.stopped = halt(r).then(() => {
      if (s !== r) return;
      r.steps.say(left, at);
      grown(r);
    });
    push();
    changed();
  }

  async function resume() {
    const r = s;
    if (r?.phase !== "paused") return;
    // one thing at a time watches this screen; sharing is refused while this is on, so this is only to be sure
    r.refused = sharing() ? "Stop sharing your screen first" : "";
    if (r.refused) return push();
    const mine = ++r.turn;
    r.phase = "recording";
    brackets.pause(false);
    companion.setSignal({ recording: true });
    push();
    changed();
    // the stretch before ends first, so its last step is counted from where it began
    await r.stopped;
    if (s !== r || r.turn !== mine) return;
    r.away = false;
    r.base = r.done;
    r.began = r.since = now();
    r.shots.start();
    const answer = await eyes.record(r.choice.surface);
    if (s !== r || r.turn !== mine) return;
    if (!answer.ok) return void end({ private: "Stopped when the window turned private", gone: STOPPED.closed, "no-permission": "Stopped when Accessibility was turned off" }[answer.code] ?? STOPPED.helper);
    void lookAround(r);
    push();
  }

  /** Recording stops now, for good. Resolves once the last step was told. */
  async function stopRecording(r) {
    const recording = r.phase === "recording";
    r.turn++;
    r.done = elapsed(r);
    r.since = null;
    r.phase = "stopping";
    const at = r.done, left = stopMic(r);
    r.noting = r.asking = false;
    bar.focus(false);
    r.shots.stop();
    signs(r, false);
    push();
    changed();
    if (recording) r.stopped = halt(r);
    await r.stopped;
    if (s === r) r.steps.say(left, at);
  }

  /** Let go of a recording: its bar, signs, microphone and everything it held. */
  function drop(r) {
    voice.stop();
    signs(r, false);
    for (const off of r.offs.splice(0)) off();
    r.shots.clear();
    r.steps.clear();
    s = null;
    bar.close();
    changed();
  }

  /** Nothing comes of it: thrown away, or there was nothing in it. */
  function over(r, why) {
    drop(r);
    if (r.hid) page.show();
    tell("teach:over", why ? { why } : {});
  }

  /** Done: the page takes it from the app's memory, once (teach:take). */
  function give(r) {
    // core takes no recording longer than a day
    const recording = r.steps.recording({ device: shown(device(), 120), durationMs: Math.min(r.done, 24 * 3_600_000) });
    const taught = { agentId: r.agentId, agentName: r.agentName, recording, images: wordsOnly() ? {} : r.steps.images() };
    waiting = [...waiting, { origin: r.origin, whose: r.whose, taught }].slice(-WAITING);
    drop(r);
    page.show();
    tell("teach:done");
  }

  /** Stop, and offer what there is. Nothing is ever carried on. */
  async function end(why) {
    const r = s;
    if (!live()) return;
    r.why = why;
    await stopRecording(r);
    if (s !== r) return;
    note(r, "Stopped recording the task you were showing");
    // their own Stop needs no explaining when there's nothing to offer
    if (!r.steps.count()) return over(r, why === STOPPED.asked ? undefined : why);
    r.phase = "offer";
    if (!bar.isOpen()) {
      r.retried = true;
      bar.open(areaOf(r.choice));
    }
    push();
    changed();
  }

  async function done(typed) {
    const r = s;
    if (r?.phase === "offer") return give(r);
    if (!live()) return;
    await stopRecording(r);
    if (s !== r) return;
    r.steps.note(typed, r.done);
    note(r, "Finished recording a task you showed");
    if (!r.steps.count()) return over(r, "Nothing was recorded");
    give(r);
  }

  function discard() {
    const r = s;
    if (!r) return;
    if (r.phase === "recording") void halt(r);
    note(r, r.steps.count() ? "Threw away a task you recorded" : "Stopped recording the task you were showing");
    over(r);
  }

  /** The bar went. It's opened once more for the offer; if it can't be shown then either, everything is let go. */
  function barLost() {
    const r = s;
    if (!r) return;
    if (live()) return void end(STOPPED.bar);
    if (r.phase !== "offer") return;
    if (r.retried) return over(r, STOPPED.bar);
    r.retried = true;
    bar.open(areaOf(r.choice));
    push();
  }

  /** macOS hid the app, and the bar with it: it comes back, or the recording pauses until it does. */
  function barHidden() {
    if (!s || !unhide()) return;
    timers.setTimeout(() => { if (s && !bar.isVisible()) pause(); }, BACK_MS);
  }

  /** Stop, however it came: their keys, the menu bar, the page, or this Mac going away. */
  function stop(why) {
    turn++;
    if (live()) void end(shown(why, 200) || STOPPED.asked);
  }

  // --- the bar's buttons -----------------------------------------------------------------------------

  function command(c) {
    const r = s;
    if (!r || r.phase === "stopping") return;
    if (c.type === "done") return void done(c.text);
    if (c.type === "use") {
      if (r.phase === "offer") give(r);
      return;
    }
    // a throw-away is only ever a second click, or the offer's own button
    if (c.type === "discard") {
      if (r.asking || r.phase === "offer") discard();
      return;
    }
    if (!live()) return;
    if (c.type === "pause") return pause();
    if (c.type === "resume") return void resume();
    if (c.type === "mic") return void pressMic(r);
    if (c.type === "mic-failed") {
      if (r.mic === "on") muteMic(r, "failed");
      return;
    }
    // the rest change what the bar shows under it
    if (c.type === "undo") r.steps.undo();
    else if (c.type === "important") r.steps.important();
    else if (c.type === "note-open") {
      r.noting = r.steps.count() > 0;
      r.asking = false;
    } else if (c.type === "note-close") r.noting = false;
    else if (c.type === "note" && r.noting) {
      r.steps.note(c.text, elapsed(r));
      r.noting = false;
    } else if (c.type === "close") {
      if (!r.steps.count()) return discard();
      r.asking = true;
      r.noting = false;
    } else if (c.type === "keep") r.asking = false;
    else return;
    bar.focus(r.noting || r.asking);
    grown(r);
  }

  // --- what's asked of it ------------------------------------------------------------------------------

  brackets.onLost(lost);
  // Words only, switched on halfway: the pictures kept go at once
  privacy.onChange((what) => {
    if (what === "seen") return;
    const only = wordsOnly();
    s?.shots.wordsOnly(only);
    if (!only) return;
    s?.steps.forget();
    for (const { taught } of waiting) taught.images = {};
  });

  ipcMain.handle("teach:status", (e) => {
    if (!page.fromMain(e)) return null;
    const why = notNow();
    return why ? { ok: false, why } : { ok: true };
  });
  ipcMain.handle("teach:start", (e, options) => {
    // someone has to be here: a real click or key in the very window that asks, and each one counts once
    if (!page.fromMain(e) || !clicked(e.sender)) return null;
    const agentId = plainId(options?.agentId);
    return agentId ? start({ agentId, agentName: shown(options.agentName, 40) || "your agent", whose: plainId(options.whose) }, e.sender) : null;
  });
  ipcMain.handle("teach:stop", (e) => { if (page.fromMain(e)) stop(); });
  ipcMain.handle("teach:take", (e, whose) => {
    if (!page.fromMain(e)) return null;
    // only for the server it was recorded for: another one's page never gets its pictures
    const now = origin();
    waiting = waiting.filter((w) => w.origin === now);
    // and only for whoever recorded it, in the same workspace: someone else signed in here never gets it, and it waits for them
    const theirs = (w) => w.whose === plainId(whose);
    const next = waiting.find(theirs);
    waiting = waiting.filter((w) => w !== next);
    const taught = next?.taught ?? null;
    if (waiting.some(theirs)) queueMicrotask(() => tell("teach:done"));
    return taught;
  });

  return {
    /** For the menu bar icon: a Stop that's there whatever the windows show. */
    menu: () => (live() ? [{ label: "Stop Recording", click: () => stop() }, { type: "separator" }] : []),
    stop,
    /** Something is being recorded, or chosen to be: nothing else may watch this Mac's screen then. */
    on: () => choosing || live() || s?.phase === "stopping",
    /** Once the app is up: a lock, sleep or another user ends it, and so does the recorded screen going. */
    ready() {
      for (const [event, why] of [["lock-screen", STOPPED.lock], ["suspend", STOPPED.sleep], ["user-did-resign-active", STOPPED.user]]) powerMonitor?.on?.(event, () => stop(why));
      screen.on("display-removed", (_e, display) => {
        if (s?.choice.surface.kind === "display" && String(display?.id) === s.choice.surface.id) lost("closed");
      });
    },
    /** They began or stopped pointing at something: the bar and the corners stay in sight above it, and nothing's heard. */
    pointing(on) {
      brackets.raise(on);
      bar.raise(on);
      if (pointed === on) return;
      const was = !!s && hears(s);
      pointed = on;
      if (s) heard(s, was);
    },
    /** The app is quitting, or goes to another server: everything goes. True when the main window had been put away for it. `why`: for the page. */
    quit(why) {
      turn++;
      waiting = [];
      const r = s;
      if (!r) return false;
      if (r.phase === "recording") void halt(r);
      if (live()) note(r, "Stopped recording the task you were showing");
      drop(r);
      tell("teach:over", why ? { why } : {});
      return r.hid;
    },
  };
}

module.exports = { createTeach, STOPPED };
