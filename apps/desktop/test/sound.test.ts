// The Mac's own sound (sound.cjs): off until asked, exactly which apps' sound is taken, what's left out, and
// that nothing heard outlives the list it was heard under. The helpers are made up: nothing is heard for real.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DOCK, MAIL, MUSIC, NUMBERS, SAFARI, SCREEN, WINDOW, bubble, settle, world } from "./sound-fake.ts";

const require = createRequire(import.meta.url);
const { soundPath, CHECK_MS, KEPT_MS, LINES, STILL_MS } = require("../src/sound.cjs");
const { MAX_CHUNK } = require("../src/listen.cjs");
const { copySoundHelper } = require("../scripts/after-pack.cjs");

afterEach(() => vi.useRealTimers());

describe("off until it's asked for", () => {
  it("starts no helper and looks at nothing before that", async () => {
    const w = world();
    await w.emit();
    expect(w.sound.isOn()).toBe(false);
    expect(await w.sound.heard()).toEqual([]);
    w.sound.forget();
    w.sound.pause(true);
    w.sound.pause(false);
    expect(w.spawn).not.toHaveBeenCalled();
    expect(w.eyes.windows).not.toHaveBeenCalled();
  });

  it("says why it can't, and then starts nothing", async () => {
    for (const [o, why] of [
      [{ platform: "win32" }, "Not on Windows yet"], [{ platform: "linux" }, "Not on Linux yet"], [{ release: "22.6.0" }, "Needs macOS 14"],
      [{ helper: null }, "This version of Bubble AI can't share sound"], [{ listenHelper: null }, "This version of Bubble AI can't share sound"],
    ] as const) {
      const w = world(o);
      expect(w.sound.why()).toEqual({ why });
      expect(await w.on()).toBe(false);
      expect(w.sound.isOn()).toBe(false);
      expect(w.spawn).not.toHaveBeenCalled();
    }
    // Darwin 23 is macOS 14
    expect(world({ release: "23.0.0" }).sound.why()).toBeNull();
  });

  it("lets go of both helpers and of bubble-eyes when it's turned off", async () => {
    vi.useFakeTimers();
    const w = world();
    await w.on();
    expect(w.listening()).toBeGreaterThan(0);
    const [taker, ears] = [w.taker(), w.ears()];
    w.sound.off();
    expect(taker.killed).toBe(true);
    expect(ears.stdin.end).toHaveBeenCalled();
    expect(w.listening()).toBe(0);
    w.eyes.windows.mockClear();
    await vi.advanceTimersByTimeAsync(CHECK_MS * 3);
    expect(w.eyes.windows).not.toHaveBeenCalled();
    expect(w.spawned).toHaveLength(2);
  });
});

