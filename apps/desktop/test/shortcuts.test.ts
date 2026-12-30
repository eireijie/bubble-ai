import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { NAMES, PROBE, createShortcuts } = createRequire(import.meta.url)("../src/shortcuts.cjs");

// the probe takes "code:modifiers": Space 49, "." 47; ⌘ 256, ⇧ 512, ⌥ 2048, ⌃ 4096
const POINT = "49:2048";
const CHAT = "49:2560";
const STOP = "47:2304";
// what's taken instead: ⌃⌥Space, ⌥⇧P; ⌃⌥⇧Space
const POINT_NEXT = ["49:6144", "35:2560"];
const CHAT_NEXT = "49:6656";
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Electron's globalShortcut: `taken` keys can't be registered. */
function fakeGlobal(taken: string[] = []) {
  const registered = new Map<string, () => void>();
  return {
    registered,
    taken,
    register: vi.fn((keys: string, fn: () => void) => {
      if (taken.includes(keys) || registered.has(keys)) return false;
      registered.set(keys, fn);
      return true;
    }),
    unregister: vi.fn((keys: string) => void registered.delete(keys)),
    press: (keys: string) => registered.get(keys)!(),
  };
}

function fixture(o: { platform?: string; config?: Record<string, any>; taken?: string[]; probe?: Record<string, string>; name?: string; names?: string[]; file?: string } = {}) {
  const file = o.file ?? join(mkdtempSync(join(tmpdir(), "keys-")), "shortcut-claims.json");
  const config = o.config ?? {};
  const probe = o.probe ?? {};
  const globalShortcut = fakeGlobal(o.taken);
  const exec = vi.fn(async (_file: string, args: string[]) => JSON.stringify(args.slice(4).map((keys) => probe[keys] ?? "")));
  const save = vi.fn();
  const log = vi.fn();
  let time = 1_000_000;
  const s = createShortcuts({ globalShortcut, platform: o.platform ?? "darwin", config, save, log, claims: { file, name: o.name ?? "Bubble AI" }, ...(o.names ? { names: o.names } : {}), exec, now: () => time });
  // the app's own question about the keys just pressed: yes, unless a test says otherwise
  const ask = vi.fn(async (_keys: string, _name: string) => true);
  const record = s.record;
  s.record = (name: string, contents: unknown, by: unknown = ask) => record(name, contents, by);
  const row = (name: string) => s.list().find((r: any) => r.name === name);
  const claims = () => JSON.parse(readFileSync(file, "utf8"));
  return { ask, record, s, config, probe, globalShortcut, exec, save, log, file, row, claims, later: (ms: number) => (time += ms) };
}

/** The main window's page, and a key pressed in it. */
function page() {
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const key = (code: string, held: Record<string, unknown> = {}) => {
    const event = { preventDefault: vi.fn() };
    contents.emit("before-input-event", event, { type: "keyDown", code, key: "", control: false, alt: false, shift: false, meta: false, isAutoRepeat: false, ...held });
    return event;
  };
  return { contents, key };
}

/** Press keys into a recording and wait until it's decided. */
async function press(f: ReturnType<typeof fixture>, name: string, code: string, held: Record<string, unknown> = {}) {
  const p = page();
  f.s.record(name, p.contents);
  p.key(code, held);
  await settle();
  return p;
}

afterEach(() => vi.useRealTimers());

