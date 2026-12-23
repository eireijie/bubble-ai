import { afterEach, describe, expect, it, vi } from "vitest";
import type { Agent, ClientEvent, Message } from "@bubble-ai/core";
import { ANNOUNCE_GRACE_MS, BACKGROUND_LINE, INITIAL_CALL, VoiceCall, callPhase, type CallState } from "../src/voice/call.ts";
import { callFacts } from "../src/voice/facts.ts";
import { isCorrection, isStatusQuestion } from "../src/voice/text.ts";
import type { ListenCallbacks } from "../src/voice/providers.ts";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** A call whose speech finishes only when the test says so, and whose hub can stop work. */
function fixture(o: { messages?: Message[] } = {}) {
  vi.useFakeTimers();
  let cb!: ListenCallbacks;
  let done = () => {};
  const speaker = { speak: vi.fn((_text: string, _level: (v: number) => void) => new Promise<void>((resolve) => { done = resolve; })), cancel: vi.fn(() => done()), prepare: vi.fn() };
  const order: string[] = [];
  let n = 0;
  const send = vi.fn(async (text: string, _o?: { aside?: boolean }) => { order.push(`send:${text}`); return { id: `sent${++n}` }; });
  const stopWork = vi.fn(async (_ids: string[], _keep?: string[]) => { order.push("stop"); });
  const threads: Record<string, Message[]> = {};
  const states: CallState[] = [];
  const call = new VoiceCall({
    agentId: "ghost", channelId: "dm", cloudListening: false, speaker, send, stopWork, update: (s) => states.push(s),
    listener: (callbacks) => { cb = callbacks; return { start: async () => {}, stop: () => {} }; },
    messages: () => o.messages ?? [], thread: (id) => threads[id] ?? [], refresh: async () => {},
  });
  const said = () => speaker.speak.mock.calls.map((c) => c[0]);
  const finish = async () => { done(); await vi.advanceTimersByTimeAsync(0); };
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return { call, cb: () => cb, speaker, send, stopWork, said, finish, settle, order, threads, states };
}
type F = ReturnType<typeof fixture>;
const message = (id: string, body: string, over: Partial<Message> = {}): Message => ({ id, channelId: "dm", threadId: null, author: { kind: "agent", id: "ghost" }, body, parts: [], hop: 1, createdAt: new Date().toISOString(), ...over });
const posted = (m: Message): ClientEvent => ({ type: "message", message: m });
const ran = (event: unknown, over: object = {}) => ({ type: "run_event", runId: "r1", agentId: "ghost", channelId: "dm", threadId: null, event, ...over }) as ClientEvent;
const text = (t: string, over: object = {}) => ran({ type: "text", text: t }, over);
const read = (file = "main.ts", over: object = {}) => ran({ type: "tool_call", name: "Read", input: { file_path: `/a/${file}` } }, over);

async function started(o: Parameters<typeof fixture>[0] = {}) {
  const f = fixture(o);
  await f.call.start();
  return f;
}

/** A request whose run (r1) has reached for a tool, then goes on in the background by the 20 s timer. Speech finished, quiet. */
async function bg(f: F) {
  f.cb().final("Sort all the photos"); await f.settle();
  f.call.event(read());
  await vi.advanceTimersByTimeAsync(20_000);
  await f.finish();
  await vi.advanceTimersByTimeAsync(2000);
}
/** bg, plus a second background run (r2, in thread sent2) started beside it. The aside to r2 was answered in between. */
async function two(f: F) {
  await bg(f);
  f.cb().final("What about the videos"); await f.settle(); // sent2
  f.call.event(read("videos.ts", { runId: "r2", threadId: "sent2" }));
  f.cb().final("And the documents too"); await f.settle(); // r2 goes to the background; this aside is sent3
  f.call.event(posted(message("a3", "Documents are fine.", { threadId: "sent3" })));
  await f.settle();
  await f.finish();
  await vi.advanceTimersByTimeAsync(2000);
}
const photosDone = () => posted(message("d1", "The photos are sorted."));

