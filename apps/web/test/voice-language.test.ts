import { afterEach, describe, expect, it, vi } from "vitest";
import { createSpeaker, sampleLanguage } from "../src/voice/providers.ts";
import { setCallPrefs } from "../src/voice/prefs.ts";
import { pickDeviceVoice, type VoiceInfo } from "../src/voice/voices.ts";
import { callVoices } from "../src/voice/VoiceRow.tsx";

vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

afterEach(() => { setCallPrefs({ language: "" }); vi.unstubAllGlobals(); vi.useRealTimers(); });

const v = (name: string, lang: string): VoiceInfo => ({ name, lang, voiceURI: name, localService: true });
const english = [v("Daniel", "en-GB"), v("Samantha", "en-US")];
const french = [v("Amélie", "fr-CA"), v("Thomas", "fr-FR")];
const both = [...english, ...french];

type Said = { text: string; lang?: string; voice?: VoiceInfo | null };
/** A computer with these voices, in a browser set to `browser`; what it was told to say is written down. */
function computer(voices: VoiceInfo[], browser = "en-US", call = "") {
  setCallPrefs({ language: call });
  const said: Said[] = [];
  vi.stubGlobal("navigator", { language: browser });
  vi.stubGlobal("window", { speechSynthesis: { getVoices: () => voices, speak: (u: Said & { onend?: () => void }) => { said.push(u); u.onend?.(); }, cancel: () => {} } });
  vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(public text: string) {} });
  return said;
}
const say = (engine: "device" | "bubble", saved?: string, text = "Bonjour, comment ça va ?") => createSpeaker(engine, saved ? { device: saved } : {}, "harry").speak(text, () => {});

describe("a call in another language", () => {
  it("is read by a voice of that language, and says which language it is", async () => {
    const said = computer(both, "en-US", "fr-FR");
    await say("device");
    expect(said[0]!.voice?.name).toBe("Thomas");
    expect(said[0]!.lang).toBe("fr-FR");
  });

  it("follows the browser when the call's language is on Auto-detect", async () => {
    const said = computer(both, "fr-FR");
    await say("device");
    expect(said[0]!.voice?.name).toBe("Thomas");
    expect(said[0]!.lang).toBe("fr-FR");
  });

  it("uses the voice the person picked when it speaks the language, and not otherwise", async () => {
    let said = computer(both, "en-US", "fr-FR");
    await say("device", "Amélie");
    expect(said[0]!.voice?.name).toBe("Amélie");
    said = computer(both, "en-US", "fr-FR");
    await say("device", "Samantha");
    expect(said[0]!.voice?.name).toBe("Thomas");
    said = computer(both, "en-US", "en-US");
    await say("device", "Daniel");
    expect(said[0]!.voice?.name).toBe("Daniel");
  });

  it("is never read by an English voice: with none for the language, it says so and stays silent", async () => {
    const said = computer(english, "en-US", "fr-FR");
    await expect(say("device")).rejects.toThrow("No French voice on this device.");
    await expect(say("device", "Samantha")).rejects.toThrow("No French voice on this device.");
    expect(said).toEqual([]);
  });

  it("stays silent too when the computer lists no voices at all, though English goes to its own voice", async () => {
    let said = computer([], "en-US", "fr-FR");
    await expect(say("device")).rejects.toThrow("No French voice on this device.");
    expect(said).toEqual([]);
    said = computer([], "en-US");
    await say("device", undefined, "Hello");
    expect(said[0]!.lang).toBe("en-US");
  });

  it("is left by Bubble's voice to the device's voice for that language", async () => {
    const said = computer(both, "en-US", "fr-FR");
    await say("bubble");
    expect(said[0]!.voice?.name).toBe("Thomas");
    expect(said[0]!.lang).toBe("fr-FR");
  });

  it("is told so when Bubble's voice leaves it and the device has no such voice", async () => {
    const said = computer(english, "en-US", "de-DE");
    await expect(say("bubble", undefined, "Guten Tag")).rejects.toThrow("No German voice on this device.");
    expect(said).toEqual([]);
  });

  it("offers only voices of that language on the call", () => {
    expect(pickDeviceVoice(english, { language: "fr-FR", seed: "harry" })).toBeNull();
    expect(callVoices({ engine: "device", voices: english, language: "fr-FR", handle: "harry", saved: { device: "Samantha" } })).toEqual({ now: "", list: [] });
    const offered = callVoices({ engine: "device", voices: both, language: "fr-FR", handle: "harry", saved: { device: "Samantha" } });
    expect(offered.now).toBe("Thomas");
    expect(offered.list.map((x) => x.name)).toEqual(["Thomas", "Amélie"]);
  });
});

describe("a voice sample, which is in English", () => {
  it("is read as English even when calls are in French", async () => {
    const said = computer(both, "fr-FR", "fr-FR");
    await createSpeaker("device", {}, "harry", () => 1, () => sampleLanguage()).speak("Hello!", () => {});
    expect(said[0]!.voice?.lang).toMatch(/^en/);
    expect(said[0]!.lang).toBe("en-US");
  });

  it("plays the very voice asked for, whatever it speaks", async () => {
    const said = computer(both, "en-US", "en-US");
    await createSpeaker("device", { device: "Amélie" }, "harry", () => 1, () => sampleLanguage(french[0])).speak("Hello!", () => {});
    expect(said[0]!.voice?.name).toBe("Amélie");
  });
});