describe("the usual keys", () => {
  it("registers Point and Chat, Open chat and Stop, and says them as a Mac does", async () => {
    const f = fixture();
    expect(f.s.keys("point")).toBeNull();
    await f.s.ready();
    expect([...f.globalShortcut.registered.keys()].sort()).toEqual(["Alt+Command+.", "Alt+Shift+Space", "Alt+Space"]);
    expect(NAMES.map((n: string) => f.s.keys(n))).toEqual(["Alt+Space", "Alt+Shift+Space", null, "Alt+Command+."]);
    expect(f.s.list()).toEqual([
      { name: "point", keys: "⌥Space", problem: null, note: null, clearable: true },
      { name: "chat", keys: "⌥⇧Space", problem: null, note: null, clearable: true },
      { name: "live", keys: null, problem: null, note: null, clearable: true },
      { name: "stop", keys: "⌥⌘.", problem: null, note: null, clearable: false },
    ]);
    // all of ours in one look, before registering
    expect(f.exec).toHaveBeenCalledOnce();
    expect(f.exec).toHaveBeenCalledWith("osascript", ["-l", "JavaScript", "-e", PROBE, POINT, ...POINT_NEXT, CHAT, CHAT_NEXT, STOP]);
  });

  // Alt+Space opens a window's own menu there, and Ctrl+Alt is AltGr on many keyboards
  it("takes none on Windows and Linux until their person sets some", async () => {
    for (const platform of ["win32", "linux"]) {
      // the last: what an earlier version had settled on by itself, which nobody chose
      for (const config of [{}, { shortcuts: { point: "junk" } }, { shortcutDefaults: { point: "Control+Alt+Space" } }]) {
        const f = fixture({ platform, config });
        await f.s.ready();
        f.later(5000);
        await f.s.check({ notes: true });
        expect(f.globalShortcut.register).not.toHaveBeenCalled();
        expect(f.s.list()).toEqual(NAMES.map((name: string) => ({ name, keys: null, problem: null, note: null, clearable: true })));
        expect(NAMES.map((n: string) => f.s.keys(n))).toEqual([null, null, null, null]);
      }
    }
  });

  it("has the ones their person set there, says them in words, and asks no probe", async () => {
    // Alt+Space too: it's theirs to choose
    const f = fixture({ platform: "win32", config: { shortcuts: { point: "Alt+Space", stop: "Control+Alt+." } } });
    await f.s.ready();
    expect(f.s.list().map((r: any) => r.keys)).toEqual(["Alt+Space", null, null, "Ctrl+Alt+."]);
    expect([...f.globalShortcut.registered.keys()].sort()).toEqual(["Alt+Space", "Control+Alt+."]);
    expect(f.exec).not.toHaveBeenCalled();
    // new ones as anywhere, and Stop can go without again there
    await press(f, "chat", "KeyK", { alt: true });
    expect(f.s.keys("chat")).toBe("Alt+K");
    await press(f, "stop", "Backspace");
    expect(f.row("stop")).toMatchObject({ keys: null, problem: null });
    expect([...f.globalShortcut.registered.keys()].sort()).toEqual(["Alt+K", "Alt+Space"]);
    const again = fixture({ platform: "win32", config: f.config });
    await again.s.ready();
    expect(again.s.list().map((r: any) => r.keys)).toEqual(["Alt+Space", "Alt+K", null, null]);
  });

  it("keeps what a person set, however it's written", async () => {
    const f = fixture({ config: { shortcuts: { point: "cmd+shift+space", chat: null, live: "f13" } } });
    await f.s.ready();
    expect(f.s.keys("point")).toBe("Shift+Command+Space");
    expect(f.row("point").keys).toBe("⇧⌘Space");
    expect(f.s.keys("chat")).toBeNull();
    expect(f.row("chat")).toEqual({ name: "chat", keys: null, problem: null, note: null, clearable: true });
    expect(f.row("live").keys).toBe("F13");
  });

  it("falls back to the usual keys for anything odd in the file, and never leaves Stop without them", async () => {
    for (const shortcuts of ["junk", ["x"], 5, null]) {
      const f = fixture({ config: { shortcuts } });
      await f.s.ready();
      expect(f.s.keys("point")).toBe("Alt+Space");
    }
    const f = fixture({ config: { shortcuts: { point: "Command+C", chat: "K", live: "Hyper+K", stop: null } } });
    await f.s.ready();
    expect(f.row("point").keys).toBe("⌥Space");
    expect(f.row("chat").keys).toBe("⌥⇧Space");
    expect(f.row("live").keys).toBeNull();
    expect(f.s.keys("stop")).toBe("Alt+Command+.");
  });
});

