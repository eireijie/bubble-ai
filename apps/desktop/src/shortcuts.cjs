// The keys that work everywhere on this computer: Point and Chat, Open chat, Live session and Stop. It
// says plainly when a set of them can't be had, and takes new ones only from real key presses in the
// app's own window, never from words a page sends.
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { shown } = require("./final-step.cjs");

const NAMES = ["point", "chat", "live", "stop"];
const TITLES = { point: "Point and Chat", chat: "Open chat", live: "Live session", stop: "Stop" };
/** As its row in Settings calls it, for the question about its keys. */
const rowTitle = (name, platform) => (name === "stop" ? (platform === "darwin" ? "Stop sharing and pointing" : "Stop pointing") : TITLES[name]);
/** Stop is had first: whatever else shares its keys gives way to it. */
const PRIORITY = ["stop", "point", "chat", "live"];
const RECORD_MS = 15_000;
/** check() looks again at most this often. */
const CHECK_MS = 3000;

/** In the order macOS writes them. */
const MODIFIERS = ["Control", "Alt", "Shift", "Command", "Super"];
const WRITTEN = new Map(Object.entries({ control: "Control", ctrl: "Control", alt: "Alt", option: "Alt", shift: "Shift", command: "Command", cmd: "Command", super: "Super", meta: "Super" }));
/** Keys macOS writes as a sign too. */
const MAC_KEYS = { Backspace: "⌫", Delete: "⌦", Return: "↩", Tab: "⇥", Left: "←", Right: "→", Up: "↑", Down: "↓" };
const SYMBOLS = { Control: "⌃", Alt: "⌥", Shift: "⇧", Command: "⌘" };
/** Carbon's modifier bits, for the probe. */
const CARBON = { Command: 256, Shift: 512, Alt: 2048, Control: 4096 };

// every key a shortcut can have, by Electron's name, with macOS's number for it (the US layout's, as Electron uses)
const MAC_CODES = {
  A: 0, S: 1, D: 2, F: 3, H: 4, G: 5, Z: 6, X: 7, C: 8, V: 9, B: 11, Q: 12, W: 13, E: 14, R: 15, Y: 16, T: 17,
  1: 18, 2: 19, 3: 20, 4: 21, 6: 22, 5: 23, "=": 24, 9: 25, 7: 26, "-": 27, 8: 28, 0: 29, "]": 30, O: 31, U: 32, "[": 33, I: 34, P: 35,
  Return: 36, L: 37, J: 38, "'": 39, K: 40, ";": 41, "\\": 42, ",": 43, "/": 44, N: 45, M: 46, ".": 47, Tab: 48, Space: 49, "`": 50, Backspace: 51,
  F17: 64, F18: 79, F19: 80, F20: 90, F5: 96, F6: 97, F7: 98, F3: 99, F8: 100, F9: 101, F11: 103, F13: 105, F16: 106, F14: 107, F10: 109, F12: 111, F15: 113,
  Insert: 114, Home: 115, PageUp: 116, Delete: 117, F4: 118, End: 119, F2: 120, PageDown: 121, F1: 122, Left: 123, Right: 124, Down: 125, Up: 126,
};
const KEY_NAMES = new Map([...Object.keys(MAC_CODES), "F21", "F22", "F23", "F24"].map((k) => [k.toLowerCase(), k]).concat([["enter", "Return"]]));
/** `input.code` (the physical key, so ⌥ doesn't change it) to Electron's name, beyond letters, digits and F keys. */
const CODE_KEYS = {
  Period: ".", Comma: ",", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Semicolon: ";", Quote: "'", Slash: "/", Backquote: "`",
  Space: "Space", Enter: "Return", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Insert: "Insert", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
};
const MODIFIER_CODE = /^((Shift|Control|Alt|Meta|OS)(Left|Right)|CapsLock|NumLock|ScrollLock|Fn|FnLock|AltGraph)$/;

