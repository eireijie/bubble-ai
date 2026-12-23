import { describe, expect, it } from "vitest";
import {
  DEFAULT_SPEED, MAX_SPEED, MIN_SPEED, SPEED_PRESETS, clampSpeed, isRoboticVoice, pickDeviceVoice, rankVoices,
  sampleText, speechLanguage, speedLabel, speedPlan, voiceMatchesLanguage, voiceScore, whisperLanguage,
  type SpeakEngine, type VoiceLike,
} from "../src/voice/voices.ts";

const v = (name: string, lang = "en-US", extra: Partial<VoiceLike> = {}): VoiceLike => ({ name, lang, voiceURI: `uri:${name}:${lang}`, ...extra });

describe("isRoboticVoice", () => {
  const novelty = ["albert", "bad news", "bahh", "bells", "boing", "bubbles", "cellos", "deranged", "good news", "hysterical", "jester", "organ", "pipe organ", "superstar", "trinoids", "whisper", "wobble", "zarvox", "fred", "junior", "ralph", "kathy", "princess", "agnes", "bruce", "vicki"];
  it.each(novelty)("flags %s", (n) => {
    expect(isRoboticVoice(v(n))).toBe(true);
    expect(isRoboticVoice(v(n[0]!.toUpperCase() + n.slice(1) + " (English (US))"))).toBe(true);
  });
  it("flags low-quality engines by name or id", () => {
    expect(isRoboticVoice(v("English espeak"))).toBe(true);
    expect(isRoboticVoice({ name: "Samantha", lang: "en-US", voiceURI: "com.apple.voice.compact.en-US.Samantha" })).toBe(true);
    expect(isRoboticVoice(v("Tessa (Compact)"))).toBe(true);
    expect(isRoboticVoice(v("mbrola en1"))).toBe(true);
    expect(isRoboticVoice(v("Pico TTS"))).toBe(true);
  });
  it("leaves good voices alone", () => {
    for (const n of ["Samantha", "Daniel", "Ava (Premium)", "Google US English", "Whispering Pines"]) expect(isRoboticVoice(v(n))).toBe(false);
  });
});

describe("voiceScore and rankVoices", () => {
  it.each(["Ava (Enhanced)", "Zoe (Premium)", "Siri Voice 1", "Aria Online (Natural)", "Jenny Neural", "Google US English"])("%s outranks a plain voice", (n) => {
    expect(voiceScore(v(n), "en-US")).toBeGreaterThan(voiceScore(v("Plain"), "en-US"));
  });
  it("puts plain above eloquence", () => {
    const eloq = { name: "Reed", lang: "en-US", voiceURI: "com.apple.eloquence.en-US.Reed" };
    expect(voiceScore(v("Plain"), "en-US")).toBeGreaterThan(voiceScore(eloq, "en-US"));
  });
  it("ranks quality first, then plain", () => {
    const list = [v("Plain"), v("Ava (Premium)"), v("Aria Online (Natural)")];
    expect(rankVoices(list, "en-US").map((x) => x.name)).toEqual(["Ava (Premium)", "Aria Online (Natural)", "Plain"]);
  });
  it("drops robotic voices, or puts them last when asked", () => {
    const list = [v("Zarvox"), v("Plain"), v("Fred")];
    expect(rankVoices(list, "en-US").map((x) => x.name)).toEqual(["Plain"]);
    expect(rankVoices(list, "en-US", { includeRobotic: true }).map((x) => x.name)).toEqual(["Plain", "Zarvox", "Fred"]);
  });
  it("prefers the language, exact region first, and falls back when none match", () => {
    const list = [v("Thomas", "fr-FR"), v("Daniel", "en-GB"), v("Sam", "en-US")];
    expect(rankVoices(list, "en-US").map((x) => x.name)).toEqual(["Sam", "Daniel"]);
    expect(rankVoices(list, "ja-JP").map((x) => x.name)).toEqual(["Thomas", "Daniel", "Sam"]);
    expect(rankVoices(list, "").map((x) => x.name)).toHaveLength(3);
  });
  it("keeps original order on ties, de-duplicates by bare name, and limits", () => {
    const list = [v("B"), v("A"), v("Ava (Premium)"), v("Ava (Enhanced)"), v("Ava")];
    const names = rankVoices(list, "en-US").map((x) => x.name);
    expect(names.filter((n) => n.startsWith("Ava"))).toEqual(["Ava (Premium)"]);
    expect(names.indexOf("B")).toBeLessThan(names.indexOf("A"));
    expect(rankVoices(list, "en-US", { limit: 2 })).toHaveLength(2);
  });
  it("gives small bonuses to local and default voices", () => {
    expect(voiceScore(v("X", "en-US", { localService: true }), "en-US")).toBeGreaterThan(voiceScore(v("X"), "en-US"));
    expect(voiceScore(v("X", "en-US", { default: true }), "en-US")).toBeGreaterThan(voiceScore(v("X"), "en-US"));
  });
});

