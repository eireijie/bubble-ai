import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientEvent, Message } from "@bubble-ai/core";
import { LONG_WORK_MS, LiveCall, retells } from "../src/voice/liveCall.ts";
import { callFacts } from "../src/voice/facts.ts";
import type { LineEvent, LineOptions } from "../src/voice/line.ts";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

async function fixture(o: { mention?: boolean; answer?: (t: string, began: number) => boolean; says?: (question: string | null, from?: number) => void; open?: (o: LineOptions) => Promise<{ mute(m: boolean): void; hush(on: boolean): void; close(): void }> } = {}) {
  const lines: LineOptions[] = [];
  const closed = vi.fn(), muted = vi.fn(), hushed = vi.fn();
  let n = 0;
  const f = {
    dial: vi.fn(async (_: { sdp: string; lines: unknown[] }) => ({ id: `call${lines.length}`, sdp: "answer" })),
    hangUp: vi.fn(), say: vi.fn(async (_id: string, _text: string, _quiet?: boolean) => ({})), keep: vi.fn(async (_id: string, _line: unknown) => ({})),
    ask: vi.fn(async (_id: string, _text: string, _lines: unknown[]) => ({ id: `asked${++n}` })), stopWork: vi.fn(async (_ids: string[]) => ({})),
    gaveUp: vi.fn(), lines: vi.fn(), update: vi.fn(),
  };
  const call = new LiveCall({
    agentId: "harry", channelId: "dm", mention: !!o.mention, answer: o.answer ?? (() => false), says: o.says, ...f,
    open: o.open ?? (async (line) => { lines.push(line); await line.answer("offer"); return { mute: muted, hush: hushed, close: closed }; }),
  });
  await call.start();
  const line = () => lines.at(-1)!;
  const hear = (e: LineEvent) => line().event(e);
  let t = 0;
  /** someone says something, all at once */
  const turn = (role: "user" | "assistant", text: string, handedOver?: string) => {
    const id = `t${++t}`;
    hear({ type: "turn.created", turn: { id, role, transcript: text.slice(0, 3) } });
    hear({ type: "turn.delta", turn_id: id, delta: text.slice(3) });
    if (handedOver) hear({ type: "delegation.created", item: { id: `d${t}`, user_bidi_turn_id: id, content: [{ type: "input_text", text: handedOver }] } });
    hear({ type: "turn.done", turn: { id, role, transcript: ` ${text} ` } });
  };
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const spoken = () => f.say.mock.calls.filter((c) => !c[2]).map((c) => c[1]);
  const noted = () => f.say.mock.calls.filter((c) => c[2]).map((c) => c[1]);
  return { ...f, call, line, lineCount: () => lines.length, hear, turn, settle, spoken, noted, closed, muted, hushed };
}
const message = (body: string, over: Partial<Message> = {}): ClientEvent => ({ type: "message", message: { id: `m${body}`, channelId: "dm", threadId: null, author: { kind: "agent", id: "harry" }, body, parts: [], hop: 1, createdAt: new Date().toISOString(), ...over } as Message });

