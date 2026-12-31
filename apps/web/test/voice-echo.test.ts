import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientEvent } from "@bubble-ai/core";
import { ECHO_TAIL_MS, NEW_VOICE, VoiceCall } from "../src/voice/call.ts";
import { answerAfter, isSpeechEcho, quickAnswer, withoutEcho } from "../src/voice/text.ts";
import type { ListenCallbacks } from "../src/voice/providers.ts";

afterEach(() => vi.useRealTimers());

const GREETING = "Hey Mia! Good to hear from you. What's on your mind?";

describe("taking its own words out of what was heard", () => {
  it.each([
    ["Hey, God. Good.", GREETING, ""],
    ["good to hear from you actually tell me about friday", GREETING, "actually tell me about friday"],
    ["monday or tuesday tuesday", "Is it Monday or Tuesday?", "tuesday"],
    ["I moved it to Friday at 10", "I moved it to Friday at ten.", ""],
    ["I moved meeting to Friday", "I moved the meeting to Friday.", ""],
    ["Yes, good idea.", "It would be a good time to call them.", "Yes, good idea."],
    ["Can you move it to Monday instead please", "I moved the meeting to Friday at ten for you.", "Can you move it to Monday instead please"],
    ["Tell me about Friday.", GREETING, "Tell me about Friday."],
  ])("%s", (heard, spoken, left) => {
    expect(withoutEcho(heard, spoken)).toBe(left);
    expect(isSpeechEcho(heard, spoken)).toBe(!left);
  });
});

describe("an answer that goes on after it stopped", () => {
  const ASK = "I wrote the email. Should I send it to Sam?", TWO = "Do you want the short version or the long version?";
  it.each([
    ["Send it to Sam tomorrow.", ASK, "Send it to Sam tomorrow."],
    ["The long version, but make it funny.", TWO, "The long version, but make it funny."],
    ["The long version.", TWO, "The long version."],
    ["Should I send it to Sam? Send it to Sam tomorrow.", ASK, "Send it to Sam tomorrow."],
    ["I wrote the email. Should I send it to Sam? Yes.", ASK, "Yes."],
    ["what's on your mind the budget", GREETING, "the budget"],
    ["Should I send it to Sam?", ASK, "Should I send it to Sam?"],
    ["Friday at 10 works", "Is Friday at ten fine?", "Friday at 10 works"],
  ])("%s", (heard, spoken, left) => expect(answerAfter(heard, spoken)).toBe(left));
});

describe("a quick answer that runs into its last words", () => {
  const ASK = "I wrote the email to Sam. Should I send it?";
  it.each([
    ["should I send it yes", ASK, "yes"],
    ["Yes.", ASK, "Yes."],
    ["Yes, do it.", ASK, "Yes, do it."],
    ["Thanks.", ASK, "Thanks."],
    ["Dunn.", "Done.", ""],
    ["what's on your mind the budget", GREETING, "the budget"],
    ["what's on your mine", GREETING, ""],
    ["what's on your mine the budget", GREETING, "the budget"],
    ["what's on your mine no", GREETING, "no"],
    ["should I go a head", "All set. Should I go ahead?", ""],
    ["No.", "It's done. If you need more, let me know.", ""],
    ["what's on you're mined", GREETING, ""],
    ["Hey god good to hear from you what's on your mine", GREETING, ""],
    ["monday or tuesday tuesday", "Is it Monday or Tuesday?", "tuesday"],
    ["Hey, God. Good.", GREETING, ""],
  ])("%s", (heard, spoken, left) => expect(quickAnswer(heard, spoken)).toBe(left));
});

async function talking(o: { body?: string; throughPage?: boolean; cloudListening?: boolean } = {}) {
  vi.useFakeTimers();
  let cb!: ListenCallbacks;
  let done = () => {};
  const speaker = { throughPage: o.throughPage, speak: vi.fn((_text: string) => new Promise<void>((resolve) => { done = resolve; })), cancel: vi.fn(() => done()) };
  const send = vi.fn(async (_text: string) => {});
  const call = new VoiceCall({ agentId: "ghost", channelId: "dm", cloudListening: !!o.cloudListening, speaker, send, update: () => {}, listener: (callbacks) => { cb = callbacks; return { start: async () => {}, stop: () => {} }; } });
  await call.start();
  cb.final("Hi"); await vi.advanceTimersByTimeAsync(0);
  call.event({ type: "message", message: { id: "r", channelId: "dm", threadId: null, author: { kind: "agent", id: "ghost" }, body: o.body ?? GREETING, parts: [], hop: 1, createdAt: new Date().toISOString() } } as ClientEvent);
  speaker.cancel.mockClear(); send.mockClear();
  const finish = async () => { done(); await vi.advanceTimersByTimeAsync(0); };
  return { call, cb, speaker, send, finish };
}

