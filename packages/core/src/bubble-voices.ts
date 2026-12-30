/**
 * Bubble's own voice: Phonon by Gradium (Apache 2.0), which speaks on the person's own computer with no
 * account and no key, for any agent. The hub gets these files once and keeps them (voice-model.ts); the
 * app speaks with them (apps/web/src/voice/bubbleVoice.ts). Each is pinned to one version by its
 * fingerprint, so a changed file is never used. The model speaks English.
 */
export interface VoiceFile {
  /** what the hub calls it: /voice-model/<VOICE_MODEL>/<name> */
  name: string;
  url: string;
  bytes: number;
  sha256: string;
}
/** Goes up when the files change, so nobody mixes two versions. */
export const VOICE_MODEL = "phonon-31m-en-1";
const MODEL_FILES: VoiceFile[] = [
  { name: "config.json", url: "https://huggingface.co/gradium/phonon-31m-en/resolve/a924866d9e6e2ad91fc3c797d3ef28587f021026/config.json", bytes: 4634, sha256: "b5d0f88353638370d94035b7d73d7d6577c0554d78f8d7ecfd40490aae39ae85" },
  { name: "tokenizer.json", url: "https://huggingface.co/gradium/phonon-31m-en/resolve/a924866d9e6e2ad91fc3c797d3ef28587f021026/tokenizer.json", bytes: 277967, sha256: "691a00068fa7b989f2f3e5ae5daa2d1a5bb319f2d5360deafcfb19a8bb6e7936" },
  { name: "model.q8.gguf", url: "https://huggingface.co/gradium/phonon-31m-en/resolve/a924866d9e6e2ad91fc3c797d3ef28587f021026/model.q8.gguf", bytes: 64512352, sha256: "a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae" },
];

/** The voices to pick from; "Automatic" gives an agent one of the first four. */
export const BUBBLE_VOICES = [
  { id: "hadley", name: "Hadley", about: "Warm", file: { name: "hadley.safetensors", url: "https://huggingface.co/gradium/phonon-voices/resolve/6eb682034a8b7ddf8b0cc14664975b93f1bcb403/voices/bXwrkHhURL1VFJdG.safetensors", bytes: 256136, sha256: "a879938aa9a2df0a8220bdadef88137929f71e887bd91e7db205bd5fa11661d2" } },
  { id: "trevor", name: "Trevor", about: "Upbeat", file: { name: "trevor.safetensors", url: "https://huggingface.co/gradium/phonon-voices/resolve/6eb682034a8b7ddf8b0cc14664975b93f1bcb403/voices/0zLApsZfVLLNaEGl.safetensors", bytes: 256136, sha256: "dc1341c8937af5534e6bbcc5c0fc5e7c10312229b59061228074f93683fe2261" } },
  { id: "juniper", name: "Juniper", about: "Cheerful", file: { name: "juniper.safetensors", url: "https://huggingface.co/gradium/phonon-voices/resolve/6eb682034a8b7ddf8b0cc14664975b93f1bcb403/voices/NIWIOv5vTi5eRMj8.safetensors", bytes: 256136, sha256: "444378eb06b7c492b86e8fc7d13e4db1a3c0cf3e68891a960bf6f0a41a13ef35" } },
  { id: "hugh", name: "Hugh", about: "Soft, British", file: { name: "hugh.safetensors", url: "https://huggingface.co/gradium/phonon-voices/resolve/6eb682034a8b7ddf8b0cc14664975b93f1bcb403/voices/YyKcxPG7iIgS3jsK.safetensors", bytes: 256136, sha256: "3169d74b47a54d1eb15e4c243f56393abe9fe90c7e1c308ecf96ee67618b152a" } },
  { id: "delia", name: "Delia", about: "Calm", file: { name: "delia.safetensors", url: "https://huggingface.co/gradium/phonon-voices/resolve/6eb682034a8b7ddf8b0cc14664975b93f1bcb403/voices/nGzMHMPAWGaJFHOo.safetensors", bytes: 256136, sha256: "a0c3dcb91b2247eca56536be9ae8e8becc1c807b1136c5fe101552d6a155b24a" } },
  { id: "miles", name: "Miles", about: "Deep", file: { name: "miles.safetensors", url: "https://huggingface.co/gradium/phonon-voices/resolve/6eb682034a8b7ddf8b0cc14664975b93f1bcb403/voices/d9XCyhjo4JhkHF1d.safetensors", bytes: 256136, sha256: "eab20e4f159b48cfbc01b1885804e24f681f80e7a64f909182763a4e3361bee8" } },
  { id: "bryony", name: "Bryony", about: "Relaxed, British", file: { name: "bryony.safetensors", url: "https://huggingface.co/gradium/phonon-voices/resolve/6eb682034a8b7ddf8b0cc14664975b93f1bcb403/voices/gfP44RlHwr2kEwk7.safetensors", bytes: 256136, sha256: "bcc207a73b7885e45b49ab633d3377a10158292e3a7cef9cd6764ad107f1cb9b" } },
  { id: "easton", name: "Easton", about: "Crisp", file: { name: "easton.safetensors", url: "https://huggingface.co/gradium/phonon-voices/resolve/6eb682034a8b7ddf8b0cc14664975b93f1bcb403/voices/LMDIYE0Oa377Qh6Z.safetensors", bytes: 256136, sha256: "45c582673cb20edb04ddcca2b5a8865ddfb0a82599efadb269021e87d20fbdd4" } },
] as const satisfies readonly { id: string; name: string; about: string; file: VoiceFile }[];
export type BubbleVoice = (typeof BUBBLE_VOICES)[number]["id"];

/** Smart Turn by pipecat-ai (BSD-2, code and model): tells by the sound whether someone has finished talking (apps/web/src/voice/tone). */
export const TONE_FILE: VoiceFile = { name: "smart-turn-v3.2-cpu.onnx", url: "https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx", bytes: 8679182, sha256: "2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f" };

export const VOICE_FILES: VoiceFile[] = [...MODEL_FILES, TONE_FILE, ...BUBBLE_VOICES.map((v) => v.file)];
