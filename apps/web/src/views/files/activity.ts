/**
 * "Atlas is writing": said only about a file an agent changed in the last few seconds. It comes from
 * what the listing shows after the server says the drive changed (which file, by whom, how long
 * ago), so it's never a guess about what an agent might be doing.
 */
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";

export const WRITING_MS = 12_000;

export class Writing {
  private seen = new Map<string, { version: number | null; agent: string | null; until: number }>();

  see(entries: DriveEntry[], now: number): Map<string, string> {
    const out = new Map<string, string>();
    for (const e of entries) {
      if (e.kind !== "file" || !e.id) continue;
      const before = this.seen.get(e.id);
      const agent = e.updatedBy?.kind === "agent" ? e.updatedBy.id : null;
      let until = before?.version === e.version ? before.until : 0;
      // a version we haven't seen: it changed while we were looking, or (first look) seconds ago
      if (agent && (!before || before.version !== e.version)) {
        const age = e.updatedAt ? now - new Date(e.updatedAt).getTime() : Infinity;
        until = before ? now + WRITING_MS : age < WRITING_MS ? now + WRITING_MS - Math.max(0, age) : 0;
      }
      this.seen.set(e.id, { version: e.version, agent, until });
      if (agent && until > now) out.set(e.id, agent);
    }
    return out;
  }

  /** When the next of these stops being true, or null. */
  next(now: number): number | null {
    let next: number | null = null;
    for (const s of this.seen.values()) if (s.until > now && (next === null || s.until < next)) next = s.until;
    return next;
  }
}
