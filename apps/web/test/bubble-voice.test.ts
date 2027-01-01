import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUBBLE_VOICES } from "@bubble-ai/core";
import { bubbleSpeaker, bubbleVoice, parts, resetBubbleVoice, speaksIt, wakeBubbleVoice, warmBubbleVoice, type BubbleStatus } from "../src/voice/bubbleVoice.ts";
import { RESUME_MS, SOUND_BLOCKED } from "../src/voice/output.ts";

const real = { ...parts };
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => { resetBubbleVoice(); Object.assign(parts, real); vi.useRealTimers(); vi.unstubAllGlobals(); });

/** A voice that makes each piece it's told to, and a sound card that writes down what is played when. */
function fixture(o: { status?: () => BubbleStatus; load?: () => Promise<unknown>; pieces?: number; language?: string } = {}) {
  const played: { at: number; seconds: number; stopped: boolean }[] = [];
  const said: { text: string; voice?: string }[] = [], disposed = vi.fn(), paces: number[] = [];
  parts.status = vi.fn(async () => (o.status ?? (() => ({ state: "ready", got: 1, total: 1 })))()) as never;
  parts.load = vi.fn(async (pace: number) => {
    paces.push(pace);
    await o.load?.();
    return { sampleRate: 24_000, dispose: disposed, stream: async function* (text: string, x: { voice?: string; signal?: AbortSignal }) { said.push({ text, voice: x.voice }); for (let i = 0; i < (o.pieces ?? 3); i++) { if (x.signal?.aborted) return; yield new Float32Array(24_000 / 2); } } };
  }) as never;
  parts.context = (() => ({
    currentTime: 0, destination: {}, resume: async () => {}, close: async () => {},
    createAnalyser: () => ({ fftSize: 0, connect() {}, disconnect() {}, getFloatTimeDomainData() {} }),
    createBuffer: (_c: number, n: number, rate: number) => ({ duration: n / rate, getChannelData: () => new Float32Array(n) }),
    createBufferSource: () => { const p = { at: 0, seconds: 0, stopped: false }; return { buffer: null as { duration: number } | null, connect() {}, start(at: number) { p.at = at; p.seconds = this.buffer!.duration; played.push(p); }, stop() { p.stopped = true; } }; },
  })) as never;
  const other = { speak: vi.fn(async () => {}), cancel: vi.fn(), throughPage: false };
  const speaker = bubbleSpeaker("hadley", { speed: () => 1, language: () => o.language ?? "en-US", other: () => other });
  return { speaker, played, said, disposed, paces, other };
}
const settle = async () => { for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0); };

describe("Bubble's own voice on this device", () => {
  it("plays each piece as it's made, one right after the other, and ends when it has been heard", async () => {
    const f = fixture();
    let done = false;
    void f.speaker.speak("Hello there.", () => {}).then(() => { done = true; });
    await settle();
    expect(f.said).toEqual([{ text: "Hello there.", voice: "hadley" }]);
    expect(f.played.map((p) => +p.at.toFixed(2))).toEqual([0.08, 0.58, 1.08]);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1600);
    expect(done).toBe(true);
    expect(f.speaker.throughPage).toBe(true);
  });

  it("stops at once when talked over", async () => {
    const f = fixture();
    let done = false;
    void f.speaker.speak("A long answer.", () => {}).then(() => { done = true; });
    await settle();
    f.speaker.cancel();
    await settle();
    expect(f.played.every((p) => p.stopped)).toBe(true);
    expect(done).toBe(true);
  });

  it("loads once for a call, again only for another speed, and lets go when nobody talks", async () => {
    const f = fixture();
    await warmBubbleVoice();
    await warmBubbleVoice();
    expect(f.paces).toEqual([0]);
    await warmBubbleVoice(1.25);
    expect(f.paces).toEqual([0, -0.3]);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 10);
    expect(f.disposed).toHaveBeenCalledTimes(2);
  });

  it("leaves a reply to the device's voice while it's being downloaded, can't run, or the words aren't English", async () => {
    const getting = fixture({ status: () => ({ state: "getting", got: 1, total: 9 }) });
    void getting.speaker.speak("Hi.", () => {});
    await vi.advanceTimersByTimeAsync(5001);
    expect(getting.other.speak).toHaveBeenCalledWith("Hi.", expect.anything());
    expect(getting.speaker.throughPage).toBe(false);
    resetBubbleVoice();
    const broken = fixture({ load: async () => { throw new Error("no WebAssembly SIMD"); } });
    await broken.speaker.speak("Hi.", () => {});
    expect(broken.other.speak).toHaveBeenCalled();
    resetBubbleVoice();
    const french = fixture({ language: "fr-FR" });
    await french.speaker.speak("Bonjour.", () => {});
    expect(french.other.speak).toHaveBeenCalled();
    expect(french.said).toEqual([]);
  });

  it("says that sound is blocked when its output never starts, instead of waiting for ever, and plays once a tap woke it", async () => {
    const f = fixture();
    const make = parts.context;
    let state = "suspended";
    const made: { resume: ReturnType<typeof vi.fn> }[] = [];
    parts.context = (() => {
      const c = Object.assign(make(), { resume: vi.fn(() => (state === "running" ? Promise.resolve() : new Promise<void>(() => {}))) });
      Object.defineProperty(c, "state", { get: () => state });
      made.push(c as never);
      return c;
    }) as never;
    const failed = f.speaker.speak("Hello there.", () => {}).catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(RESUME_MS + 10);
    expect(await failed).toBe(SOUND_BLOCKED);
    expect(f.played).toHaveLength(0);
    wakeBubbleVoice();
    expect(made.at(-1)!.resume).toHaveBeenCalled();
    state = "running";
    void f.speaker.speak("Hello again.", () => {});
    await settle();
    expect(f.played).toHaveLength(3);
    expect(made).toHaveLength(1);
  });

  it("says nothing after being stopped while it was still getting ready", async () => {
    let ready!: () => void;
    const f = fixture({ load: () => new Promise<void>((r) => { ready = r; }) });
    const speaking = f.speaker.speak("Hi.", () => {});
    await settle();
    f.speaker.cancel();
    ready();
    await speaking;
    expect(f.played).toEqual([]);
    expect(f.other.speak).not.toHaveBeenCalled();
  });

  it("knows what it can say, and gives each agent a steady voice", () => {
    expect(speaksIt("Two things tomorrow, at 10:30.", "en-GB")).toBe(true);
    expect(speaksIt("明日は二つあります。", "en-US")).toBe(false);
    expect(speaksIt("Hola", "es-ES")).toBe(false);
    expect(speaksIt("42", "")).toBe(true);
    expect(bubbleVoice(undefined, "harry")).toBe(bubbleVoice({ bubble: "" }, "harry"));
    expect(bubbleVoice({ bubble: "miles" }, "harry")).toBe("miles");
    expect(BUBBLE_VOICES.some((v) => v.id === bubbleVoice({ bubble: "gone" }, "harry"))).toBe(true);
  });
});