describe("a follow-up while a run is working in the background", () => {
  it("backgrounds the run, asks beside it without stopping it, and speaks the aside's own reply", async () => {
    const f = await started();
    f.cb().final("Sort all the photos"); await f.settle();
    f.call.event(read());
    expect(f.call.state.activity).toBe("Reading main.ts");
    f.cb().final("What's the weather like"); await f.settle();
    expect(f.call.state.background).toBe(1);
    expect(f.call.state.backgroundLabel).toBe("Reading main.ts");
    expect(f.send).toHaveBeenCalledTimes(2);
    expect(f.send).toHaveBeenLastCalledWith("What's the weather like", { aside: true });
    expect(f.stopWork).not.toHaveBeenCalled();
    expect(f.call.state.waiting).toBe(true);
    // the background run goes on while the aside is awaited: not its reply, not narrated
    f.call.event(text("Looking at the next file. ", { runId: "r1" }));
    f.call.event(read("other.ts"));
    expect(f.said()).toEqual([]);
    expect(f.call.state.activity).toBe("");
    expect(f.call.state.backgroundLabel).toBe("Reading other.ts");
    f.call.event(posted(message("a2", "It's sunny today.", { threadId: "sent2" })));
    expect(f.said()).toEqual(["It's sunny today."]);
    expect(f.call.state.waiting).toBe(false);
    expect(f.call.state.background).toBe(1);
    await f.finish();
    f.call.event(text("More from the old run. ", { runId: "r1" }));
    f.call.event(read("again.ts"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.said()).toEqual(["It's sunny today."]);
    expect(f.stopWork).not.toHaveBeenCalled();
    f.call.stop();
  });
  it("doesn't background a run that is still only thinking (no tool yet): talking over it replaces it", async () => {
    const f = await started();
    f.cb().final("Sort all the photos"); await f.settle();
    f.call.event(text("Let me think about that. ", { runId: "r1" }));
    f.cb().final("What's the weather like"); await f.settle();
    expect(f.call.state.background).toBe(0);
    expect(f.stopWork).toHaveBeenCalledWith(["sent1"]);
    expect(f.send).toHaveBeenLastCalledWith("What's the weather like");
    f.call.stop();
  });
  it("a correction over a run that has reached a tool replaces it instead of backgrounding", async () => {
    const f = await started();
    f.cb().final("Sort all the photos"); await f.settle();
    f.call.event(read());
    f.cb().final("Actually only the June ones"); await f.settle();
    expect(f.call.state.background).toBe(0);
    expect(f.stopWork).toHaveBeenCalledWith(["sent1"]);
    expect(f.send).toHaveBeenLastCalledWith("Actually only the June ones");
    f.call.stop();
  });
  it("an acknowledgement over a run at a tool neither backgrounds nor sends", async () => {
    const f = await started();
    f.cb().final("Sort all the photos"); await f.settle();
    f.call.event(read());
    f.cb().final("Okay thanks"); await f.settle();
    expect(f.call.state.background).toBe(0);
    expect(f.call.state.waiting).toBe(true);
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.stopWork).not.toHaveBeenCalled();
    f.call.stop();
  });
});

