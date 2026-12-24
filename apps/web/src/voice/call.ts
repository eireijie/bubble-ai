import type { ClientEvent, Message } from "@bubble-ai/core";
import type { ListenCallbacks, VoiceListener, VoiceSpeaker } from "./providers.ts";
import { activityPhrase } from "../components/agentActivity.ts";
import { dropJobs, endJobs, helperJob, startJob, type CallJob } from "./jobs.ts";
import { isAcknowledgement, isNoise, isStopCommand, plainWords, quickAnswer, spokenReply, spokenSentences, withoutEcho } from "./text.ts";

const FILLER = "On it…";
/** A tool that runs longer than this is said out loud. */
const TOOL_AFTER_MS = 3000;
/** Only so much of one reply is read aloud; all of it is in the chat. */
const SPOKEN_LIMIT = 600;
/** Words that begin this soon after it stops talking can still be its own voice. */
export const ECHO_TAIL_MS = 400;
const DETAILS_IN_CHAT = "I've put the details in our chat.";
/** Said in a voice just picked, when it wasn't talking. */
export const NEW_VOICE = "Hi, this is how I sound now.";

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
}
export const INITIAL_CALL: CallState = { ready: false, muted: false, speaking: false, talking: false, waiting: false, needsMic: false, startedAt: null, micLevel: 0, speechLevel: 0, userCaption: "", agentCaption: "", error: "", longWork: false, activity: "", phase: "connecting", jobs: [] };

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
  /** what is waiting to be said; `reply` is the answer itself, not an aside like "On it…" */
  private queue: { text: string; reply: boolean }[] = [];
  private playing: { reply: boolean } | null = null;
  /** its voice was changed while it was talking: what is being said starts over in the new one */
  private again = false;
  /** samples playing elsewhere in the app, which the microphone hears too */
  private samples = 0;
  /** everything said lately, so the call knows its own voice when the microphone picks it up */
  private spoken = "";
  private spokenAt = 0;
  /** what is being heard until its final: did it begin over the agent's own speech, and has it words yet */
  private utterance: { over: boolean; words: boolean } | null = null;
  /** this turn's sentences already said or waiting to be */
  private said = new Set<string>();
  private saidLength = 0;
  private replyCaption = "";
  private filler?: ReturnType<typeof setTimeout>;
  private long?: ReturnType<typeof setTimeout>;
  private micHint?: ReturnType<typeof setTimeout>;
  private tool?: ReturnType<typeof setTimeout>;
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
  constructor(private options: {
    agentId: string; channelId: string; cloudListening: boolean;
    /** sound over the agent's speech is the person talking: stop at once, before there are words */
    cutOnVoice?: boolean;
    listener(callbacks: ListenCallbacks): VoiceListener;
    speaker: VoiceSpeaker;
    send(text: string): Promise<unknown>;
    update(state: CallState): void;
    messages?(): Message[];
    /** the replies in a thread under one of this chat's messages */
    thread?(rootId: string): Message[];
    refresh?(threads: string[]): Promise<void>;
    /** stop what the agent is doing for the person in this chat, including in these messages' threads */
    stopWork?(messageIds: string[]): Promise<unknown>;
    /** these words answered the question on screen, so they aren't sent as a message */
    answer?(text: string): boolean;
  }) {
    this.markSeen(this.conversation().at(-1));
    this.listener = options.listener({
      level: (micLevel) => this.update({ micLevel }),
      activity: (talking) => {
        if (this.stopped || this.state.muted || !this.state.ready) return;
        if (!talking) return this.update({ talking });
        // sound that never became words says nothing about what comes next
        if (!this.utterance?.words) this.utterance = null;
        const { over } = this.hearing();
        const cuts = options.cloudListening || options.cutOnVoice;
        // over its own speech, sound alone is the person only where echo cancellation takes the agent's voice out
        if (over && !(cuts && options.speaker.throughPage && this.state.speaking)) return;
        this.update({ talking });
        if (cuts) this.interrupt();
      },
      partial: (text) => {
        if (this.stopped || this.state.muted || !this.state.ready) return;
        let mine = text;
        if (text) {
          const heard = this.hearing();
          heard.words = true;
          mine = this.personal(text, heard.over);
          if (!mine || isNoise(mine)) return;
          this.interrupt();
        }
        this.update({ userCaption: mine, talking: !!mine });
      },
      final: (text) => {
        if (this.stopped || this.state.muted || !this.state.ready) return;
        const { over } = this.hearing();
        this.utterance = null;
        const mine = this.personal(text, over, true);
        if (mine && !isNoise(mine)) void this.turn(mine);
        else if (over) this.update({ talking: false });
      },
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
    this.state = { ...next, phase: callPhase(next) };
    this.options.update(this.state);
  }
  private hearing() {
    return this.utterance ??= { over: this.state.speaking || this.samples > 0 || Date.now() - this.spokenAt < ECHO_TAIL_MS, words: false };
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
    // a stray word or two is its own voice misheard; several in a row are the person. Words still being
    // worked out ("partial") change as they settle, so those need one more
    const clear = withoutEcho(text, this.spoken, covered || final ? 3 : 4);
    // short ones count once it has finished and they answered straight away
    return clear || (final && !this.state.speaking && !this.samples ? quickAnswer(text, this.spoken) : "");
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
    if (muted) { this.capture++; clearTimeout(this.micHint); this.listener.stop(); } else await this.start();
  }
  interrupt() {
    if (this.playing) this.spokenAt = Date.now();
    this.speech++;
    this.queue = [];
    this.playing = null;
    this.options.speaker.cancel();
    this.update({ speaking: false, speechLevel: 0 });
  }
  private saying(text: string) { this.spoken = `${this.spoken} ${text}`.slice(-1500); }
  /** Its voice was changed: heard at once. */
  voiceChanged() {
    if (!this.playing) return this.enqueue(NEW_VOICE);
    this.again = true;
    this.options.speaker.cancel();
  }
  /** A voice sample is playing in the app: the call hears it and mustn't take it for the person. Returns what to do when it ends. */
  sample(text: string): () => void {
    this.saying(text);
    this.samples++;
    let over = false;
    return () => { if (over) return; over = true; this.samples--; this.spokenAt = Date.now(); };
  }
  /** Say this after whatever is being said. */
  private enqueue(text: string, reply = false) {
    if (this.stopped || !text || !this.state.ready) return;
    this.queue.push({ text, reply });
    if (this.playing) this.options.speaker.prepare?.(text);
    else void this.drain();
  }
  /** Say this now, over whatever is being said. */
  private say(text: string) {
    this.interrupt();
    this.enqueue(text);
  }
  private async drain() {
    const speech = this.speech;
    while (speech === this.speech && !this.stopped) {
      const next = this.queue.shift();
      if (!next) break;
      this.playing = next;
      if (next.reply) this.replyCaption = `${this.replyCaption} ${next.text}`.trim();
      this.update({ speaking: true, agentCaption: next.reply ? this.replyCaption : next.text });
      do {
        this.again = false;
        this.saying(next.text);
        try { await this.options.speaker.speak(next.text, (speechLevel) => { if (speech === this.speech) this.update({ speechLevel }); }); }
        catch (e) { if (speech === this.speech) this.update({ error: (e as Error).message }); }
      } while (this.again && speech === this.speech && !this.stopped);
    }
    if (speech !== this.speech) return;
    this.playing = null;
    this.spokenAt = Date.now();
    const written = this.pending && !this.replyCaption && this.streamed ? spokenReply(this.streamed) : "";
    // "talking" from hearing itself mustn't hold back what is said next
    const own = this.utterance?.over !== false;
    this.update({ speaking: false, speechLevel: 0, ...(own ? { talking: false } : {}), ...(written ? { agentCaption: written } : {}) });
  }
  /** Queue whichever of these sentences haven't been said, as one piece. */
  private sayNew(sentences: string[], done: boolean) {
    const fresh: string[] = [], keys: string[] = [];
    let length = this.saidLength;
    for (const sentence of sentences) {
      const key = plainWords(sentence).join(" ");
      if (!key || this.said.has(key) || keys.includes(key)) continue;
      if (length && length + sentence.length > SPOKEN_LIMIT) break;
      length += sentence.length;
      fresh.push(sentence);
      keys.push(key);
    }
    const text = fresh.join(" ");
    // "Sure." alone waits for the sentence after it, so speech doesn't stutter
    if (!text || (!done && text.length < 8)) return;
    keys.forEach((k) => this.said.add(k));
    this.saidLength = length;
    this.enqueue(text, true);
  }
  /** The finished reply: say the part that wasn't said while it streamed. */
  private sayReply(body: string) {
    const sentences = spokenSentences(body, true);
    // "On it…" or "this needs a little longer" gives way to the answer
    if (this.playing && !this.playing.reply && !this.queue.some((q) => q.reply)) this.interrupt();
    if (sentences.length) this.sayNew(sentences, true);
    else if (!this.said.size) this.enqueue(DETAILS_IN_CHAT, true);
  }
  private clearTimers() { clearTimeout(this.filler); clearTimeout(this.long); clearTimeout(this.tool); }
  private timers() {
    clearTimeout(this.filler); clearTimeout(this.long);
    this.filler = setTimeout(() => { if (this.pending && !this.said.size && !this.state.talking && !this.state.speaking) this.enqueue(FILLER); }, 2500);
    this.long = setTimeout(() => {
      if (!this.pending) return;
      this.update({ longWork: true });
      const text = "This needs a little longer. I'll ping you when it's ready. You can hang up; I'll keep working.";
      if (this.state.talking) this.update({ agentCaption: text });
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
    this.said.clear(); this.saidLength = 0; this.replyCaption = "";
    this.narrated.clear(); clearTimeout(this.tool);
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
   * Typed instead of said: the same as saying it, muted or not. When it can't hear you, typing turns
   * the call into one with your voice off. False when there's no call to put it in.
   */
  typed(text: string): boolean {
    if (this.stopped || !text.trim() || (!this.state.ready && !this.state.needsMic)) return false;
    if (!this.state.ready) {
      this.capture++;
      clearTimeout(this.micHint);
      this.listener.stop();
      this.update({ ready: true, muted: true, needsMic: false, error: "", micLevel: 0, startedAt: this.state.startedAt ?? Date.now() });
    }
    void this.turn(text);
    return true;
  }
  /** You answered what it asked (out loud, or with a button): it goes on from there, and its reply is part of the call. */
  answered(text = "") {
    if (this.stopped || !this.state.ready) return;
    this.interrupt();
    this.pending = Math.max(1, this.pending);
    this.newReply();
    this.update({ userCaption: text, agentCaption: "", activity: "", talking: false, waiting: true, longWork: false, error: "" });
    this.timers();
  }
  /** Stop what it's doing; the call goes on. */
  stopWorking() { void this.halt(""); }
  private async turn(text: string) {
    text = text.trim();
    if (!text) return;
    if (isStopCommand(text)) return this.halt(text);
    if (this.options.answer?.(text)) return this.answered(text);
    // Talking over an agent that is still working replaces what it was asked: it is stopped and asked
    // again. (No AI app here can take new words into a run that has started.)
    const replaces = !!this.options.stopWork && this.pending > 0;
    this.interrupt();
    if (replaces && isAcknowledgement(text)) { this.update({ userCaption: text, talking: false }); return; }
    if (replaces) this.drop();
    this.pending++;
    this.newReply();
    this.update({ userCaption: text, agentCaption: "", activity: "", talking: false, waiting: true, longWork: false, error: "" });
    this.timers();
    const turn = this.options.stopWork ? this.inOrder() : null;
    this.sending.push(text);
    try {
      if (turn?.before) await turn.before;
      // the old work goes on if it couldn't be stopped, so its answer is still to come
      if (replaces && !(await this.stopWork())) this.pending++;
      const posted = (await this.options.send(text)) as { id?: unknown } | null | undefined;
      if (typeof posted?.id === "string") this.roots.add(posted.id);
    } catch (e) {
      this.pending = Math.max(0, this.pending - 1);
      if (!this.pending) this.clearTimers();
      this.update({ error: `Couldn't send your voice message: ${(e as Error).message}`, waiting: this.pending > 0 });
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
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const pending = this.pending;
    this.pending = Math.max(0, pending - replies.length);
    const lastAgent = messages.map((m) => m.author.kind === "agent" && m.author.id === this.options.agentId).lastIndexOf(true);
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
      else this.sayReply(newest.body);
    }
  }
  event(e: ClientEvent) {
    if (this.stopped || !this.state.ready) return;
    if (e.type === "message" && e.message.channelId === this.options.channelId) {
      this.claim(e.message);
      if (!e.message.threadId) this.markSeen(e.message);
    }
    if (!this.pending) return;
    if (e.type === "run_event" && e.agentId === this.options.agentId && e.channelId === this.options.channelId && this.ours(e.threadId, e.threadPath)) {
      // while work is being stopped, whatever still arrives is from it
      if (this.stopping || this.dropped.has(e.runId)) return;
      this.runs.add(e.runId);
      const ev = e.event;
      if (ev.type === "tool_call") {
        // what it wrote before reaching for the tool is finished
        if (!this.state.talking) this.sayNew(spokenSentences(this.streamed, true), true);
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
        // sentence by sentence as they finish, instead of waiting for the full reply
        if (!this.state.talking) this.sayNew(spokenSentences(this.streamed, false), false);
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
    if (this.state.talking) this.update({ agentCaption: spokenReply(m.body) || DETAILS_IN_CHAT }); else this.sayReply(m.body);
  }
  disconnect() {
    this.capture++; this.clearTimers(); clearTimeout(this.micHint);
    this.listener.stop(); this.interrupt();
    this.update({ ready: false, needsMic: false, error: "Connection lost. Your agent can keep working. Reconnect to resume the call." });
  }
  stop() {
    this.stopped = true; this.capture++;
    this.clearTimers(); clearTimeout(this.micHint);
    this.speech++; this.queue = [];
    this.listener.stop(); this.options.speaker.cancel();
  }
}
