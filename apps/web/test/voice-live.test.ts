import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientEvent, Message } from "@bubble-ai/core";
import { VoiceCall } from "../src/voice/call.ts";
import { isNoise, isSpeechEcho, isStopCommand, spokenSentences } from "../src/voice/text.ts";
import { explainsItself, NEEDS_KEY_DESKTOP, planListening } from "../src/voice/engine.ts";
import { createListener, effectiveListen, listenHere, listenPlan, type ListenCallbacks } from "../src/voice/providers.ts";
import type { ListenBridge, ListenEvent } from "../src/voice/native.ts";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** A call whose speech finishes only when the test says so, and whose hub can stop work. */
function fixture(o: { cutOnVoice?: boolean; messages?: Message[]; answer?: (text: string) => boolean } = {}) {
  vi.useFakeTimers();
  let cb!: ListenCallbacks;
  let done = () => {};
  const speaker = { throughPage: o.cutOnVoice, speak: vi.fn((_text: string, _level: (v: number) => void) => new Promise<void>((resolve) => { done = resolve; })), cancel: vi.fn(() => done()), prepare: vi.fn() };
  const order: string[] = [];
  let n = 0;
  const send = vi.fn(async (text: string) => { order.push(`send:${text}`); return { id: `sent${++n}` }; });
  const stopWork = vi.fn(async (_ids: string[]) => { order.push("stop"); });
  const threads: Record<string, Message[]> = {};
  const call = new VoiceCall({
    agentId: "ghost", channelId: "dm", cloudListening: false, cutOnVoice: o.cutOnVoice, answer: o.answer, speaker, send, stopWork, update: () => {},
    listener: (callbacks) => { cb = callbacks; return { start: async () => {}, stop: () => {} }; },
    messages: () => o.messages ?? [], thread: (id) => threads[id] ?? [], refresh: async () => {},
  });
  const said = () => speaker.speak.mock.calls.map((c) => c[0]);
  /** let what is being said finish */
  const finish = async () => { done(); await vi.advanceTimersByTimeAsync(0); };
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return { call, cb: () => cb, speaker, send, stopWork, said, finish, settle, order, threads };
}
const message = (id: string, body: string, over: Partial<Message> = {}): Message => ({ id, channelId: "dm", threadId: null, author: { kind: "agent", id: "ghost" }, body, parts: [], hop: 1, createdAt: new Date().toISOString(), ...over });
const posted = (m: Message): ClientEvent => ({ type: "message", message: m });
const ran = (event: unknown, over: object = {}) => ({ type: "run_event", runId: "r1", agentId: "ghost", channelId: "dm", threadId: null, event, ...over }) as ClientEvent;
const text = (t: string, over: object = {}) => ran({ type: "text", text: t }, over);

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
    expect(f.said()).toEqual(["On it…"]);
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
    expect(m.cb.final).toHaveBeenCalledExactlyOnceWith("hello there");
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
    expect(answer).not.toHaveBeenCalledWith("Stop");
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