describe("what the keys do", () => {
  it("calls every action, whatever the others do, most of all for Stop", async () => {
    const f = fixture();
    await f.s.ready();
    const first = vi.fn(() => { throw new Error("broken"); });
    const second = vi.fn(async () => { throw new Error("rejected"); });
    const third = vi.fn();
    f.s.on("stop", first);
    f.s.on("stop", second);
    const remove = f.s.on("stop", third);
    f.globalShortcut.press("Alt+Command+.");
    await settle();
    expect([first, second, third].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1]);
    expect(f.log).toHaveBeenCalledWith(expect.stringContaining("broken"));
    expect(f.log).toHaveBeenCalledWith(expect.stringContaining("rejected"));
    remove();
    f.globalShortcut.press("Alt+Command+.");
    expect(third).toHaveBeenCalledOnce();
    expect(first).toHaveBeenCalledTimes(2);
  });
});

describe("keys someone else has", () => {
  it("has keys that work from the first start: the first default nobody has, and says quietly why", async () => {
    const f = fixture({ probe: { [POINT]: "app", [CHAT]: "system" } });
    await f.s.ready();
    expect(f.row("point")).toEqual({ name: "point", keys: "⌃⌥Space", problem: null, note: "⌥Space is used by another app", clearable: true });
    expect(f.row("chat")).toMatchObject({ keys: "⌃⌥⇧Space", problem: null, note: "⌥⇧Space is used by macOS" });
    expect(f.s.keys("point")).toBe("Control+Alt+Space");
    // the next one when that's taken too
    const g = fixture({ probe: { [POINT]: "app", [POINT_NEXT[0]]: "system" } });
    await g.s.ready();
    expect(g.row("point")).toMatchObject({ keys: "⌥⇧P", note: "⌥Space is used by another app" });
  });

  it("says plainly when none of them can be had, and registers nothing", async () => {
    const f = fixture({ probe: { [POINT]: "app", [POINT_NEXT[0]]: "app", [POINT_NEXT[1]]: "app" } });
    await f.s.ready();
    expect(f.row("point")).toMatchObject({ keys: "⌥Space", problem: "Another app uses these keys", note: null });
    expect(f.s.keys("point")).toBeNull();
    expect([...f.globalShortcut.registered.keys()].sort()).toEqual(["Alt+Command+.", "Alt+Shift+Space"]);
  });

  it("keeps the ones it settled on, also after a restart, when the usual ones are free again", async () => {
    const f = fixture({ probe: { [POINT]: "app" } });
    await f.s.ready();
    delete f.probe[POINT];
    await f.s.check({ notes: true });
    expect(f.row("point")).toMatchObject({ keys: "⌃⌥Space", note: null });
    const again = fixture({ config: f.config });
    await again.s.ready();
    expect(again.s.keys("point")).toBe("Control+Alt+Space");
    // only when those are taken does it look for others
    const later = fixture({ config: f.config, probe: { [POINT_NEXT[0]]: "app" } });
    await later.s.ready();
    expect(later.row("point")).toMatchObject({ keys: "⌥Space", problem: null, note: null });
    expect(later.config.shortcutDefaults).toEqual({});
  });

  it("never swaps keys a person set, nor Stop's, and a default never takes a person's", async () => {
    const f = fixture({ config: { shortcuts: { point: "Alt+Space", live: "Alt+Shift+Space" } }, probe: { [POINT]: "app", [STOP]: "app" } });
    await f.s.ready();
    expect(f.row("point")).toMatchObject({ keys: "⌥Space", problem: "Another app uses these keys", note: null });
    expect(f.row("stop")).toMatchObject({ keys: "⌥⌘.", problem: "Another app uses these keys" });
    expect(f.s.keys("live")).toBe("Alt+Shift+Space");
    expect(f.s.keys("chat")).toBe("Control+Alt+Shift+Space");
    const g = fixture({ config: { shortcuts: { chat: "Control+Alt+Space" } }, probe: { [POINT]: "app" } });
    await g.s.ready();
    expect(g.s.keys("chat")).toBe("Control+Alt+Space");
    expect(g.s.keys("point")).toBe("Alt+Shift+P");
  });

  it("ignores a settled default that isn't one", async () => {
    for (const shortcutDefaults of ["x", { point: "Command+C" }, { point: 4 }, null]) {
      const f = fixture({ config: { shortcutDefaults } });
      await f.s.ready();
      expect(f.s.keys("point")).toBe("Alt+Space");
    }
  });

  it("says so where keys are only known to be taken when they're asked for, as on Windows and Linux, and has them once they're free", async () => {
    const f = fixture({ platform: "linux", taken: ["Alt+K"], config: { shortcuts: { point: "Alt+K" } } });
    await f.s.ready();
    expect(f.row("point")).toMatchObject({ keys: "Alt+K", problem: "Another app uses these keys", note: null });
    expect(f.s.keys("point")).toBeNull();
    f.globalShortcut.taken.length = 0;
    await f.s.check();
    expect(f.s.keys("point")).toBe("Alt+K");
    expect(f.row("point").problem).toBeNull();
  });

  it("starts no program to look again while every shortcut works, whoever has the usual ones", async () => {
    const f = fixture();
    await f.s.ready();
    await f.s.check();
    await f.s.check({ notes: true });
    expect(f.exec).toHaveBeenCalledOnce();
    // another app has a usual one: that's only looked at again when Settings asks
    const g = fixture({ probe: { [POINT]: "app" } });
    await g.s.ready();
    await g.s.check();
    expect(g.exec).toHaveBeenCalledOnce();
    await g.s.check({ notes: true });
    expect(g.exec).toHaveBeenCalledTimes(2);
  });

  it("writes the shared file only when what it says changes", async () => {
    const f = fixture({ probe: { [POINT]: "app" } });
    await f.s.ready();
    const at = statSync(f.file).ino;
    await f.s.check({ notes: true });
    expect(statSync(f.file).ino).toBe(at);
    f.s.record("chat", page().contents);
    f.s.cancelRecording();
    expect(statSync(f.file).ino).toBe(at);
  });

  it("leaves out names that do nothing on this computer: no row, no keys, nothing to record", async () => {
    const f = fixture({ platform: "win32", names: ["point", "chat", "stop"], config: { shortcuts: { live: "F13" } } });
    await f.s.ready();
    expect(f.s.list().map((r: any) => r.name)).toEqual(["point", "chat", "stop"]);
    expect(f.globalShortcut.registered.has("F13")).toBe(false);
    f.s.record("live", page().contents);
    expect(f.s.recording()).toBeNull();
    // what was set stays in the file, for a build that can
    expect(f.config.shortcuts).toEqual({ live: "F13" });
  });

  it("registers anyway when the probe can't run", async () => {
    const f = fixture();
    f.exec.mockResolvedValue("");
    await f.s.ready();
    expect(f.s.keys("point")).toBe("Alt+Space");
    expect(f.row("point").problem).toBeNull();
  });

  it("gives keys two names share to the first, Stop before all", async () => {
    const f = fixture({ config: { shortcuts: { point: "Alt+Command+.", chat: "F13", live: "F13" } } });
    await f.s.ready();
    expect(f.row("point").problem).toBe("Stop uses these keys");
    expect(f.row("live").problem).toBe("Open chat uses these keys");
    expect(f.s.keys("stop")).toBe("Alt+Command+.");
    expect(f.s.keys("chat")).toBe("F13");
    // one of each in the probe's list: a second try of the same keys would read as another app's
    expect(f.exec.mock.calls[0]![1].slice(4)).toEqual([STOP, "105:0"]);
  });

  it("looks again when asked, at most every 3 s, and takes what's free now", async () => {
    const f = fixture({ config: { shortcuts: { point: "Alt+Space" } }, probe: { [POINT]: "app" } });
    await f.s.ready();
    delete f.probe[POINT];
    await f.s.check();
    expect(f.s.keys("point")).toBe("Alt+Space");
    expect(f.row("point").problem).toBeNull();
    // only what isn't ours already was looked at
    expect(f.exec.mock.calls[1]![1].slice(4)).toEqual([POINT, CHAT_NEXT]);
    f.later(2999);
    await f.s.check();
    expect(f.exec).toHaveBeenCalledTimes(2);
  });
});

