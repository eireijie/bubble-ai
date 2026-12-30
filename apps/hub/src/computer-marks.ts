import { type ComputerMarks, type ComputerMark } from "@bubble-ai/core";
import { id } from "./auth.ts";

/** Marks go by themselves after this long, as on a person's Mac: nobody follows a drawing for longer. */
export const GOES_MS = 2 * 60_000;
/** Moving from the card to the full view closes one picture before the next is up: this isn't leaving. */
export const LEFT_MS = 8000;

/** One screen: a computer's, or on a computer with a screen for each agent, that agent's. */
export interface MarkedScreen {
  computerId: string;
  screen: string | null;
}

interface Up extends MarkedScreen {
  set: ComputerMarks;
  runId: string | null;
  goes: ReturnType<typeof setTimeout>;
  left?: ReturnType<typeof setTimeout>;
}

export interface MarkBoardOptions {
  /** is someone who may use this computer looking at that very screen, live? */
  watched(at: MarkedScreen): boolean;
  /** to the people who may use it, and nobody else */
  tell(at: MarkedScreen, set: ComputerMarks | null): void;
  goesMs?: number;
  leftMs?: number;
}

/**
 * What agents have drawn on their computers' screens, for the people watching (core computer-marks.ts). In
 * memory only. The hub can't see whether the picture under a mark is still the same: the pages that show it
 * can, and say so. That's why marks are only kept while someone watches: one who comes later would get a
 * mark round something that has long moved.
 */
export class MarkBoard {
  private up = new Map<string, Up>();
  constructor(private o: MarkBoardOptions) {}

  private key = (at: MarkedScreen) => `${at.computerId}\n${at.screen ?? ""}`;

  /** Replaces what's drawn there; nothing takes it away. False: nobody is watching, so nothing was drawn. */
  draw(at: MarkedScreen, agentId: string, runId: string | null, marks: Omit<ComputerMark, "id">[]): boolean {
    if (!marks.length) {
      this.movedOn(at, agentId);
      return true;
    }
    if (!this.o.watched(at)) return false;
    const key = this.key(at);
    this.forget(key);
    const set: ComputerMarks = { id: id("marks"), computerId: at.computerId, screen: at.screen, agentId, marks: marks.map((m, i) => ({ ...m, id: `m${i + 1}` })) };
    const goes = setTimeout(() => this.drop(key), this.o.goesMs ?? GOES_MS);
    goes.unref?.();
    this.up.set(key, { computerId: at.computerId, screen: at.screen, set, runId, goes });
    this.o.tell(at, set);
    return true;
  }

  on(at: MarkedScreen): ComputerMarks | null {
    return this.up.get(this.key(at))?.set ?? null;
  }

  /** A page that shows them says these are over (what's under them changed), or its person cleared them all. A set that has been replaced since stays. */
  clear(at: MarkedScreen, setId: string, marks?: string[]) {
    const key = this.key(at), up = this.up.get(key);
    if (!up || up.set.id !== setId) return;
    const left = marks ? up.set.marks.filter((m) => !marks.includes(m.id)) : [];
    if (left.length === up.set.marks.length) return;
    if (!left.length) return this.drop(key);
    up.set = { ...up.set, marks: left };
    this.o.tell(at, up.set);
  }

  /** An agent went on with something else there, so what's drawn is over; `agentId`: only what that one drew. */
  movedOn(at: MarkedScreen, agentId?: string) {
    if (!agentId || this.on(at)?.agentId === agentId) this.drop(this.key(at));
  }

  /** Somebody stopped the request that drew them. One that simply ended leaves them, for its person to follow. */
  stopped(runId: string) {
    for (const [key, up] of this.up) if (up.runId === runId) this.drop(key);
  }

  /** A live view of this computer closed: with nobody left watching a screen, its marks go. */
  viewLeft(computerId: string) {
    for (const [key, up] of this.up) {
      if (up.computerId !== computerId || up.left || this.o.watched(up)) continue;
      up.left = setTimeout(() => {
        up.left = undefined;
        if (this.up.get(key) === up && !this.o.watched(up)) this.drop(key);
      }, this.o.leftMs ?? LEFT_MS);
      up.left.unref?.();
    }
  }

  /** The computer went away, or `keep` says which of its screens are still up. */
  gone(computerId: string, keep?: (screen: string | null) => boolean) {
    for (const [key, up] of this.up) if (up.computerId === computerId && !keep?.(up.screen)) this.drop(key);
  }

  private forget(key: string): Up | undefined {
    const up = this.up.get(key);
    if (!up) return undefined;
    clearTimeout(up.goes);
    clearTimeout(up.left);
    this.up.delete(key);
    return up;
  }

  private drop(key: string) {
    const up = this.forget(key);
    if (up) this.o.tell(up, null);
  }

  shutdown() {
    for (const key of [...this.up.keys()]) this.forget(key);
  }
}
