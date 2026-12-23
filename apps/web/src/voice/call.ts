import type { ClientEvent, Message } from "@bubble-ai/core";
import type { ListenCallbacks, VoiceListener, VoiceSpeaker } from "./providers.ts";
import { activityPhrase } from "../components/agentActivity.ts";
import { isAcknowledgement, isCorrection, isNoise, isSpeechEcho, isStatusQuestion, isStopCommand, plainWords, spokenReply, spokenSentences } from "./text.ts";
import { BackgroundWork, brief } from "./background.ts";

const FILLER = "On it…";
/** A tool that runs longer than this is said out loud. */
const TOOL_AFTER_MS = 3000;
/** Only so much of one reply is read aloud; all of it is in the chat. */
const SPOKEN_LIMIT = 600;
const DETAILS_IN_CHAT = "I've put the details in our chat.";
/** How long an utterance's cut waits for its final words after the caption is cleared. */
const CUT_HOLD_MS = 1000;
/** After the person stops talking, this long passes before a background update is said, so a pause for breath isn't talked into. */
export const ANNOUNCE_GRACE_MS = 1200;
/** Said when long work moves to the background and the call goes on. */
export const BACKGROUND_LINE = "This is taking a while, so I'll keep at it in the background. Keep talking to me, or hang up; I'll message you when it's done.";

type RunEvent = Extract<ClientEvent, { type: "run_event" }>;
/** One stop of work (see VoiceCall.cancels). */
type Cancel = { from: number };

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
  /** work going on in the background while the call goes on: how many, and what the newest is doing */
  background: number; backgroundLabel: string;
}
export const INITIAL_CALL: CallState = { ready: false, muted: false, speaking: false, talking: false, waiting: false, needsMic: false, startedAt: null, micLevel: 0, speechLevel: 0, userCaption: "", agentCaption: "", error: "", longWork: false, activity: "", phase: "connecting", background: 0, backgroundLabel: "" };

