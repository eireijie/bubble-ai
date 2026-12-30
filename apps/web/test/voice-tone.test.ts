import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BANDS, features, LENGTH, RATE, STEPS } from "../src/voice/tone/features.ts";
import { listenToTone, toneParts } from "../src/voice/tone/tone.ts";
import type { Answer, Ask } from "../src/voice/tone/worker.ts";

describe("what the tone judge hears", () => {
  const wave = (hz: number, loud: number, from: number, to: number) => (i: number) => (i >= from * RATE && i < to * RATE ? loud * Math.sin((2 * Math.PI * hz * i) / RATE) : 0);
  const sound = (seconds: number, ...waves: ((i: number) => number)[]) => Float32Array.from({ length: seconds * RATE }, (_, i) => waves.reduce((n, w) => n + w(i), 0));
  /** the band that stands out at a moment, counted back from the end */
  const band = (f: Float32Array, before: number) => { const t = STEPS - 1 - Math.round(before * 100); return Array.from({ length: BANDS }, (_, b) => f[b * STEPS + t]!).reduce((best, v, b, all) => (v > all[best]! ? b : best), 0); };
  it("puts a sound at its pitch and its moment, with the end of it at the end", () => {
    const f = features(sound(1.5, wave(440, 0.2, 0, 1), wave(1800, 0.2, 1, 1.25)));
    expect(f).toHaveLength(BANDS * STEPS);
    expect(band(f, 1)).toBe(11);
    expect(band(f, 0.35)).toBe(41);
    // nothing before it and nothing after it
    expect(new Set([0, 300, 640, STEPS - 5].map((t) => f[11 * STEPS + t]!.toFixed(4))).size).toBe(1);
  });
  it("hears the same whether it was loud or soft, and only the last eight seconds", () => {
    const loud = features(sound(2, wave(300, 0.4, 0, 1.6))), soft = features(sound(2, wave(300, 0.02, 0, 1.6)));
    expect(Math.max(...loud.map((v, i) => Math.abs(v - soft[i]!)))).toBeLessThan(0.02);
    const end = sound(8, wave(500, 0.2, 5, 7)), long = new Float32Array(LENGTH * 2);
    long.set(sound(8, wave(2500, 0.5, 0, 8)));
    long.set(end, LENGTH);
    expect(features(long)).toEqual(features(end));
  });
});

describe("asking the tone judge", () => {
  let asked: Ask[] = [], tell: (a: Answer) => void = () => {}, terminated = 0;
  const parts = { ...toneParts };
  beforeEach(() => {
    vi.useFakeTimers();
    asked = []; terminated = 0;
    toneParts.model = () => "/model";
    toneParts.worker = () => { const w = { onmessage: null as ((e: MessageEvent) => void) | null, onerror: null, postMessage: (a: Ask) => void asked.push(a), terminate: () => void terminated++ }; tell = (a) => w.onmessage?.({ data: a } as MessageEvent); return w as never; };
  });
  afterEach(() => { Object.assign(toneParts, parts); vi.useRealTimers(); });
  const pcm = (seconds: number, loud: number) => Int16Array.from({ length: seconds * RATE }, (_, i) => (i % 2 ? loud : -loud) * 32767).buffer as ArrayBuffer;
  const last = () => asked.at(-1) as { id: number; sound: Float32Array };

  it("asks about what was heard up to now, and passes on the answer", async () => {
    const t = listenToTone();
    expect(asked).toEqual([{ load: "/model" }]);
    expect(await t.done()).toBeNull();
    t.add(pcm(0.5, 0.1)); t.add(pcm(0.2, 0));
    const p = t.done();
    expect(last().sound).toHaveLength(0.7 * RATE);
    tell({ id: last().id, done: 0.12 });
    expect(await p).toBe(0.12);
    t.stop();
    expect(terminated).toBe(1);
  });
  it("keeps to the last eight seconds, and to one thought", () => {
    const t = listenToTone();
    for (let i = 0; i < 30; i++) t.add(pcm(0.5, 0.1));
    void t.done();
    expect(last().sound).toHaveLength(LENGTH);
    t.add(pcm(2, 0)); t.add(pcm(1, 0)); t.add(pcm(0.5, 0.2)); void t.done();
    expect(last().sound).toHaveLength(0.5 * RATE);
    t.stop();
  });
  it("stops asking on a computer that's always late with it", async () => {
    const t = listenToTone();
    t.add(pcm(0.5, 0.1));
    const after = async (ms: number) => { const p = t.done(); await vi.advanceTimersByTimeAsync(ms); tell({ id: last().id, done: 0.9 }); return p; };
    expect([await after(900), await after(100), await after(900), await after(900)]).toEqual([0.9, 0.9, 0.9, 0.9]);
    const asks = asked.length;
    expect(await t.done()).toBeNull();
    expect(asked).toHaveLength(asks);
    t.stop();
  });
  it("is quiet about it when it can't say: too late, asked again, no model, hung up", async () => {
    const t = listenToTone();
    t.add(pcm(0.5, 0.1));
    const late = t.done();
    await vi.advanceTimersByTimeAsync(1200);
    expect(await late).toBeNull();
    const older = t.done(), newer = t.done();
    expect(await older).toBeNull();
    tell({ ready: false });
    expect(await newer).toBeNull();
    expect(await t.done()).toBeNull();
    const u = listenToTone();
    u.add(pcm(0.5, 0.1));
    const p = u.done();
    u.stop();
    expect(await p).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