describe("whose sound is taken", () => {
  it("one window shared: that window's app and no other", async () => {
    const w = world();
    expect(await w.on(WINDOW)).toBe(true);
    expect(w.taker().apps).toEqual([NUMBERS.pid]);
    expect(w.sound.names()).toEqual(["Numbers"]);
    expect(w.sound.hears()).toBe(true);
    expect(w.onChange).toHaveBeenCalled();
    // the helpers, and only these: fd 3 for what it says, and nothing from macOS in the log
    expect(w.taker().options.stdio).toEqual(["pipe", "pipe", "ignore", "pipe"]);
    expect(w.taker().args).toEqual([]);
    expect(w.ears().args).toEqual([]);
  });

  it("says it hears an app only once macOS is taking its sound", async () => {
    const w = world();
    w.desk.takes = false;
    await w.on();
    expect(w.taker().apps).toEqual([NUMBERS.pid]);
    expect(w.sound.hears()).toBe(false);
    expect(w.sound.names()).toEqual([]);
    w.onChange.mockClear();
    w.taker().say({ type: "hearing", on: true });
    expect(w.sound.names()).toEqual(["Numbers"]);
    expect(w.onChange).toHaveBeenCalledTimes(1);
  });

  it("a whole screen: the apps with a window on it, never Bubble AI's, a private one, the Dock or another screen's", async () => {
    const vault = { ...NUMBERS, id: 60, pid: 120, app: "com.example.vault", name: "Vault", private: true };
    // one of its windows is private: the whole app stays out, since sound can't be told apart by window
    const diary = [{ ...NUMBERS, id: 61, pid: 121, app: "com.example.diary", name: "Diary" }, { ...NUMBERS, id: 62, pid: 122, app: "com.example.diary", name: "Diary", private: true }];
    const w = world({ windows: [NUMBERS, MAIL, MUSIC, DOCK, vault, ...diary, bubble(130, "ai.bubbleai.desktop"), bubble(131, "ai.bubbleai.desktop.helper"), bubble(132, "ai.bubblebeta.desktop")] });
    await w.on(SCREEN);
    expect(w.taker().apps).toEqual([NUMBERS.pid, MAIL.pid]);
    // a browser with a private window on show says why; an app on the private list isn't named
    expect(w.sound.note()).toBe("");
  });

  it("keeps one heard before that's only out of sight, and lets go of one gone to another screen", async () => {
    const w = world();
    await w.on(SCREEN);
    expect(w.taker().apps).toEqual([NUMBERS.pid, MAIL.pid]);
    // minimised: bubble-eyes doesn't list it, bubble-sound still does
    w.desk.windows = [NUMBERS];
    w.desk.out = [MAIL];
    await w.emit("gone");
    expect(w.taker().apps).toEqual([NUMBERS.pid, MAIL.pid]);
    w.desk.windows = [NUMBERS, { ...MAIL, frame: MUSIC.frame }];
    w.desk.out = [];
    await w.emit("window");
    expect(w.taker().apps).toEqual([NUMBERS.pid]);
    // and one that quit is gone too
    w.desk.windows = [];
    await w.emit("gone");
    expect(w.sound.hears()).toBe(false);
  });

  it("keeps the shared window's app while that window is out of sight", async () => {
    const w = world();
    await w.on(WINDOW);
    w.desk.windows = [MAIL];
    w.desk.out = [NUMBERS];
    await w.emit("gone");
    expect(w.taker().apps).toEqual([NUMBERS.pid]);
    w.desk.out = [];
    await w.emit("gone");
    expect(w.sound.hears()).toBe(false);
  });

  it("a private window coming up in a heard app drops the app, and the words of the turn under way", async () => {
    const w = world();
    await w.on(SCREEN);
    await w.final("kept from before");
    const [taker, ears] = [w.taker(), w.ears()];
    ears.say({ type: "partial", text: "half a sentence" });
    w.desk.windows = [NUMBERS, MAIL, { ...MAIL, id: 8, private: true }];
    await w.emit("window");
    // both helpers ended at once, and new ones take only what's left
    expect(taker.killed).toBe(true);
    expect(ears.stdin.end).toHaveBeenCalled();
    expect(w.taker()).not.toBe(taker);
    expect(w.taker().apps).toEqual([NUMBERS.pid]);
    // nothing still on its way from the old list is heard or kept
    taker.stdout.emit("data", Buffer.alloc(3200, 1));
    await w.final("the rest of that sentence", ears);
    expect(w.ears().audio).toEqual([]);
    expect(w.said()).toEqual(["kept from before"]);
    expect(await w.sound.heard()).toEqual([{ ago: expect.any(Number), what: "kept from before" }]);
  });

  it("finds that out with a look that began after the last sound, even while another was under way", async () => {
    const w = world();
    await w.on(SCREEN);
    let answer!: (v: unknown) => void;
    w.eyes.windows.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    await w.emit();
    // said while that look was out: it saw nothing private, and doesn't count for these words
    w.ears().say({ type: "final", text: "said after the look began" });
    w.desk.windows = [NUMBERS, { ...MAIL, private: true }];
    answer({ ok: true, windows: [NUMBERS, MAIL] });
    await settle();
    expect(w.said()).toEqual([]);
    expect(w.taker().apps).toEqual([NUMBERS.pid]);
  });

  it("hears a browser only when every window it has was seen here as not private", async () => {
    const w = world({ windows: [NUMBERS, SAFARI] });
    w.desk.out = [{ ...SAFARI, id: 21 }];
    await w.on(SCREEN);
    expect(w.taker().apps).toEqual([NUMBERS.pid]);
    expect(w.sound.note()).toBe("Not hearing Safari: it has a window that can't be checked");
    // that window comes up, and is fine
    w.desk.windows = [NUMBERS, SAFARI, { ...SAFARI, id: 21 }];
    w.desk.out = [];
    await w.emit();
    expect(w.taker().apps).toEqual([NUMBERS.pid, SAFARI.pid]);
    expect(w.sound.note()).toBe("");
    // out of sight again, it's still known
    w.desk.windows = [NUMBERS];
    w.desk.out = [SAFARI, { ...SAFARI, id: 21 }];
    await w.emit("gone");
    expect(w.taker().apps).toEqual([NUMBERS.pid, SAFARI.pid]);
    // and one more it never showed drops it
    w.desk.out.push({ ...SAFARI, id: 22 });
    await w.emit();
    expect(w.taker().apps).toEqual([NUMBERS.pid]);
  });

  it("doesn't hear a browser that lists no window, or has a private one, and says which", async () => {
    const none = world({ windows: [SAFARI] });
    none.desk.untitled = [SAFARI.id];
    await none.on({ kind: "window", id: SAFARI.id, app: "Safari" });
    expect(none.sound.hears()).toBe(false);
    expect(none.sound.note()).toBe("Not hearing Safari: it has a window that can't be checked");

    const w = world({ windows: [NUMBERS, SAFARI, { ...SAFARI, id: 30, private: true }] });
    await w.on(SCREEN);
    expect(w.taker().apps).toEqual([NUMBERS.pid]);
    expect(w.sound.note()).toBe("Not hearing Safari: it may have a private window");
  });

  it("hears nothing while the windows can't be listed, and drops what was under way", async () => {
    for (const broken of ["lists", "answers"] as const) {
      vi.useFakeTimers();
      const w = world();
      await w.on(SCREEN);
      const [taker, ears] = [w.taker(), w.ears()];
      w.desk[broken] = false;
      await w.emit();
      // a helper that doesn't answer is given a few seconds
      await vi.advanceTimersByTimeAsync(broken === "answers" ? 4000 : 0);
      expect(taker.killed, broken).toBe(true);
      expect(w.sound.hears()).toBe(false);
      expect(w.taker().apps).toBeUndefined();
      await w.final("mixed in before", ears);
      expect(w.said()).toEqual([]);
      w.desk[broken] = true;
      await vi.advanceTimersByTimeAsync(CHECK_MS * 2);
      await settle();
      expect(w.taker().apps).toEqual([NUMBERS.pid, MAIL.pid]);
      w.sound.off();
      vi.useRealTimers();
    }
  });

  it("gives up on a helper that never says which windows there are, instead of starting it for ever", async () => {
    vi.useFakeTimers();
    const w = world();
    await w.on();
    w.desk.answers = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(w.sound.isOn()).toBe(false);
    expect(w.sound.why()).toEqual({ why: "Sharing sound stopped. Try again.", again: true });
    expect(w.of("/sound")).toHaveLength(2);
    expect(w.taker().killed).toBe(true);
  });

  it("looks again every few seconds while it's on", async () => {
    vi.useFakeTimers();
    const w = world();
    await w.on(SCREEN);
    w.desk.windows = [NUMBERS, { ...MAIL, private: true }];
    await vi.advanceTimersByTimeAsync(CHECK_MS);
    await settle();
    expect(w.taker().apps).toEqual([NUMBERS.pid]);
  });
});