describe("promotion by the 20 second timer", () => {
  it("says the background line, stops waiting, shows the task, then asks casual questions beside it", async () => {
    const f = await started();
    f.cb().final("Sort all the photos"); await f.settle();
    f.call.event(read());
    await vi.advanceTimersByTimeAsync(19_999);
    expect(f.said()).not.toContain(BACKGROUND_LINE);
    expect(f.call.state.waiting).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.said().at(-1)).toBe(BACKGROUND_LINE);
    expect(f.call.state).toMatchObject({ waiting: false, background: 1, backgroundLabel: "Reading main.ts", longWork: false, phase: "speaking" });
    await f.finish();
    expect(f.call.state.phase).toBe("listening");
    await vi.advanceTimersByTimeAsync(2000);
    f.cb().final("What time is it"); await f.settle();
    expect(f.send).toHaveBeenLastCalledWith("What time is it", { aside: true });
    expect(f.stopWork).not.toHaveBeenCalled();
    expect(f.call.state.background).toBe(1);
    f.call.stop();
  });
  it("shows the line as a caption only when the person is talking", async () => {
    const f = await started();
    f.cb().final("Sort all the photos"); await f.settle();
    f.call.event(read());
    f.cb().partial("Well I was thinking");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.said()).not.toContain(BACKGROUND_LINE);
    expect(f.call.state.agentCaption).toBe(BACKGROUND_LINE);
    expect(f.call.state.background).toBe(1);
    expect(f.call.state.waiting).toBe(false);
    f.call.stop();
  });
  it("without a known run it can't background: the old 'needs a little longer' line, longWork, no background", async () => {
    const f = await started();
    f.cb().final("Sort all the photos"); await f.settle();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.said().at(-1)).toMatch(/needs a little longer/);
    expect(f.call.state).toMatchObject({ longWork: true, background: 0, waiting: true });
    f.call.stop();
  });
});

describe("words said while background work goes on", () => {
  it("an acknowledgement sends nothing", async () => {
    const f = await started();
    await bg(f);
    f.cb().final("Okay, thanks"); await f.settle();
    f.cb().final("Great"); await f.settle();
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.stopWork).not.toHaveBeenCalled();
    expect(f.call.state).toMatchObject({ background: 1, waiting: false });
    f.call.stop();
  });
  it("a status question is answered locally, with no send", async () => {
    const f = await started();
    await bg(f);
    f.cb().final("How's it going?"); await f.settle();
    expect(f.said().at(-1)).toBe("Still working on it. Right now: Reading main.ts.");
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.stopWork).not.toHaveBeenCalled();
    expect(f.call.state).toMatchObject({ background: 1, waiting: false });
    f.call.stop();
  });
  it("a status question over two tasks says how many and the newest's activity", async () => {
    const f = await started();
    await two(f);
    const sends = f.send.mock.calls.length;
    f.cb().final("Are you done yet?"); await f.settle();
    expect(f.said().at(-1)).toBe("Still working on it. I'm on 2 things. Right now: Reading videos.ts.");
    expect(f.send).toHaveBeenCalledTimes(sends);
    f.call.stop();
  });
  it("a correction stops everything (no keep list), then asks anew as a plain send", async () => {
    const f = await started();
    await bg(f);
    f.cb().final("Actually only the June ones"); await f.settle();
    expect(f.stopWork).toHaveBeenCalledTimes(1);
    expect(f.stopWork).toHaveBeenCalledWith(["sent1"]);
    expect(f.send).toHaveBeenLastCalledWith("Actually only the June ones");
    expect(f.order).toEqual(["send:Sort all the photos", "stop", "send:Actually only the June ones"]);
    expect(f.call.state.background).toBe(0);
    expect(f.call.state.backgroundLabel).toBe("");
    // the stopped background run is ignored from now on
    const n = f.said().length;
    f.call.event(text("Still sorting. ", { runId: "r1" }));
    f.call.event(read("late.ts"));
    await vi.advanceTimersByTimeAsync(5000);
    // only the new request's own filler is said, nothing from the stopped run
    expect(f.said().slice(n)).toEqual(["On it…"]);
    expect(f.call.state.background).toBe(0);
    expect(f.call.state.backgroundLabel).toBe("");
    expect(f.call.state.activity).toBe("");
    f.call.stop();
  });
  it("replacing a pending aside stops only that aside, keeping the background run", async () => {
    const f = await started();
    await bg(f);
    f.cb().final("What's the weather like"); await f.settle();
    f.cb().final("And what about tomorrow"); await f.settle();
    expect(f.stopWork).toHaveBeenCalledTimes(1);
    expect(f.stopWork).toHaveBeenCalledWith(["sent1", "sent2"], ["r1"]);
    expect(f.send).toHaveBeenCalledTimes(3);
    expect(f.send).toHaveBeenLastCalledWith("And what about tomorrow", { aside: true });
    expect(f.call.state.background).toBe(1);
    // the background run's own answer is still its own
    f.call.event(photosDone());
    expect(f.call.state.background).toBe(0);
    expect(f.call.state.waiting).toBe(true);
    f.call.stop();
  });
});

