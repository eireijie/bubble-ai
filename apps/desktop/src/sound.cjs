// The Mac's own sound in a live session: what may be heard of it, and the words. bubble-sound (native/sound)
// takes the sound of the apps named here and bubble-listen (the ears of calls, listen.cjs) turns it into words,
// both on this Mac; only words are kept, a few minutes of them, in memory. Sound that was mixed can't be parted,
// so whenever an app stops being allowed both helpers are ended and begun again: nothing still on its way from
// the old list is ever heard, and the words under way go with it. Nothing that was heard is logged.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createListenBridge, MAX_CHUNK } = require("./listen.cjs");
const { candidates, allowed } = require("./sound-apps.cjs");
const { startHelper } = require("./sound-helper.cjs");
const { clean } = require("./work-plain.cjs");

/** Looked at again this often while on, besides whenever bubble-eyes says something changed. */
const CHECK_MS = 3000;
/** What's kept of what was said: this long, this many lines, this long each. */
const KEPT_MS = 5 * 60_000, LINES = 60, LINE = 500;
/** No sound for this long and the words' helper is given a second of silence, so a turn ends. */
const STILL_MS = 1200;
const SILENCE = 32_000;
/** bubble-sound not saying which windows there are this many times in a row, and it's over. */
const UNANSWERED = 3;
/** More than ten seconds of sound waiting to be heard, and what comes is dropped. */
const BEHIND = 320_000;

/** Why it turned itself off. `fix`: the System Settings pane that helps; `again`: a click may simply try again. */
const FAULTS = {
  permission: { why: "Turn on Screen Recording", fix: "screen" },
  old: { why: "Needs macOS 14" },
  stopped: { why: "Stopped from the menu bar", again: true },
  failed: { why: "Sharing sound stopped. Try again.", again: true },
};
const DEAF = { why: "Listening stopped. Try again.", again: true };

/** Where the helper is, or null when this build or computer has none. */
function soundPath({ platform = process.platform, resourcesPath = process.resourcesPath, packaged = false, exists = fs.existsSync } = {}) {
  if (platform !== "darwin") return null;
  const file = packaged && resourcesPath ? path.join(resourcesPath, "sound", "bubble-sound") : path.join(__dirname, "..", "build", "sound", "bubble-sound");
  return exists(file) ? file : null;
}

/** "French", for "fr-FR". */
function language(tag) {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(String(tag).split("-")[0]) || "This language's";
  } catch {
    return "This language's";
  }
}

const unique = (names) => [...new Set(names.filter(Boolean))];

/**
 * `release`: os.release(). `eyes`: bubble-eyes (what's on the screen, and what's private); `screen`: Electron's.
 * `onChange()`: something it did by itself changed what `isOn`, `why`, `note`, `hears` or `names` say.
 */