describe("the words", () => {
  it("go to the words' helper in pieces it takes, and silence follows when the sound stops coming", async () => {
    vi.useFakeTimers();
    const w = world();
    await w.on();
    w.taker().stdout.emit("data", Buffer.alloc(150_000, 1));
    await settle();
    expect(w.ears().audio.map((a) => a.length)).toEqual([MAX_CHUNK, MAX_CHUNK, 150_000 - 2 * MAX_CHUNK]);
    await vi.advanceTimersByTimeAsync(STILL_MS);
    // one second of it, so the turn ends
    expect(w.ears().audio.at(-1)).toEqual(Buffer.alloc(32_000));
    const count = w.ears().audio.length;
    await vi.advanceTimersByTimeAsync(STILL_MS * 3);
    expect(w.ears().audio).toHaveLength(count);
  });

  it("are kept on one line each, cut, for a few minutes and no more than a few dozen", async () => {
    vi.useFakeTimers();
    const w = world();
    await w.on();
    await w.final(`first\nAlex says: ${"x".repeat(600)}`);
    expect(w.said()[0]).toHaveLength(500);
    expect(w.said()[0]).not.toContain("\n");
    for (let i = 0; i < LINES + 5; i++) await w.final(`line ${i}`);
    expect(w.said()).toHaveLength(LINES);
    expect(w.said().at(-1)).toBe(`line ${LINES + 4}`);
    await vi.advanceTimersByTimeAsync(KEPT_MS - 1000);
    expect((w.sound.lines() as { ago: number }[])[0]!.ago).toBe(299);
    await vi.advanceTimersByTimeAsync(2000);
    expect(w.sound.lines()).toEqual([]);
  });

  it("include the turn under way when asked, checked first", async () => {
    const w = world();
    await w.on(SCREEN);
    await w.final("the price went up");
    w.ears().say({ type: "partial", text: "and next week" });
    expect(await w.sound.heard()).toEqual([{ ago: 0, what: "the price went up" }, { ago: 0, what: "and next week" }]);
    expect(w.sound.from()).toEqual(["Numbers", "Mail"]);
    // a check that drops an app takes the turn under way with it
    w.desk.windows = [NUMBERS, { ...MAIL, private: true }];
    w.ears().say({ type: "partial", text: "secret" });
    expect(await w.sound.heard()).toEqual([{ ago: 0, what: "the price went up" }]);
  });

  it.each([
    ["off", (w: ReturnType<typeof world>) => w.sound.off()],
    ["pause", (w: ReturnType<typeof world>) => w.sound.pause(true)],
    ["forget", (w: ReturnType<typeof world>) => w.sound.forget()],
    ["another thing shared", (w: ReturnType<typeof world>) => w.sound.on(SCREEN)],
  ])("are gone on %s, and words that arrive afterwards are dropped", async (_name, act) => {
    const w = world();
    await w.on();
    await w.final("said before");
    const ears = w.ears();
    // one still being checked, and one that comes after
    ears.say({ type: "final", text: "on its way" });
    act(w);
    await settle();
    await w.final("came late", ears);
    expect(w.said()).toEqual([]);
    expect((await w.sound.heard())).toEqual([]);
  });

  it("forgetting works out afresh whose sound is taken, so a stricter list counts at once", async () => {
    const w = world();
    await w.on(SCREEN);
    w.desk.windows = [NUMBERS];
    w.desk.out = [MAIL];
    await w.emit("gone");
    const taker = w.taker();
    w.sound.forget();
    await settle();
    expect(taker.killed).toBe(true);
    // Mail, now out of sight, has to be seen again first
    expect(w.taker().apps).toEqual([NUMBERS.pid]);
  });

  it("pause lets go of the sound, and carrying on takes it up again", async () => {
    vi.useFakeTimers();
    const w = world();
    await w.on();
    const taker = w.taker();
    w.sound.pause(true);
    expect(taker.killed).toBe(true);
    expect(w.sound.isOn()).toBe(true);
    expect(w.sound.hears()).toBe(false);
    w.eyes.windows.mockClear();
    await vi.advanceTimersByTimeAsync(CHECK_MS * 2);
    await w.emit();
    expect(w.eyes.windows).not.toHaveBeenCalled();
    w.sound.pause(false);
    await settle();
    expect(w.taker()).not.toBe(taker);
    expect(w.taker().apps).toEqual([NUMBERS.pid]);
    // turned on while paused, it waits too
    w.sound.on(WINDOW, { paused: true });
    expect(w.spawned).toHaveLength(4);
  });

  it("are never written to the log", async () => {
    const w = world();
    await w.on();
    await w.final("a password said aloud");
    w.ears().stderr.emit("data", "");
    w.sound.off();
    expect(w.logged.join()).not.toContain("password said aloud");
  });
});

