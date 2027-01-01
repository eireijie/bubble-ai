// "Sometimes no audio": the device's voice that never starts or stops by itself, and an audio output
// a tap has to start.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { speechDeadline } from "../src/voice/call.ts";
import { RESUME_MS, resumeAudio, REST_MS, SOUND_BLOCKED, SpeechOutput } from "../src/voice/output.ts";
import { createSpeaker, DEVICE_START_MS, REMOTE_START_MS, resetSpeechOutput } from "../src/voice/providers.ts";

beforeEach(() => resetSpeechOutput());
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

interface Utterance { text: string; onstart?: (() => void) | null; onend?: (() => void) | null; onerror?: ((e: { error: string }) => void) | null; onboundary?: unknown }
function device() {
  const utterances: Utterance[] = [];
  const synthesis = { getVoices: () => [{ name: "Samantha", lang: "en-US", voiceURI: "Samantha", localService: true }], speak: vi.fn((u: Utterance) => { utterances.push(u); }), cancel: vi.fn(), resume: vi.fn(), pause: vi.fn(), speaking: true, paused: false };
  vi.stubGlobal("window", { speechSynthesis: synthesis });
  vi.stubGlobal("navigator", { language: "en-US" });
  vi.stubGlobal("SpeechSynthesisUtterance", class { voice: unknown = null; lang = ""; constructor(public text: string) {} });
  return { synthesis, utterances };
}