function createSound({ platform = process.platform, release = os.release(), helper = null, listenHelper = null, eyes = null, screen = null, log = () => {}, spawn, now = Date.now, onChange = () => {} }) {
  /** what's shared, while it's on */
  let surface = null;
  let paused = false;
  let fault = null;
  /** both helpers and what they're doing: a new one for every list that left someone out */
  let run = null;
  let lines = [];
  /** a few words on an app that isn't heard */
  let note = "";
  /** windows seen here as not private */
  const seen = new Set();
  let offs = [];
  let timer = null;
  /** the look under way, and the one asked for meanwhile */
  let looking = null, after = null;
  let unanswered = 0;

  /** Why this computer can't share sound at all, or null. */
  function cannot() {
    if (platform !== "darwin") return platform === "win32" ? "Not on Windows yet" : "Not on Linux yet";
    // Darwin 23 is macOS 14
    if (!(Number.parseInt(release, 10) >= 23)) return "Needs macOS 14";
    return helper && listenHelper && eyes?.available?.() ? null : "This version of Bubble AI can't share sound";
  }
  function why() {
    const no = cannot();
    return no ? { why: no } : fault;
  }

  // --- the two helpers ------------------------------------------------------------------------
  function open(apps = new Map()) {
    const r = (run = { apps, hearing: false, under: "", pending: 0, still: null, sound: null, listening: null, call: null });
    r.listening = createListenBridge({ pauses: false, helper: listenHelper, log, ...(spawn ? { spawn } : {}), send: (e) => { if (run === r) words(r, e); } });
    r.call = r.listening.start({});
    // it couldn't start, and has said so
    if (run !== r) return;
    r.sound = startHelper({
      helper, log, ...(spawn ? { spawn } : {}),
      onSound: (bytes) => { if (run === r) feed(r, bytes); },
      onHearing: (on) => {
        if (run !== r || r.hearing === on) return;
        r.hearing = on;
        onChange();
      },
      onFault: (code) => { if (run === r) giveUp(FAULTS[code] ?? FAULTS.failed); },
      onGone: () => { if (run === r) giveUp(FAULTS.failed); },
    });
    if (!r.sound) return giveUp(FAULTS.failed);
    if (apps.size) r.sound.apps([...apps.keys()]);
  }

  function close() {
    const r = run;
    run = null;
    if (!r) return;
    clearTimeout(r.still);
    r.sound?.end();
    r.listening.stop();
  }

  function pass(r, bytes) {
    for (let at = 0; at < bytes.length && r.pending < BEHIND; at += MAX_CHUNK) {
      const piece = bytes.subarray(at, at + MAX_CHUNK);
      r.pending += piece.length;
      void r.listening.audio(r.call.id, piece).then(() => (r.pending -= piece.length));
    }
  }
  function feed(r, bytes) {
    pass(r, bytes);
    clearTimeout(r.still);
    r.still = setTimeout(() => { if (run === r) pass(r, Buffer.alloc(SILENCE)); }, STILL_MS);
    r.still.unref?.();
  }

  function words(r, e) {
    if (e.type === "partial") r.under = String(e.text ?? "");
    else if (e.type === "final") {
      r.under = "";
      void keep(r, e.text);
    } else if (e.type === "needs-language") giveUp({ why: `${language(e.language)} speech isn't on this Mac` });
    else if (e.type === "error" && e.code === "unsupported-language") giveUp({ why: "No speech recognition in this Mac's language" });
    else if (e.type === "error") giveUp(e.code === "permission" ? { why: "Turn on Speech Recognition", fix: "speech" } : DEAF);
  }

  // --- what may be heard ----------------------------------------------------------------------
  /** `apps` may be heard now. Anyone left out ends both helpers: what was mixed can't be parted. */
  function settle(r, apps, said) {
    const dropped = [...r.apps].some(([pid, a]) => apps.get(pid)?.bundle !== a.bundle);
    const changed = dropped || apps.size !== r.apps.size;
    const noted = said !== note;
    note = said;
    if (dropped) {
      close();
      open(apps);
    } else {
      r.apps = apps;
      if (changed) r.sound.apps([...apps.keys()]);
    }
    if (changed || noted) onChange();
  }

  async function look() {
    const r = run;
    if (!r) return;
    const listing = await eyes.windows();
    if (run !== r) return;
    // nothing is heard until what's there can be told again
    if (!listing?.ok) return settle(r, new Map(), "");
    const bounds = surface.kind === "display" ? screen?.getAllDisplays?.().find((d) => String(d.id) === surface.id)?.bounds : null;
    const found = candidates({ surface, bounds, windows: listing.windows, before: r.apps });
    const answer = await r.sound.windows([...found.keys()]);
    if (run !== r) return;
    if (!answer) return ++unanswered >= UNANSWERED ? giveUp(FAULTS.failed) : settle(r, new Map(), "");
    unanswered = 0;
    const may = allowed({ windows: listing.windows, found, answer, seen });
    settle(r, may.apps, may.note);
  }

  /** A look that begins after this was called; those who ask while one is under way share the next. */
  function check() {
    if (looking) return (after ??= looking.then(() => { after = null; return check(); }));
    looking = look()
      .catch((e) => {
        log(`sound: ${e.message}`);
        if (run) settle(run, new Map(), "");
      })
      .finally(() => { looking = null; });
    return looking;
  }

  // --- the words ------------------------------------------------------------------------------
  /** The apps being heard: named, and macOS taking their sound. */
  const names = () => (run?.hearing ? unique([...run.apps.values()].map((a) => clean(a.name, 60))) : []);
  function prune() {
    lines = lines.filter((l) => now() - l.at <= KEPT_MS).slice(-LINES);
  }
  /** Oldest first, in whole seconds. */
  function kept() {
    prune();
    return lines.map((l) => ({ ago: Math.max(0, Math.round((now() - l.at) / 1000)), what: l.what }));
  }

  /** Kept only once a look that began after its last sound still allows everything it was heard from. */
  async function keep(r, text) {
    const what = clean(text, LINE);
    if (!what) return;
    const at = now();
    await check();
    // left out, stopped, paused or forgotten meanwhile: these words go with it
    if (run !== r) return;
    lines.push({ at, what, from: names() });
    prune();
  }

  // --- on and off -----------------------------------------------------------------------------
  /** Lets go of everything; what was said goes too. */
  function end() {
    close();
    surface = null;
    paused = false;
    lines = [];
    note = "";
    unanswered = 0;
    seen.clear();
    clearInterval(timer);
    for (const off of offs.splice(0)) off();
  }
  /** It can't go on: off, and why stays for the row. */
  function giveUp(reason) {
    end();
    fault = reason;
    onChange();
  }

  function begin() {
    open();
    if (!run) return;
    timer = setInterval(() => void check(), CHECK_MS);
    timer.unref?.();
    void check();
  }

  return {
    why,
    /** Begin hearing what goes with `shared` (a MacSurface with something in it). False when it can't. */
    on(shared, o = {}) {
      const no = why();
      if (no && !no.again) return false;
      end();
      fault = null;
      surface = shared;
      paused = !!o.paused;
      for (const event of ["window", "front", "gone", "restarted"]) offs.push(eyes.on(event, () => void check()));
      if (!paused) begin();
      return true;
    },
    /** Off, and whatever it last said about why is forgotten. */
    off() {
      end();
      fault = null;
    },
    /** Pause lets go of the sound and the words; carrying on takes it up again. */
    pause(on) {
      if (!surface || paused === !!on) return;
      paused = !!on;
      if (!paused) return begin();
      close();
      clearInterval(timer);
      lines = [];
      note = "";
      seen.clear();
    },
    isOn: () => !!surface,
    /** Whether any app's sound is being taken right now. */
    hears: () => !!names().length,
    /** The apps being heard, by name. */
    names,
    /** The apps what's kept came from, and those being heard. */
    from: () => unique([...lines.flatMap((l) => l.from), ...names()]),
    note: () => note,
    lines: kept,
    /** Looks first, then what's kept and the turn under way. */
    async heard() {
      const r = run;
      if (!r) return [];
      const under = clean(r.under, LINE);
      await check();
      const said = kept();
      if (under && run === r) said.push({ ago: 0, what: under });
      return said.slice(-LINES);
    },
    /** What was heard is dropped, the turn under way with it, and who was heard is worked out afresh. */
    forget() {
      lines = [];
      note = "";
      seen.clear();
      if (!run) return;
      close();
      open();
      if (run) void check();
    },
    check,
    /** The System Settings pane that would help, once; null when none would. */
    fix() {
      const pane = fault?.fix ?? null;
      if (pane) fault = null;
      return pane;
    },
  };
}

module.exports = { createSound, soundPath, CHECK_MS, KEPT_MS, LINES, LINE, STILL_MS };
