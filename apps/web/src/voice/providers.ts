import { LIVE_VOICES, type AgentSettings } from "@bubble-ai/core";
import { api, getToken } from "../api.ts";
import { callLanguage } from "./prefs.ts";
import { speechDeadline, speechPieces, voiceIndex } from "./text.ts";
import { pickDeviceVoice, speaksLanguage, voicesListed, type VoiceInfo } from "./voices.ts";
import { bubbleSpeaker, bubbleVoice, wakeBubbleVoice } from "./bubbleVoice.ts";
import { SpeechOutput } from "./output.ts";
import { MIC_NEEDS_SECURE, micAvailable, micError, planListening, recognitionError, type ListenEngine, type ListenPlan } from "./engine.ts";
import { listenBridge, listenOnMac, type Whole } from "./native.ts";
import { faint, onlyNear, type NearMicrophone } from "./near.ts";

export interface VoiceSettings {
  listen: "device" | "openai";
  /** "bubble": Bubble's own voice, made on this device (bubbleVoice.ts) */
  speak: "bubble" | "device" | "openai" | "elevenlabs";
  openaiKey: string;
  elevenlabsKey: string;
  /** who gets live voice (liveCall.ts): agents on ChatGPT, every agent, or nobody; unset is nobody */
  live?: "chatgpt" | "all" | "off";
}
/** As the hub keeps them: Bubble's voice is `own` beside "device", so apps from before it still know every word. */
type SavedVoice = Omit<VoiceSettings, "speak"> & { speak: Exclude<VoiceSettings["speak"], "bubble">; own?: boolean };
const fromHub = ({ own, ...s }: SavedVoice): VoiceSettings => ({ ...s, speak: own && s.speak === "device" ? "bubble" : s.speak });
export const getVoiceSettings = async () => fromHub(await api<SavedVoice>("GET", "/api/voice/settings"));
export const saveVoiceSettings = async (s: VoiceSettings) =>
  fromHub(await api<SavedVoice>("PUT", "/api/voice/settings", { ...s, ...(s.speak === "bubble" ? { speak: "device", own: true } : s.speak === "device" ? { own: false } : {}) }));
