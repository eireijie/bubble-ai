/**
 * Asking to share this Mac from the page, and the few words the page says about it. The Mac app
 * decides everything and opens its own picker; this only asks, and says why not.
 */
import { create } from "zustand";
import type { Agent } from "@bubble-ai/core";
import { LAYER } from "../components/layers.ts";
import { liveBridge } from "./macWork.ts";

/** A note stays this long. */
export const NOTE_MS = 6000;
export const useLiveNote = create<{ text: string }>(() => ({ text: "" }));
let noteTimer: ReturnType<typeof setTimeout> | undefined;
export function liveNote(text: string) {
  clearTimeout(noteTimer);
  useLiveNote.setState({ text });
  if (text) noteTimer = setTimeout(() => useLiveNote.setState({ text: "" }), NOTE_MS);
}

/** The note, at the bottom of the window, until it has been read. */
export function LiveNote() {
  const text = useLiveNote((s) => s.text);
  if (!text) return null;
  return <div role="status" className={`fixed bottom-6 left-1/2 ${LAYER.toast} w-max max-w-[min(420px,calc(100vw-32px))] -translate-x-1/2 rounded-[12px] border border-line2 bg-float px-4 py-3 text-center text-[14px] leading-5 text-ink shadow-float`}>{text}</div>;
}

/**
 * Share this Mac with an agent: with a call ("Start live session") or without ("Share my screen"),
 * from any menu. What happens next is the Mac app's; only a refusal is said here.
 */
export async function startLive(o: { agent: Pick<Agent, "id" | "name">; channelId: string; mention: boolean; voice: boolean }, bridge = liveBridge()): Promise<void> {
  if (!bridge) return liveNote(typeof window !== "undefined" && window.wispDesktop ? "Update Bubble AI on this Mac to share your screen." : "Open Bubble AI's Mac app to share your screen.");
  liveNote("");
  const answer = await bridge.start({ agentId: o.agent.id, agentName: o.agent.name, channelId: o.channelId, mention: o.mention, voice: o.voice }).catch(() => ({ why: "Couldn't start. Try again." }));
  if (!answer) return liveNote("Click Bubble AI's window, then try again.");
  // "cancelled": they chose not to. "needs": the Mac app has already said what to turn on
  if ("why" in answer) liveNote(answer.why);
}
