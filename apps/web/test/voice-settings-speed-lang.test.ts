import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NEURAL_VOICES, neuralVoicesFor } from "@bubble-ai/core";
import { SpeechClips } from "../src/voice/playback.ts";
import {
  createListener, createSpeaker, markNeuralDown, NEURAL_RETRY_MS, neuralAvailable, neuralVoiceFor, resetNeuralForTests,
  type ListenCallbacks,
} from "../src/voice/providers.ts";
import { isNovelty, recommendVoices, type VoiceInfo } from "../src/voice/VoicePicker.tsx";
import { SpeedControl } from "../src/voice/SpeedControl.tsx";

vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

afterEach(() => { resetNeuralForTests(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const TWO = "The meeting moved to Friday at ten. I told Sam and updated the invite.";
const FIRST = "The meeting moved to Friday at ten.", SECOND = "I told Sam and updated the invite.";
const guIds = neuralVoicesFor("gu-IN").map((x) => x.id);
const frIds = neuralVoicesFor("fr-FR").map((x) => x.id);

interface Utterance { text: string; voice: { name: string } | null; lang: string; rate?: number; onend?: () => void; onstart?: () => void; onerror?: unknown; onboundary?: unknown }
interface FakeVoice { name: string; lang: string; voiceURI: string; localService?: boolean }
const fv = (name: string, lang: string): FakeVoice => ({ name, lang, voiceURI: name, localService: true });

/** Browser speech + audio + fetch stubs. Device utterances end by themselves unless `hold`. */
function env(o: { voices?: FakeVoice[]; navLang?: string; online?: boolean; hold?: boolean; fetchFor?: (body: Record<string, unknown>) => Response } = {}) {
  const utterances: Utterance[] = [];
  const synthesis = {
    getVoices: () => o.voices ?? [],
    speak: vi.fn((u: Utterance) => { utterances.push(u); if (!o.hold) queueMicrotask(() => u.onend?.()); }),
    cancel: vi.fn(),
  };
  vi.stubGlobal("window", { speechSynthesis: synthesis });
  vi.stubGlobal("navigator", { language: o.navLang ?? "en-US", onLine: o.online ?? true });
  vi.stubGlobal("SpeechSynthesisUtterance", class { voice: unknown = null; lang = ""; constructor(public text: string) {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const sources: { playbackRate: { value: number } }[] = [];
  vi.stubGlobal("AudioContext", class {
    state = "running"; destination = {};
    resume = async () => {};
    close = vi.fn(async () => { this.state = "closed"; });
    decodeAudioData = async () => ({});
    createAnalyser = () => ({ fftSize: 512, connect() {}, getFloatTimeDomainData: (d: Float32Array) => d.fill(0) });
    createBufferSource = () => {
      const s = { buffer: null, playbackRate: { value: 1 }, connect() {}, disconnect() {}, stop() {}, onended: undefined as (() => void) | undefined, start() { queueMicrotask(() => s.onended?.()); } };
      sources.push(s); return s;
    };
  });
  const bodies: Record<string, unknown>[] = [];
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    bodies.push(body);
    return o.fetchFor ? o.fetchFor(body) : new Response(new Uint8Array([1]));
  });
  vi.stubGlobal("fetch", fetcher);
  return { utterances, synthesis, sources, bodies, fetcher };
}
const mk = (engine: Parameters<typeof createSpeaker>[0], voices: Parameters<typeof createSpeaker>[1] = {}, speed: () => number = () => 1, language = "") =>
  createSpeaker(engine, voices, "seed", speed, { clips: new SpeechClips<ArrayBuffer>(), language: () => language });

describe("speed reaches each engine", () => {
  it("openai: speed is in the request at 1.3, absent at 1, playbackRate stays 1", async () => {
    const t = env();
    await mk("openai", {}, () => 1.3).speak(FIRST, vi.fn());
    expect(t.bodies[0]).toMatchObject({ kind: "speak", provider: "openai", speed: 1.3 });
    expect(t.sources[0].playbackRate.value).toBe(1);
    await mk("openai", {}, () => 1).speak(FIRST, vi.fn());
    expect(t.bodies[1]).not.toHaveProperty("speed");
    expect(t.sources[1].playbackRate.value).toBe(1);
  });
  it("neural: provider neural, speed 1.5, a catalog voice for the language, playbackRate 1", async () => {
    const t = env();
    await mk("neural", {}, () => 1.5, "fr-FR").speak(FIRST, vi.fn());
    expect(t.bodies[0]).toMatchObject({ kind: "speak", provider: "neural", speed: 1.5 });
    expect(frIds).toContain(t.bodies[0].voice);
    expect(t.sources[0].playbackRate.value).toBe(1);
  });
  it("elevenlabs: no speed in the request, playbackRate 1.75", async () => {
    const t = env();
    await mk("elevenlabs", {}, () => 1.75).speak(FIRST, vi.fn());
    expect(t.bodies[0]).toMatchObject({ provider: "elevenlabs" });
    expect(t.bodies[0]).not.toHaveProperty("speed");
    expect(t.sources[0].playbackRate.value).toBe(1.75);
  });
  it("device: utterance.rate 0.75 and 2", async () => {
    const t = env();
    await mk("device", {}, () => 0.75).speak("Hi", vi.fn());
    await mk("device", {}, () => 2).speak("Hi", vi.fn());
    expect(t.utterances.map((u) => u.rate)).toEqual([0.75, 2]);
  });
  it("speed is read per speak: a change between speaks is heard on the next", async () => {
    const t = env();
    let speed = 1;
    const speaker = mk("device", {}, () => speed);
    await speaker.speak("One", vi.fn());
    speed = 1.5;
    await speaker.speak("Two", vi.fn());
    expect(t.utterances.map((u) => u.rate)).toEqual([1, 1.5]);
    const cloud = mk("openai", {}, () => speed);
    await cloud.speak(FIRST, vi.fn());
    speed = 1.15;
    await cloud.speak(SECOND, vi.fn());
    expect(t.bodies[0].speed).toBe(1.5);
    expect(t.bodies[1].speed).toBe(1.15);
  });
  it("clamps out-of-range speeds", async () => {
    const t = env();
    await mk("device", {}, () => 5).speak("Hi", vi.fn());
    await mk("device", {}, () => 0.1).speak("Hi", vi.fn());
    expect(t.utterances.map((u) => u.rate)).toEqual([2, 0.75]);
    await mk("openai", {}, () => 5).speak(FIRST, vi.fn());
    expect(t.bodies[0].speed).toBe(2);
    await mk("elevenlabs", {}, () => 5).speak(FIRST, vi.fn());
    expect(t.sources[1].playbackRate.value).toBe(2);
  });
  it("the cache key includes the speed: same text at two speeds fetches twice, at one speed once", async () => {
    const t = env();
    let speed = 1.3;
    const speaker = mk("openai", {}, () => speed);
    await speaker.speak(FIRST, vi.fn());
    await speaker.speak(FIRST, vi.fn());
    expect(t.fetcher).toHaveBeenCalledTimes(1);
    speed = 1.5;
    await speaker.speak(FIRST, vi.fn());
    expect(t.fetcher).toHaveBeenCalledTimes(2);
    expect(t.bodies.map((b) => b.speed)).toEqual([1.3, 1.5]);
  });
});

describe("language for speaking", () => {
  const voices = [fv("Samantha", "en-US"), fv("Lekha", "hi-IN"), fv("Zarvox", "en-US"), fv("Ava (Premium)", "en-US")];
  it("device: a Hindi call uses the Hindi voice and tags the utterance hi-IN", async () => {
    const t = env({ voices });
    await mk("device", {}, () => 1, "hi-IN").speak("नमस्ते", vi.fn());
    expect(t.utterances[0].voice?.name).toBe("Lekha");
    expect(t.utterances[0].lang).toBe("hi-IN");
  });
  it("device: no call language follows the browser's, and never picks a novelty voice", async () => {
    for (const seed of ["a", "b", "c", "d", "e", "f"]) {
      const t = env({ voices, navLang: "en-US" });
      await createSpeaker("device", {}, seed, () => 1, { clips: new SpeechClips<ArrayBuffer>(), language: () => "" }).speak("Hi", vi.fn());
      const name = t.utterances[0].voice?.name;
      expect(["Samantha", "Ava (Premium)"]).toContain(name);
      expect(t.utterances[0].lang).toBe("en-US");
      vi.unstubAllGlobals();
    }
  });
  it("device: a saved voice wins even when robotic", async () => {
    const t = env({ voices });
    await mk("device", { device: "Zarvox" } as never, () => 1, "en-US").speak("Hi", vi.fn());
    expect(t.utterances[0].voice?.name).toBe("Zarvox");
  });
  it("neural: gu-IN picks a gu-IN catalog voice", async () => {
    const t = env();
    await mk("neural", {}, () => 1, "gu-IN").speak(FIRST, vi.fn());
    expect(guIds).toContain(t.bodies[0].voice);
  });
  it("neural: a saved en-US voice is replaced by a French one for fr-FR", async () => {
    const t = env();
    await mk("neural", { neural: "en-US-AriaNeural" } as never, () => 1, "fr-FR").speak(FIRST, vi.fn());
    expect(frIds).toContain(t.bodies[0].voice);
  });
  it("neural: with no call language a saved en-GB voice is kept when the browser is en-GB", async () => {
    const t = env({ navLang: "en-GB" });
    await mk("neural", { neural: "en-GB-RyanNeural" } as never, () => 1, "").speak(FIRST, vi.fn());
    expect(t.bodies[0].voice).toBe("en-GB-RyanNeural");
  });
});

describe("natural voices fall back to this device", () => {
  const fail = () => new Response("", { status: 502 });
  it("offline: no request at all, the device speaks", async () => {
    const t = env({ online: false, voices: [fv("Alex Local", "en-US")] });
    expect(neuralAvailable()).toBe(false);
    await mk("neural").speak(TWO, vi.fn());
    expect(t.fetcher).not.toHaveBeenCalled();
    expect(t.utterances.map((u) => u.text)).toEqual([TWO]);
  });
  it("a failed first piece speaks the whole text on the device, then skips the network for 60 s", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    const t = env({ voices: [fv("Alex Local", "en-US")], fetchFor: fail });
    const speaker = mk("neural");
    await speaker.speak(TWO, vi.fn());
    expect(t.utterances.map((u) => u.text).join(" ")).toBe(TWO);
    const calls = t.fetcher.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    expect(neuralAvailable()).toBe(false);
    vi.setSystemTime(1_000_000 + NEURAL_RETRY_MS - 1);
    await speaker.speak(TWO, vi.fn());
    expect(t.fetcher).toHaveBeenCalledTimes(calls);
    expect(t.utterances.length).toBeGreaterThan(1);
    vi.setSystemTime(1_000_000 + NEURAL_RETRY_MS + 1);
    expect(neuralAvailable()).toBe(true);
    await speaker.speak(TWO, vi.fn());
    expect(t.fetcher.mock.calls.length).toBeGreaterThan(calls);
  });
  it("neuralAvailable / markNeuralDown boundaries", () => {
    env();
    expect(neuralAvailable(0)).toBe(true);
    markNeuralDown(1000);
    expect(neuralAvailable(1000)).toBe(false);
    expect(neuralAvailable(1000 + NEURAL_RETRY_MS - 1)).toBe(false);
    expect(neuralAvailable(1000 + NEURAL_RETRY_MS)).toBe(true);
    resetNeuralForTests();
    expect(neuralAvailable(1001)).toBe(true);
  });
  it("a failure on the second piece: the first plays from the network, the rest on the device", async () => {
    const t = env({ voices: [fv("Alex Local", "en-US")], fetchFor: (b) => (b.text === SECOND ? fail() : new Response(new Uint8Array([1]))) });
    await mk("neural").speak(TWO, vi.fn());
    expect(t.sources).toHaveLength(1);
    expect(t.utterances.map((u) => u.text)).toEqual([SECOND]);
    expect(neuralAvailable()).toBe(false);
  });
  it("cancel during the device fallback cancels speechSynthesis and settles speak", async () => {
    const t = env({ hold: true, voices: [fv("Alex Local", "en-US")], fetchFor: fail });
    const speaker = mk("neural");
    const speaking = speaker.speak(TWO, vi.fn());
    await vi.waitFor(() => expect(t.synthesis.speak).toHaveBeenCalled());
    speaker.cancel();
    await expect(speaking).resolves.toBeUndefined();
    expect(t.synthesis.cancel).toHaveBeenCalled();
  });
  it("openai failures are not rescued by the device", async () => {
    const t = env({ fetchFor: fail });
    await expect(mk("openai").speak(FIRST, vi.fn())).rejects.toThrow();
    expect(t.synthesis.speak).not.toHaveBeenCalled();
    expect(neuralAvailable()).toBe(true);
  });
});

describe("listening language (OpenAI)", () => {
  async function turn(language: string) {
    vi.useFakeTimers();
    let frame: (() => void) | undefined, loud = false, clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { language: "en-US", mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })) } });
    vi.stubGlobal("requestAnimationFrame", (fn: () => void) => { frame = fn; return 1; });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("AudioContext", class {
      resume = async () => {};
      close = async () => {};
      createAnalyser = () => ({ fftSize: 1024, getFloatTimeDomainData: (d: Float32Array) => d.fill(loud ? 0.08 : 0) });
      createMediaStreamSource = () => ({ connect() {} });
    });
    class Recorder {
      static isTypeSupported = (type: string) => type === "audio/mp4";
      state = "inactive";
      ondataavailable?: (e: { data: Blob }) => void;
      onstop?: () => void;
      start() { this.state = "recording"; }
      stop() { this.state = "inactive"; this.ondataavailable?.({ data: new Blob(["audio"]) }); this.onstop?.(); }
    }
    vi.stubGlobal("MediaRecorder", Recorder);
    const fetcher = vi.fn(async (_u: string, _i: RequestInit) => new Response(JSON.stringify({ text: "hello" })));
    vi.stubGlobal("fetch", fetcher);
    const cb: ListenCallbacks = { partial: vi.fn(), final: vi.fn(), level: vi.fn(), activity: vi.fn(), error: vi.fn() };
    const listener = createListener({ listen: "openai", openaiKey: "x" }, cb, () => language);
    await listener.start();
    loud = true; clock = 10; frame?.(); clock = 140; frame?.();
    loud = false; clock = 900; frame?.();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    listener.stop();
    expect(fetcher).toHaveBeenCalledOnce();
    return JSON.parse(fetcher.mock.calls[0][1].body as string) as Record<string, unknown>;
  }
  it("sends the two-letter language from a regional tag", async () => {
    expect(await turn("gu-IN")).toMatchObject({ kind: "listen", language: "gu" });
  });
  it("omits the language when none is chosen", async () => {
    expect(await turn("")).not.toHaveProperty("language");
  });
});

