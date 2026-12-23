import { useSyncExternalStore } from "react";
import { SPEED_PRESETS, clampSpeed, speedLabel } from "./voices.ts";

export { speedLabel };

/** What a person sets for their own calls (the agent panel › More). Kept on this device. */
export interface CallPrefs {
  /** playback speed of the agent's voice, 1 is normal */
  speed: number;
  /** a language tag for listening ("fr-FR"), empty to follow the browser */
  language: string;
  /** show the "Reading main.ts" line while the agent works */
  showActivity: boolean;
  /** show what you both say under the call bar; off, the words still land in the chat as messages */
  showTranscript: boolean;
}
export const DEFAULT_CALL_PREFS: CallPrefs = { speed: 1, language: "", showActivity: true, showTranscript: false };
/** The quick-pick speeds (any value from 0.75 to 2 is allowed). */
export const SPEEDS: readonly number[] = SPEED_PRESETS;
/** The languages a call can listen for; "" follows the browser (Auto-detect). */
export const LANGUAGES: [string, string][] = [["", "Auto-detect"], ["en-US", "English (US)"], ["en-GB", "English (UK)"], ["es-ES", "Spanish"], ["hi-IN", "Hindi"], ["gu-IN", "Gujarati"], ["fr-FR", "French"], ["de-DE", "German"], ["pt-BR", "Portuguese"], ["ja-JP", "Japanese"], ["ko-KR", "Korean"], ["zh-CN", "Mandarin"], ["ar-SA", "Arabic"], ["it-IT", "Italian"]];
/** A saved language only counts when it is one of the list above. */
const validLanguage = (l: unknown): string => (typeof l === "string" && LANGUAGES.some(([tag]) => tag === l) ? l : "");
const KEY = "wisp-call-prefs";
let cache: CallPrefs | null = null;
const listeners = new Set<() => void>();

export function callPrefs(): CallPrefs {
  if (cache) return cache;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<CallPrefs>;
    cache = {
      speed: clampSpeed(raw.speed),
      language: validLanguage(raw.language),
      showActivity: raw.showActivity !== false,
      showTranscript: raw.showTranscript === true,
    };
  } catch { cache = { ...DEFAULT_CALL_PREFS }; }
  return cache;
}
export function setCallPrefs(patch: Partial<CallPrefs>) {
  const next = { ...callPrefs(), ...patch };
  cache = { ...next, speed: clampSpeed(next.speed), language: validLanguage(next.language) };
  try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* private window: the choice lasts until reload */ }
  listeners.forEach((l) => l());
}
/** Tests only: forget the in-memory copy so the next read goes back to localStorage. */
export function resetCallPrefsForTests() { cache = null; }
const subscribeCallPrefs = (cb: () => void) => (listeners.add(cb), () => { listeners.delete(cb); });
const defaultCallPrefs = () => DEFAULT_CALL_PREFS;
export function useCallPrefs(): CallPrefs {
  return useSyncExternalStore(subscribeCallPrefs, callPrefs, defaultCallPrefs);
}

/** The line under the timer for each phase. `paused` is a call that was running and lost its microphone. */
export function phaseLabel(phase: string, paused: boolean): string {
  if (paused) return "Paused";
  switch (phase) {
    case "connecting": return "Calling…";
    case "muted": return "Muted";
    case "listening": case "hearing": return "Listening";
    case "thinking": return "Thinking";
    case "working": return "Working";
    case "speaking": return "Speaking";
    default: return "Can't connect";
  }
}

export function clock(seconds: number) { return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`; }