describe("Bubble AI and Bubble Beta on one computer", () => {
  const claimed = (file: string, pid: number, name = "Bubble Beta") => writeFileSync(file, JSON.stringify({ "Alt+Space": { pid, name }, "Alt+Command+.": { pid, name } }));
  const shared = () => join(mkdtempSync(join(tmpdir(), "keys-")), "shortcut-claims.json");

  it("leaves keys the other one holds, except Stop, which both take", async () => {
    const file = shared();
    claimed(file, process.ppid);
    const f = fixture({ file });
    await f.s.ready();
    expect(f.row("point")).toMatchObject({ keys: "⌃⌥Space", problem: null, note: "⌥Space is used by Bubble Beta" });
    expect(f.s.keys("chat")).toBe("Alt+Shift+Space");
    expect(f.s.keys("stop")).toBe("Alt+Command+.");
    expect(f.claims()["Alt+Space"]).toEqual({ pid: process.ppid, name: "Bubble Beta" });
    expect(f.claims()["Alt+Shift+Space"]).toEqual({ pid: process.pid, name: "Bubble AI" });
    expect(f.claims()["Alt+Command+."]).toEqual({ pid: process.pid, name: "Bubble AI" });
    // the other one quits: ours stay where they are, and there's nothing left to say
    writeFileSync(file, "{}");
    await f.s.check({ notes: true });
    expect(f.row("point")).toMatchObject({ keys: "⌃⌥Space", note: null });
  });

  it("ignores a claim of a process that's gone, or of this app's own earlier run", async () => {
    const gone = spawnSync(process.execPath, ["-e", ""]).pid!;
    for (const [pid, name] of [[gone, "Bubble Beta"], [process.ppid, "Bubble AI"]] as const) {
      const file = shared();
      claimed(file, pid, name);
      const f = fixture({ file });
      await f.s.ready();
      expect(f.s.keys("point")).toBe("Alt+Space");
      expect(f.claims()["Alt+Space"]).toEqual({ pid: process.pid, name: "Bubble AI" });
    }
  });

  it("drops its own claims on release, and keeps the other's", async () => {
    const file = shared();
    writeFileSync(file, JSON.stringify({ F19: { pid: process.ppid, name: "Bubble Beta" } }));
    const f = fixture({ file });
    await f.s.ready();
    f.s.release();
    expect(f.claims()).toEqual({ F19: { pid: process.ppid, name: "Bubble Beta" } });
    expect(f.globalShortcut.registered.size).toBe(0);
    await f.s.check();
    expect(f.globalShortcut.registered.size).toBe(0);
  });

  it("never fails because of the file", async () => {
    const broken = shared();
    writeFileSync(broken, "not json");
    const f = fixture({ file: broken });
    await f.s.ready();
    expect(f.s.keys("point")).toBe("Alt+Space");
    // a file where the folder should be: nothing can be read or written there
    const nowhere = fixture({ file: join(broken, "shortcut-claims.json") });
    await nowhere.s.ready();
    expect(nowhere.s.keys("point")).toBe("Alt+Space");
    expect(nowhere.log).toHaveBeenCalled();
  });
});

