import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientEvent, Message } from "@bubble-ai/core";
import { playPieces, SpeechClips } from "../src/voice/playback.ts";
import { createListener, createSpeaker, END_AFTER_FINAL_MS, END_AFTER_WORDS_MS, type ListenCallbacks } from "../src/voice/providers.ts";
import { VoiceCall } from "../src/voice/call.ts";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** A promise the test settles by hand. */
function deferred<T = void>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const abortError = () => Object.assign(new Error("aborted"), { name: "AbortError" });
/** A load that stays open until the test settles it, and rejects when its signal aborts. */
function openLoad() {
  const d = deferred<string>();
  let signal!: AbortSignal;
  const load = vi.fn((s: AbortSignal) => { signal = s; s.addEventListener("abort", () => d.reject(abortError())); return d.promise; });
  return { load, resolve: d.resolve, reject: d.reject, get signal() { return signal; } };
}

describe("SpeechClips", () => {
  it("shares one load between concurrent gets of a key", async () => {
    const clips = new SpeechClips<string>(), a = openLoad();
    const first = clips.get("k", a.load), second = clips.get("k", a.load);
    expect(second).toBe(first);
    expect(a.load).toHaveBeenCalledOnce();
    expect(clips.pending).toBe(1);
    a.resolve("audio");
    await expect(first).resolves.toBe("audio");
    expect(clips.pending).toBe(0);
  });
  it("keeps a finished clip for a repeat without loading again", async () => {
    const clips = new SpeechClips<string>(), load = vi.fn(async () => "x");
    await clips.get("k", load); await clips.get("k", load);
    expect(load).toHaveBeenCalledOnce();
  });
  it("different keys load separately", async () => {
    const clips = new SpeechClips<string>(), load = vi.fn(async () => "x");
    await Promise.all([clips.get("a", load), clips.get("b", load)]);
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("abortPending aborts only loads still on their way and says how many", async () => {
    const clips = new SpeechClips<string>();
    const settled = vi.fn(async () => "done");
    await clips.get("settled", settled);
    const a = openLoad(), b = openLoad();
    const pa = clips.get("a", a.load), pb = clips.get("b", b.load);
    expect(clips.pending).toBe(2);
    expect(clips.abortPending()).toBe(2);
    expect(a.signal.aborted).toBe(true);
    expect(b.signal.aborted).toBe(true);
    await expect(pa).rejects.toThrow("aborted");
    await expect(pb).rejects.toThrow("aborted");
    expect(clips.pending).toBe(0);
    // the finished clip is still there
    await clips.get("settled", settled);
    expect(settled).toHaveBeenCalledOnce();
    // nothing left to abort
    expect(clips.abortPending()).toBe(0);
  });
  it("a cancelled key is loaded again by the next get, never the rejected promise", async () => {
    const clips = new SpeechClips<string>();
    const a = openLoad();
    const first = clips.get("k", a.load);
    clips.abortPending();
    await expect(first).rejects.toThrow();
    const again = clips.get("k", async () => "fresh");
    expect(again).not.toBe(first);
    await expect(again).resolves.toBe("fresh");
  });
  it("a get made right after abortPending (same tick) starts a fresh load", async () => {
    const clips = new SpeechClips<string>();
    const a = openLoad();
    const first = clips.get("k", a.load);
    first.catch(() => {});
    clips.abortPending();
    const b = openLoad();
    const second = clips.get("k", b.load);
    expect(b.load).toHaveBeenCalledOnce();
    expect(b.signal.aborted).toBe(false);
    b.resolve("ok");
    await expect(second).resolves.toBe("ok");
    // the old load's rejection must not evict the new entry
    await Promise.resolve(); await Promise.resolve();
    expect(clips.pending).toBe(0);
    const load = vi.fn(async () => "other");
    await expect(clips.get("k", load)).resolves.toBe("ok");
    expect(load).not.toHaveBeenCalled();
  });
  it("a load that fails by itself is dropped, so the next get retries", async () => {
    const clips = new SpeechClips<string>();
    const fail = vi.fn(async () => { throw new Error("boom"); });
    await expect(clips.get("k", fail)).rejects.toThrow("boom");
    await expect(clips.get("k", async () => "ok")).resolves.toBe("ok");
    expect(fail).toHaveBeenCalledOnce();
  });
  it("a failure nobody awaits does not become an unhandled rejection", async () => {
    const seen = vi.fn();
    process.on("unhandledRejection", seen);
    try {
      new SpeechClips<string>().get("k", async () => { throw new Error("quiet"); });
      await new Promise((r) => setTimeout(r, 10));
      expect(seen).not.toHaveBeenCalled();
    } finally { process.off("unhandledRejection", seen); }
  });
  it("evicts the oldest finished clips over the limit", async () => {
    const clips = new SpeechClips<string>(2), load = vi.fn(async () => "x");
    await clips.get("a", load); await clips.get("b", load); await clips.get("c", load);
    expect(load).toHaveBeenCalledTimes(3);
    await clips.get("c", load); await clips.get("b", load);
    expect(load).toHaveBeenCalledTimes(3); // b and c are kept
    await clips.get("a", load);
    expect(load).toHaveBeenCalledTimes(4); // a was evicted
  });
  it("never evicts a load that is still on its way", async () => {
    const clips = new SpeechClips<string>(1);
    const a = openLoad(), b = openLoad();
    const pa = clips.get("a", a.load), pb = clips.get("b", b.load);
    expect(clips.pending).toBe(2); // over the limit, but both are in flight
    expect(clips.get("a", a.load)).toBe(pa);
    expect(a.load).toHaveBeenCalledOnce();
    a.resolve("A"); b.resolve("B");
    await Promise.all([pa, pb]);
  });
  it("evicts finished clips but leaves in-flight ones when over the limit", async () => {
    const clips = new SpeechClips<string>(2);
    await clips.get("old", async () => "x");
    const a = openLoad(), b = openLoad();
    const pa = clips.get("a", a.load);
    clips.get("b", b.load);
    expect(clips.pending).toBe(2);
    const reload = vi.fn(async () => "x");
    await clips.get("old", reload); // evicted → loaded again
    expect(reload).toHaveBeenCalledOnce();
    expect(clips.get("a", a.load)).toBe(pa);
    a.resolve("A"); b.resolve("B");
  });
  it("clear aborts what is pending and forgets finished clips too", async () => {
    const clips = new SpeechClips<string>();
    const done = vi.fn(async () => "x");
    await clips.get("done", done);
    const a = openLoad();
    clips.get("a", a.load).catch(() => {});
    clips.clear();
    expect(a.signal.aborted).toBe(true);
    expect(clips.pending).toBe(0);
    await clips.get("done", done);
    expect(done).toHaveBeenCalledTimes(2);
  });
});

describe("playPieces", () => {
  it("fetches exactly one piece ahead of the one playing", async () => {
    const log: string[] = [];
    const fetches = ["a", "b", "c", "d"].map(() => deferred<string>());
    const plays = ["a", "b", "c", "d"].map(() => deferred());
    const index = (p: string) => "abcd".indexOf(p);
    const run = playPieces({
      pieces: ["a", "b", "c", "d"], signal: new AbortController().signal,
      fetch: (p) => { log.push(`fetch ${p}`); return fetches[index(p)].promise; },
      play: async (clip) => { log.push(`play ${clip}`); await plays["abcd".indexOf(clip)].promise; log.push(`played ${clip}`); },
    });
    // the first two are requested at once, the third is not
    expect(log).toEqual(["fetch a", "fetch b"]);
    fetches[0].resolve("a");
    await vi.waitFor(() => expect(log).toContain("play a"));
    // c is not requested while a is still playing: at most the current piece and the next are in flight
    expect(log).toEqual(["fetch a", "fetch b", "play a"]);
    plays[0].resolve();
    fetches[1].resolve("b");
    await vi.waitFor(() => expect(log).toContain("play b"));
    expect(log.indexOf("fetch c")).toBeGreaterThan(log.indexOf("played a"));
    expect(log).not.toContain("fetch d");
    fetches[2].resolve("c"); fetches[3].resolve("d");
    plays[1].resolve();
    await vi.waitFor(() => expect(log).toContain("play c"));
    plays[2].resolve();
    await vi.waitFor(() => expect(log).toContain("play d"));
    plays[3].resolve();
    await run;
    expect(log.filter((l) => l.startsWith("fetch"))).toEqual(["fetch a", "fetch b", "fetch c", "fetch d"]);
    expect(log.filter((l) => l.startsWith("play "))).toEqual(["play a", "play b", "play c", "play d"]);
  });
  it("a piece only starts to play after the one before has finished", async () => {
    const order: string[] = [];
    await playPieces({
      pieces: ["a", "b"], signal: new AbortController().signal,
      fetch: async (p) => p,
      play: async (clip) => { order.push(`start ${clip}`); await Promise.resolve(); await Promise.resolve(); order.push(`end ${clip}`); },
    });
    expect(order).toEqual(["start a", "end a", "start b", "end b"]);
  });
  it("does nothing for no pieces or an already aborted signal", async () => {
    const fetch = vi.fn(async (p: string) => p), play = vi.fn(async () => {});
    await playPieces({ pieces: [], fetch, play, signal: new AbortController().signal });
    const c = new AbortController(); c.abort();
    await playPieces({ pieces: ["a"], fetch, play, signal: c.signal });
    expect(fetch).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
  });
  it("an abort while a piece plays stops everything after it", async () => {
    const c = new AbortController();
    const gate = deferred();
    const play = vi.fn(async (_clip: string, _s: AbortSignal) => { await gate.promise; });
    const run = playPieces({ pieces: ["a", "b", "c"], fetch: async (p) => p, play, signal: c.signal });
    await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
    c.abort(); gate.resolve();
    await run;
    expect(play).toHaveBeenCalledOnce();
  });
  it("an abort while the next piece is still being fetched stops without playing it, even if it arrives later", async () => {
    const c = new AbortController();
    const second = deferred<string>();
    const play = vi.fn(async (_clip: string, _s: AbortSignal) => {});
    const run = playPieces({ pieces: ["a", "b"], fetch: (p) => (p === "a" ? Promise.resolve("a") : second.promise), play, signal: c.signal });
    await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
    await Promise.resolve();
    c.abort();
    second.resolve("b");
    await run;
    expect(play).toHaveBeenCalledOnce();
  });
  it("an abort while the first piece is being fetched plays nothing", async () => {
    const c = new AbortController();
    const first = deferred<string>();
    const play = vi.fn(async () => {});
    const run = playPieces({ pieces: ["a", "b"], fetch: () => first.promise, play, signal: c.signal });
    c.abort(); first.resolve("a");
    await run;
    expect(play).not.toHaveBeenCalled();
  });
  it("passes the signal to play so a playing clip can be cut", async () => {
    const c = new AbortController();
    let received: AbortSignal | undefined;
    const run = playPieces({ pieces: ["a"], fetch: async (p) => p, play: (_clip, signal) => { received = signal; return new Promise<void>((r) => signal.addEventListener("abort", () => r())); }, signal: c.signal });
    await vi.waitFor(() => expect(received).toBe(c.signal));
    c.abort();
    await run;
  });
  it("rethrows a real fetch failure when nothing was aborted", async () => {
    const play = vi.fn(async () => {});
    await expect(playPieces({ pieces: ["a", "b"], fetch: async (p) => { if (p === "b") throw new Error("503"); return p; }, play, signal: new AbortController().signal })).rejects.toThrow("503");
    expect(play).toHaveBeenCalledOnce(); // the first piece was said before the failure
  });
  it("rethrows a failure of the first piece", async () => {
    await expect(playPieces({ pieces: ["a"], fetch: async () => { throw new Error("nope"); }, play: async () => {}, signal: new AbortController().signal })).rejects.toThrow("nope");
  });
  it("swallows a fetch failure once aborted", async () => {
    const c = new AbortController();
    const failing = deferred<string>();
    const run = playPieces({ pieces: ["a"], fetch: () => failing.promise, play: async () => {}, signal: c.signal });
    c.abort(); failing.reject(abortError());
    await expect(run).resolves.toBeUndefined();
  });
  it("never leaves an unhandled rejection from a prefetched piece that fails after the abort", async () => {
    const seen = vi.fn();
    process.on("unhandledRejection", seen);
    try {
      const c = new AbortController();
      const second = deferred<string>();
      const run = playPieces({ pieces: ["a", "b"], fetch: (p) => (p === "a" ? new Promise<string>(() => {}) : second.promise), play: async () => {}, signal: c.signal });
      second.reject(new Error("late"));
      c.abort();
      await new Promise((r) => setTimeout(r, 10));
      expect(seen).not.toHaveBeenCalled();
      void run;
    } finally { process.off("unhandledRejection", seen); }
  });
});

// ---------------------------------------------------------------- createSpeaker (cloud)

interface FakeSource { buffer: unknown; playbackRate: { value: number }; connect: () => void; disconnect: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn>; onended?: () => void }
function cloud() {
  const sources: FakeSource[] = [];
  const contexts: { close: ReturnType<typeof vi.fn>; state: string }[] = [];
  const requests: { text: string; signal: AbortSignal; resolve(): void; reject(e: unknown): void }[] = [];
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("AudioContext", class {
    state = "running"; destination = {};
    resume = async () => {};
    close = vi.fn(async () => { this.state = "closed"; });
    decodeAudioData = async () => ({});
    createAnalyser = () => ({ fftSize: 512, connect() {}, getFloatTimeDomainData: (d: Float32Array) => d.fill(0) });
    createBufferSource = () => {
      const s: FakeSource = { buffer: null, playbackRate: { value: 1 }, connect() {}, disconnect: vi.fn(), stop: vi.fn(), start: vi.fn() };
      sources.push(s); return s;
    };
    constructor() { contexts.push(this); }
  });
  const fetcher = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((resolve, reject) => {
    const signal = init.signal as AbortSignal;
    signal.addEventListener("abort", () => reject(abortError()));
    requests.push({ text: JSON.parse(init.body as string).text, signal, resolve: () => resolve(new Response(new Uint8Array([1]))), reject });
  }));
  vi.stubGlobal("fetch", fetcher);
  return { sources, contexts, requests, fetcher };
}
const TWO = "The meeting moved to Friday at ten. I told Sam and updated the invite.";
const FIRST = "The meeting moved to Friday at ten.", SECOND = "I told Sam and updated the invite.";

describe("createSpeaker (service voice): barge-in", () => {
  it("(a) cancel mid-playback resolves speak, stops the source, aborts the prefetched next piece and leaves nothing pending", async () => {
    const t = cloud(), clips = new SpeechClips<ArrayBuffer>();
    const speaker = createSpeaker("openai", {}, "seed", () => 1, { clips });
    const level = vi.fn();
    const speaking = speaker.speak(TWO, level);
    await vi.waitFor(() => expect(t.requests).toHaveLength(2));
    expect(t.requests.map((r) => r.text)).toEqual([FIRST, SECOND]);
    t.requests[0].resolve();
    await vi.waitFor(() => expect(t.sources).toHaveLength(1));
    expect(t.sources[0].start).toHaveBeenCalled();
    expect(clips.pending).toBe(1);
    speaker.cancel();
    await speaking; // resolves, does not reject
    expect(t.sources[0].stop).toHaveBeenCalled();
    expect(t.requests[1].signal.aborted).toBe(true);
    expect(t.requests[0].signal.aborted).toBe(false); // already finished: nothing to abort
    expect(clips.pending).toBe(0);
    expect(t.sources).toHaveLength(1); // the next piece never played
    expect(level).toHaveBeenLastCalledWith(0);
  });
  it("cancel while the first piece is still being fetched aborts it and speak resolves", async () => {
    const t = cloud(), clips = new SpeechClips<ArrayBuffer>();
    const speaker = createSpeaker("openai", {}, "seed", () => 1, { clips });
    const speaking = speaker.speak(TWO, vi.fn());
    await vi.waitFor(() => expect(t.requests).toHaveLength(2));
    speaker.cancel();
    await expect(speaking).resolves.toBeUndefined();
    expect(t.requests.every((r) => r.signal.aborted)).toBe(true);
    expect(t.sources).toHaveLength(0);
    expect(clips.pending).toBe(0);
  });
  it("cancel with nothing playing is harmless", () => {
    cloud();
    const speaker = createSpeaker("openai", {}, "seed", () => 1, { clips: new SpeechClips<ArrayBuffer>() });
    expect(() => { speaker.cancel(); speaker.cancel(); }).not.toThrow();
  });
  it("(b) speaking the same text after a cancel fetches again instead of reusing a rejected request", async () => {
    const t = cloud(), clips = new SpeechClips<ArrayBuffer>();
    const speaker = createSpeaker("openai", {}, "seed", () => 1, { clips });
    const first = speaker.speak(TWO, vi.fn());
    await vi.waitFor(() => expect(t.requests).toHaveLength(2));
    t.requests[0].resolve();
    await vi.waitFor(() => expect(t.sources).toHaveLength(1));
    speaker.cancel(); await first;
    expect(t.fetcher).toHaveBeenCalledTimes(2);
    const again = speaker.speak(TWO, vi.fn());
    // the first piece is still cached; only the cancelled second piece is requested again
    await vi.waitFor(() => expect(t.requests).toHaveLength(3));
    expect(t.requests[2].text).toBe(SECOND);
    expect(t.requests[2].signal.aborted).toBe(false);
    await vi.waitFor(() => expect(t.sources).toHaveLength(2));
    t.sources[1].onended!();
    t.requests[2].resolve();
    await vi.waitFor(() => expect(t.sources).toHaveLength(3));
    t.sources[2].onended!();
    await expect(again).resolves.toBeUndefined();
  });
  it("(b2) a cancelled first piece is also fetched again", async () => {
    const t = cloud(), clips = new SpeechClips<ArrayBuffer>();
    const speaker = createSpeaker("openai", {}, "seed", () => 1, { clips });
    const first = speaker.speak(TWO, vi.fn());
    await vi.waitFor(() => expect(t.requests).toHaveLength(2));
    speaker.cancel(); await first;
    const again = speaker.speak(TWO, vi.fn());
    await vi.waitFor(() => expect(t.requests).toHaveLength(4));
    expect(t.requests.slice(2).map((r) => r.text)).toEqual([FIRST, SECOND]);
    expect(t.requests.slice(2).every((r) => !r.signal.aborted)).toBe(true);
    speaker.cancel(); await again;
  });
  it("(c) prepare then speak uses the prefetched requests: one fetch per piece, and starting to speak does not abort them", async () => {
    const t = cloud(), clips = new SpeechClips<ArrayBuffer>();
    const speaker = createSpeaker("openai", {}, "seed", () => 1, { clips });
    speaker.prepare!(TWO);
    expect(t.fetcher).toHaveBeenCalledTimes(2);
    const speaking = speaker.speak(TWO, vi.fn());
    await Promise.resolve(); await Promise.resolve();
    expect(t.fetcher).toHaveBeenCalledTimes(2);
    expect(t.requests.every((r) => !r.signal.aborted)).toBe(true);
    t.requests[0].resolve();
    await vi.waitFor(() => expect(t.sources).toHaveLength(1));
    t.sources[0].onended!();
    t.requests[1].resolve();
    await vi.waitFor(() => expect(t.sources).toHaveLength(2));
    t.sources[1].onended!();
    await speaking;
    expect(t.fetcher).toHaveBeenCalledTimes(2);
  });
  it("(c2) speak while another speak is playing stops the first without aborting a prepared piece", async () => {
    const t = cloud(), clips = new SpeechClips<ArrayBuffer>();
    const speaker = createSpeaker("openai", {}, "seed", () => 1, { clips });
    const first = speaker.speak("Hello there, how are you doing today?", vi.fn());
    await vi.waitFor(() => expect(t.requests).toHaveLength(1));
    t.requests[0].resolve();
    await vi.waitFor(() => expect(t.sources).toHaveLength(1));
    speaker.prepare!("Another thing to say for a while now.");
    expect(t.requests).toHaveLength(2);
    const second = speaker.speak("Another thing to say for a while now.", vi.fn());
    await first; // stopped by the new speak
    expect(t.sources[0].stop).toHaveBeenCalled();
    expect(t.requests[1].signal.aborted).toBe(false);
    expect(t.fetcher).toHaveBeenCalledTimes(2);
    t.requests[1].resolve();
    await vi.waitFor(() => expect(t.sources).toHaveLength(2));
    t.sources[1].onended!();
    await second;
  });
  it("prepare ignores blank text, and cancel drops what prepare started", async () => {
    const t = cloud(), clips = new SpeechClips<ArrayBuffer>();
    const speaker = createSpeaker("openai", {}, "seed", () => 1, { clips });
    speaker.prepare!("   ");
    expect(t.fetcher).not.toHaveBeenCalled();
    speaker.prepare!(TWO);
    expect(clips.pending).toBe(2);
    speaker.cancel();
    expect(clips.pending).toBe(0);
    expect(t.requests.every((r) => r.signal.aborted)).toBe(true);
  });
  it("a failed prepare is not an unhandled rejection", async () => {
    const t = cloud();
    const seen = vi.fn();
    process.on("unhandledRejection", seen);
    try {
      const speaker = createSpeaker("openai", {}, "seed", () => 1, { clips: new SpeechClips<ArrayBuffer>() });
      speaker.prepare!("Something to say out loud now.");
      t.requests[0].reject(new Error("down"));
      await new Promise((r) => setTimeout(r, 10));
      expect(seen).not.toHaveBeenCalled();
    } finally { process.off("unhandledRejection", seen); }
  });
  it("(d) the audio context is closed after a cancel", async () => {
    const t = cloud();
    const speaker = createSpeaker("openai", {}, "seed", () => 1, { clips: new SpeechClips<ArrayBuffer>() });
    const speaking = speaker.speak(TWO, vi.fn());
    await vi.waitFor(() => expect(t.requests).toHaveLength(2));
    t.requests[0].resolve();
    await vi.waitFor(() => expect(t.sources).toHaveLength(1));
    speaker.cancel(); await speaking;
    expect(t.contexts).toHaveLength(1);
    expect(t.contexts[0].close).toHaveBeenCalled();
    expect(t.contexts[0].state).toBe("closed");
  });
  it("(d2) the audio context is closed when speech finishes normally, one context per speak", async () => {
    const t = cloud();
    const speaker = createSpeaker("openai", {}, "seed", () => 1, { clips: new SpeechClips<ArrayBuffer>() });
    const speaking = speaker.speak("Just one sentence to say here.", vi.fn());
    await vi.waitFor(() => expect(t.requests).toHaveLength(1));
    t.requests[0].resolve();
    await vi.waitFor(() => expect(t.sources).toHaveLength(1));
    t.sources[0].onended!();
    await speaking;
    expect(t.contexts).toHaveLength(1);
    expect(t.contexts[0].state).toBe("closed");
  });
  it("a real fetch failure rejects speak and still closes the context", async () => {
    const t = cloud();
    const speaker = createSpeaker("openai", {}, "seed", () => 1, { clips: new SpeechClips<ArrayBuffer>() });
    const speaking = speaker.speak("Just one sentence to say here.", vi.fn());
    const caught = speaking.catch((e: Error) => e);
    await vi.waitFor(() => expect(t.requests).toHaveLength(1));
    t.requests[0].reject(new Error("quota"));
    expect((await caught).message).toBe("quota");
    expect(t.contexts[0].state).toBe("closed");
  });
  it("a cancel before the context has resumed never plays", async () => {
    const t = cloud();
    const speaker = createSpeaker("openai", {}, "seed", () => 1, { clips: new SpeechClips<ArrayBuffer>() });
    const speaking = speaker.speak(TWO, vi.fn());
    speaker.cancel(); // synchronously, while `await context.resume()` is pending
    await expect(speaking).resolves.toBeUndefined();
    expect(t.sources).toHaveLength(0);
    expect(t.contexts[0].state).toBe("closed");
  });
  it("two speakers with their own clips don't abort each other's requests", async () => {
    const t = cloud();
    const a = createSpeaker("openai", {}, "seed", () => 1, { clips: new SpeechClips<ArrayBuffer>() });
    const b = createSpeaker("openai", {}, "seed", () => 1, { clips: new SpeechClips<ArrayBuffer>() });
    a.prepare!("Hello there my dear friend, nice day."); b.prepare!("Something else entirely is said here.");
    a.cancel();
    expect(t.requests[0].signal.aborted).toBe(true);
    expect(t.requests[1].signal.aborted).toBe(false);
  });
});

// ---------------------------------------------------------------- createSpeaker (device)

function device() {
  const utterances: { text: string; onstart?: () => void; onend?: () => void; onerror?: (e: { error: string }) => void; onboundary?: () => void; rate?: number }[] = [];
  const synthesis = { getVoices: () => [] as unknown[], speak: vi.fn((u: unknown) => { utterances.push(u as never); }), cancel: vi.fn() };
  vi.stubGlobal("window", { speechSynthesis: synthesis });
  vi.stubGlobal("navigator", { language: "en-US" });
  vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(public text: string) {} });
  return { synthesis, utterances };
}

