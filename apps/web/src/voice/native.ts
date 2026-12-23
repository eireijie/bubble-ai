/**
 * Listening in the Mac app: the microphone's sound (echo already cancelled by the browser) goes to
 * the app's on-device recogniser as 16 kHz PCM, and words come back. See apps/desktop/native/listen.
 */
import { MAC_LISTEN_PROBLEM } from "./engine.ts";

export type ListenEvent = { id: number } & (
  | { type: "ready" }
  | { type: "partial" | "final"; text: string }
  | { type: "error"; message: string }
  | { type: "needs-language"; language: string }
);
/** What the desktop app's preload offers when the Mac can listen. */
export interface ListenBridge {
  start(options: { language: string }): Promise<{ id: number } | null>;
  audio(id: number, chunk: ArrayBuffer): Promise<boolean>;
  stop(id: number): void;
  onEvent(fn: (event: ListenEvent) => void): () => void;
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

/** 100 ms at 16 kHz */
const CHUNK = 1600;
/** Ten seconds waiting means the app has stopped taking audio; the oldest goes. */
const MAX_WAITING = 100;
const READY_MS = 15_000;

// Runs on the audio thread: collects the microphone into 100 ms pieces of 16-bit PCM.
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
export async function listenOnMac({ bridge, stream, language, alive, signal, partial, final, fail }: {
  bridge: ListenBridge;
  stream: MediaStream;
  language: string;
  alive(): boolean;
  /** aborting hangs up at once: the session is stopped even while the Mac isn't ready yet, and this settles quietly */
  signal?: AbortSignal;
  partial(text: string): void;
  final(text: string): void;
  /** it stopped working after it had started */
  fail(message: string): void;
}): Promise<() => void> {
  let id: number | null = null;
  let over = false;
  let stopTap = () => {};
  // set the moment the Mac says it's ready: the microphone tap is still being built after that, and a problem then must reach fail()
  let readied = false;
  let settle: (error?: Error) => void = () => {};
  const ready = new Promise<void>((resolve, reject) => { settle = (error) => (error ? reject(error) : resolve()); });
  ready.catch(() => {});
  // an event can arrive before start() has said which session is ours
  const early: ListenEvent[] = [];
  const handle = (e: ListenEvent) => {
    if (over || e.id !== id) return;
    if (e.type === "ready") { readied = true; settle(); }
    else if (e.type === "partial" || e.type === "final") (e.type === "partial" ? partial : final)(e.text);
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
    if (over) return stop; // hung up before it was ready: nothing to tap, nothing to report
    const tap = await tapPcm(stream, (pcm) => {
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
