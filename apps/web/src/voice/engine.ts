/** Which engine hears the person, from what actually works here. Kept free of window access so it can be tested. */
export type ListenChoice = "device" | "openai";
/** What can do the listening: what can be chosen, and the Mac app's own on-device listener. */
export type ListenEngine = ListenChoice | "native";

export interface ListenInput {
  /** what is saved in Voice settings */
  chosen: ListenChoice;
  /** running inside the desktop app (Electron has no speech service behind the browser's recognition) */
  desktop: boolean;
  /** this browser offers built-in speech recognition */
  recognition: boolean;
  /** an OpenAI key is saved */
  hasKey: boolean;
  /** the Mac app can listen on this computer (its bubble-listen helper is there) */
  native?: boolean;
}
export interface ListenPlan {
  engine: ListenEngine;
  /** set when nothing can hear the person yet: what to set up, in plain words */
  problem: string | null;
}

export const NEEDS_KEY_DESKTOP = "Bubble AI can't hear you yet. Add your OpenAI key in Settings → Voice so calls can listen.";
export const NEEDS_KEY_BROWSER = "This browser can't listen on its own. Add your OpenAI key in Settings → Voice, or open Bubble AI in Chrome or Safari.";
/** Every problem from the Mac's own listening starts like this, so the call shows it as it is. */
export const MAC_LISTEN_PROBLEM = "Calls can't listen on this Mac";
/** No microphone at all: the page is on plain http (the phone apps on a home network), where browsers turn it off. */
export const MIC_NEEDS_SECURE = "The microphone only works over a secure (https) link, and this one is plain http. Chat still works.";
/** Whether an error already says what to do, so the call shows it instead of help about the microphone. */
export const explainsItself = (error: string) => error === NEEDS_KEY_DESKTOP || error === NEEDS_KEY_BROWSER || error === MIC_NEEDS_SECURE || error.startsWith(MAC_LISTEN_PROBLEM);
/** Whether this page can reach a microphone at all. */
export const micAvailable = () => typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

export function planListening({ chosen, desktop, recognition, hasKey, native }: ListenInput): ListenPlan {
  const device = !desktop && recognition;
  // OpenAI only when a key is there; the saved choice never forces a listener that can't work
  if (chosen === "openai" && hasKey) return { engine: "openai", problem: null };
  // the Mac app listens on the Mac itself: no key, and the audio stays there
  if (desktop && native) return { engine: "native", problem: null };
  if (device) return { engine: "device", problem: null };
  if (hasKey) return { engine: "openai", problem: null };
  return { engine: chosen, problem: desktop ? NEEDS_KEY_DESKTOP : NEEDS_KEY_BROWSER };
}
