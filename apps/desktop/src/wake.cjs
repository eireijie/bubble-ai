// "Hey Bubble": when this Mac may wait for those words, and what comes of them. `bubble-listen --wake`
// (native/listen) opens the microphone and hears them itself, so no sound and no word of it comes here: it only
// says whether it listens, why it can't, and that the words were said. Off until its person turns it on, at this
// Mac; ended the moment the Mac locks or sleeps, someone else takes it, or a call or a recording begins.
const childProcess = require("node:child_process");
const os = require("node:os");

/** After waking, this long before it can wake again, and before it listens again when no call began (ms). */
const WOKE_GAP = 3000;
/** A helper that dies is started again after these (ms), then no more. */
const RESTART = [1000, 5000, 30_000];
/** One that listened this long before it died starts counting afresh (ms). */
const HEALTHY = 60_000;
/** One that said why it can't is tried again this often: their change in System Settings tells nobody (ms). */
const AGAIN = 30_000;
/** A helper's lines are short; more than this without a line break isn't one of them. */
const MAX_LINE = 4096;

/** What only its person can change: the words for the row, and the pane of System Settings (PANE in permissions.cjs). */
const NEEDS = {
  permission: { problem: "Turn on Speech Recognition", pane: "speech" },
  microphone: { problem: "Turn on the microphone", pane: "microphone" },
  "needs-language": { problem: "English speech isn't on this Mac", pane: "keyboard" },
  old: { problem: "Needs macOS 14", pane: null },
};
/** Why it isn't listening for now. */
const NOTES = {
  busy: "Another app is using the microphone",
  speaking: "Waiting while Bubble AI plays sound",
  playing: "Waiting while another app plays sound",
  "no-microphone": "No microphone to use",
};
const STOPPED = "Stopped. Turn it off and on again";

/** Why there's no "Hey Bubble" on this computer at all, or null when there is. macOS 14 is Darwin 23. */
function missing({ platform, release, helper }) {
  if (platform === "win32") return "Not on Windows yet";
  if (platform === "linux") return "Not on Linux yet";
  if (platform !== "darwin" || !(Number.parseInt(release, 10) >= 23)) return "Needs macOS 14";
  return helper ? null : "Not in this copy of Bubble AI";
}

/**
 * `own`: how the bundle ids of Bubble AI's apps begin, so the helper doesn't listen to our own voice.
 * `companion` shows the sign while it listens and says when there's a call or a recording. `onWoke`: the words
 * were said. `anyone()`: there's an agent here to call at all; `check()` says that may have changed. `ready()` once the app is (powerMonitor isn't there before); `stop()` as it quits or is being removed, after which `ready()` may come again.
 * @param {{
 *   platform?: string,
 *   release?: string,
 *   helper: string | null,
 *   own?: string[],
 *   config: Record<string, any>,
 *   save: () => void,
 *   microphone: { status: () => string, ask: () => Promise<unknown> },
 *   openPane: (name: string) => unknown,
 *   companion: { signal: () => any, setSignal: (part: object) => void, onChange: (fn: () => void) => unknown },
 *   powerMonitor: { on: (event: string, fn: () => void) => unknown, getSystemIdleState: (seconds: number) => string },
 *   onWoke: () => void,
 *   anyone?: () => boolean,
 *   spawn?: typeof childProcess.spawn,
 *   log?: (line: string) => void,
 *   now?: () => number,
 * }} d
 */
