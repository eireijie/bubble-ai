/**
 * Notices an AI app that got stuck: it says nothing any more, and never will. Its run would hold its
 * chat until a person types stop, and work nobody is watching would sit there for good.
 *
 * Silence alone doesn't mean that, so it only counts while the app has nothing going that explains it:
 * not while a tool or a sub-agent works (a build, a download, a card somebody hasn't answered yet), and
 * not while the computer slept.
 */

/**
 * How long an app may say nothing with nothing going. AI apps give one request to their service about ten
 * minutes and try it up to ten times more: this is longer than all of that, so one that could still
 * recover by itself does.
 */
export const SILENT_MAX_MS = 2 * 60 * 60_000;
/** How often it's looked at. */
const LOOK_MS = 30_000;
/** How long one that's being stopped gets to stop by itself, before its chat goes on without it. */
const STOP_MS = 30_000;

export class SilenceWatch {
  private quiet = 0;
  private going = 0;
  private last: number;
  private readonly maxMs: number;
  private readonly lookMs: number;
  private readonly now: () => number;

  constructor(private o: { maxMs?: number; stopMs?: number; now?: () => number } = {}) {
    this.maxMs = o.maxMs ?? SILENT_MAX_MS;
    this.lookMs = Math.min(LOOK_MS, this.maxMs / 4);
    this.now = o.now ?? Date.now;
    this.last = this.now();
  }

  /** The app said something; `going`: how many tools and sub-agents it has working now, when it's known. */
  heard(going?: number) {
    this.quiet = 0;
    if (going !== undefined) this.going = going;
  }

  /** Has it been silent for too long? */
  look(): boolean {
    const now = this.now();
    const passed = now - this.last;
    this.last = now;
    // the computer slept, or was too busy to look, and so was the app: it gets the whole time again
    if (this.going || passed < 0 || passed > this.lookMs * 3) this.quiet = 0;
    else this.quiet += passed;
    return this.quiet >= this.maxMs;
  }

  /** Wait for `work`, unless its app gets stuck: `stop` is called then, and if that doesn't end it either, this fails without it. */
  async during<T>(work: Promise<T>, stop: () => void): Promise<T> {
    // a second try starts with nothing going, whatever the first one left
    Object.assign(this, { last: this.now(), quiet: 0, going: 0 });
    let leave!: (err: Error) => void;
    const left = new Promise<never>((_, no) => (leave = no));
    let stopping: NodeJS.Timeout | undefined;
    const timer = setInterval(() => {
      if (!this.look()) return;
      clearInterval(timer);
      stop();
      stopping = setTimeout(() => leave(new Error("it stopped responding")), this.o.stopMs ?? STOP_MS);
    }, this.lookMs);
    try {
      return await Promise.race([work, left]);
    } finally {
      clearInterval(timer);
      clearTimeout(stopping);
    }
  }
}