describe("the device's voice", () => {
  it("is nudged once when it doesn't start, and then gives up with a reason instead of hanging", async () => {
    vi.useFakeTimers();
    const { synthesis } = device();
    const speaking = createSpeaker("device", {}, "seed").speak("Hello there", vi.fn()).catch((e: Error) => e);
    expect(synthesis.speak).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(DEVICE_START_MS);
    // the nudge: the engine is woken and the same words asked for again
    expect(synthesis.resume).toHaveBeenCalled();
    expect(synthesis.speak).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(DEVICE_START_MS);
    expect(((await speaking) as Error).message).toMatch(/didn't start/);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("that starts after the nudge plays normally", async () => {
    vi.useFakeTimers();
    const { utterances } = device();
    const level = vi.fn();
    const speaking = createSpeaker("device", {}, "seed").speak("Hello there", level);
    const first = utterances[0]!.onerror;
    await vi.advanceTimersByTimeAsync(DEVICE_START_MS);
    // the one that was called off says so late: that isn't the end of this
    expect(first).toBeTypeOf("function");
    expect(utterances[0]!.onerror).toBeNull();
    utterances[1]!.onstart!();
    await vi.advanceTimersByTimeAsync(DEVICE_START_MS * 2);
    utterances[1]!.onend!();
    await expect(speaking).resolves.toBeUndefined();
    expect(level).toHaveBeenLastCalledWith(0);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("isn't over when the browser reports the call-off at once: the second try still counts", async () => {
    vi.useFakeTimers();
    const { synthesis, utterances } = device();
    synthesis.cancel.mockImplementation(() => { utterances.at(-1)?.onerror?.({ error: "canceled" }); });
    const over = vi.fn();
    const speaking = createSpeaker("device", {}, "seed").speak("Hello there", vi.fn()).then(over);
    await vi.advanceTimersByTimeAsync(DEVICE_START_MS);
    expect(synthesis.speak).toHaveBeenCalledTimes(2);
    expect(over).not.toHaveBeenCalled();
    utterances[1]!.onstart!();
    utterances[1]!.onend!();
    await speaking;
    expect(over).toHaveBeenCalledOnce();
    // and one that never starts still says why, instead of passing for said
    const silent = createSpeaker("device", {}, "seed").speak("Hello again", vi.fn()).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(DEVICE_START_MS * 2);
    expect(((await silent) as Error).message).toMatch(/didn't start/);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("waits behind a reply that is being said instead of cutting it: the two share one queue", async () => {
    vi.useFakeTimers();
    const { synthesis, utterances } = device();
    const call = createSpeaker("device", {}, "seed"), other = createSpeaker("device", {}, "other");
    const first = call.speak("Reply one", vi.fn());
    utterances[0]!.onstart!();
    const sample = vi.fn();
    void other.speak("A sample", vi.fn()).then(sample, sample);
    await vi.advanceTimersByTimeAsync(DEVICE_START_MS * 3.5);
    // not handed over yet, so nothing that calls it off can reach the reply
    expect(utterances.map((u) => u.text)).toEqual(["Reply one"]);
    utterances[0]!.onend!();
    await first;
    // the reply's next piece calls off what it said before, which is over: the sample plays on
    call.cancel();
    const second = call.speak("Reply two", vi.fn());
    expect(utterances.map((u) => u.text)).toEqual(["Reply one", "A sample"]);
    utterances[1]!.onstart!(); utterances[1]!.onend!();
    await vi.advanceTimersByTimeAsync(0);
    expect(sample).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(utterances.map((u) => u.text)).toEqual(["Reply one", "A sample", "Reply two"]);
    utterances[2]!.onstart!();
    other.cancel();
    expect(synthesis.cancel).not.toHaveBeenCalled();
    utterances[2]!.onend!();
    await second;
    expect(vi.getTimerCount()).toBe(0);
  });
  it("that never says it ended doesn't keep the next one from being said", async () => {
    vi.useFakeTimers();
    const { utterances } = device();
    void createSpeaker("device", {}, "seed").speak("Stuck", vi.fn());
    utterances[0]!.onstart!();
    void createSpeaker("device", {}, "other").speak("Next", vi.fn());
    await vi.advanceTimersByTimeAsync(speechDeadline("Stuck") + 10);
    expect(utterances.map((u) => u.text)).toEqual(["Stuck", "Next"]);
  });
  it("gets longer to begin when it comes over the internet, and a word of it counts as begun", async () => {
    vi.useFakeTimers();
    const { synthesis, utterances } = device();
    synthesis.getVoices = () => [{ name: "Google US English", lang: "en-US", voiceURI: "Google US English", localService: false }];
    const speaking = createSpeaker("device", {}, "seed").speak("Hello there", vi.fn());
    await vi.advanceTimersByTimeAsync(REMOTE_START_MS - 10);
    expect(synthesis.cancel).not.toHaveBeenCalled();
    (utterances[0]!.onboundary as () => void)();
    await vi.advanceTimersByTimeAsync(REMOTE_START_MS * 2);
    expect(synthesis.cancel).not.toHaveBeenCalled();
    utterances[0]!.onend!();
    await expect(speaking).resolves.toBeUndefined();
    // Bubble's voice not being ready (5 s) and then two tries fit before the call gives up on a piece
    expect(5000 + REMOTE_START_MS * 2).toBeLessThan(speechDeadline("Yes."));
  });
  it("is never paused on Android, where that ends it", async () => {
    vi.useFakeTimers();
    const { synthesis, utterances } = device();
    vi.stubGlobal("navigator", { language: "en-US", userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/142.0.0.0 Mobile Safari/537.36" });
    const speaking = createSpeaker("device", {}, "seed").speak("A long answer. ".repeat(40), vi.fn());
    utterances[0]!.onstart!();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(synthesis.pause).not.toHaveBeenCalled();
    utterances[0]!.onend!();
    await speaking;
    expect(vi.getTimerCount()).toBe(0);
  });
  it("keeps a long utterance going (Chrome stops one after about 15 seconds without saying so)", async () => {
    vi.useFakeTimers();
    const { synthesis, utterances } = device();
    const speaker = createSpeaker("device", {}, "seed");
    const speaking = speaker.speak("A long answer. ".repeat(40), vi.fn());
    utterances[0]!.onstart!();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(synthesis.pause).toHaveBeenCalledTimes(1);
    expect(synthesis.resume).toHaveBeenCalledTimes(1);
    speaker.cancel(); await speaking;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the page's output for speech", () => {
  /** Outputs that start when they're asked to, unless `stuck`. */
  function outputs() {
    const t = { stuck: false, made: [] as (AudioContext & { state: string })[] };
    const make = () => {
      const c = { state: "suspended", resume: vi.fn(() => (t.stuck ? new Promise<void>(() => {}) : Promise.resolve().then(() => { c.state = "running"; }))), suspend: vi.fn(async () => { c.state = "suspended"; }), close: vi.fn(async () => { c.state = "closed"; }) };
      t.made.push(c as never);
      return c as unknown as AudioContext;
    };
    return Object.assign(t, { out: new SpeechOutput(make) });
  }
  it("is one, kept from reply to reply, and made again when the system took it away", async () => {
    const t = outputs();
    const first = await t.out.use(); t.out.done();
    expect(await t.out.use()).toBe(first); t.out.done();
    t.made[0]!.state = "closed";
    expect(await t.out.use()).not.toBe(first); t.out.done();
    expect(t.made).toHaveLength(2);
    t.out.close();
  });
  it("says that sound is blocked instead of waiting for ever, and a tap wakes the same one", async () => {
    vi.useFakeTimers();
    const t = outputs();
    t.stuck = true;
    const failed = t.out.use().catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(RESUME_MS + 10);
    expect(await failed).toBe(SOUND_BLOCKED);
    const tap = t.out.wake();
    await vi.advanceTimersByTimeAsync(RESUME_MS + 10);
    expect(await tap).toBe(false);
    t.stuck = false;
    expect(await t.out.wake()).toBe(true);
    expect(await t.out.use()).toBe(t.made[0]);
    t.out.close();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("sleeps once nothing was said for a while, never in the middle of something, and wakes for the next reply", async () => {
    vi.useFakeTimers();
    const t = outputs();
    const c = await t.out.use();
    await vi.advanceTimersByTimeAsync(REST_MS * 2);
    expect(c.suspend).not.toHaveBeenCalled();
    t.out.done();
    await vi.advanceTimersByTimeAsync(REST_MS + 1);
    expect(c.state).toBe("suspended");
    expect((await t.out.use()).state).toBe("running");
    expect(t.made).toHaveLength(1);
    t.out.done(); t.out.close();
  });
  it("is made again when it never finishes going to sleep, for every reply that waits on it", async () => {
    vi.useFakeTimers();
    const t = outputs();
    const c = await t.out.use();
    vi.mocked(c.suspend).mockReturnValue(new Promise<void>(() => {}));
    t.out.done();
    await vi.advanceTimersByTimeAsync(REST_MS + 1);
    const waiting = Promise.all([t.out.use(), t.out.use()]);
    await vi.advanceTimersByTimeAsync(RESUME_MS + 10);
    const got = await waiting;
    expect(t.made).toHaveLength(2);
    expect(got).toEqual([t.made[1], t.made[1]]);
    expect(t.made.map((m) => m.state)).toEqual(["closed", "running"]);
    // and the next one doesn't wait for it again
    expect(await t.out.use()).toBe(t.made[1]);
    for (let i = 0; i < 3; i++) t.out.done();
    t.out.close();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("counts as running when a browser doesn't say", async () => {
    expect(await resumeAudio({ resume: async () => {} } as never)).toBe(true);
  });
});

describe("an online voice", () => {
  it("goes on when the end of a piece is never told", async () => {
    vi.useFakeTimers();
    const started = vi.fn();
    vi.stubGlobal("AudioContext", class {
      state = "running"; destination = {};
      decodeAudioData = async () => ({ duration: 2 });
      createAnalyser = () => ({ fftSize: 512, connect() {}, disconnect() {}, getFloatTimeDomainData() {} });
      createBufferSource = () => ({ buffer: null, playbackRate: { value: 1 }, connect() {}, stop() {}, start: started });
      close = async () => {};
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([1]))));
    let over = false;
    void createSpeaker("openai", {}, "never-ends").speak("This one never says that it has ended.", () => {}).then(() => { over = true; });
    await vi.advanceTimersByTimeAsync(3000);
    expect(started).toHaveBeenCalledOnce();
    expect(over).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    expect(over).toBe(true);
  });
});
