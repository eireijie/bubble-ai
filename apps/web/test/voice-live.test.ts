import * as near from "../src/voice/near.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientEvent, Message } from "@bubble-ai/core";
import { AGAIN, SURE_MS, TONE_MS, UNFINISHED_MS, UNSURE_MS, VoiceCall } from "../src/voice/call.ts";
import { isNoise, isSpeechEcho, isStopCommand, spokenSentences } from "../src/voice/text.ts";
import { explainsItself, NEEDS_KEY_DESKTOP, planListening } from "../src/voice/engine.ts";
import { createListener, effectiveListen, listenHere, listenPlan, type ListenCallbacks } from "../src/voice/providers.ts";
import type { ListenBridge, ListenEvent } from "../src/voice/native.ts";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** A call whose speech finishes only when the test says so, and whose hub can stop work. */
function fixture(o: { cutOnVoice?: boolean; throughPage?: boolean; messages?: Message[]; answer?: (text: string, sure: boolean, began: number) => boolean | "unsure" | "again"; sure?: () => boolean; quiet?: () => boolean; early?: boolean; opening?: (text: string) => string | null } = {}) {
  vi.useFakeTimers();
  let cb!: ListenCallbacks;
  let done = () => {};
  const speaker = { throughPage: o.throughPage ?? o.cutOnVoice, speak: vi.fn((_text: string, _level: (v: number) => void) => new Promise<void>((resolve) => { done = resolve; })), cancel: vi.fn(() => done()), prepare: vi.fn() };
  const order: string[] = [];
  let n = 0;
  const early = vi.fn(async (_text: string): Promise<string | null> => `early${early.mock.calls.length}`), dropEarly = vi.fn();
  const send = vi.fn(async (text: string, _early?: string) => { order.push(`send:${text}`); return { id: `sent${++n}` }; });
  const stopWork = vi.fn(async (_ids: string[]) => { order.push("stop"); });
  const threads: Record<string, Message[]> = {};
  const says = vi.fn((_question: string | null, _from?: number) => {});
  const call = new VoiceCall({
    agentId: "ghost", channelId: "dm", cloudListening: false, cutOnVoice: o.cutOnVoice, answer: o.answer, says, quiet: o.quiet, ...(o.early ? { early: (words: string) => early(words), dropEarly } : {}), opening: o.opening, speaker, send, stopWork, update: () => {},
    listener: (callbacks) => { cb = callbacks; return { start: async () => {}, stop: () => {}, sure: o.sure }; },
    messages: () => o.messages ?? [], thread: (id) => threads[id] ?? [], refresh: async () => {},
  });
  const said = () => speaker.speak.mock.calls.map((c) => c[0]);
  /** let what is being said finish */
  const finish = async () => { done(); await vi.advanceTimersByTimeAsync(0); };
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return { call, cb: () => cb, speaker, early, dropEarly, send, stopWork, says, said, finish, settle, order, threads };
}
const message = (id: string, body: string, over: Partial<Message> = {}): Message => ({ id, channelId: "dm", threadId: null, author: { kind: "agent", id: "ghost" }, body, parts: [], hop: 1, createdAt: new Date().toISOString(), ...over });
const posted = (m: Message): ClientEvent => ({ type: "message", message: m });
const ran = (event: unknown, over: object = {}) => ({ type: "run_event", runId: "r1", agentId: "ghost", channelId: "dm", threadId: null, event, ...over }) as ClientEvent;
const text = (t: string, over: object = {}) => ran({ type: "text", text: t }, over);

const result_ = ran({ type: "tool_result", name: "Read", output: "" });

async function started(o: Parameters<typeof fixture>[0] = {}) {
  const f = fixture(o);
  await f.call.start();
  return f;
}

describe("(a) replies in a thread that belong to the call", () => {
  it("hears the reply and the streaming under the message the call sent", async () => {
    const f = await started();
    f.cb().final("Count the files"); await f.settle();
    f.call.event(text("There are twelve of them. ", { threadId: "sent1" }));
    expect(f.said()).toEqual(["There are twelve of them."]);
    await f.finish();
    f.call.event(posted(message("reply", "There are twelve of them. Two are empty.", { threadId: "sent1" })));
    await f.settle();
    expect(f.said()).toEqual(["There are twelve of them.", "Two are empty."]);
    expect(f.call.state.waiting).toBe(false);
    f.call.stop();
  });
  it("knows its own message when the socket is faster than the send, and ignores other threads", async () => {
    const f = fixture();
    f.send.mockImplementationOnce(() => new Promise(() => {}));
    await f.call.start();
    f.cb().final("Count the files");
    f.call.event(posted(message("elsewhere", "Not for this call.", { threadId: "someone-else" })));
    expect(f.said()).toEqual([]);
    f.call.event(posted(message("mine", "@ghost Count the files", { author: { kind: "user", id: "me" }, parts: [{ type: "status", text: "Voice message" }] })));
    f.call.event(posted(message("reply", "Twelve.", { threadId: "mine" })));
    expect(f.said()).toEqual(["Twelve."]);
    f.call.stop();
  });
  it("finds a threaded answer that arrived while disconnected", async () => {
    const f = await started();
    f.cb().final("Count the files"); await f.settle();
    f.call.disconnect();
    f.threads.sent1 = [message("late", "Twelve files.", { threadId: "sent1" })];
    await f.call.start();
    expect(f.said()).toEqual(["Twelve files."]);
    expect(f.call.state.waiting).toBe(false);
    f.call.stop();
  });
});

