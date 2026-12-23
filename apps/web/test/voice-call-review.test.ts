import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientEvent, Message } from "@bubble-ai/core";
import { VoiceCall, type CallState } from "../src/voice/call.ts";
import type { ListenCallbacks } from "../src/voice/providers.ts";

afterEach(() => { vi.useRealTimers(); });

const T = (s: number) => new Date(Date.UTC(2026, 0, 1) + s * 1000).toISOString();
const message = (id: string, body: string, over: Partial<Message> = {}): Message => ({ id, channelId: "dm", threadId: null, author: { kind: "agent", id: "ghost" }, body, parts: [], hop: 1, createdAt: T(0), ...over });
const voice = (id: string, body: string, createdAt: string): Message => message(id, body, { author: { kind: "user", id: "me" }, parts: [{ type: "status", text: "Voice message" }] as Message["parts"], createdAt });
const posted = (m: Message): ClientEvent => ({ type: "message", message: m });
const ran = (event: unknown, over: object = {}) => ({ type: "run_event", runId: "r1", agentId: "ghost", channelId: "dm", threadId: null, event, ...over }) as ClientEvent;
const read = () => ran({ type: "tool_call", name: "Read", input: { file_path: "/a/main.ts" } });

/** Like the other voice tests' fixture, but the hub's stop and send answer when the test says so. */
function fixture(o: { messages?: Message[]; held?: boolean; cloudListening?: boolean } = {}) {
  vi.useFakeTimers();
  let cb!: ListenCallbacks;
  let done = () => {};
  const speaker = { speak: vi.fn((_t: string, _l: (v: number) => void) => new Promise<void>((resolve) => { done = resolve; })), cancel: vi.fn(() => done()), prepare: vi.fn() };
  const gates: { stop: (() => void)[]; send: ((m: Message) => void)[]; stopFail: ((e: Error) => void)[]; sendFail: ((e: Error) => void)[] } = { stop: [], send: [], stopFail: [], sendFail: [] };
  let n = 0;
  const send = vi.fn((text: string, _o?: { aside?: boolean }) => {
    const id = `sent${++n}`;
    if (!o.held) return Promise.resolve({ id, createdAt: T(n) });
    return new Promise<unknown>((resolve, reject) => { gates.send.push((m) => resolve(m)); gates.sendFail.push(reject); void text; });
  });
  const stopWork = vi.fn((_ids: string[], _keep?: string[]) => o.held ? new Promise<void>((resolve, reject) => { gates.stop.push(resolve); gates.stopFail.push(reject); }) : Promise.resolve());
  const threads: Record<string, Message[]> = {};
  const refresh = vi.fn(async (_t: string[]) => {});
  const messages = o.messages ?? [];
  const states: CallState[] = [];
  const call = new VoiceCall({
    agentId: "ghost", channelId: "dm", cloudListening: !!o.cloudListening, speaker, send, stopWork, update: (s) => states.push(s),
    listener: (callbacks) => { cb = callbacks; return { start: async () => {}, stop: () => {} }; },
    messages: () => messages, thread: (id) => threads[id] ?? [], refresh,
  });
  const said = () => speaker.speak.mock.calls.map((c) => c[0]);
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const finish = async () => { done(); await vi.advanceTimersByTimeAsync(0); };
  return { call, cb: () => cb, speaker, send, stopWork, refresh, said, settle, finish, gates, threads, messages };
}
type F = ReturnType<typeof fixture>;

