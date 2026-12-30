import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompanionSignal } from "./desktop.ts";

const h = vi.hoisted(() => ({ effects: [] as (() => any)[], sets: [] as any[] }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (fn: () => any) => { h.effects.push(fn); },
  useState: (value: unknown) => [value, (next: unknown) => { h.sets.push(next); }],
}));

const { callReport, callWords, useCompanionCall, useCompanionSignal, REPORT_EVERY } = await import("./companion.ts");
const { useLive } = await import("./voice/live.ts");
const { INITIAL_CALL } = await import("./voice/call.ts");

const on = { agentId: "ada", channelId: "c1", mention: false, id: 1 };
const state = (patch: object = {}) => ({ ...INITIAL_CALL, ready: true, phase: "listening" as const, startedAt: 100, ...patch });
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("the call as the app is told it", () => {
  it("is nothing without a call", () => expect(callReport({ call: null, state: state() })).toBeNull());
  it("is connecting before the call says anything", () => {
    expect(callReport({ call: on, state: null })).toEqual({ agentId: "ada", channelId: "c1", phase: "connecting", level: 0, line: "", muted: false, startedAt: null });
  });
  it("is how loud whoever talks is, in steps of 0.05, and nothing while muted", () => {
    expect(callReport({ call: on, state: state({ micLevel: 0.12, speechLevel: 0.63 }) })!.level).toBe(0.65);
    expect(callReport({ call: on, state: state({ micLevel: 4 }) })!.level).toBe(1);
    expect(callReport({ call: on, state: state({ micLevel: 0.5, muted: true }) })!.level).toBe(0);
  });
  it("says what it's saying or doing, or what's wrong, on one line", () => {
    const line = (patch: object) => callReport({ call: on, state: state(patch) })!.line;
    expect(line({ phase: "speaking", agentCaption: "Two of\nthem  went up." })).toBe("Two of them went up.");
    expect(line({ phase: "working", activity: "Searching the web", agentCaption: "old" })).toBe("Searching the web");
    expect(line({ phase: "error", error: "Can't hear you" })).toBe("Can't hear you");
    expect(line({ phase: "listening", agentCaption: "old" })).toBe("");
  });
  it("names the phase when there's nothing to say", () => {
    expect((["connecting", "muted", "listening", "hearing", "thinking", "working", "speaking", "error"] as const).map((phase) => callWords({ line: "", phase }))).toEqual(["Connecting", "Muted", "Listening", "Listening", "Thinking", "Working", "Speaking", "Call problem"]);
    expect(callWords({ line: "Reading prices", phase: "working" })).toBe("Reading prices");
  });
});

