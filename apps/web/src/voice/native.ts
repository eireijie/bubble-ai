/**
 * Listening in the Mac app: the microphone's sound (echo already cancelled by the browser) goes to
 * the app's on-device recogniser as 16 kHz PCM, and words come back. See apps/desktop/native/listen.
 */
import { MAC_LISTEN_PROBLEM } from "./engine.ts";
import { listenToTone } from "./tone/tone.ts";

export type ListenEvent = { id: number } & (
  | { type: "ready" }
  | { type: "partial"; text: string }
  /**
   * `pause`: at a short pause, everything said in this turn, settled. Then `final` with the same words, or
   * `resume` when they go on. `whole`: this turn and the `parts` finals before it that weren't sent yet,
   * heard as one and with more care.
   */
  | { type: "pause" | "final"; text: string; whole?: string; parts?: number }
  | { type: "resume" }
  | { type: "error"; message: string }
  | { type: "needs-language"; language: string }
);
/** What the desktop app's preload offers when the Mac can listen. */
export interface ListenBridge {
  start(options: { language: string }): Promise<{ id: number } | null>;
  audio(id: number, chunk: ArrayBuffer): Promise<boolean>;
  /** what was heard so far has been sent, or was nothing (missing in older apps) */
  sent?(id: number): void;
  stop(id: number): void;
  onEvent(fn: (event: ListenEvent) => void): () => void;
}

/** Everything not sent yet, heard as one: `text` is this turn and the `parts` finals before it. "" when it couldn't be. */
export interface Whole {
  text: string;
  parts: number;
  /** it was sent, or was nothing: what comes next is heard on its own */
  sent(): void;
}

export const listenBridge = (): ListenBridge | undefined => (typeof window === "undefined" ? undefined : window.wispDesktop?.listen);

function languageName(tag: string) {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}
export const needsLanguageProblem = (tag: string) =>
  `${MAC_LISTEN_PROBLEM} in ${languageName(tag)} yet: Apple's speech files for it aren't downloaded. Pick another call language, or choose OpenAI listening in Settings → Voice.`;
export const macProblem = (message: string) => `${MAC_LISTEN_PROBLEM} right now. ${message}`;

/** 40 ms at 16 kHz: how late the end of a sentence can be heard */
const CHUNK = 640;
/** Ten seconds waiting means the app has stopped taking audio; the oldest goes. */
const MAX_WAITING = 250;
const READY_MS = 15_000;

// Runs on the audio thread: collects the microphone into 40 ms pieces of 16-bit PCM.
const WORKLET = `registerProcessor("bubble-pcm", class extends AudioWorkletProcessor {
  constructor() { super(); this.buffer = new Int16Array(${CHUNK}); this.length = 0; }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (input) for (let i = 0; i < input.length; i++) {
      this.buffer[this.length++] = Math.max(-1, Math.min(1, input[i])) * 32767;
      if (this.length === ${CHUNK}) { this.port.postMessage(this.buffer.buffer, [this.buffer.buffer]); this.buffer = new Int16Array(${CHUNK}); this.length = 0; }
    }
    return true;
  }
});`;