describe("announcing at safe moments", () => {
  it("says nothing while the person is talking, nor for a grace after their words, then says it", async () => {
    const f = await started();
    await bg(f);
    const n = f.said().length;
    f.cb().partial("What about");
    f.call.event(photosDone());
    expect(f.said()).toHaveLength(n);
    expect(f.call.state.background).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.said()).toHaveLength(n);
    f.cb().partial("What about the videos");
    f.cb().activity(false);
    f.cb().final("What about the videos"); await f.settle();
    // the work finished meanwhile, so their question is simply asked (nothing is in the background any more)
    expect(f.send).toHaveBeenLastCalledWith("What about the videos");
    await vi.advanceTimersByTimeAsync(ANNOUNCE_GRACE_MS - 1);
    expect(f.said()).toHaveLength(n);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.said().at(-1)).toBe("The photos are sorted.");
    f.call.stop();
  });
  it("a barely-quiet person (words just before) still delays it by the full grace", async () => {
    const f = await started();
    await bg(f);
    const n = f.said().length;
    // heard a moment ago, quiet now
    f.cb().activity(true);
    f.call.event(photosDone());
    await vi.advanceTimersByTimeAsync(500); f.cb().activity(false);
    await vi.advanceTimersByTimeAsync(ANNOUNCE_GRACE_MS - 1);
    expect(f.said()).toHaveLength(n);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.said().at(-1)).toBe("The photos are sorted.");
    f.call.stop();
  });
  it("a noise final (mm-hm) from a talking person re-checks and releases it after the grace", async () => {
    const f = await started();
    await bg(f);
    f.cb().partial("so");
    f.call.event(photosDone());
    f.cb().final("Mm-hmm");
    expect(f.call.state.talking).toBe(false);
    await vi.advanceTimersByTimeAsync(ANNOUNCE_GRACE_MS);
    expect(f.said().at(-1)).toBe("The photos are sorted.");
    f.call.stop();
  });
  it("speaks at once when the person has been quiet for a while, and leaves nothing stuck on", async () => {
    const f = await started();
    await bg(f);
    f.call.event(photosDone());
    expect(f.said().at(-1)).toBe("The photos are sorted.");
    expect(f.call.state).toMatchObject({ speaking: true, background: 0, backgroundLabel: "" });
    await f.finish();
    expect(f.call.state).toMatchObject({ speaking: false, talking: false, speechLevel: 0, waiting: false, phase: "listening" });
    f.call.stop();
  });
  it("waits for the aside's reply to finish playing, then plays the completion", async () => {
    const f = await started();
    await bg(f);
    f.cb().final("What about the videos"); await f.settle();
    await vi.advanceTimersByTimeAsync(ANNOUNCE_GRACE_MS + 100);
    f.call.event(posted(message("a2", "There are forty videos.", { threadId: "sent2" })));
    expect(f.said().at(-1)).toBe("There are forty videos.");
    f.call.event(photosDone());
    const n = f.said().length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.said()).toHaveLength(n);
    await f.finish();
    expect(f.said().at(-1)).toBe("The photos are sorted.");
    expect(f.said()).toHaveLength(n + 1);
    await f.finish();
    expect(f.call.state).toMatchObject({ speaking: false, waiting: false, phase: "listening" });
    f.call.stop();
  });
  it("a completion that arrives while the aside is still awaited doesn't satisfy it", async () => {
    const f = await started();
    await bg(f);
    f.cb().final("What about the videos"); await f.settle();
    await vi.advanceTimersByTimeAsync(ANNOUNCE_GRACE_MS + 100);
    f.call.event(photosDone());
    expect(f.said().at(-1)).toBe("The photos are sorted.");
    expect(f.call.state.waiting).toBe(true);
    await f.finish();
    f.call.event(posted(message("a2", "There are forty videos.", { threadId: "sent2" })));
    expect(f.said().at(-1)).toBe("There are forty videos.");
    expect(f.call.state.waiting).toBe(false);
    f.call.stop();
  });
  it("reads a run's failure plainly", async () => {
    const f = await started();
    await bg(f);
    f.call.event(posted(message("x1", "", { parts: [{ type: "status", text: "Run failed: model crashed" }] })));
    expect(f.said().at(-1)).toBe("That work stopped with a problem. model crashed");
    expect(f.call.state.error).toBe("");
    expect(f.call.state.background).toBe(0);
    f.call.stop();
  });
  it("says the details are in the chat when the answer has no speakable words", async () => {
    const f = await started();
    await bg(f);
    f.call.event(posted(message("x1", "")));
    expect(f.said().at(-1)).toBe("That's done. The details are in our chat.");
    f.call.stop();
  });
});

