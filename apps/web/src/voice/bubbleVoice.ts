/**
 * Bubble's own voice, for any agent: it speaks here, on this device, with no account and no key
 * (packages/core/src/bubble-voices.ts). The first sound comes within a tenth of a second or so, and
 * it plays through the page, so the microphone's echo cancellation takes it out.
 */
import { BUBBLE_VOICES, type AgentSettings } from "@bubble-ai/core";
import { api } from "../api.ts";
import { loadEngine, paceOf, type Engine } from "./bubbleEngine.ts";
import { SpeechOutput } from "./output.ts";
import type { VoiceSpeaker } from "./providers.ts";
import { voiceIndex } from "./text.ts";

export type BubbleStatus = { state: "none" | "getting" | "ready" | "failed"; got: number; total: number; error?: string };
export const BUBBLE_VOICE_CHOICES: { id: string; name: string; about: string }[] = BUBBLE_VOICES.map(({ id, name, about }) => ({ id, name, about }));

/** The voice an agent speaks with: the picked one, else one of the first four by its handle, so it keeps it and others tend to differ. */
export const bubbleVoice = (voices: AgentSettings["voice"], handle: string): string =>
  BUBBLE_VOICES.some((v) => v.id === voices?.bubble) ? voices!.bubble! : BUBBLE_VOICES[voiceIndex(handle, 4)].id;

/** It speaks English. Anything else is left to the device's own voices. */
export function speaksIt(text: string, language: string): boolean {
  if (language && !/^en\b/i.test(language)) return false;
  const letters = text.match(/\p{L}/gu) ?? [];
  return !letters.length || letters.filter((l) => /\p{Script=Latin}/u.test(l)).length / letters.length > 0.8;
}

/** What it works with, so tests can bring their own. */
export const parts = {
  load: loadEngine,
  status: () => api<BubbleStatus>("POST", "/api/voice/model"),
  context: () => new AudioContext({ sampleRate: 24_000 }),
};

/** It's let go after this long without a word: it holds a couple of hundred megabytes. */
const IDLE_MS = 5 * 60_000;
/** A reply waits this long for it to be ready, then the device's voice says it. */
const WAIT_MS = 5000;
const ASK_MS = 700;

let engine: { pace: number; ready: Promise<Engine> } | null = null;
const output = new SpeechOutput(() => parts.context());
/** From a tap or a key: its sound may play from now on. */
export const wakeBubbleVoice = () => output.wake();
let idle: ReturnType<typeof setTimeout> | undefined;

function letGo() {
  const was = engine;
  engine = null;
  void was?.ready.then((e) => e.dispose(), () => {});
}
function used() {
  clearTimeout(idle);
  idle = setTimeout(letGo, IDLE_MS);
}
/** For tests: as if it had never spoken. */
export function resetBubbleVoice() { clearTimeout(idle); letGo(); output.close(); }

async function modelThere() {
  for (;;) {
    const s = await parts.status();
    if (s.state === "ready") return;
    if (s.state === "failed") throw new Error(s.error ?? "Bubble's voice isn't available");
    await new Promise((r) => setTimeout(r, ASK_MS));
  }
}

/** Get it ready to speak at this speed: downloaded by the hub (once, ever), then loaded here. */
export function warmBubbleVoice(speed = 1): Promise<Engine> {
  used();
  const pace = paceOf(speed);
  if (engine?.pace === pace) return engine.ready;
  void engine?.ready.then((e) => e.dispose(), () => {});
  const ready = modelThere().then(() => parts.load(pace));
  const mine = (engine = { pace, ready });
  // the next reply tries again
  ready.catch(() => { if (engine === mine) engine = null; });
  return ready;
}

/** A speaker with Bubble's voice. `other` says it when this one can't: another language, still downloading, or a device that can't run it. */
export function bubbleSpeaker(voice: string, o: { speed: () => number; language: () => string; other: () => VoiceSpeaker }): VoiceSpeaker {
  let stop = () => {};
  let through = true;
  return {
    get throughPage() { return through; },
    cancel() { stop(); stop = () => {}; },
    prepare() { void warmBubbleVoice(o.speed()).catch(() => {}); },
    async speak(text, level) {
      stop();
      const ended = new AbortController();
      const playing = new Set<AudioBufferSourceNode>();
      let other: VoiceSpeaker | undefined, frame = 0;
      let finish = () => {};
      const quiet = new Promise<void>((resolve) => { finish = resolve; });
      stop = () => {
        ended.abort();
        for (const s of playing) try { s.stop(); } catch { /* it hadn't begun */ }
        playing.clear();
        cancelAnimationFrame(frame);
        level(0);
        other?.cancel();
        finish();
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tts = speaksIt(text, o.language())
        ? await Promise.race([warmBubbleVoice(o.speed()).catch(() => null), quiet.then(() => null), new Promise<null>((r) => { timer = setTimeout(() => r(null), WAIT_MS); })]).finally(() => clearTimeout(timer))
        : null;
      if (ended.signal.aborted) return;
      through = !!tts;
      if (!tts) return (other = o.other()).speak(text, level);
      const using = output.use();
      const ctx = await Promise.race([using, quiet.then(() => null)]);
      if (!ctx) return void using.then(() => output.done(), () => {});
      if (ended.signal.aborted) return output.done();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.connect(ctx.destination);
      const data = new Float32Array(analyser.fftSize);
      const tick = () => { analyser.getFloatTimeDomainData(data); let sum = 0; for (const v of data) sum += v * v; level(Math.min(1, Math.sqrt(sum / data.length) * 5)); frame = requestAnimationFrame(tick); };
      let at = 0;
      try {
        for await (const pcm of tts.stream(text, { voice, signal: ended.signal })) {
          if (ended.signal.aborted) return;
          const buffer = ctx.createBuffer(1, pcm.length, tts.sampleRate);
          buffer.getChannelData(0).set(pcm);
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(analyser);
          // a little ahead of now, so a busy moment isn't heard as a gap
          at = Math.max(at, ctx.currentTime + 0.08);
          source.start(at);
          at += buffer.duration;
          playing.add(source);
          source.onended = () => playing.delete(source);
          if (!frame) tick();
        }
        // what's been made is still being heard
        const left = (at - ctx.currentTime) * 1000;
        if (left > 0) await Promise.race([quiet, new Promise<void>((r) => setTimeout(r, left))]);
      } catch (e) {
        if (!ended.signal.aborted) throw e;
      } finally {
        cancelAnimationFrame(frame);
        analyser.disconnect();
        output.done();
        if (!ended.signal.aborted) level(0);
        used();
      }
    },
  };
}
