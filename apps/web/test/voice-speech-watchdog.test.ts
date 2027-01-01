// The call never sits on "speaking" when a voice doesn't start or never says it ended.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientEvent, Message } from "@bubble-ai/core";
import { speechDeadline, VoiceCall } from "../src/voice/call.ts";
import { SOUND_BLOCKED } from "../src/voice/output.ts";
import type { ListenCallbacks } from "../src/voice/providers.ts";

afterEach(() => { vi.useRealTimers(); });

/** A call whose voice never comes back to say that it's done. */
async function stuck(more: { cloudListening?: boolean; answer?: (text: string) => boolean; stopWork?: () => Promise<void> } = {}) {
  vi.useFakeTimers();
  let cb!: ListenCallbacks;
  const speaker = { throughPage: true, speak: vi.fn((_text: string, _level: (n: number) => void) => new Promise<void>(() => {})), cancel: vi.fn(), prepare: () => {} };
  const says = vi.fn();
  const call = new VoiceCall({
    agentId: "ghost", channelId: "dm", cloudListening: false, update: () => {}, says, speaker, ...more,
    send: async () => ({ id: "sent1" }),
    listener: (callbacks) => { cb = callbacks; return { start: async () => {}, stop: () => {} }; },
  });
  await call.start();
  cb.final("Summarise it");
  await vi.advanceTimersByTimeAsync(0);
  const reply = (body: string, parts: Message["parts"] = []) => call.event({ type: "message", message: { id: "m1", channelId: "dm", threadId: null, author: { kind: "agent", id: "ghost" }, body, parts, hop: 1, createdAt: new Date().toISOString() } } as ClientEvent);
  const write = (text: string) => call.event({ type: "run_event", runId: "r1", agentId: "ghost", channelId: "dm", threadId: null, event: { type: "text", text } } as ClientEvent);
  const report = (id: string, body: string) => call.event({ type: "message", message: { id, channelId: "dm", threadId: null, author: { kind: "agent", id: "ghost" }, body, parts: [{ type: "status", text: "Finished on its own" }], hop: 1, createdAt: new Date().toISOString() } } as ClientEvent);
  return { call, cb, report, speaker, says, reply, write, said: () => speaker.speak.mock.calls.map((c) => c[0]) };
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
    f.cb.final("Never mind that now");
    f.call.soundOn();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.said()).toHaveLength(2);
    expect(f.call.state.error).toBe("");
    f.call.stop();
  });
  /** A call with one answer kept for a tap; after that its voice works. */
  async function kept(more: Parameters<typeof stuck>[0] = {}) {
    const f = await stuck(more);
    f.speaker.speak.mockRejectedValueOnce(new Error(SOUND_BLOCKED));
    f.write("The first part is about money. ");
    await vi.advanceTimersByTimeAsync(0);
    f.speaker.speak.mockClear();
    f.speaker.speak.mockResolvedValue(undefined);
    return f;
  }
  it("keeps the answer through a cough, or words that came to nothing", async () => {
    for (const noise of [(f: Awaited<ReturnType<typeof kept>>) => f.cb.activity?.(true), (f: Awaited<ReturnType<typeof kept>>) => { f.cb.partial("hold on a moment"); f.cb.final(""); }]) {
      const f = await kept({ cloudListening: true });
      noise(f);
      f.call.soundOn();
      await vi.advanceTimersByTimeAsync(0);
      expect(f.said()).toEqual(["The first part is about money."]);
      expect(f.call.state.error).toBe("");
      f.call.stop();
    }
  });
  it("doesn't talk over someone who taps while they speak, and says it once that came to nothing", async () => {
    const f = await kept();
    f.cb.partial("actually could you check");
    f.call.soundOn();
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.said()).toEqual([]);
    f.cb.final("");
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.said()).toEqual(["The first part is about money."]);
    f.call.stop();
    // and a real request takes its place
    const g = await kept();
    g.cb.partial("actually could you check");
    g.call.soundOn();
    g.cb.final("Actually could you check the photos.");
    await vi.advanceTimersByTimeAsync(2000);
    expect(g.said()).toEqual([]);
    g.call.stop();
  });
  it("keeps the answer through an okay", async () => {
    const f = await kept({ stopWork: async () => {} });
    f.cb.final("okay");
    await vi.advanceTimersByTimeAsync(0);
    f.call.soundOn();
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.said()).toEqual(["The first part is about money."]);
    f.call.stop();
  });
  it("lets its question be answered when the sound is blocked once more after a tap", async () => {
    const f = await kept();
    f.reply("The first part is about money. Shall I go ahead?", [{ type: "approval", approvalId: "ask1", summary: "Go ahead" }] as never);
    f.speaker.speak.mockRejectedValue(new Error(SOUND_BLOCKED));
    f.call.soundOn();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.says).toHaveBeenLastCalledWith("ask1");
    f.call.stop();
  });
  it("doesn't open a kept question to a yes again because of something the call itself has to say", async () => {
    const f = await kept();
    f.reply("The first part is about money. Shall I go ahead?", [{ type: "approval", approvalId: "ask1", summary: "Go ahead" }] as never);
    const before = f.says.mock.calls.length;
    f.call.voiceChanged();
    expect(f.says).toHaveBeenCalledTimes(before);
    f.call.stop();
  });
  it("keeps the answer when the work goes on for long", async () => {
    const f = await kept();
    await vi.advanceTimersByTimeAsync(21_000);
    expect(f.call.state).toMatchObject({ longWork: true, agentCaption: "The first part is about money." });
    f.call.soundOn();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.said()).toEqual(["The first part is about money."]);
    f.call.stop();
  });
  it("lets a question that shows but can't be heard be answered out loud", async () => {
    const answer = vi.fn((text: string) => text === "yes");
    const f = await kept({ answer });
    f.reply("The first part is about money. Shall I go ahead?", [{ type: "approval", approvalId: "ask1", summary: "Go ahead" }] as never);
    expect(f.says).toHaveBeenLastCalledWith("ask1");
    f.cb.final("yes");
    await vi.advanceTimersByTimeAsync(0);
    expect(answer.mock.calls.at(-1)![0]).toBe("yes");
    // answered: it isn't asked again at the tap
    f.call.soundOn();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.said()).toEqual([]);
    f.call.stop();
  });
  it("holds word of finished work until it can be heard", async () => {
    const f = await stuck();
    f.reply("Done.");
    await vi.advanceTimersByTimeAsync(speechDeadline("Done.") + 10);
    f.speaker.speak.mockClear();
    f.speaker.speak.mockRejectedValueOnce(new Error(SOUND_BLOCKED));
    f.speaker.speak.mockResolvedValue(undefined);
    f.report("r1", "The backup is finished.");
    f.report("r2", "The photos are sorted.");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.said()).toEqual(["The backup is finished."]);
    f.call.soundOn();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.said()).toEqual(["The backup is finished.", "The backup is finished.", "The photos are sorted."]);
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
