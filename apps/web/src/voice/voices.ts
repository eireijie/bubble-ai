/**
 * Pure helpers for choosing a natural-sounding voice, setting speaking speed, and handling
 * speech languages. No browser APIs in here, so everything is easy to test.
 */

/** The bits of a speech-synthesis voice these helpers look at (a real SpeechSynthesisVoice fits). */
export interface VoiceLike {
  name: string;
  lang: string;
  voiceURI: string;
  localService?: boolean;
  default?: boolean;
}

/* ---------- robotic voices ---------- */

/** The bare name of a voice: lower-case, without a trailing "(English (US))" or "(Premium)". */
export function bareVoiceName(name: string): string {
  return name.replace(/\s*\(.*$/s, "").trim().toLowerCase();
}

/** Old macOS novelty / MacinTalk voices: fun for a demo, bad for a conversation. */
const ROBOTIC_NAMES = new Set([
  "albert", "bad news", "bahh", "bells", "boing", "bubbles", "cellos", "deranged", "good news",
  "hysterical", "jester", "organ", "pipe organ", "superstar", "trinoids", "whisper", "wobble", "zarvox",
  "fred", "junior", "ralph", "kathy", "princess", "agnes", "bruce", "vicki",
]);
/** Low-quality speech engines, spotted in the voice's name or id. */
const ROBOTIC_ENGINE = /espeak|compact|mbrola|pico/i;
/** Words that mark a neural / high-quality voice. */
const QUALITY = /neural|natural|online|enhanced|premium|siri|wavenet|google/i;

/** True for novelty voices and low-quality engines. */
export function isRoboticVoice(v: VoiceLike): boolean {
  return ROBOTIC_NAMES.has(bareVoiceName(v.name)) || ROBOTIC_ENGINE.test(v.name) || ROBOTIC_ENGINE.test(v.voiceURI);
}

/* ---------- language matching ---------- */

const baseLang = (tag: string) => tag.trim().toLowerCase().replace(/_/g, "-").split("-")[0] ?? "";
const fullLang = (tag: string) => tag.trim().toLowerCase().replace(/_/g, "-");

/** True when the voice speaks the language (base language, "en-GB" matches "en-US"). An empty language matches everything. */
export function voiceMatchesLanguage(voiceLang: string, lang: string): boolean {
  if (!lang.trim()) return true;
  return baseLang(voiceLang) === baseLang(lang);
}

/* ---------- ranking ---------- */

/**
 * Higher is better. Weights:
 *   +100 neural/natural/online/enhanced/premium/siri/wavenet/google in name or id
 *    -20 Apple "eloquence" voices
 *  -1000 robotic (so they sort last when kept)
 *   +150 exact language tag match, +40 same base language: a person who picked English (UK)
 *        hears a British voice before a better-sounding American one; quality ranks within a region
 *     +2 runs on the device, +1 the system default
 */
export function voiceScore(v: VoiceLike, lang: string): number {
  let s = 0;
  if (QUALITY.test(v.name) || QUALITY.test(v.voiceURI)) s += 100;
  if (/eloquence/i.test(v.voiceURI)) s -= 20;
  if (isRoboticVoice(v)) s -= 1000;
  if (lang.trim()) {
    if (fullLang(v.lang) === fullLang(lang)) s += 150;
    else if (voiceMatchesLanguage(v.lang, lang)) s += 40;
  }
  if (v.localService) s += 2;
  if (v.default) s += 1;
  return s;
}

/**
 * The best voices for a language, best first. Robotic voices are dropped unless `includeRobotic`
 * (then they come last). Voices for the language come first; if none speak it, all are ranked.
 * Ties keep their original order, and voices with the same bare name appear once.
 */
export function rankVoices<T extends VoiceLike>(voices: T[], lang: string, o: { includeRobotic?: boolean; limit?: number } = {}): T[] {
  const pool = o.includeRobotic ? voices : voices.filter((v) => !isRoboticVoice(v));
  const inLang = pool.filter((v) => voiceMatchesLanguage(v.lang, lang));
  const use = inLang.length ? inLang : pool;
  const ranked = use
    .map((v, i) => ({ v, i, s: voiceScore(v, lang) }))
    .sort((a, b) => b.s - a.s || a.i - b.i);
  const seen = new Set<string>();
  const out: T[] = [];
  for (const { v } of ranked) {
    const key = bareVoiceName(v.name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return o.limit !== undefined ? out.slice(0, Math.max(0, o.limit)) : out;
}

function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/**
 * The voice an agent speaks with on this device: the saved one if it still exists (even a robotic
 * one, the person chose it), else a stable pick among the top 3 for the language so each agent
 * gets its own voice. Null when there are no voices.
 */
export function pickDeviceVoice<T extends VoiceLike>(voices: T[], o: { lang: string; seed: string; saved?: string }): T | null {
  if (!voices.length) return null;
  if (o.saved) {
    const hit = voices.find((v) => v.voiceURI === o.saved);
    if (hit) return hit;
  }
  let top = rankVoices(voices, o.lang, { limit: 3 });
  if (!top.length) top = rankVoices(voices, o.lang, { includeRobotic: true, limit: 3 });
  return top.length ? top[hashSeed(o.seed) % top.length]! : null;
}

/* ---------- speed ---------- */

export const MIN_SPEED = 0.75;
export const MAX_SPEED = 2;
export const DEFAULT_SPEED = 1;
/** The quick-pick speeds shown to people. */
export const SPEED_PRESETS = [0.9, 1, 1.15, 1.3, 1.5] as const;
export const SPEED_STEP = 0.05;

/** Any value → a speed in range, on the 0.05 grid. Not a finite number → 1. */
export function clampSpeed(n: unknown): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return DEFAULT_SPEED;
  const c = Math.min(MAX_SPEED, Math.max(MIN_SPEED, n));
  return Number((Math.round(c / SPEED_STEP) * SPEED_STEP).toFixed(2));
}

/** "1x", "1.15x", "0.75x", "2x" */
export const speedLabel = (n: number) => `${Number(n.toFixed(2))}x`;

export type SpeakEngine = "device" | "openai" | "elevenlabs" | "neural";

/**
 * How each speaker applies the speed. Neural and OpenAI take it in the request; ElevenLabs audio
 * is sped up in the browser; the device voice uses the utterance rate.
 */
export function speedPlan(engine: SpeakEngine, speed: number): { requestSpeed?: number; playbackRate: number; utteranceRate?: number } {
  const s = clampSpeed(speed);
  switch (engine) {
    case "neural": case "openai": return { requestSpeed: s, playbackRate: 1 };
    case "elevenlabs": return { playbackRate: s };
    case "device": return { playbackRate: 1, utteranceRate: s };
  }
}

/* ---------- languages ---------- */

/** The two-letter code Whisper wants ("en-US" → "en"); empty means auto-detect. */
export function whisperLanguage(tag: string): string {
  const m = /^([a-z]{2})(?:[-_]|$)/i.exec(tag.trim());
  return m ? m[1]!.toLowerCase() : "";
}

/** The language tag for listening and speaking: the person's choice, else the browser's, else US English. */
export function speechLanguage(pref: string, browser?: string): string {
  return pref.trim() || browser?.trim() || "en-US";
}

const SAMPLES: Record<string, (name: string) => string> = {
  en: (n) => `Hi, I'm ${n}. This is how I'll sound on our calls.`,
  es: (n) => `Hola, soy ${n}. Así sonaré en nuestras llamadas.`,
  hi: (n) => `नमस्ते, मैं ${n} हूँ। हमारी कॉल पर मेरी आवाज़ ऐसी होगी।`,
  gu: (n) => `નમસ્તે, હું ${n} છું. આપણા કૉલ પર મારો અવાજ આવો હશે.`,
  fr: (n) => `Bonjour, je suis ${n}. Voici ma voix pendant nos appels.`,
  de: (n) => `Hallo, ich bin ${n}. So klinge ich in unseren Anrufen.`,
  pt: (n) => `Olá, eu sou ${n}. É assim que vou soar nas nossas chamadas.`,
  ja: (n) => `こんにちは、${n}です。通話ではこんな声でお話しします。`,
  ko: (n) => `안녕하세요, ${n}입니다. 통화에서는 이런 목소리로 말할게요.`,
  zh: (n) => `你好，我是${n}。通话时我的声音就是这样。`,
  ar: (n) => `مرحبًا، أنا ${n}. هكذا سيكون صوتي في مكالماتنا.`,
  it: (n) => `Ciao, sono ${n}. Ecco come suonerò nelle nostre chiamate.`,
};

/** A short friendly line to preview a voice in the person's language (English when unknown). */
export function sampleText(lang: string, agentName: string): string {
  return (SAMPLES[baseLang(lang)] ?? SAMPLES.en!)(agentName);
}
