import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createWake } = require("../src/wake.cjs");
const { createCompanion } = require("../src/companion.cjs");

class Child extends EventEmitter {
  stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  stdin = Object.assign(new EventEmitter(), { end: vi.fn() });
  kill = vi.fn();
  say(event: object | string) { this.stdout.emit("data", `${typeof event === "string" ? event : JSON.stringify(event)}\n`); }
  /** ready and with the microphone open */
  hears() { this.say({ type: "ready", engine: "dictation", language: "en-US" }); this.say({ type: "listening", on: true }); }
  dies() { this.emit("exit", 1, null); }
}

function make(over: Record<string, any> = {}) {
  const config: Record<string, any> = "config" in over ? over.config : { heyBubble: true };
  const children: Child[] = [];
  const spawn = vi.fn((_bin: string, _args: string[], _options: object) => { const c = new Child(); children.push(c); return c; });
  const power = Object.assign(new EventEmitter(), { getSystemIdleState: vi.fn(() => over.idle ?? "active") });
  const companion = createCompanion();
  const logs: string[] = [];
  const microphone = { status: vi.fn(() => over.status ?? "granted"), ask: vi.fn(async () => true) };
  const d = {
    platform: "darwin", release: "24.0.0", helper: "/app/bubble-listen", own: ["ai.bubbleai.desktop", "ai.bubblebeta.desktop"],
    config, save: vi.fn(), microphone, openPane: vi.fn(), companion, powerMonitor: power, onWoke: vi.fn(), spawn, log: (l: string) => logs.push(l), now: () => Date.now(), ...over.d,
  };
  const wake = createWake(d);
  const changed = vi.fn();
  wake.onChange(changed);
  if (over.ready !== false) wake.ready();
  return { wake, d, config, children, spawn, power, companion, logs, microphone, changed, child: () => children.at(-1)! };
}
const call = { agentId: "scout", channelId: "dm", phase: "listening", level: 0, line: "", muted: false, startedAt: 1 };

beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => vi.useRealTimers());

describe("with nobody to call", () => {
  it("keeps the microphone closed while signed out or between servers, and opens it once someone is there", () => {
    let someone = false;
    const f = make({ d: { anyone: () => someone } });
    expect(f.spawn).not.toHaveBeenCalled();
    // it's still on, and says nothing is wrong
    expect(f.wake.state()).toMatchObject({ on: true, listening: false, problem: null, note: null });
    someone = true;
    f.wake.check();
    expect(f.spawn).toHaveBeenCalledTimes(1);
    f.child().hears();
    expect(f.companion.signal().listening).toBe(true);
    f.wake.check();
    expect(f.spawn).toHaveBeenCalledTimes(1);
    someone = false;
    f.wake.check();
    expect(f.children[0].stdin.end).toHaveBeenCalled();
    expect(f.companion.signal().listening).toBe(false);
    // not as the app quits
    f.wake.stop();
    someone = true;
    f.wake.check();
    expect(f.spawn).toHaveBeenCalledTimes(1);
  });
});

describe("after a removal that kept the app", () => {
  it("listens again once the app is ready again, and hears of a lock only once", () => {
    const f = make();
    f.wake.stop();
    f.wake.ready();
    expect(f.spawn).toHaveBeenCalledTimes(2);
    expect(f.power.listenerCount("lock-screen")).toBe(1);
    f.child().hears();
    f.power.emit("lock-screen");
    expect(f.companion.signal().listening).toBe(false);
  });
});

