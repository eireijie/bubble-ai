import { describe, expect, it, vi } from "vitest";
import { createSpeaker } from "../src/voice/providers.ts";
import { findVoice, pickDeviceVoice, rankVoices, type VoiceInfo } from "../src/voice/voices.ts";

// The English voices as the desktop app lists them on a Mac: the id is the name.
const v = (name: string, lang = "en-US"): VoiceInfo => ({ name, lang, voiceURI: name, localService: true });
const jokes = ["Albert", "Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos", "Fred", "Good News", "Jester", "Junior", "Kathy", "Organ", "Ralph", "Superstar", "Trinoids", "Whisper", "Wobble", "Zarvox"];
const old = ["Eddy", "Flo", "Grandma", "Grandpa", "Reed", "Rocko", "Sandy", "Shelley"];
const mac = [
  ...jokes.map((n) => v(n)),
  ...old.flatMap((n) => [v(`${n} (English (United States))`), v(`${n} (English (United Kingdom))`, "en-GB")]),
  v("Aman", "en-IN"), v("Daniel", "en-GB"), v("Karen", "en-AU"), v("Moira", "en-IE"), v("Rishi", "en-IN"), v("Samantha"), v("Tara", "en-IN"), v("Tessa", "en-ZA"),
].sort((a, b) => a.voiceURI.localeCompare(b.voiceURI));
const auto = (seed: string, voices = mac, language = "en-US") => pickDeviceVoice(voices, { language, seed })!.name;

describe("automatic voice", () => {
  it("gives every agent a normal voice, and not all the same one", () => {
    const got = ["harry", "juno", "nova", "test", "max", "sam"].map((n) => auto(n));
    for (const name of got) expect(["Samantha", "Daniel", "Karen"]).toContain(name);
    expect(new Set(got).size).toBeGreaterThan(1);
    expect(auto("harry")).toBe(auto("harry"));
  });
  it("recommends in the order it chooses from, old robotic voices after the normal ones", () => {
    const names = rankVoices(mac, "en-US").map((x) => x.name);
    expect(names.slice(0, 3)).toEqual(["Samantha", "Daniel", "Karen"]);
    for (const joke of jokes) expect(names).not.toContain(joke);
    expect(names.findIndex((n) => n.startsWith("Eddy"))).toBeGreaterThan(names.indexOf("Tara"));
  });
  it("puts the person's region first and prefers an installed better voice", () => {
    expect(rankVoices(mac, "en-GB")[0].name).toBe("Daniel");
    expect(rankVoices(mac, "en-IN")[0].name).toBe("Rishi");
    const better = [...mac, v("Ava (Premium)")];
    for (const n of ["harry", "max", "sam"]) expect(auto(n, better)).toBe("Ava (Premium)");
  });
  it("speaks with a joke voice only when there is nothing else", () => {
    expect(auto("harry", [v("Zarvox")])).toBe("Zarvox");
    expect(pickDeviceVoice([], { language: "en-US", seed: "harry" })).toBeNull();
  });
});

describe("the picked voice", () => {
  it("is used, even a joke one", () => expect(pickDeviceVoice(mac, { language: "en-US", seed: "harry", saved: "Bells" })!.name).toBe("Bells"));
  it("is found when it was picked on an iPhone", () => {
    expect(findVoice(mac, "com.apple.voice.compact.en-US.Samantha")?.name).toBe("Samantha");
    expect(findVoice(mac, "com.apple.eloquence.en-GB.Eddy")?.lang).toBe("en-GB");
    expect(findVoice(mac, "com.apple.voice.premium.en-US.Zoe")).toBeUndefined();
  });
  it("is waited for when the system hasn't listed its voices yet", async () => {
    let listed: VoiceInfo[] = [], changed: (() => void) | undefined;
    const speak = vi.fn((u: { onend?: () => void }) => u.onend?.());
    vi.stubGlobal("window", { speechSynthesis: { getVoices: () => listed, speak, cancel: vi.fn(), addEventListener: (_: string, fn: () => void) => { changed = fn; }, removeEventListener: () => {} } });
    vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(public text: string) {} });
    const speaking = createSpeaker("device", { device: "Karen" }, "harry").speak("Hello", () => {});
    expect(speak).not.toHaveBeenCalled();
    listed = mac; changed!();
    await speaking;
    expect((speak.mock.calls[0][0] as unknown as { voice: VoiceInfo }).voice.name).toBe("Karen");
    vi.unstubAllGlobals();
  });
});