function createWake({ platform = process.platform, release = os.release(), helper, own = [], config, save, microphone, openPane, companion, powerMonitor, onWoke, anyone = () => true, spawn = childProcess.spawn, log = () => {}, now = Date.now }) {
  const never = missing({ platform, release, helper });
  const args = () => ["--wake", ...own.flatMap((prefix) => ["--own", prefix]), ...(overSound() ? [] : ["--pause-for-sound"])];
  const listeners = new Set();
  /** the app is ready and not quitting */
  let running = false;
  /** powerMonitor is listened to: once, however often the app is ready again */
  let watching = false;
  let locked = false;
  let asleep = false;
  let away = false;
  /** the helper that counts: `listening`, `why` not, when it was `ready`, whether it `said` why it can't go on */
  let current = null;
  /** waiting to start the next one */
  let timer = null;
  let deaths = 0;
  /** a key of NEEDS, or "stopped" */
  let problem = null;
  let wokeAt = -Infinity;
  /** counts switches off, so a yes that's still waiting on macOS doesn't turn it back on */
  let offs = 0;
  let last = "";

  const on = () => config.heyBubble === true;
  /** also while other apps play sound: yes, until its person says otherwise */
  const overSound = () => config.heyBubbleOverSound !== false;
  const allowed = () => {
    if (!running || never || !on() || locked || asleep || away || !anyone()) return false;
    const signal = companion.signal();
    return !signal.call && !signal.recording;
  };

  /** For the settings row. `note` is for what will pass; `fix` when a click leads to the right System Settings pane. */
  function state() {
    if (never) return { on: false, can: false, listening: false, overSound: overSound(), problem: never, note: null, fix: false };
    const stuck = on() ? problem : null;
    return {
      on: on(),
      can: true,
      listening: !!current?.listening,
      overSound: overSound(),
      problem: stuck === "stopped" ? STOPPED : (NEEDS[stuck]?.problem ?? null),
      note: on() && !stuck && current?.why ? NOTES[current.why] : null,
      fix: !!NEEDS[stuck]?.pane,
    };
  }

  /** Tells the bubble and the settings page how it stands now; the page only of a real change. */
  function changed() {
    companion.setSignal({ listening: !!current?.listening });
    const next = JSON.stringify(state());
    if (next === last) return;
    last = next;
    for (const fn of listeners) fn();
  }

  function later(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (allowed() && !current) launch();
    }, ms);
    timer.unref?.();
  }

  /** Ends a helper: closing its stdin is enough; one that hangs anyway is not left behind. */
  function end(helperProcess) {
    const child = helperProcess?.child;
    if (!child) return;
    try { child.stdin.end(); } catch {}
    const hangs = setTimeout(() => child.kill("SIGKILL"), 2000);
    hangs.unref?.();
    child.once("exit", () => clearTimeout(hangs));
  }

  /** Lets the helper go at once; nothing it says after this counts. */
  function drop() {
    const gone = current;
    current = null;
    end(gone);
  }

  /** Starts or ends the helper, as things stand. */
  function look() {
    if (!allowed()) {
      clearTimeout(timer);
      timer = null;
      drop();
    } else if (!current && !timer && problem !== "stopped" && problem !== "old") launch();
    changed();
  }

  function launch() {
    const helperProcess = (current = { child: null, listening: false, why: null, readyAt: null, said: false });
    try {
      helperProcess.child = spawn(helper, args(), { stdio: ["pipe", "pipe", "ignore"] });
    } catch {
      log("wake: the helper couldn't be started");
      return died(helperProcess);
    }
    const child = helperProcess.child;
    let buffered = "";
    child.stdout.setEncoding?.("utf8");
    child.stdout.on("data", (data) => {
      buffered += data;
      for (let at; (at = buffered.indexOf("\n")) >= 0; ) {
        const line = buffered.slice(0, at);
        buffered = buffered.slice(at + 1);
        heard(helperProcess, line);
      }
      if (buffered.length > MAX_LINE) buffered = "";
    });
    // writing to or ending a helper that just exited is reported by its exit, not here
    child.stdin.on("error", () => {});
    child.on("error", () => died(helperProcess));
    child.on("exit", (code, signal) => {
      // one we ended, or that woke us, is no news
      if (current === helperProcess) log(`wake: the helper exited (${signal ?? code})`);
      died(helperProcess);
    });
  }

  /** One line from a helper. Only these events mean anything, and no text of theirs is kept, passed on or logged. */
  function heard(helperProcess, line) {
    if (current !== helperProcess) return;
    let event;
    try { event = JSON.parse(line); } catch { return; }
    switch (event?.type) {
      case "ready":
        helperProcess.readyAt = now();
        problem = null;
        break;
      case "listening":
        if (typeof event.on !== "boolean") return;
        helperProcess.listening = event.on;
        helperProcess.why = !event.on && Object.hasOwn(NOTES, event.why) ? event.why : null;
        break;
      case "needs-language":
        return cannot(helperProcess, "needs-language");
      case "error":
        // any other code is a helper that's about to die: its exit is what counts
        if (event.code === "permission" || event.code === "microphone" || event.code === "old") return cannot(helperProcess, event.code);
        return;
      case "woke":
        return woke();
      default:
        return;
    }
    changed();
  }

  /** It said why it can't go on. */
  function cannot(helperProcess, why) {
    helperProcess.said = true;
    helperProcess.listening = false;
    helperProcess.why = null;
    problem = why;
    log(`wake: ${why}`);
    changed();
  }

  function woke() {
    if (!allowed()) return;
    // it has let go of the microphone and is leaving; listening begins again once a call had time to
    drop();
    later(WOKE_GAP);
    changed();
    if (now() - wokeAt < WOKE_GAP) return;
    wokeAt = now();
    onWoke();
  }

  function died(helperProcess) {
    // "error" and "exit" can both fire for one helper; one that was let go is ignored
    if (current !== helperProcess) return;
    current = null;
    if (helperProcess.said) {
      if (NEEDS[problem]?.pane) later(AGAIN);
    } else {
      if (helperProcess.readyAt !== null && now() - helperProcess.readyAt >= HEALTHY) deaths = 0;
      if (deaths < RESTART.length) later(RESTART[deaths++]);
      else problem = "stopped";
    }
    changed();
  }

  /** Whatever went wrong before is forgotten: a new turn of the switch starts over. */
  function afresh() {
    clearTimeout(timer);
    timer = null;
    deaths = 0;
    problem = null;
    drop();
  }

  companion.onChange(() => {
    if (running) look();
  });

  return {
    state,
    /** Only after the app's own question got a yes. Asks macOS for the microphone when it hasn't been asked. */
    async turnOn() {
      if (never) return;
      const before = offs;
      try {
        if (microphone.status() === "not-determined") await microphone.ask();
      } catch {
        // no answer is the helper's to report
      }
      if (offs !== before) return;
      config.heyBubble = true;
      save();
      afresh();
      look();
    },
    turnOff() {
      offs++;
      config.heyBubble = false;
      save();
      afresh();
      changed();
    },
    /** Whether to listen while other apps play sound too. The helper is told as it starts, so a new one begins. */
    setOverSound(value) {
      if (value === overSound()) return;
      config.heyBubbleOverSound = value;
      save();
      if (current && !current.said) drop();
      look();
    },
    /** Opens the System Settings pane that puts the problem right. */
    fix() {
      const pane = on() ? NEEDS[problem]?.pane : null;
      if (pane) openPane(pane);
    },
    ready() {
      if (running) return;
      running = true;
      locked = powerMonitor.getSystemIdleState(1) === "locked";
      if (watching) return look();
      watching = true;
      const set = (change) => () => {
        change();
        look();
      };
      powerMonitor.on("lock-screen", set(() => (locked = true)));
      powerMonitor.on("unlock-screen", set(() => (locked = false)));
      // a Mac that wakes may still be locked: only unlocking says it isn't
      powerMonitor.on("suspend", set(() => (asleep = true)));
      powerMonitor.on("resume", set(() => (asleep = false)));
      powerMonitor.on("user-did-resign-active", set(() => (away = true)));
      powerMonitor.on("user-did-become-active", set(() => (away = false)));
      look();
    },
    /** Someone signed in or out, or it's another server. */
    check() {
      if (running) look();
    },
    /** The app is quitting, or being removed. */
    stop() {
      running = false;
      clearTimeout(timer);
      timer = null;
      drop();
      changed();
    },
    /** Hear that the settings row changed; returns how to stop. */
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

module.exports = { createWake };