describe("(b) talking over the agent", () => {
  it("stops its speech at once, stops the run, then asks with the new words", async () => {
    const f = await started();
    f.cb().final("Sort all the photos"); await f.settle();
    f.call.event(text("I will sort them by year. Starting now. "));
    expect(f.call.state.speaking).toBe(true);
    const cancels = f.speaker.cancel.mock.calls.length;
    f.cb().partial("Only the ones from");
    expect(f.speaker.cancel.mock.calls.length).toBe(cancels + 1);
    expect(f.call.state.speaking).toBe(false);
    f.cb().final("Only the ones from June"); await f.settle();
    expect(f.order).toEqual(["send:Sort all the photos", "stop", "send:Only the ones from June"]);
    expect(f.stopWork).toHaveBeenCalledWith(["sent1"]);
    // whatever the stopped run still sends is not said
    const before = f.said().length;
    f.call.event(text("The old answer is done. "));
    expect(f.said()).toHaveLength(before);
    f.call.event(text("Sorting June only. ", { runId: "r2" }));
    expect(f.said().at(-1)).toBe("Sorting June only.");
    f.call.stop();
  });
  it("doesn't count an answer that crossed the stop as the answer to the new words", async () => {
    const f = await started();
    let stopped!: () => void;
    f.stopWork.mockImplementationOnce(() => new Promise<void>((resolve) => { stopped = resolve; }));
    f.cb().final("Sort all the photos"); await f.settle();
    f.cb().final("Only June"); await f.settle();
    f.call.event(posted(message("old", "All sorted.")));
    expect(f.said()).toEqual([]);
    expect(f.call.state.waiting).toBe(true);
    stopped(); await f.settle();
    f.call.event(posted(message("new", "June is sorted.")));
    expect(f.said()).toEqual(["June is sorted."]);
    f.call.stop();
  });
  it("still sends the new words when the run can't be stopped, and says so", async () => {
    const f = await started();
    f.stopWork.mockRejectedValueOnce(new Error("Guests can't do that"));
    f.cb().final("Sort all the photos"); await f.settle();
    f.cb().final("Only June"); await f.settle();
    expect(f.send).toHaveBeenCalledTimes(2);
    expect(f.call.state.error).toContain("Couldn't stop it");
    expect(f.call.state.waiting).toBe(true);
    f.call.stop();
  });
  it("doesn't stop anything for a new request after the reply, or for mm-hm", async () => {
    const f = await started();
    f.cb().final("Hello there agent"); await f.settle();
    f.cb().partial("Mm-hmm"); f.cb().final("Mm-hmm");
    f.cb().final("Um"); await f.settle();
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.stopWork).not.toHaveBeenCalled();
    f.call.event(posted(message("reply", "Hi.")));
    f.cb().final("What day is it"); await f.settle();
    expect(f.stopWork).not.toHaveBeenCalled();
    f.call.stop();
  });
  it("lets the work go on through 'okay, thanks', and sends it as usual once there is nothing to stop", async () => {
    const f = await started();
    f.cb().final("Sort all the photos"); await f.settle();
    f.cb().final("Okay, thanks."); await f.settle();
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.stopWork).not.toHaveBeenCalled();
    expect(f.call.state.waiting).toBe(true);
    f.call.event(posted(message("reply", "All sorted.")));
    await f.finish();
    await vi.advanceTimersByTimeAsync(500); // after its voice has died away
    f.cb().final("Great, thanks"); await f.settle();
    expect(f.send).toHaveBeenLastCalledWith("Great, thanks");
    f.call.stop();
  });
  it("cuts on the voice alone only where echo cancellation covers the agent's own", async () => {
    for (const cutOnVoice of [true, false]) {
      const f = await started({ cutOnVoice });
      f.cb().final("Tell me a story"); await f.settle();
      f.call.event(text("Once upon a time there was a bubble. "));
      f.cb().activity(true);
      expect(f.call.state.speaking).toBe(!cutOnVoice);
      f.call.stop();
      vi.useRealTimers();
    }
  });
});

