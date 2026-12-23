import { afterEach, describe, expect, it, vi } from "vitest";
import { createListener, createSpeaker, resetNeuralForTests, type ListenCallbacks } from "../src/voice/providers.ts";
import { listenOnMac, type ListenBridge, type ListenEvent } from "../src/voice/native.ts";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); resetNeuralForTests(); });

type FakeVoice = { name: string; lang: string; voiceURI: string; localService: boolean; default: boolean };
const voice = (name: string, localService: boolean, lang = "en-US"): FakeVoice => ({ name, lang, voiceURI: name, localService, default: false });

/** A browser whose speech synthesis finishes every utterance at once and records who spoke. */
function speech(voices: FakeVoice[], online: boolean) {
  const spoken: { text: string; voice: FakeVoice | null }[] = [];
  const synthesis = {
    getVoices: () => voices,
    cancel: vi.fn(),
    speak: vi.fn((u: { text: string; voice: FakeVoice | null; onend?: () => void }) => { spoken.push({ text: u.text, voice: u.voice }); queueMicrotask(() => u.onend?.()); }),
  };
  vi.stubGlobal("window", { speechSynthesis: synthesis });
  vi.stubGlobal("navigator", { language: "en-US", onLine: online });
  vi.stubGlobal("SpeechSynthesisUtterance", class { voice: unknown = null; lang = ""; rate = 1; constructor(public text: string) {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  return { spoken, synthesis };
}
const online = voice("Samantha (Online) (Natural)", false), local = voice("Alex Local", true);

describe("neural engine falling back to this device's voice", () => {
  it("offline, picks a local voice over an Online/Natural remote one", async () => {
    const { spoken } = speech([online, local], false);
    await createSpeaker("neural", {}, "pip").speak("Hello there.", () => {});
    expect(spoken).toHaveLength(1);
    expect(spoken[0].voice?.name).toBe("Alex Local");
  });
  it("offline, ignores a saved voice that is remote", async () => {
    const { spoken } = speech([online, local], false);
    await createSpeaker("neural", { device: online.voiceURI }, "pip").speak("Hello there.", () => {});
    expect(spoken[0].voice?.name).toBe("Alex Local");
  });
  it("offline, still honors a saved voice that is local", async () => {
    const other = voice("Zed Local", true);
    const { spoken } = speech([online, local, other], false);
    await createSpeaker("neural", { device: other.voiceURI }, "pip").speak("Hello there.", () => {});
    expect(spoken[0].voice?.name).toBe("Zed Local");
  });
  it("when natural voices fail mid-reply, the rest is spoken with a local voice", async () => {
    const { spoken } = speech([online, local], true);
    vi.stubGlobal("AudioContext", class {
      state = "running"; destination = {};
      resume = async () => {}; close = async () => {};
      createAnalyser = () => ({ fftSize: 512, connect: vi.fn(), getFloatTimeDomainData: (d: Float32Array) => d.fill(0) });
    });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    await createSpeaker("neural", { device: online.voiceURI }, "pip", () => 1, { clips: undefined }).speak("Hello there.", () => {});
    expect(spoken.length).toBeGreaterThan(0);
    expect(spoken.every((s) => s.voice?.localService === true)).toBe(true);
  });
  it("with voices but none local, rejects clearly and never speaks with a remote voice", async () => {
    const { spoken, synthesis } = speech([online, voice("Other Online", false)], false);
    await expect(createSpeaker("neural", { device: online.voiceURI }, "pip").speak("Hello there.", () => {})).rejects.toThrow("no offline voice");
    expect(synthesis.speak).not.toHaveBeenCalled();
    expect(spoken).toHaveLength(0);
  });
  it("with no voices loaded yet, lets the browser use its default", async () => {
    const { spoken } = speech([], false);
    await createSpeaker("neural", {}, "pip").speak("Hello there.", () => {});
    expect(spoken[0].voice).toBeNull();
  });
  it("the plain device engine still prefers the Online/Natural voice and honors a saved remote one", async () => {
    let s = speech([online, local], false);
    await createSpeaker("device", {}, "pip").speak("Hello there.", () => {});
    expect(s.spoken[0].voice?.name).toBe("Samantha (Online) (Natural)");
    s = speech([online, local], false);
    await createSpeaker("device", { device: online.voiceURI }, "pip").speak("Hello there.", () => {});
    expect(s.spoken[0].voice?.name).toBe("Samantha (Online) (Natural)");
  });
});

/* ---------- native listening hung up before the Mac is ready ---------- */

function fakeBridge(startNow = true) {
  let onEvent: ((e: ListenEvent) => void) | undefined;
  let release!: (v: { id: number } | null) => void;
  const unsubscribe = vi.fn();
  const bridge: ListenBridge = {
    start: vi.fn(() => (startNow ? Promise.resolve({ id: 7 }) : new Promise<{ id: number } | null>((r) => { release = r; }))),
    audio: vi.fn(async () => true),
    stop: vi.fn(),
    onEvent: vi.fn((fn) => { onEvent = fn; return unsubscribe; }),
  };
  return { bridge, unsubscribe, release: (v: { id: number } | null) => release(v), emit: (e: ListenEvent) => onEvent?.(e) };
}
const callbacks = (): ListenCallbacks => ({ partial: vi.fn(), final: vi.fn(), level: vi.fn(), activity: vi.fn(), error: vi.fn() });
function macBrowser(bridge: ListenBridge) {
  vi.useFakeTimers();
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] };
  vi.stubGlobal("window", { wispDesktop: { listen: bridge } });
  vi.stubGlobal("navigator", { language: "en-US", mediaDevices: { getUserMedia: vi.fn(async () => stream) } });
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("AudioContext", class {
    resume = async () => {}; close = async () => {};
    createAnalyser = () => ({ fftSize: 1024, getFloatTimeDomainData: (d: Float32Array) => d.fill(0) });
    createMediaStreamSource = () => ({ connect: vi.fn() });
  });
  return stream;
}

describe("native listening hung up while the Mac isn't ready yet", () => {
  it("stops the Mac session at once when the call hangs up before 'ready'", async () => {
    const fake = fakeBridge();
    macBrowser(fake.bridge);
    const cb = callbacks(), listener = createListener({ listen: "device", openaiKey: "" }, cb);
    let settled = false;
    const starting = listener.start().then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.bridge.start).toHaveBeenCalled();
    expect(fake.bridge.stop).not.toHaveBeenCalled();
    listener.stop();
    expect(fake.bridge.stop).toHaveBeenCalledWith(7);
    expect(fake.unsubscribe).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    await starting;
    expect(settled).toBe(true);
    expect(cb.error).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(cb.error).not.toHaveBeenCalled();
  });
  it("listenOnMac stops a session whose start() was still pending when aborted, as soon as it resolves", async () => {
    vi.useFakeTimers();
    const fake = fakeBridge(false);
    const abort = new AbortController();
    const result = listenOnMac({
      bridge: fake.bridge, stream: {} as MediaStream, language: "en-US", alive: () => true,
      partial: vi.fn(), final: vi.fn(), fail: vi.fn(), signal: abort.signal,
    } as Parameters<typeof listenOnMac>[0]);
    await vi.advanceTimersByTimeAsync(0);
    abort.abort();
    expect(fake.unsubscribe).toHaveBeenCalled();
    fake.release({ id: 9 });
    await result;
    expect(fake.bridge.stop).toHaveBeenCalledWith(9);
    expect(fake.bridge.audio).not.toHaveBeenCalled();
  });
});