describe("off until its person turns it on", () => {
  it("is off by default, and runs nothing", () => {
    const f = make({ config: {} });
    expect(f.wake.state()).toEqual({ on: false, can: true, listening: false, overSound: true, problem: null, note: null, fix: false });
    expect(f.spawn).not.toHaveBeenCalled();
    expect(f.companion.signal().listening).toBe(false);
  });

  it("takes nothing but true for on", () => {
    for (const heyBubble of [false, "true", 1, "yes", {}, null]) {
      const f = make({ config: { heyBubble } });
      expect(f.wake.state().on, JSON.stringify(heyBubble)).toBe(false);
      expect(f.spawn, JSON.stringify(heyBubble)).not.toHaveBeenCalled();
    }
  });

  it("starts nothing before the app is ready, or after it quits", () => {
    const f = make({ ready: false });
    f.companion.setSignal({ watching: true });
    expect(f.spawn).not.toHaveBeenCalled();
    f.wake.ready();
    expect(f.spawn).toHaveBeenCalledTimes(1);
    f.child().hears();
    f.wake.stop();
    expect(f.child().stdin.end).toHaveBeenCalled();
    expect(f.companion.signal().listening).toBe(false);
    f.companion.setSignal({ watching: false });
    f.power.emit("unlock-screen");
    vi.advanceTimersByTime(60_000);
    expect(f.spawn).toHaveBeenCalledTimes(1);
  });

  it("asks macOS for the microphone when it never was, then saves and listens", async () => {
    const f = make({ config: {}, status: "not-determined" });
    await f.wake.turnOn();
    expect(f.microphone.ask).toHaveBeenCalledTimes(1);
    expect(f.config.heyBubble).toBe(true);
    expect(f.d.save).toHaveBeenCalled();
    expect(f.spawn).toHaveBeenCalledWith("/app/bubble-listen", ["--wake", "--own", "ai.bubbleai.desktop", "--own", "ai.bubblebeta.desktop"], { stdio: ["pipe", "pipe", "ignore"] });
    const granted = make({ config: {} });
    await granted.wake.turnOn();
    expect(granted.microphone.ask).not.toHaveBeenCalled();
  });

  it("stays off when it was switched off while macOS was still asking", async () => {
    const f = make({ config: {}, status: "not-determined" });
    let answer!: (yes: boolean) => void;
    f.microphone.ask.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
    const turning = f.wake.turnOn();
    f.wake.turnOff();
    answer(true);
    await turning;
    expect(f.config.heyBubble).toBe(false);
    expect(f.spawn).not.toHaveBeenCalled();
  });

  it("ends the helper at once when switched off, and kills one that hangs", () => {
    const f = make();
    f.child().hears();
    f.wake.turnOff();
    expect(f.config.heyBubble).toBe(false);
    expect(f.child().stdin.end).toHaveBeenCalled();
    expect(f.companion.signal().listening).toBe(false);
    expect(f.child().kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(f.child().kill).toHaveBeenCalledWith("SIGKILL");
    f.child().dies();
    vi.advanceTimersByTime(60_000);
    expect(f.spawn).toHaveBeenCalledTimes(1);
  });
});

describe("where there is none", () => {
  it("is there, off, and says why", () => {
    const why = (d: object) => {
      const f = make({ d });
      expect(f.spawn).not.toHaveBeenCalled();
      expect(f.wake.state()).toMatchObject({ on: false, can: false, listening: false, fix: false });
      return f.wake.state().problem;
    };
    expect(why({ platform: "win32" })).toBe("Not on Windows yet");
    expect(why({ platform: "linux" })).toBe("Not on Linux yet");
    // Darwin 22 is macOS 13
    expect(why({ release: "22.6.0" })).toBe("Needs macOS 14");
    expect(why({ helper: null })).toBe("Not in this copy of Bubble AI");
  });

  it("can't be turned on there", async () => {
    const f = make({ config: {}, d: { platform: "win32" } });
    await f.wake.turnOn();
    expect(f.config.heyBubble).toBeUndefined();
    expect(f.microphone.ask).not.toHaveBeenCalled();
  });
});

describe("when it runs", () => {
  const ends: [string, (f: ReturnType<typeof make>) => void, (f: ReturnType<typeof make>) => void][] = [
    ["a lock", (f) => f.power.emit("lock-screen"), (f) => f.power.emit("unlock-screen")],
    ["sleep", (f) => f.power.emit("suspend"), (f) => f.power.emit("resume")],
    ["a change of user", (f) => f.power.emit("user-did-resign-active"), (f) => f.power.emit("user-did-become-active")],
    ["a call", (f) => f.companion.setCall(call), (f) => f.companion.setCall(null)],
    ["a recording", (f) => f.companion.setSignal({ recording: true }), (f) => f.companion.setSignal({ recording: false })],
  ];
  for (const [what, begin, over] of ends)
    it(`ends the helper at once for ${what}, and begins again when it's over`, () => {
      const f = make();
      f.child().hears();
      expect(f.companion.signal().listening).toBe(true);
      begin(f);
      expect(f.child().stdin.end).toHaveBeenCalled();
      expect(f.companion.signal().listening).toBe(false);
      expect(f.wake.state().listening).toBe(false);
      vi.advanceTimersByTime(60_000);
      expect(f.spawn).toHaveBeenCalledTimes(1);
      over(f);
      expect(f.spawn).toHaveBeenCalledTimes(2);
    });

  it("comes back only when every reason to be quiet is over", () => {
    const f = make();
    for (const [, begin] of ends) begin(f);
    for (const [, , over] of ends.slice(0, -1)) over(f);
    expect(f.spawn).toHaveBeenCalledTimes(1);
    ends.at(-1)![2](f);
    expect(f.spawn).toHaveBeenCalledTimes(2);
  });

  it("isn't unlocked by waking from sleep", () => {
    const f = make();
    f.power.emit("lock-screen");
    f.power.emit("suspend");
    f.power.emit("resume");
    expect(f.spawn).toHaveBeenCalledTimes(1);
    f.power.emit("unlock-screen");
    expect(f.spawn).toHaveBeenCalledTimes(2);
  });

  it("counts a Mac that is locked as it starts", () => {
    const f = make({ idle: "locked" });
    expect(f.spawn).not.toHaveBeenCalled();
    f.power.emit("unlock-screen");
    expect(f.spawn).toHaveBeenCalledTimes(1);
  });
});

describe("while other apps play sound", () => {
  const pauses = (f: ReturnType<typeof make>) => f.spawn.mock.calls.at(-1)![1].includes("--pause-for-sound");

  it("listens, until its person says otherwise, and keeps that", () => {
    expect(pauses(make())).toBe(false);
    const f = make({ config: { heyBubble: true, heyBubbleOverSound: false } });
    expect(pauses(f)).toBe(true);
    expect(f.wake.state().overSound).toBe(false);
  });

  it("begins a new helper when that changes, and none when it doesn't", () => {
    const f = make();
    const first = f.child();
    first.hears();
    f.wake.setOverSound(true);
    expect(f.spawn).toHaveBeenCalledTimes(1);
    expect(f.d.save).not.toHaveBeenCalled();
    f.wake.setOverSound(false);
    expect(f.config.heyBubbleOverSound).toBe(false);
    expect(f.d.save).toHaveBeenCalledOnce();
    expect(first.stdin.end).toHaveBeenCalled();
    expect(f.spawn).toHaveBeenCalledTimes(2);
    expect(pauses(f)).toBe(true);
    first.dies();
    first.say({ type: "woke" });
    expect(f.d.onWoke).not.toHaveBeenCalled();
    f.child().hears();
    f.wake.setOverSound(true);
    expect(f.spawn).toHaveBeenCalledTimes(3);
    expect(pauses(f)).toBe(false);
  });

  it("is kept, and starts nothing, while it's off or the Mac is locked", () => {
    const off = make({ config: {} });
    off.wake.setOverSound(false);
    expect(off.config).toEqual({ heyBubbleOverSound: false });
    expect(off.spawn).not.toHaveBeenCalled();
    const f = make();
    f.power.emit("lock-screen");
    f.wake.setOverSound(false);
    expect(f.spawn).toHaveBeenCalledTimes(1);
    f.power.emit("unlock-screen");
    expect(pauses(f)).toBe(true);
  });

  it("waits as long as before after a wake", () => {
    const f = make();
    f.child().say({ type: "woke" });
    f.wake.setOverSound(false);
    expect(f.spawn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3000);
    expect(f.spawn).toHaveBeenCalledTimes(2);
    expect(pauses(f)).toBe(true);
  });
});

describe("waking", () => {
  it("counts from the current helper, and listens again when no call began", () => {
    const f = make();
    f.child().hears();
    f.child().say({ type: "woke" });
    expect(f.d.onWoke).toHaveBeenCalledTimes(1);
    expect(f.companion.signal().listening).toBe(false);
    expect(f.child().stdin.end).toHaveBeenCalled();
    // it leaves by itself; that's no death
    f.child().emit("exit", 0, null);
    vi.advanceTimersByTime(2999);
    expect(f.spawn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(f.spawn).toHaveBeenCalledTimes(2);
    expect(f.logs).toEqual([]);
  });

  it("ignores a late woke from a helper that was ended", () => {
    const f = make();
    const first = f.child();
    first.hears();
    f.power.emit("lock-screen");
    first.say({ type: "woke" });
    expect(f.d.onWoke).not.toHaveBeenCalled();
    f.power.emit("unlock-screen");
    first.say({ type: "woke" });
    expect(f.d.onWoke).not.toHaveBeenCalled();
    f.child().say({ type: "woke" });
    expect(f.d.onWoke).toHaveBeenCalledTimes(1);
  });

  it("wakes at most once in three seconds", () => {
    let clock = 0;
    const f = make({ d: { now: () => clock } });
    f.child().say({ type: "woke" });
    // the next one is there after the wait, on a clock that hasn't moved that far
    vi.advanceTimersByTime(3000);
    clock = 2999;
    f.child().say({ type: "woke" });
    expect(f.d.onWoke).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3000);
    clock = 3000;
    f.child().say({ type: "woke" });
    expect(f.d.onWoke).toHaveBeenCalledTimes(2);
  });

  it("waits for a call that began before listening again", () => {
    const f = make();
    f.child().say({ type: "woke" });
    f.companion.setCall(call);
    vi.advanceTimersByTime(60_000);
    expect(f.spawn).toHaveBeenCalledTimes(1);
    f.companion.setCall(null);
    expect(f.spawn).toHaveBeenCalledTimes(2);
  });
});

describe("the sign and the row", () => {
  it("shows the sign only while the helper says it listens", () => {
    const f = make();
    expect(f.companion.signal().listening).toBe(false);
    f.child().say({ type: "ready", engine: "dictation", language: "en-US" });
    expect(f.companion.signal().listening).toBe(false);
    f.child().say({ type: "listening", on: true });
    expect(f.companion.signal().listening).toBe(true);
    for (const [why, note] of [["busy", "Another app is using the microphone"], ["speaking", "Waiting while Bubble AI plays sound"], ["playing", "Waiting while another app plays sound"], ["no-microphone", "No microphone to use"]]) {
      f.child().say({ type: "listening", on: false, why });
      expect(f.companion.signal().listening).toBe(false);
      expect(f.wake.state()).toMatchObject({ listening: false, note, problem: null });
      f.child().say({ type: "listening", on: true });
      expect(f.wake.state()).toMatchObject({ listening: true, note: null });
    }
  });

  it("says when the row changes, once per change", () => {
    const f = make();
    f.changed.mockClear();
    f.child().say({ type: "listening", on: true });
    f.child().say({ type: "listening", on: true });
    expect(f.changed).toHaveBeenCalledTimes(1);
  });

  const problems: [object, string, string][] = [
    [{ type: "error", code: "permission", message: "x" }, "Turn on Speech Recognition", "speech"],
    [{ type: "error", code: "microphone", message: "x" }, "Turn on the microphone", "microphone"],
    [{ type: "needs-language", language: "en-US" }, "English speech isn't on this Mac", "keyboard"],
  ];
  for (const [event, problem, pane] of problems)
    it(`says "${problem}", leads to its pane, and looks again now and then`, () => {
      const f = make();
      f.wake.fix();
      expect(f.d.openPane).not.toHaveBeenCalled();
      f.child().say(event);
      f.child().emit("exit", 1, null);
      expect(f.wake.state()).toMatchObject({ on: true, problem, fix: true, listening: false, note: null });
      f.wake.fix();
      expect(f.d.openPane).toHaveBeenCalledWith(pane);
      // not one of the three restarts: it said why, so it's tried again only now and then
      vi.advanceTimersByTime(29_999);
      expect(f.spawn).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      expect(f.spawn).toHaveBeenCalledTimes(2);
      expect(f.wake.state().problem).toBe(problem);
      f.child().hears();
      expect(f.wake.state()).toMatchObject({ problem: null, fix: false, listening: true });
    });

  it("has no pane to lead to on a Mac too old for it, and doesn't try again", () => {
    const f = make();
    f.child().say({ type: "error", code: "old", message: "x" });
    f.child().emit("exit", 1, null);
    expect(f.wake.state()).toMatchObject({ problem: "Needs macOS 14", fix: false });
    f.wake.fix();
    f.companion.setSignal({ watching: true });
    vi.advanceTimersByTime(120_000);
    expect(f.d.openPane).not.toHaveBeenCalled();
    expect(f.spawn).toHaveBeenCalledTimes(1);
  });

  it("says nothing of a problem once it's off", () => {
    const f = make();
    f.child().say({ type: "error", code: "microphone" });
    f.wake.turnOff();
    expect(f.wake.state()).toMatchObject({ on: false, problem: null, fix: false });
  });
});

describe("a helper that dies", () => {
  it("is started again after 1, 5 and 30 seconds, then no more until the switch is turned off and on", async () => {
    const f = make();
    for (const [wait, starts] of [[1000, 2], [5000, 3], [30_000, 4]]) {
      f.child().hears();
      f.child().dies();
      expect(f.companion.signal().listening).toBe(false);
      vi.advanceTimersByTime(wait - 1);
      expect(f.spawn).toHaveBeenCalledTimes(starts - 1);
      vi.advanceTimersByTime(1);
      expect(f.spawn).toHaveBeenCalledTimes(starts);
    }
    f.child().dies();
    expect(f.wake.state()).toMatchObject({ on: true, problem: "Stopped. Turn it off and on again", fix: false });
    // a lock and an unlock don't start it over
    f.power.emit("lock-screen");
    f.power.emit("unlock-screen");
    vi.advanceTimersByTime(600_000);
    expect(f.spawn).toHaveBeenCalledTimes(4);
    f.wake.turnOff();
    await f.wake.turnOn();
    expect(f.spawn).toHaveBeenCalledTimes(5);
    expect(f.wake.state().problem).toBeNull();
  });

  it("starts counting afresh after one that listened for a minute", () => {
    const f = make();
    for (let i = 0; i < 6; i++) {
      f.child().hears();
      vi.advanceTimersByTime(60_000);
      f.child().dies();
      vi.advanceTimersByTime(1000);
      expect(f.spawn).toHaveBeenCalledTimes(i + 2);
    }
    expect(f.wake.state().problem).toBeNull();
  });

  it("counts an error it can't go on after, and a helper that won't start, the same way", () => {
    const f = make();
    f.child().say({ type: "error", code: "recognition", message: "x" });
    expect(f.wake.state().problem).toBeNull();
    f.child().dies();
    vi.advanceTimersByTime(1000);
    expect(f.spawn).toHaveBeenCalledTimes(2);
    const broken = make({ d: { spawn: vi.fn(() => { throw new Error("ENOENT"); }) } });
    vi.advanceTimersByTime(36_000);
    expect(broken.d.spawn).toHaveBeenCalledTimes(4);
    expect(broken.wake.state().problem).toBe("Stopped. Turn it off and on again");
  });

  it("is one death when both error and exit are said", () => {
    const f = make();
    f.child().emit("error", new Error("EPIPE"));
    f.child().dies();
    vi.advanceTimersByTime(1000);
    expect(f.spawn).toHaveBeenCalledTimes(2);
  });
});

describe("what comes from the helper", () => {
  it("is only the listed events: nothing else does anything", () => {
    const f = make();
    f.child().hears();
    f.changed.mockClear();
    for (const line of [
      "not json", "null", "[]", '"woke"', "{}", { type: "partial", text: "secret words" }, { type: "final", text: "secret words" },
      { type: "Woke" }, { type: "listening", on: "false" }, { type: "error", code: "secret words", message: "secret words" },
    ]) f.child().say(line);
    expect(f.d.onWoke).not.toHaveBeenCalled();
    expect(f.changed).not.toHaveBeenCalled();
    expect(f.companion.signal().listening).toBe(true);
  });

  it("never has its text passed on or logged", () => {
    const f = make();
    f.child().say({ type: "ready", engine: "secret words", language: "secret words", heard: "secret words" });
    f.child().say({ type: "listening", on: false, why: "secret words" });
    expect(f.wake.state().note).toBeNull();
    f.child().say({ type: "error", code: "permission", message: "secret words" });
    f.child().say({ type: "needs-language", language: "secret words" });
    f.child().say({ type: "error", code: "recognition", message: "secret words" });
    f.child().emit("error", new Error("secret words"));
    expect(JSON.stringify([f.wake.state(), f.logs, f.changed.mock.calls, f.companion.signal()])).not.toContain("secret");
    // its own complaints aren't read at all
    expect(f.spawn.mock.calls[0][2]).toEqual({ stdio: ["pipe", "pipe", "ignore"] });
  });

  it("comes in whole lines, however it arrives, and endless ones are dropped", () => {
    const f = make();
    f.child().stdout.emit("data", '{"type":"wo');
    expect(f.d.onWoke).not.toHaveBeenCalled();
    f.child().stdout.emit("data", "x".repeat(5000));
    f.child().stdout.emit("data", '{"type":"listening","on":true}\n');
    expect(f.companion.signal().listening).toBe(true);
  });
});
