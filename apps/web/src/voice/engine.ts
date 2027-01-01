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
/** The microphone was refused. The call answers this one with how to allow it here (micHelp). */
export const MIC_DENIED = "Microphone access was denied. Allow the microphone in your browser or system settings, then call again.";
/**
 * Whether an error already says what to do, so the call shows it instead of help about the microphone. All do
 * but a refusal: with no microphone, or OpenAI out of reach, "allow the microphone" sends people the wrong way.
 */
export const explainsItself = (error: string) => !!error && !/\bdenied\b/i.test(error);

/** What went wrong opening the microphone, in words that say what to do. */
export function micError(e: unknown): Error {
  const name = (e as { name?: string } | null)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return new Error(MIC_DENIED);
  if (name === "NotFoundError" || name === "OverconstrainedError") return new Error("No microphone was found. Plug one in, or pick one in your system's sound settings, then try again.");
  if (name === "NotReadableError" || name === "AbortError") return new Error("Your microphone is busy in another app, or stopped working. Close the other app or plug the microphone in again, then try again.");
  // ours say it in words already; a browser's own don't
  return e instanceof Error && name === "Error" ? e : new Error("Couldn't open your microphone. Try again.");
}

/** What a browser's speech recognition error means for the person on the call. */
export function recognitionError(code: string): string {
  if (code === "not-allowed" || code === "service-not-allowed") return "Microphone or speech access was denied. Allow it in your browser settings, then call again.";
  if (code === "audio-capture") return "No microphone could be heard. Check that one is plugged in and that no other app uses it, then try again.";
  if (code === "network") return "This browser listens over the internet and couldn't reach it. Check your connection, then try again.";
  if (code === "language-not-supported") return "This browser can't listen in the call's language. Pick another language under Calls, or choose OpenAI listening in Settings → Voice.";
  return "Speech recognition isn't available right now. Try again, or choose OpenAI listening in Settings → Voice.";
}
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