// copy, paste, cut, undo, redo, select all, save, quit, close, new, find, print, minimize, hide, switching apps
const EVERY_APP = {
  mac: ["Command+C", "Command+V", "Command+X", "Command+Z", "Shift+Command+Z", "Command+A", "Command+S", "Command+Q", "Command+W", "Command+N", "Command+F", "Command+P", "Command+M", "Command+H", "Command+Tab", "Shift+Command+Tab"],
  other: ["Control+C", "Control+V", "Control+X", "Control+Z", "Control+Y", "Control+Shift+Z", "Control+A", "Control+S", "Control+Q", "Control+W", "Control+N", "Control+F", "Control+P", "Alt+F4", "Alt+Tab", "Alt+Shift+Tab", "Control+Alt+Tab"],
};

// macOS only. Electron's register() answers true for keys another app holds (even ⌘Space), so Carbon is
// asked: registering them exclusively answers -9878 when another app holds them exclusively, and
// CopySymbolicHotKeys lists macOS's own. Ours aren't exclusive, so they don't count against us. An app
// that takes keys without the exclusive option can't be found out. Takes "code:modifiers" for each set of
// keys and prints "app", "system" or "" (free) for each. The process ends at once, letting go of them all.
const PROBE = `
ObjC.import("Carbon"); ObjC.import("stdlib");
function run(argv) {
  ObjC.bindFunction("malloc", ["void *", ["unsigned long"]]);
  ObjC.bindFunction("GetApplicationEventTarget", ["void *", []]);
  ObjC.bindFunction("RegisterEventHotKey", ["int", ["unsigned int", "unsigned int", "unsigned long long", "void *", "unsigned int", "void *"]]);
  ObjC.bindFunction("CopySymbolicHotKeys", ["int", ["id *"]]);
  const list = Ref();
  const system = ($.CopySymbolicHotKeys(list) === 0 ? ObjC.deepUnwrap(list[0]) : []).filter((k) => k.kHISymbolicHotKeyEnabled);
  // where the new hot key's handle goes (Ref() is refused with paramErr, which would read as free)
  const handle = $.malloc(16);
  return JSON.stringify(argv.map((arg, i) => {
    const [code, mods] = arg.split(":").map(Number);
    if (system.some((k) => k.kHISymbolicHotKeyCode === code && (k.kHISymbolicHotKeyModifiers & 0x1b00) === mods)) return "system";
    return $.RegisterEventHotKey(code, mods, i + 1, $.GetApplicationEventTarget(), 1, handle) === -9878 ? "app" : "";
  }));
}`;

const run = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: 3000 }, (err, out) => resolve(err ? "" : String(out)));
  });

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

function modifier(word, mac) {
  if (word === "commandorcontrol" || word === "cmdorctrl") return mac ? "Command" : "Control";
  const known = WRITTEN.get(word);
  if (mac) return known === "Super" ? "Command" : known;
  return known === "Command" ? undefined : known;
}

/** One way of writing each set of keys ("cmd+shift+space" → "Shift+Command+Space"); null when it isn't one. */
function canon(accelerator, mac) {
  if (typeof accelerator !== "string") return null;
  const parts = accelerator.split("+");
  const key = KEY_NAMES.get(parts.pop().toLowerCase());
  const mods = parts.map((m) => modifier(m.toLowerCase(), mac));
  if (!key || !mods.every(Boolean)) return null;
  return [...MODIFIERS.filter((m) => mods.includes(m)), key].join("+");
}

/** Why these keys can never be one of ours, whoever holds them now; null when they can. */
function unusable(accelerator, platform) {
  const mac = platform === "darwin";
  const mods = accelerator.split("+");
  const key = mods.pop();
  if (EVERY_APP[mac ? "mac" : "other"].includes(accelerator)) return "Every app uses these keys";
  if (!mods.some((m) => m !== "Shift") && !/^F\d+$/.test(key)) return mac ? "Add ⌥, ⌃ or ⌘" : "Add Ctrl or Alt";
  if (platform === "win32" && mods.includes("Super")) return "Windows uses these keys";
  return null;
}

