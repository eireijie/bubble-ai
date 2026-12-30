import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CodexVoiceInput } from "@bubble-ai/adapters";
import type { HubToNode, NodeToHub } from "@bubble-ai/core";
import { CALL_MAX_MS, LiveVoices, MAX_CALLS, canCarryVoice } from "../src/live-voice.ts";

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-voice-test-"));
afterEach(() => { vi.useRealTimers(); });
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));
const msg = (voiceId: string): Extract<HubToNode, { type: "voice_start" }> => ({ type: "voice_start", requestId: "r", voiceId, sdp: "offer", voice: "juniper", prompt: "You are Harry", items: [] });

function fixture(start?: (binary: string, input: CodexVoiceInput) => Promise<any>) {
  const sent: NodeToHub[] = [], inputs: CodexVoiceInput[] = [];
  const session = { sdp: "answer", speak: vi.fn(), note: vi.fn(), stop: vi.fn() };
  const voices = new LiveVoices({ folder: path.join(folder, "voice"), send: (m) => sent.push(m), log: () => {}, start: (start ?? (async (_b: string, input: CodexVoiceInput) => { inputs.push(input); return session; })) as never });
  return { voices, sent, inputs, session };
}

describe("live voice on a device", () => {
  it("carries a call in an empty folder, passes words on, and lets go after hanging up", async () => {
    const f = fixture();
    const done = vi.fn();
    expect(await f.voices.start(msg("c1"), "codex", { env: {} }, done)).toBe("answer");
    const { cwd } = f.inputs[0];
    expect(fs.readdirSync(cwd)).toEqual([]);
    f.voices.say("c1", "Hello");
    f.voices.say("c1", "Quietly", true);
    f.voices.say("other", "Nobody");
    expect(f.session.speak.mock.calls).toEqual([["Hello"]]);
    expect(f.session.note.mock.calls).toEqual([["Quietly"]]);
    f.voices.stop("c1");
    expect(f.session.stop).toHaveBeenCalled();
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1), 2000);
    expect(f.sent).toEqual([]);
  });

  it("says when a call ended by itself, once", async () => {
    const f = fixture();
    await f.voices.start(msg("c1"), "codex", { env: {} });
    f.inputs[0].onClosed("You've hit your limit.");
    f.inputs[0].onClosed("again");
    expect(f.sent).toEqual([{ type: "voice_closed", voiceId: "c1", error: "You've hit your limit." }]);
    expect(f.voices.size).toBe(0);
  });

  it("leaves nothing behind when it can't start, or was hung up first", async () => {
    const f = fixture(async () => { throw new Error("no sign-in"); });
    const done = vi.fn();
    await expect(f.voices.start(msg("c1"), "codex", { env: {} }, done)).rejects.toThrow("no sign-in");
    expect(done).toHaveBeenCalledTimes(1);
    expect(f.voices.size).toBe(0);
    let open!: (s: unknown) => void;
    const session = { sdp: "answer", stop: vi.fn() };
    const g = fixture(() => new Promise((r) => { open = r; }));
    const starting = g.voices.start(msg("c2"), "codex", { env: {} });
    await vi.waitFor(() => expect(open).toBeTypeOf("function"));
    g.voices.stop("c2");
    open(session);
    await expect(starting).rejects.toThrow("the call ended");
    expect(session.stop).toHaveBeenCalled();
  });

  it("keeps to a few calls at a time, and ends one nobody hung up", async () => {
    const f = fixture();
    for (let i = 0; i < MAX_CALLS; i++) await f.voices.start(msg(`c${i}`), "codex", { env: {} });
    await expect(f.voices.start(msg("more"), "codex", { env: {} })).rejects.toThrow(/Too many/);
    f.voices.stopAll("paused");
    expect(f.sent).toHaveLength(MAX_CALLS);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const g = fixture();
    await g.voices.start(msg("long"), "codex", { env: {} });
    await vi.advanceTimersByTimeAsync(CALL_MAX_MS);
    expect(g.sent).toMatchObject([{ type: "voice_closed", voiceId: "long" }]);
  });

  it("only says it can when this Codex has live voice switched on", async () => {
    const list = (out: string) => (async () => out) as never;
    expect(await canCarryVoice("codex", list("fast_mode                stable   true\nrealtime_conversation    stable   true\n"))).toBe(true);
    expect(await canCarryVoice("codex", list("realtime_conversation    under development   false\n"))).toBe(false);
    expect(await canCarryVoice("codex", (async () => { throw new Error("ENOENT"); }) as never)).toBe(false);
  });
});
