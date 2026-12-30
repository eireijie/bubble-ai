/** Choosing a device voice: what "Automatic" speaks with and what is recommended, from one ranking. */
import { voiceIndex } from "./text.ts";

export interface VoiceInfo { name: string; lang: string; voiceURI: string; localService?: boolean; default?: boolean }

// The macOS joke and 1980s voices: fun for a demo, but nobody wants one as a helper's everyday voice.
const NOVELTY = new Set(["albert", "bad news", "bahh", "bells", "boing", "bubbles", "cellos", "deranged", "good news", "hysterical", "jester", "organ", "pipe organ", "superstar", "trinoids", "whisper", "wobble", "zarvox", "fred", "junior", "ralph", "kathy", "princess", "agnes", "bruce", "vicki"]);
// Apple's old robotic "Eloquence" voices. In the desktop app the id is just the name, so they are told by name.
const ELOQUENCE = new Set(["eddy", "flo", "grandma", "grandpa", "reed", "rocko", "sandy", "shelley"]);
// The clear everyday voices that come with a Mac or iPhone, best first.
const FAMILIAR = ["samantha", "daniel", "karen", "moira", "tessa", "rishi"];

const normTag = (tag: string) => tag.replace("_", "-").toLowerCase();
const baseOf = (tag: string) => normTag(tag).split("-")[0];
/** "Eddy (English (US))" -> "eddy": the voice's own name, without the language suffix. */
export const bareVoiceName = (name: string) => name.replace(/\s*\(.*$/, "").trim().toLowerCase();

export function isNovelty(voice: Pick<VoiceInfo, "name">) { return NOVELTY.has(bareVoiceName(voice.name)) || /espeak|mbrola|pico/i.test(voice.name); }

/** 0 joke, 1 robotic, 2 normal. */
const tier = (v: VoiceInfo) => (isNovelty(v) ? 0 : ELOQUENCE.has(bareVoiceName(v.name)) || /eloquence/i.test(v.voiceURI) ? 1 : 2);
/** A downloaded better version beats the built-in one. ("compact" in an id is how Safari names every ordinary voice, so only the name counts.) */
const grade = (v: VoiceInfo) => (/premium|enhanced|siri|natural|neural/i.test(`${v.name} ${v.voiceURI}`) ? 1 : /\(compact\)/i.test(v.name) ? -1 : 0);
const familiar = (v: VoiceInfo) => { const i = FAMILIAR.indexOf(bareVoiceName(v.name)); return i < 0 ? 0 : FAMILIAR.length - i; };

/** Whether a voice speaks this language, in any region. */
export const speaksLanguage = (voice: Pick<VoiceInfo, "lang">, language: string) => baseOf(voice.lang) === baseOf(language || "en");

/** The voices for a person's language, best first, each name once. Joke voices are left out unless there is nothing else. */
export function rankVoices<T extends VoiceInfo>(voices: T[], language: string): T[] {
  const tag = normTag(language || "en"), base = baseOf(tag);
  const usable = voices.filter((v) => !isNovelty(v));
  const sameBase = usable.filter((v) => baseOf(v.lang) === base);
  const pool = sameBase.length ? sameBase : usable.length ? usable : voices;
  const key = (v: T) => [tier(v), normTag(v.lang) === tag ? 1 : 0, grade(v), familiar(v), v.localService ? 1 : 0, v.default ? 1 : 0];
  const seen = new Set<string>();
  return pool
    .map((v) => ({ v, k: key(v) }))
    .sort((a, b) => { const i = a.k.findIndex((x, n) => x !== b.k[n]); return i < 0 ? 0 : b.k[i] - a.k[i]; })
    .map((x) => x.v)
    .filter((v) => { const name = bareVoiceName(v.name); if (seen.has(name)) return false; seen.add(name); return true; });
}

/**
 * The saved voice. The same setting is used by every device, and they name voices differently
 * ("Samantha" on the desktop app, "com.apple.voice.compact.en-US.Samantha" on an iPhone), so a
 * voice picked on one is found on another by its name.
 */
export function findVoice<T extends VoiceInfo>(voices: T[], saved: string | undefined): T | undefined {
  if (!saved) return undefined;
  const exact = voices.find((v) => v.voiceURI === saved);
  if (exact) return exact;
  const name = bareVoiceName(saved.startsWith("com.apple.") ? saved.split(".").pop()! : saved);
  const region = /\.([a-z]{2}-[A-Z]{2})\./.exec(saved)?.[1];
  const same = voices.filter((v) => bareVoiceName(v.name) === name);
  return same.find((v) => region && normTag(v.lang) === normTag(region)) ?? same[0];
}

/**
 * The voice an agent speaks with here: the picked one when it speaks the language, else one of the best
 * three of the language, chosen by the agent's handle so it keeps it and others tend to differ. Never a
 * worse kind than the best. Null when the device has no voice for the language: a voice of another one
 * would read it as nonsense.
 */
export function pickDeviceVoice<T extends VoiceInfo>(voices: T[], o: { language: string; seed: string; saved?: string }): T | null {
  const picked = findVoice(voices, o.saved);
  if (picked && speaksLanguage(picked, o.language)) return picked;
  const ranked = rankVoices(voices.filter((v) => speaksLanguage(v, o.language)), o.language);
  const best = ranked.filter((v) => tier(v) === tier(ranked[0]) && grade(v) >= grade(ranked[0])).slice(0, 3);
  return best[voiceIndex(o.seed, best.length)] ?? null;
}

/** The system lists no voices for a moment after the app opens. Wait for them, but not for long. */
export function voicesListed(synthesis: SpeechSynthesis, ms = 1000): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); synthesis.removeEventListener("voiceschanged", done); resolve(); };
    const timer = setTimeout(done, ms);
    synthesis.addEventListener("voiceschanged", done);
  });
}
