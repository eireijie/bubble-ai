/**
 * Where speech made by the page comes out. Browsers leave an output silent that was made long after a
 * tap (Safari most of all), and then never say whether it will start. So one is kept instead of one a
 * reply, taps and keys wake it (`wake`), and nothing waits on it forever.
 */
export const SOUND_BLOCKED = "Sound is blocked on this page. Tap anywhere on the call to let it play. The captions are still here.";
/** An output that hasn't started this long after being asked to is made again, once. */
export const RESUME_MS = 2000;
/** With nothing said for this long it's put to sleep: a running one can keep the computer awake. */
export const REST_MS = 30_000;

/** Whether it settled within `ms`. */
async function within(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  try { return await Promise.race([work.then(() => true, () => true), late]); } finally { clearTimeout(timer); }
}

/** True once it runs. Never waits longer than `ms` for that. */
export async function resumeAudio(context: AudioContext, ms = RESUME_MS): Promise<boolean> {
  if (context.state === "running") return true;
  await within(Promise.resolve(context.resume()), ms);
  // "interrupted" is Safari's, during a phone call
  return !["suspended", "interrupted", "closed"].includes(context.state as string);
}

export class SpeechOutput {
  private context?: AudioContext;
  private timer?: ReturnType<typeof setTimeout>;
  private resting?: Promise<unknown>;
  private users = 0;
  constructor(private make: () => AudioContext) {}

  /** The output, running. Say `done()` when it has been used. */
  async use(): Promise<AudioContext> {
    this.users++;
    clearTimeout(this.timer);
    try {
      const kept = this.context;
      // one that never finishes going to sleep is made again like one that doesn't wake
      const slept = !this.resting || (await within(this.resting, RESUME_MS));
      if (slept && kept && kept.state !== "closed" && (await resumeAudio(kept))) return kept;
      // another reply may have made one meanwhile
      if (!this.context || this.context === kept) { void kept?.close().catch(() => {}); this.context = this.make(); this.resting = undefined; }
      if (!(await resumeAudio(this.context!))) throw new Error(SOUND_BLOCKED);
      return this.context!;
    } catch (e) { this.done(); throw e; }
  }
  done() {
    this.users = Math.max(0, this.users - 1);
    this.restLater();
  }
  /** From a tap or a key, as browsers ask: start it, or wake it. True once sound can play. */
  async wake(): Promise<boolean> {
    try {
      if (!this.context || this.context.state === "closed") this.context = this.make();
      // asked before anything is waited for, while the tap still counts
      const woke = resumeAudio(this.context);
      this.restLater();
      return await woke;
    } catch { return false; /* no sound here: the captions still show */ }
  }
  close() {
    clearTimeout(this.timer);
    void this.context?.close().catch(() => {});
    this.context = undefined;
  }
  private restLater() {
    clearTimeout(this.timer);
    if (this.users) return;
    this.timer = setTimeout(() => {
      const resting = this.resting = Promise.resolve(this.context?.suspend?.()).catch(() => {}).finally(() => { if (this.resting === resting) this.resting = undefined; });
    }, REST_MS);
  }
}