describe("a cancelled request's late reply (P1-1)", () => {
  for (const where of ["top level", "an older aside thread"]) {
    it(`isn't taken for the new turn's answer: ${where}`, async () => {
      const f = fixture();
      await f.call.start();
      f.cb().final("Sort all the photos"); await f.settle(); // sent1
      f.cb().final("Actually, put them in albums"); await f.settle(); // stops sent1, sends sent2
      expect(f.stopWork).toHaveBeenCalled();
      const stale = message("stale", "Sorted them by date.", where === "top level" ? { createdAt: T(1) } : { createdAt: T(1), threadId: "sent1" });
      f.call.event(posted(voice("sent2", "Actually, put them in albums", T(2))));
      // the stale reply came after the stop resolved and the new message was sent
      f.call.event(posted(stale));
      await f.settle();
      expect(f.said()).toEqual([]);
      expect(f.call.state.waiting).toBe(true);
      f.call.event(posted(message("real", "Put them in albums.", { createdAt: T(3) })));
      expect(f.said()).toEqual(["Put them in albums."]);
      expect(f.call.state.waiting).toBe(false);
      f.call.stop();
    });
    it(`isn't taken for the answer while send is still awaited: ${where}`, async () => {
      const f = fixture({ held: true });
      await f.call.start();
      f.cb().final("Sort all the photos"); await f.settle();
      f.gates.send[0]!({ ...voice("sent1", "Sort all the photos", T(1)) });
      await f.settle();
      f.cb().final("Actually, put them in albums"); await f.settle();
      f.gates.stop[0]!(); await f.settle(); // stop resolved, send of turn 2 is in flight
      const stale = message("stale", "Sorted them by date.", where === "top level" ? { createdAt: T(1.5) } : { createdAt: T(1.5), threadId: "sent1" });
      f.call.event(posted(stale));
      expect(f.said()).toEqual([]);
      f.gates.send[1]!({ ...voice("sent2", "Actually, put them in albums", T(2)) }); await f.settle();
      // a stale one that shows up after the send answered
      f.call.event(posted(message("stale2", "Also this.", { createdAt: T(1.6) })));
      expect(f.said()).toEqual([]);
      expect(f.call.state.waiting).toBe(true);
      f.call.event(posted(message("real", "Put them in albums.", { createdAt: T(3) })));
      expect(f.said()).toEqual(["Put them in albums."]);
      f.call.stop();
    });
  }
  it("a stale reply present on reconnect is not spoken or counted (top level, and in a thread)", async () => {
    const f = fixture();
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle();
    f.cb().final("Actually, put them in albums"); await f.settle();
    f.call.event(posted(voice("sent2", "Actually, put them in albums", T(2))));
    f.call.disconnect();
    f.messages.push(voice("sent1", "Sort all the photos", T(1)), message("stale", "Sorted them by date.", { createdAt: T(1.5) }));
    f.threads.sent1 = [message("stale-t", "Sorted them by date.", { createdAt: T(1.6), threadId: "sent1" })];
    await f.call.start();
    expect(f.said()).toEqual([]);
    expect(f.call.state.waiting).toBe(true);
    f.call.event(posted(message("real", "Put them in albums.", { createdAt: T(3) })));
    expect(f.said()).toEqual(["Put them in albums."]);
    f.call.stop();
  });
  it("with no stopWork nothing is fenced: two pending turns each count", async () => {
    vi.useFakeTimers();
    let cb!: ListenCallbacks;
    const speaker = { speak: vi.fn(async () => {}), cancel: vi.fn(), prepare: vi.fn() };
    let n = 0;
    const call = new VoiceCall({
      agentId: "ghost", channelId: "dm", cloudListening: false, speaker, send: async () => ({ id: `s${++n}` }), update: () => {},
      listener: (c) => { cb = c; return { start: async () => {}, stop: () => {} }; },
    });
    await call.start();
    cb.final("One thing"); await vi.advanceTimersByTimeAsync(0);
    cb.final("And another thing"); await vi.advanceTimersByTimeAsync(0);
    call.event(posted(message("a1", "First.", { createdAt: T(1) })));
    expect(call.state.waiting).toBe(true);
    call.event(posted(message("a2", "Second.", { createdAt: T(2) })));
    expect(call.state.waiting).toBe(false);
    call.stop();
  });
});