describe("progress lines", () => {
  it("says the first sentence written before a tool, after the grace, and not a second within 30 s", async () => {
    const f = await started();
    await bg(f);
    await vi.advanceTimersByTimeAsync(30_000);
    f.cb().final("Okay"); await f.settle();
    const n = f.said().length;
    f.call.event(text("I found 2,000 photos. Sorting them now.", { runId: "r1" }));
    f.call.event(read("sort.ts"));
    expect(f.said()).toHaveLength(n);
    expect(f.call.state.backgroundLabel).toBe("Reading sort.ts");
    await vi.advanceTimersByTimeAsync(ANNOUNCE_GRACE_MS - 1);
    expect(f.said()).toHaveLength(n);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.said().at(-1)).toBe("I found 2,000 photos.");
    await f.finish();
    // ten seconds later: too soon after the last one
    await vi.advanceTimersByTimeAsync(10_000);
    f.call.event(text("Now on the videos. Almost there.", { runId: "r1" }));
    f.call.event(read("videos.ts"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.said()).toHaveLength(n + 1);
    expect(f.call.state.backgroundLabel).toBe("Reading videos.ts");
    // after the gap another is fine
    await vi.advanceTimersByTimeAsync(30_000);
    f.call.event(text("Now on the documents. Nearly done.", { runId: "r1" }));
    f.call.event(read("docs.ts"));
    expect(f.said().at(-1)).toBe("Now on the documents.");
    f.call.stop();
  });
  it("says nothing for a tool call with no text before it", async () => {
    const f = await started();
    await bg(f);
    await vi.advanceTimersByTimeAsync(60_000);
    const n = f.said().length;
    f.call.event(read("quiet.ts"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.said()).toHaveLength(n);
    expect(f.call.state.backgroundLabel).toBe("Reading quiet.ts");
    f.call.stop();
  });
  it("drops progress that went stale (45 s) before it could be said, but still says the answer", async () => {
    const f = await started();
    await bg(f);
    await vi.advanceTimersByTimeAsync(30_000);
    f.cb().partial("Well");
    const n = f.said().length;
    f.call.event(text("I found 2,000 photos. Sorting them now.", { runId: "r1" }));
    f.call.event(read("sort.ts"));
    await vi.advanceTimersByTimeAsync(46_000);
    f.cb().activity(false);
    await vi.advanceTimersByTimeAsync(ANNOUNCE_GRACE_MS);
    expect(f.said()).toHaveLength(n);
    f.call.event(photosDone());
    await vi.advanceTimersByTimeAsync(ANNOUNCE_GRACE_MS);
    expect(f.said().slice(n)).toEqual(["The photos are sorted."]);
    f.call.stop();
  });
});

describe("several announcements", () => {
  it("drains them one after another at safe boundaries, oldest first", async () => {
    const f = await started();
    await two(f);
    const n = f.said().length;
    f.cb().partial("hmm let me think");
    f.call.event(posted(message("d2", "The videos are sorted.", { threadId: "sent2" })));
    f.call.event(photosDone());
    expect(f.call.state.background).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.said()).toHaveLength(n);
    f.cb().activity(false);
    await vi.advanceTimersByTimeAsync(ANNOUNCE_GRACE_MS - 1);
    expect(f.said()).toHaveLength(n);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.said().slice(n)).toEqual(["The videos are sorted."]);
    // the second waits for the first to finish
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.said()).toHaveLength(n + 1);
    await f.finish();
    expect(f.said().slice(n)).toEqual(["The videos are sorted.", "The photos are sorted."]);
    await f.finish();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.said()).toHaveLength(n + 2);
    expect(f.call.state).toMatchObject({ speaking: false, talking: false, background: 0 });
    f.call.stop();
  });
  it("an answer drops its own run's held progress line as old news", async () => {
    const f = await started();
    await two(f);
    const n = f.said().length;
    await vi.advanceTimersByTimeAsync(30_000);
    f.cb().partial("hmm let me think");
    f.call.event(text("Halfway through the photos. Going on.", { runId: "r1" }));
    f.call.event(read("p.ts"));
    f.call.event(posted(message("d2", "The videos are sorted.", { threadId: "sent2" })));
    f.call.event(photosDone());
    f.cb().activity(false);
    await vi.advanceTimersByTimeAsync(ANNOUNCE_GRACE_MS);
    await f.finish();
    await vi.advanceTimersByTimeAsync(ANNOUNCE_GRACE_MS);
    await f.finish();
    await vi.advanceTimersByTimeAsync(ANNOUNCE_GRACE_MS);
    expect(f.said().slice(n)).toEqual(["The videos are sorted.", "The photos are sorted."]);
    f.call.stop();
  });
});

