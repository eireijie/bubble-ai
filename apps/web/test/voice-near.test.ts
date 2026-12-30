import { afterEach, describe, expect, it, vi } from "vitest";
import { faint, FRAME_MS, nearGate, onlyNear, type Heard, type NearGate } from "../src/voice/near.ts";

afterEach(() => vi.unstubAllGlobals());

/** Speech at this loudness for this long: syllables with dips between them, and a breath every second or so. */
const speech = (loud: number, seconds: number) => Array.from({ length: (seconds * 1000) / FRAME_MS }, (_, i) => (i % 60 > 54 ? 0.0005 : loud * (0.35 + 0.65 * Math.abs(Math.sin(i * 0.31)))));
const quiet = (seconds: number) => Array.from({ length: (seconds * 1000) / FRAME_MS }, () => 0.0005);
const share = (gate: (rms: number) => number, frames: number[]) => frames.filter((f) => gate(f) > 0).length / frames.length;

describe("hearing the caller and not the room", () => {
  it("lets the caller through from the first word, and shuts out someone much quieter after that", () => {
    const gate = nearGate();
    expect(share(gate, speech(0.06, 3))).toBeGreaterThan(0.95);
    share(gate, quiet(1));
    expect(share(gate, speech(0.006, 10))).toBe(0);
    expect(share(gate, speech(0.06, 3))).toBeGreaterThan(0.95);
  });
  it("knows whom to hear from the call before, even when the room talks first", () => {
    const gate = nearGate(0.06);
    expect(share(gate, speech(0.006, 10))).toBe(0);
    expect(share(gate, speech(0.06, 3))).toBeGreaterThan(0.95);
  });
  it("isn't thrown by a slam, and follows someone who moves away", () => {
    const gate = nearGate();
    share(gate, speech(0.05, 4));
    share(gate, Array(6).fill(0.6));
    share(gate, quiet(1));
    expect(share(gate, speech(0.05, 2))).toBeGreaterThan(0.95);
    // much further off: not heard at once, but not shut out for good
    share(gate, speech(0.008, 60));
    expect(share(gate, speech(0.008, 3))).toBeGreaterThan(0.95);
  });
  it("keeps hearing the same person when they talk more softly than a moment ago", () => {
    // on a real call the owner was three times as loud after forty seconds, then talked on as before
    for (const loud of [0.06, 0.08]) {
      const gate = nearGate();
      share(gate, speech(loud, 8));
      share(gate, quiet(1));
      expect(share(gate, speech(0.025, 4))).toBeGreaterThan(0.95);
    }
  });
  it("lets a sentence trail off, but isn't held open by someone far quieter", () => {
    const gate = nearGate();
    share(gate, speech(0.06, 4));
    // its last words are a sixth as loud
    expect(share(gate, Array(20).fill(0.01))).toBe(1);
    // a television across the room goes on after them: a second and a half later it's shut
    share(gate, Array(75).fill(0.009));
    expect(share(gate, Array(200).fill(0.009))).toBe(0);
  });
  // real speech peaks now and then: mostly soft, one syllable in ten twice as loud
  const peaky = (loud: number, seconds: number) => Array.from({ length: (seconds * 1000) / FRAME_MS }, (_, i) => loud * (i % 50 < 4 ? 1.6 : 0.6));
  const since = (gate: NearGate, frames: number[]): Heard => { const { voiced, strong, clear } = gate; frames.forEach((f) => gate(f)); return { voiced: gate.voiced - voiced, strong: gate.strong - strong, clear: gate.clear - clear }; };
  it("tells a whole phrase from across the room from the caller talking softly", () => {
    const gate = nearGate();
    since(gate, speech(0.06, 6)); share(gate, quiet(1));
    const across = since(gate, peaky(0.0085, 4)); share(gate, quiet(1));
    expect(across.voiced).toBeGreaterThan(25);
    expect(faint(across)).toBe(true);
    expect(faint(since(gate, speech(0.02, 4)))).toBe(false);
  });
  it("hears a yes over a television, and doesn't learn how loud the caller is from it", () => {
    const gate = nearGate();
    since(gate, speech(0.06, 6));
    const near = gate.near;
    const tv = peaky(0.0085, 20);
    expect(faint(since(gate, [...tv, ...speech(0.05, 0.4), ...tv.slice(0, 50)]))).toBe(false);
    expect(gate.near).toBeGreaterThan(near * 0.8);
    expect(faint({ voiced: 8, strong: 1, clear: 0 })).toBe(false);
  });
  it("judges every turn by itself, also after a sound that never became words", async () => {
    let post!: (h: Heard & { near: number }) => void;
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
    vi.stubGlobal("AudioWorkletNode", class { port = { set onmessage(f: (e: { data: unknown }) => void) { post = (data) => f({ data }); } }; connect = (to: unknown) => to; });
    const context = { audioWorklet: { addModule: async () => {} }, createMediaStreamDestination: () => ({ stream: "out" }), createMediaStreamSource: () => ({ connect: (to: unknown) => to }) } as unknown as AudioContext;
    const mic = await onlyNear(context, {} as MediaStream);
    post({ near: 0.05, voiced: 200, strong: 6, clear: 0 });
    expect(faint(mic.turn())).toBe(true);
    for (let i = 0; i < 12; i++) post({ near: 0.05, voiced: 200, strong: 6, clear: 0 });
    // still the same turn until something else is heard: its words can come late
    expect(faint(mic.turn())).toBe(true);
    post({ near: 0.05, voiced: 220, strong: 12, clear: 0 });
    expect(mic.turn()).toEqual({ voiced: 20, strong: 6, clear: 0 });
    mic.next();
    expect(mic.turn()).toEqual({ voiced: 0, strong: 0, clear: 0 });
  });
  it("evens out a quiet voice for the recogniser, up to a point", () => {
    const loud = nearGate(), soft = nearGate();
    share(loud, speech(0.1, 3)); share(soft, speech(0.01, 3));
    expect(soft(0.01)).toBeGreaterThan(loud(0.1) * 5);
    expect(soft(0.01)).toBeLessThanOrEqual(10);
  });
  it("is written so it can run on its own in the audio thread", () => {
    const alone = new Function(`return (${nearGate.toString()})`)() as typeof nearGate;
    expect(share(alone(0.06), speech(0.06, 1))).toBeGreaterThan(0.9);
  });
});