/** What makes the voice on a call: live voice, or one of the ways replies are read out. */
export type VoiceEngine = VoiceSettings["speak"] | "live";
export const DEFAULT_VOICE: VoiceSettings = { listen: "device", speak: "bubble", openaiKey: "", elevenlabsKey: "" };
export const LIVE_VOICE_CHOICES = LIVE_VOICES.map((id) => ({ id: id as string, name: id[0].toUpperCase() + id.slice(1) }));
/** The live voice an agent speaks with: the picked one, else its own by its handle (the hub picks the same: live-voice.ts). */
export const liveVoice = (voices: AgentSettings["voice"], handle: string): string => (LIVE_VOICES.some((v) => v === voices?.live) ? voices!.live! : LIVE_VOICES[voiceIndex(handle, 4)]);
export const OPENAI_VOICES = ["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer"];
export const ELEVEN_VOICES = [{ id: "JBFqnCBsd6RMkjVDRZzb", name: "George" }, { id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah" }, { id: "21m00Tcm4TlvDq8ikWAM", name: "Rachel" }];
export interface ListenCallbacks {
  partial(text: string): void;
  /**
   * `done`: 0 (it sounded like more was coming) to 1 (finished), where the listener can tell; null when it couldn't.
   * `whole`: where it can, everything that wasn't sent yet, heard as one.
   * `began`: when it was begun, from listening that gets the words much later
   */
  final(text: string, done?: Promise<number | null>, whole?: Whole, began?: number): void;
  /** where the listener can tell: at a short pause, the words so far; then the same ones as `final`, or `resume` when they go on */
  pause?(text: string, whole?: Whole): void;
  resume?(): void;
  level(value: number): void;
  activity(active: boolean): void;
  error(message: string): void;
}
export interface VoiceListener {
  start(): Promise<void>; stop(): void;
  /** where it can tell: were the last words beyond doubt the caller's, by how loud they were? */
  sure?(): boolean;
}
export interface VoiceSpeaker {
  speak(text: string, level: (value: number) => void): Promise<void>; cancel(): void;
  /** start fetching audio for something about to be said, so it plays without a wait */
  prepare?(text: string): void;
  /** it plays through the page, so the microphone's echo cancellation takes it out; missing means no */
  readonly throughPage?: boolean;
}

// Web Speech recognition isn't part of TypeScript's DOM library yet.
interface Recognition extends EventTarget {
  continuous: boolean; interimResults: boolean; lang: string;
  onresult: ((e: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  onspeechend: (() => void) | null;
  start(): void; abort(): void;
}
const recognitionClass = () => {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
// The desktop app has no speech service behind the browser's recognition: it listens through the Mac's
// own recogniser (native.ts) where it has one, else through OpenAI (with a key).
export const inDesktopApp = () => typeof window !== "undefined" && !!window.wispDesktop;
/** What listening without a key is called here: the desktop app hears you itself on a Mac that can, a browser does it for the page. Null where only an online service can. */
export const listenHere = (): string | null => (!inDesktopApp() ? "On this device" : listenBridge() ? "On this Mac" : null);
export function canRecognize() { return !inDesktopApp() && !!recognitionClass(); }
export const hasOpenaiKey = (settings: Pick<VoiceSettings, "openaiKey">) => !!settings.openaiKey;
/** The engine that will really listen, and what to set up when none can. */
export const listenPlan = (settings: Pick<VoiceSettings, "listen" | "openaiKey">): ListenPlan =>
  planListening({ chosen: settings.listen, desktop: inDesktopApp(), recognition: !!recognitionClass(), hasKey: hasOpenaiKey(settings), native: !!listenBridge() });
export const effectiveListen = (settings: Pick<VoiceSettings, "listen" | "openaiKey">): ListenEngine => listenPlan(settings).engine;
export function deviceVoices() { return window.speechSynthesis?.getVoices().slice().sort((a, b) => a.voiceURI.localeCompare(b.voiceURI)) ?? []; }

async function voiceRequest(body: unknown, signal: AbortSignal): Promise<Response> {
  const res = await fetch("/api/voice/audio", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${getToken()}` }, body: JSON.stringify(body), signal });
  if (!res.ok) {
    const error = await res.json().catch(() => ({}));
    throw new Error(error.error ?? "Couldn't process voice audio. Try again.");
  }
  return res;
}

/** How long a pause ends a turn. Shorter cuts people off mid-thought; longer feels laggy. */
const SILENCE_MS = 550;
/**
 * How often the levels are read, about once a frame. A timer, not animation frames: those stop while
 * the window is hidden, and a call goes on with the window out of the way.
 */
const LEVEL_MS = 16;

/** Shared capture with echo cancellation, only the caller let through (near.ts), real mic levels, and short-silence detection. */
class Microphone {
  private stream?: MediaStream;
  private context?: AudioContext;
  private meter?: ReturnType<typeof setInterval>;
  private generation = 0;
  private near?: NearMicrophone;
  /** What was heard since the turn before is someone across the room, not the caller. */
  others() { return !!this.near && faint(this.near.turn()); }
  /** Some of it was as loud as only the caller is. */
  clear() { return !this.near || this.near.turn().clear > 0; }
  /** That turn is over: the next is judged by itself. */
  next() { this.near?.next(); }
  async start(level: (value: number) => void, activity: (active: boolean) => void): Promise<MediaStream | null> {
    const generation = ++this.generation;
    clearInterval(this.meter);
    if (!micAvailable()) throw new Error(MIC_NEEDS_SECURE);
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false } });
    if (generation !== this.generation) { stream.getTracks().forEach((t) => t.stop()); return null; }
    this.stream = stream;
    try {
      const context = this.context = new AudioContext();
      await context.resume();
      if (generation !== this.generation) return null;
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      const only = await onlyNear(context, stream).catch(() => undefined);
      if (generation !== this.generation) return null;
      this.near = only;
      const near = only?.stream ?? stream;
      context.createMediaStreamSource(near).connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      let lastVoice = 0, since = 0, talking = false;
      const tick = () => {
        if (generation !== this.generation) return;
        analyser.getFloatTimeDomainData(data);
        const rms = Math.sqrt(data.reduce((n, v) => n + v * v, 0) / data.length);
        level(Math.min(1, rms * 7));
        const now = performance.now();
        if (rms > 0.018) {
          lastVoice = now;
          since ||= now;
          if (!talking && now - since > 100) { talking = true; activity(true); }
        } else since = 0;
        if (talking && now - lastVoice > SILENCE_MS) { talking = false; activity(false); }
      };
      tick();
      this.meter = setInterval(tick, LEVEL_MS);
      return near;
    } catch (e) { if (generation === this.generation) this.stop(); throw e; }
  }
  stop() {
    this.generation++;
    clearInterval(this.meter);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = undefined;
    this.near = undefined;
    void this.context?.close().catch(() => {});
    this.context = undefined;
  }
}

export function createListener(settings: Pick<VoiceSettings, "listen" | "openaiKey">, callbacks: ListenCallbacks, language: () => string = () => ""): VoiceListener {
  const engine = effectiveListen(settings);
  const mic = new Microphone();
  let active = false, generation = 0;
  let recognition: Recognition | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let restart: ReturnType<typeof setTimeout> | undefined;
  let recorder: MediaRecorder | undefined;
  let maxTurn: ReturnType<typeof setTimeout> | undefined;
  let idleRecording: ReturnType<typeof setInterval> | undefined;
  let talking = false, capturedSpeech = false, sure = true;
  /** when the speech being recorded began */
  let began = 0;
  let stopNative: (() => void) | undefined;
  let nativeAbort: AbortController | undefined;
  let finishStarting: (() => void) | undefined;
  let transcriptions = Promise.resolve();
  const requests = new Set<AbortController>();
  const stop = () => {
    active = false; generation++;
    clearTimeout(timer); clearTimeout(restart); clearTimeout(maxTurn); clearInterval(idleRecording);
    talking = false; capturedSpeech = false;
    if (recognition) { recognition.onstart = recognition.onend = recognition.onresult = recognition.onerror = null; recognition.abort(); recognition = undefined; }
    finishStarting?.(); finishStarting = undefined;
    // hanging up while the Mac's listener is still starting stops it then, not once it's ready
    nativeAbort?.abort(); nativeAbort = undefined;
    stopNative?.(); stopNative = undefined;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    recorder = undefined;
    requests.forEach((r) => r.abort()); requests.clear();
    mic.stop(); callbacks.level(0); callbacks.activity(false);
  };
  const fail = (error: string) => { stop(); callbacks.error(error); };
  return {
    stop, sure: () => sure,
    async start() {
      if (active) return;
      const plan = listenPlan(settings);
      if (plan.problem) throw new Error(plan.problem);
      active = true;
      const current = ++generation;
      const abort = nativeAbort = new AbortController();
      try {
        const stream = await mic.start(callbacks.level, (voiceActive) => {
          if (!active || generation !== current) return;
          talking = voiceActive;
          callbacks.activity(talking);
          if (engine !== "openai") return;
          if (talking && !capturedSpeech) { capturedSpeech = true; began = Date.now(); }
          if (!talking && recorder?.state === "recording") recorder.stop();
        });
        if (!stream || !active || generation !== current) return;
        if (engine === "native") {
          const alive = () => active && current === generation;
          const off = await listenOnMac({
            bridge: listenBridge()!, stream, language: language() || navigator.language || "en-US", alive, signal: abort.signal,
            // someone across the room neither interrupts nor is answered; an empty end still ends the turn
            partial: (text) => { if (alive() && !(text && mic.others())) callbacks.partial(text); },
            final: (text, ...how) => { if (alive()) { const others = mic.others(); sure = mic.clear(); mic.next(); callbacks.partial(""); callbacks.final(others ? "" : text, ...how); } },
            pause: (...said) => { if (alive() && !mic.others()) callbacks.pause?.(...said); },
            resume: () => { if (alive()) callbacks.resume?.(); },
            fail: (message) => { if (alive()) fail(message); },
          });
          if (!alive()) off();
          else stopNative = off;
          return;
        }
        function beginRecording() {
          if (!stream || !active) return;
          const mime = ["audio/webm", "audio/mp4"].find((m) => MediaRecorder.isTypeSupported(m));
          if (!mime) return fail("This browser can't record audio for OpenAI. Try another browser.");
          capturedSpeech = talking;
          began = Date.now();
          const rec = recorder = new MediaRecorder(stream, { mimeType: mime });
          const chunks: Blob[] = [];
          rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
          rec.onerror = () => { if (active && current === generation) fail("Couldn't record your microphone. Please try calling again."); };
          rec.onstop = () => {
            if (!active || current !== generation) return;
            clearTimeout(maxTurn);
            if (recorder === rec) recorder = undefined;
            const shouldTranscribe = capturedSpeech, from = began;
            beginRecording(); // Keep a little leading audio so the next turn doesn't lose its first syllable.
            const others = mic.others(), clear = mic.clear();
            mic.next();
            if (!shouldTranscribe) return;
            // someone across the room: that isn't sent to OpenAI either
            if (others) return callbacks.final("");
            const request = new AbortController(); requests.add(request);
            transcriptions = transcriptions.then(async () => {
              if (!active || current !== generation) { requests.delete(request); return; }
              try {
                callbacks.partial("Transcribing…");
                const bytes = new Uint8Array(await new Blob(chunks, { type: mime }).arrayBuffer());
                let binary = "";
                for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
                if (!active || current !== generation) return;
                const res = await voiceRequest({ kind: "listen", mime, audio: btoa(binary) }, request.signal);
                const data = await res.json() as { text: string };
                // an empty one too: it ends the turn the sound began
                if (active && current === generation) { sure = clear; callbacks.partial(""); callbacks.final(data.text.trim(), undefined, undefined, from); }
              } catch (e) { if (!request.signal.aborted && current === generation) fail((e as Error).message); }
              finally { requests.delete(request); }
            });
          };
          rec.start();
          maxTurn = setTimeout(() => { if (rec.state === "recording") rec.stop(); }, 60_000);
        }
        if (engine === "openai") {
          if (typeof MediaRecorder === "undefined") { fail("This browser can't record audio. Try Chrome or Safari."); return; }
          beginRecording();
          if (!active) return;
          // Discard idle audio locally; only segments containing speech leave the device.
          idleRecording = setInterval(() => { if (!capturedSpeech && recorder?.state === "recording") recorder.stop(); }, 1500);
          return;
        }
        const started = new Promise<void>((resolve) => { finishStarting = resolve; });
        const boot = () => {
          if (!active || current !== generation) return;
          const Recognition = recognitionClass()!;
          const rec = recognition = new Recognition();
          rec.continuous = true; rec.interimResults = true; rec.lang = language() || navigator.language || "en-US";
          rec.onstart = () => {
            if (!active || current !== generation || rec !== recognition) return;
            finishStarting?.(); finishStarting = undefined;
          };
          let text = "";
          const flush = () => {
            clearTimeout(timer);
            const final = text.trim(); text = "";
            if (final && active && current === generation) callbacks.final(final);
          };
          rec.onresult = (e) => {
            if (!active || rec !== recognition) return;
            text = Array.from(e.results).map((r) => r[0].transcript).join(" ").trim();
            callbacks.partial(text);
            clearTimeout(timer);
            // Restart after committing so cumulative result indices cannot replay a turn.
            const finish = () => {
              if (!active || current !== generation || rec !== recognition) return;
              if (talking) { timer = setTimeout(finish, 100); return; }
              flush(); rec.onresult = null; rec.abort();
            };
            timer = setTimeout(finish, 400);
          };
          rec.onspeechend = () => { /* Results, including interim results, drive the silence timer. */ };
          rec.onerror = (e) => {
            if (!active || current !== generation || rec !== recognition) return;
            if (["aborted", "no-speech"].includes(e.error)) return;
            fail(recognitionError(e.error));
          };
          rec.onend = () => { if (active && current === generation) { flush(); restart = setTimeout(boot, 150); } };
          try { rec.start(); } catch { fail("Couldn't start speech recognition. Please try calling again."); }
        };
        boot();
        await started;
      } catch (e) { if (current === generation) { stop(); throw micError(e); } }
    },
  };
}

/** Split a reply into pieces (text.ts) so the first can play while the rest are still being made. */
export function speechChunks(text: string): string[] {
  const chunks: string[] = [];
  // fold tiny pieces ("Sure.") into the next so playback doesn't stutter between requests
  for (const p of speechPieces(text, true).pieces) { if (chunks.length && chunks[chunks.length - 1].length < 24) chunks[chunks.length - 1] += ` ${p}`; else chunks.push(p); }
  // blank text is nothing to fetch: a request for it would only be refused
  return chunks;
}

/** Audio already fetched or on its way, shared by every speaker so a prefetch survives a voice change. */
const audioCache = new Map<string, Promise<ArrayBuffer>>();
function fetchAudio(provider: "openai" | "elevenlabs", voice: string, text: string): Promise<ArrayBuffer> {
  const key = `${provider}|${voice}|${text}`;
  let audio = audioCache.get(key);
  if (!audio) {
    // not tied to one playback: a cancelled reply can still leave its audio for the next
    audio = voiceRequest({ kind: "speak", provider, text, voice }, new AbortController().signal).then((r) => r.arrayBuffer());
    audio.catch(() => audioCache.delete(key));
    audioCache.set(key, audio);
    while (audioCache.size > 12) audioCache.delete(audioCache.keys().next().value!);
  }
  return audio;
}

/** Where the online voices play: one output for the page (output.ts). */
const online = new SpeechOutput(() => new AudioContext());
/** From a tap or a key during a call: the voice that speaks on it may play from now on. True once it can. */
export async function wakeSpeech(engine: VoiceEngine | null): Promise<boolean> {
  if (typeof AudioContext === "undefined") return false;
  if (engine === "bubble") return wakeBubbleVoice();
  // the device's voice needs no output of the page's
  return engine === "openai" || engine === "elevenlabs" ? online.wake() : true;
}
/**
 * Who wants the device's voice, in order: a call and a voice sample share it. Only the first has been handed to
 * the browser, as calling one thing off there calls off everything it was given.
 */
const deviceLine: { say(): void }[] = [];
/** For tests: as if nothing had played yet. */
export const resetSpeechOutput = () => { online.close(); deviceLine.length = 0; };
/** The device's voice begins within this long, or it's asked once more and then given up on. */
export const DEVICE_START_MS = 2500;
/** The same for one that comes over the internet. Twice this has to fit in `speechDeadline` (text.ts), after Bubble's voice wasn't ready. */
export const REMOTE_START_MS = 5000;

/** The online voice an agent speaks with: the picked one, else one of its own by its handle. */
export function cloudVoice(engine: "openai" | "elevenlabs", voices: AgentSettings["voice"], seed: string): string {
  return voices?.[engine] || (engine === "openai" ? OPENAI_VOICES[voiceIndex(seed, OPENAI_VOICES.length)] : ELEVEN_VOICES[voiceIndex(seed, ELEVEN_VOICES.length)].id);
}

/** Voice samples are in English, so they're read as English; a device voice someone asks to hear reads in its own. */
export function sampleLanguage(asked?: Pick<VoiceInfo, "lang">): string {
  if (asked) return asked.lang.replace("_", "-");
  const own = typeof navigator === "undefined" ? "" : navigator.language;
  return own && speaksLanguage({ lang: own }, "en") ? own : "en-US";
}

/** "No French voice on this device." */
function noVoice(language: string): Error {
  let name: string | undefined;
  try { name = new Intl.DisplayNames(["en"], { type: "language" }).of(language.split(/[-_]/)[0]!); } catch { /* a tag it can't read */ }
  return new Error(`No ${name ?? language} voice on this device.`);
}

/**
 * `speed` and `language` (what the words are in) are read at every reply, so a change in the middle of a
 * call is heard on the next one.
 */
export function createSpeaker(engine: VoiceSettings["speak"], voices: AgentSettings["voice"], seed: string, speed: () => number = () => 1, language: () => string = callLanguage): VoiceSpeaker {
  if (engine === "bubble") return bubbleSpeaker(bubbleVoice(voices, seed), { speed, language, other: () => createSpeaker("device", voices, seed, speed, language) });
  if (engine === "device") deviceVoices(); // Trigger asynchronous OS voice discovery before the first reply.
  let cancelCurrent = () => {};
  return {
    // the computer's own voice is played by the system, outside the page
    throughPage: engine !== "device",
    cancel() { cancelCurrent(); cancelCurrent = () => {}; },
    prepare(text) {
      if (engine === "device" || !text.trim()) return;
      const voice = cloudVoice(engine, voices, seed);
      // the first two pieces are enough to start; later ones are fetched while those play
      speechChunks(text).slice(0, 2).forEach((chunk) => void fetchAudio(engine, voice, chunk).catch(() => {}));
    },
    async speak(text, level) {
      cancelCurrent();
      if (engine === "device") {
        if (!window.speechSynthesis) throw new Error("Speech playback isn't available in this browser. Captions are still here.");
        // a reply spoken before the system has listed its voices would get the wrong one
        if (!deviceVoices().length && "addEventListener" in window.speechSynthesis) {
          let cancelled = false;
          cancelCurrent = () => { cancelled = true; };
          await voicesListed(window.speechSynthesis);
          if (cancelled) return;
        }
        const spoken = language(), listed = deviceVoices();
        const voice = pickDeviceVoice(listed, { language: spoken, seed, saved: voices?.device });
        // no voice for it: the words stay on screen. An empty list says nothing about what the system has,
        // and English then goes to whatever voice it uses by itself.
        if (!voice && (listed.length || !speaksLanguage({ lang: spoken }, "en"))) throw noVoice(spoken);
        const synthesis = window.speechSynthesis;
        return new Promise<void>((resolve, reject) => {
          let interval: ReturnType<typeof setInterval> | undefined, finished = false;
          let late: ReturnType<typeof setTimeout> | undefined, over: ReturnType<typeof setTimeout> | undefined, keepGoing: ReturnType<typeof setInterval> | undefined;
          let utterance: SpeechSynthesisUtterance | undefined;
          const turn = { say: () => say(false) };
          const silence = () => { if (utterance) utterance.onstart = utterance.onboundary = utterance.onend = utterance.onerror = null; };
          const end = (error?: Error) => {
            if (finished) return;
            finished = true; clearInterval(interval); clearInterval(keepGoing); clearTimeout(late); clearTimeout(over); silence(); level(0);
            const at = deviceLine.indexOf(turn);
            if (at >= 0) deviceLine.splice(at, 1);
            if (error) reject(error); else resolve();
            if (at === 0) deviceLine[0]?.say();
          };
          /** Calls it off in the browser too, if it was handed over. */
          const drop = (error?: Error) => { if (finished) return; silence(); if (deviceLine[0] === turn) synthesis.cancel(); end(error); };
          cancelCurrent = () => drop();
          /** One that never says it ended mustn't keep the next from being said. */
          const bound = () => { over ??= setTimeout(() => drop(), speechDeadline(text)); };
          const say = (again: boolean) => {
            const u = utterance = new SpeechSynthesisUtterance(text);
            u.voice = voice;
            u.lang = spoken;
            u.rate = 1.03 * speed();
            // Web Speech exposes word boundaries, not PCM. Use a quiet estimated mouth envelope.
            u.onstart = () => {
              clearTimeout(late);
              bound();
              let t = 0; interval ??= setInterval(() => level(0.2 + 0.55 * Math.abs(Math.sin(++t * 1.7))), 90);
              // Chrome stops after about 15 seconds without saying that it ended. Not on Android: there a pause ends it
              if (!/Android/i.test(navigator.userAgent)) keepGoing ??= setInterval(() => { if (synthesis.speaking && !synthesis.paused) { synthesis.pause(); synthesis.resume(); } }, 10_000);
            };
            // a word of it means it began, where a browser doesn't say so
            u.onboundary = () => { clearTimeout(late); bound(); level(0.85); };
            u.onend = () => end();
            u.onerror = (e) => end(["canceled", "interrupted"].includes(e.error) ? undefined : new Error("Couldn't play the voice. Check your device's speech settings."));
            // one that doesn't begin (stuck after the last one was called off) is asked once more
            late = setTimeout(() => {
              if (again) return drop(new Error("Your device's voice didn't start. Check its sound output, or pick another voice in Settings → Voice."));
              silence(); // before it's called off: some browsers say so at once, and that isn't the end of this
              synthesis.cancel();
              synthesis.resume();
              say(true);
            }, voice?.localService === false ? REMOTE_START_MS : DEVICE_START_MS);
            synthesis.speak(u);
          };
          deviceLine.push(turn);
          if (deviceLine[0] === turn) say(false);
        });
      }
      const controller = new AbortController();
      let source: AudioBufferSourceNode | undefined, meter: ReturnType<typeof setInterval> | undefined, analyser: AnalyserNode | undefined;
      let finish: (() => void) | undefined;
      cancelCurrent = () => { controller.abort(); try { source?.stop(); } catch { /* it hadn't begun */ } finish?.(); clearInterval(meter); level(0); };
      const chunks = speechChunks(text);
      if (!chunks.length) return;
      let using = false;
      try {
        const context = await online.use();
        using = true;
        if (controller.signal.aborted) return;
        const voice = cloudVoice(engine, voices, seed);
        const meterOf = analyser = context.createAnalyser(); meterOf.fftSize = 512;
        meterOf.connect(context.destination);
        const data = new Float32Array(meterOf.fftSize);
        const tick = () => { meterOf.getFloatTimeDomainData(data); level(Math.min(1, Math.sqrt(data.reduce((sum, v) => sum + v * v, 0) / data.length) * 5)); };
        let next = fetchAudio(engine, voice, chunks[0]);
        for (let i = 0; i < chunks.length; i++) {
          const current = next;
          // fetch the next sentence while this one plays, so there's no gap between them
          if (i + 1 < chunks.length) { next = fetchAudio(engine, voice, chunks[i + 1]); next.catch(() => {}); }
          // decodeAudioData detaches its input, and the cached copy may be played again
          const buffer = await context.decodeAudioData((await current).slice(0));
          if (controller.signal.aborted) return;
          const rate = speed(), node = source = context.createBufferSource(); node.buffer = buffer; node.playbackRate.value = rate;
          node.connect(meterOf);
          await new Promise<void>((resolve) => {
            // one whose end is never told (the output was taken away in the middle) is over when it should have been
            const over = Number.isFinite(buffer.duration) ? setTimeout(resolve, (buffer.duration / rate) * 1000 + 1500) : undefined;
            finish = () => { clearTimeout(over); resolve(); };
            node.onended = finish;
            node.start(); meter ??= setInterval(tick, LEVEL_MS);
          });
          if (controller.signal.aborted) return;
        }
      } catch (e) { if (!controller.signal.aborted) throw e; }
      finally { clearInterval(meter); level(0); analyser?.disconnect?.(); if (using) online.done(); }
    },
  };
}