/** Owns one call. No browser or React dependency, so late callbacks and interruptions are testable. */
export class VoiceCall {
  state = { ...INITIAL_CALL };
  private listener: VoiceListener;
  private stopped = false;
  /**
   * The turns whose answers the call waits for, oldest first. Each entry belongs to one turn, so a
   * turn's failed send takes back only its own. (A negative number: work that couldn't be stopped
   * when turn -n replaced it, still to answer.)
   */
  private awaiting: number[] = [];
  /** turns whose message never reached the chat: nothing answers them */
  private unsent = new Set<number>();
  private capture = 0;
  /** the text the agent has written since its last tool call */
  private streamed = "";
  private streamRun = "";
  private speech = 0;
  /**
   * What is waiting to be said. `reply` is the answer itself, not an aside like "On it…"; `news` is
   * an update on background work, which an answer doesn't cut short.
   */
  private queue: { text: string; reply: boolean; news?: boolean }[] = [];
  private playing: { reply: boolean; news?: boolean } | null = null;
  /** everything said lately, so the call knows its own voice when the microphone picks it up */
  private spoken = "";
  private spokenAt = 0;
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
  /**
   * Words on their way to the chat, whose message id isn't back yet, and the turn that sent them.
   * `after` and `known`: the newest time and the messages in the chat when the send went out; its
   * echo is newer than both, so an older message with the same words is never taken for it.
   */
  private sending: { text: string; turn: number; after: string; known: Set<string> }[] = [];
  /** the turn that sent each of this call's messages */
  private rootTurns = new Map<string, number>();
  /** voice turns so far: each request the person makes gets the next number */
  private turns = 0;
  /** runs working for this call now, and ones that were stopped (their late events are ignored) */
  private runs = new Set<string>();
  private dropped = new Set<string>();
  private chain = Promise.resolve();
  private busy = 0;
  private stopping = 0;
  /**
   * The stale-reply fence, kept as plain facts so every order of events gives the same answer.
   * Each stop of work adds a cancellation; `from` is the first turn whose voice message reaches the
   * hub after that stop (the replacing request, or after a "Stop" the next one). The hub gets one
   * thing at a time (inOrder), so every later turn's message is after the stop too, and any of them
   * shows where the cancelled work ends: a cancellation's cutoff is the earliest known message of a
   * turn `from` or later. Until one is known, no agent reply is an answer (the hub posts a cancelled
   * run's last words before it handles the stop, and its stream can still arrive); after, replies
   * older than the cutoff are from the cancelled work. A stop that fails takes its cancellation back
   * out, so the fence is exactly what it would be had that stop never been tried; a stop that works
   * makes the cancellations before it redundant (its cutoff is never earlier), so they are dropped.
   */
  private cancels: Cancel[] = [];
  /** when each turn's voice message was posted on the hub ("" when the hub gave no time: nothing to tell stale replies by) */
  private turnAt = new Map<number, string>();
  /** the newest message time this call has seen at the top of the chat */
  private newest = "";
  /**
   * Agent replies turned away as stale. Each is let back in (readmit) once it no longer is: its
   * stop failed, or the cutoff became known and it is newer.
   */
  private rejected = new Map<string, Message>();
  /** the person's voice cut off speech (or something waiting to be said) during this utterance */
  private cutSpeech = false;
  /**
   * The utterance's caption was cleared (an empty partial) while it held a cut: its final words may
   * still come, a moment later, and use the cut until then. New words, new sound or this time
   * passing mean a new utterance, which never inherits it.
   */
  private cutHeldUntil = 0;
  /**
   * Long work the call no longer waits on (background.ts). The microphone stays open: what the
   * person says meanwhile is asked beside it, and its progress and answer are said when nobody is talking.
   */
  private work = new BackgroundWork();
  /** the thread each run of this call works in, so a run moved to the background knows where its answer lands */
  private runThreads = new Map<string, string | null>();
  /** what a background run has written since its last tool call: its next progress line */
  private workText = new Map<string, string>();
  /** the run for the current request has reached for a tool: it is doing work, not just answering */
  private toolSeen = false;
  /** when the person was last heard */
  private heardAt = 0;
  private announcing?: ReturnType<typeof setTimeout>;
  constructor(private options: {
    agentId: string; channelId: string; cloudListening: boolean;
    /** sound over the agent's speech is the person talking: stop at once, before there are words */
    cutOnVoice?: boolean;
    listener(callbacks: ListenCallbacks): VoiceListener;
    speaker: VoiceSpeaker;
    /** `aside`: asked beside background work, answered in its own thread while that work goes on */
    send(text: string, o?: { aside?: boolean }): Promise<unknown>;
    update(state: CallState): void;
    messages?(): Message[];
    /** the replies in a thread under one of this chat's messages */
    thread?(rootId: string): Message[];
    refresh?(threads: string[]): Promise<void>;
    /** stop what the agent is doing for the person in this chat, including in these messages' threads, except the runs in `keep` */
    stopWork?(messageIds: string[], keep?: string[]): Promise<unknown>;
  }) {
    this.markSeen(this.conversation().at(-1));
    this.listener = options.listener({
      level: (micLevel) => this.update({ micLevel }),
      activity: (talking) => {
        if (this.stopped || this.state.muted || !this.state.ready) return;
        this.heardAt = Date.now();
        if (talking) this.forgetHeldCut();
        this.update({ talking });
        if (talking && (options.cloudListening || options.cutOnVoice)) this.cutByVoice();
        if (!talking) this.announce();
      },
      partial: (text) => {
        if (this.stopped || this.state.muted || !this.state.ready || this.echo(text) || (text && isNoise(text))) return;
        if (text) { this.forgetHeldCut(); this.heardAt = Date.now(); this.cutByVoice(); }
        this.update({ userCaption: text, talking: !!text });
        if (!text) {
          // The Mac's recogniser and OpenAI listening clear the caption just before they hand over the
          // final words, so the cut is the final's to use, if it comes soon and before anything new.
          if (this.cutSpeech && !this.cutHeldUntil) this.cutHeldUntil = Date.now() + CUT_HOLD_MS;
          this.announce();
        }
      },
      final: (text) => {
        if (this.stopped || this.state.muted || !this.state.ready || this.echo(text)) return;
        this.heardAt = Date.now();
        if (isNoise(text)) { this.takeCut(); if (this.state.talking) this.update({ talking: false }); this.announce(); return; }
        void this.turn(text);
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
  private echo(text: string) {
    if (!this.state.speaking && Date.now() - this.spokenAt >= 1500) return false;
    // "stop" is the person, even when the agent's sentence had the word in it, unless it began with it
    if (isStopCommand(text)) {
      const start = plainWords(text).join(" ");
      return this.spoken.split(/(?<=[.!?…])\s+/).some((s) => plainWords(s).join(" ").startsWith(start));
    }
    return isSpeechEcho(text, this.spoken);
  }
  async start() {
    if (this.stopped) return;
    if (this.capture) this.listener.stop();
    const capture = ++this.capture;
    clearTimeout(this.micHint);
    this.update({ error: "", muted: false, ready: false, needsMic: false, talking: false, micLevel: 0 });
    this.micHint = setTimeout(() => { if (capture === this.capture) this.update({ needsMic: true }); }, 4000);
    try {
      if (this.pending || this.work.size) await this.options.refresh?.([...this.roots]);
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
  /**
   * Barge-in: everything stops at once. What is playing is cut, what was waiting to be said is
   * forgotten (it was said "over" by the person, so it isn't said later either), and the speaker
   * drops audio still being made. A drain loop still awaiting the cut piece sees the new `speech`
   * number and ends without touching anything.
   */
  interrupt() {
    if (this.playing) this.spokenAt = Date.now();
    this.speech++;
    this.queue = [];
    this.playing = null;
    this.options.speaker.cancel();
    if (this.state.speaking || this.state.speechLevel) this.update({ speaking: false, speechLevel: 0 });
  }
  /** The person's voice cut in: like interrupt(), and remembered for this utterance, so a "Stop" knows speech was going on. */
  private cutByVoice() {
    if (this.playing || this.queue.length) { this.cutSpeech = true; this.cutHeldUntil = 0; }
    this.interrupt();
  }
  /** A new utterance began: a cut held for the last one's final words is not this one's. */
  private forgetHeldCut() { if (this.cutHeldUntil) { this.cutSpeech = false; this.cutHeldUntil = 0; } }
  /** Whether this utterance cut speech; it is used up either way. */
  private takeCut() {
    const cut = this.cutSpeech && (!this.cutHeldUntil || Date.now() <= this.cutHeldUntil);
    this.cutSpeech = false; this.cutHeldUntil = 0;
    return cut;
  }
  /** Say this after whatever is being said. */
  private enqueue(text: string, reply = false, news = false) {
    if (this.stopped || !text || !this.state.ready) return;
    this.queue.push({ text, reply, news });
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
      this.spoken = `${this.spoken} ${next.text}`.slice(-1500);
      if (next.reply) this.replyCaption = `${this.replyCaption} ${next.text}`.trim();
      this.update({ speaking: true, agentCaption: next.reply ? this.replyCaption : next.text });
      try { await this.options.speaker.speak(next.text, (speechLevel) => { if (speech === this.speech) this.update({ speechLevel }); }); }
      catch (e) { if (speech === this.speech) this.update({ error: (e as Error).message }); }
    }
    if (speech !== this.speech) return;
    this.playing = null;
    this.spokenAt = Date.now();
    const written = this.pending && !this.replyCaption && this.streamed ? spokenReply(this.streamed) : "";
    this.update({ speaking: false, speechLevel: 0, ...(written ? { agentCaption: written } : {}) });
    this.announce();
  }
  /**
   * Say the next background update, if now is a safe moment: the person isn't talking (and has been
   * quiet a moment), and nothing is being said or waiting to be. Otherwise it waits; the end of the
   * speech or of the person's words calls this again. Never cuts anyone off.
   */
  private announce() {
    clearTimeout(this.announcing);
    if (this.stopped || !this.state.ready || !this.work.waiting) return;
    if (this.state.talking || this.playing || this.queue.length) return;
    const wait = this.heardAt + ANNOUNCE_GRACE_MS - Date.now();
    if (wait > 0) { this.announcing = setTimeout(() => this.announce(), wait); return; }
    const next = this.work.next();
    if (next) this.enqueue(next.text, false, true);
  }
  private syncWork() {
    const { count, label } = this.work.summary();
    if (count !== this.state.background || label !== this.state.backgroundLabel) this.update({ background: count, backgroundLabel: label });
  }
  /** What the call can say itself about the background work ("How's it going?"). */
  private statusLine() {
    const tasks = this.work.list();
    const newest = tasks.at(-1);
    if (!newest) return "Nothing's running right now.";
    const many = tasks.length > 1 ? ` I'm on ${tasks.length} things.` : "";
    return `Still working on it.${many}${newest.label ? ` Right now: ${newest.label}.` : ""}`;
  }
  /**
   * Stop waiting on the work in hand: its runs go on in the background and the call is free to talk.
   * Only once its runs are known (they have sent something), so the answer can be told apart.
   */
  private toBackground(): boolean {
    if (!this.pending || !this.runs.size || this.stopping) return false;
    for (const id of this.runs) this.work.add(id, this.runThreads.get(id) ?? null, this.state.activity);
    this.runs.clear();
    this.awaiting = [];
    this.toolSeen = false;
    this.clearTimers();
    // anything more it writes is news about that work, not this call's next reply
    this.newReply();
    this.update({ waiting: false, activity: "", longWork: false });
    this.syncWork();
    return true;
  }
  /** Something a background run did: its progress (held for a safe moment) and what it's doing now. */
  private backgroundEvent(e: RunEvent) {
    const ev = e.event, id = e.runId;
    if (ev.type === "text") { this.workText.set(id, ((this.workText.get(id) ?? "") + ev.text).slice(-4000)); return; }
    if (ev.type !== "tool_call") return;
    // what it wrote before reaching for the tool is a finished thought: its first sentence is the progress line
    const said = spokenSentences(this.workText.get(id) ?? "", true)[0];
    this.workText.delete(id);
    if (said) this.work.progress(id, said);
    this.work.activity(id, toolLine(ev.name, ev.input));
    this.syncWork();
    this.announce();
  }
  /** An answer from background work: it's done, and what it says waits to be said. */
  private finishBackground(m: Message): boolean {
    if (!this.work.size || m.channelId !== this.options.channelId || m.author.kind !== "agent" || m.author.id !== this.options.agentId || this.seen.has(m.id)) return false;
    const task = this.work.forThread(m.threadId);
    if (!task) return false;
    this.seen.add(m.id);
    const failed = m.parts.find((p) => p.type === "status" && p.text.startsWith("Run failed:"));
    const line = failed?.type === "status" ? `That work stopped with a problem. ${brief(failed.text.replace(/^Run failed:\s*/, ""))}` : spokenReply(m.body) || "That's done. The details are in our chat.";
    this.work.done(task.runId, line);
    this.workText.delete(task.runId);
    this.syncWork();
    this.announce();
    return true;
  }
  /** Queue whichever of these sentences haven't been said, as one piece. */
  private sayNew(sentences: string[], done: boolean) {
    const fresh: string[] = [], keys: string[] = [];
    let length = this.saidLength;
    // the finished reply can split a little differently from its stream (text before a tool was cut
    // where the tool began): a piece whose words were all just said in a row isn't said again
    const heard = ` ${[...this.said].join(" ")} `;
    for (const sentence of sentences) {
      const key = plainWords(sentence).join(" ");
      if (!key || this.said.has(key) || keys.includes(key) || heard.includes(` ${key} `)) continue;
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
    // "On it…" or "this needs a little longer" gives way to the answer; news about other work doesn't
    if (this.playing && !this.playing.reply && !this.playing.news && !this.queue.some((q) => q.reply)) this.interrupt();
    if (sentences.length) this.sayNew(sentences, true);
    else if (!this.said.size) this.enqueue(DETAILS_IN_CHAT, true);
  }
  private clearTimers() { clearTimeout(this.filler); clearTimeout(this.long); clearTimeout(this.tool); }
  private timers() {
    clearTimeout(this.filler); clearTimeout(this.long);
    this.filler = setTimeout(() => { if (this.pending && !this.said.size && !this.state.talking && !this.state.speaking) this.enqueue(FILLER); }, 2500);
    this.long = setTimeout(() => {
      if (!this.pending) return;
      // work the call knows the runs of goes on in the background, and the call is free again
      const text = this.toBackground() ? BACKGROUND_LINE : "This needs a little longer. I'll ping you when it's ready. You can hang up; I'll keep working.";
      if (!this.work.size) this.update({ longWork: true });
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
  private get pending() { return this.awaiting.length; }
  /** Wait for these turns' answers too (never for a turn whose message didn't reach the chat). */
  private expect(turns: number[]) {
    this.awaiting = [...new Set([...this.awaiting, ...turns.filter((t) => !this.unsent.has(t))])].sort((a, b) => a - b);
  }
  /** This many answers came: the oldest requests are answered. */
  private answered(n = 1) { this.awaiting = this.awaiting.slice(Math.max(0, n)); }
  /** Forget the work in hand: nothing more from it is shown or said. `all`: the background work too. Gives back the turns it was answering. */
  private drop(all = true): number[] {
    const turns = this.awaiting;
    this.runs.forEach((id) => this.dropped.add(id));
    this.runs.clear();
    this.awaiting = [];
    this.toolSeen = false;
    this.clearTimers();
    if (all && this.work.size) {
      this.work.runIds().forEach((id) => this.dropped.add(id));
      this.work.clear();
      this.workText.clear();
      this.syncWork();
    }
    return turns;
  }
  private async stopWork(keep: string[] = []): Promise<boolean> {
    this.stopping++;
    try { await (keep.length ? this.options.stopWork!([...this.roots], keep) : this.options.stopWork!([...this.roots])); return true; }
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
  /**
   * "Stop", "wait", "never mind": the work stops, and nothing is sent. Said over speech or a question
   * still being answered while work goes on in the background, it stops only that; said when nothing
   * else is going on, it stops the background work too.
   */
  private async halt(text: string) {
    const cut = this.takeCut();
    const foreground = this.pending > 0 || !!this.playing || this.queue.length > 0 || cut;
    const all = !foreground || !this.work.size;
    const keep = all ? [] : this.work.runIds();
    this.interrupt();
    const working = this.drop(all);
    this.newReply();
    this.update({ userCaption: text, agentCaption: "", activity: "", talking: false, waiting: false, longWork: false, error: "" });
    // only speech was cut: there's nothing on the hub to stop
    if (!this.options.stopWork || (!all && !working.length)) return this.announce();
    // the next request's message lifts it, not one already on its way
    const cancel = this.cancelFrom(this.turns + 1);
    const turn = this.inOrder();
    try {
      if (turn.before) await turn.before;
      // still working if it couldn't be stopped, so its answer is still to come
      if (!(await this.settle(cancel, keep, working))) this.update({ waiting: this.pending > 0 });
    }
    finally { turn.done(); }
  }
  /**
   * Stop the work for this cancellation. If that worked, it stays, the ones before it are dropped,
   * and so is every answer still awaited from before it (an earlier stop that failed may have put
   * some back): that work is stopped now. If not, it is taken back and the work goes on, so the
   * answers of `turns` are awaited again; replies turned away only because of it count for them now.
   */
  private async settle(cancel: Cancel, keep: string[], turns: number[]) {
    const ok = await this.stopWork(keep);
    const at = this.cancels.indexOf(cancel);
    if (at >= 0) this.cancels.splice(ok ? 0 : at, ok ? at : 1);
    if (ok) {
      this.awaiting = this.awaiting.filter((t) => t >= cancel.from);
      this.update({ waiting: this.pending > 0 });
      return true;
    }
    this.expect(turns);
    // (only as many as the old work owes: they are its answers, already in the chat, not said now)
    const owed = this.awaiting.filter((t) => t < cancel.from).length;
    this.answered(Math.min(owed, this.readmit().length));
    return false;
  }
  /**
   * Replies turned away that no longer are stale, oldest first: out of `rejected` for good. (Against
   * a message the hub gave no time for, one turned away can't be placed before or after it: it stays.)
   */
  private readmit(): Message[] {
    const back = [...this.rejected.values()].filter((m) => !this.stale(m, true)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    back.forEach((m) => this.rejected.delete(m.id));
    return back;
  }
  private async turn(text: string) {
    text = text.trim();
    if (!text) return;
    if (isStopCommand(text)) return this.halt(text);
    this.takeCut();
    // Talking over an agent that is already doing work (it reached for a tool) doesn't throw that work
    // away: it goes on in the background and the new words are asked beside it. A correction still
    // replaces it, as does talking over an agent that is only thinking.
    if (this.pending && this.toolSeen && !isCorrection(text) && !isAcknowledgement(text)) this.toBackground();
    const background = this.work.size > 0;
    // "How's it going?" the call answers itself, at once
    if (background && !this.pending && isStatusQuestion(text)) {
      this.interrupt();
      this.update({ userCaption: text, talking: false });
      this.enqueue(this.statusLine());
      return;
    }
    const correction = background && isCorrection(text);
    const aside = background && !correction;
    // Talking over an agent that is still working on what it was just asked replaces that: it is stopped
    // and asked again. (No AI app here can take new words into a run that has started.) Background work
    // is kept unless the words correct it.
    const replaces = !!this.options.stopWork && (this.pending > 0 || correction);
    this.interrupt();
    if ((replaces || background) && isAcknowledgement(text)) { this.update({ userCaption: text, talking: false }); this.announce(); return; }
    const keep = aside ? this.work.runIds() : [];
    const seq = ++this.turns;
    // this request's message, or any later one, lifts the fence it raises
    const replaced = replaces ? this.drop(!aside) : [];
    const cancel = replaces ? this.cancelFrom(seq) : null;
    this.expect([seq]);
    this.toolSeen = false;
    this.newReply();
    this.update({ userCaption: text, agentCaption: "", activity: "", talking: false, waiting: true, longWork: false, error: "" });
    this.timers();
    const turn = this.options.stopWork ? this.inOrder() : null;
    let sending: (typeof this.sending)[number] | undefined;
    try {
      if (turn?.before) await turn.before;
      // the old work goes on if it couldn't be stopped, so its answer is still to come
      if (cancel) await this.settle(cancel, keep, replaced.length ? replaced : [-seq]);
      // only from here can its echo come; anything already in the chat is older
      const conversation = this.conversation();
      sending = { text, turn: seq, after: conversation.reduce((at, m) => m.createdAt > at ? m.createdAt : at, this.newest), known: new Set(conversation.map((m) => m.id)) };
      this.sending.push(sending);
      const posted = (await (aside ? this.options.send(text, { aside: true }) : this.options.send(text))) as { id?: unknown; createdAt?: unknown } | null | undefined;
      if (typeof posted?.id === "string") {
        this.roots.add(posted.id);
        this.rootTurns.set(posted.id, seq);
        // the new message is known: replies before it are from the work that was cancelled
        const at = typeof posted.createdAt === "string" ? posted.createdAt : this.options.messages?.().find((m) => m.id === posted.id)?.createdAt;
        this.postedAt(seq, at ?? "");
      }
    } catch (e) {
      // only this turn's answer is no longer coming
      this.unsent.add(seq);
      this.awaiting = this.awaiting.filter((t) => t !== seq);
      if (!this.pending) this.clearTimers();
      this.update({ error: `Couldn't send your voice message: ${(e as Error).message}`, waiting: this.pending > 0 });
    } finally {
      if (sending) this.sending.splice(this.sending.indexOf(sending), 1);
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
    // (the echo can also come after the request that sent it has answered, when its id is known)
    const matching = this.sending.filter((s) => !s.known.has(m.id) && m.createdAt >= s.after && (m.body === s.text || m.body.endsWith(` ${s.text}`)));
    if (!this.roots.has(m.id) && !matching.length) return;
    this.roots.add(m.id);
    // which request it is: by id once known, else by its words when only one request on its way has them
    const turn = this.rootTurns.get(m.id) ?? (matching.length === 1 ? matching[0]!.turn : 0);
    if (!turn) return;
    this.rootTurns.set(m.id, turn);
    this.postedAt(turn, m.createdAt);
  }
  private cancelFrom(from: number) { const cancel = { from }; this.cancels.push(cancel); return cancel; }
  /**
   * A turn's voice message is on the hub (a real time wins over none). A reply that came before this
   * was known, and is newer than it, was turned away while fenced: it is an answer after all.
   */
  private postedAt(turn: number, at: string) {
    if (at || !this.turnAt.has(turn)) this.turnAt.set(turn, at);
    if (!this.rejected.size || this.stopped) return;
    const back = this.readmit();
    if (!back.length) return;
    const had = this.pending;
    this.answered(back.length);
    this.update({ waiting: this.pending > 0 });
    if (!had || this.pending) return;
    this.clearTimers();
    this.runs.clear();
    this.answer(back.at(-1)!);
  }
  /** Where a cancellation's work ends: its first message after the stop; undefined until one is known. */
  private cutoff(cancel: Cancel) {
    let cut: string | undefined;
    for (const [turn, at] of this.turnAt) if (turn >= cancel.from && (cut === undefined || at < cut)) cut = at;
    return cut;
  }
  /** Work was stopped and no message sent after it is known yet: nothing from the agent is an answer now. */
  private fenced() { return this.cancels.some((c) => this.cutoff(c) === undefined); }
  /** After work was cancelled, a reply from before the new voice message isn't an answer to it. */
  private stale(m: Message, untimed = false) {
    return this.cancels.some((c) => { const cut = this.cutoff(c); return cut === undefined || (untimed && !cut) || m.createdAt < cut; });
  }
  /** An agent reply of this call's from work that was cancelled: seen, and never an answer unless its stop fails. */
  private turnAway(m: Message) {
    if (m.channelId !== this.options.channelId || !this.ours(m.threadId) || m.author.kind !== "agent" || m.author.id !== this.options.agentId || this.seen.has(m.id) || !this.stale(m)) return false;
    this.seen.add(m.id);
    this.rejected.set(m.id, m);
    return true;
  }
  private markSeen(m: Message | undefined) {
    if (m) { this.lastSeen = m.id; this.lastSeenAt = m.createdAt; if (m.createdAt > this.newest) this.newest = m.createdAt; }
  }
  private reconcile() {
    const messages = this.conversation();
    if (this.fenced()) messages.forEach((m) => this.claim(m));
    const index = messages.findIndex((m) => m.id === this.lastSeen);
    const fresh = index >= 0 ? messages.slice(index + 1) : messages.filter((m) => m.createdAt >= this.lastSeenAt);
    const threaded = [...this.roots].flatMap((root) => (this.options.thread?.(root) ?? []).filter((m) => m.threadId === root));
    const answers = [...fresh, ...threaded]
      .filter((m) => m.author.kind === "agent" && m.author.id === this.options.agentId && !this.seen.has(m.id))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    // background work that finished meanwhile: its answer is news, not the reply this call waits for
    const finished = new Set(answers.filter((m) => this.finishBackground(m)).map((m) => m.id));
    // replies to work that was cancelled are not answers to the current request
    const turnedAway = new Set(answers.filter((m) => !finished.has(m.id) && this.stale(m)).map((m) => m.id));
    answers.filter((m) => turnedAway.has(m.id)).forEach((m) => { this.seen.add(m.id); this.rejected.set(m.id, m); });
    const replies = answers.filter((m) => !finished.has(m.id) && !turnedAway.has(m.id));
    const pending = this.pending;
    this.answered(replies.length);
    const lastAgent = messages.map((m) => m.author.kind === "agent" && m.author.id === this.options.agentId && !finished.has(m.id) && !this.rejected.has(m.id) && !this.stale(m)).lastIndexOf(true);
    const lastPerson = messages.map((m) => m.author.kind === "user" && m.author.id !== "system").lastIndexOf(true);
    if (lastAgent > lastPerson) this.awaiting = [];
    replies.forEach((m) => this.seen.add(m.id));
    this.markSeen(messages.at(-1));
    this.update({ waiting: this.pending > 0, longWork: false });
    if (this.pending) this.timers();
    else this.clearTimers();
    const newest = replies.at(-1);
    if (pending && newest) {
      const failed = newest.parts.find((p) => p.type === "status" && p.text.startsWith("Run failed:"));
      if (failed?.type === "status") this.update({ error: failed.text });
      else this.sayReply(newest.body);
    }
  }
  /** A run working for this call (at the top of the chat or in a thread of one of its messages). */
  private oursRun(e: RunEvent) {
    return e.agentId === this.options.agentId && e.channelId === this.options.channelId && this.ours(e.threadId, e.threadPath);
  }
  event(e: ClientEvent) {
    if (this.stopped || !this.state.ready) return;
    if (e.type === "message" && e.message.channelId === this.options.channelId) {
      this.claim(e.message);
      if (!e.message.threadId) this.markSeen(e.message);
    }
    // background work is followed whether or not anything else is awaited
    if (e.type === "run_event" && this.work.has(e.runId) && this.oursRun(e)) return this.backgroundEvent(e);
    if (e.type === "message" && this.finishBackground(e.message)) return;
    // cancelled work's reply is turned away even when nothing is awaited: should the stop fail, it counts then (settle)
    if (e.type === "message" && this.cancels.length && this.turnAway(e.message)) return;
    if (!this.pending) return;
    if (e.type === "run_event" && this.oursRun(e)) {
      // while work is being stopped, or until a message sent after the stop is known, whatever still arrives is from it
      if (this.stopping || this.fenced() || this.dropped.has(e.runId)) return;
      this.runs.add(e.runId);
      this.runThreads.set(e.runId, e.threadId ?? null);
      const ev = e.event;
      if (ev.type === "tool_call") {
        this.toolSeen = true;
        // what it wrote before reaching for the tool is finished
        if (!this.state.talking) this.sayNew(spokenSentences(this.streamed, true), true);
        this.streamed = "";
        const line = toolLine(ev.name, ev.input);
        this.update({ activity: line });
        this.watchTool(line);
      } else if (ev.type === "tool_result") { clearTimeout(this.tool); this.update({ activity: "" }); }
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
        if (status.text.startsWith("Not waking")) { this.answered(); clearTimeout(this.long); this.update({ waiting: this.pending > 0 }); }
      }
      return;
    }
    if (m.author.kind !== "agent" || m.author.id !== this.options.agentId || this.seen.has(m.id) || this.turnAway(m)) return;
    this.seen.add(m.id);
    // an answer that crossed the stop on its way is to something the person has moved on from
    if (this.stopping) return;
    this.answered();
    this.update({ waiting: this.pending > 0, longWork: false });
    if (this.pending) return;
    this.clearTimers();
    this.runs.clear();
    this.answer(m);
  }
  /** The answer the call waited for: said, or shown while the person talks. */
  private answer(m: Message) {
    const failed = m.parts.find((p) => p.type === "status" && p.text.startsWith("Run failed:"));
    if (failed?.type === "status") { this.interrupt(); this.update({ error: failed.text }); return; }
    if (this.state.talking) this.update({ agentCaption: spokenReply(m.body) || DETAILS_IN_CHAT }); else this.sayReply(m.body);
  }
  disconnect() {
    this.capture++; this.clearTimers(); clearTimeout(this.micHint); clearTimeout(this.announcing);
    this.listener.stop(); this.interrupt();
    this.update({ ready: false, needsMic: false, error: "Connection lost. Your agent can keep working. Reconnect to resume the call." });
  }
  stop() {
    this.stopped = true; this.capture++;
    this.clearTimers(); clearTimeout(this.micHint); clearTimeout(this.announcing);
    // hanging up drops what was waiting to be said; the work itself goes on and answers in the chat
    this.work.clear(); this.workText.clear();
    this.speech++; this.queue = [];
    this.listener.stop(); this.options.speaker.cancel();
  }
}
