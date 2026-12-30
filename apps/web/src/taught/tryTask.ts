import type { TaughtTryStarted } from "@bubble-ai/core";
import { saidBy } from "./keeper.ts";
import type { LiveFor } from "./liveFor.ts";

/**
 * "Try it all" and "Try this step". The hub runs what it holds, so their changes go up first. A task on
 * their own Mac needs them in a live session, and starts when the page sends the hub's sentence as
 * their own message in that chat.
 */
export interface TryDeps {
  /** their changes, onto the hub */
  flush(): Promise<boolean>;
  post(body: { step?: string; inputs?: Record<string, string>; channelId?: string }): Promise<TaughtTryStarted>;
  say(channelId: string, text: string): Promise<void>;
  /** the live session for this task's agent, starting one (only for a task on their Mac) */
  live(): Promise<LiveFor>;
}

export type TryOutcome =
  | { started: TaughtTryStarted }
  /** they said no to sharing: nothing happens */
  | { cancelled: true }
  | { why: string }
  /** the try waits for its sentence, which couldn't be sent: send it again */
  | { started: TaughtTryStarted; unsent: { channelId: string; text: string } };

export async function tryTask(o: { mine: boolean; step?: string; inputs: Record<string, string> }, deps: TryDeps): Promise<TryOutcome> {
  // the live session first: the Mac app only starts one straight after their click
  let channelId: string | undefined;
  if (o.mine) {
    const live = await deps.live();
    if (!("channelId" in live)) return live;
    channelId = live.channelId;
  }
  if (!(await deps.flush())) return { why: "Your last change isn't kept yet. Put it right, then try." };
  let started: TaughtTryStarted;
  try {
    const inputs = Object.keys(o.inputs).length ? o.inputs : undefined;
    started = await deps.post({ ...(o.step ? { step: o.step } : {}), ...(inputs ? { inputs } : {}), ...(channelId ? { channelId } : {}) });
  } catch (e) {
    return { why: saidBy(e) };
  }
  if (!started.say) return { started };
  try {
    await deps.say(started.channelId, started.say);
  } catch {
    return { started, unsent: { channelId: started.channelId, text: started.say } };
  }
  return { started };
}