/** As people read them: "⌥⇧Space" on a Mac, "Ctrl+Alt+." elsewhere. */
function words(accelerator, platform) {
  const mods = accelerator.split("+");
  const key = mods.pop();
  if (platform === "darwin") return mods.map((m) => SYMBOLS[m]).join("") + (MAC_KEYS[key] ?? key);
  const win = mods.includes("Super") ? [platform === "win32" ? "Win" : "Super"] : [];
  return [...win, ...mods.filter((m) => m !== "Super").map((m) => (m === "Control" ? "Ctrl" : m)), key].join("+");
}

function keyFromCode(code) {
  const m = /^(?:Key([A-Z])|Digit(\d)|(F(?:[1-9]|1\d|2[0-4])))$/.exec(code);
  if (m) return m[1] ?? m[2] ?? m[3];
  return Object.hasOwn(CODE_KEYS, code) ? CODE_KEYS[code] : null;
}

/** "code:modifiers", as the probe takes them. */
function probeArg(accelerator) {
  const mods = accelerator.split("+");
  const key = mods.pop();
  return `${MAC_CODES[key]}:${mods.reduce((bits, m) => bits | CARBON[m], 0)}`;
}

/**
 * `claims` = { file, name }: a small file Bubble AI and Bubble Beta share, saying which keys each holds.
 * Neither takes keys exclusively, so without it both would answer to the same ones. Stop is the one set
 * of keys never given up to the other: stopping both is right. `names`: the ones that do something on this
 * computer; the rest aren't there at all. `exec(file, args)` resolves to what the
 * program printed ("" when it couldn't run). `release()` is for quitting.
 */