describe("barge-in on announcements", () => {
  it("cuts a playing announcement for good, keeps a held one, and says it once the person finishes", async () => {
    const f = await started();
    await two(f);
    const n = f.said().length;
    f.call.event(posted(message("d2", "The videos are sorted.", { threadId: "sent2" })));
    expect(f.said().slice(n)).toEqual(["The videos are sorted."]);
    f.call.event(photosDone());
    expect(f.said()).toHaveLength(n + 1);
    const cancels = f.speaker.cancel.mock.calls.length;
    f.cb().partial("Hold on");
    expect(f.speaker.cancel.mock.calls.length).toBe(cancels + 1);
    expect(f.call.state.speaking).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.said()).toHaveLength(n + 1);
    f.cb().activity(false);
    await vi.advanceTimersByTimeAsync(ANNOUNCE_GRACE_MS - 1);
    expect(f.said()).toHaveLength(n + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.said().slice(n)).toEqual(["The videos are sorted.", "The photos are sorted."]);
    // the cut one is never replayed
    await f.finish();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.said().filter((s) => s === "The videos are sorted.")).toHaveLength(1);
    f.call.stop();
  });
});

describe("a reply doesn't cut an announcement, but does cut filler", () => {
  it("lets the announcement finish, then plays the reply", async () => {
    const f = await started();
    await bg(f);
    f.cb().final("What about the videos"); await f.settle();
    await vi.advanceTimersByTimeAsync(ANNOUNCE_GRACE_MS + 100);
    f.call.event(photosDone());
    expect(f.said().at(-1)).toBe("The photos are sorted.");
    const cancels = f.speaker.cancel.mock.calls.length;
    f.call.event(posted(message("a2", "There are forty videos.", { threadId: "sent2" })));
    expect(f.speaker.cancel.mock.calls.length).toBe(cancels);
    expect(f.said().at(-1)).toBe("The photos are sorted.");
    await f.finish();
    expect(f.said().at(-1)).toBe("There are forty videos.");
    f.call.stop();
  });
  it("contrast: the filler 'On it…' is cut by the reply", async () => {
    const f = await started();
    f.cb().final("Count the files"); await f.settle();
    await vi.advanceTimersByTimeAsync(2500);
    expect(f.said()).toEqual(["On it…"]);
    const cancels = f.speaker.cancel.mock.calls.length;
    f.call.event(posted(message("r", "Twelve files.")));
    expect(f.speaker.cancel.mock.calls.length).toBe(cancels + 1);
    expect(f.said().at(-1)).toBe("Twelve files.");
    f.call.stop();
  });
});

