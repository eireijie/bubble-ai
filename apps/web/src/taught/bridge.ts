import type { Recording } from "@bubble-ai/core/src/taught.ts";

/** A task shown on this Mac, as the Mac app hands it over once its person pressed Done. Its pictures are JPEG bytes by step id: each from just before its step, private boxes blanked, none when pictures stay on this computer. */
export interface TaughtHere {
  agentId: string;
  agentName: string;
  recording: Recording;
  images: Record<string, Uint8Array>;
}

/**
 * Teaching a task on this computer's own screen (apps/desktop/src/teach.cjs). The Mac app decides all
 * of it: a page only asks, what is recorded is chosen in the app's own picker, and nothing is handed
 * over before Done.
 */
export interface TeachBridge {
  /** `why`: why this computer can't, in a few words ("Not on Windows yet") */
  status(): Promise<{ ok: boolean; why?: string }>;
  /**
   * Opens the app's picker; answers once it's recording. `needs`: macOS hasn't allowed it and the app
   * has said so itself; null: no real click or key in this window asked for it. `whose`: who records it (older apps don't look).
   */
  start(options: { agentId: string; agentName: string; whose?: string }): Promise<{ id: number } | { cancelled: true } | { needs: true } | { why: string } | null>;
  /** End it: its person is offered what was recorded so far, by the app itself. */
  stop(): Promise<void>;
  /** Done was pressed. One that came while no page was listening is handed to the next that does, if it's `whose` it is. */
  onDone(fn: (taught: TaughtHere) => void, whose?: string): () => void;
  /** It's over and nothing comes of it: thrown away, or there was nothing in it. */
  onOver(fn: (over: { why?: string }) => void): () => void;
}