describe("the main window reporting the call", () => {
  let said: unknown[];
  let command: ((type: "mute" | "end") => void) | undefined;
  let replaced: string[];
  let stopCommands: ReturnType<typeof vi.fn>;
  let stop: (() => void) | undefined;

  const report = (enabled = true) => {
    h.effects = [];
    useCompanionCall(enabled);
    stop = h.effects[0]();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    said = [];
    replaced = [];
    stopCommands = vi.fn();
    command = undefined;
    useLive.setState({ call: null, state: null, controls: null });
    vi.stubGlobal("window", { wispDesktop: { companion: { call: (c: unknown) => said.push(c), onCommand: (fn: typeof command) => { command = fn; return stopCommands; } } } });
    vi.stubGlobal("location", { hash: "#/c/c1", replace: (u: string) => replaced.push(u) });
  });
  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("says there's none, then the call as it changes, at most every 100 ms, and never the same twice", () => {
    report();
    expect(said).toEqual([null]);
    vi.advanceTimersByTime(REPORT_EVERY);
    useLive.setState({ call: on, state: state() });
    expect(said).toHaveLength(2);
    expect(said[1]).toMatchObject({ phase: "listening", level: 0 });
    // many changes inside 100 ms are said once, as they are at the end of it
    for (const micLevel of [0.2, 0.4, 0.6, 0.8]) useLive.setState({ state: state({ micLevel }) });
    expect(said).toHaveLength(2);
    vi.advanceTimersByTime(REPORT_EVERY);
    expect(said).toHaveLength(3);
    expect(said[2]).toMatchObject({ level: 0.8 });
    // a change too small to say says nothing
    useLive.setState({ state: state({ micLevel: 0.81 }) });
    vi.advanceTimersByTime(REPORT_EVERY * 3);
    expect(said).toHaveLength(3);
    // seconds and lines change nothing the app is told
    useLive.setState({ seconds: 4 });
    vi.advanceTimersByTime(REPORT_EVERY);
    expect(said).toHaveLength(3);
    useLive.setState({ call: null, state: null });
    vi.advanceTimersByTime(REPORT_EVERY);
    expect(said.at(-1)).toBeNull();
  });

  it("says nothing more once it stops, and clears a call it had said", () => {
    report();
    useLive.setState({ call: on, state: state() });
    vi.advanceTimersByTime(REPORT_EVERY);
    stop!();
    stop = undefined;
    expect(said.at(-1)).toBeNull();
    expect(stopCommands).toHaveBeenCalledOnce();
    const count = said.length;
    useLive.setState({ state: state({ micLevel: 1 }) });
    vi.advanceTimersByTime(REPORT_EVERY * 2);
    expect(said).toHaveLength(count);
  });

  it("mutes and ends the call when asked, leaving the call's own page for its chat", () => {
    const mute = vi.fn();
    report();
    useLive.setState({ call: on, state: state(), controls: { mute } as any });
    command!("mute");
    expect(mute).toHaveBeenCalledOnce();
    expect(useLive.getState().call).not.toBeNull();
    (location as any).hash = "#/c/c1/call";
    command!("end");
    expect(useLive.getState().call).toBeNull();
    expect(replaced).toEqual(["#/c/c1"]);
  });

  it("ends a call without moving a window that's elsewhere, and ignores commands with no call", () => {
    report();
    command!("end");
    command!("mute");
    useLive.setState({ call: on, state: state() });
    (location as any).hash = "#/c/other";
    command!("end");
    expect(replaced).toEqual([]);
  });

  it("does nothing in a small window, or without the desktop app's bridge", () => {
    report(false);
    expect(said).toEqual([]);
    vi.stubGlobal("window", {});
    report(true);
    expect(said).toEqual([]);
  });
});

describe("what's going on, from the app", () => {
  const signal: CompanionSignal = { watching: true, acting: false, recording: false, paused: false, call: null };
  let push: (s: CompanionSignal) => void;

  beforeEach(() => {
    h.effects = [];
    h.sets = [];
  });
  afterEach(() => vi.unstubAllGlobals());

  const hear = (state: () => Promise<CompanionSignal | null>) => {
    const off = vi.fn();
    vi.stubGlobal("window", { wispDesktop: { companion: { state, onSignal: (fn: typeof push) => { push = fn; return off; } } } });
    useCompanionSignal();
    return { stop: h.effects[0]() as () => void, off };
  };

  it("asks once, then hears each change, until it goes", async () => {
    const { stop, off } = hear(async () => signal);
    await flush();
    expect(h.sets).toEqual([signal]);
    push({ ...signal, watching: false });
    expect(h.sets.at(-1)).toMatchObject({ watching: false });
    stop();
    expect(off).toHaveBeenCalledOnce();
    push(signal);
    expect(h.sets).toHaveLength(2);
  });

  it("keeps a change that came before the first answer", async () => {
    let answer!: (s: CompanionSignal) => void;
    hear(() => new Promise((r) => (answer = r)));
    push({ ...signal, acting: true });
    answer(signal);
    await flush();
    expect(h.sets).toEqual([{ ...signal, acting: true }]);
  });

  it("is nothing outside the desktop app", () => {
    vi.stubGlobal("window", {});
    expect(useCompanionSignal()).toBeNull();
    expect(h.effects[0]()).toBeUndefined();
  });
});
