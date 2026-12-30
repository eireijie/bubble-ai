/**
 * Bubble's own voice for the iPhone app. iOS runs it inside WebKit only, so the app opens this page
 * (phone-voice.html) in a web view nobody sees, tells it what to say, and plays the sound itself
 * (BubbleVoice.swift): that way the call's echo cancellation takes it out of the microphone.
 */
import { loadEngine, paceOf, type Engine } from "./bubbleEngine.ts";

/** What the page tells the app: a bit of sound for `id`, 16-bit samples as base64. */
export type PhoneSound = { id: number; rate: number; sound: string };

/** 16-bit samples, the lowest byte first, as text a message to the app can carry. */
export function soundText(pcm: Float32Array): string {
  const bytes = new DataView(new ArrayBuffer(pcm.length * 2));
  pcm.forEach((v, i) => bytes.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, v)) * 32767), true));
  let text = "";
  for (let i = 0; i < bytes.byteLength; i++) text += String.fromCharCode(bytes.getUint8(i));
  return btoa(text);
}

export function phoneVoice(tell: (sound: PhoneSound) => void, make: (pace: number) => Promise<Engine> = loadEngine) {
  let engine: { pace: number; ready: Promise<Engine> } | null = null;
  const saying = new Map<number, AbortController>();
  const load = (speed: number) => {
    const pace = paceOf(speed);
    if (engine?.pace !== pace) {
      void engine?.ready.then((e) => e.dispose(), () => {});
      const mine = (engine = { pace, ready: make(pace) });
      // the next try loads it again
      mine.ready.catch(() => { if (engine === mine) engine = null; });
    }
    return engine!.ready;
  };
  return {
    /** Resolves once it can speak at this speed. The app sees to it that the hub has the model first. */
    async load(speed: number) { await load(speed); },
    /** Resolves once all of its sound has been handed over, or it was stopped. */
    async say(id: number, text: string, voice: string, speed: number) {
      const ended = new AbortController();
      saying.set(id, ended);
      try {
        const tts = await load(speed);
        if (ended.signal.aborted) return;
        for await (const pcm of tts.stream(text, { voice, signal: ended.signal })) {
          if (ended.signal.aborted) return;
          tell({ id, rate: tts.sampleRate, sound: soundText(pcm) });
        }
      } catch (e) {
        if (!ended.signal.aborted) throw e;
      } finally { saying.delete(id); }
    },
    stop(id: number) { saying.get(id)?.abort(); },
  };
}

const app = (globalThis as { webkit?: { messageHandlers?: { voice?: { postMessage(sound: PhoneSound): unknown } } } }).webkit?.messageHandlers?.voice;
if (app) Object.assign(globalThis, { phoneVoice: phoneVoice((sound) => { app.postMessage(sound); }) });
