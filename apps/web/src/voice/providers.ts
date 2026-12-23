import { defaultNeuralVoice, isNeuralVoice, neuralVoiceLang, type AgentSettings } from "@bubble-ai/core";
import { getToken } from "../api.ts";
import { speechPieces, voiceIndex } from "./text.ts";
import { playPieces, SpeechClips } from "./playback.ts";
import { clampSpeed, pickDeviceVoice, speechLanguage, speedPlan, voiceMatchesLanguage, whisperLanguage } from "./voices.ts";
import { MIC_NEEDS_SECURE, micAvailable, planListening, type ListenEngine, type ListenPlan } from "./engine.ts";
import { listenBridge, listenOnMac } from "./native.ts";

export interface VoiceSettings {
  listen: "device" | "openai";
  /** "neural": natural online voices through the hub, no key; this device's own voice when they can't be reached */
  speak: "device" | "openai" | "elevenlabs" | "neural";
  openaiKey: string;
  elevenlabsKey: string;
}
export const DEFAULT_VOICE: VoiceSettings = { listen: "device", speak: "device", openaiKey: "", elevenlabsKey: "" };
export const OPENAI_VOICES = ["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer"];
export const ELEVEN_VOICES = [{ id: "JBFqnCBsd6RMkjVDRZzb", name: "George" }, { id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah" }, { id: "21m00Tcm4TlvDq8ikWAM", name: "Rachel" }];
export interface ListenCallbacks {
  partial(text: string): void;
  final(text: string): void;
  level(value: number): void;
  activity(active: boolean): void;
  error(message: string): void;
}
export interface VoiceListener { start(): Promise<void>; stop(): void }
export interface VoiceSpeaker {
  speak(text: string, level: (value: number) => void): Promise<void>; cancel(): void;
  /** start fetching audio for something about to be said, so it plays without a wait */
  prepare?(text: string): void;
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
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
// The desktop app has no speech service behind the browser's recognition: it listens through the Mac's
// own recogniser (native.ts) where it has one, else through OpenAI (with a key).
export const inDesktopApp = () => typeof window !== "undefined" && !!window.wispDesktop;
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
/** After the last words the browser heard, how long before the turn is sent: still words in the air… */
export const END_AFTER_WORDS_MS = 400;
/** …or words the browser has already called final (it has heard the silence after them). */
export const END_AFTER_FINAL_MS = 150;

/** Shared capture with echo cancellation, real mic levels, and short-silence detection. */
class Microphone {
  private stream?: MediaStream;
  private context?: AudioContext;
  private frame = 0;
  private generation = 0;
  async start(level: (value: number) => void, activity: (active: boolean) => void): Promise<MediaStream | null> {
    const generation = ++this.generation;
    if (!micAvailable()) throw new Error(MIC_NEEDS_SECURE);
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (generation !== this.generation) { stream.getTracks().forEach((t) => t.stop()); return null; }
    this.stream = stream;
    try {
      const context = this.context = new AudioContext();
      await context.resume();
      if (generation !== this.generation) return null;
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);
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
        this.frame = requestAnimationFrame(tick);
      };
      tick();
      return stream;
    } catch (e) { if (generation === this.generation) this.stop(); throw e; }
  }
  stop() {
    this.generation++;
    cancelAnimationFrame(this.frame);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = undefined;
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
  let talking = false, capturedSpeech = false;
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
    nativeAbort?.abort(); nativeAbort = undefined;
    stopNative?.(); stopNative = undefined;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    recorder = undefined;
    requests.forEach((r) => r.abort()); requests.clear();
    mic.stop(); callbacks.level(0); callbacks.activity(false);
  };
  const fail = (error: string) => { stop(); callbacks.error(error); };
  return {
    stop,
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
          if (talking) capturedSpeech = true;
          if (!talking && recorder?.state === "recording") recorder.stop();
        });
        if (!stream || !active || generation !== current) return;
        if (engine === "native") {
          const alive = () => active && current === generation;
          const off = await listenOnMac({
            bridge: listenBridge()!, stream, language: language() || navigator.language || "en-US", alive, signal: abort.signal,
            partial: (text) => { if (alive()) callbacks.partial(text); },
            final: (text) => { if (alive()) { callbacks.partial(""); callbacks.final(text); } },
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
          const rec = recorder = new MediaRecorder(stream, { mimeType: mime });
          const chunks: Blob[] = [];
          rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
          rec.onerror = () => { if (active && current === generation) fail("Couldn't record your microphone. Please try calling again."); };
          rec.onstop = () => {
            if (!active || current !== generation) return;
            clearTimeout(maxTurn);
            if (recorder === rec) recorder = undefined;
            const shouldTranscribe = capturedSpeech;
            beginRecording(); // Keep a little leading audio so the next turn doesn't lose its first syllable.
            if (!shouldTranscribe) return;
            const request = new AbortController(); requests.add(request);
            transcriptions = transcriptions.then(async () => {
              if (!active || current !== generation) { requests.delete(request); return; }
              try {
                callbacks.partial("Transcribing…");
                const bytes = new Uint8Array(await new Blob(chunks, { type: mime }).arrayBuffer());
                let binary = "";
                for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
                if (!active || current !== generation) return;
                // Whisper takes the language alone ("gu", not "gu-IN"); none lets it detect
                const hint = whisperLanguage(language());
                const res = await voiceRequest({ kind: "listen", mime, audio: btoa(binary), ...(hint ? { language: hint } : {}) }, request.signal);
                const data = await res.json() as { text: string };
                if (active && current === generation) { callbacks.partial(""); if (data.text.trim()) callbacks.final(data.text.trim()); }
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
            const results = Array.from(e.results);
            text = results.map((r) => r[0].transcript).join(" ").trim();
            callbacks.partial(text);
            clearTimeout(timer);
            // the recogniser has already decided the words are over: answer sooner (it waited for silence itself)
            const settled = results.length > 0 && results[results.length - 1].isFinal;
            // Restart after committing so cumulative result indices cannot replay a turn.
            const finish = () => {
              if (!active || current !== generation || rec !== recognition) return;
              if (talking) { timer = setTimeout(finish, settled ? 60 : 100); return; }
              flush(); rec.onresult = null; rec.abort();
            };
            timer = setTimeout(finish, settled ? END_AFTER_FINAL_MS : END_AFTER_WORDS_MS);
          };
          rec.onspeechend = () => { /* Results, including interim results, drive the silence timer. */ };
          rec.onerror = (e) => {
            if (!active || current !== generation || rec !== recognition) return;
            if (["aborted", "no-speech"].includes(e.error)) return;
            fail(e.error === "not-allowed" || e.error === "service-not-allowed" ? "Microphone or speech access was denied. Allow it in your browser settings, then call again." : "Speech recognition isn't available right now. Try again, or choose OpenAI in Settings → Notifications → Voice.");
          };
          rec.onend = () => { if (active && current === generation) { flush(); restart = setTimeout(boot, 150); } };
          try { rec.start(); } catch { fail("Couldn't start speech recognition. Please try calling again."); }
        };
        boot();
        await started;
      } catch (e) { if (current === generation) { stop(); throw (e as Error).name === "NotAllowedError" ? new Error("Microphone access was denied. Allow the microphone in your browser or system settings, then call again.") : e; } }
    },
  };
}

/**
 * Split a reply into the pieces a service voices one at a time, so the first plays while the rest
 * are still being made: sentences and long clauses (text.ts), tiny ones ("Sure.") folded into the next.
 */
export function speechChunks(text: string): string[] {
  const chunks: string[] = [];
  for (const p of speechPieces(text, true).pieces) { if (chunks.length && chunks[chunks.length - 1].length < 24) chunks[chunks.length - 1] += ` ${p}`; else chunks.push(p); }
  // blank text is nothing to fetch (a request for it would only be refused)
  return chunks.length ? chunks : text.trim() ? [text] : [];
}

/** Used when a speaker isn't given its own (previews, tests); a call gives each of its speakers one set. */
const sharedClips = new SpeechClips<ArrayBuffer>();
type CloudEngine = "openai" | "elevenlabs" | "neural";
function fetchAudio(clips: SpeechClips<ArrayBuffer>, provider: CloudEngine, voice: string, text: string, speed?: number): Promise<ArrayBuffer> {
  // the speed is part of the audio when the service makes it, so it's part of the key
  return clips.get(`${provider}|${voice}|${speed ?? 1}|${text}`, (signal) => voiceRequest({ kind: "speak", provider, text, voice, ...(speed !== undefined && speed !== 1 ? { speed } : {}) }, signal).then((r) => r.arrayBuffer()));
}

/** After natural voices fail, this device's own voice is used for a while before they're tried again. */
export const NEURAL_RETRY_MS = 60_000;
/** How long to wait for the device to list its voices before giving up on an offline one. */
export const VOICE_DISCOVERY_MS = 1500;
let neuralDownUntil = 0;
const online = () => typeof navigator === "undefined" || navigator.onLine !== false;
/** Whether natural voices are worth trying now: online, and they haven't just failed. */
export const neuralAvailable = (now = Date.now()) => online() && now >= neuralDownUntil;
export function markNeuralDown(now = Date.now()) { neuralDownUntil = now + NEURAL_RETRY_MS; }
/** For tests: forget a past failure. */
export function resetNeuralForTests() { neuralDownUntil = 0; }

/**
 * The natural voice for this agent in this language: the one picked for it when it speaks the
 * language (or the call follows the browser), else a steady pick among that language's voices.
 */
export function neuralVoiceFor(saved: string | undefined, language: string, seed: string): string {
  if (saved && isNeuralVoice(saved) && voiceMatchesLanguage(neuralVoiceLang(saved)!, language)) return saved;
  return defaultNeuralVoice(language, seed).id;
}

export interface SpeakerOptions {
  /** fetched audio for one call: what `prepare` starts, `speak` plays, and `cancel` drops when still on its way */
  clips?: SpeechClips<ArrayBuffer>;
  /** the call's language tag ("hi-IN"), "" to follow the browser: picks voices that speak it */
  language?: () => string;
}

/**
 * `speed` and `language` are read at every reply, so a change in the middle of a call is heard on the
 * next one. The speed reaches each engine its own way (speedPlan): the service makes the audio at
 * that speed (OpenAI, natural voices, so the pitch stays), ElevenLabs plays faster, the device's own
 * voice takes it as its rate. Starting to speak stops whatever this speaker was saying; `cancel` (the
 * person talked over it) also drops every piece of audio still being made, so nothing plays late or
 * runs up a bill. Natural voices that can't be reached (offline, or the service failing) give way to
 * this device's best voice for the language, mid-reply if need be: speech never stops for it.
 */
export function createSpeaker(engine: VoiceSettings["speak"], voices: AgentSettings["voice"], seed: string, speed: () => number = () => 1, options: SpeakerOptions = {}): VoiceSpeaker {
  if (engine === "device" || engine === "neural") deviceVoices(); // Trigger asynchronous OS voice discovery before the first reply.
  const clips = options.clips ?? sharedClips;
  const language = () => speechLanguage(options.language?.() ?? "", typeof navigator === "undefined" ? undefined : navigator.language);
  let stopPlaying = () => {};
  const cloudVoice = () => engine === "neural" ? neuralVoiceFor(voices?.neural, language(), seed)
    : voices?.[engine as "openai" | "elevenlabs"] || (engine === "openai" ? OPENAI_VOICES[voiceIndex(seed, OPENAI_VOICES.length)] : ELEVEN_VOICES[voiceIndex(seed, ELEVEN_VOICES.length)].id);
  const useCloud = () => engine !== "device" && (engine !== "neural" || neuralAvailable());

  /** This device's own voice: the one picked for the agent, else the best natural-sounding one for the language. */
  const speakOnDevice = async (text: string, level: (value: number) => void, localOnly = false): Promise<void> => {
    const synthesis = window.speechSynthesis;
    if (!synthesis) throw new Error("Speech playback isn't available in this browser. Captions are still here.");
    // as the fallback for natural voices, only voices that work without the network are candidates
    const offline = () => deviceVoices().filter((v) => v.localService === true);
    let candidates = localOnly ? offline() : deviceVoices();
    if (localOnly && !deviceVoices().length) {
      // the device hasn't listed its voices yet: never fall back to the browser's default (it may be an online one)
      // hanging up (or a newer reply) after the wait ended but before this resumes must still count: the flag outlives the wait
      const op = { cancelled: false };
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const done = () => { clearTimeout(timer); synthesis.removeEventListener?.("voiceschanged", onVoices); resolve(); };
        const onVoices = () => { if (deviceVoices().length) done(); };
        synthesis.addEventListener?.("voiceschanged", onVoices);
        timer = setTimeout(done, VOICE_DISCOVERY_MS);
        stopPlaying = () => { op.cancelled = true; done(); }; // ends the wait, quietly
      });
      if (op.cancelled) return;
      candidates = offline();
    }
    if (localOnly && !candidates.length) throw new Error("This device has no offline voice for speech. Captions are still here.");
    return new Promise<void>((resolve, reject) => {
      const utterance = new SpeechSynthesisUtterance(text);
      const lang = language();
      utterance.voice = pickDeviceVoice(candidates, { lang, seed, saved: voices?.device });
      utterance.lang = utterance.voice?.lang || lang;
      utterance.rate = speedPlan("device", speed()).utteranceRate ?? 1;
      let interval: ReturnType<typeof setInterval> | undefined, finished = false;
      const end = (error?: Error) => {
        if (finished) return;
        finished = true; clearInterval(interval); level(0);
        utterance.onstart = utterance.onboundary = null; // a late event must not start level updates again
        if (error) reject(error); else resolve();
      };
      // the browser's speech queue is emptied too, so nothing queued behind it starts after a barge-in
      stopPlaying = () => { end(); window.speechSynthesis.cancel(); };
      // Web Speech exposes word boundaries, not PCM. Use a quiet estimated mouth envelope.
      utterance.onstart = () => { if (finished) return; let t = 0; interval = setInterval(() => level(0.2 + 0.55 * Math.abs(Math.sin(++t * 1.7))), 90); };
      utterance.onboundary = () => level(0.85);
      utterance.onend = () => end();
      utterance.onerror = (e) => end(["canceled", "interrupted"].includes(e.error) ? undefined : new Error("Couldn't play the voice. Check your device's speech settings."));
      window.speechSynthesis.speak(utterance);
    });
  };

  return {
    cancel() { stopPlaying(); stopPlaying = () => {}; clips.abortPending(); },
    prepare(text) {
      if (!useCloud() || !text.trim()) return;
      const voice = cloudVoice(), plan = speedPlan(engine as CloudEngine, speed());
      // the first two pieces are enough to start; later ones are fetched while those play
      speechChunks(text).slice(0, 2).forEach((chunk) => void fetchAudio(clips, engine as CloudEngine, voice, chunk, plan.requestSpeed).catch(() => {}));
    },
    async speak(text, level) {
      stopPlaying();
      if (!useCloud()) return speakOnDevice(text, level, engine === "neural");
      const cloud = engine as CloudEngine;
      const controller = new AbortController();
      let context: AudioContext | undefined, frame = 0;
      let source: AudioBufferSourceNode | undefined, finish: (() => void) | undefined;
      stopPlaying = () => { controller.abort(); try { source?.stop(); } catch { /* not started yet */ } source?.disconnect(); finish?.(); cancelAnimationFrame(frame); level(0); void context?.close().catch(() => {}); };
      const pieces = speechChunks(text);
      let played = 0;
      try {
        // Create/resume before awaiting the network so previews work with autoplay policies.
        context = new AudioContext();
        await context.resume();
        if (controller.signal.aborted) return;
        const ctx = context;
        const voice = cloudVoice();
        const plan = speedPlan(cloud, speed());
        const analyser = ctx.createAnalyser(); analyser.fftSize = 512;
        analyser.connect(ctx.destination);
        const data = new Float32Array(analyser.fftSize);
        const tick = () => { analyser.getFloatTimeDomainData(data); level(Math.min(1, Math.sqrt(data.reduce((sum, v) => sum + v * v, 0) / data.length) * 5)); frame = requestAnimationFrame(tick); };
        await playPieces({
          pieces,
          signal: controller.signal,
          fetch: (piece) => fetchAudio(clips, cloud, voice, piece, plan.requestSpeed),
          play: async (clip, signal) => {
            // decodeAudioData detaches its input, and the cached copy may be played again
            const buffer = await ctx.decodeAudioData(clip.slice(0));
            if (signal.aborted) return;
            const node = source = ctx.createBufferSource(); node.buffer = buffer; node.playbackRate.value = clampSpeed(plan.playbackRate);
            node.connect(analyser);
            await new Promise<void>((resolve) => { finish = resolve; node.onended = () => resolve(); node.start(); if (!frame) tick(); });
            node.disconnect();
            if (source === node) source = undefined;
            played++;
          },
        });
      } catch (e) {
        if (controller.signal.aborted) return;
        if (engine !== "neural") throw e;
        // natural voices failed: the rest of this reply, and the next minute of them, use this device's voice
        markNeuralDown();
        cancelAnimationFrame(frame);
        const rest = pieces.slice(played).join(" ");
        if (rest) return speakOnDevice(rest, level, true);
      }
      finally { cancelAnimationFrame(frame); level(0); if (context?.state !== "closed") await context?.close().catch(() => {}); }
    },
  };
}