/** The stream as 16 kHz mono PCM pieces. Returns how to stop. */
export async function tapPcm(stream: MediaStream, chunk: (pcm: ArrayBuffer) => void): Promise<() => void> {
  const context = new AudioContext({ sampleRate: 16_000 });
  const close = () => void context.close().catch(() => {});
  const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
  try {
    await context.audioWorklet.addModule(url);
    const node = new AudioWorkletNode(context, "bubble-pcm", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
    node.port.onmessage = (e) => chunk(e.data as ArrayBuffer);
    context.createMediaStreamSource(stream).connect(node);
    node.connect(context.destination); // its output is silence; this only keeps it running
    await context.resume();
    return () => { node.port.onmessage = null; close(); };
  } catch (e) {
    close();
    throw e;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * One listening session. Resolves once the Mac is listening, with how to stop; rejects (and leaves
 * nothing running) when it can't. `alive` turning false while it starts stops it again.
 */
export async function listenOnMac({ bridge, stream, language, alive, signal, partial, final, pause, resume, fail }: {
  bridge: ListenBridge;
  stream: MediaStream;
  language: string;
  alive(): boolean;
  /** aborting hangs up at once: the session stops even while the Mac isn't ready yet, and this settles quietly */
  signal?: AbortSignal;
  partial(text: string): void;
  /** `done`: how finished it sounded, once that's known (tone/tone.ts) */
  final(text: string, done?: Promise<number | null>, whole?: Whole): void;
  pause?(text: string, whole?: Whole): void;
  resume?(): void;
  /** it stopped working after it had started */
  fail(message: string): void;
}): Promise<() => void> {
  let id: number | null = null;
  let over = false;
  let stopTap = () => {};
  let tone: ReturnType<typeof listenToTone> | undefined;
  let sounded: Promise<number | null> | undefined;
  // from the moment the Mac says so: the microphone's sound is still being set up then, and a problem must reach fail()
  let readied = false;
  let settle: (error?: Error) => void = () => {};
  const ready = new Promise<void>((resolve, reject) => { settle = (error) => (error ? reject(error) : resolve()); });
  ready.catch(() => {});
  // an event can arrive before start() has said which session is ours
  const early: ListenEvent[] = [];
  const whole = (e: { whole?: string; parts?: number }): Whole | undefined =>
    bridge.sent && { text: e.whole ?? "", parts: e.parts ?? 0, sent: () => { if (!over && id !== null) bridge.sent!(id); } };
  const handle = (e: ListenEvent) => {
    if (over || e.id !== id) return;
    if (e.type === "ready") { readied = true; settle(); }
    else if (e.type === "partial") partial(e.text);
    else if (e.type === "final") { const done = sounded; sounded = undefined; final(e.text, done, whole(e)); }
    else if (e.type === "pause") { sounded = tone?.done(); pause?.(e.text, whole(e)); }
    else if (e.type === "resume") { sounded = undefined; resume?.(); }
    else if (e.type === "needs-language" || e.type === "error") {
      const problem = e.type === "needs-language" ? needsLanguageProblem(e.language) : macProblem(e.message);
      stop();
      if (readied) fail(problem);
      else settle(new Error(problem));
    }
  };
  const unsubscribe = bridge.onEvent((e) => (id === null ? early.push(e) : handle(e)));
  const waiting: ArrayBuffer[] = [];
  let sending = false;
  const send = async () => {
    if (sending) return;
    sending = true;
    // one piece in flight: the app answers when the recogniser has taken it
    try { while (!over && waiting.length) await bridge.audio(id!, waiting.shift()!); }
    catch { /* the app says why through an event */ }
    finally { sending = false; }
  };
  function stop() {
    if (over) return;
    over = true;
    waiting.length = 0;
    unsubscribe();
    stopTap();
    tone?.stop();
    if (id !== null) bridge.stop(id);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hangUp = () => { stop(); settle(); };
  if (signal?.aborted) hangUp(); else signal?.addEventListener("abort", hangUp, { once: true });
  try {
    const started = await bridge.start({ language });
    if (!started) throw new Error(macProblem("The app didn't start listening."));
    id = started.id;
    if (over) { bridge.stop(id); return stop; } // hung up while the Mac was still starting
    if (!alive()) { stop(); return stop; }
    early.splice(0).forEach(handle);
    timer = setTimeout(() => settle(new Error(macProblem("It took too long to start."))), READY_MS);
    await ready;
    if (over) return stop; // hung up before it was ready
    tone = listenToTone();
    const tap = await tapPcm(stream, (pcm) => {
      tone?.add(pcm);
      waiting.push(pcm);
      if (waiting.length > MAX_WAITING) waiting.shift();
      void send();
    });
    if (over || !alive()) { tap(); stop(); return stop; }
    stopTap = tap;
    return stop;
  } catch (e) {
    stop();
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", hangUp);
  }
}