describe("createSpeaker (device voice): barge-in", () => {
  it("cancel calls speechSynthesis.cancel and resolves the pending speak", async () => {
    const { synthesis } = device();
    const speaker = createSpeaker("device", {}, "seed");
    const level = vi.fn();
    const speaking = speaker.speak("Hello there", level);
    expect(synthesis.speak).toHaveBeenCalledOnce();
    speaker.cancel();
    await expect(speaking).resolves.toBeUndefined();
    expect(synthesis.cancel).toHaveBeenCalledOnce();
    expect(level).toHaveBeenLastCalledWith(0);
  });
  it("cancel twice only cancels the browser queue once", async () => {
    const { synthesis } = device();
    const speaker = createSpeaker("device", {}, "seed");
    const speaking = speaker.speak("Hello there", vi.fn());
    speaker.cancel(); speaker.cancel();
    await speaking;
    expect(synthesis.cancel).toHaveBeenCalledOnce();
  });
  it("an 'interrupted' or 'canceled' error resolves instead of rejecting", async () => {
    for (const error of ["interrupted", "canceled"]) {
      const { utterances } = device();
      const speaker = createSpeaker("device", {}, "seed");
      const speaking = speaker.speak("Hello there", vi.fn());
      utterances[0].onerror!({ error });
      await expect(speaking).resolves.toBeUndefined();
    }
  });
  it("any other error rejects with a readable message", async () => {
    const { utterances } = device();
    const speaker = createSpeaker("device", {}, "seed");
    const speaking = speaker.speak("Hello there", vi.fn());
    utterances[0].onerror!({ error: "synthesis-failed" });
    await expect(speaking).rejects.toThrow("Couldn't play the voice");
  });
  it("the end event after a cancel changes nothing", async () => {
    const { utterances } = device();
    const speaker = createSpeaker("device", {}, "seed");
    const level = vi.fn();
    const speaking = speaker.speak("Hello there", level);
    speaker.cancel(); await speaking;
    const calls = level.mock.calls.length;
    utterances[0].onend!();
    expect(level.mock.calls.length).toBe(calls);
  });
  it("starting to speak again stops the previous utterance", async () => {
    const { synthesis } = device();
    const speaker = createSpeaker("device", {}, "seed");
    const first = speaker.speak("One", vi.fn());
    const second = speaker.speak("Two", vi.fn());
    await expect(first).resolves.toBeUndefined();
    expect(synthesis.cancel).toHaveBeenCalledOnce();
    speaker.cancel(); await second;
  });
  it("speaking without speechSynthesis explains itself", async () => {
    vi.stubGlobal("window", {}); vi.stubGlobal("navigator", { language: "en-US" });
    await expect(createSpeaker("device", {}, "seed").speak("Hi", vi.fn())).rejects.toThrow("Captions are still here");
  });
});