describe("a correction made while the earlier send is still unanswered (follow-up P1-1)", () => {
  // the fence belongs to the replacement turn: the earlier request's message, once it is known,
  // must not lift it (it is older than the stop), whether it arrives as the send's answer or as an echo
  for (const how of ["the earlier send's answer", "the earlier message's echo"]) {
    it(`a delayed old answer stays turned away after ${how}`, async () => {
      const f = fixture({ held: true });
      await f.call.start();
      f.cb().final("Sort all the photos"); await f.settle(); // turn 1: its send is unanswered
      f.cb().final("Actually, put them in albums"); await f.settle(); // turn 2 waits behind it
      const first = voice("sent1", "Sort all the photos", T(1));
      if (how === "the earlier message's echo") { f.call.event(posted(first)); await f.settle(); }
      f.gates.send[0]!(first); await f.settle(); // turn 1's send answers
      expect(f.stopWork).toHaveBeenCalledTimes(1);
      f.gates.stop[0]!(); await f.settle(); // the stop is done; turn 2's send is in flight
      f.call.event(posted(message("stale", "Sorted them by date.", { createdAt: T(1.5) })));
      await f.settle();
      expect(f.said()).toEqual([]);
      expect(f.call.state.waiting).toBe(true);
      f.gates.send[1]!(voice("sent2", "Actually, put them in albums", T(2))); await f.settle();
      f.call.event(posted(message("stale2", "And by place.", { createdAt: T(1.7) })));
      expect(f.said()).toEqual([]);
      f.call.event(posted(message("real", "Put them in albums.", { createdAt: T(3) })));
      expect(f.said()).toEqual(["Put them in albums."]);
      expect(f.call.state.waiting).toBe(false);
      f.call.stop();
    });
  }
  it("a Stop while the request's send is unanswered: that send's answer doesn't lift the fence; the next request's does", async () => {
    const f = fixture({ held: true });
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle();
    f.cb().final("Stop"); await f.settle();
    f.gates.send[0]!(voice("sent1", "Sort all the photos", T(1))); await f.settle();
    f.gates.stop[0]!(); await f.settle();
    f.cb().final("Rename the album"); await f.settle();
    f.call.event(posted(message("stale", "Sorted them by date.", { createdAt: T(1.5) })));
    expect(f.said()).toEqual([]);
    f.gates.send[1]!(voice("sent2", "Rename the album", T(2))); await f.settle();
    f.call.event(posted(message("real", "Renamed it.", { createdAt: T(3) })));
    expect(f.said()).toEqual(["Renamed it."]);
    f.call.stop();
  });
});

describe("saying Stop over speech with background work (P1-2)", () => {
  /** r1 in the background, then an aside answered: its reply is playing. */
  async function speaking(f: F) {
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle();
    f.call.event(read());
    await vi.advanceTimersByTimeAsync(20_000);
    await f.finish();
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.call.state.background).toBe(1);
    f.cb().final("What's the weather like"); await f.settle(); // sent2, aside
    f.call.event(posted(message("a2", "It's sunny today.", { threadId: "sent2", createdAt: T(5) })));
    await f.settle();
    expect(f.call.state.speaking).toBe(true);
  }
  it("a partial 'Stop' that cuts the speech, then the final, keeps the background work", async () => {
    const f = fixture();
    await speaking(f);
    f.cb().partial("Stop");
    f.cb().final("Stop"); await f.settle();
    expect(f.stopWork).not.toHaveBeenCalled();
    expect(f.call.state.background).toBe(1);
    f.call.stop();
  });
  it("a Stop with nothing playing stops everything, background included", async () => {
    const f = fixture();
    await speaking(f);
    await f.finish();
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.call.state.speaking).toBe(false);
    f.cb().partial("Stop");
    f.cb().final("Stop"); await f.settle();
    expect(f.stopWork).toHaveBeenCalledTimes(1);
    expect(f.stopWork.mock.calls[0]![1]).toBeUndefined();
    expect(f.call.state.background).toBe(0);
    f.call.stop();
  });
  // the Mac's recogniser and OpenAI listening clear the caption (an empty partial) just before the final
  it("native order: partial 'Stop', empty partial, final 'Stop' keeps the background work", async () => {
    const f = fixture();
    await speaking(f);
    f.cb().partial("Stop");
    f.cb().partial("");
    f.cb().final("Stop"); await f.settle();
    expect(f.stopWork).not.toHaveBeenCalled();
    expect(f.call.state.background).toBe(1);
    f.call.stop();
  });
  it("OpenAI order: voice cuts the speech, 'Transcribing…', empty partial, final 'Stop' keeps the background work", async () => {
    const f = fixture({ cloudListening: true });
    await speaking(f);
    f.cb().activity(true);
    f.cb().activity(false);
    f.cb().partial("Transcribing…");
    f.cb().partial("");
    f.cb().final("Stop"); await f.settle();
    expect(f.stopWork).not.toHaveBeenCalled();
    expect(f.call.state.background).toBe(1);
    f.call.stop();
  });
  it("the cut doesn't leak into the next utterance", async () => {
    const f = fixture();
    await speaking(f);
    f.cb().partial("Hold on");
    f.cb().partial(""); // ended without a turn
    await f.finish();
    await vi.advanceTimersByTimeAsync(2000);
    f.cb().final("Stop"); await f.settle();
    expect(f.stopWork).toHaveBeenCalledTimes(1);
    expect(f.call.state.background).toBe(0);
    f.call.stop();
  });
});