function createShortcuts({ globalShortcut, platform = process.platform, config, save, log = () => {}, claims, names = NAMES, exec = run, now = Date.now }) {
  const mac = platform === "darwin";
  // the usual keys, then what's taken instead when another app has them, so there are some that work from the
  // first start. Stop has only its own: keys nobody was told of are no way to stop.
  // Windows and Linux have none until their person sets some: Alt+Space opens a window's own menu there, and
  // Ctrl+Alt is AltGr on many keyboards, so Ctrl+Alt+. can be a character being typed
  const defaults = mac
    ? { point: ["Alt+Space", "Control+Alt+Space", "Alt+Shift+P"], chat: ["Alt+Shift+Space", "Control+Alt+Shift+Space"], live: [], stop: ["Alt+Command+."] }
    : { point: [], chat: [], live: [], stop: [] };
  /** Stop always has keys on a Mac, where a screen can be shared; the rest can go without. */
  const clearable = (name) => name !== "stop" || !mac;
  const actions = new Map(NAMES.map((name) => [name, new Set()]));
  const watchers = new Set();
  /** what's registered now: accelerator → name */
  const held = new Map();
  /** what macOS said of keys: "app", "system" or "" */
  const found = new Map();
  /** why a name's keys don't work, why the last new ones were refused, and why it hasn't the usual ones */
  const broken = {};
  const refused = {};
  const notes = {};
  let recorder = null;
  let started = false;
  let released = false;
  let checkedAt = -Infinity;
  let checking = Promise.resolve();
  let told = "";

  const stored = () => (config.shortcuts && typeof config.shortcuts === "object" && !Array.isArray(config.shortcuts) ? config.shortcuts : {});
  /** What its person set for a name (null: none); undefined when they didn't, or it can't be understood. */
  function own(name) {
    const set = stored()[name];
    if (set === null && clearable(name)) return null;
    const keys = canon(set, mac);
    return keys && !unusable(keys, platform) ? keys : undefined;
  }
  /** The default a name has: the one it settled on before (another app had the usual one then), else the usual one. */
  const settled = (name) => (defaults[name].includes(config.shortcutDefaults?.[name]) ? config.shortcutDefaults[name] : (defaults[name][0] ?? null));
  /** The keys a name has, or is meant to have. */
  const chosen = (name) => (own(name) === undefined ? settled(name) : own(name));
  /** Those, and for a default what to try after it, in order. Never keys a person gave another name. */
  function options(name) {
    if (own(name) !== undefined) return own(name) ? [own(name)] : [];
    const all = [...new Set([settled(name), ...defaults[name]])].filter(Boolean);
    return name === "stop" ? all : all.filter((a) => !NAMES.some((n) => n !== name && own(n) === a));
  }
  const keys = (name) => {
    const a = chosen(name);
    return a && held.get(a) === name ? a : null;
  };
  const recording = () => recorder?.name ?? null;
  const list = () =>
    names.map((name) => {
      const a = chosen(name);
      return { name, keys: a && words(a, platform), problem: refused[name] ?? broken[name] ?? null, note: notes[name] ?? null, clearable: clearable(name) };
    });
  function notify() {
    const next = JSON.stringify([list(), recording()]);
    if (next === told) return;
    told = next;
    for (const fn of watchers) fn();
  }

  // --- the file the two Bubbles share -------------------------------------------------------------
  /** Keys the other Bubble holds. A claim of a process that's gone, or of this app's own earlier run, counts for nothing. */
  function others() {
    const taken = new Map();
    try {
      for (const [accelerator, c] of Object.entries(JSON.parse(fs.readFileSync(claims.file, "utf8"))))
        if (Number.isInteger(c?.pid) && c.pid > 0 && c.pid !== process.pid && c.name !== claims.name && alive(c.pid)) taken.set(accelerator, c);
    } catch {}
    return taken;
  }
  const written = () => {
    try {
      return fs.readFileSync(claims.file, "utf8");
    } catch {
      return null;
    }
  };
  function claim(mine) {
    try {
      const all = Object.fromEntries(others());
      for (const accelerator of mine) all[accelerator] = { pid: process.pid, name: claims.name };
      // nobody holds any: nothing is left behind
      if (!Object.keys(all).length) return fs.rmSync(claims.file, { force: true });
      if (JSON.stringify(all) === written()) return;
      fs.mkdirSync(path.dirname(claims.file), { recursive: true });
      const draft = `${claims.file}.${process.pid}`;
      fs.writeFileSync(draft, JSON.stringify(all), { mode: 0o600 });
      fs.renameSync(draft, claims.file);
    } catch (e) {
      log(`shortcuts: ${e.message}`);
    }
  }

  // --- registering --------------------------------------------------------------------------------
  function press(name) {
    const failed = (e) => log(`shortcuts: ${TITLES[name]}: ${e?.message ?? e}`);
    for (const fn of actions.get(name)) {
      try {
        Promise.resolve(fn()).catch(failed);
      } catch (e) {
        failed(e);
      }
    }
  }
  function register(name, accelerator) {
    try {
      return globalShortcut.register(accelerator, () => press(name));
    } catch (e) {
      log(`shortcuts: ${e.message}`);
      return false;
    }
  }
  function unregister(accelerator) {
    held.delete(accelerator);
    try {
      globalShortcut.unregister(accelerator);
    } catch (e) {
      log(`shortcuts: ${e.message}`);
    }
  }
  /** Who has these keys, in a word or two, or null when nobody else does. */
  function holder(name, accelerator, taken) {
    const other = name === "stop" ? null : taken.get(accelerator);
    if (other) return shown(other.name, 40) || "Bubble AI";
    if (found.get(accelerator) === "system") return "macOS";
    return found.get(accelerator) === "app" ? "another app" : null;
  }
  const uses = (who) => `${who === "another app" ? "Another app" : who} uses these keys`;

  /** Give each name keys that work: its own, or the first of its defaults nobody else has. */
  function apply() {
    if (released) return;
    if (!started) return notify();
    // New keys are being waited for: ours are let go so they can be pressed, and stay claimed. Never Stop's,
    // not even for new ones of its own: a page can ask for this, over and over, and must not leave the person without it.
    if (recorder) {
      for (const [a, name] of [...held]) if (name !== "stop") unregister(a);
      return notify();
    }
    const taken = others();
    const now = new Map();
    const picks = {};
    for (const name of PRIORITY.filter((n) => names.includes(n))) {
      const first = options(name)[0];
      let why = null;
      const got = options(name).find((a) => {
        const who = now.has(a) ? TITLES[now.get(a)] : (holder(name, a, taken) ?? (take(name, a) ? null : "another app"));
        if (who && a === first) why = who;
        return !who;
      });
      if (got) now.set(got, name);
      if (why && !got && uses(why) !== broken[name]) log(`shortcuts: ${TITLES[name]}: ${uses(why)}`);
      broken[name] = why && !got ? uses(why) : null;
      if (own(name) === undefined && got && got !== defaults[name][0]) picks[name] = got;
      // a default that isn't the usual one says who has that; once nobody does, it stays as it is and says nothing
      const other = picks[name] && holder(name, defaults[name][0], taken);
      notes[name] = other ? `${words(defaults[name][0], platform)} is used by ${other}` : null;
    }
    for (const [a, name] of [...held]) if (now.get(a) !== name) unregister(a);
    settle(picks);
    claim(held.keys());
    notify();
  }
  /** Have these keys for this name, if they can be had. */
  function take(name, accelerator) {
    if (held.get(accelerator) === name) return true;
    if (held.has(accelerator)) unregister(accelerator);
    if (register(name, accelerator)) return !!held.set(accelerator, name);
    // Windows and Linux say so only now
    found.set(accelerator, "app");
    return false;
  }
  /** Keep the defaults settled on, so they don't change back by themselves when the usual ones are free again. */
  function settle(picks) {
    const kept = {};
    for (const name of NAMES) {
      const pick = own(name) === undefined && !broken[name] ? picks[name] : config.shortcutDefaults?.[name];
      if (pick && defaults[name].includes(pick)) kept[name] = pick;
    }
    if (JSON.stringify(kept) === JSON.stringify(config.shortcutDefaults ?? {})) return;
    config.shortcutDefaults = kept;
    save();
  }
  /** Ask macOS about these keys before registering them (elsewhere, registering says enough). */
  async function look(accelerators) {
    // elsewhere it's only known by trying: what was refused before may be free now
    if (!mac) for (const a of accelerators) found.delete(a);
    // each set of keys once: the probe would report its own second try of them as another app's
    const ask = mac ? [...new Set(accelerators)].filter((a) => MAC_CODES[a.split("+").pop()] !== undefined) : [];
    if (!ask.length) return;
    let answers = null;
    try {
      answers = JSON.parse(await exec("osascript", ["-l", "JavaScript", "-e", PROBE, ...ask.map(probeArg)]));
    } catch {}
    // when it can't run, nothing is known and they're registered anyway
    ask.forEach((a, i) => (Array.isArray(answers) ? found.set(a, answers[i]) : found.delete(a)));
  }

  async function ready() {
    await look(names.flatMap(everyOption));
    started = true;
    apply();
  }
  /** Every set of keys a name could have, and the usual ones, to say who has them. */
  const everyOption = (name) => [...options(name), ...(own(name) === undefined ? defaults[name] : [])];
  /**
   * Look again at keys that don't work, and take them if they're free now. That starts a program on a Mac, so
   * not when they all do; `notes` (Settings is open): also when only who has the usual ones may be out of date.
   */
  function check({ notes: alsoNotes = false } = {}) {
    if (!started || recorder || now() - checkedAt < CHECK_MS || !names.some((n) => broken[n] || (alsoNotes && notes[n]))) return checking;
    checkedAt = now();
    checking = look(names.flatMap(everyOption).filter((a) => !held.has(a))).then(apply);
    return checking;
  }

  // --- new keys -----------------------------------------------------------------------------------
  function store(name, value) {
    const all = { ...stored() };
    if (value === undefined) delete all[name];
    else all[name] = value;
    config.shortcuts = all;
    save();
  }
  /** Stop waiting, and register everything again. */
  function finish(r = recorder) {
    if (!r || recorder !== r) return;
    r.unlisten();
    recorder = null;
    apply();
  }
  /**
   * Set the keys just pressed once their person says so, or keep the old ones (and say why in the row until the
   * next try). A page can have the app wait for keys and catch what's being typed, so what was pressed is said
   * back to them, with what it would do, and nothing has these keys before the yes.
   */
  async function choose(r, accelerator) {
    const ours = NAMES.find((n) => n !== r.name && chosen(n) === accelerator);
    let problem = unusable(accelerator, platform) ?? (ours ? `${TITLES[ours]} uses these keys` : null);
    if (!problem) {
      await look([accelerator]);
      if (recorder !== r) return; // cancelled, or begun again, meanwhile
      const who = holder(r.name, accelerator, others());
      problem = who && uses(who);
    }
    if (problem) {
      refused[r.name] = problem;
      return finish(r);
    }
    const same = accelerator === chosen(r.name);
    finish(r);
    if (same || (await r.ask(words(accelerator, platform), rowTitle(r.name, platform))) !== true || released) return;
    finish(); // a page may have begun waiting for more meanwhile: their yes comes first
    const before = stored()[r.name];
    // set first, so the one save has both: a restart must not lose it
    if (r.name === "live") config.liveKeysNew = true;
    store(r.name, accelerator);
    apply();
    // Windows and Linux only say keys are taken when they're registered: back to the old ones then
    if (started && !released && held.get(accelerator) !== r.name) {
      refused[r.name] = broken[r.name];
      store(r.name, before);
      apply();
    }
  }
  function pressed(r, event, input) {
    if (recorder !== r) return;
    event.preventDefault();
    if (input.type !== "keyDown" || input.isAutoRepeat || MODIFIER_CODE.test(input.code)) return;
    const mods = [input.control && "Control", input.alt && "Alt", input.shift && "Shift", input.meta && (mac ? "Command" : "Super")].filter(Boolean);
    if (!mods.length && input.code === "Escape") return finish(r);
    if (!mods.length && (input.code === "Backspace" || input.code === "Delete")) {
      if (!clearable(r.name)) return;
      store(r.name, null);
      return finish(r);
    }
    const key = keyFromCode(input.code);
    if (!key) return;
    r.unlisten(); // these are the keys: nothing else is listened for
    void choose(r, [...mods, key].join("+"));
  }
  /**
   * Wait for the next keys pressed in that window's page, and set them. The app listens itself, so a page
   * can't make keys up. It gives up after 15 s, or when the page goes or loses focus. `ask(keys, name)` is the
   * app's own question about them; with nobody to ask, nothing is waited for.
   */
  function record(name, contents, ask) {
    if (!names.includes(name) || typeof ask !== "function" || !contents || contents.isDestroyed?.()) return;
    finish();
    delete refused[name];
    const r = (recorder = { name, ask, unlisten: () => {} });
    const gone = () => finish(r);
    const heard = [
      ["before-input-event", (event, input) => pressed(r, event, input)],
      ["blur", gone],
      ["destroyed", gone],
      ["render-process-gone", gone],
      ["did-start-navigation", (d) => d.isMainFrame && !d.isSameDocument && gone()],
    ];
    for (const [event, fn] of heard) contents.on(event, fn);
    const timer = setTimeout(gone, RECORD_MS);
    r.unlisten = () => {
      clearTimeout(timer);
      for (const [event, fn] of heard) contents.removeListener(event, fn);
    };
    apply();
  }

  function release() {
    released = true;
    finish();
    for (const a of [...held.keys()]) unregister(a);
    claim([]);
  }

  return {
    ready,
    /** Add an action for a name's keys; returns how to remove it. Every one runs, whatever the others do. */
    on(name, fn) {
      actions.get(name).add(fn);
      return () => actions.get(name).delete(fn);
    },
    list,
    keys,
    check,
    record,
    cancelRecording: () => finish(),
    recording,
    /** Live session's keys were changed and no screen was picked since: the next press opens the picker (work.cjs). */
    liveKeysNew: () => config.liveKeysNew === true,
    /** A screen was picked: from now on the keys may use the last choice again. */
    liveKeysUsed() {
      if (config.liveKeysNew === undefined) return;
      delete config.liveKeysNew;
      save();
    },
    onChange(fn) {
      watchers.add(fn);
      return () => watchers.delete(fn);
    },
    release,
  };
}

module.exports = { NAMES, PROBE, createShortcuts };
