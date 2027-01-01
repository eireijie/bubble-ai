import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientEvent, Message } from "@bubble-ai/core";
import { REPORT_PAUSE_MS, VoiceCall } from "../src/voice/call.ts";
import type { ListenCallbacks } from "../src/voice/providers.ts";

// What an agent finished on its own, said on a call; its voice turned off; and telling the Mac when you speak.

afterEach(() => vi.useRealTimers());

async function fixture() {
  vi.useFakeTimers();
  let cb!: ListenCallbacks;
  let done = () => {};
  let quiet = false;
  const speaker = { throughPage: true, speak: vi.fn((_text: string) => new Promise<void>((resolve) => { done = resolve; })), cancel: vi.fn(() => done()) };
  const speaking = vi.fn();
  const messages: Message[] = [];
  const call = new VoiceCall({
    agentId: "ghost", channelId: "dm", cloudListening: false, speaker, speaking, quiet: () => quiet,
    listener: (callbacks) => { cb = callbacks; return { start: async () => {}, stop: () => {} }; },
    send: vi.fn(async () => ({ id: "sent" })), update: () => {}, messages: () => messages, refresh: async () => {},
  });
  await call.start();
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return {
    call, speaker, speaking, messages, settle,
    cb: () => cb,
    said: () => speaker.speak.mock.calls.map((c) => c[0]),
    finish: async () => { done(); await settle(); },
    hush: (on: boolean) => { quiet = on; },
  };
}
let n = 0;
const message = (body: string, parts: Message["parts"] = [], over: Partial<Message> = {}): Message => ({ id: `m${++n}`, channelId: "dm", threadId: null, author: { kind: "agent", id: "ghost" }, body, parts, hop: 1, createdAt: new Date().toISOString(), ...over });
const report = (body = "I've booked the table. It's for four.\n\nAll of it is under “Book it” beside this chat.", status = "Finished on its own") => message(body, [{ type: "status", text: status }]);
const posted = (m: Message): ClientEvent => ({ type: "message", message: m });

describe("what it finished on its own", () => {
  it("is said in a quiet moment, once, its first sentence only", async () => {
    const f = await fixture();
    const m = report();
    f.call.event(posted(m));
    await vi.advanceTimersByTimeAsync(REPORT_PAUSE_MS - 1);
    expect(f.said()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.said()).toEqual(["I've booked the table."]);
    f.call.event(posted(m));
    await f.finish();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.said()).toHaveLength(1);
    f.call.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is said to the end of that sentence, past a colon or a line break", async () => {
    for (const [body, said] of [
      ["The backup is finished: 42 files were copied to the drive. Nothing failed.", "The backup is finished: 42 files were copied to the drive."],
      ["The weekly report is ready\nIt covers all five shops. More is in the file.", "The weekly report is ready It covers all five shops."],
      ["Dr. Lee moved your visit; it's now on Friday at 5 p.m. Nothing else changed.", "Dr. Lee moved your visit; it's now on Friday at 5 p.m."],
      ["The upload is finished: all of it is there", "The upload is finished: all of it is there"],
    ] as const) {
      const f = await fixture();
      f.call.event(posted(report(body)));
      await vi.advanceTimersByTimeAsync(REPORT_PAUSE_MS);
      expect(f.said()).toEqual([said]);
      f.call.stop();
    }
  });

  it("is never said over you, or before the answer you're waiting for", async () => {
    const f = await fixture();
    f.cb().activity(true);
    f.call.event(posted(report()));
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.said()).toEqual([]);
    f.cb().activity(false);
    f.cb().partial("And what about lunch");
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.said()).toEqual([]);
    f.cb().final("And what about lunch"); await f.settle();
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.said()).toEqual([]);
    expect(f.call.state.waiting).toBe(true);
    f.call.event(posted(message("Lunch is at one.")));
    expect(f.said()).toEqual(["Lunch is at one."]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.said()).toHaveLength(1);
    await f.finish();
    await vi.advanceTimersByTimeAsync(REPORT_PAUSE_MS);
    expect(f.said()).toEqual(["Lunch is at one.", "I've booked the table."]);
    f.call.stop();
  });

  it("waits for another pause when you speak during the first", async () => {
    const f = await fixture();
    f.call.event(posted(report()));
    await vi.advanceTimersByTimeAsync(REPORT_PAUSE_MS - 100);
    f.cb().activity(true);
    await vi.advanceTimersByTimeAsync(200);
    f.cb().activity(false);
    await vi.advanceTimersByTimeAsync(REPORT_PAUSE_MS - 1);
    expect(f.said()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.said()).toEqual(["I've booked the table."]);
    f.call.stop();
  });

  it("isn't the answer to what you asked, heard live or after reconnecting", async () => {
    const f = await fixture();
    f.cb().final("What's the weather"); await f.settle();
    f.call.event(posted(report("I couldn't finish “Book it”. They're closed.\n\nIt's under “Book it”.", "Couldn't finish on its own")));
    expect(f.call.state.waiting).toBe(true);
    f.call.disconnect();
    f.messages.push(report());
    await f.call.start();
    expect(f.call.state.waiting).toBe(true);
    expect(f.said()).toEqual([]);
    f.call.event(posted(message("Sunny.")));
    await f.finish();
    await vi.advanceTimersByTimeAsync(REPORT_PAUSE_MS);
    await f.finish();
    await vi.advanceTimersByTimeAsync(REPORT_PAUSE_MS);
    expect(f.said()).toEqual(["Sunny.", "I couldn't finish “Book it”.", "I've booked the table."]);
    f.call.stop();
  });
});

describe("its voice off", () => {
  it("shows what it says as captions and plays nothing", async () => {
    const f = await fixture();
    f.hush(true);
    f.cb().final("How did it go"); await f.settle();
    f.call.event(posted(message("All six went. Sam has the list.")));
    expect(f.said()).toEqual([]);
    expect(f.call.state).toMatchObject({ speaking: false, agentCaption: "All six went. Sam has the list." });
    // nothing played, so what you say next is heard as yours, not as its echo
    f.cb().final("All six"); await f.settle();
    expect(f.call.state.userCaption).toBe("All six");
    f.call.stop();
  });

  it("stops what's being said the moment it's turned off", async () => {
    const f = await fixture();
    f.cb().final("How did it go"); await f.settle();
    f.call.event({ type: "run_event", runId: "r", agentId: "ghost", channelId: "dm", threadId: null, event: { type: "text", text: "The first part is here. " } } as ClientEvent);
    expect(f.call.state.speaking).toBe(true);
    f.hush(true);
    f.speaker.cancel();
    f.call.event(posted(message("The first part is here. The second part follows.")));
    await f.settle();
    expect(f.said()).toEqual(["The first part is here."]);
    expect(f.call.state).toMatchObject({ speaking: false, agentCaption: "The first part is here. The second part follows." });
    f.call.stop();
  });
});

describe("telling the Mac app when you speak", () => {
  it("says when you begin and stop, whatever ends it", async () => {
    const f = await fixture();
    f.cb().activity(true);
    f.cb().activity(true);
    f.cb().activity(false);
    expect(f.speaking.mock.calls).toEqual([[true], [false]]);
    f.cb().activity(true);
    await f.call.mute(true);
    expect(f.speaking).toHaveBeenLastCalledWith(false);
    await f.call.mute(false);
    f.cb().activity(true);
    f.call.stop();
    expect(f.speaking.mock.calls.slice(-2)).toEqual([[true], [false]]);
  });
});