describe("(c) stop, wait, never mind", () => {
  it.each(["Stop.", "wait", "Never mind!", "okay, stop", "nevermind please", "Wait, stop."])("%s stops the work and sends nothing", async (words) => {
    const f = await started();
    f.cb().final("Sort all the photos"); await f.settle();
    f.call.event(text("I am sorting them now. "));
    f.cb().partial(words); f.cb().final(words); await f.settle();
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.stopWork).toHaveBeenCalledTimes(1);
    expect(f.call.state).toMatchObject({ waiting: false, speaking: false, phase: "listening", activity: "" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.said()).toEqual(["I am sorting them now."]);
    f.call.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("still reads the answer out when the work couldn't be stopped", async () => {
    const f = await started();
    f.stopWork.mockRejectedValueOnce(new Error("offline"));
    f.cb().final("Sort all the photos"); await f.settle();
    f.cb().final("Stop"); await f.settle();
    expect(f.call.state).toMatchObject({ waiting: true });
    expect(f.call.state.error).toContain("Couldn't stop it");
    f.call.event(posted(message("reply", "All sorted.")));
    expect(f.said()).toEqual(["All sorted."]);
    f.call.stop();
  });
  it("is only those words: a sentence that starts with them is sent", () => {
    for (const words of ["Stop the server and restart it", "wait for the build", "never mind the gap, book it"]) expect(isStopCommand(words)).toBe(false);
  });
  it("never takes a stopped run's late words for the next answer, when it was first heard of after the stop", async () => {
    const f = await started();
    f.cb().final("Sort all the photos"); await f.settle();
    f.cb().final("Stop"); await f.settle();
    f.call.event(text("Sorting them by date now. "));
    f.cb().final("Put them in albums"); await f.settle();
    f.call.event(text("All of them are sorted by date now. "));
    expect(f.said()).toEqual([]);
    f.call.event(text("Making the albums now. ", { runId: "r2" }));
    expect(f.said()).toEqual(["Making the albums now."]);
    f.call.stop();
  });
  it("nor when it was first heard of while new words waited for the stop", async () => {
    const f = await started();
    let stopped!: () => void;
    f.stopWork.mockImplementationOnce(() => new Promise<void>((r) => { stopped = r; }));
    f.cb().final("Sort all the photos"); await f.settle();
    f.cb().final("Actually, put them in albums"); await f.settle();
    f.call.event(text("Sorting by date. "));
    stopped(); await f.settle();
    f.call.event(text("The last ones are sorted by date too. "));
    expect(f.said()).toEqual([]);
    f.call.event(text("Making the albums now. ", { runId: "r2" }));
    expect(f.said()).toEqual(["Making the albums now."]);
    f.call.stop();
  });
  it("waits for a message that is still being sent, so the stop can't overtake it, and holds the next one back", async () => {
    const f = await started();
    let sent!: () => void;
    f.send.mockImplementationOnce((t: string) => new Promise((resolve) => { sent = () => { f.order.push(`send:${t}`); resolve({ id: "slow" }); }; }));
    f.cb().final("Sort all the photos");
    f.cb().final("Stop");
    f.cb().final("Do the videos instead");
    await f.settle();
    expect(f.stopWork).not.toHaveBeenCalled();
    sent(); await f.settle();
    expect(f.order).toEqual(["send:Sort all the photos", "stop", "send:Do the videos instead"]);
    f.call.stop();
  });
  it("is still the person when the agent's own sentence has the word in it", async () => {
    const f = await started();
    f.cb().final("Restart the server"); await f.settle();
    f.call.event(text("I will stop the server first. "));
    f.cb().final("Stop"); await f.settle();
    expect(f.stopWork).toHaveBeenCalled();
    f.call.stop();
  });
});

describe("everything not sent yet, heard as one, over the agent's own speech", () => {
  it.each([
    ["At noon with the design team. Can you move that to three instead?", "Can you move that to three instead?"],
    ["Can you move that to 3 instead?", "Can you move that to 3 instead?"],
  ])("%s", async (whole, sent) => {
    const f = await started();
    f.cb().final("When is lunch?"); await f.settle();
    f.call.event(posted(message("a", "At noon with the design team."))); await f.settle();
    expect(f.call.state.speaking).toBe(true);
    f.cb().final("Can you move that to three instead?", undefined, { text: whole, parts: 0, sent: () => {} }); await f.settle();
    expect(f.send.mock.calls.at(-1)![0]).toBe(sent);
    f.call.stop();
  });
});

describe("(d) speaking sentence by sentence", () => {
  it("starts at the first finished sentence and goes on as the text streams, repeating nothing", async () => {
    const f = await started();
    f.cb().final("How did the build go"); await f.settle();
    f.call.event(text("The build passed on the seco"));
    expect(f.said()).toEqual([]);
    f.call.event(text("nd try. Two tests were slow"));
    expect(f.said()).toEqual(["The build passed on the second try."]);
    f.call.event(text(". I left them"));
    f.call.event(text(" alone. The rest"));
    await f.finish();
    // what finished while the first played comes next, each in turn
    expect(f.said()).toEqual(["The build passed on the second try.", "Two tests were slow."]);
    expect(f.speaker.prepare).toHaveBeenCalledWith("I left them alone.");
    await f.finish();
    expect(f.said().at(-1)).toBe("I left them alone.");
    expect(f.call.state.agentCaption).toBe("The build passed on the second try. Two tests were slow. I left them alone.");
    await f.finish();
    f.call.event(posted(message("reply", "The build passed on the second try. Two tests were slow. I left them alone. The rest is fine.\n\nLog details.")));
    await f.settle();
    expect(f.said().at(-1)).toBe("The rest is fine.");
    expect(f.said()).toHaveLength(4);
    f.call.stop();
  });
  it("says what was written before a tool, then what comes after", async () => {
    const f = await started();
    f.cb().final("What is on today"); await f.settle();
    f.call.event(text("Let me look at your calendar"));
    f.call.event(ran({ type: "tool_call", name: "calendar_read", input: {} }));
    expect(f.said()).toEqual(["Let me look at your calendar"]);
    await f.finish();
    f.call.event(ran({ type: "tool_result", name: "calendar_read", output: "" }));
    f.call.event(text("You have two meetings today. "));
    expect(f.said().at(-1)).toBe("You have two meetings today.");
    f.call.stop();
  });
  it("reads only so much of a very long paragraph", async () => {
    const f = await started();
    f.cb().final("Tell me everything"); await f.settle();
    f.call.event(posted(message("reply", "This sentence is about forty letters long. ".repeat(3).trim() + " " + Array.from({ length: 30 }, (_, i) => `Point number ${i} is that the thing works.`).join(" "))));
    expect(f.said().join(" ").length).toBeLessThanOrEqual(640);
    f.call.stop();
  });
  it("splits only finished sentences", () => {
    expect(spokenSentences("Version 2.5 shipped. It is fa", false)).toEqual(["Version 2.5 shipped."]);
    expect(spokenSentences("Done. ", false)).toEqual(["Done."]);
    expect(spokenSentences("Done.", false)).toEqual([]);
    expect(spokenSentences("Done.", true)).toEqual(["Done."]);
    expect(spokenSentences("All good\n\nDetails follow", false)).toEqual(["All good"]);
    expect(spokenSentences("```sh\nrm x. y", false)).toEqual([]);
  });
});

describe("starting on words before it's certain that was all", () => {
  it("starts at the pause and sends the same words with it", async () => {
    const f = await started({ early: true });
    f.cb().pause!("What's on tomorrow?"); await f.settle();
    expect(f.early).toHaveBeenCalledWith("What's on tomorrow?");
    expect(f.send).not.toHaveBeenCalled();
    expect(f.said()).toEqual([]);
    f.cb().final("What's on tomorrow?"); await f.settle();
    // it's at work already, so there's time to see whether they go on
    expect(f.send).not.toHaveBeenCalled();
    f.cb().activity(false);
    await vi.advanceTimersByTimeAsync(SURE_MS);
    expect(f.send).toHaveBeenCalledExactlyOnceWith("What's on tomorrow?", "early1");
    expect(f.dropEarly).not.toHaveBeenCalled();
    f.call.stop(); await f.settle();
    expect(f.dropEarly).not.toHaveBeenCalled();
  });
  it("takes it back when they go on, mute, hang up, or it was heard differently in the end", async () => {
    const ends: ((f: Awaited<ReturnType<typeof started>>) => void)[] = [(f) => f.cb().resume!(), (f) => void f.call.mute(true), (f) => f.call.stop(), (f) => f.call.disconnect(), (f) => f.cb().final("What's on tomorrow morning?"), (f) => void f.call.typed("Something else")];
    for (const end of ends) {
      const f = await started({ early: true });
      f.cb().pause!("What's on tomorrow?"); await f.settle();
      end(f); await f.settle();
      expect(f.dropEarly).toHaveBeenCalledExactlyOnceWith("early1");
      expect(f.send.mock.calls.every((c) => c[1] === undefined)).toBe(true);
      f.call.stop();
    }
  });
  it("puts together what's said just after it seemed finished", async () => {
    const f = await started({ early: true });
    f.cb().pause!("Can you look in my folder?"); f.cb().final("Can you look in my folder?");
    await vi.advanceTimersByTimeAsync(SURE_MS - 50);
    f.cb().partial("and tell"); await f.settle();
    expect(f.dropEarly).toHaveBeenCalledExactlyOnceWith("early1");
    f.cb().pause!("and tell me what's in the menu."); f.cb().final("and tell me what's in the menu.");
    await vi.advanceTimersByTimeAsync(SURE_MS);
    expect(f.send).toHaveBeenCalledExactlyOnceWith("Can you look in my folder? and tell me what's in the menu.", "early2");
    f.call.stop();
  });
  it("waits once it hears them go on, before there are words, and not for long when it was only a noise", async () => {
    const f = await started({ early: true });
    const ask = async () => { f.cb().pause!("What goes with mushrooms?"); f.cb().final("What goes with mushrooms?"); await vi.advanceTimersByTimeAsync(SURE_MS - 50); f.cb().activity(true); };
    await ask();
    await vi.advanceTimersByTimeAsync(600);
    expect(f.send).not.toHaveBeenCalled();
    f.cb().partial("for someone"); f.cb().activity(false);
    f.cb().pause!("for someone who hates garlic?"); f.cb().final("for someone who hates garlic?");
    await vi.advanceTimersByTimeAsync(SURE_MS);
    expect(f.send).toHaveBeenCalledExactlyOnceWith("What goes with mushrooms? for someone who hates garlic?", "early2");
    f.call.event(posted(message("a", "Thyme."))); await f.settle(); await f.finish();
    await ask(); await vi.advanceTimersByTimeAsync(150);
    f.cb().activity(false); await vi.advanceTimersByTimeAsync(1000);
    expect(f.send).toHaveBeenCalledTimes(2);
    f.call.stop();
  });
  it("doesn't start on half a thought, a stop, a noise, or over its own work and speech", async () => {
    const f = await started({ early: true });
    for (const words of ["Send it to the", "hold on", "um", ""]) f.cb().pause!(words);
    expect(f.early).not.toHaveBeenCalled();
    f.cb().final("Read the menu"); await f.settle();
    f.cb().pause!("Only the desserts please");
    expect(f.early).not.toHaveBeenCalled();
    f.call.event(posted(message("a", "Risotto and a green salad."))); await f.settle();
    expect(f.call.state.speaking).toBe(true);
    f.cb().pause!("What about dessert?");
    expect(f.early).not.toHaveBeenCalled();
    f.call.stop();
  });
  it("starts on the whole thought once its end has come", async () => {
    const f = await started({ early: true });
    f.cb().pause!("Send it to the"); f.cb().final("Send it to the");
    f.cb().pause!("whole team."); await f.settle();
    expect(f.early).toHaveBeenCalledExactlyOnceWith("Send it to the whole team.");
    f.cb().final("whole team."); await vi.advanceTimersByTimeAsync(SURE_MS);
    expect(f.send).toHaveBeenCalledExactlyOnceWith("Send it to the whole team.", "early1");
    f.call.stop();
  });
});

describe("judging by the tone whether they're done", () => {
  const later = (done: number | null, ms: number) => new Promise<number | null>((r) => setTimeout(() => r(done), ms));
  it("sends at once when it sounded finished, and waits when it didn't", async () => {
    const f = await started();
    f.cb().final("Where is the menu?", later(0.97, 100));
    await vi.advanceTimersByTimeAsync(90);
    expect(f.send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20);
    expect(f.send).toHaveBeenCalledExactlyOnceWith("Where is the menu?");
    f.call.event(posted(message("a", "Here."))); await f.settle(); await f.finish();
    f.cb().final("I was looking at the menu.", later(0.03, 100));
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.send).toHaveBeenCalledTimes(1);
    f.cb().activity(true); f.cb().partial("and wondered"); f.cb().activity(false);
    f.cb().final("and wondered what's good.", later(0.98, 50)); await vi.advanceTimersByTimeAsync(60);
    expect(f.send).toHaveBeenLastCalledWith("I was looking at the menu. and wondered what's good.");
    f.call.stop();
  });
  it("sends what there is when nothing more comes, or there's no telling", async () => {
    const f = await started();
    f.cb().final("I was hoping.", later(0.02, 100)); await vi.advanceTimersByTimeAsync(100 + UNFINISHED_MS);
    expect(f.send).toHaveBeenCalledExactlyOnceWith("I was hoping.");
    f.call.event(posted(message("a", "For what?"))); await f.settle(); await f.finish(); await vi.advanceTimersByTimeAsync(500);
    f.cb().final("Something good.", later(null, 40)); await vi.advanceTimersByTimeAsync(40);
    expect(f.send).toHaveBeenCalledTimes(2);
    f.call.event(posted(message("b", "Risotto."))); await f.settle(); await f.finish(); await vi.advanceTimersByTimeAsync(500);
    f.cb().final("What's in it?", later(0.9, 5000)); await vi.advanceTimersByTimeAsync(TONE_MS);
    expect(f.send).toHaveBeenCalledTimes(3);
    f.call.stop();
  });
  it("waits less when it's in doubt", async () => {
    const f = await started();
    f.cb().final("What would go with that?", later(0.3, 100));
    await vi.advanceTimersByTimeAsync(100 + UNSURE_MS - 10);
    expect(f.send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10);
    expect(f.send).toHaveBeenCalledTimes(1);
    f.call.stop();
  });
  it("never keeps a stop or a plain yes waiting", async () => {
    const f = await started();
    f.cb().final("Yes.", later(0.1, 100)); await f.settle();
    expect(f.send).toHaveBeenCalledExactlyOnceWith("Yes.");
    f.cb().final("Hold on.", later(0.1, 100)); await f.settle();
    expect(f.stopWork).toHaveBeenCalled();
    f.call.stop();
  });
  it("gives an early start the same patience", async () => {
    const f = await started({ early: true });
    f.cb().pause!("What goes with mushrooms?"); f.cb().final("What goes with mushrooms?", later(0.05, 200));
    await vi.advanceTimersByTimeAsync(200 + UNFINISHED_MS - 10);
    expect(f.send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10);
    expect(f.send).toHaveBeenCalledExactlyOnceWith("What goes with mushrooms?", "early1");
    f.call.stop();
  });
});

describe("something fitting to say at once", () => {
  const f0 = () => started({ opening: () => "Let me take a look." });
  it("comes first, and the agent saying the same isn't heard twice", async () => {
    const f = await f0();
    f.cb().final("What's in the menu file?"); await f.settle();
    expect(f.said()).toEqual(["Let me take a look."]);
    f.call.event(text("I'll check the folder for it."));
    await vi.advanceTimersByTimeAsync(1000);
    f.call.event(ran({ type: "tool_call", name: "Read", input: { file_path: "/a/menu.txt" } }));
    await f.finish();
    f.call.event(result_); f.call.event(text("Mushroom risotto."));
    f.call.event(posted(message("a", "Mushroom risotto."))); await f.settle();
    expect(f.said()).toEqual(["Let me take a look.", "Mushroom risotto."]);
    f.call.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("says it after all when the answer takes a while: silence is worse", async () => {
    const f = await f0();
    f.cb().final("What's in the menu file?"); await f.settle(); await f.finish();
    f.call.event(text("I'll check the folder for it."));
    f.call.event(ran({ type: "tool_call", name: "Read", input: { file_path: "/a/menu.txt" } }));
    f.call.event(result_);
    await vi.advanceTimersByTimeAsync(2400);
    expect(f.said()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200); await f.finish();
    expect(f.said()).toEqual(["Let me take a look.", "I'll check the folder for it."]);
    f.call.event(posted(message("a", "Mushroom risotto."))); await f.settle();
    expect(f.said().at(-1)).toBe("Mushroom risotto.");
    f.call.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("never swallows an answer that only sounds like that", async () => {
    const f = await f0();
    f.cb().final("Can you remember that?"); await f.settle(); await f.finish();
    f.call.event(text("I'll remember that. "));
    f.call.event(posted(message("a", "I'll remember that."))); await f.settle();
    expect(f.said()).toEqual(["Let me take a look.", "I'll remember that."]);
    f.call.stop();
  });
  it("keeps the agent's words in order when more follows", async () => {
    const f = await f0();
    f.cb().final("Look at the menu"); await f.settle(); await f.finish();
    f.call.event(text("Let me see. It's a risotto. ")); await f.settle();
    expect(f.said()).toEqual(["Let me take a look.", "Let me see. It's a risotto."]);
    f.call.stop();
  });
});

describe("a room with other people in it", () => {
  const sound = (f: Awaited<ReturnType<typeof started>>, on: boolean) => f.cb().activity(on);
  it("says the answer that came during a sound, once the sound turns out to be nothing", async () => {
    const f = await started();
    f.cb().final("What does the menu say?"); await f.settle();
    sound(f, true);
    f.call.event(posted(message("a", "Mushroom risotto.")));
    expect(f.said()).toEqual([]);
    sound(f, false);
    await vi.advanceTimersByTimeAsync(900);
    expect(f.said()).toEqual(["Mushroom risotto."]);
    f.call.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("isn't silenced by a noise that goes on without words", async () => {
    const f = await started();
    f.cb().final("What does the menu say?"); await f.settle();
    sound(f, true);
    f.call.event(posted(message("a", "Mushroom risotto.")));
    await vi.advanceTimersByTimeAsync(1800);
    expect(f.said()).toEqual(["Mushroom risotto."]);
    f.call.stop();
  });
  it("drops the kept answer when the person was talking to it after all", async () => {
    const f = await started();
    f.cb().final("What does the menu say?"); await f.settle();
    sound(f, true); f.cb().partial("Never mind the menu");
    f.call.event(posted(message("a", "Mushroom risotto.")));
    sound(f, false); f.cb().final("Never mind the menu, book a table.");
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.said()).not.toContain("Mushroom risotto.");
    expect(f.send).toHaveBeenLastCalledWith("Never mind the menu, book a table.");
    f.call.stop();
  });
  it("goes on talking over a sound, a scrap and an okay, and stops for words, a correction and hold up", async () => {
    for (const [heard, stops] of [["you're", false], ["okay", false], ["Harry", false], ["Only June", true], ["hold up, hold up", true], ["No, the other menu", true]] as const) {
      const f = await started({ throughPage: true });
      f.cb().final("What does the menu say?"); await f.settle();
      f.call.event(posted(message("a", "Mushroom risotto with a green salad.")));
      expect(f.call.state.speaking).toBe(true);
      sound(f, true); f.cb().partial(heard.split(" ")[0]!);
      expect(f.call.state.speaking).toBe(true);
      sound(f, false); f.cb().final(heard); await f.settle();
      expect([heard, f.call.state.speaking]).toEqual([heard, !stops]);
      f.call.stop();
    }
  });
  it("doesn't throw away its work for a scrap", async () => {
    const f = await started();
    f.cb().final("Read the whole menu"); await f.settle();
    f.cb().final("you're"); await f.settle();
    expect(f.stopWork).not.toHaveBeenCalled();
    expect(f.send).toHaveBeenCalledTimes(1);
    f.cb().final("Only desserts"); await f.settle();
    expect(f.stopWork).toHaveBeenCalledTimes(1);
    f.call.stop();
  });
});

describe("a sentence the agent stops writing after", () => {
  it("is said at once, not when its tool or the rest comes, and never in place of the filler", async () => {
    const f = await started();
    f.cb().final("What does the menu say?"); await f.settle();
    await vi.advanceTimersByTimeAsync(2000);
    f.call.event(text("I'll read menu."));
    await vi.advanceTimersByTimeAsync(100);
    f.call.event(text("txt and tell you."));
    expect(f.said()).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(f.said()).toEqual(["I'll read menu.txt and tell you."]);
    f.call.event(ran({ type: "tool_call", name: "Read", input: { file_path: "/a/menu.txt" } }));
    await f.finish();
    expect(f.said()).toHaveLength(1);
    f.call.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("keeps the filler to itself while the agent is writing, and leaves a number whole", async () => {
    const f = await started();
    f.cb().final("How much is it?"); await f.settle();
    f.call.event(text("It comes to 3."));
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.said()).toEqual([]);
    f.call.event(text("50 in all. "));
    expect(f.said()).toEqual(["It comes to 3.50 in all."]);
    f.call.stop();
  });
});

describe("(e) saying what a slow tool is doing", () => {
  const read = (file: string) => ran({ type: "tool_call", name: "Read", input: { file_path: `/a/${file}` } });
  const result = ran({ type: "tool_result", name: "Read", output: "" });
  it("speaks up after a few seconds, never says the same thing twice, and stays quiet for quick ones", async () => {
    const f = await started();
    f.cb().final("Check the config"); await f.settle();
    f.call.event(read("quick.ts"));
    await vi.advanceTimersByTimeAsync(1000);
    f.call.event(result);
    await vi.advanceTimersByTimeAsync(1500);
    expect(f.said()).toEqual(["One sec…"]);
    await f.finish();
    f.call.event(read("main.ts"));
    await vi.advanceTimersByTimeAsync(2999);
    expect(f.said()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.said().at(-1)).toBe("Reading main.ts.");
    await f.finish();
    f.call.event(result);
    f.call.event(read("main.ts"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.said()).toHaveLength(2);
    f.call.event(read("other.ts"));
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.said().at(-1)).toBe("Reading other.ts.");
    f.call.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("says nothing over the person or after the reply", async () => {
    const f = await started();
    f.cb().final("Check the config"); await f.settle();
    f.call.event(read("main.ts"));
    f.call.event(posted(message("reply", "Looks fine.")));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.said()).toEqual(["Looks fine."]);
    f.call.stop();
  });
});

describe("listening on the Mac", () => {
  const base = { chosen: "device", desktop: true, recognition: true, hasKey: false, native: true } as const;
  it("is chosen in the desktop app when it is there, with no key", () => {
    expect(planListening(base)).toEqual({ engine: "native", problem: null });
    expect(planListening({ ...base, hasKey: true }).engine).toBe("native");
    expect(planListening({ ...base, chosen: "openai" }).engine).toBe("native");
    expect(planListening({ ...base, chosen: "openai", hasKey: true }).engine).toBe("openai");
    expect(planListening({ ...base, native: false }).problem).toBe(NEEDS_KEY_DESKTOP);
    expect(planListening({ ...base, desktop: false }).engine).toBe("device");
  });

  function mac() {
    let emit: (e: ListenEvent) => void = () => {};
    const unsubscribe = vi.fn();
    const bridge = {
      start: vi.fn<ListenBridge["start"]>(async () => ({ id: 7 })), audio: vi.fn<ListenBridge["audio"]>(async () => true), stop: vi.fn(),
      onEvent: vi.fn((fn: (e: ListenEvent) => void) => { emit = fn; return unsubscribe; }),
    };
    const track = { stop: vi.fn() };
    let port!: { onmessage: ((e: { data: ArrayBuffer }) => void) | null };
    vi.stubGlobal("window", { wispDesktop: { listen: bridge } });
    vi.stubGlobal("navigator", { language: "en-GB", mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } });
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const rates: (number | undefined)[] = [];
    vi.stubGlobal("AudioContext", class {
      constructor(o?: { sampleRate: number }) { rates.push(o?.sampleRate); }
      resume = async () => {}; close = async () => {}; destination = {};
      audioWorklet = { addModule: async () => {} };
      createAnalyser = () => ({ fftSize: 1024, getFloatTimeDomainData: (d: Float32Array) => d.fill(0) });
      createMediaStreamSource = () => ({ connect: () => {} });
    });
    vi.stubGlobal("AudioWorkletNode", class { port = (port = { onmessage: null }); connect() {} });
    const cb: ListenCallbacks = { partial: vi.fn(), final: vi.fn(), level: vi.fn(), activity: vi.fn(), error: vi.fn() };
    const say = (e: object) => emit({ id: 7, ...e } as ListenEvent);
    return { bridge, cb, say, track, unsubscribe, rates, port: () => port, listener: createListener({ listen: "device", openaiKey: "" }, cb) };
  }
  const settings = { listen: "device", openaiKey: "" } as const;
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("passes on what was heard as one, and tells the app once that has been sent", async () => {
    const m = mac(), sent = vi.fn();
    Object.assign(m.bridge, { sent });
    const starting = m.listener.start();
    await tick();
    m.say({ type: "ready" });
    await starting;
    m.say({ type: "final", text: "Comps. I financed.", whole: "Things like comp sci and finance.", parts: 1 });
    const heard = vi.mocked(m.cb.final).mock.calls[0][2]!;
    expect(heard).toMatchObject({ text: "Things like comp sci and finance.", parts: 1 });
    heard.sent();
    expect(sent.mock.calls).toEqual([[7]]);
    m.listener.stop();
    heard.sent();
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("never lets a yes that isn't clearly the caller's allow something, but takes one that's typed", async () => {
    let sure = false;
    const answer = vi.fn((said: string, clear: boolean) => (said.startsWith("Yes") ? clear || ("unsure" as const) : false));
    const f = await started({ answer, sure: () => sure });
    f.cb().final("Send the email to Sam"); await f.settle();
    f.send.mockClear(); f.stopWork.mockClear();
    f.cb().final("Yes."); await f.settle();
    expect(answer).toHaveBeenLastCalledWith("Yes.", false, expect.any(Number));
    // not an answer, and not a new message that would stop the work either
    expect(f.send).not.toHaveBeenCalled();
    expect(f.stopWork).not.toHaveBeenCalled();
    f.call.typed("Yes"); await f.settle();
    expect(answer).toHaveBeenLastCalledWith("Yes", true, expect.any(Number));
    sure = true;
    f.cb().final("Yes."); await f.settle();
    expect(answer).toHaveBeenLastCalledWith("Yes.", true, expect.any(Number));
    expect(f.send).not.toHaveBeenCalled();
    // said, as nobody can see the question ask for it again, and never in words that a "yes" could be an echo of
    expect(f.said()).toEqual([]);
    sure = false;
    answer.mockReturnValueOnce("again");
    f.cb().final("Yes."); await f.settle();
    expect(f.said()).toEqual([AGAIN]);
    expect(AGAIN).not.toMatch(/\b(?:yes|no|go ahead)\b/i);
    // it asks nothing else by that
    expect(f.says).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    f.call.stop();
  });

  it("leaves out what someone across the room said: no words, no early start, and the turn still ends", async () => {
    const m = mac();
    let turn = { voiced: 100, strong: 3, clear: 0 };
    const next = vi.fn(() => { turn = { voiced: 40, strong: 12, clear: 0 }; });
    const only = vi.spyOn(near, "onlyNear").mockResolvedValue({ stream: {} as MediaStream, turn: () => turn, next });
    m.cb.pause = vi.fn();
    const starting = m.listener.start();
    await tick();
    m.say({ type: "ready" });
    await starting;
    m.say({ type: "partial", text: "for a free trial" });
    m.say({ type: "pause", text: "For a free trial of a streaming" });
    m.say({ type: "final", text: "For a free trial of a streaming" });
    expect(m.cb.pause).not.toHaveBeenCalled();
    expect(vi.mocked(m.cb.partial).mock.calls).toEqual([[""]]);
    expect(vi.mocked(m.cb.final).mock.calls.map((c) => c[0])).toEqual([""]);
    // the caller, softly: heard, but not sure enough for a yes to allow anything
    m.say({ type: "partial", text: "the short" });
    m.say({ type: "final", text: "The short version." });
    expect(vi.mocked(m.cb.final).mock.calls.map((c) => c[0])).toEqual(["", "The short version."]);
    expect(m.listener.sure!()).toBe(false);
    turn = { voiced: 40, strong: 30, clear: 9 };
    m.say({ type: "final", text: "Yes." });
    expect(m.listener.sure!()).toBe(true);
    expect(next).toHaveBeenCalledTimes(3);
    m.listener.stop();
    only.mockRestore();
  });

  it("sends 16 kHz audio one piece at a time, passes words on, and stops cleanly", async () => {
    const m = mac();
    expect(listenPlan(settings).problem).toBeNull();
    expect(effectiveListen(settings)).toBe("native");
    const starting = m.listener.start();
    await tick();
    expect(m.bridge.start).toHaveBeenCalledWith({ language: "en-GB" });
    m.say({ type: "ready" });
    await starting;
    expect(m.rates).toContain(16_000);
    let taken!: (ok: boolean) => void;
    m.bridge.audio.mockImplementationOnce(() => new Promise<boolean>((r) => { taken = r; }));
    m.port().onmessage!({ data: new ArrayBuffer(3200) });
    m.port().onmessage!({ data: new ArrayBuffer(3200) });
    await tick();
    expect(m.bridge.audio).toHaveBeenCalledTimes(1);
    taken(true); await tick();
    expect(m.bridge.audio).toHaveBeenCalledTimes(2);
    m.say({ type: "partial", text: "hello" });
    m.say({ type: "final", text: "hello there" });
    m.say({ id: 6, type: "final", text: "an old call" });
    // an older app: only the words
    expect(m.cb.final).toHaveBeenCalledExactlyOnceWith("hello there", undefined, undefined);
    expect(vi.mocked(m.cb.partial).mock.calls).toEqual([["hello"], [""]]);
    m.listener.stop();
    expect(m.bridge.stop).toHaveBeenCalledWith(7);
    expect(m.unsubscribe).toHaveBeenCalled();
    expect(m.track.stop).toHaveBeenCalled();
    m.say({ type: "final", text: "after" });
    expect(m.cb.final).toHaveBeenCalledTimes(1);
  });
  it("says plainly when the language needs Apple's download, and keeps that message on the call card", async () => {
    const m = mac();
    const starting = m.listener.start();
    await tick();
    m.say({ type: "needs-language", language: "fr-FR" });
    const error = (await starting.then(() => null, (e: Error) => e))!;
    expect(error.message).toContain("French");
    expect(explainsItself(error.message)).toBe(true);
    expect(explainsItself("Microphone access was denied.")).toBe(false);
    expect(m.track.stop).toHaveBeenCalled();
    expect(m.bridge.stop).toHaveBeenCalledWith(7);
  });
  it("fails the call when listening stops working part way", async () => {
    const m = mac();
    const starting = m.listener.start();
    await tick();
    m.say({ type: "ready" });
    await starting;
    m.say({ type: "error", message: "Listening stopped unexpectedly. Call again to carry on." });
    expect(m.cb.error).toHaveBeenCalledWith(expect.stringContaining("stopped unexpectedly"));
    expect(m.track.stop).toHaveBeenCalled();
  });
  it("stops a session that arrives after hang-up", async () => {
    const m = mac();
    let give!: (v: { id: number }) => void;
    m.bridge.start.mockImplementationOnce(() => new Promise((r) => { give = r; }));
    const starting = m.listener.start();
    await tick();
    m.listener.stop();
    give({ id: 7 });
    await starting;
    expect(m.bridge.stop).toHaveBeenCalledWith(7);
  });
});

describe("its own voice and noises", () => {
  it("knows a long echo the recogniser wrote a little differently", () => {
    expect(isSpeechEcho("I moved the meeting to Friday at 10 for you", "I moved the meeting to Friday at ten for you.")).toBe(true);
    expect(isSpeechEcho("Can you move it to Monday instead please", "I moved the meeting to Friday at ten for you.")).toBe(false);
    for (const noise of ["mm", "Mm-hmm.", "uh huh", "um", "hmm"]) expect(isNoise(noise)).toBe(true);
    for (const words of ["yes", "no", "okay", "Uh, move it"]) expect(isNoise(words)).toBe(false);
  });
});

describe("typing into a call, and what it gets done", () => {
  it("sends typed words the same way, even while muted, and refuses them when there's no call", async () => {
    const f = fixture();
    expect(f.call.typed("Hello")).toBe(false);
    await f.call.start();
    expect(f.call.typed("   ")).toBe(false);
    await f.call.mute(true);
    expect(f.call.typed("Order six bags")).toBe(true); await f.settle();
    expect(f.send).toHaveBeenCalledWith("Order six bags");
    expect(f.call.state).toMatchObject({ userCaption: "Order six bags", muted: true, waiting: true });
    f.call.stop();
    expect(f.call.typed("Too late")).toBe(false);
  });
  it("lists the work of this call, done once it answers and gone when you stop it", async () => {
    const f = await started();
    f.cb().final("Order flour"); await f.settle();
    f.call.event(ran({ type: "tool_call", name: "WebSearch", input: { query: "flour" } }));
    expect(f.call.state.jobs).toMatchObject([{ kind: "web-search", state: "now" }]);
    f.call.event(posted(message("reply", "Ordered."))); await f.settle();
    expect(f.call.state.jobs).toMatchObject([{ kind: "web-search", state: "done" }]);
    f.cb().final("Now text Sam"); await f.settle();
    f.call.event(ran({ type: "tool_call", name: "mcp__messages__send", input: {} }, { runId: "r2" }));
    expect(f.call.state.jobs).toHaveLength(2);
    f.cb().final("Stop"); await f.settle();
    expect(f.call.state.jobs).toMatchObject([{ kind: "web-search", state: "done" }]);
    f.call.stop();
  });
});

describe("when it can't hear you", () => {
  it("still takes typing, reads out the answer, and hears you again once you turn your voice on", async () => {
    const f = fixture();
    f.call.cannotListen("Add a key.");
    expect(f.call.state).toMatchObject({ ready: false, needsMic: true, error: "Add a key.", phase: "error" });
    expect(f.call.typed("Order six bags")).toBe(true); await f.settle();
    expect(f.send).toHaveBeenCalledWith("Order six bags");
    expect(f.call.state).toMatchObject({ ready: true, muted: true, needsMic: false, error: "", waiting: true });
    f.call.event(posted(message("r", "Six bags, ordered."))); await f.settle();
    expect(f.said()).toEqual(["Six bags, ordered."]);
    await f.finish();
    await f.call.mute(false);
    expect(f.call.state).toMatchObject({ ready: true, muted: false });
    f.call.stop();
  });
});

describe("a yes to the question on screen", () => {
  it("isn't sent as a message, and what the agent says next is still read out", async () => {
    const answer = vi.fn((text: string) => text === "Yes");
    const f = await started({ answer });
    f.cb().final("Yes"); await f.settle();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.call.state).toMatchObject({ userCaption: "Yes", waiting: true });
    f.call.event(posted(message("done", "Ordered for Tuesday."))); await f.settle();
    expect(f.said()).toContain("Ordered for Tuesday.");
    f.cb().final("Thanks, what else?"); await f.settle();
    expect(f.send).toHaveBeenCalledWith("Thanks, what else?");
    f.cb().final("Stop"); await f.settle();
    expect(answer.mock.calls.map(([words]) => words)).not.toContain("Stop");
    f.call.stop();
  });

  const card = (id: string, summary: string, over: Partial<Message> = {}) => posted(message(`card ${id}`, `Can I go ahead? ${summary}`, { parts: [{ type: "approval", approvalId: id }], ...over }));
  it("is for what it said last: it tells which question it reads out, when all of it was heard, and what else it says", async () => {
    let quiet = false;
    const f = await started({ quiet: () => quiet });
    f.cb().final("Email my landlord"); await f.settle();
    f.call.event(text("Sure, I'll write to them. "));
    expect(f.says.mock.calls).toEqual([[null]]);
    f.call.event(card("email", "Email the landlord that you're moving out."));
    await f.finish();
    expect(f.said()).toEqual(["Sure, I'll write to them.", "Can I go ahead? Email the landlord that you're moving out."]);
    const from = Date.now();
    expect(f.says.mock.calls.slice(1)).toEqual([["email"]]);
    await vi.advanceTimersByTimeAsync(3000);
    await f.finish();
    expect(f.says.mock.calls.slice(2)).toEqual([["email", from]]);
    // its own work, told in between, is something else
    f.says.mockClear();
    f.call.event(posted(message("own", "I found a flight, want me to book it?", { parts: [{ type: "status", text: "Finished on its own" }] })));
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.said().at(-1)).toBe("I found a flight, want me to book it?");
    expect(f.says.mock.calls).toEqual([[null]]);
    await f.finish();
    // talked over, or with its voice off, it wasn't heard
    f.says.mockClear();
    f.cb().final("Text Sam too"); await f.settle();
    f.call.event(card("text", "Text Sam."));
    f.cb().partial("wait what did you say"); await f.settle();
    f.cb().final("Wait, what did you say?"); await f.settle();
    quiet = true;
    f.call.event(card("again", "Text Sam."));
    await f.settle();
    expect(f.says.mock.calls).toEqual([["text"], ["again"]]);
    f.call.stop();
  });
  it("said before its question was read out does nothing, and the question still comes", async () => {
    const answer = vi.fn((_text: string, _sure: boolean, _began: number) => true);
    const f = await started({ answer, throughPage: true });
    answer.mockReturnValueOnce(false);
    f.cb().final("Email my landlord"); await f.settle();
    f.call.event(text("Want me to add your flight to your calendar too? "));
    f.call.event(card("email", "Email the landlord."));
    f.cb().final("Yes."); await f.settle();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(f.send).toHaveBeenCalledTimes(1);
    // nor when its words come once that's under way
    const began = Date.now();
    await vi.advanceTimersByTimeAsync(500);
    await f.finish();
    expect(f.said().at(-1)).toBe("Can I go ahead? Email the landlord.");
    f.cb().final("Yes.", undefined, undefined, began); await f.settle();
    await vi.advanceTimersByTimeAsync(1100);
    f.cb().final("Yes."); await f.settle();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(f.call.state.speaking).toBe(true);
    // once they've heard some of it, it's theirs to cut short
    await vi.advanceTimersByTimeAsync(100);
    f.cb().final("Yes."); await f.settle();
    expect(answer).toHaveBeenLastCalledWith("Yes.", true, expect.any(Number));
    expect(f.send).toHaveBeenCalledTimes(1);
    f.call.stop();
  });
  it("reads a question out in full, however much it said before", async () => {
    const f = await started();
    f.cb().final("Email my landlord"); await f.settle();
    f.call.event(text(`${"I looked at every single letter they sent since March this year. ".repeat(9)}`));
    f.call.event(card("email", "Email the landlord that you're moving out at the end of the month and want your deposit back."));
    await f.finish();
    expect(f.said().at(-1)).toMatch(/Can I go ahead\? Email the landlord .* deposit back\.$/);
    f.call.stop();
  });
  it("goes by when it was begun, not by when its words came", async () => {
    const answer = vi.fn((_text: string, _sure: boolean, _began: number) => false);
    const f = await started({ answer });
    await vi.advanceTimersByTimeAsync(5000);
    const began = Date.now();
    f.cb().level(0.5);
    await vi.advanceTimersByTimeAsync(100);
    f.cb().level(0.5); f.cb().activity(true);
    await vi.advanceTimersByTimeAsync(600);
    f.cb().activity(false);
    // another sound before the words come changes nothing
    await vi.advanceTimersByTimeAsync(100);
    f.cb().level(0.5); f.cb().activity(true);
    await vi.advanceTimersByTimeAsync(300);
    f.cb().partial("Yes"); f.cb().final("Yes."); await f.settle();
    expect(answer).toHaveBeenLastCalledWith("Yes.", true, began);
    // a listener that gets the words much later says when they were begun
    f.cb().final("No.", undefined, undefined, began + 7); await f.settle();
    expect(answer).toHaveBeenLastCalledWith("No.", true, began + 7);
    // written: when they began to write it
    f.call.typed("Yes", began + 9); await f.settle();
    expect(answer).toHaveBeenLastCalledWith("Yes", true, began + 9);
    f.call.stop();
  });
  it("was begun a moment before its words, however long there's been music", async () => {
    const answer = vi.fn((_text: string, _sure: boolean, _began: number) => false);
    const f = await started({ answer });
    for (let i = 0; i < 100; i++) { f.cb().level(0.3); if (!i) f.cb().activity(true); await vi.advanceTimersByTimeAsync(100); }
    f.cb().partial("Yes"); f.cb().final("Yes."); await f.settle();
    expect(answer).toHaveBeenLastCalledWith("Yes.", true, Date.now() - 1200);
    f.call.stop();
  });
  it("was begun once its voice had stopped, where the microphone heard that first", async () => {
    const answer = vi.fn((_text: string, _sure: boolean, _began: number) => false);
    const f = await started({ answer });
    f.cb().final("Email my landlord"); await f.settle();
    f.call.event(card("email", "Email the landlord."));
    f.cb().level(0.5); f.cb().activity(true);
    await vi.advanceTimersByTimeAsync(3000);
    await f.finish();
    const stopped = Date.now();
    await vi.advanceTimersByTimeAsync(200);
    f.cb().final("Can I go ahead email the landlord yes"); await f.settle();
    expect(answer).toHaveBeenLastCalledWith("yes", true, stopped);
    f.call.stop();
  });
});

describe("Settings → Voice", () => {
  it("offers listening on this Mac when the Mac app can, and only OpenAI when it can't", () => {
    vi.stubGlobal("window", {});
    expect(listenHere()).toBe("On this device");
    vi.stubGlobal("window", { wispDesktop: { listen: {} } });
    expect(listenHere()).toBe("On this Mac");
    vi.stubGlobal("window", { wispDesktop: {} });
    expect(listenHere()).toBeNull();
  });
});