// ---------------------------------------------------------------- VoiceCall barge-in races

/** Like the live-test fixture, but the speaker can be made to finish late (cancel doesn't settle speech by itself). */
function call(o: { lateFinish?: boolean } = {}) {
  vi.useFakeTimers();
  let cb!: ListenCallbacks;
  const pendingSpeech: (() => void)[] = [];
  const speaker = {
    speak: vi.fn((_text: string, _level: (v: number) => void) => new Promise<void>((resolve) => { pendingSpeech.push(resolve); })),
    cancel: vi.fn(() => { if (!o.lateFinish) pendingSpeech.splice(0).forEach((r) => r()); }),
    prepare: vi.fn(),
  };
  let n = 0;
  const send = vi.fn(async (_text: string) => ({ id: `sent${++n}` }));
  const stopWork = vi.fn(async (_ids: string[]) => {});
  const updates: boolean[] = [];
  const c = new VoiceCall({
    agentId: "ghost", channelId: "dm", cloudListening: false, speaker, send, stopWork,
    update: (s) => updates.push(s.speaking),
    listener: (callbacks) => { cb = callbacks; return { start: async () => {}, stop: () => {} }; },
    messages: () => [], thread: () => [], refresh: async () => {},
  });
  const said = () => speaker.speak.mock.calls.map((x) => x[0]);
  const settle = () => vi.advanceTimersByTimeAsync(0);
  /** the speech that is playing finishes by itself */
  const finish = async () => { pendingSpeech.splice(0).forEach((r) => r()); await settle(); };
  return { c, cb: () => cb, speaker, send, stopWork, said, settle, finish, pendingSpeech, updates };
}
const message = (id: string, body: string, over: Partial<Message> = {}): Message => ({ id, channelId: "dm", threadId: null, author: { kind: "agent", id: "ghost" }, body, parts: [], hop: 1, createdAt: new Date().toISOString(), ...over });
const posted = (m: Message): ClientEvent => ({ type: "message", message: m });
const ran = (event: unknown, over: object = {}) => ({ type: "run_event", runId: "r1", agentId: "ghost", channelId: "dm", threadId: null, event, ...over }) as ClientEvent;
const text = (t: string, over: object = {}) => ran({ type: "text", text: t }, over);
async function live(o: Parameters<typeof call>[0] = {}) { const f = call(o); await f.c.start(); return f; }

