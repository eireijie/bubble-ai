/** Natural (neural) voices that need no API key, shared by the hub (allowlist) and the apps (picker). */
export interface NeuralVoice { id: string; name: string; lang: string; gender: "female" | "male" }

const v = (id: string, gender: "female" | "male"): NeuralVoice => {
  const [a, b, rest] = id.split("-");
  return { id, name: rest!.replace(/Neural$/, ""), lang: `${a}-${b}`, gender };
};

export const NEURAL_VOICES: readonly NeuralVoice[] = [
  v("en-US-AriaNeural", "female"), v("en-US-JennyNeural", "female"), v("en-US-GuyNeural", "male"), v("en-US-AndrewNeural", "male"),
  v("en-US-EmmaNeural", "female"), v("en-US-BrianNeural", "male"), v("en-US-AvaNeural", "female"),
  v("en-GB-SoniaNeural", "female"), v("en-GB-RyanNeural", "male"), v("en-GB-LibbyNeural", "female"),
  v("es-ES-ElviraNeural", "female"), v("es-ES-AlvaroNeural", "male"),
  v("hi-IN-SwaraNeural", "female"), v("hi-IN-MadhurNeural", "male"),
  v("gu-IN-DhwaniNeural", "female"), v("gu-IN-NiranjanNeural", "male"),
  v("fr-FR-DeniseNeural", "female"), v("fr-FR-HenriNeural", "male"),
  v("de-DE-KatjaNeural", "female"), v("de-DE-ConradNeural", "male"),
  v("pt-BR-FranciscaNeural", "female"), v("pt-BR-AntonioNeural", "male"),
  v("ja-JP-NanamiNeural", "female"), v("ja-JP-KeitaNeural", "male"),
  v("ko-KR-SunHiNeural", "female"), v("ko-KR-InJoonNeural", "male"),
  v("zh-CN-XiaoxiaoNeural", "female"), v("zh-CN-YunxiNeural", "male"),
  v("ar-SA-ZariyahNeural", "female"), v("ar-SA-HamedNeural", "male"),
  v("it-IT-ElsaNeural", "female"), v("it-IT-DiegoNeural", "male"),
];

export function isNeuralVoice(id: string): boolean {
  return NEURAL_VOICES.some((x) => x.id === id);
}

/** Voices for a language tag: exact match first, else the same base language, else none. "" means English (US). */
export function neuralVoicesFor(lang: string): NeuralVoice[] {
  const tag = (lang.trim() || "en-US").replace(/_/g, "-").toLowerCase();
  const exact = NEURAL_VOICES.filter((x) => x.lang.toLowerCase() === tag);
  if (exact.length) return exact;
  const base = tag.split("-")[0];
  return NEURAL_VOICES.filter((x) => x.lang.toLowerCase().split("-")[0] === base);
}

/** A stable pick for a language: the same seed (say an agent id) always gets the same voice. */
export function defaultNeuralVoice(lang: string, seed = ""): NeuralVoice {
  const list = neuralVoicesFor(lang);
  const pool = list.length ? list : neuralVoicesFor("en-US");
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (Math.imul(hash, 31) + seed.charCodeAt(i)) >>> 0;
  return pool[hash % pool.length]!;
}

export function neuralVoiceLang(id: string): string | undefined {
  return NEURAL_VOICES.find((x) => x.id === id)?.lang;
}
