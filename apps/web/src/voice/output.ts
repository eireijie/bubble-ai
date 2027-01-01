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

/** True once it runs. Never waits longer than `ms` for that. */
export async function resumeAudio(context: AudioContext, ms = RESUME_MS): Promise<boolean> {
  if (context.state === "running") return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.resolve(context.resume()).catch(() => {}), new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
  clearTimeout(timer);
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
      await this.resting;
      const kept = this.context;
      if (kept && kept.state !== "closed" && (await resumeAudio(kept))) return kept;
      // another reply may have made one meanwhile
      if (this.context === kept) { void kept?.close().catch(() => {}); this.context = this.make(); }
      if (!(await resumeAudio(this.context!))) throw new Error(SOUND_BLOCKED);
      return this.context!;
    } catch (e) { this.done(); throw e; }
  }
  done() {
    this.users = Math.max(0, this.users - 1);
    this.restLater();
  }
  /** From a tap or a key, as browsers ask: start it, or wake it. */
  wake() {
    try {
      if (!this.context || this.context.state === "closed") this.context = this.make();
      if (this.context.state !== "running") void Promise.resolve(this.context.resume()).catch(() => {});
      this.restLater();
    } catch { /* no sound here: the captions still show */ }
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