describe("VoiceCall: barge-in while a long reply streams", () => {
  const LONG = ["The report has three parts. ", "The first covers the budget in detail. ", "The second covers hiring plans. ", "The third covers the roadmap. "];
  it("(a) cancels once per barge-in, clears the queue, and says nothing more from that reply", async () => {
    const f = await live();
    f.cb().final("Summarise the report"); await f.settle();
    f.c.event(text(LONG[0]));
    f.c.event(text(LONG[1]));
    f.c.event(text(LONG[2]));
    f.c.event(text(LONG[3]));
    expect(f.said()).toHaveLength(1); // the first plays; the rest are queued behind it
    expect(f.speaker.prepare).toHaveBeenCalled();
    const cancels = f.speaker.cancel.mock.calls.length;
    f.cb().partial("Hold on");
    expect(f.speaker.cancel.mock.calls.length).toBe(cancels + 1);
    // more words from the same reply arrive while the person talks, and as they keep talking
    f.cb().partial("Hold on a second");
    f.c.event(text("The fourth covers risks. "));
    f.c.event(text("The fifth covers next steps. "));
    await f.settle();
    expect(f.said()).toHaveLength(1);
    expect(f.speaker.cancel.mock.calls.length).toBe(cancels + 2); // each non-empty partial is a barge-in; no more than one cancel each
    expect(f.c.state.speaking).toBe(false);
    // they finish: that's a new turn, which replaces the old run
    f.cb().final("Hold on a second"); await f.settle();
    f.c.event(text("The sixth covers the old run. "));
    await f.settle();
    expect(f.said()).toHaveLength(1);
    expect(f.stopWork).toHaveBeenCalled();
    f.c.stop();
  });
  it("one barge-in is one cancel, however many speech events follow it with no words", async () => {
    const f = await live();
    f.cb().final("Summarise the report"); await f.settle();
    f.c.event(text(LONG[0]));
    const cancels = f.speaker.cancel.mock.calls.length;
    f.cb().partial("Hold on");
    f.cb().partial(""); // empty partial: nothing is said, nothing to cut
    expect(f.speaker.cancel.mock.calls.length).toBe(cancels + 1);
    f.c.stop();
  });
  it("what was queued behind the cut piece is forgotten, even once the person has stopped talking", async () => {
    const f = await live();
    f.cb().final("Summarise the report"); await f.settle();
    f.c.event(text(LONG[0]));
    f.c.event(text(LONG[1]));
    f.c.event(text(LONG[2]));
    expect(f.said()).toHaveLength(1);
    f.cb().partial("Mm wait");
    await f.settle(); await f.finish();
    expect(f.said()).toHaveLength(1); // the queued sentences are never said
    f.c.stop();
  });
  it("(c) a new turn after the barge-in speaks the new reply from its first piece", async () => {
    const f = await live();
    f.cb().final("Summarise the report"); await f.settle();
    f.c.event(text(LONG[0]));
    f.c.event(text(LONG[1]));
    f.cb().partial("No, only the budget");
    f.cb().final("No, only the budget"); await f.settle();
    f.c.event(text("The budget is ten thousand dollars. It is on track. ", { runId: "r2" }));
    expect(f.said().at(-1)!.startsWith("The budget is ten thousand dollars.")).toBe(true);
    f.c.stop();
  });
  it("(c2) the finished reply of the new turn is said in full when nothing of it was streamed", async () => {
    const f = await live();
    f.cb().final("Summarise the report"); await f.settle();
    f.c.event(text(LONG[0]));
    f.cb().partial("Stop talking");
    f.cb().final("Only the budget please"); await f.settle();
    f.c.event(posted(message("reply2", "It is ten thousand dollars. It is on track.")));
    await f.settle();
    expect(f.said().at(-1)).toBe("It is ten thousand dollars. It is on track.");
    f.c.stop();
  });
  it("(b) a speak that resolves late after the barge-in doesn't turn speaking back on or change the caption", async () => {
    const f = await live({ lateFinish: true });
    f.cb().final("Summarise the report"); await f.settle();
    f.c.event(text(LONG[0]));
    f.c.event(text(LONG[1]));
    expect(f.c.state.speaking).toBe(true);
    f.cb().partial("Hold on");
    expect(f.c.state.speaking).toBe(false);
    expect(f.pendingSpeech).toHaveLength(1); // the cut speech hasn't resolved yet
    const caption = f.c.state.agentCaption;
    const before = f.updates.length;
    await f.finish(); // …and now it does
    expect(f.c.state.speaking).toBe(false);
    expect(f.c.state.agentCaption).toBe(caption);
    expect(f.said()).toHaveLength(1);
    expect(f.updates.slice(before).every((s) => s === false)).toBe(true);
    f.c.stop();
  });
  it("(b2) a speak that rejects late after the barge-in does not show an error", async () => {
    const f = call({ lateFinish: true });
    const rejects: ((e: Error) => void)[] = [];
    f.speaker.speak.mockImplementation(() => new Promise<void>((_r, reject) => { rejects.push(reject); }));
    await f.c.start();
    f.cb().final("Summarise the report"); await f.settle();
    f.c.event(text(LONG[0]));
    f.cb().partial("Hold on");
    rejects.forEach((r) => r(new Error("audio aborted")));
    await f.settle();
    expect(f.c.state.error).toBe("");
    f.c.stop();
  });
  it("(b3) late resolution after barge-in doesn't swallow the next reply's speech", async () => {
    const f = await live({ lateFinish: true });
    f.cb().final("Summarise the report"); await f.settle();
    f.c.event(text(LONG[0]));
    f.cb().partial("Hold on");
    f.cb().final("Only the budget"); await f.settle();
    f.c.event(text("The budget is fine today. ", { runId: "r2" }));
    expect(f.said().at(-1)).toBe("The budget is fine today.");
    expect(f.c.state.speaking).toBe(true);
    await f.finish(); // both the old and the new speech finish
    expect(f.c.state.speaking).toBe(false);
    f.c.stop();
  });
  it("(d) hanging up while speaking cuts the speaker, leaves no timers, and ignores later events", async () => {
    const f = await live();
    f.cb().final("Summarise the report"); await f.settle();
    f.c.event(text(LONG[0]));
    f.c.event(text(LONG[1]));
    expect(f.c.state.speaking).toBe(true);
    const cancels = f.speaker.cancel.mock.calls.length;
    f.c.stop();
    expect(f.speaker.cancel.mock.calls.length).toBe(cancels + 1);
    expect(vi.getTimerCount()).toBe(0);
    const snapshot = { ...f.c.state }, spoken = f.said().length;
    f.c.event(text("This arrives after hang-up. "));
    f.c.event(posted(message("late", "So does this.")));
    f.cb().final("Hello?"); f.cb().partial("Hello");
    await f.finish(); await vi.advanceTimersByTimeAsync(60_000);
    expect(f.said()).toHaveLength(spoken);
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.c.state).toEqual(snapshot);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("(d2) hanging up while the speech never finishes still leaves nothing running", async () => {
    const f = await live({ lateFinish: true });
    f.cb().final("Summarise the report"); await f.settle();
    f.c.event(text(LONG[0]));
    f.c.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(f.said()).toHaveLength(1);
  });
  it("(e) the call is never left speaking or hearing once the sequences settle", async () => {
    const f = await live();
    f.cb().final("Summarise the report"); await f.settle();
    f.c.event(text(LONG[0]));
    f.c.event(text(LONG[1]));
    f.cb().partial("Hold on");
    expect(f.c.state.talking).toBe(true);
    f.cb().final("Hold on, only the budget"); await f.settle();
    expect(f.c.state.talking).toBe(false);
    expect(f.c.state.speaking).toBe(false);
    f.c.event(posted(message("r", "It is on track.")));
    await f.settle(); await f.finish();
    expect(f.c.state.speaking).toBe(false);
    expect(f.c.state.talking).toBe(false);
    expect(f.c.state.speechLevel).toBe(0);
    expect(f.c.state.phase).toBe("listening");
    f.c.stop();
  });
  it("(e2) a barge-in that never becomes a turn leaves the call hearing only while they talk", async () => {
    const f = await live();
    f.cb().final("Summarise the report"); await f.settle();
    f.c.event(text(LONG[0]));
    f.cb().partial("Uh hold");
    expect(f.c.state.talking).toBe(true);
    f.cb().partial("");
    expect(f.c.state.talking).toBe(false);
    expect(f.c.state.speaking).toBe(false);
    f.c.stop();
  });
  it("(f) a finished reply split differently from its stream doesn't repeat words", async () => {
    const f = await live();
    f.cb().final("What is on today"); await f.settle();
    f.c.event(text("Let me look at your calendar"));
    f.c.event(ran({ type: "tool_call", name: "calendar_read", input: {} }));
    expect(f.said()).toEqual(["Let me look at your calendar"]);
    await f.finish();
    f.c.event(ran({ type: "tool_result", name: "calendar_read", output: "" }));
    f.c.event(posted(message("reply", "Let me look at your calendar. You have two meetings.")));
    await f.settle();
    expect(f.said()).toEqual(["Let me look at your calendar", "You have two meetings."]);
    f.c.stop();
  });
  it("(f2) a piece whose words were already said inside a longer piece isn't said again", async () => {
    const f = await live();
    f.cb().final("What is on today"); await f.settle();
    f.c.event(text("You have two meetings today and a lunch with Sam. "));
    await f.finish();
    // the final body re-splits the same words at a clause break
    f.c.event(posted(message("reply", "You have two meetings today and a lunch with Sam. Bring the slides.")));
    await f.settle();
    expect(f.said()).toEqual(["You have two meetings today and a lunch with Sam.", "Bring the slides."]);
    f.c.stop();
  });
  it("(f3) a repeat on a word boundary is skipped, but a substring inside another word is not", async () => {
    const f = await live();
    f.cb().final("What is on today"); await f.settle();
    f.c.event(text("Please call the cat doctor about it. "));
    await f.finish();
    f.c.event(posted(message("reply", "Please call the cat doctor about it. The cat. Good luck.")));
    await f.settle();
    // "The cat." is not a word run inside what was said ("call the cat doctor" has "the cat")…
    expect(f.said()).toEqual(["Please call the cat doctor about it.", "Good luck."]);
    f.c.stop();
  });
  it("(f4) a word-fragment is not mistaken for a repeat", async () => {
    const f = await live();
    f.cb().final("What is on today"); await f.settle();
    f.c.event(text("Concatenation works across the board here. "));
    await f.finish();
    f.c.event(posted(message("reply", "Concatenation works across the board here. Cat. Dog and cat food.")));
    await f.settle();
    expect(f.said().at(-1)).toContain("Cat.");
    f.c.stop();
  });
});

// ---------------------------------------------------------------- listener endpointing

class Recognition {
  static instances: Recognition[] = [];
  onstart: (() => void) | null = null;
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn(() => { this.onstart?.(); });
  abort = vi.fn(() => this.onend?.());
  constructor() { Recognition.instances.push(this); }
  result(...parts: [string, boolean][]) { this.onresult?.({ results: parts.map(([t, isFinal]) => ({ 0: { transcript: t }, isFinal })) }); }
}
function mic() {
  vi.useFakeTimers(); Recognition.instances = [];
  const state = { loud: false, clock: 0, frame: undefined as (() => void) | undefined };
  vi.spyOn(performance, "now").mockImplementation(() => state.clock);
  vi.stubGlobal("window", { SpeechRecognition: Recognition });
  vi.stubGlobal("navigator", { language: "en-US", mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })) } });
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => { state.frame = fn; return 1; });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("AudioContext", class {
    resume = async () => {};
    close = async () => {};
    createAnalyser = () => ({ fftSize: 1024, getFloatTimeDomainData: (data: Float32Array) => data.fill(state.loud ? 0.08 : 0) });
    createMediaStreamSource = () => ({ connect() {} });
  });
  return state;
}
const callbacks = (): ListenCallbacks => ({ partial: vi.fn(), final: vi.fn(), level: vi.fn(), activity: vi.fn(), error: vi.fn() });

