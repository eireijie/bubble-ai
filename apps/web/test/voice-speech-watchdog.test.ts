// The call never sits on "speaking" when a voice doesn't start or never says it ended.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientEvent, Message } from "@bubble-ai/core";
import { speechDeadline, VoiceCall } from "../src/voice/call.ts";
import { SOUND_BLOCKED } from "../src/voice/output.ts";
import type { ListenCallbacks } from "../src/voice/providers.ts";

afterEach(() => { vi.useRealTimers(); });

/** A call whose voice never comes back to say that it's done. */
async function stuck() {
  vi.useFakeTimers();
  let cb!: ListenCallbacks;
  const speaker = { throughPage: true, speak: vi.fn((_text: string, _level: (n: number) => void) => new Promise<void>(() => {})), cancel: vi.fn(), prepare: () => {} };
  const says = vi.fn();
  const call = new VoiceCall({
    agentId: "ghost", channelId: "dm", cloudListening: false, update: () => {}, says, speaker,
    send: async () => ({ id: "sent1" }),
    listener: (callbacks) => { cb = callbacks; return { start: async () => {}, stop: () => {} }; },
  });
  await call.start();
  cb.final("Summarise it");
  await vi.advanceTimersByTimeAsync(0);
  const reply = (body: string, parts: Message["parts"] = []) => call.event({ type: "message", message: { id: "m1", channelId: "dm", threadId: null, author: { kind: "agent", id: "ghost" }, body, parts, hop: 1, createdAt: new Date().toISOString() } } as ClientEvent);
  const write = (text: string) => call.event({ type: "run_event", runId: "r1", agentId: "ghost", channelId: "dm", threadId: null, event: { type: "text", text } } as ClientEvent);
  return { call, cb, speaker, says, reply, write, said: () => speaker.speak.mock.calls.map((c) => c[0]) };
}

describe("speech that never starts or never ends", () => {
  it("is cut once it should have finished, and what was waiting is said", async () => {
    const f = await stuck();
    f.write("The first part is about money. ");
    f.write("The second part is about people. ");
    f.reply("The first part is about money. The second part is about people.");
    await vi.advanceTimersByTimeAsync(speechDeadline(f.said()[0]!) - 10);
    expect(f.call.state.speaking).toBe(true);
    expect(f.said()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(20);
    expect(f.speaker.cancel).toHaveBeenCalled();
    expect(f.said()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(speechDeadline(f.said()[1]!) + 10);
    expect(f.call.state.speaking).toBe(false);
    f.call.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("gives way at once when it's talked over, and leaves nothing running", async () => {
    const f = await stuck();
    f.write("The first part is about money and it is long. ");
    expect(f.call.state.speaking).toBe(true);
    f.cb.partial("Wait a second please");
    expect(f.call.state.speaking).toBe(false);
    f.call.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("leaves Chinese, Japanese and Korean the time they take: a character is a syllable or more", async () => {
    // about 250 ms a character, at the slowest speed (0.8 of 1.03), and 6 s before it begins
    const slowest = (text: string) => 6000 + (text.length * 250) / (1.03 * 0.8);
    for (const text of ["备份已经完成所有文件都在硬盘上".repeat(12), "バックアップが終わりました".repeat(14), "백업이모두끝났습니다".repeat(18)]) expect(speechDeadline(text)).toBeGreaterThan(slowest(text));
    expect(speechDeadline("The backup is finished.")).toBe(17_000 + 23 * 120);
  });
  it("keeps an answer the browser won't let out, shows it, and says all of it after a tap", async () => {
    const f = await stuck();
    f.speaker.speak.mockRejectedValueOnce(new Error(SOUND_BLOCKED));
    f.write("The first part is about money. ");
    await vi.advanceTimersByTimeAsync(0);
    expect(f.call.state).toMatchObject({ error: SOUND_BLOCKED, speaking: false });
    // what comes meanwhile shows at once, and isn't tried on an output that is blocked
    f.write("The second part is about people. ");
    f.reply("The first part is about money. The second part is about people.");
    expect(f.call.state.agentCaption).toBe("The first part is about money. The second part is about people.");
    expect(f.said()).toHaveLength(1);
    f.speaker.speak.mockResolvedValue(undefined);
    f.call.soundOn();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.said()).toEqual(["The first part is about money.", "The first part is about money.", "The second part is about people."]);
    expect(f.call.state).toMatchObject({ error: "", speaking: false, agentCaption: "The first part is about money. The second part is about people." });
    // one more tap says nothing again
    f.call.soundOn();
    expect(f.said()).toHaveLength(3);
    f.call.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("lets go of a kept answer once the person goes on, and waits for the next tap when it's blocked again", async () => {
    const f = await stuck();
    f.speaker.speak.mockRejectedValue(new Error(SOUND_BLOCKED));
    f.write("The first part is about money. ");
    await vi.advanceTimersByTimeAsync(0);
    f.call.soundOn();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.said()).toHaveLength(2);
    expect(f.call.state.error).toBe(SOUND_BLOCKED);
    f.cb.partial("Never mind that now");
    f.call.soundOn();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.said()).toHaveLength(2);
    f.call.stop();
  });
  it("doesn't take back any other problem when its voice is heard", async () => {
    const f = await stuck();
    f.speaker.speak.mockRejectedValueOnce(new Error("Couldn't play the voice."));
    f.write("The first part is about money. ");
    await vi.advanceTimersByTimeAsync(0);
    f.write("The second part is about people. ");
    f.speaker.speak.mock.calls[1]![1](0.4);
    expect(f.call.state).toMatchObject({ error: "Couldn't play the voice.", speechLevel: 0.4 });
    f.call.stop();
  });
  it("doesn't count a question as read out when it was cut", async () => {
    const f = await stuck();
    f.reply("Should I send it?", [{ type: "approval", approvalId: "ask1", summary: "Send it" }] as never);
    expect(f.says).toHaveBeenCalledExactlyOnceWith("ask1");
    await vi.advanceTimersByTimeAsync(speechDeadline("Should I send it?") + 10);
    expect(f.says).toHaveBeenCalledTimes(1);
    f.call.stop();
  });
});