describe("pickDeviceVoice", () => {
  const list = [v("Ava (Premium)"), v("Aria Online (Natural)"), v("Zoe (Enhanced)"), v("Plain"), v("Zarvox")];
  it("returns null for no voices", () => expect(pickDeviceVoice([], { lang: "en-US", seed: "a" })).toBeNull());
  it("uses the saved voice, even a robotic one", () => {
    expect(pickDeviceVoice(list, { lang: "en-US", seed: "a", saved: list[4]!.voiceURI })).toBe(list[4]);
  });
  it("ignores a saved voice that is gone", () => {
    expect(pickDeviceVoice(list, { lang: "en-US", seed: "a", saved: "nope" })).not.toBeNull();
  });
  it("is stable per seed and stays in the top 3", () => {
    const top3 = rankVoices(list, "en-US", { limit: 3 });
    const seen = new Set<string>();
    for (const seed of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
      const a = pickDeviceVoice(list, { lang: "en-US", seed })!;
      expect(pickDeviceVoice(list, { lang: "en-US", seed })).toBe(a);
      expect(top3).toContain(a);
      seen.add(a.name);
    }
    expect(seen.size).toBeGreaterThan(1);
  });
  it("still picks something when every voice is robotic", () => {
    expect(pickDeviceVoice([v("Zarvox")], { lang: "en-US", seed: "a" })?.name).toBe("Zarvox");
  });
});

describe("voiceMatchesLanguage", () => {
  it("matches on the base language, ignoring case and _ vs -", () => {
    expect(voiceMatchesLanguage("en_GB", "en-US")).toBe(true);
    expect(voiceMatchesLanguage("EN-us", "en")).toBe(true);
    expect(voiceMatchesLanguage("fr-FR", "en-US")).toBe(false);
  });
  it("matches everything for an empty language", () => expect(voiceMatchesLanguage("fr-FR", "")).toBe(true));
});

describe("speed", () => {
  it("clamps and rounds", () => {
    expect(clampSpeed(0.5)).toBe(MIN_SPEED);
    expect(clampSpeed(3)).toBe(MAX_SPEED);
    expect(clampSpeed(NaN)).toBe(1);
    expect(clampSpeed(Infinity)).toBe(1);
    expect(clampSpeed("1.2")).toBe(1);
    expect(clampSpeed(undefined)).toBe(1);
    expect(clampSpeed(1.149)).toBe(1.15);
    expect(clampSpeed(1.151)).toBe(1.15);
    expect(clampSpeed(1.3)).toBe(1.3);
    expect(String(clampSpeed(1.1500000002))).toBe("1.15");
    expect(DEFAULT_SPEED).toBe(1);
  });
  it("presets are in range and unchanged by clamping", () => {
    for (const p of SPEED_PRESETS) { expect(p).toBeGreaterThanOrEqual(MIN_SPEED); expect(p).toBeLessThanOrEqual(MAX_SPEED); expect(clampSpeed(p)).toBe(p); }
  });
  it("labels", () => {
    expect(speedLabel(1)).toBe("1x");
    expect(speedLabel(1.15)).toBe("1.15x");
    expect(speedLabel(0.75)).toBe("0.75x");
    expect(speedLabel(2)).toBe("2x");
  });
  it.each([0.75, 1, 1.5, 2])("speedPlan at %s", (s) => {
    expect(speedPlan("neural", s)).toEqual({ requestSpeed: s, playbackRate: 1 });
    expect(speedPlan("openai", s)).toEqual({ requestSpeed: s, playbackRate: 1 });
    expect(speedPlan("elevenlabs", s)).toEqual({ playbackRate: s });
    expect(speedPlan("device", s)).toEqual({ playbackRate: 1, utteranceRate: s });
  });
  it("clamps before planning", () => {
    for (const e of ["device", "openai", "elevenlabs", "neural"] as SpeakEngine[]) {
      const p = speedPlan(e, 9);
      expect(p.requestSpeed ?? p.utteranceRate ?? p.playbackRate).toBe(2);
    }
  });
});

describe("languages", () => {
  it("whisperLanguage", () => {
    expect(whisperLanguage("en-US")).toBe("en");
    expect(whisperLanguage("zh-CN")).toBe("zh");
    expect(whisperLanguage("gu-IN")).toBe("gu");
    expect(whisperLanguage("pt_BR")).toBe("pt");
    expect(whisperLanguage("FR")).toBe("fr");
    expect(whisperLanguage("")).toBe("");
    expect(whisperLanguage("x!")).toBe("");
  });
  it("speechLanguage", () => {
    expect(speechLanguage("gu-IN", "en-GB")).toBe("gu-IN");
    expect(speechLanguage("", "en-GB")).toBe("en-GB");
    expect(speechLanguage("")).toBe("en-US");
    expect(speechLanguage("", "")).toBe("en-US");
  });
  it("sampleText per language, keeping the name verbatim", () => {
    const tags = ["en", "es", "hi", "gu", "fr", "de", "pt", "ja", "ko", "zh", "ar", "it"];
    const seen = new Set<string>();
    for (const t of tags) {
      const s = sampleText(`${t}-XX`, "Nova & Co");
      expect(s).toContain("Nova & Co");
      seen.add(s.replace("Nova & Co", ""));
    }
    expect(seen.size).toBe(tags.length);
    expect(sampleText("en-US", "Nova")).toBe("Hi, I'm Nova. This is how I'll sound on our calls.");
  });
  it("falls back to English", () => {
    expect(sampleText("sw-KE", "Nova")).toBe(sampleText("en-US", "Nova"));
    expect(sampleText("", "Nova")).toBe(sampleText("en", "Nova"));
  });
});
