import fs from "node:fs";
import { BUBBLE_VOICES } from "@bubble-ai/core";
import { describe, expect, it, vi } from "vitest";
import { phoneVoice, soundText, type PhoneSound } from "../src/voice/phoneVoice.ts";

/** An engine that makes `pieces` bits of sound for anything, and says what it was asked. */
function fixture(pieces = 2) {
  const told: PhoneSound[] = [], said: { text: string; voice?: string }[] = [], disposed = vi.fn(), paces: number[] = [];
  let hold: Promise<void> | null = null;
  const page = phoneVoice((s) => told.push(s), async (pace) => {
    paces.push(pace);
    return { sampleRate: 24_000, dispose: disposed, stream: async function* (text: string, o: { voice?: string; signal?: AbortSignal }) {
      said.push({ text, voice: o.voice });
      for (let i = 0; i < pieces; i++) { if (hold) await hold; if (o.signal?.aborted) throw new Error("stopped"); yield new Float32Array([0.5, -0.5]); }
    } } as never;
  });
  return { page, told, said, disposed, paces, wait: (p: Promise<void>) => { hold = p; } };
}

describe("Bubble's voice for the iPhone app", () => {
  it("has the same voices there, in the same order", () => {
    const app = fs.readFileSync(new URL("../../ios/Wisp/AgentExtras.swift", import.meta.url), "utf8");
    expect(app).toContain(BUBBLE_VOICES.map((v) => `("${v.id}", "${v.name}", "${v.about}")`).join(", "));
  });

  it("hands over 16-bit sound, the lowest byte first, and nothing past full loudness", () => {
    const bytes = [...atob(soundText(new Float32Array([0, 1, -1, 2, 0.5])))].map((c) => c.charCodeAt(0));
    const samples = new DataView(new Uint8Array(bytes).buffer);
    expect([0, 1, 2, 3, 4].map((i) => samples.getInt16(i * 2, true))).toEqual([0, 32767, -32767, 32767, 16384]);
  });

  it("says it in the voice asked for, bit by bit, and is loaded once for a speed", async () => {
    const f = fixture();
    await f.page.load(1);
    await f.page.say(7, "Hello there.", "hugh", 1);
    expect(f.said).toEqual([{ text: "Hello there.", voice: "hugh" }]);
    expect(f.told.map((s) => [s.id, s.rate])).toEqual([[7, 24_000], [7, 24_000]]);
    expect(f.paces).toHaveLength(1);
    await f.page.say(8, "Faster.", "hugh", 1.5);
    expect(f.paces).toHaveLength(2);
    await vi.waitFor(() => expect(f.disposed).toHaveBeenCalledTimes(1));
  });

  it("stops quietly when told to", async () => {
    const f = fixture();
    let go!: () => void;
    f.wait(new Promise<void>((r) => { go = r; }));
    const saying = f.page.say(1, "A long answer.", "hadley", 1);
    await vi.waitFor(() => expect(f.said).toHaveLength(1));
    f.page.stop(1);
    go();
    await saying;
    expect(f.told).toEqual([]);
  });

  it("says why it can't speak, and tries again the next time", async () => {
    let tries = 0;
    const page = phoneVoice(() => {}, async () => { tries++; throw new Error("no room"); });
    await expect(page.load(1)).rejects.toThrow("no room");
    await expect(page.load(1)).rejects.toThrow("no room");
    expect(tries).toBe(2);
  });
});