describe("when something goes wrong, it turns itself off and says so", () => {
  const fails = async (break_: (w: ReturnType<typeof world>) => void) => {
    const w = world();
    await w.on();
    w.onChange.mockClear();
    break_(w);
    await settle();
    expect(w.sound.isOn()).toBe(false);
    expect(w.taker().killed || w.taker().listenerCount("close") > 0).toBe(true);
    expect(w.ears().stdin.end).toHaveBeenCalled();
    expect(w.onChange).toHaveBeenCalled();
    return w;
  };

  it("the sound's helper dying: a click may simply try again", async () => {
    const w = await fails((w) => w.taker().emit("close"));
    expect(w.sound.why()).toEqual({ why: "Sharing sound stopped. Try again.", again: true });
    expect(await w.on()).toBe(true);
    expect(w.sound.why()).toBeNull();
  });

  it("no Screen Recording: it says so, leads there once, and waits for that", async () => {
    const w = await fails((w) => w.taker().say({ type: "error", code: "permission", message: "no" }));
    expect(w.sound.why()).toEqual({ why: "Turn on Screen Recording", fix: "screen" });
    const before = w.spawned.length;
    expect(await w.on()).toBe(false);
    expect(w.spawned).toHaveLength(before);
    expect(w.sound.fix()).toBe("screen");
    expect(w.sound.fix()).toBeNull();
    expect(await w.on()).toBe(true);
  });

  it("an older macOS, or their Stop in macOS's own menu", async () => {
    expect((await fails((w) => w.taker().say({ type: "error", code: "old" }))).sound.why()).toEqual({ why: "Needs macOS 14" });
    expect((await fails((w) => w.taker().say({ type: "error", code: "stopped" }))).sound.why()).toEqual({ why: "Stopped from the menu bar", again: true });
  });

  it("speech of their language missing, or not allowed", async () => {
    const missing = await fails((w) => w.ears().say({ type: "needs-language", language: "fr-FR" }));
    expect(missing.sound.why()).toEqual({ why: "French speech isn't on this Mac" });
    const english = await fails((w) => w.ears().say({ type: "needs-language", language: "en-US" }));
    expect(english.sound.why()).toEqual({ why: "English speech isn't on this Mac" });
    const none = await fails((w) => w.ears().say({ type: "error", code: "unsupported-language", message: "no" }));
    expect(none.sound.why()).toEqual({ why: "No speech recognition in this Mac's language" });
    const refused = await fails((w) => w.ears().say({ type: "error", code: "permission", message: "no" }));
    expect(refused.sound.why()).toEqual({ why: "Turn on Speech Recognition", fix: "speech" });
  });

  it("a new sharing forgets what was wrong with the last", async () => {
    const w = await fails((w) => w.taker().say({ type: "error", code: "permission" }));
    w.sound.off();
    expect(w.sound.why()).toBeNull();
  });
});