describe("neuralVoiceFor", () => {
  it("keeps a saved voice that speaks the language", () => {
    expect(neuralVoiceFor("en-GB-RyanNeural", "en-GB", "s")).toBe("en-GB-RyanNeural");
    expect(neuralVoiceFor("en-GB-RyanNeural", "en-US", "s")).toBe("en-GB-RyanNeural"); // same base language
    expect(neuralVoiceFor("hi-IN-SwaraNeural", "hi", "s")).toBe("hi-IN-SwaraNeural");
    expect(neuralVoiceFor("en-US-AriaNeural", "", "s")).toBe("en-US-AriaNeural"); // empty matches everything
  });
  it("replaces a saved voice for another language", () => {
    expect(frIds).toContain(neuralVoiceFor("en-US-AriaNeural", "fr-FR", "s"));
    expect(guIds).toContain(neuralVoiceFor("hi-IN-SwaraNeural", "gu-IN", "s"));
  });
  it("replaces an unknown or missing saved voice with a stable default", () => {
    for (const saved of [undefined, "", "en-US-NopeNeural", "Samantha"]) {
      const id = neuralVoiceFor(saved, "de-DE", "agent-1");
      expect(NEURAL_VOICES.find((x) => x.id === id)?.lang).toBe("de-DE");
      expect(neuralVoiceFor(saved, "de-DE", "agent-1")).toBe(id);
    }
  });
  it("an unsupported language falls back to an English voice", () => {
    expect(neuralVoiceFor(undefined, "xx-XX", "s")).toMatch(/^en-US-/);
  });
});

