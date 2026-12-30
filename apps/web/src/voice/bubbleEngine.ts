/** What makes Bubble's own voice (bubbleVoice.ts): Phonon, run by the page. By itself, as the iPhone app's page (phoneVoice.ts) needs nothing else. */
import { BUBBLE_VOICES, VOICE_MODEL } from "@bubble-ai/core/src/bubble-voices.ts";
import type { PhononTTS } from "phonon-tts";

/** Its pace is set as it's loaded: less is faster. Measured on one paragraph; past this the words blur. */
const PACE: [number, number][] = [[0.9, 0.25], [1.1, 0], [1.4, -0.3], [Infinity, -0.5]];
export const paceOf = (speed: number) => PACE.find(([upTo]) => speed < upTo)![1];

export type Engine = Pick<PhononTTS, "stream" | "sampleRate" | "dispose">;
const file = (name: string) => new URL(`/voice-model/${VOICE_MODEL}/${name}`, location.href).href;
export async function loadEngine(pace: number): Promise<Engine> {
  const { PhononTTS } = await import("phonon-tts");
  return PhononTTS.load({
    lang: "en",
    rewrites: "all",
    conditions: { duration_delta: pace },
    model: { weights: { q8: file("model.q8.gguf") }, tokenizer: file("tokenizer.json"), config: file("config.json"), voices: Object.fromEntries(BUBBLE_VOICES.map((v) => [v.id, file(v.file.name)])), defaultVoice: BUBBLE_VOICES[0].id },
  });
}
