import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dropHome } from "@bubble-ai/adapters";

/**
 * Where a held Hermes that works through a service keeps itself (packages/adapters hermes-service.ts): a
 * Hermes folder for each chat, as one folder has one service, and that service's limits are the ones it was
 * started with. A chat's stays, with its conversation in it, for as long as the chat goes on. A run that
 * won't be continued, or that comes while its chat's own is at work, gets one that goes when it ends.
 *
 * The agent may change what's in its folder, but not the folders next to it or this one.
 */
export class HermesHomes {
  /** chat (the daemon's session key) → the name of its folder: short, as the service's socket is in there */
  private names: Record<string, string>;
  private working = new Set<string>();
  private once = new Set<string>();

  /** `goesOn`: whether a chat may still be continued, or has an app open for it */
  constructor(private dir: string, private goesOn: (key: string) => boolean) {
    this.names = {};
    try {
      const v: unknown = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (v && typeof v === "object") this.names = Object.fromEntries(Object.entries(v).filter(([, n]) => typeof n === "string" && /^[0-9a-f]+$/.test(n)));
    } catch {
      // none yet
    }
  }

  private get file() {
    return path.join(this.dir, "homes.json");
  }

  /** The folder for a run in chat `key` (null: one that won't be continued). `done` when the run is over. */
  take(key: string | null): { dir: string; done: () => void } {
    this.sweep();
    const chat = key !== null && !this.working.has(key) ? key : null;
    const name = (chat !== null && this.names[chat]) || randomBytes(5).toString("hex");
    if (chat === null) this.once.add(name);
    else {
      this.working.add(chat);
      if (!this.names[chat]) this.save({ ...this.names, [chat]: name });
    }
    const dir = path.join(this.dir, name);
    let over = false;
    return {
      dir,
      done: () => {
        if (over) return;
        over = true;
        if (chat !== null) return void this.working.delete(chat);
        this.once.delete(name);
        try {
          dropHome(dir);
        } catch {
          // its service is still putting things away: gone with the next sweep
        }
      },
    };
  }

  /** What was brought up before a chat had begun is that chat's now. */
  adopt(from: string, to: string): void {
    const { [from]: name, ...rest } = this.names;
    if (name) this.save({ ...rest, [to]: name });
  }

  private save(names: Record<string, string>) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const next = `${this.file}.tmp`;
    fs.writeFileSync(next, JSON.stringify(names), { mode: 0o600 });
    fs.renameSync(next, this.file);
    this.names = names;
  }

  /** The folders of chats that are over go, and what a crash left. */
  private sweep() {
    const names = Object.fromEntries(Object.entries(this.names).filter(([key]) => this.working.has(key) || this.goesOn(key)));
    if (Object.keys(names).length !== Object.keys(this.names).length) this.save(names);
    const used = new Set([...Object.values(names), ...this.once]);
    let there: string[] = [];
    try {
      there = fs.readdirSync(this.dir);
    } catch {
      return;
    }
    // its own names only; one may have been left while it was set aside or being made (hermes-service.ts)
    for (const n of there) {
      const name = /^\.?([0-9a-f]{10})(?:\.(?:before|next))?$/.exec(n)?.[1];
      if (name && !used.has(name)) dropHome(path.join(this.dir, name));
    }
  }
}