describe("reconnect with only background work (P2-5)", () => {
  it("refreshes the threads, so a completion missed while disconnected is announced", async () => {
    const f = fixture();
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle();
    f.call.event(read());
    await vi.advanceTimersByTimeAsync(20_000);
    await f.finish();
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.call.state.background).toBe(1);
    f.call.disconnect();
    f.refresh.mockClear();
    f.messages.push(message("d1", "The photos are sorted.", { createdAt: T(9) }));
    await f.call.start();
    expect(f.refresh).toHaveBeenCalledWith(["sent1"]);
    expect(f.said().at(-1)).toBe("The photos are sorted.");
    expect(f.call.state.background).toBe(0);
    f.call.stop();
  });
});

describe("final review: the fence after failed stops, history, streams and failed sends", () => {
  const text = (t: string, over: object = {}) => ran({ type: "text", text: t }, over);
  // B replaces A; C replaces B while B's stop is in flight; B's send lands; C's stop fails
  it("a failed stop never leaves the fence to a turn that can no longer lift it (P1-1)", async () => {
    const f = fixture({ held: true });
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle(); // A, turn 1
    f.cb().final("Actually, put them in albums"); await f.settle(); // B, turn 2, replaces A
    f.gates.send[0]!(voice("sent1", "Sort all the photos", T(1))); await f.settle();
    expect(f.stopWork).toHaveBeenCalledTimes(1); // B's stop, unresolved
    f.cb().final("No, make one album per year"); await f.settle(); // C, turn 3, replaces B
    f.gates.stop[0]!(); await f.settle(); // B's stop is done: B sends
    f.gates.send[1]!(voice("sent2", "Actually, put them in albums", T(2))); await f.settle();
    expect(f.stopWork).toHaveBeenCalledTimes(2); // C's stop
    f.gates.stopFail[1]!(new Error("hub busy")); await f.settle(); // fails: B goes on
    f.gates.send[2]!(voice("sent3", "No, make one album per year", T(3))); await f.settle();
    f.call.event(posted(message("b", "Made the albums.", { createdAt: T(2.5) })));
    expect(f.call.state.waiting).toBe(true);
    f.call.event(posted(message("c", "One album per year it is.", { createdAt: T(3.5) })));
    expect(f.said()).toEqual(["One album per year it is."]);
    expect(f.call.state.waiting).toBe(false);
    f.call.stop();
  });
  it("an older message with the replacement's words, seen on reconnect, doesn't lower the fence (P1-2)", async () => {
    const f = fixture({ held: true, messages: [message("hi", "Hello there.", { createdAt: T(10) })] });
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle();
    f.gates.send[0]!(voice("sent1", "Sort all the photos", T(11))); await f.settle();
    f.cb().final("Put them in albums"); await f.settle(); // replaces turn 1
    f.gates.stop[0]!(); await f.settle(); // its send is in flight
    f.call.disconnect();
    // history the reconnect brings in: an older call's request with the same words, and the cancelled answer
    f.messages.unshift(voice("old", "Put them in albums", T(1)));
    f.messages.push(message("stale", "Sorted them by date.", { createdAt: T(12) }));
    await f.call.start();
    expect(f.said()).toEqual([]);
    expect(f.call.state.waiting).toBe(true);
    f.gates.send[1]!(voice("sent2", "Put them in albums", T(13))); await f.settle();
    f.call.event(posted(message("real", "Made the albums.", { createdAt: T(14) })));
    expect(f.said()).toEqual(["Made the albums."]);
    expect(f.call.state.waiting).toBe(false);
    f.call.stop();
  });
  it("an older message with the same words already in the chat isn't taken for the echo either (P1-2)", async () => {
    const f = fixture({ held: true, messages: [voice("old", "Put them in albums", T(1))] });
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle();
    f.gates.send[0]!(voice("sent1", "Sort all the photos", T(11))); await f.settle();
    f.cb().final("Put them in albums"); await f.settle();
    f.gates.stop[0]!(); await f.settle();
    f.call.event(posted(voice("old", "Put them in albums", T(1)))); // replayed over the socket
    f.call.event(posted(message("stale", "Sorted them by date.", { createdAt: T(12) })));
    expect(f.said()).toEqual([]);
    f.call.event(posted(voice("sent2", "Put them in albums", T(13)))); // the real echo
    f.call.event(posted(message("real", "Made the albums.", { createdAt: T(14) })));
    expect(f.said()).toEqual(["Made the albums."]);
    f.call.stop();
  });
  it("an old run's stream, first seen while the replacement waits to stop it, isn't spoken (P1-3)", async () => {
    const f = fixture({ held: true });
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle(); // its send is unanswered
    f.cb().final("Actually, put them in albums"); await f.settle(); // waits behind it to stop
    f.call.event(text("Sorting them by date now. They are nearly done. "));
    await f.settle();
    expect(f.said()).toEqual([]);
    f.gates.send[0]!(voice("sent1", "Sort all the photos", T(1))); await f.settle();
    f.call.event(text("Still sorting by date here. "));
    f.gates.stop[0]!(); await f.settle();
    f.call.event(text("And the last ones by date. "));
    f.gates.send[1]!(voice("sent2", "Actually, put them in albums", T(2))); await f.settle();
    expect(f.said()).toEqual([]);
    f.call.event(text("Making the albums now. ", { runId: "r2" }));
    await f.settle();
    expect(f.said()).toEqual(["Making the albums now."]);
    f.call.stop();
  });
  it("an earlier send's failure doesn't use up the replacement's answer (P2-4)", async () => {
    const f = fixture({ held: true });
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle();
    f.cb().final("Actually, put them in albums"); await f.settle(); // replaces turn 1
    f.gates.sendFail[0]!(new Error("offline")); await f.settle(); // turn 1's send fails late
    expect(f.call.state.waiting).toBe(true);
    f.gates.stop[0]!(); await f.settle();
    f.gates.send[1]!(voice("sent2", "Actually, put them in albums", T(2))); await f.settle();
    f.call.event(posted(message("real", "Made the albums.", { createdAt: T(3) })));
    expect(f.said()).toEqual(["Made the albums."]);
    expect(f.call.state.waiting).toBe(false);
    f.call.stop();
  });
  it("a Stop that fails doesn't wait on a request whose send had failed", async () => {
    const f = fixture({ held: true });
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle();
    f.cb().final("Stop"); await f.settle();
    f.gates.sendFail[0]!(new Error("offline")); await f.settle();
    f.gates.stopFail[0]!(new Error("hub busy")); await f.settle();
    expect(f.call.state.waiting).toBe(false);
    f.call.stop();
  });
  it("a Stop that fails keeps the stopped request's answer, and a later request still lifts the fence", async () => {
    const f = fixture({ held: true });
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle();
    f.gates.send[0]!(voice("sent1", "Sort all the photos", T(1))); await f.settle();
    f.cb().final("Stop"); await f.settle();
    f.gates.stopFail[0]!(new Error("hub busy")); await f.settle();
    expect(f.call.state.waiting).toBe(true);
    f.call.event(posted(message("a", "Sorted them by date.", { createdAt: T(1.5) })));
    expect(f.said()).toEqual(["Sorted them by date."]);
    f.call.stop();
  });
});

