import { afterEach, describe, expect, it, vi } from "vitest";
import { REST_MS, VoiceCall } from "../src/voice/call.ts";
import type { ListenCallbacks } from "../src/voice/providers.ts";
import { unfinished } from "../src/voice/text.ts";

afterEach(() => { vi.useRealTimers(); });

async function started() {
  vi.useFakeTimers();
  let cb!: ListenCallbacks;
  const send = vi.fn(async (_: string) => ({ id: "sent" }));
  const call = new VoiceCall({ agentId: "a", channelId: "dm", cloudListening: false, send, update: () => {}, speaker: { speak: async () => {}, cancel: () => {} }, listener: (c) => { cb = c; return { start: async () => {}, stop: () => {} }; } });
  await call.start();
  return { call, cb, send };
}

describe("a pause in the middle of a thought", () => {
  it("is told from the end of one", () => {
    for (const t of ["I'm all right. The only...", "I was thinking, maybe,", "Can you send it to the", "So I looked at it and"]) expect(unfinished(t), t).toBe(true);
    for (const t of ["Hello?", "What's up", "Five years ago.", "Check my calendar.", "Yes", "I am", "What is that for", "Send it to Sam"]) expect(unfinished(t), t).toBe(false);
  });
  it("waits for the rest and sends it as one", async () => {
    const f = await started();
    f.cb.final("I'm all right. The only...");
    expect(f.send).not.toHaveBeenCalled();
    f.cb.partial("problem is");
    expect(f.call.state.userCaption).toBe("I'm all right. The only... problem is");
    await vi.advanceTimersByTimeAsync(REST_MS + 500);
    f.cb.final("problem is the heating.");
    await vi.advanceTimersByTimeAsync(0);
    expect(f.send.mock.calls).toEqual([["I'm all right. The only... problem is the heating."]]);
    f.call.stop();
  });
  it("sends what there is when nothing more comes, and nothing after hanging up or muting", async () => {
    const f = await started();
    f.cb.final("Send it to the");
    await vi.advanceTimersByTimeAsync(REST_MS);
    expect(f.send).toHaveBeenCalledWith("Send it to the");
    f.cb.final("And then the");
    await f.call.mute(true);
    await vi.advanceTimersByTimeAsync(REST_MS * 2);
    expect(f.send).toHaveBeenCalledTimes(1);
    f.call.stop();
  });
});

describe("everything not sent yet, heard as one", () => {
  const heard = (text: string, parts: number) => ({ text, parts, sent: vi.fn() });
  it("replaces the pieces it covers, so a scrap after a pause isn't left misheard", async () => {
    const f = await started();
    f.cb.final("I was looking for things like", undefined, heard("I was looking for things like", 0));
    const both = heard("I was looking for things like comp sci and finance.", 1);
    f.cb.final("Comps. I financed.", undefined, both);
    await vi.advanceTimersByTimeAsync(REST_MS);
    expect(f.send.mock.calls).toEqual([["I was looking for things like comp sci and finance."]]);
    expect(both.sent).toHaveBeenCalledTimes(1);
    f.call.stop();
  });
  it("doesn't turn a plain stop into something to send", async () => {
    const f = await started();
    f.cb.final("Stop.", undefined, heard("Stopped.", 0));
    await vi.advanceTimersByTimeAsync(REST_MS);
    expect(f.send).not.toHaveBeenCalled();
    f.call.stop();
  });
  it("isn't used when it covers something else, or lost most of what was said", async () => {
    const f = await started();
    f.cb.final("Send it to the", undefined, heard("Send it to the", 0));
    f.cb.final("whole team today.", undefined, heard("Hello. Send it to the whole team today.", 2));
    await vi.advanceTimersByTimeAsync(REST_MS);
    f.cb.final("Then call me back this evening.", undefined, heard("Then.", 0));
    await vi.advanceTimersByTimeAsync(REST_MS);
    expect(f.send.mock.calls).toEqual([["Send it to the whole team today."], ["Then call me back this evening."]]);
    f.call.stop();
  });
  it("begins afresh after a message, and after a sound that was nothing", async () => {
    const f = await started();
    const first = heard("What's the weather?", 0), noise = heard("Um.", 0);
    f.cb.final("What's the weather?", undefined, first);
    await vi.advanceTimersByTimeAsync(REST_MS);
    expect(first.sent).toHaveBeenCalled();
    f.cb.final("Um.", undefined, noise);
    expect(noise.sent).toHaveBeenCalled();
    expect(f.send).toHaveBeenCalledTimes(1);
    f.call.stop();
  });
  it("starts the agent early on the same words that are sent", async () => {
    vi.useFakeTimers();
    let cb!: ListenCallbacks;
    const send = vi.fn(async (..._: unknown[]) => ({ id: "sent" })), early = vi.fn(async (_: string) => "early_1");
    const call = new VoiceCall({ agentId: "a", channelId: "dm", cloudListening: false, send, early, update: () => {}, speaker: { speak: async () => {}, cancel: () => {} }, listener: (c) => { cb = c; return { start: async () => {}, stop: () => {} }; } });
    await call.start();
    cb.pause!("Whats the whether?", heard("What's the weather?", 0));
    await vi.advanceTimersByTimeAsync(300);
    cb.final("Whats the whether?", undefined, heard("What's the weather?", 0));
    await vi.advanceTimersByTimeAsync(REST_MS);
    expect(early.mock.calls.map(([words]) => words)).toEqual(["What's the weather?"]);
    expect(send.mock.calls).toEqual([["What's the weather?", "early_1"]]);
    call.stop();
  });
});