describe("recommendVoices / isNovelty", () => {
  const v = (name: string, lang: string, extra: Partial<VoiceInfo> = {}): VoiceInfo => ({ name, lang, voiceURI: `${name}-${lang}`, localService: true, ...extra });
  it("drops robotic and novelty voices", () => {
    const list = [v("Zarvox", "en-US"), v("Albert (English (US))", "en-US"), v("eSpeak English", "en-US"), v("Samantha", "en-US")];
    expect(recommendVoices(list, "en-US").map((x) => x.name)).toEqual(["Samantha"]);
    expect(isNovelty({ name: "Zarvox" })).toBe(true);
    expect(isNovelty({ name: "Albert (English (US))" })).toBe(true);
    expect(isNovelty({ name: "Samantha" })).toBe(false);
  });
  it("the exact region comes before a better-quality voice from another region", () => {
    const list = [v("Ava (Premium)", "en-US"), v("Daniel", "en-GB")];
    expect(recommendVoices(list, "en-GB").map((x) => x.name)).toEqual(["Daniel", "Ava (Premium)"]);
  });
  it("Premium comes before plain within a region", () => {
    const list = [v("Daniel", "en-GB"), v("Serena (Premium)", "en-GB")];
    expect(recommendVoices(list, "en-GB").map((x) => x.name)).toEqual(["Serena (Premium)", "Daniel"]);
  });
  it("an empty language is treated as English, and the count is respected", () => {
    const list = [v("Thomas", "fr-FR"), v("A", "en-US"), v("B", "en-US"), v("C", "en-US")];
    expect(recommendVoices(list, "", 2).map((x) => x.name)).toEqual(["A", "B"]);
  });
});

describe("SpeedControl", () => {
  const html = (value: number) => renderToStaticMarkup(createElement(SpeedControl, { value, onChange: () => {} }));
  it("renders a 0.75–2 slider in 0.05 steps", () => {
    const out = html(1);
    expect(out).toMatch(/<input[^>]*type="range"/);
    expect(out).toMatch(/min="0.75"/);
    expect(out).toMatch(/max="2"/);
    expect(out).toMatch(/step="0.05"/);
  });
  it("renders five preset buttons and marks only the current one pressed", () => {
    const out = html(1.3);
    const buttons = [...out.matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>([^<]*)</g)].map((m) => [m[2], m[1]]);
    expect(buttons).toEqual([["0.9x", "false"], ["1x", "false"], ["1.15x", "false"], ["1.3x", "true"], ["1.5x", "false"]]);
  });
  it("marks no preset pressed for an off-preset speed and clamps the shown value", () => {
    expect(html(1.2)).not.toContain('aria-pressed="true"');
    expect(html(9)).toContain('value="2"');
  });
});
