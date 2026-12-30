import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const { createCompanion } = createRequire(import.meta.url)("../src/companion.cjs");

const call = { agentId: "scout", channelId: "dm-scout", phase: "speaking", level: 0.5, line: "Reading the prices", muted: false, startedAt: 1_700_000_000_000 };
const quiet = { watching: false, acting: false, recording: false, sessionPaused: false, listening: false, paused: false, call: null };

describe("what's going on on this computer", () => {
  it("takes any part of the signs, only booleans, and says each real change once", () => {
    const send = vi.fn();
    const companion = createCompanion({ send });
    expect(companion.signal()).toEqual(quiet);
    companion.setSignal({ watching: true });
    companion.setSignal({ acting: "yes", recording: 1 });
    companion.setSignal({ watching: true, acting: false });
    companion.setSignal();
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith({ ...quiet, watching: true });
    companion.setSignal({ acting: true, watching: false });
    companion.setPaused("yes");
    companion.setPaused(true);
    companion.setPaused(true);
    expect(companion.signal()).toEqual({ ...quiet, acting: true, paused: true });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("holds the sign for an open microphone with the others", () => {
    const send = vi.fn();
    const companion = createCompanion({ send });
    companion.setSignal({ listening: true });
    companion.setSignal({ listening: "no" });
    companion.setSignal({ watching: true });
    expect(companion.signal()).toEqual({ ...quiet, listening: true, watching: true });
    companion.setSignal({ listening: false });
    expect(send).toHaveBeenLastCalledWith({ ...quiet, watching: true });
  });

  it("checks every field of the call a page reports, and keeps only those", () => {
    const companion = createCompanion({ send: vi.fn() });
    companion.setCall({ ...call, level: 3, line: "Checking\n\tsupplier\u0007 prices", extra: "dropped" });
    expect(companion.signal().call).toEqual({ ...call, level: 1, line: "Checking supplier prices" });
    companion.setCall({ ...call, level: -1, startedAt: null, line: "x".repeat(300) });
    expect(companion.signal().call).toMatchObject({ level: 0, startedAt: null });
    expect(companion.signal().call.line).toHaveLength(200);
  });

  it("treats nothing, or anything malformed, as no call", () => {
    const companion = createCompanion({ send: vi.fn() });
    const bad = [
      null, undefined, "call", [], { ...call, agentId: "" }, { ...call, agentId: "a b" }, { ...call, channelId: "a\u0000" },
      { ...call, channelId: "x".repeat(201) }, { ...call, phase: "dancing" }, { ...call, level: Number.NaN }, { ...call, level: "1" },
      { ...call, line: 4 }, { ...call, muted: "no" }, { ...call, startedAt: undefined }, { ...call, startedAt: Infinity },
    ];
    for (const value of bad) {
      companion.setCall(call);
      expect(companion.signal().call).not.toBeNull();
      companion.setCall(value);
      expect(companion.signal().call).toBeNull();
    }
  });

  it("tells each listener until it stops, and hands out copies", () => {
    const companion = createCompanion();
    const heard = vi.fn((signal: any) => { if (signal.call) signal.call.line = "changed by a listener"; });
    const stop = companion.onChange(heard);
    companion.setCall(call);
    companion.setCall({ ...call });
    expect(heard).toHaveBeenCalledOnce();
    expect(companion.signal().call.line).toBe(call.line);
    stop();
    companion.setCall(null);
    expect(heard).toHaveBeenCalledOnce();
  });
});