describe("listener endpointing", () => {
  it("exports the two delays", () => {
    expect(END_AFTER_FINAL_MS).toBe(150);
    expect(END_AFTER_WORDS_MS).toBe(400);
  });
  it("a result the recogniser marked final commits after 150 ms", async () => {
    mic();
    const cb = callbacks(), listener = createListener({ listen: "device", openaiKey: "" }, cb);
    await listener.start();
    Recognition.instances[0].result(["Turn on the lights", true]);
    await vi.advanceTimersByTimeAsync(149);
    expect(cb.final).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(cb.final).toHaveBeenCalledExactlyOnceWith("Turn on the lights");
    listener.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("interim words alone commit after 400 ms", async () => {
    mic();
    const cb = callbacks(), listener = createListener({ listen: "device", openaiKey: "" }, cb);
    await listener.start();
    Recognition.instances[0].result(["Turn on the lights", false]);
    await vi.advanceTimersByTimeAsync(399);
    expect(cb.final).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(cb.final).toHaveBeenCalledExactlyOnceWith("Turn on the lights");
    listener.stop();
  });
  it("only the last result decides which delay applies", async () => {
    mic();
    const cb = callbacks(), listener = createListener({ listen: "device", openaiKey: "" }, cb);
    await listener.start();
    const rec = Recognition.instances[0];
    rec.result(["Turn on", true], ["the lights", false]);
    await vi.advanceTimersByTimeAsync(399);
    expect(cb.final).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(cb.final).toHaveBeenCalledWith("Turn on the lights");
    listener.stop();
  });
  it("new words restart the delay", async () => {
    mic();
    const cb = callbacks(), listener = createListener({ listen: "device", openaiKey: "" }, cb);
    await listener.start();
    const rec = Recognition.instances[0];
    rec.result(["Turn on", true]);
    await vi.advanceTimersByTimeAsync(100);
    rec.result(["Turn on the", false]);
    await vi.advanceTimersByTimeAsync(399);
    expect(cb.final).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(cb.final).toHaveBeenCalledExactlyOnceWith("Turn on the");
    listener.stop();
  });
  it("restarts recognition after committing, so the same words are not replayed", async () => {
    mic();
    const cb = callbacks(), listener = createListener({ listen: "device", openaiKey: "" }, cb);
    await listener.start();
    const first = Recognition.instances[0];
    first.result(["Hello", true]);
    await vi.advanceTimersByTimeAsync(150);
    expect(first.abort).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(150);
    expect(Recognition.instances).toHaveLength(2);
    first.result(["Hello again", true]); // a late result from the old instance is ignored
    await vi.advanceTimersByTimeAsync(1000);
    expect(cb.final).toHaveBeenCalledTimes(1);
    listener.stop();
  });
  it("neither delay commits while the microphone still hears the person; it commits shortly after they stop", async () => {
    const m = mic();
    const cb = callbacks(), listener = createListener({ listen: "device", openaiKey: "" }, cb);
    await listener.start();
    // the person is talking: loud for more than 100 ms
    m.loud = true; m.clock = 10; m.frame?.(); m.clock = 140; m.frame?.();
    expect(cb.activity).toHaveBeenCalledWith(true);
    Recognition.instances[0].result(["Turn on the lights", true]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(cb.final).not.toHaveBeenCalled();
    // they stop: silence for longer than the pause threshold
    m.loud = false; m.clock = 1200; m.frame?.();
    expect(cb.activity).toHaveBeenLastCalledWith(false);
    // the re-check runs every 60 ms for a final result, so it commits within one tick
    await vi.advanceTimersByTimeAsync(60);
    expect(cb.final).toHaveBeenCalledExactlyOnceWith("Turn on the lights");
    listener.stop();
  });
  it("interim words wait for the voice to stop too (re-checked every 100 ms)", async () => {
    const m = mic();
    const cb = callbacks(), listener = createListener({ listen: "device", openaiKey: "" }, cb);
    await listener.start();
    m.loud = true; m.clock = 10; m.frame?.(); m.clock = 140; m.frame?.();
    Recognition.instances[0].result(["Turn on", false]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(cb.final).not.toHaveBeenCalled();
    m.loud = false; m.clock = 3000; m.frame?.();
    await vi.advanceTimersByTimeAsync(100);
    expect(cb.final).toHaveBeenCalledExactlyOnceWith("Turn on");
    listener.stop();
  });
  it("hanging up before the delay ends commits nothing", async () => {
    mic();
    const cb = callbacks(), listener = createListener({ listen: "device", openaiKey: "" }, cb);
    await listener.start();
    Recognition.instances[0].result(["Turn on the lights", true]);
    await vi.advanceTimersByTimeAsync(100);
    listener.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(cb.final).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("VoiceCall: a barge-in that never becomes a turn", () => {
  it("text that streams while the person talks is not said then; it is said (once) when the next text arrives after they stop", async () => {
    const f = await live();
    f.cb().final("Summarise the report"); await f.settle();
    f.c.event(text("The report has three parts. "));
    f.cb().partial("Uh hold on");
    f.c.event(text("The first covers the budget in detail. "));
    await f.settle();
    expect(f.said()).toEqual(["The report has three parts."]);
    f.cb().partial("");
    f.c.event(text("The second covers hiring plans. "));
    await f.settle();
    // Observed behaviour (a design choice, flagged in the report): a talk-over that never becomes a
    // turn (no final words) lets the same run carry on, and what it wrote meanwhile is said late.
    // The speech that was cut is never repeated.
    expect(f.said().filter((s) => s.includes("report has three parts"))).toHaveLength(1);
    expect(f.said().filter((s) => s.includes("budget"))).toHaveLength(1);
    expect(f.said().filter((s) => s.includes("hiring"))).toHaveLength(1);
    f.c.stop();
  });
});
