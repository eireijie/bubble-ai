/**
 * Audio for speech that comes from a service (OpenAI, ElevenLabs, natural voices): fetched piece by
 * piece, the next one while the current one plays, and all of it dropped the moment the person talks
 * over it. No browser calls in here, so barge-in races can be tested.
 */

interface Entry<C> { clip: Promise<C>; controller: AbortController; settled: boolean }

/**
 * Clips already fetched or on their way, shared by every speaker in one call, so a prefetch made
 * by `prepare` is the same request the speaker later plays. Finished clips are kept (a few, for a
 * repeat); ones still on their way are cancelled by `abortPending`, so no request keeps running
 * for words nobody will hear.
 */
export class SpeechClips<C = ArrayBuffer> {
  private entries = new Map<string, Entry<C>>();
  constructor(private max = 12) {}

  /** The clip for `key`, starting `load` when there is none yet. */
  get(key: string, load: (signal: AbortSignal) => Promise<C>): Promise<C> {
    const known = this.entries.get(key);
    if (known) return known.clip;
    const controller = new AbortController();
    const entry: Entry<C> = { clip: Promise.resolve() as Promise<C>, controller, settled: false };
    entry.clip = load(controller.signal).then(
      (clip) => { entry.settled = true; return clip; },
      (error) => { if (this.entries.get(key) === entry) this.entries.delete(key); throw error; },
    );
    entry.clip.catch(() => {});
    this.entries.set(key, entry);
    // the oldest finished clips go first; ones still loading are never evicted mid-flight
    for (const [k, e] of this.entries) {
      if (this.entries.size <= this.max) break;
      if (e.settled) this.entries.delete(k);
    }
    return entry.clip;
  }

  /** Cancel every clip still on its way. Finished ones stay for a repeat. Returns how many were cancelled. */
  abortPending(): number {
    let n = 0;
    for (const [key, e] of this.entries) {
      if (e.settled) continue;
      this.entries.delete(key);
      e.controller.abort();
      n++;
    }
    return n;
  }

  /** How many clips are still on their way (for tests and checks). */
  get pending(): number { return [...this.entries.values()].filter((e) => !e.settled).length; }

  clear() { this.abortPending(); this.entries.clear(); }
}

/**
 * Plays pieces one after another, starting each one's fetch while the one before plays.
 * `play` resolves when the piece has finished; `cancel` (or the signal) stops it at once.
 * Resolves when everything has played or it was cancelled; rejects only for a real failure.
 */
export async function playPieces<C>(o: {
  pieces: string[];
  fetch(piece: string): Promise<C>;
  play(clip: C, signal: AbortSignal): Promise<void>;
  signal: AbortSignal;
}): Promise<void> {
  const { pieces, signal } = o;
  if (!pieces.length || signal.aborted) return;
  let next = o.fetch(pieces[0]);
  for (let i = 0; i < pieces.length; i++) {
    const current = next;
    // the next piece is fetched while this one plays, so there's no gap between them
    if (i + 1 < pieces.length) { next = o.fetch(pieces[i + 1]); next.catch(() => {}); }
    let clip: C;
    try { clip = await current; }
    catch (e) { if (signal.aborted) return; throw e; }
    if (signal.aborted) return;
    await o.play(clip, signal);
    if (signal.aborted) return;
  }
}