describe("new keys, pressed in the app's window", () => {
  it("lets ours go meanwhile, takes the physical key, and registers everything again", async () => {
    const f = fixture();
    await f.s.ready();
    const p = page();
    f.s.record("point", p.contents);
    expect(f.s.recording()).toBe("point");
    expect([...f.globalShortcut.registered.keys()]).toEqual(["Alt+Command+."]);
    // ⌥K types "˚": the key is the physical one
    const event = p.key("KeyK", { alt: true, key: "˚" });
    expect(event.preventDefault).toHaveBeenCalled();
    await settle();
    expect(f.s.recording()).toBeNull();
    expect(f.config.shortcuts).toEqual({ point: "Alt+K" });
    expect(f.save).toHaveBeenCalled();
    expect([...f.globalShortcut.registered.keys()].sort()).toEqual(["Alt+Command+.", "Alt+K", "Alt+Shift+Space"]);
    expect(f.row("point")).toMatchObject({ keys: "⌥K", problem: null });
    expect(p.contents.listenerCount("before-input-event")).toBe(0);
  });

  it("keeps Stop working while another shortcut's keys are waited for, however often a page asks", async () => {
    const f = fixture();
    await f.s.ready();
    const stopped = vi.fn();
    f.s.on("stop", stopped);
    const p = page();
    for (const name of ["chat", "live", "point", "chat"]) {
      f.s.record(name, p.contents);
      f.globalShortcut.press("Alt+Command+.");
    }
    expect(stopped).toHaveBeenCalledTimes(4);
    // never even let go for a moment
    expect(f.globalShortcut.unregister).not.toHaveBeenCalledWith("Alt+Command+.");
    // not for new ones of its own either: a page could go on asking for that too
    f.s.record("stop", p.contents);
    f.globalShortcut.press("Alt+Command+.");
    expect(stopped).toHaveBeenCalledTimes(5);
    p.key("Slash", { alt: true, meta: true });
    await settle();
    expect(f.s.keys("stop")).toBe("Alt+Command+/");
    expect([...f.globalShortcut.registered.keys()]).not.toContain("Alt+Command+.");
  });

  it("asks about the keys once they're pressed, by name, and has them only after a yes", async () => {
    const f = fixture();
    await f.s.ready();
    let answer!: (yes: boolean) => void;
    f.ask.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
    // what a page could catch while someone types: ⌥⌫, ⌘B, ⌥←
    for (const [name, code, held, keys, title] of [["point", "Backspace", { alt: true }, "⌥⌫", "Point and Chat"], ["live", "KeyB", { meta: true }, "⌘B", "Live session"], ["chat", "ArrowLeft", { alt: true }, "⌥←", "Open chat"], ["stop", "Enter", { meta: true }, "⌘↩", "Stop sharing and pointing"]] as const) {
      const before = f.row(name);
      await press(f, name, code, held);
      expect(f.ask).toHaveBeenLastCalledWith(keys, title);
      // while it's asked: nothing stored, nothing registered but what was, and Stop as ever
      expect(f.config.shortcuts).toBeUndefined();
      expect([...f.globalShortcut.registered.keys()].sort()).toEqual(["Alt+Command+.", "Alt+Shift+Space", "Alt+Space"]);
      answer(false);
      await settle();
      expect(f.row(name)).toEqual(before);
    }
    expect(f.config.shortcuts).toBeUndefined();
    await press(f, "point", "Backspace", { alt: true });
    // a page that begins waiting again meanwhile doesn't undo the yes
    f.s.record("chat", page().contents);
    answer(true);
    await settle();
    expect(f.s.keys("point")).toBe("Alt+Backspace");
    expect(f.row("point").keys).toBe("⌥⌫");
    expect(f.s.recording()).toBeNull();
  });

  it("has nothing to ask about keys it has already, or keys it can't have, and waits for none with nobody to ask", async () => {
    const f = fixture();
    await f.s.ready();
    await press(f, "point", "Space", { alt: true });
    await press(f, "point", "KeyC", { meta: true });
    expect(f.ask).not.toHaveBeenCalled();
    f.record("point", page().contents);
    expect(f.s.recording()).toBeNull();
  });

  it("remembers that Live session's keys are new until a screen was picked, over a restart too", async () => {
    const f = fixture();
    // what a restart reads: the file as the last save left it, not the settings still in memory
    let saved = {};
    f.save.mockImplementation(() => (saved = JSON.parse(JSON.stringify(f.config))));
    await f.s.ready();
    expect(f.s.liveKeysNew()).toBe(false);
    f.ask.mockResolvedValueOnce(false);
    await press(f, "live", "KeyL", { alt: true });
    await press(f, "point", "KeyK", { alt: true });
    expect(f.s.liveKeysNew()).toBe(false);
    await press(f, "live", "KeyL", { alt: true });
    expect(f.s.liveKeysNew()).toBe(true);
    const again = fixture({ config: saved });
    expect(again.s.liveKeysNew()).toBe(true);
    again.s.liveKeysUsed();
    expect(again.s.liveKeysNew()).toBe(false);
    expect(again.config).not.toHaveProperty("liveKeysNew");
  });

  it("waits through modifiers, repeats and releases, and keys a shortcut can't have", async () => {
    const f = fixture();
    await f.s.ready();
    const p = page();
    f.s.record("live", p.contents);
    for (const [code, held] of [["AltLeft", { alt: true }], ["MetaRight", { meta: true }], ["CapsLock", {}], ["KeyL", { alt: true, isAutoRepeat: true }], ["KeyL", { alt: true, type: "keyUp" }], ["MediaPlayPause", {}]] as const)
      expect(p.key(code, held).preventDefault).toHaveBeenCalled();
    expect(f.s.recording()).toBe("live");
    p.key("Slash", { control: true, shift: true });
    await settle();
    expect(f.s.keys("live")).toBe("Control+Shift+/");
    expect(f.row("live").keys).toBe("⌃⇧/");
  });

  it("cancels on Esc, clears on Backspace or Delete, and never clears Stop", async () => {
    const f = fixture();
    await f.s.ready();
    await press(f, "point", "Escape");
    expect(f.s.recording()).toBeNull();
    expect(f.s.keys("point")).toBe("Alt+Space");
    expect(f.save).not.toHaveBeenCalled();
    await press(f, "point", "Backspace");
    expect(f.config.shortcuts).toEqual({ point: null });
    expect(f.row("point")).toMatchObject({ keys: null, problem: null });
    await press(f, "chat", "Delete");
    expect(f.s.keys("chat")).toBeNull();
    await press(f, "stop", "Backspace");
    expect(f.s.recording()).toBe("stop");
    f.s.cancelRecording();
    expect(f.s.keys("stop")).toBe("Alt+Command+.");
  });

  it("refuses keys it can't have, keeps the old ones and says why until the next try", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "keys-")), "c.json");
    writeFileSync(file, JSON.stringify({ "Alt+J": { pid: process.ppid, name: "Bubble Beta" } }));
    const f = fixture({ file, probe: { "38:768": "app", "49:256": "system" } });
    await f.s.ready();
    const refused: [string, Record<string, boolean>, string][] = [
      ["KeyK", {}, "Add ⌥, ⌃ or ⌘"],
      ["KeyK", { shift: true }, "Add ⌥, ⌃ or ⌘"],
      ["KeyV", { meta: true }, "Every app uses these keys"],
      ["Tab", { meta: true }, "Every app uses these keys"],
      ["Space", { alt: true, shift: true }, "Open chat uses these keys"],
      ["KeyJ", { alt: true }, "Bubble Beta uses these keys"],
      ["KeyJ", { meta: true, shift: true }, "Another app uses these keys"],
      ["Space", { meta: true }, "macOS uses these keys"],
    ];
    for (const [code, held, why] of refused) {
      await press(f, "point", code, held);
      expect(f.row("point"), `${code} ${why}`).toMatchObject({ keys: "⌥Space", problem: why });
      expect(f.s.recording()).toBeNull();
      expect(f.s.keys("point")).toBe("Alt+Space");
    }
    expect(f.config.shortcuts).toBeUndefined();
    // the next try starts clean; an F key needs no modifier
    await press(f, "point", "F5");
    expect(f.row("point")).toMatchObject({ keys: "F5", problem: null });
  });

  it("keeps the old keys when registering the new ones is refused", async () => {
    const f = fixture({ platform: "win32", taken: ["Alt+K"] });
    await f.s.ready();
    // none were set: none again
    await press(f, "point", "KeyK", { alt: true });
    expect(f.row("point")).toMatchObject({ keys: null, problem: "Another app uses these keys" });
    expect(f.config.shortcuts).toEqual({});
    await press(f, "point", "KeyJ", { alt: true });
    await press(f, "point", "KeyK", { alt: true });
    expect(f.row("point")).toMatchObject({ keys: "Alt+J", problem: "Another app uses these keys" });
    expect(f.s.keys("point")).toBe("Alt+J");
    expect(f.config.shortcuts).toEqual({ point: "Alt+J" });
  });

  it("knows Windows keeps the Windows key", async () => {
    const f = fixture({ platform: "win32" });
    await f.s.ready();
    await press(f, "live", "KeyL", { meta: true });
    expect(f.row("live")).toMatchObject({ keys: null, problem: "Windows uses these keys" });
    await press(f, "live", "KeyL");
    expect(f.row("live").problem).toBe("Add Ctrl or Alt");
  });

  it("gives up after 15 s, or when the page goes or loses focus", async () => {
    const f = fixture();
    await f.s.ready();
    vi.useFakeTimers();
    const p = page();
    f.s.record("point", p.contents);
    vi.advanceTimersByTime(14_999);
    expect(f.s.recording()).toBe("point");
    vi.advanceTimersByTime(1);
    expect(f.s.recording()).toBeNull();
    expect(f.s.keys("point")).toBe("Alt+Space");
    expect(p.contents.listenerCount("before-input-event")).toBe(0);
    for (const [event, args] of [["blur", []], ["destroyed", []], ["render-process-gone", []], ["did-start-navigation", [{ isMainFrame: true, isSameDocument: false }]]] as const) {
      f.s.record("point", p.contents);
      p.contents.emit(event, ...args);
      expect(f.s.recording(), event).toBeNull();
      expect(f.s.keys("point")).toBe("Alt+Space");
    }
    // the page moving around inside itself isn't going
    f.s.record("point", p.contents);
    p.contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    p.contents.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
    expect(f.s.recording()).toBe("point");
    f.s.cancelRecording();
    expect(p.contents.listenerCount("blur")).toBe(0);
  });

  it("drops what was pressed when it's cancelled while macOS is being asked", async () => {
    const f = fixture();
    await f.s.ready();
    const p = page();
    f.s.record("point", p.contents);
    p.key("KeyK", { alt: true });
    f.s.cancelRecording();
    await settle();
    expect(f.config.shortcuts).toBeUndefined();
    expect(f.s.keys("point")).toBe("Alt+Space");
  });

  it("only listens for names it has, and says when anything changes", async () => {
    const f = fixture();
    const heard = vi.fn();
    const stop = f.s.onChange(heard);
    await f.s.ready();
    expect(heard).toHaveBeenCalledOnce();
    f.s.record("nothing", page().contents);
    f.s.record("point", null);
    expect(f.s.recording()).toBeNull();
    f.s.record("point", page().contents);
    expect(heard).toHaveBeenCalledTimes(2);
    f.s.cancelRecording();
    expect(heard).toHaveBeenCalledTimes(3);
    stop();
    f.s.record("point", page().contents);
    expect(heard).toHaveBeenCalledTimes(3);
    f.s.cancelRecording();
  });
});