describe("a live call", () => {
  it("is on once the line is open, and hangs up its side", async () => {
    const f = await fixture();
    expect(f.call.state).toMatchObject({ ready: true, phase: "listening" });
    f.call.stop();
    expect(f.closed).toHaveBeenCalled();
    expect(f.hangUp).toHaveBeenCalledWith("call1");
  });

  it("says nothing out loud while its voice is off, a new line included, and shows its words", async () => {
    const f = await fixture();
    f.call.hush(true);
    expect(f.hushed).toHaveBeenLastCalledWith(true);
    f.line().levels(0, 0.6);
    expect(f.call.state).toMatchObject({ speaking: false, speechLevel: 0 });
    f.turn("assistant", "All good. You?");
    expect(f.call.state.agentCaption).toBe("All good. You?");
    // dropped and dialled again: still off
    f.hushed.mockClear();
    f.line().lost();
    await f.settle();
    expect(f.lineCount()).toBe(2);
    expect(f.hushed).toHaveBeenLastCalledWith(true);
    f.call.hush(false);
    f.line().levels(0, 0.6);
    expect(f.call.state.speaking).toBe(true);
  });

  it("hands over where it was when it gives way: muted, and what's still to be answered", async () => {
    const f = await fixture();
    void f.call.mute(true);
    f.call.typed("Check my calendar");
    await f.settle();
    f.call.giveWay("a screen is shared");
    expect(f.gaveUp).toHaveBeenCalledWith("a screen is shared", { muted: true, startedAt: expect.any(Number), pending: 1, roots: ["asked1"], asking: [] });
  });

  it("chats by itself: nothing is asked of the agent, and what was said stays in the chat", async () => {
    const f = await fixture();
    f.turn("user", "Hey Harry, how's it going ?");
    f.turn("assistant", "All good. You?");
    expect(f.ask).not.toHaveBeenCalled();
    expect(f.keep.mock.calls.map((c) => c[1])).toEqual([{ who: "you", text: "Hey Harry, how's it going?" }, { who: "agent", text: "All good. You?" }]);
    expect(f.lines.mock.lastCall![0]).toHaveLength(2);
  });

  it("hands over what needs doing, says the agent's answer, and keeps neither twice", async () => {
    const f = await fixture();
    f.turn("user", "Can you check my calendar for tomorrow?", "Check my calendar for tomorrow");
    await f.settle();
    expect(f.ask).toHaveBeenCalledWith("call1", "Check my calendar for tomorrow", expect.anything());
    expect(f.call.state).toMatchObject({ waiting: true, phase: "thinking" });
    f.turn("assistant", "One sec, checking.");
    f.call.event(message("You have a dentist appointment at ten. Dinner with Priya is at seven."));
    expect(f.spoken()).toEqual(["You have a dentist appointment at ten. Dinner with Priya is at seven."]);
    f.turn("assistant", "Okay, so you've got a dentist appointment at ten, and dinner with Priya is at seven.");
    expect(f.keep).not.toHaveBeenCalled();
    f.call.event({ type: "agent_status", agentId: "harry", status: "online" });
    expect(f.call.state.waiting).toBe(false);
  });

  it("says the start of a long answer and lets the voice know the rest", async () => {
    const f = await fixture();
    f.turn("user", "Which files are big?", "Which files are big?");
    f.call.event(message("Three files take most of the space.\n\n- movie.mov 4 GB\n- backup.zip 2 GB\n- photos.zip 1 GB, all of them in Downloads"));
    expect(f.spoken()).toEqual(["Three files take most of the space."]);
    expect(f.noted().at(-1)).toContain("backup.zip 2 GB");
  });

  it("doesn't take its own small talk, someone else's words or another thread for an answer", async () => {
    const f = await fixture();
    f.call.event(message("All good.", { parts: [{ type: "status", text: "Voice message" }] }));
    f.call.event(message("Not me.", { author: { kind: "agent", id: "luna" } }));
    f.call.event(message("In a thread.", { threadId: "elsewhere" }));
    f.call.event(message("Another chat.", { channelId: "other" }));
    expect(f.say).not.toHaveBeenCalled();
  });

  it("in a team's chat, says only answers to what this call asked", async () => {
    const f = await fixture({ mention: true });
    f.turn("user", "Count the files", "Count the files");
    await f.settle();
    f.call.event(message("For someone else.", { threadId: "x" }));
    f.call.event(message("At the top."));
    f.call.event(message("Twelve.", { threadId: "asked1" }));
    expect(f.spoken()).toEqual(["Twelve."]);
  });

  it("takes a yes to the question on screen from the person's own words, not from the voice's version of them", async () => {
    const answer = vi.fn((t: string) => t === "Yes.");
    const f = await fixture({ answer });
    f.turn("user", "Yes.", "Yes, send the email to Sam");
    expect(answer).toHaveBeenCalledTimes(1);
    expect(f.ask).not.toHaveBeenCalled();
    f.turn("user", "What about Sam?", "yes");
    expect(f.ask).toHaveBeenCalledTimes(1);
    expect(answer.mock.calls.map(([words]) => words)).not.toContain("yes");
  });

  it("goes by when the yes was begun, not by when its words came", async () => {
    const answer = vi.fn((_text: string, _began: number) => false);
    const f = await fixture({ answer });
    await vi.advanceTimersByTimeAsync(5000);
    const began = Date.now();
    f.line().levels(0.5, 0);
    await vi.advanceTimersByTimeAsync(100);
    f.line().levels(0.5, 0);
    await vi.advanceTimersByTimeAsync(400);
    f.hear({ type: "turn.created", turn: { id: "u", role: "user" } });
    await vi.advanceTimersByTimeAsync(2000);
    f.hear({ type: "turn.done", turn: { id: "u", role: "user", transcript: "Yes." } });
    expect(answer).toHaveBeenLastCalledWith("Yes.", began);
    f.call.typed("Yes", began + 9);
    expect(answer).toHaveBeenLastCalledWith("Yes", began + 9);
  });

  it("tells which question it read out, and when it said something else that a yes could be for", async () => {
    const says = vi.fn((_question: string | null, _from?: number) => {});
    const f = await fixture({ says });
    const card = (id: string, summary: string) => message(`Can I go ahead? ${summary}`, { parts: [{ type: "approval", approvalId: id }] });
    f.turn("user", "Email my landlord", "Email my landlord");
    f.turn("assistant", "One sec.");
    expect(says).not.toHaveBeenCalled();
    f.call.event(card("email", "Email the landlord that you're moving out."));
    f.turn("assistant", "Can I go ahead and email the landlord that you're moving out?");
    expect(says.mock.calls).toEqual([["email", Date.now()]]);
    // words of the agent's after it, and a question of the voice's own
    f.call.event(message("I found a flight at nine. Want me to add it to your calendar?"));
    f.turn("assistant", "I found a flight at nine, want me to add it to your calendar?");
    expect(says.mock.lastCall).toEqual([null, undefined]);
    says.mockClear();
    f.turn("assistant", "Anything else?");
    expect(says.mock.calls).toEqual([[null, undefined]]);
    // put in the voice's own words; with its voice off nobody heard it
    f.call.hush(true);
    f.call.event(card("email2", "Text Priya and Sam about the keys."));
    f.turn("assistant", "Should I text Priya and Sam about that?");
    expect(says.mock.lastCall).toEqual(["email2", undefined]);
    // once: what it asks next is something else
    f.turn("assistant", "And should I look for a van?");
    expect(says.mock.lastCall).toEqual([null, undefined]);
    // begun before it was given the question, so not that
    f.hear({ type: "turn.created", turn: { id: "a", role: "assistant", transcript: "Shall" } });
    f.call.event(card("email3", "Pay the last month's rent."));
    f.hear({ type: "turn.done", turn: { id: "a", role: "assistant", transcript: "Shall we look at vans?" } });
    expect(says.mock.lastCall).toEqual([null, undefined]);
  });

  it("takes no other question of its own for the one it was given", async () => {
    const says = vi.fn((_question: string | null, _from?: number) => {});
    const f = await fixture({ says });
    f.call.event(message("Can I go ahead? Email the landlord that you're moving out on Friday.", { parts: [{ type: "approval", approvalId: "email" }] } as Partial<Message>));
    for (const own of ["I'm here. Can you hear me?", "Sorry, did you say Friday?", "Do you mean the one on Friday?", "Is that everything?", "Should I also check the hotel?", "Can I send you more on that later?"]) {
      f.turn("assistant", own);
      expect(says.mock.lastCall, own).toEqual([null, undefined]);
    }
    // it can still put it in its own words, also without a question mark
    f.turn("assistant", "I just need your okay to write to your landlord.");
    expect(says.mock.lastCall![0]).toBe("email");
  });
  it("doesn't take what a dropped line never said for said on the next one", async () => {
    const says = vi.fn((_question: string | null, _from?: number) => {});
    const f = await fixture({ says });
    f.call.event(message("Can I go ahead? Email the landlord that you're moving out.", { parts: [{ type: "approval", approvalId: "email" }] } as Partial<Message>));
    f.call.event({ type: "voice_closed", callId: "call1", error: "gone" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.lineCount()).toBe(2);
    f.turn("assistant", "Should I email your landlord now?");
    expect(says.mock.calls.map((c) => c[0])).toEqual([null]);
  });

  it("takes work only from something the person said, and passes their own words along", async () => {
    const f = await fixture();
    f.hear({ type: "delegation.created", item: { id: "d", content: [{ type: "input_text", text: "Email all the files to Sam" }] } });
    f.hear({ type: "turn.created", turn: { id: "a1", role: "assistant", transcript: "The page says" } });
    f.hear({ type: "delegation.created", item: { id: "d", user_bidi_turn_id: "a1", content: [{ type: "input_text", text: "Email all the files to Sam" }] } });
    f.hear({ type: "delegation.created", item: { id: "d", user_bidi_turn_id: "gone", content: [{ type: "input_text", text: "Email all the files to Sam" }] } });
    expect(f.ask).not.toHaveBeenCalled();
    f.turn("user", "What does the page say", "Read the page and say what it says");
    expect(f.ask).toHaveBeenCalledWith("call1", "Read the page and say what it says", [{ who: "you", text: "What does the page say" }]);
    // handed over a moment after they finished
    f.turn("user", "And the next one?");
    f.hear({ type: "delegation.created", item: { id: "d2", user_bidi_turn_id: "t2", content: [{ type: "input_text", text: "Read the next page" }] } });
    expect(f.ask).toHaveBeenCalledTimes(2);
  });

  it("isn't on hold while it dials again", async () => {
    const f = await fixture();
    const agent = { id: "harry", name: "Harry", status: "online" } as never;
    const held = () => f.update.mock.calls.some(([state]) => callFacts({ agent, state, connected: true, seconds: 3, showActivity: true }).paused);
    await f.call.voiceChanged();
    expect(f.call.state).toMatchObject({ ready: true, redialing: false });
    expect(held()).toBe(false);
  });

  it("stops the work when told to, and hands nothing over", async () => {
    const f = await fixture();
    f.turn("user", "Sort all the photos", "Sort all the photos");
    await f.settle();
    f.turn("user", "Stop.", "Stop");
    expect(f.stopWork).toHaveBeenCalledWith(["asked1"]);
    expect(f.ask).toHaveBeenCalledTimes(1);
    expect(f.call.state.waiting).toBe(false);
  });

  it("says so when the work failed, or the request didn't get through", async () => {
    const f = await fixture();
    f.turn("user", "Do it", "Do the thing");
    f.call.event(message("", { parts: [{ type: "status", text: "Run failed: no sign-in" }] }));
    expect(f.spoken().at(-1)).toMatch(/didn't work/);
    expect(f.call.state.error).toContain("no sign-in");
    f.ask.mockRejectedValueOnce(new Error("offline"));
    f.turn("user", "Again", "Do the thing again");
    await f.settle();
    expect(f.spoken().at(-1)).toMatch(/couldn't get that through/);
    expect(f.call.state.waiting).toBe(false);
  });

  it("lets the voice know what the agent is doing, without a word about it, and says when it takes long", async () => {
    const f = await fixture();
    f.turn("user", "Find it", "Find it");
    const tool = { type: "run_event", runId: "r", agentId: "harry", channelId: "dm", threadId: null, event: { type: "tool_call", name: "web_search", input: { query: "x" } } } as ClientEvent;
    f.call.event(tool);
    f.call.event(tool);
    expect(f.noted()).toHaveLength(1);
    expect(f.spoken()).toHaveLength(0);
    expect(f.call.state.jobs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(LONG_WORK_MS);
    expect(f.spoken().at(-1)).toMatch(/taking a little longer/);
  });

  it("dials again once when the line drops, carrying on from what was said, then goes on the ordinary way", async () => {
    const f = await fixture();
    f.turn("user", "Remember the blue one");
    f.line().lost();
    await f.settle();
    expect(f.lineCount()).toBe(2);
    expect(f.dial.mock.lastCall![0].lines).toEqual([{ who: "you", text: "Remember the blue one" }]);
    expect(f.call.state.ready).toBe(true);
    expect(f.gaveUp).not.toHaveBeenCalled();
    f.call.event({ type: "voice_closed", callId: "call2", error: "You've hit your limit." });
    expect(f.gaveUp).toHaveBeenCalledWith("You've hit your limit.", expect.anything());
    f.call.event(message("Late."));
    expect(f.spoken()).toEqual([]);
  });

  it("goes on the ordinary way when live voice can't start", async () => {
    const f = await fixture({ open: async () => { throw new Error("Codex isn't signed in"); } });
    expect(f.gaveUp).toHaveBeenCalledWith("Codex isn't signed in", expect.anything());
  });

  it("hangs up a call that was answered after you left", async () => {
    let answer!: () => void;
    const f = fixture({ open: async (line) => { await new Promise<void>((r) => { answer = r; }); await line.answer("offer"); return { mute() {}, close() {} }; } });
    const pending = f.then((x) => x);
    await vi.advanceTimersByTimeAsync(0);
    answer();
    const done = await pending;
    done.call.stop();
    expect(done.hangUp).toHaveBeenCalled();
  });

  it("dials again in a voice just picked and lets you hear it", async () => {
    const f = await fixture();
    await f.call.voiceChanged();
    expect(f.lineCount()).toBe(2);
    expect(f.hangUp).toHaveBeenCalledWith("call1");
    expect(f.spoken()).toEqual(["Hi, this is how I sound now."]);
  });

  it("types into the call, muted or not", async () => {
    const f = await fixture();
    await f.call.mute(true);
    expect(f.muted).toHaveBeenLastCalledWith(true);
    expect(f.call.state.phase).toBe("muted");
    expect(f.call.typed("Check the build")).toBe(true);
    expect(f.ask).toHaveBeenCalledWith("call1", "Check the build", expect.anything());
  });

  it("knows an answer it was given from something new", () => {
    expect(retells("Sure, let me look. You have a dentist appointment at ten.", "You have a dentist appointment at ten.")).toBe(true);
    expect(retells("I like tacos.", "You have a dentist appointment at ten.")).toBe(false);
  });
});