describe("stop, wait, never mind with background work", () => {
  it("while an aside is pending, stops only the aside and still announces the background answer", async () => {
    const f = await started();
    await bg(f);
    f.cb().final("What about the videos"); await f.settle();
    f.cb().final("Stop"); await f.settle();
    expect(f.stopWork).toHaveBeenCalledTimes(1);
    expect(f.stopWork).toHaveBeenCalledWith(["sent1", "sent2"], ["r1"]);
    expect(f.send).toHaveBeenCalledTimes(2);
    expect(f.call.state).toMatchObject({ waiting: false, background: 1 });
    f.call.event(photosDone());
    await vi.advanceTimersByTimeAsync(ANNOUNCE_GRACE_MS);
    expect(f.said().at(-1)).toBe("The photos are sorted.");
    f.call.stop();
  });
  it("with nothing but background work running, stops it all (no keep list) and never announces its answer", async () => {
    const f = await started();
    await bg(f);
    f.cb().final("Stop"); await f.settle();
    expect(f.stopWork).toHaveBeenCalledTimes(1);
    expect(f.stopWork).toHaveBeenCalledWith(["sent1"]);
    expect(f.call.state.background).toBe(0);
    const n = f.said().length;
    f.call.event(photosDone());
    f.call.event(text("Late. ", { runId: "r1" }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.said()).toHaveLength(n);
    f.call.stop();
  });
  it("said over a playing announcement, cuts it but leaves the other background work running", async () => {
    const f = await started();
    await two(f);
    f.call.event(posted(message("d2", "The videos are sorted.", { threadId: "sent2" })));
    expect(f.call.state.speaking).toBe(true);
    // r1 is still in the background: only the speech is cut, nothing on the hub to stop
    f.cb().final("Stop"); await f.settle();
    expect(f.stopWork).not.toHaveBeenCalled();
    expect(f.call.state).toMatchObject({ speaking: false, background: 1 });
    f.call.stop();
  });
});

describe("hang-up, disconnect and reconnect", () => {
  it("hanging up leaves no timers, no announcement and ignores later events", async () => {
    const f = await started();
    await bg(f);
    const n = f.said().length;
    f.cb().partial("so");
    f.call.event(photosDone());
    f.cb().activity(false); // an announcement timer is now waiting
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    f.call.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(30_000);
    f.call.event(text("Late. ", { runId: "r1" }));
    f.call.event(posted(message("late", "Too late.")));
    f.cb().final("Hello");
    await f.settle();
    expect(f.said()).toHaveLength(n);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("hanging up with background work still running forgets it", async () => {
    const f = await started();
    await bg(f);
    expect(f.call.state.background).toBe(1);
    f.call.stop();
    expect(vi.getTimerCount()).toBe(0);
    f.call.event(photosDone());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.said().at(-1)).not.toBe("The photos are sorted.");
  });
  it("keeps background work through a disconnect, and an answer that arrived meanwhile is announced on reconnect without satisfying a pending aside", async () => {
    const messages: Message[] = [];
    const f = await started({ messages });
    await bg(f);
    f.cb().final("What about the videos"); await f.settle();
    await vi.advanceTimersByTimeAsync(2000);
    f.call.disconnect();
    expect(f.call.state.ready).toBe(false);
    expect(f.call.state.background).toBe(1);
    messages.push(message("d1", "The photos are sorted.", { createdAt: new Date(Date.now() + 1000).toISOString() }));
    await f.call.start();
    expect(f.said().at(-1)).toBe("The photos are sorted.");
    expect(f.call.state.background).toBe(0);
    // the aside is still awaited
    expect(f.call.state.waiting).toBe(true);
    f.call.event(posted(message("a2", "There are forty videos.", { threadId: "sent2" })));
    await f.finish();
    expect(f.said().at(-1)).toBe("There are forty videos.");
    expect(f.call.state.waiting).toBe(false);
    f.call.stop();
  });
  it("events while disconnected are ignored", async () => {
    const f = await started();
    await bg(f);
    f.call.disconnect();
    const n = f.said().length;
    f.call.event(photosDone());
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.said()).toHaveLength(n);
    f.call.stop();
  });
});

describe("the call card's background line", () => {
  const agent = { id: "a", name: "Ghosty", handle: "ghosty", status: "online", settings: {} } as unknown as Agent;
  const live = (patch: Partial<CallState>): CallState => { const s = { ...INITIAL_CALL, ready: true, startedAt: 1000, ...patch }; return { ...s, phase: callPhase(s) }; };
  const background = (patch: Partial<CallState>) => callFacts({ agent, state: live(patch), connected: true, seconds: 5, showActivity: true }).background;
  it("is empty with no background work", () => {
    expect(background({ background: 0, backgroundLabel: "Reading main.ts" })).toBe("");
    expect(background({})).toBe("");
    expect(callFacts({ agent, state: { ...live({}), background: undefined as unknown as number }, connected: true, seconds: 0, showActivity: true }).background).toBe("");
  });
  it("names one task, with or without what it is doing", () => {
    expect(background({ background: 1 })).toBe("Working in the background");
    expect(background({ background: 1, backgroundLabel: "Reading main.ts" })).toBe("Working in the background · Reading main.ts");
  });
  it("counts several", () => {
    expect(background({ background: 2 })).toBe("2 tasks in the background");
    expect(background({ background: 3, backgroundLabel: "Searching the web" })).toBe("3 tasks in the background · Searching the web");
  });
  it("shows up in the call's real state too", async () => {
    const f = await started();
    await bg(f);
    expect(callFacts({ agent, state: f.call.state, connected: true, seconds: 5, showActivity: true }).background).toBe("Working in the background · Reading main.ts");
    f.call.stop();
  });
});

describe("isCorrection", () => {
  it.each([
    "No, make it Friday", "Actually only June", "only the ones from June", "Actually, make it Friday", "make it Friday", "Instead do Friday",
    "Scratch that, do Friday", "Wait, actually only June", "Sorry, only June", "I meant Friday", "I mean Friday", "Not that one", "Don't send it", "Do not send it",
    "Stop doing that", "Never mind that", "Forget it", "Cancel that", "Rather the second one", "No, the other file", "Only",
  ])("%s is a correction", (words) => expect(isCorrection(words)).toBe(true));
  it.each([
    "No problem", "No worries", "No rush", "No thanks", "No thank you", "No", "Nope", "Normally it works", "What's the weather", "Okay thanks",
    "Sure, go ahead", "Okay actually only June", "Yes please", "Can you do the June ones", "Stop", "Notable work", "That only works on Fridays",
  ])("%s is not", (words) => expect(isCorrection(words)).toBe(false));
});

describe("isStatusQuestion", () => {
  it.each([
    "how's it going?", "How is it going", "So how's it going", "Hey, how's that coming along?", "How much longer", "How long will it take?", "Are you done yet?", "Are you done",
    "Are you finished?", "Is it done?", "Is that ready yet", "What are you doing", "What are you working on right now?", "What's the status", "Status", "Status update", "Any progress?",
  ])("%s is a status question", (words) => expect(isStatusQuestion(words)).toBe(true));
  it.each([
    "how is the weather", "What's the weather", "How's the weather going", "Are you done with the photos", "Is it done being sorted by year", "Tell me the status of the build",
    "How do I get there", "Sort the photos", "",
  ])("%s is not", (words) => expect(isStatusQuestion(words)).toBe(false));
});
