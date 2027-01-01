import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createListener, createSpeaker, resetSpeechOutput, type ListenCallbacks } from "../src/voice/providers.ts";

// During a live session the Mac app hides the window, and a hidden window's animation frames stop.
// Hearing you, the pause that ends a turn and the level of its voice must not depend on them.

let loud = false;
const frames = vi.fn(() => 1); // asked for, never run
class Recognition {
  onstart: (() => void) | null = null;
  onresult: unknown = null;
  onerror: unknown = null;
  onend: (() => void) | null = null;
  start() { this.onstart?.(); }
  abort() {}
}
const sources: { onended?: () => void }[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
  loud = false;
  vi.stubGlobal("requestAnimationFrame", frames);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("window", { SpeechRecognition: Recognition });
  vi.stubGlobal("navigator", { language: "en-US", mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } });
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.stubGlobal("AudioContext", class {
    state = "running";
    destination = {};
    resume = async () => {};
    close = async () => {};
    decodeAudioData = async () => ({});
    createAnalyser = () => ({ fftSize: 1024, connect() {}, getFloatTimeDomainData: (d: Float32Array) => d.fill(loud ? 0.08 : 0) });
    createMediaStreamSource = () => ({ connect() {} });
    createBufferSource = () => { const s = { buffer: null, playbackRate: { value: 1 }, connect() {}, start() {}, stop() {}, onended: undefined as (() => void) | undefined }; sources.push(s); return s; };
  });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([1]))));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("in a hidden window", () => {
  it("hears you begin, and ends your turn after the same short pause", async () => {
    const cb: ListenCallbacks = { partial: vi.fn(), final: vi.fn(), level: vi.fn(), activity: vi.fn(), error: vi.fn() };
    const listener = createListener({ listen: "device", openaiKey: "" }, cb);
    await listener.start();
    loud = true;
    await vi.advanceTimersByTimeAsync(96);
    expect(cb.activity).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(32);
    expect(cb.activity).toHaveBeenLastCalledWith(true);
    expect(cb.level).toHaveBeenLastCalledWith(expect.closeTo(0.56, 2));
    loud = false;
    await vi.advanceTimersByTimeAsync(540);
    expect(cb.activity).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(32);
    expect(cb.activity).toHaveBeenLastCalledWith(false);
    listener.stop();
    expect(frames).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps its voice's level moving while it talks, and stops reading it after", async () => {
    loud = true;
    const level = vi.fn();
    const speaking = createSpeaker("openai", {}, "hidden").speak("Your table is booked for four tonight.", level);
    await vi.advanceTimersByTimeAsync(100);
    expect(level.mock.calls.filter(([v]) => v > 0).length).toBeGreaterThan(3);
    sources.at(-1)!.onended!();
    await speaking;
    level.mockClear();
    await vi.advanceTimersByTimeAsync(100);
    expect(level).not.toHaveBeenCalled();
    expect(frames).not.toHaveBeenCalled();
    resetSpeechOutput(); // the one thing still due is putting the page's output to sleep
    expect(vi.getTimerCount()).toBe(0);
  });
});
