import type { LiveBridge, LiveNow } from "../voice/macWork.ts";

/**
 * A task that runs on their own Mac is tried with them there, in a live session: the one with this
 * agent when it's on, else one started by their click, in their chat with it. The Mac app decides all
 * of it and its picker is where they choose what's shared. Every session begins with the agent only
 * watching, and what it may do is settled as its request begins: so the try waits until they've chosen
 * Together on the bar, and until the session has the key that shows the sentence came from this app.
 */
export const NOT_HERE = "Open the Bubble AI app on your Mac to try this one";
export const CHOOSE_TOGETHER = "Choose Together on the bar to start";
export type LiveFor = { channelId: string } | { cancelled: true } | { why: string };

/** How long their choosing may take before it's given up on. */
const WAIT_MS = 5 * 60_000;

/** The agent may work in their apps, and the server knows this session is this app's. */
const ready = (s: LiveNow) => s.mode === "together" && !s.paused && !!s.work;

/**
 * The session with this agent, once it can do the task: "over" when it ended first, "late" when they never
 * chose, "stopped" when they gave up on the try. `waiting` hears whether it's their choice that's missing.
 */
function until(bridge: LiveBridge, agentId: string, ms: number, waiting: (forThem: boolean) => void, signal?: AbortSignal): Promise<LiveNow | "over" | "late" | "stopped"> {
  return new Promise((resolve) => {
    let done = false;
    let seen = false;
    let off = () => {};
    const end = (how: LiveNow | "over" | "late" | "stopped") => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      off();
      waiting(false);
      resolve(how);
    };
    const stop = () => end("stopped");
    const hear = (s: LiveNow | null) => {
      if (done) return;
      if (s?.agentId !== agentId) return seen ? end("over") : undefined;
      seen = true;
      if (ready(s)) return end(s);
      waiting(s.mode !== "together" || s.paused);
    };
    const timer = setTimeout(() => end("late"), ms);
    if (signal?.aborted) return stop();
    signal?.addEventListener("abort", stop);
    off = bridge.onState(hear);
    bridge.state().then(hear, () => {});
    if (done) off();
  });
}

export async function liveFor(o: { agentId: string; agentName: string; dm: () => Promise<string>; bridge: LiveBridge | undefined; waiting?: (forThem: boolean) => void; signal?: AbortSignal; waitMs?: number }): Promise<LiveFor> {
  const { bridge } = o;
  if (!bridge) return { why: NOT_HERE };
  const can = await bridge.status().catch(() => null);
  if (can && !can.ok) return { why: can.why ? `${can.why}.` : "This computer can't do that right now." };
  const wait = async (): Promise<LiveFor> => {
    const on = await until(bridge, o.agentId, o.waitMs ?? WAIT_MS, o.waiting ?? (() => {}), o.signal);
    if (on === "stopped") return { cancelled: true };
    if (on === "over") return { why: "Sharing stopped, so it wasn't tried." };
    return on === "late" ? { why: `${CHOOSE_TOGETHER}, then try again.` } : { channelId: on.channelId };
  };
  const now = await bridge.state().catch(() => null);
  if (now?.agentId === o.agentId) return wait();
  const channelId = await o.dm();
  const started = await bridge.start({ agentId: o.agentId, agentName: o.agentName, channelId, mention: false, voice: false }).catch(() => ({ why: "It couldn't start. Try again" }));
  if (!started) return { why: "Click Bubble AI's window, then try again." };
  // "needs": macOS hasn't allowed it, and the app has said so itself
  if ("cancelled" in started || "needs" in started) return { cancelled: true };
  if ("why" in started) return { why: `${started.why}.` };
  return wait();
}
