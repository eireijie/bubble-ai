/**
 * Whether someone has finished talking, by how it sounded. Words alone miss four in ten pauses in the
 * middle of a thought ("I was hoping…"); with this it's one in twenty (docs/voice.md). It runs here, on
 * this device, on the sound of the call as it is: nothing is kept past the last eight seconds, or sent.
 */
import { TONE_FILE, VOICE_MODEL } from "@bubble-ai/core";
import { LENGTH, RATE } from "./features.ts";
import type { Answer, Ask } from "./worker.ts";

export interface Tone {
  /** what the microphone gave, 16 kHz */
  add(pcm: ArrayBuffer): void;
  /** 0 (in the middle of something) to 1 (done), for what was heard up to now; null when it can't say, or not in time */
  done(): Promise<number | null>;
  stop(): void;
}
/** An answer later than this is no use any more. */
const LATE_MS = 1200;
/** On a computer where it takes this long, twice running, the wait for it costs more than it gives. */
const SLOW_MS = 700;
/** After this much quiet, what comes is a new thought: what was said before it doesn't count towards how it ends. */
const NEW_AFTER = 2.5 * RATE;
const QUIET = 0.004;

export const toneParts = {
  worker: (): Pick<Worker, "postMessage" | "terminate" | "onmessage" | "onerror"> => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
  model: () => new URL(`/voice-model/${VOICE_MODEL}/${TONE_FILE.name}`, location.href).href,
};

export function listenToTone(): Tone {
  const sound = new Float32Array(LENGTH);
  let length = 0, quiet = 0, next = 0, slow = 0, over = false, able = true;
  const waiting = new Map<number, (done: number | null) => void>();
  const none = () => { able = false; for (const answer of waiting.values()) answer(null); waiting.clear(); };
  let worker: ReturnType<typeof toneParts.worker> | null = null;
  try {
    worker = toneParts.worker();
    worker.onmessage = ({ data }: MessageEvent<Answer>) => {
      if ("ready" in data) { if (!data.ready) none(); return; }
      const answer = waiting.get(data.id);
      waiting.delete(data.id);
      answer?.(data.done);
    };
    worker.onerror = none;
    worker.postMessage({ load: toneParts.model() } satisfies Ask);
  } catch { none(); }
  return {
    add(pcm) {
      const x = new Int16Array(pcm);
      let loud = 0;
      for (const v of x) loud += (v / 32768) ** 2;
      if (Math.sqrt(loud / x.length) < QUIET) quiet += x.length;
      else { if (quiet > NEW_AFTER) length = 0; quiet = 0; }
      if (length + x.length > LENGTH) { sound.copyWithin(0, length + x.length - LENGTH, length); length = LENGTH - x.length; }
      for (let i = 0; i < x.length; i++) sound[length + i] = x[i]! / 32768;
      length += x.length;
    },
    done() {
      if (!able || over || !length || !worker) return Promise.resolve(null);
      // one at a time is enough: an older question is about a pause that's over
      for (const [id, answer] of waiting) { answer(null); waiting.delete(id); }
      const id = ++next;
      const from = performance.now(), took = () => { slow = performance.now() - from > SLOW_MS ? slow + 1 : 0; if (slow >= 2) none(); };
      return new Promise((resolve) => {
        const timer = setTimeout(() => { waiting.delete(id); resolve(null); took(); }, LATE_MS);
        waiting.set(id, (done) => { clearTimeout(timer); resolve(done); if (done !== null) took(); });
        worker!.postMessage({ id, sound: sound.slice(0, length) } satisfies Ask);
      });
    },
    stop() { over = true; none(); worker?.terminate(); worker = null; },
  };
}
