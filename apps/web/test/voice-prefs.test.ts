import { beforeEach, describe, expect, it, vi } from "vitest";
import { LANGUAGES, SPEEDS, callPrefs, resetCallPrefsForTests, setCallPrefs, speedLabel } from "../src/voice/prefs.ts";

const KEY = "wisp-call-prefs";
let store: Record<string, string>;
beforeEach(() => {
  store = {};
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, val: string) => { store[k] = val; },
  });
  resetCallPrefsForTests();
});

describe("call prefs", () => {
  it("lists all 14 languages in order", () => {
    expect(LANGUAGES.map(([t]) => t)).toEqual(["", "en-US", "en-GB", "es-ES", "hi-IN", "gu-IN", "fr-FR", "de-DE", "pt-BR", "ja-JP", "ko-KR", "zh-CN", "ar-SA", "it-IT"]);
    expect(LANGUAGES.find(([t]) => t === "zh-CN")![1]).toBe("Mandarin");
  });
  it("re-exports presets and label", () => {
    expect([...SPEEDS]).toEqual([0.9, 1, 1.15, 1.3, 1.5]);
    expect(speedLabel(1.3)).toBe("1.3x");
  });
  it("defaults when nothing is stored", () => {
    expect(callPrefs()).toMatchObject({ speed: 1, language: "" });
  });
  it("round-trips speed and language", () => {
    setCallPrefs({ speed: 1.3, language: "gu-IN" });
    resetCallPrefsForTests();
    expect(callPrefs()).toMatchObject({ speed: 1.3, language: "gu-IN" });
  });
  it("clamps a stored speed and rejects garbage", () => {
    store[KEY] = JSON.stringify({ speed: 5 });
    expect(callPrefs().speed).toBe(2);
    resetCallPrefsForTests();
    store[KEY] = JSON.stringify({ speed: "fast" });
    expect(callPrefs().speed).toBe(1);
  });
  it("rejects an unknown stored language", () => {
    store[KEY] = JSON.stringify({ language: "xx-YY" });
    expect(callPrefs().language).toBe("");
  });
  it("clamps and validates on save", () => {
    setCallPrefs({ speed: 9, language: "klingon" });
    expect(callPrefs()).toMatchObject({ speed: 2, language: "" });
    expect(JSON.parse(store[KEY]!)).toMatchObject({ speed: 2, language: "" });
  });
  it("survives a throwing localStorage", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); } });
    resetCallPrefsForTests();
    expect(callPrefs().speed).toBe(1);
    expect(() => setCallPrefs({ speed: 1.5 })).not.toThrow();
    expect(callPrefs().speed).toBe(1.5);
  });
});
