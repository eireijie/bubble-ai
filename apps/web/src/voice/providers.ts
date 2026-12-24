import type { AgentSettings } from "@bubble-ai/core";
import { getToken } from "../api.ts";
import { voiceIndex } from "./text.ts";
import { pickDeviceVoice, voicesListed } from "./voices.ts";
import { MIC_NEEDS_SECURE, micAvailable, planListening, type ListenEngine, type ListenPlan } from "./engine.ts";
import { listenBridge, listenOnMac } from "./native.ts";

export interface VoiceSettings {
  listen: "device" | "openai";
  speak: "device" | "openai" | "elevenlabs";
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
  let finishStarting: (() => void) | undefined;
  let transcriptions = Promise.resolve();
  const requests = new Set<AbortController>();
  const stop = () => {
    active = false; generation++;
    clearTimeout(timer); clearTimeout(restart); clearTimeout(maxTurn); clearInterval(idleRecording);
    talking = false; capturedSpeech = false;
    if (recognition) { recognition.onstart = recognition.onend = recognition.onresult = recognition.onerror = null; recognition.abort(); recognition = undefined; }
    finishStarting?.(); finishStarting = undefined;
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
            bridge: listenBridge()!, stream, language: language() || navigator.language || "en-US", alive,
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
                const res = await voiceRequest({ kind: "listen", mime, audio: btoa(binary) }, request.signal);
                const data = await res.json() as { text: string };
                // an empty one too: it ends the turn the sound began
                if (active && current === generation) { callbacks.partial(""); callbacks.final(data.text.trim()); }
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

/** Split a reply into sentences so the first can play while the rest are still being made. */
export function speechChunks(text: string): string[] {
  const parts = text.match(/\S[\s\S]*?(?:[.!?…]+["')\]]*(?=\s|$)|$)/g)?.map((p) => p.trim()).filter(Boolean) ?? [];
  const chunks: string[] = [];
  // fold tiny pieces ("Sure.") into the next so playback doesn't stutter between requests
  for (const p of parts) { if (chunks.length && chunks[chunks.length - 1].length < 24) chunks[chunks.length - 1] += ` ${p}`; else chunks.push(p); }
  return chunks.length ? chunks : [text];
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

/** The online voice an agent speaks with: the picked one, else one of its own by its handle. */
export function cloudVoice(engine: "openai" | "elevenlabs", voices: AgentSettings["voice"], seed: string): string {
  return voices?.[engine] || (engine === "openai" ? OPENAI_VOICES[voiceIndex(seed, OPENAI_VOICES.length)] : ELEVEN_VOICES[voiceIndex(seed, ELEVEN_VOICES.length)].id);
}

/** `speed` is read at every reply, so a change in the middle of a call is heard on the next one. */
export function createSpeaker(engine: VoiceSettings["speak"], voices: AgentSettings["voice"], seed: string, speed: () => number = () => 1): VoiceSpeaker {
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
        return new Promise<void>((resolve, reject) => {
          const utterance = new SpeechSynthesisUtterance(text);
          utterance.voice = pickDeviceVoice(deviceVoices(), { language: navigator.language, seed, saved: voices?.device });
          utterance.rate = 1.03 * speed();
          let interval: ReturnType<typeof setInterval> | undefined, finished = false;
          const end = (error?: Error) => {
            if (finished) return;
            finished = true; clearInterval(interval); level(0);
            if (error) reject(error); else resolve();
          };
          cancelCurrent = () => { end(); window.speechSynthesis.cancel(); };
          // Web Speech exposes word boundaries, not PCM. Use a quiet estimated mouth envelope.
          utterance.onstart = () => { let t = 0; interval = setInterval(() => level(0.2 + 0.55 * Math.abs(Math.sin(++t * 1.7))), 90); };
          utterance.onboundary = () => level(0.85);
          utterance.onend = () => end();
          utterance.onerror = (e) => end(["canceled", "interrupted"].includes(e.error) ? undefined : new Error("Couldn't play the voice. Check your device's speech settings."));
          window.speechSynthesis.speak(utterance);
        });
      }
      const controller = new AbortController();
      let context: AudioContext | undefined, source: AudioBufferSourceNode | undefined, frame = 0;
      let finish: (() => void) | undefined;
      cancelCurrent = () => { controller.abort(); source?.stop(); finish?.(); cancelAnimationFrame(frame); level(0); void context?.close().catch(() => {}); };
      try {
        // Create/resume before awaiting the network so previews work with autoplay policies.
        context = new AudioContext();
        await context.resume();
        if (controller.signal.aborted) return;
        const voice = cloudVoice(engine, voices, seed);
        const chunks = speechChunks(text);
        const analyser = context.createAnalyser(); analyser.fftSize = 512;
        analyser.connect(context.destination);
        const data = new Float32Array(analyser.fftSize);
        const tick = () => { analyser.getFloatTimeDomainData(data); level(Math.min(1, Math.sqrt(data.reduce((sum, v) => sum + v * v, 0) / data.length) * 5)); frame = requestAnimationFrame(tick); };
        let next = fetchAudio(engine, voice, chunks[0]);
        for (let i = 0; i < chunks.length; i++) {
          const current = next;
          // fetch the next sentence while this one plays, so there's no gap between them
          if (i + 1 < chunks.length) { next = fetchAudio(engine, voice, chunks[i + 1]); next.catch(() => {}); }
          // decodeAudioData detaches its input, and the cached copy may be played again
          const buffer = await context.decodeAudioData((await current).slice(0));
          if (controller.signal.aborted) return;
          source = context.createBufferSource(); source.buffer = buffer; source.playbackRate.value = speed();
          source.connect(analyser);
          await new Promise<void>((resolve) => { finish = resolve; source!.onended = () => resolve(); source!.start(); if (!frame) tick(); });
          if (controller.signal.aborted) return;
        }
      } catch (e) { if (!controller.signal.aborted) throw e; }
      finally { cancelAnimationFrame(frame); level(0); if (context?.state !== "closed") await context?.close().catch(() => {}); }
    },
  };
}
