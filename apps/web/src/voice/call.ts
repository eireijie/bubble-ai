import type { ClientEvent, Message } from "@bubble-ai/core";
import type { ListenCallbacks, VoiceListener, VoiceSpeaker } from "./providers.ts";
import { activityPhrase } from "../components/agentActivity.ts";
import { dropJobs, endJobs, helperJob, startJob, type CallJob } from "./jobs.ts";
import { announces } from "./opening.ts";
import type { Whole } from "./native.ts";
import { SOUND_BLOCKED } from "./output.ts";
import { answerAfter, endsSurely, firstSentence, isAcknowledgement, isNoise, isScrap, isStopCommand, plainWords, quickAnswer, speechDeadline, spokenAnswer, spokenReply, spokenSentences, unfinished, withoutEcho } from "./text.ts";

/** Fits a question and small talk as well as a job. */
const FILLER = "One sec…";
/** The end of a sentence the agent has stopped writing after is said once nothing more has come for this long. */
const SENTENCE_MS = 200;
/** What it says it's about to do is left out after something fitting was said for it, unless it stays this quiet. */
const STILL_QUIET_MS = 2500;
const ENDED = /\p{L}[.!?…]+["')\]”’]*\s*$/u;
/** A tool that runs longer than this is said out loud. */
const TOOL_AFTER_MS = 3000;
/** Only so much of one reply is read aloud; all of it is in the chat. */
const SPOKEN_LIMIT = 600;
/** Words that begin this soon after it stops talking can still be its own voice. */
export const ECHO_TAIL_MS = 400;
/** The microphone's level (0 to 1) from which someone is making a sound, and the gap that makes the next one a new sound. */
export const SOUND = 0.126, GAP_MS = 150;
/** A sound that begins this long after its last word isn't an echo of it, and nor is one still going on this much later. */
const BEGINS_MS = 80, GOES_ON_MS = 500;
/** How long the rest of a thought is waited for after a pause in the middle of it, and once it has begun again. */
export const REST_MS = 1400;
const REST_BEGUN_MS = 6000;
/**
 * The agent is at work on it already (startEarly), and takes longer than this to say its first word. So
 * waiting this much longer for more words costs nothing, and cuts fewer people off.
 */
export const SURE_MS = 380;
const EARLY_WAIT_MS = 300;
/**
 * How finished it has to sound (tone/tone.ts), and how much longer is waited when it didn't. Of real
 * people in the middle of something, nine in ten sound it beyond doubt; of those who were done, one in
 * a hundred. In between it's a guess, so that costs less.
 */
const FINISHED = 0.5, IN_THE_MIDDLE = 0.1;
export const UNFINISHED_MS = 1500, UNSURE_MS = 700;
/** The answer to that comes within this, or the words go without it. */
export const TONE_MS = 350;
/** Sound that hasn't become words by now isn't someone talking to it. */
export const WORDS_MS = 1200;
/** After a sound ends, its words can take this long to come. */
const SETTLE_MS = 900;
/** The agent goes on talking until this many words have been heard, or a plain "stop". */
const CUTS_IN = 3;
export { speechDeadline };
const DETAILS_IN_CHAT = "I've put the details in our chat.";
/** Said in a voice just picked, when it wasn't talking. */
export const NEW_VOICE = "Hi, this is how I sound now.";
/** A question it reads out has to have gone on this long before a "yes" is for it (READ_MS in live.ts is the same for the card). */
const ASKED_MS = 1200;
/** The status on an agent's word that something it took on by itself is over (hub own-work.ts). */
export const OWN_REPORTS = ["Finished on its own", "Couldn't finish on its own"];
/** Such a word waits until neither of you has said anything for this long. */
export const REPORT_PAUSE_MS = 1000;
const isOwnReport = (m: Message) => m.parts.some((p) => p.type === "status" && OWN_REPORTS.includes(p.text));
/** The question this message asks, waiting for a yes, by its id; null for any other message. */
export const questionIn = (m: Message): string | null => { const card = m.parts.find((p) => p.type === "approval"); return card?.type === "approval" ? card.approvalId : null; };
/** A yes or no was too soft to act on, and nobody can see its question ask again. Without "yes" or "no", which would then be taken for its own voice. */
export const AGAIN = "Sorry, I didn't catch that. Can you say it again?";

/** What the call is doing right now, for the screen to show. One value, never a combination. */
export type CallPhase = "connecting" | "muted" | "listening" | "hearing" | "thinking" | "working" | "speaking" | "error";
export function callPhase(s: Pick<CallState, "ready" | "muted" | "speaking" | "talking" | "waiting" | "error" | "needsMic" | "activity">): CallPhase {
  if (s.error || s.needsMic) return "error";
  if (!s.ready) return s.muted ? "muted" : "connecting";
  if (s.muted) return "muted";
  if (s.speaking) return "speaking";
  if (s.talking) return "hearing";
  if (s.waiting) return s.activity ? "working" : "thinking";
  return "listening";
}

/** "Reading main.ts", "Searching the web": a short line for the tool the agent just started. */
export function toolLine(name: string, input?: unknown): string {
  const now = activityPhrase(name);
  const text = now.charAt(0).toUpperCase() + now.slice(1);
  const i = (input ?? {}) as Record<string, unknown>;
  const path = typeof i.file_path === "string" ? i.file_path : typeof i.path === "string" ? i.path : "";
  const file = path.split(/[\\/]/).filter(Boolean).at(-1);
  if (file && /^(reading|editing) files$/.test(now)) return `${now.startsWith("r") ? "Reading" : "Editing"} ${file}`.slice(0, 80);
  return text;
}

export interface CallState {
  ready: boolean; muted: boolean; speaking: boolean; talking: boolean; waiting: boolean;
  needsMic: boolean; startedAt: number | null;
  micLevel: number; speechLevel: number; userCaption: string; agentCaption: string; error: string; longWork: boolean;
  /** a short line for the tool the agent is using, empty when it is just thinking */
  activity: string; phase: CallPhase;
  /** what it has got done during this call, oldest first */
  jobs: CallJob[];
  /** a live call dialling again (its voice was changed, the line dropped): not on hold */
  redialing?: boolean;
}
export const INITIAL_CALL: CallState = { ready: false, muted: false, speaking: false, talking: false, waiting: false, needsMic: false, startedAt: null, micLevel: 0, speechLevel: 0, userCaption: "", agentCaption: "", error: "", longWork: false, activity: "", phase: "connecting", jobs: [] };

/** A call that goes on another way, as it stood: microphone off stays off, and what was asked is still answered. */
export interface CallLeft {
  muted: boolean; startedAt: number | null; pending: number; roots: string[];
  /** asked, but not in the chat yet: its message's id, or null when it didn't get there */
  asking: Promise<string | null>[];
}

/** Owns one call. No browser or React dependency, so late callbacks and interruptions are testable. */
export class VoiceCall {
  state = { ...INITIAL_CALL };
  private listener: VoiceListener;
  private stopped = false;
  private pending = 0;
  private capture = 0;
  /** the text the agent has written since its last tool call */
  private streamed = "";
  private streamRun = "";
  private speech = 0;
  /** stops waiting for the piece being said (speakOne) */
  private release?: () => void;
  /**
   * what is waiting to be said; `reply` is the answer itself, not an aside like "One sec…". `asks`: a question
   * it reads out, by its id, or null for the agent's other words (missing: the call's own, which ask nothing)
   */
  /** `shown`: its words are in the caption already. */
  private queue: { text: string; reply: boolean; asks?: string | null; shown?: boolean }[] = [];
  /** The browser lets no sound out until a tap: answers wait in the queue for it (soundOn). */
  private blocked = false;
  /** That tap came while the person was talking: what was kept is said once they're done. */
  private tapped = false;
  private playing: { reply: boolean; asks?: string | null; from: number } | null = null;
  /** its voice was changed while it was talking: what is being said starts over in the new one */
  private again = false;
  /** samples playing elsewhere in the app, which the microphone hears too */
  private samples = 0;
  /** everything said lately, so the call knows its own voice when the microphone picks it up */
  private spoken = "";
  private spokenAt = 0;
  /** what is being heard until its final: did it begin over the agent's own speech, has it words yet, and when did it begin */
  private utterance: { over: boolean; words: boolean; began: number } | null = null;
  /** when the sound going on now began */
  private soundAt = 0;
  /** the same from the microphone's level, moment by moment: when the latest sound began, and when it was last there */
  private loudFrom = 0;
  private loudAt = 0;
  /** the answer, come while someone was talking: said once that turns out to be nothing for the agent */
  private unsaid: Message | null = null;
  /** this turn's first words were said for the agent (opening.ts) */
  private opened = false;
  /** the agent's own "I'll check the folder", kept in case the answer takes a while */
  private kept?: ReturnType<typeof setTimeout>;
  private later?: ReturnType<typeof setTimeout>;
  /** this turn's sentences already said or waiting to be */
  private said = new Set<string>();
  private saidLength = 0;
  private replyCaption = "";
  private filler?: ReturnType<typeof setTimeout>;
  private long?: ReturnType<typeof setTimeout>;
  private micHint?: ReturnType<typeof setTimeout>;
  private tool?: ReturnType<typeof setTimeout>;
  private sentence?: ReturnType<typeof setTimeout>;
  private narrated = new Set<string>();
  private lastNarrated = "";
  private seen = new Set<string>();
  private lastSeen: string | null = null;
  private lastSeenAt = "";
  /** messages this call sent: replies in their threads are this call's too */
  private roots = new Set<string>();
  /** words on their way to the chat, whose message id isn't back yet */
  private sending: string[] = [];
  /** runs working for this call now, and ones that were stopped (their late events are ignored) */
  private runs = new Set<string>();
  private dropped = new Set<string>();
  private chain = Promise.resolve();
  private busy = 0;
  private stopping = 0;
  /** the work was stopped and nothing has been asked since: whatever still shows up is that work's */
  private halted = false;
  /** the start of a thought that stopped at a pause, waiting for the rest, and when that was begun */
  private held = "";
  private heldFrom = 0;
  /** how many pieces that is; NaN when words were taken out of one, so it isn't what was heard */
  private pieces = 0;
  /** tells the listener that what it heard so far is dealt with */
  private forget?: () => void;
  private holding?: ReturnType<typeof setTimeout>;
  /** what it finished on its own, waiting to be said */
  private reports: string[] = [];
  private reportTimer?: ReturnType<typeof setTimeout>;
  /** they've begun to talk again while words are held */
  private goesOn = false;
  constructor(private options: {
    agentId: string; channelId: string; cloudListening: boolean;
    /** sound over the agent's speech is the person talking: stop at once, before there are words */
    cutOnVoice?: boolean;
    listener(callbacks: ListenCallbacks): VoiceListener;
    speaker: VoiceSpeaker;
    send(text: string, early?: string): Promise<unknown>;
    /** something typed that couldn't be sent: true when it was kept for them */
    unsent?(text: string): boolean;
    /** these words, begun then, seem finished: have the agent start on them while that becomes certain. Its name for that, for send() or dropEarly() */
    early?(text: string, began: number): Promise<string | null>;
    dropEarly?(id: string): void;
    /** something fitting to say at once, before the agent has begun (opening.ts); null to say nothing */
    opening?(text: string): string | null;
    update(state: CallState): void;
    messages?(): Message[];
    /** the replies in a thread under one of this chat's messages */
    thread?(rootId: string): Message[];
    refresh?(threads: string[]): Promise<void>;
    /** stop what the agent is doing for the person in this chat, including in these messages' threads */
    stopWork?(messageIds: string[]): Promise<unknown>;
    /**
     * These words, begun then, answered the question on screen, so they aren't sent as a message. "unsure": they
     * would have, but it wasn't clearly the caller who said them (`sure`), so nothing is done with them, and the
     * question asks for them again. "again": nobody can see that, so it's said.
     */
    answer?(text: string, sure: boolean, began: number): boolean | "unsure" | "again";
    /** It says this now: a question that waits for a yes, by its id, or null for the agent's other words. Once more, with when it began (`from`), when all of a question was heard. */
    says?(question: string | null, from?: number): void;
    /** its voice is off: what it says shows as captions, and nothing plays */
    quiet?(): boolean;
    /** you began or stopped speaking */
    speaking?(on: boolean): void;
  }) {
    this.markSeen(this.conversation().at(-1));
    this.listener = options.listener({
      level: (micLevel) => {
        const now = Date.now();
        if (micLevel >= SOUND) { if (now - this.loudAt > GAP_MS) this.loudFrom = now; this.loudAt = now; }
        this.update({ micLevel });
      },
      activity: (talking) => {
        if (this.stopped || this.state.muted || !this.state.ready) return;
        // they may be going on with what they were saying: that's heard well before it's words
        if (this.held && talking) { this.goesOn = true; this.hold(REST_BEGUN_MS); }
        // (the quiet after the words that are held comes too, and is no reason to wait longer)
        else if (this.held && this.goesOn) this.hold(SETTLE_MS);
        if (!talking) { this.update({ talking }); return this.settle(); }
        // sound that never became words says nothing about what comes next
        const before = this.utterance;
        if (!before?.words) this.utterance = null;
        const heard = this.hearing(), { over } = heard;
        // though its words can still come, and were begun then
        if (before && Date.now() - before.began < WORDS_MS) heard.began = before.began;
        const cuts = options.cloudListening || options.cutOnVoice;
        // over its own speech, sound alone is the person only where echo cancellation takes the agent's voice out
        if (over && !(cuts && options.speaker.throughPage && this.state.speaking)) return;
        if (!this.state.talking) this.soundAt = Date.now();
        this.update({ talking });
        // an answer that waits for a tap isn't being said: only what they go on to ask takes its place
        if (cuts && !this.blocked) this.interrupt();
      },
      partial: (text) => {
        if (this.stopped || this.state.muted || !this.state.ready) return;
        let mine = text;
        if (text) {
          const heard = this.wordsCame();
          mine = this.personal(text, heard.over);
          if (!mine || isNoise(mine)) return;
          // it goes on talking until this is clearly someone talking to it
          if (this.state.speaking && plainWords(mine).length < CUTS_IN && !isStopCommand(mine)) return;
          if (!this.blocked) this.interrupt();
          this.dropEarly();
          if (this.held) this.hold(REST_BEGUN_MS);
        }
        this.update({ userCaption: this.held ? `${this.held} ${mine}`.trim() : mine, talking: !!mine });
      },
      final: (text, done, heard, from) => {
        if (this.stopped || this.state.muted || !this.state.ready) return;
        const { over } = this.wordsCame(), began = this.begun(from);
        this.utterance = null;
        const mine = this.personal(text, over, true);
        this.forget = heard?.sent;
        if (mine && !isNoise(mine) && this.meant(mine)) this.words(mine, began, done, mine === text ? this.clean(heard, over) : undefined);
        else {
          if (this.held) this.pieces = NaN; else this.forget?.();
          this.update({ talking: false }); this.catchUp();
        }
      },
      pause: (text, heard) => this.startEarly(text, heard),
      resume: () => this.dropEarly(),
      error: (error) => {
        clearTimeout(this.micHint);
        this.update({ error, needsMic: true, ready: false, talking: false });
      },
    });
  }
  private update(patch: Partial<CallState>) {
    if (this.stopped) return;
    const next = { ...this.state, ...patch };
    if (!next.waiting && next.activity) next.activity = "";
    const spoke = next.talking !== this.state.talking;
    this.state = { ...next, phase: callPhase(next) };
    if (spoke) this.options.speaking?.(next.talking);
    this.options.update(this.state);
    if (this.reports.length) this.tellSoon();
  }
  /** What was heard up to a pause: sent, unless the thought clearly isn't finished. Then the rest is waited for and goes with it. */
  private words(text: string, began: number, done?: Promise<number | null>, heard?: Whole) {
    // a plain "stop" stays one, however it was heard the second time
    const whole = !this.held && isStopCommand(text) ? text : this.together(text, heard), pieces = heard ? this.pieces + 1 : NaN;
    if (this.held) began = this.heldFrom;
    clearTimeout(this.holding);
    this.held = "";
    this.pieces = 0;
    const more = unfinished(whole), begun = this.ahead?.text === whole;
    if ((!more && !begun && !done) || isStopCommand(whole) || (!begun && spokenAnswer(whole))) { this.forget?.(); return void this.turn(whole, began); }
    this.held = whole;
    this.heldFrom = began;
    this.pieces = pieces;
    this.goesOn = false;
    this.update({ userCaption: whole, talking: false });
    this.hold(more ? REST_MS : begun ? SURE_MS : TONE_MS);
    const mine = this.holding;
    void done?.then((finished) => {
      // they've gone on, or it was sent, in the meantime
      if (this.holding !== mine || !this.held || this.goesOn) return;
      if (finished !== null && finished < IN_THE_MIDDLE) this.hold(UNFINISHED_MS);
      else if (finished !== null && finished < FINISHED) { if (!more) this.hold(UNSURE_MS); }
      else if (!more && !begun) this.sendHeld();
    });
  }
  /** All of it heard as one, unless that has some of the agent's own speech in it. */
  private clean(heard: Whole | undefined, over: boolean) { return heard && this.personal(heard.text, over, true) === heard.text ? heard : undefined; }
  /**
   * What waits to be sent and these words. Better than the pieces put together is all of it heard as one,
   * when that covers just these: a scrap after a pause ("comp sci") is easily misheard on its own.
   */
  private together(text: string, heard?: Whole): string {
    const joined = `${this.held} ${text}`.trim();
    if (!heard?.text || heard.parts !== this.pieces) return joined;
    // it lost much of what was said: then the pieces are the better account
    return plainWords(heard.text).length * 2 < plainWords(joined).length ? joined : heard.text;
  }
  /** what the agent has started on, before it's certain that was all */
  private ahead: { text: string; id: Promise<string | null> } | null = null;
  private startEarly(text: string, heard?: Whole) {
    this.dropEarly();
    // while it talks or works, or in the middle of a thought, it isn't clear enough what will be asked
    if (!this.options.early || this.stopped || this.state.muted || !this.state.ready || this.pending || this.state.speaking) return;
    const over = !!this.utterance?.over, mine = this.personal(text, over, true), whole = this.together(mine, mine === text ? this.clean(heard, over) : undefined);
    if (!mine || isNoise(whole) || isStopCommand(mine) || isStopCommand(whole) || unfinished(whole)) return;
    const ahead = { text: whole, id: this.options.early(whole, this.held ? this.heldFrom : this.utterance ? this.begun() : Date.now()).catch(() => null) };
    this.ahead = ahead;
    // this agent can't start early: then there's nothing to be patient for either
    void ahead.id.then((id) => { if (!id && this.ahead === ahead) this.ahead = null; });
  }
  private dropEarly() {
    const ahead = this.ahead;
    this.ahead = null;
    void ahead?.id.then((id) => { if (id) this.options.dropEarly?.(id); });
  }
  private hold(ms: number) {
    clearTimeout(this.holding);
    this.holding = setTimeout(() => this.sendHeld(), ms);
  }
  private sendHeld() { const text = this.held; this.letGo(); if (text && !this.stopped && this.state.ready) void this.turn(text, this.heldFrom); }
  private letGo() { clearTimeout(this.holding); if (this.held) this.forget?.(); this.held = ""; this.pieces = 0; }
  /** Is this for the agent? While it works, a scrap ("you're") isn't; nor, while it talks, is a word on its own or an "okay" that only listens along. */
  private meant(text: string): boolean {
    if (this.held || (!this.state.speaking && !this.pending) || isStopCommand(text) || spokenAnswer(text)) return true;
    return !isScrap(text) && !(this.state.speaking && (isAcknowledgement(text) || plainWords(text).length < 2));
  }
  /** Is someone talking, so it keeps quiet? Not for a sound that never becomes words (only OpenAI's listening gives none until the end). */
  private listening(): boolean {
    return this.state.talking && (this.options.cloudListening || !!this.utterance?.words || Date.now() - this.soundAt < WORDS_MS);
  }
  private settle() {
    clearTimeout(this.later);
    this.later = setTimeout(() => (this.listening() ? this.settle() : this.catchUp()), SETTLE_MS);
  }
  /** Nobody was talking to it after all: what it kept to itself meanwhile is said now. */
  private catchUp() {
    if (this.stopped || !this.state.ready || this.listening()) return;
    clearTimeout(this.later);
    if (this.tapped) this.soundOn();
    const answer = this.unsaid;
    this.unsaid = null;
    if (answer) this.sayReply(answer);
    else if (this.pending && this.streamed) this.sayNew(spokenSentences(this.streamed, false), false);
  }
  private hearing() {
    // an echo can't begin once it has stopped: a sound that does is them, however soon
    const theirs = !this.state.speaking && this.loudFrom > this.spokenAt + BEGINS_MS, now = Date.now();
    return this.utterance ??= {
      over: this.state.speaking || this.samples > 0 || (now - this.spokenAt < ECHO_TAIL_MS && !theirs), words: false,
      // words come a little after the sound of them
      began: now - this.loudAt < WORDS_MS ? this.loudFrom : now,
    };
  }
  /** Its first words are here: they were begun a moment ago, however long there was sound before them (music, a TV). */
  private wordsCame() {
    const heard = this.hearing();
    if (!heard.words) heard.began = Math.max(heard.began, Date.now() - WORDS_MS);
    heard.words = true;
    return heard;
  }
  /** When the person's words in what is being heard began (`from`: as the listener says). Where its own voice came first, that's with the latest sound, and once it had stopped. */
  private begun(from?: number): number {
    const { over, began } = this.hearing();
    return over ? Math.max(from ?? Math.max(began, this.loudFrom), this.state.speaking ? 0 : this.spokenAt) : from ?? began;
  }
  /** The person's words in what was heard: all of it, unless it began over the agent's own speech. */
  private personal(text: string, over: boolean, final = false): string {
    if (!over) return text;
    const mine = withoutEcho(text, this.spoken);
    // "stop" is the person, even when the agent's sentence had the word in it, unless it began with it
    const stop = [text, mine].find(isStopCommand);
    if (stop) {
      const start = plainWords(stop).join(" ");
      return this.spoken.split(/(?<=[.!?…])\s+/).some((s) => plainWords(s).join(" ").startsWith(start)) ? "" : stop;
    }
    const covered = this.options.speaker.throughPage && !this.samples;
    if (covered && mine === text) return mine;
    // They began over its last words and went on after them. Its voice is already taken out of the sound, so
    // these are theirs, even where they use its words: "the short version", "yes, book it for Friday at ten"
    if (covered && !this.state.speaking && this.loudAt > this.spokenAt + GOES_ON_MS) return answerAfter(text, this.spoken);
    // a stray word or two is its own voice misheard; several in a row are the person. Words still being
    // worked out ("partial") change as they settle, so those need one more
    const clear = withoutEcho(text, this.spoken, covered || final ? 3 : 4);
    // short ones count once it has finished and they answered straight away
    return clear || (final && !this.state.speaking && !this.samples ? quickAnswer(text, this.spoken) : "");
  }
  /** Goes on from a call that couldn't (LiveCall), instead of start(). */
  async takeOver(left: CallLeft) {
    this.pending = left.pending;
    left.roots.forEach((id) => this.roots.add(id));
    for (const asking of left.asking) void asking.then((id) => {
      if (id) return void this.roots.add(id);
      this.pending = Math.max(0, this.pending - 1);
      this.update({ waiting: this.pending > 0 });
    });
    this.update({ startedAt: left.startedAt, waiting: this.pending > 0 });
    if (!left.muted) return this.start();
    this.update({ muted: true, ready: true, startedAt: left.startedAt ?? Date.now() });
    this.reconcile();
  }
  async start() {
    if (this.stopped) return;
    if (this.capture) this.listener.stop();
    const capture = ++this.capture;
    this.utterance = null;
    clearTimeout(this.micHint);
    this.update({ error: "", muted: false, ready: false, needsMic: false, talking: false, micLevel: 0 });
    this.micHint = setTimeout(() => { if (capture === this.capture) this.update({ needsMic: true }); }, 4000);
    try {
      if (this.pending) await this.options.refresh?.([...this.roots]);
      if (capture !== this.capture || this.stopped) return;
      await this.listener.start();
      if (capture === this.capture && !this.state.error) {
        this.update({ ready: true, needsMic: false, startedAt: this.state.startedAt ?? Date.now() });
        this.options.speaker.prepare?.(FILLER);
        this.reconcile();
      }
    } catch (e) {
      if (capture === this.capture) this.update({ error: (e as Error).message, needsMic: true, ready: false });
    } finally { if (capture === this.capture) clearTimeout(this.micHint); }
  }
  async mute(muted: boolean) {
    this.update({ muted, talking: false, userCaption: muted ? "" : this.state.userCaption });
    if (muted) { this.letGo(); this.dropEarly(); this.catchUp(); this.capture++; clearTimeout(this.micHint); this.listener.stop(); } else await this.start();
  }
  interrupt() {
    if (this.playing) this.spokenAt = Date.now();
    this.speech++;
    this.queue = [];
    this.blocked = this.tapped = false;
    this.playing = null;
    this.options.speaker.cancel();
    this.release?.();
    this.update({ speaking: false, speechLevel: 0 });
  }
  private saying(text: string) { this.spoken = `${this.spoken} ${text}`.slice(-1500); }
  /** Its voice was changed: heard at once. */
  voiceChanged() {
    if (!this.playing) return this.enqueue(NEW_VOICE);
    this.again = true;
    this.options.speaker.cancel();
    this.release?.();
  }
  /** A voice sample is playing in the app: the call hears it and mustn't take it for the person. Returns what to do when it ends. */
  sample(text: string): () => void {
    this.saying(text);
    this.samples++;
    let over = false;
    return () => { if (over) return; over = true; this.samples--; this.spokenAt = Date.now(); };
  }
  /** Say this after whatever is being said. */
  private enqueue(text: string, reply = false, asks?: string | null) {
    if (this.stopped || !text || !this.state.ready) return;
    this.queue.push({ text, reply, asks });
    if (this.blocked) this.keepForTap();
    else if (this.playing) this.options.speaker.prepare?.(text);
    else void this.drain();
  }
  /** Shows what can't be heard yet. Only the agent's own words are kept: one about what it's doing would be old by the time of the tap. */
  private keepForTap(again = false) {
    const last = this.queue.at(-1);
    this.queue = this.queue.filter((q) => q.reply || q.asks !== undefined);
    let caption = this.queue.length ? "" : last?.text;
    const asked = this.queue.filter((q) => q.asks !== undefined).at(-1);
    // a question that shows can be answered, heard or not: when it's new, or kept once more (`again`). Nothing else
    // opens it again to a "yes", as the person may have talked past it
    const asks = asked && (again || !asked.shown);
    for (const q of this.queue) caption = this.show(q);
    if (asks) this.options.says?.(asked.asks!);
    if (caption) this.update({ agentCaption: caption });
  }
  /** What the caption is with this piece: an answer's pieces add up. */
  private show(piece: { text: string; reply: boolean; shown?: boolean }): string {
    if (piece.reply && !piece.shown) this.replyCaption = `${this.replyCaption} ${piece.text}`.trim();
    piece.shown = true;
    return piece.reply ? this.replyCaption : piece.text;
  }
  /** A tap let the sound through: what was kept is said now. */
  soundOn() {
    if (this.stopped) return;
    if (this.state.error === SOUND_BLOCKED) this.update({ error: "" });
    if (!this.blocked) return;
    this.tapped = this.listening() || !!this.held;
    if (this.tapped) return this.settle();
    this.blocked = false;
    if (!this.playing) void this.drain();
  }
  /** Say this now, over whatever is being said. */
  private say(text: string) {
    this.interrupt();
    this.enqueue(text);
  }
  /** Say one piece. False when it never began, or never said it had ended: it's cut then, and the call goes on. */
  private async speakOne(text: string, speech: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stuck = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), speechDeadline(text)); this.release = () => { clearTimeout(timer); resolve(false); }; });
    try {
      const spoke = this.options.speaker.speak(text, (speechLevel) => {
        if (speech !== this.speech) return;
        // it's heard now, so a tap did let the sound through
        this.update({ speechLevel, ...(speechLevel > 0 && this.state.error === SOUND_BLOCKED ? { error: "" } : {}) });
      });
      const whole = await Promise.race([spoke.then(() => true), stuck]);
      if (!whole && speech === this.speech) this.options.speaker.cancel();
      return whole;
    } finally { clearTimeout(timer); }
  }
  private async drain() {
    const speech = this.speech;
    let aloud = false;
    while (speech === this.speech && !this.stopped) {
      const next = this.queue.shift();
      if (!next) break;
      const caption = this.show(next);
      const from = Date.now();
      let heard = true, blocked = false;
      if (next.asks !== undefined) this.options.says?.(next.asks);
      // its voice is off: the words show and nothing plays, so none of them can be heard back
      if (this.options.quiet?.()) { this.update({ agentCaption: caption }); continue; }
      this.playing = { ...next, from };
      aloud = true;
      this.update({ speaking: true, agentCaption: caption });
      do {
        this.again = blocked = false;
        this.saying(next.text);
        try { heard = await this.speakOne(next.text, speech); }
        catch (e) { heard = false; blocked = (e as Error).message === SOUND_BLOCKED; if (speech === this.speech) this.update({ error: (e as Error).message }); }
      } while (this.again && speech === this.speech && !this.stopped);
      if (blocked && speech === this.speech) { this.blocked = true; this.queue.unshift(next); this.keepForTap(true); break; }
      // to the end: not talked over, nor its voice turned off meanwhile
      if (next.asks && heard && speech === this.speech && !this.stopped && !this.options.quiet?.()) this.options.says?.(next.asks, from);
    }
    if (speech !== this.speech) return;
    this.playing = null;
    if (aloud) this.spokenAt = Date.now();
    const written = this.pending && !this.replyCaption && this.streamed ? spokenReply(this.streamed) : "";
    // "talking" from hearing itself mustn't hold back what is said next
    const own = this.utterance?.over !== false;
    this.update({ speaking: false, speechLevel: 0, ...(own ? { talking: false } : {}), ...(written ? { agentCaption: written } : {}) });
  }
  /** Queue whichever of these sentences haven't been said, as one piece. `asks`: they're a question that waits for a yes (its id), read out in full. */
  private sayNew(sentences: string[], done: boolean, asks: string | null = null) {
    const fresh: string[] = [], keys: string[] = [];
    let length = this.saidLength;
    for (const sentence of sentences) {
      const key = plainWords(sentence).join(" ");
      if (!key || this.said.has(key) || keys.includes(key)) continue;
      if (!asks && length && length + sentence.length > SPOKEN_LIMIT) break;
      length += sentence.length;
      fresh.push(sentence);
      keys.push(key);
    }
    const text = fresh.join(" ");
    // "Sure." alone waits for the sentence after it, so speech doesn't stutter
    if (!text || (!done && text.length < 8)) return;
    keys.forEach((k) => this.said.add(k));
    this.saidLength = length;
    this.enqueue(text, true, asks);
  }
  /** All it has written is that it's going to do it, which was said for it already. */
  private repeats(sentences: string[]): boolean {
    if (!this.opened || this.said.size || !sentences.length || !sentences.every(announces)) return false;
    const quiet = () => { this.kept = setTimeout(() => {
      if (!this.pending || this.said.size) return;
      if (this.listening() || this.state.speaking) return quiet();
      this.sayNew(sentences, true);
    }, STILL_QUIET_MS); };
    clearTimeout(this.kept);
    quiet();
    return true;
  }
  /** The finished reply: say the part that wasn't said while it streamed. */
  private sayReply(m: Message) {
    const sentences = spokenSentences(m.body, true);
    // "One sec…" or "this needs a little longer" gives way to the answer
    if (this.playing && !this.playing.reply && !this.queue.some((q) => q.reply)) this.interrupt();
    if (sentences.length) this.sayNew(sentences, true, questionIn(m));
    else if (!this.said.size) this.enqueue(DETAILS_IN_CHAT, true, null);
  }
  private clearTimers() { clearTimeout(this.filler); clearTimeout(this.long); clearTimeout(this.tool); clearTimeout(this.sentence); clearTimeout(this.kept); }
  /** A word on something it did on its own isn't the answer to this turn: it waits for a quiet moment. */
  private takeReport(m: Message): boolean {
    if (m.author.kind !== "agent" || m.author.id !== this.options.agentId || !isOwnReport(m)) return false;
    if (!this.seen.has(m.id)) {
      this.seen.add(m.id);
      const first = firstSentence(m.body);
      if (first) this.reports.push(first);
      this.tellSoon();
    }
    return true;
  }
  /** Neither of you is talking, nothing is waiting to be said, and no reply is due. */
  private quietMoment() {
    const s = this.state;
    return s.ready && !this.blocked && !this.listening() && !s.speaking && !this.playing && !this.queue.length && !this.pending && !this.held && !this.utterance?.words && !this.samples;
  }
  private tellSoon() {
    if (!this.reports.length || !this.quietMoment()) {
      clearTimeout(this.reportTimer);
      this.reportTimer = undefined;
      return;
    }
    this.reportTimer ??= setTimeout(() => {
      this.reportTimer = undefined;
      if (this.quietMoment()) this.enqueue(this.reports.shift()!, false, null);
      this.tellSoon();
    }, REPORT_PAUSE_MS);
  }
  private timers() {
    clearTimeout(this.filler); clearTimeout(this.long);
    this.filler = setTimeout(() => { // what it is writing will be heard in a moment
      if (this.pending && !this.opened && !this.said.size && !this.streamed.trim() && !this.listening() && !this.state.speaking) this.enqueue(FILLER); }, 2500);
    this.long = setTimeout(() => {
      if (!this.pending) return;
      this.update({ longWork: true });
      const text = "This needs a little longer. I'll ping you when it's ready. You can hang up; I'll keep working.";
      // an answer that waits for a tap stays
      if (this.blocked && this.queue.length) return;
      if (this.state.talking || this.blocked) this.update({ agentCaption: text });
      else if (this.playing?.reply) this.enqueue(text);
      else this.say(text);
    }, 20_000);
  }
  /** Say what a tool is doing if it takes a while, and never the same thing again. */
  private watchTool(line: string) {
    clearTimeout(this.tool);
    this.tool = setTimeout(() => {
      if (!this.pending || this.state.talking || this.narrated.has(line) || line === this.lastNarrated || this.queue.some((q) => q.reply) || this.playing?.reply) return;
      this.narrated.add(line);
      this.lastNarrated = line;
      this.enqueue(`${line}.`);
    }, TOOL_AFTER_MS);
  }
  private newReply() {
    this.streamed = ""; this.streamRun = "";
    this.unsaid = null; this.opened = false; clearTimeout(this.later); clearTimeout(this.kept);
    this.said.clear(); this.saidLength = 0; this.replyCaption = "";
    this.narrated.clear(); clearTimeout(this.tool); clearTimeout(this.sentence);
  }
  /** Forget the work in hand: nothing more from it is shown or said. */
  private drop() {
    this.update({ jobs: dropJobs(this.state.jobs) });
    this.runs.forEach((id) => this.dropped.add(id));
    this.runs.clear();
    this.pending = 0;
    this.clearTimers();
  }
  private async stopWork(): Promise<boolean> {
    this.stopping++;
    try { await this.options.stopWork!([...this.roots]); return true; }
    catch (e) { this.update({ error: `Couldn't stop it: ${(e as Error).message}` }); return false; }
    finally { this.stopping--; }
  }
  /** One thing at a time reaches the hub, so a stop never overtakes the message it is meant to stop. */
  private inOrder() {
    const before = this.busy ? this.chain : null;
    let done!: () => void;
    this.chain = new Promise<void>((resolve) => { done = resolve; });
    this.busy++;
    return { before, done: () => { this.busy--; done(); } };
  }
  /** "Stop", "wait", "never mind": the work stops, and nothing is sent. */
  private async halt(text: string) {
    const working = this.pending;
    this.halted = !!this.options.stopWork;
    this.interrupt();
    this.drop();
    this.newReply();
    this.update({ userCaption: text, agentCaption: "", activity: "", talking: false, waiting: false, longWork: false, error: "" });
    if (!this.options.stopWork) return;
    const turn = this.inOrder();
    try {
      if (turn.before) await turn.before;
      // still working if it couldn't be stopped, so its answer is still to come
      if (!(await this.stopWork()) && working) { this.pending += working; this.update({ waiting: true }); }
    }
    finally { turn.done(); }
  }
  /** Nothing can hear you here (no microphone, or nothing set up to listen): say why. Typing still works. */
  cannotListen(why: string) { this.update({ error: why, needsMic: true, ready: false, talking: false }); }
  /**
   * Typed instead of said, from `began` on: the same as saying it, muted or not. When it can't hear you, typing
   * turns the call into one with your voice off. False when there's no call to put it in.
   */
  typed(text: string, began = Date.now()): boolean {
    if (this.stopped || !text.trim() || (!this.state.ready && !this.state.needsMic)) return false;
    if (!this.state.ready) {
      this.capture++;
      clearTimeout(this.micHint);
      this.listener.stop();
      this.update({ ready: true, muted: true, needsMic: false, error: "", micLevel: 0, startedAt: this.state.startedAt ?? Date.now() });
    }
    void this.turn(text, began, true);
    return true;
  }
  /** You answered what it asked (out loud, or with a button): it goes on from there, and its reply is part of the call. */
  answered(text = "") {
    if (this.stopped || !this.state.ready) return;
    this.interrupt();
    this.halted = false;
    this.pending = Math.max(1, this.pending);
    this.newReply();
    this.update({ userCaption: text, agentCaption: "", activity: "", talking: false, waiting: true, longWork: false, error: "" });
    this.timers();
  }
  /** Stop what it's doing; the call goes on. */
  stopWorking() { void this.halt(""); }
  /** `began`: when they began to say it. `typed`: written, not said, so what can't be sent is worth keeping word for word. */
  private async turn(text: string, began: number, typed = false) {
    text = text.trim();
    if (!text) return;
    const early = this.ahead?.text === text ? this.ahead.id : null;
    if (early) this.ahead = null; else this.dropEarly();
    if (isStopCommand(text)) return this.halt(text);
    // begun before it got to its question, or barely so, a "yes" may be for what it said until then. It goes on to ask for it
    const tooSoon = !typed && !!spokenAnswer(text) && ((!this.blocked && this.queue.some((q) => q.asks)) || (!!this.playing?.asks && began - this.playing.from < ASKED_MS));
    const answered = tooSoon ? "unsure" : this.options.answer?.(text, typed || this.listener.sure?.() !== false, began);
    if (answered === "unsure" || answered === "again") {
      void early?.then((id) => { if (id) this.options.dropEarly?.(id); });
      this.update({ talking: false });
      if (answered === "again") this.enqueue(AGAIN);
      return;
    }
    if (answered) { void early?.then((id) => { if (id) this.options.dropEarly?.(id); }); return this.answered(text); }
    // Talking over an agent that is still working replaces what it was asked: it is stopped and asked
    // again. (No AI app here can take new words into a run that has started.)
    const replaces = !!this.options.stopWork && this.pending > 0;
    const noted = replaces && isAcknowledgement(text);
    // "okay" asks for nothing: an answer that waits for a tap still does
    if (!noted || !this.blocked) this.interrupt();
    if (noted) { this.update({ userCaption: text, talking: false }); return; }
    if (replaces) this.drop();
    this.halted = false;
    this.pending++;
    this.newReply();
    this.update({ userCaption: text, agentCaption: "", activity: "", talking: false, waiting: true, longWork: false, error: "" });
    const first = this.options.opening?.(text);
    if (first) { this.opened = true; this.enqueue(first); }
    this.timers();
    const turn = this.options.stopWork ? this.inOrder() : null;
    this.sending.push(text);
    try {
      if (turn?.before) await turn.before;
      // the old work goes on if it couldn't be stopped, so its answer is still to come
      if (replaces && !(await this.stopWork())) this.pending++;
      // it's here long before this, unless something is slow: then the words don't wait for it
      const id = early && (await Promise.race([early, new Promise<"slow">((r) => setTimeout(() => r("slow"), EARLY_WAIT_MS))]));
      if (id === "slow") void early!.then((late) => { if (late) this.options.dropEarly?.(late); });
      const posted = (await (id && id !== "slow" ? this.options.send(text, id) : this.options.send(text))) as { id?: unknown } | null | undefined;
      if (typeof posted?.id === "string") this.roots.add(posted.id);
    } catch (e) {
      this.pending = Math.max(0, this.pending - 1);
      if (!this.pending) this.clearTimers();
      // a refusal already says why, and what to do instead
      const refused = (e as { status?: number }).status === 403;
      const kept = typed && !!this.options.unsent?.(text);
      const what = `Couldn't send your ${typed ? "message" : "voice message"}${kept ? ", so it's in the chat's message box" : ""}`;
      this.update({ error: refused ? `${(e as Error).message}${kept ? " Your words are in the chat's message box." : ""}` : `${what}: ${(e as Error).message}`, waiting: this.pending > 0 });
    } finally {
      this.sending.splice(this.sending.indexOf(text), 1);
      turn?.done();
    }
  }
  private conversation() {
    return (this.options.messages?.() ?? []).filter((m) => m.channelId === this.options.channelId && !m.threadId);
  }
  /** At the top of the chat, or in a thread under something this call sent. */
  private ours(threadId: string | null | undefined, path: string[] = []) {
    return !threadId || this.roots.has(threadId) || path.some((id) => this.roots.has(id));
  }
  /** Our own message can come back over the socket before the request that sent it has answered. */
  private claim(m: Message) {
    if (m.threadId || m.author.kind !== "user" || m.author.id === "system" || !m.parts.some((p) => p.type === "status" && p.text === "Voice message")) return;
    if (this.sending.some((text) => m.body === text || m.body.endsWith(` ${text}`))) this.roots.add(m.id);
  }
  private markSeen(m: Message | undefined) {
    if (m) { this.lastSeen = m.id; this.lastSeenAt = m.createdAt; }
  }
  private reconcile() {
    const messages = this.conversation();
    const index = messages.findIndex((m) => m.id === this.lastSeen);
    const fresh = index >= 0 ? messages.slice(index + 1) : messages.filter((m) => m.createdAt >= this.lastSeenAt);
    const threaded = [...this.roots].flatMap((root) => (this.options.thread?.(root) ?? []).filter((m) => m.threadId === root));
    const replies = [...fresh, ...threaded]
      .filter((m) => m.author.kind === "agent" && m.author.id === this.options.agentId && !this.seen.has(m.id))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .filter((m) => !this.takeReport(m));
    const pending = this.pending;
    this.pending = Math.max(0, pending - replies.length);
    const lastAgent = messages.map((m) => m.author.kind === "agent" && m.author.id === this.options.agentId && !isOwnReport(m)).lastIndexOf(true);
    const lastPerson = messages.map((m) => m.author.kind === "user" && m.author.id !== "system").lastIndexOf(true);
    if (lastAgent > lastPerson) this.pending = 0;
    replies.forEach((m) => this.seen.add(m.id));
    this.markSeen(messages.at(-1));
    this.update({ waiting: this.pending > 0, longWork: false, ...(this.pending ? {} : { jobs: endJobs(this.state.jobs) }) });
    if (this.pending) this.timers();
    else this.clearTimers();
    const newest = replies.at(-1);
    if (pending && newest) {
      const failed = newest.parts.find((p) => p.type === "status" && p.text.startsWith("Run failed:"));
      if (failed?.type === "status") this.update({ error: failed.text });
      else this.sayReply(newest);
    }
  }
  event(e: ClientEvent) {
    if (this.stopped || !this.state.ready) return;
    if (e.type === "message" && e.message.channelId === this.options.channelId) {
      this.claim(e.message);
      if (!e.message.threadId) this.markSeen(e.message);
      if (this.takeReport(e.message)) return;
    }
    // a run of work that was stopped, first seen only now: its later words aren't the answer to what's asked next
    if (e.type === "run_event" && (this.stopping || (this.halted && !this.pending)) && e.agentId === this.options.agentId && e.channelId === this.options.channelId && this.ours(e.threadId, e.threadPath)) this.dropped.add(e.runId);
    if (!this.pending) return;
    if (e.type === "run_event" && e.agentId === this.options.agentId && e.channelId === this.options.channelId && this.ours(e.threadId, e.threadPath)) {
      if (this.dropped.has(e.runId)) return;
      this.runs.add(e.runId);
      const ev = e.event;
      if (ev.type === "tool_call") {
        // what it wrote before reaching for the tool is finished
        clearTimeout(this.sentence);
        const announced = spokenSentences(this.streamed, true);
        if (!this.listening() && !this.repeats(announced)) this.sayNew(announced, true);
        this.streamed = "";
        const line = toolLine(ev.name, ev.input);
        this.update({ activity: line, jobs: startJob(this.state.jobs, ev.name, ev.input) });
        this.watchTool(line);
      } else if (ev.type === "subagent") { this.update({ jobs: helperJob(this.state.jobs, ev) }); }
      else if (ev.type === "tool_result") { clearTimeout(this.tool); this.update({ activity: "" }); }
      else if (ev.type === "text") {
        clearTimeout(this.tool);
        if (this.streamRun !== e.runId) { this.streamed = ""; this.streamRun = e.runId; }
        this.streamed = (this.streamed + ev.text).slice(0, 40_000);
        // piece by piece (sentences, long clauses) as they finish, instead of waiting for the full reply
        const sentences = spokenSentences(this.streamed, false);
        // it may only be about to do what was said for it already: that shows with the next sentence, or a tool
        if (!this.listening()) { if (!this.repeats(sentences)) this.sayNew(sentences, false); }
        else this.settle();
        clearTimeout(this.sentence);
        if (ENDED.test(this.streamed) && endsSurely(this.streamed)) this.sentence = setTimeout(() => { const all = spokenSentences(this.streamed, true); if (this.pending && !this.listening() && !this.repeats(all)) this.sayNew(all, true); }, SENTENCE_MS);
        if (!this.state.speaking) this.update({ agentCaption: this.replyCaption || spokenReply(this.streamed), activity: "" });
      }
    }
    if (e.type !== "message") return;
    const m = e.message;
    if (m.channelId !== this.options.channelId || !this.ours(m.threadId)) return;
    if (m.author.id === "system") {
      const status = m.parts.find((p) => p.type === "status");
      if (status?.type === "status") {
        this.update({ error: status.text });
        clearTimeout(this.filler);
        if (status.text.startsWith("Not waking")) { this.pending = Math.max(0, this.pending - 1); clearTimeout(this.long); this.update({ waiting: this.pending > 0 }); }
      }
      return;
    }
    if (m.author.kind !== "agent" || m.author.id !== this.options.agentId || this.seen.has(m.id)) return;
    this.seen.add(m.id);
    // an answer that crossed the stop on its way is to something the person has moved on from
    if (this.stopping) return;
    this.pending = Math.max(0, this.pending - 1);
    this.update({ waiting: this.pending > 0, longWork: false });
    if (this.pending) return;
    this.clearTimers();
    this.runs.clear();
    const failed = m.parts.find((p) => p.type === "status" && p.text.startsWith("Run failed:"));
    this.update({ jobs: endJobs(this.state.jobs, !!failed) });
    if (failed?.type === "status") { this.interrupt(); this.update({ error: failed.text }); return; }
    if (!this.listening()) return this.sayReply(m);
    this.update({ agentCaption: spokenReply(m.body) || DETAILS_IN_CHAT });
    this.unsaid = m;
    this.settle();
  }
  disconnect() {
    this.letGo(); this.dropEarly(); clearTimeout(this.later);
    this.capture++; this.clearTimers(); clearTimeout(this.micHint);
    this.listener.stop(); this.interrupt();
    this.update({ ready: false, needsMic: false, error: "Connection lost. Your agent can keep working. Reconnect to resume the call." });
  }
  stop() {
    this.letGo(); this.dropEarly(); clearTimeout(this.later);
    if (this.state.talking) this.options.speaking?.(false);
    this.stopped = true; this.capture++;
    this.clearTimers(); clearTimeout(this.micHint); clearTimeout(this.reportTimer);
    this.speech++; this.queue = [];
    this.listener.stop(); this.options.speaker.cancel(); this.release?.();
  }
}