describe("final review: an old answer turned away while a stop that then fails was on its way", () => {
  it("counts for the old request once the stop fails, so the replacement's answer is still spoken", async () => {
    const f = fixture({ held: true });
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle();
    f.gates.send[0]!(voice("sent1", "Sort all the photos", T(1))); await f.settle();
    f.cb().final("Actually, put them in albums"); await f.settle(); // its stop is on its way
    f.call.event(posted(message("a", "Sorted them by date.", { createdAt: T(1.5) }))); // turned away for now
    expect(f.said()).toEqual([]);
    f.gates.stopFail[0]!(new Error("hub busy")); await f.settle(); // A goes on; its answer already came
    f.gates.send[1]!(voice("sent2", "Actually, put them in albums", T(2))); await f.settle();
    f.call.event(posted(message("b", "Made the albums.", { createdAt: T(3) })));
    expect(f.said()).toEqual(["Made the albums."]);
    expect(f.call.state.waiting).toBe(false);
    f.call.stop();
  });
  it("after a Stop that fails, an answer turned away meanwhile ends the wait", async () => {
    const f = fixture({ held: true });
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle();
    f.gates.send[0]!(voice("sent1", "Sort all the photos", T(1))); await f.settle();
    f.cb().final("Stop"); await f.settle();
    f.call.event(posted(message("a", "Sorted them by date.", { createdAt: T(1.5) })));
    f.gates.stopFail[0]!(new Error("hub busy")); await f.settle();
    expect(f.call.state.waiting).toBe(false);
    f.call.stop();
  });
});