describe("a call hearing itself", () => {
  it("sends nothing and keeps talking when its own greeting is heard back", async () => {
    const { call, cb, speaker, send, finish } = await talking();
    cb.activity(true);
    expect(call.state.talking).toBe(false);
    cb.partial("Hey God");
    await vi.advanceTimersByTimeAsync(2000);
    cb.final("Hey, God. Good.");
    expect(send).not.toHaveBeenCalled();
    expect(speaker.cancel).not.toHaveBeenCalled();
    expect(speaker.speak.mock.calls.map((c) => c[0])).toEqual([GREETING]);
    expect(call.state).toMatchObject({ speaking: true, talking: false, userCaption: "Hi" });
    await finish();
    expect(call.state.phase).toBe("listening");
    call.stop();
  });
  it("lets the person interrupt the computer's voice, sending only their words", async () => {
    const { call, cb, speaker, send } = await talking();
    cb.activity(true);
    cb.partial("good to hear from you actually tell me about Friday");
    expect(speaker.cancel).toHaveBeenCalled();
    expect(call.state.userCaption).toBe("actually tell me about Friday");
    cb.final("good to hear from you actually tell me about Friday");
    expect(send).toHaveBeenCalledExactlyOnceWith("actually tell me about Friday");
    call.stop();
  });
  it("hears an interruption late in a long answer, with its own words on both sides", async () => {
    const body = "You have three things today. The first is a call with Sam at ten. Then lunch with the design team, and a review of the beta feedback at four.";
    const { call, cb, speaker, send } = await talking({ body });
    cb.partial("You have three things today. The first is a call with Samaten.");
    expect(speaker.cancel).not.toHaveBeenCalled();
    cb.partial("You have three things today. The first is a call with Samaten. Actually, tell me about");
    expect(speaker.cancel).toHaveBeenCalled();
    cb.final("You have 3 things today. The 1st is a call with Samaten. Actually, tell me about Friday instead. And a review of the beta feedback at four.");
    // a misheard word right before theirs can stay on: cutting it could cut a real "No."
    expect(send).toHaveBeenCalledExactlyOnceWith("Samaten. Actually, tell me about Friday instead.");
    call.stop();
  });
  it("isn't fooled by a few of its words misheard here and there", async () => {
    const { call, cb, speaker, send } = await talking({ body: "I moved the meeting to Friday at ten and told Priya about the new room." });
    cb.partial("I moved the meeting too Friday at tan and told Maria about the noon room");
    cb.final("I moved the meeting too Friday at tan and told Maria about the noon room");
    expect(speaker.cancel).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    call.stop();
  });
  it("stops at 'stop' said over the computer's voice", async () => {
    const { call, cb, speaker, send } = await talking();
    cb.activity(true); cb.partial("Stop"); cb.final("Stop.");
    expect(speaker.cancel).toHaveBeenCalled();
    expect(call.state).toMatchObject({ speaking: false, waiting: false });
    expect(send).not.toHaveBeenCalled();
    call.stop();
  });
  it("takes a one-word answer just after it stops, even a word it said", async () => {
    const { call, cb, send, finish } = await talking({ body: "Monday or Tuesday?" });
    await finish();
    await vi.advanceTimersByTimeAsync(ECHO_TAIL_MS);
    cb.activity(true); cb.partial("Tuesday"); cb.final("Tuesday");
    expect(send).toHaveBeenCalledExactlyOnceWith("Tuesday");
    call.stop();
  });
  it("doesn't cut its own computer voice off with cloud listening", async () => {
    const { call, cb, speaker, send } = await talking({ cloudListening: true });
    cb.activity(true); cb.activity(false); cb.partial("Transcribing…"); cb.partial(""); cb.final("Hey God good to hear from you");
    expect(speaker.cancel).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    call.stop();
  });
  it("still cuts a cloud voice on sound alone, without sending its words", async () => {
    const { call, cb, speaker, send } = await talking({ cloudListening: true, throughPage: true });
    cb.activity(true);
    expect(speaker.cancel).toHaveBeenCalled();
    cb.final("Hey, God. Good.");
    expect(send).not.toHaveBeenCalled();
    expect(call.state.talking).toBe(false);
    call.stop();
  });
  it("drops an echo whose words arrive after the speech ended", async () => {
    const { call, cb, send, finish } = await talking();
    cb.activity(true); cb.partial("Hey God");
    await finish();
    await vi.advanceTimersByTimeAsync(3000);
    cb.final("Hey God good to hear from you");
    expect(send).not.toHaveBeenCalled();
    call.stop();
  });
  it("takes a yes said the moment it stops, with its own words in front or without", async () => {
    for (const heard of ["Should I send it? Yes.", "Yes."]) {
      const { call, cb, send, finish } = await talking({ body: "I wrote the email to Sam. Should I send it?" });
      cb.activity(true); cb.partial("Should I send it");
      await finish();
      cb.final(heard);
      expect(send).toHaveBeenCalledExactlyOnceWith("Yes.");
      call.stop();
    }
  });
  it("never answers its own question with its own misheard words", async () => {
    for (const throughPage of [false, true]) {
      const { call, cb, send, finish } = await talking({ body: "All set. Should I go ahead?", throughPage });
      cb.partial("Should I go");
      await finish();
      cb.final("Go ahead.");
      cb.final("should I go a head");
      expect(send).not.toHaveBeenCalled();
      call.stop();
    }
  });
  it("a voice picked while it talks is heard at once: the sentence starts over in it, and still isn't taken for the person", async () => {
    const { call, cb, speaker, send, finish } = await talking();
    call.voiceChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect(speaker.speak.mock.calls.map((c) => c[0])).toEqual([GREETING, GREETING]);
    expect(call.state.speaking).toBe(true);
    cb.final("Hey Mia good to hey Mia good to hear from you what's on your mind");
    expect(send).not.toHaveBeenCalled();
    await finish();
    expect(call.state.speaking).toBe(false);
    call.voiceChanged();
    expect(speaker.speak).toHaveBeenLastCalledWith(NEW_VOICE, expect.any(Function));
    call.stop();
  });
  it("doesn't take a voice sample played in the app for the person", async () => {
    const { call, cb, send, finish } = await talking();
    await finish();
    await vi.advanceTimersByTimeAsync(5000);
    const over = call.sample("Hi, I'm Harry. It's lovely to hear from you!");
    cb.activity(true); cb.partial("Hi I'm Harry it's lovely");
    over(); over();
    cb.final("Hi, I'm Harry. It's lovely to hear from you.");
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    cb.final("That one's nice");
    expect(send).toHaveBeenCalledExactlyOnceWith("That one's nice");
    call.stop();
  });
  it("isn't left 'hearing' by its own voice when it finishes", async () => {
    const { call, cb, finish } = await talking();
    await finish();
    cb.activity(true); // the tail of its voice
    expect(call.state.talking).toBe(false);
    call.stop();
  });
  // the microphone's level while someone makes a sound, and while nobody does
  const sound = async (cb: ListenCallbacks, ms: number, level = 0.5) => { for (let t = 0; t < ms; t += 20) { cb.level(level); await vi.advanceTimersByTimeAsync(20); } };
  const ANSWERS: [string, string][] = [
    ["You mean podcasts about computer science and AI, rather than finance?", "Yeah, podcasts about computer science and AI."],
    ["You mean podcasts about computer science and AI, rather than finance?", "Computer science and AI."],
    ["Yeah, I'm listening. What did you want me to focus on?", "I want you to focus on computer science."],
    ["Do you want the short version or the long version?", "The short version."],
    ["Do you want the short version or the long version?", "Long version please."],
    ["Should I book it for Friday at ten?", "Yeah book it for Friday at ten."],
    ["Should I book it for Friday at ten?", "Book it for Friday at ten and tell Sam."],
    ["Do you want the short version or the long version?", "The long version, but make it funny."],
  ];
  it("takes an answer in its own words, begun over the end of the question", async () => {
    for (const [body, said] of ANSWERS) {
      const { call, cb, send, finish } = await talking({ body, throughPage: true });
      await sound(cb, 400, 0);
      cb.activity(true);
      await sound(cb, 300);
      await finish();
      await sound(cb, 900);
      cb.partial(said);
      expect(call.state.userCaption).toBe(said);
      await sound(cb, 560, 0);
      cb.final(said);
      await vi.advanceTimersByTimeAsync(3000);
      expect(send).toHaveBeenCalledExactlyOnceWith(said);
      call.stop();
    }
  });
  it("takes one begun right after it stopped, whichever voice it has", async () => {
    for (const throughPage of [true, false]) for (const [body, said] of ANSWERS) {
      const { call, cb, send, finish } = await talking({ body, throughPage });
      await sound(cb, 400, throughPage ? 0 : 0.5);
      await finish();
      await sound(cb, 200, 0);
      await sound(cb, 120);
      cb.activity(true);
      await sound(cb, 900);
      cb.partial(said);
      await sound(cb, 560, 0);
      cb.final(said);
      await vi.advanceTimersByTimeAsync(3000);
      expect(send).toHaveBeenCalledExactlyOnceWith(said);
      call.stop();
    }
  });
  it("still leaves its own voice out when that's all there was, and its last words in front of an answer", async () => {
    const first = await talking({ body: "Do you want the short version or the long version?", throughPage: true });
    first.cb.activity(true);
    await sound(first.cb, 400);
    await first.finish();
    await sound(first.cb, 200); // the room's echo
    await sound(first.cb, 560, 0);
    first.cb.final("The short version or the long version.");
    expect(first.send).not.toHaveBeenCalled();
    first.call.stop();
    const second = await talking({ body: "I wrote the email to Sam. Should I send it?", throughPage: true });
    await sound(second.cb, 400);
    second.cb.activity(true);
    await second.finish();
    await sound(second.cb, 900);
    second.cb.final("Should I send it? Send it to Sam.");
    await vi.advanceTimersByTimeAsync(3000);
    expect(second.send).toHaveBeenCalledExactlyOnceWith("Send it to Sam.");
    second.call.stop();
  });
});
