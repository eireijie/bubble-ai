// A call says a long clause as soon as it's written, and never says half an abbreviation or the same words twice.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientEvent, Message } from "@bubble-ai/core";
import { VoiceCall } from "../src/voice/call.ts";
import type { ListenCallbacks } from "../src/voice/providers.ts";

afterEach(() => { vi.useRealTimers(); });

async function asked() {
  vi.useFakeTimers();
  let cb!: ListenCallbacks, done = () => {};
  const speak = vi.fn((_text: string) => new Promise<void>((resolve) => { done = resolve; }));
  const call = new VoiceCall({
    agentId: "ghost", channelId: "dm", cloudListening: false, update: () => {},
    speaker: { throughPage: true, speak, cancel: () => done(), prepare: () => {} },
    send: async () => ({ id: "sent1" }),
    listener: (callbacks) => { cb = callbacks; return { start: async () => {}, stop: () => {} }; },
  });
  await call.start();
  cb.final("What did you find?");
  await vi.advanceTimersByTimeAsync(0);
  const write = (text: string) => call.event({ type: "run_event", runId: "r1", agentId: "ghost", channelId: "dm", threadId: null, event: { type: "text", text } } as ClientEvent);
  const reply = (body: string) => call.event({ type: "message", message: { id: "m1", channelId: "dm", threadId: null, author: { kind: "agent", id: "ghost" }, body, parts: [], hop: 1, createdAt: new Date().toISOString() } as Message });
  return { call, write, reply, said: () => speak.mock.calls.map((c) => c[0]), wait: (ms: number) => vi.advanceTimersByTimeAsync(ms), finish: async () => { done(); await vi.advanceTimersByTimeAsync(0); } };
}

describe("the first words of an answer", () => {
  it("are said at the end of a long clause, and the rest follows once, without the clause again", async () => {
    const f = await asked();
    f.write("Here is what I found in the folder: two invoices ");
    expect(f.said()).toEqual(["Here is what I found in the folder:"]);
    f.write("and a receipt. ");
    f.reply("Here is what I found in the folder: two invoices and a receipt.");
    await f.finish();
    await f.finish();
    expect(f.said()).toEqual(["Here is what I found in the folder:", "two invoices and a receipt."]);
    f.call.stop();
  });
  it("don't stop at an abbreviation, even when the agent pauses there", async () => {
    for (const [start, rest] of [["You have a call with Dr.", " Lee at noon."], ["They moved it to 5 p.m.", " tomorrow, in the same room."]] as const) {
      const f = await asked();
      f.write(start);
      await f.wait(1000);
      expect(f.said()).toEqual([]);
      f.write(rest);
      f.reply(start + rest);
      await f.finish();
      expect(f.said()).toEqual([start + rest]);
      f.call.stop();
    }
  });
  it("still go out at a pause after a finished sentence", async () => {
    const f = await asked();
    f.write("You have two meetings.");
    await f.wait(250);
    expect(f.said()).toEqual(["You have two meetings."]);
    f.call.stop();
  });
});