describe("final review: follow-up interleavings of the new fence", () => {
  // turn 2 replaces 1, turn 3 replaces 2 while 2's stop is on its way; 2's stop fails (1 is awaited
  // again), then 3's stop works and stops 1 for good
  it("a stop that works lets go of answers an earlier failed stop put back", async () => {
    const f = fixture({ held: true });
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle();
    f.gates.send[0]!(voice("sent1", "Sort all the photos", T(1))); await f.settle();
    f.cb().final("Actually, put them in albums"); await f.settle();
    f.cb().final("No, make one album per year"); await f.settle();
    f.gates.stopFail[0]!(new Error("hub busy")); await f.settle();
    f.gates.send[1]!(voice("sent2", "Actually, put them in albums", T(2))); await f.settle();
    f.gates.stop[1]!(); await f.settle(); // stops everything, turn 1's work too
    f.gates.send[2]!(voice("sent3", "No, make one album per year", T(3))); await f.settle();
    f.call.event(posted(message("c", "One album per year it is.", { createdAt: T(4) })));
    expect(f.said()).toEqual(["One album per year it is."]);
    expect(f.call.state.waiting).toBe(false);
    f.call.stop();
  });
  it("two overlapping stops that both fail: the old answer turned away meanwhile still counts", async () => {
    const f = fixture({ held: true });
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle();
    f.gates.send[0]!(voice("sent1", "Sort all the photos", T(1))); await f.settle();
    f.cb().final("Actually, put them in albums"); await f.settle(); // turn 2's stop on its way
    f.call.event(posted(message("r1", "Sorted them by date.", { createdAt: T(1.5) }))); // turned away
    f.cb().final("No, make one album per year"); await f.settle(); // turn 3
    f.gates.stopFail[0]!(new Error("hub busy")); await f.settle();
    f.gates.send[1]!(voice("sent2", "Actually, put them in albums", T(2))); await f.settle();
    f.gates.stopFail[1]!(new Error("hub busy")); await f.settle();
    f.gates.send[2]!(voice("sent3", "No, make one album per year", T(3))); await f.settle();
    f.call.event(posted(message("r2", "Made the albums.", { createdAt: T(4) })));
    expect(f.call.state.waiting).toBe(true);
    f.call.event(posted(message("r3", "One album per year it is.", { createdAt: T(5) })));
    expect(f.said()).toEqual(["One album per year it is."]);
    expect(f.call.state.waiting).toBe(false);
    f.call.stop();
  });
  it("an answer that beats the replacement's message being known is let back in once it is", async () => {
    const f = fixture({ held: true });
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle();
    f.gates.send[0]!(voice("sent1", "Sort all the photos", T(1))); await f.settle();
    f.cb().final("Actually, put them in albums"); await f.settle();
    f.gates.stop[0]!(); await f.settle(); // its send is in flight; no echo comes
    f.call.event(posted(message("real", "Made the albums.", { createdAt: T(3) })));
    expect(f.said()).toEqual([]);
    f.gates.send[1]!(voice("sent2", "Actually, put them in albums", T(2))); await f.settle();
    expect(f.said()).toEqual(["Made the albums."]);
    expect(f.call.state.waiting).toBe(false);
    f.call.stop();
  });
});

describe("final review: a spoken Stop whose final words come a moment after the empty partial", () => {
  async function speaking(f: F) {
    await f.call.start();
    f.cb().final("Sort all the photos"); await f.settle();
    f.call.event(read());
    await vi.advanceTimersByTimeAsync(20_000);
    await f.finish();
    await vi.advanceTimersByTimeAsync(2000);
    f.cb().final("What's the weather like"); await f.settle();
    f.call.event(posted(message("a2", "It's sunny today.", { threadId: "sent2", createdAt: T(5) })));
    await f.settle();
    expect(f.call.state.speaking).toBe(true);
    expect(f.call.state.background).toBe(1);
  }
  it("partial 'Stop', empty partial, a macrotask, then final 'Stop' keeps the background work", async () => {
    const f = fixture();
    await speaking(f);
    f.cb().partial("Stop");
    f.cb().partial("");
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); void vi.advanceTimersByTimeAsync(0); });
    f.cb().final("Stop"); await f.settle();
    expect(f.stopWork).not.toHaveBeenCalled();
    expect(f.call.state.background).toBe(1);
    f.call.stop();
  });
  it("new words right after the empty partial are a new utterance: the old cut isn't theirs", async () => {
    const f = fixture();
    await speaking(f);
    f.cb().partial("Hold on"); // cuts the speech
    f.cb().partial(""); // ended without a turn
    f.cb().partial("Stop"); // a new utterance, nothing playing now
    f.cb().final("Stop"); await f.settle();
    expect(f.stopWork).toHaveBeenCalledTimes(1);
    expect(f.stopWork.mock.calls[0]![1]).toBeUndefined();
    expect(f.call.state.background).toBe(0);
    f.call.stop();
  });
});