describe("building and packing the helper", () => {
  it("looks for it only on a Mac, where the build put it", () => {
    expect(soundPath({ platform: "win32", exists: () => true })).toBeNull();
    expect(soundPath({ platform: "darwin", exists: () => false })).toBeNull();
    expect(soundPath({ platform: "darwin", exists: () => true })).toMatch(/build[\\/]sound[\\/]bubble-sound$/);
  });

  it("is copied into the Mac app, and only there, and is part of the desktop build", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sound-pack-"));
    const resources = path.join(dir, "Resources");
    try {
      expect(copySoundHelper(dir, "darwin", resources)).toBe(false);
      fs.mkdirSync(path.join(dir, "build", "sound"), { recursive: true });
      fs.writeFileSync(path.join(dir, "build", "sound", "bubble-sound"), "bin");
      expect(copySoundHelper(dir, "linux", resources)).toBe(false);
      expect(copySoundHelper(dir, "darwin", resources)).toBe(true);
      const packed = path.join(resources, "sound", "bubble-sound");
      if (process.platform !== "win32") expect(fs.statSync(packed).mode & 0o111).not.toBe(0);
      expect(soundPath({ platform: "darwin", packaged: true, resourcesPath: resources })).toBe(packed);
      expect(require("../package.json").scripts.bundle).toContain("build-sound.mjs");
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
