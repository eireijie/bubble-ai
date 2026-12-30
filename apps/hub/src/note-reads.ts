/**
 * Which text of a note each agent read last. An agent saves a whole note at once, so one written from
 * an older copy would take out what somebody wrote since (memory_write is refused then, see api.ts).
 * By run as well: another session of the same agent may have read something newer. And by workspace: an
 * agent let into another one may find a note by the same name there. Kept in memory only; after a
 * restart its next save goes through as it always did.
 */
export class NoteReads {
  private reads = new Map<string, number>();

  constructor(private max = 5000) {}

  private keys(workspaceId: string, agentId: string, runId: string | undefined, path: string): string[] {
    return [...(runId ? [runId] : []), agentId].map((who) => `${workspaceId}\n${who}\n${path}`);
  }

  /** It has this text in front of it now: it read it, or wrote it. */
  saw(workspaceId: string, agentId: string, runId: string | undefined, path: string, version: number) {
    for (const key of this.keys(workspaceId, agentId, runId, path)) {
      this.reads.delete(key);
      this.reads.set(key, version);
    }
    for (const key of this.reads.keys()) {
      if (this.reads.size <= this.max) break;
      this.reads.delete(key);
    }
  }

  last(workspaceId: string, agentId: string, runId: string | undefined, path: string): number | undefined {
    return this.keys(workspaceId, agentId, runId, path).map((key) => this.reads.get(key)).find((v) => v !== undefined);
  }
}
