/**
 * A doc saving itself. About a second after you stop typing it sends the text with the version it
 * was read at; if someone else got in first, changes to other paragraphs are merged and the same
 * paragraph changed twice waits for a person. What's typed is also kept on this device until the
 * server has it, so going offline or closing the tab loses nothing.
 */
import { merge } from "./merge.ts";

export type SaveState = "saved" | "saving" | "offline" | "error" | "conflict";

/** What's kept on this device while the server doesn't have it yet. */
export interface Draft {
  text: string;
  base: string;
  version: number;
}
export interface Version {
  text: string;
  version: number;
}

export interface SaverIo {
  save(text: string, version: number): Promise<{ version: number }>;
  load(): Promise<Version>;
  keep(draft: Draft | null): void;
  /** show this text: it came from somewhere other than the keyboard. `theirs`: the part someone else wrote */
  apply(text: string, theirs: { before: string; after: string }): void;
  state(state: SaveState, message?: string): void;
  delay?: number;
}

export type Choice = "mine" | "theirs" | "both";

/** An answer from the server says why; no status means it couldn't be reached. */
const statusOf = (e: unknown) => (e && typeof e === "object" && "status" in e ? Number((e as { status: unknown }).status) : 0);
const RETRY = [2000, 4000, 8000, 15_000, 30_000];

export class Saver {
  private base: string;
  private version: number;
  text: string;
  private theirs: Version | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> = Promise.resolve();
  private tries = 0;
  private done = false;
  status: SaveState = "saved";

  constructor(private io: SaverIo, server: Version, draft?: Draft | null) {
    this.base = this.text = server.text;
    this.version = server.version;
    if (!draft || draft.text === server.text) {
      io.keep(null);
      return;
    }
    // typed last time and never saved
    this.text = draft.text;
    if (draft.version !== server.version) {
      const merged = merge(draft.base, draft.text, server.text);
      if (merged.ok) this.text = merged.text;
      else {
        this.base = draft.base;
        this.theirs = server;
        this.set("conflict");
        return;
      }
    }
    this.set("saving");
    this.schedule(0);
  }

  get dirty() {
    return this.text !== this.base;
  }

  private set(state: SaveState, message?: string) {
    this.status = state;
    this.io.state(state, message);
  }

  private keep() {
    this.io.keep(this.dirty || this.theirs ? { text: this.text, base: this.base, version: this.version } : null);
  }

  private schedule(ms = this.io.delay ?? 1000) {
    clearTimeout(this.timer);
    if (!this.done) this.timer = setTimeout(() => void this.flush(), ms);
  }

  /** The person changed the text. */
  edit(text: string) {
    if (text === this.text) return;
    this.text = text;
    this.keep();
    if (this.theirs) return;
    if (this.dirty) {
      // still offline: the next try is already on its way
      if (this.status !== "offline") this.set("saving");
      this.schedule();
    } else {
      clearTimeout(this.timer);
      this.set("saved");
    }
  }

  private queue(fn: () => Promise<void>): Promise<void> {
    return (this.running = this.running.then(fn).catch((e) => this.failed(e)));
  }

  /** Save now (leaving the doc, coming back online, before asking an agent to change it). */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    return this.queue(() => this.push());
  }

  private async push(tries = 0): Promise<void> {
    if (this.theirs || !this.dirty) return;
    const sent = this.text;
    this.set("saving");
    try {
      const { version } = await this.io.save(sent, this.version);
      this.version = version;
      this.base = sent;
      this.tries = 0;
      this.keep();
      if (this.dirty) this.schedule();
      else this.set("saved");
    } catch (e) {
      if (statusOf(e) !== 409 || tries >= 3) throw e;
      await this.take(await this.io.load());
      await this.push(tries + 1);
    }
  }

  private failed(e: unknown) {
    const status = statusOf(e);
    if (status === 0 || status >= 500 || status === 429) {
      this.set("offline");
      this.schedule(RETRY[Math.min(this.tries++, RETRY.length - 1)]);
    } else if (status === 404) this.set("error", "This doc was moved to Trash or deleted. Your text is still here: save it as a new doc.");
    else if (status === 403) this.set("error", "You can't change this doc any more. Copy your text before you leave.");
    else this.set("error", `${(e as Error).message} Your text is still here.`);
  }

  /** Someone else's text arrived: merge it in, or ask. */
  private async take(server: Version) {
    if (server.version === this.version && !this.theirs) return;
    if (server.text === this.text) {
      this.base = server.text;
      this.version = server.version;
      this.theirs = null;
      this.keep();
      this.set("saved");
      return;
    }
    const before = this.base;
    const merged = merge(this.base, this.text, server.text);
    if (!merged.ok) {
      this.theirs = server;
      this.keep();
      this.set("conflict");
      return;
    }
    const mine = this.text;
    this.theirs = null;
    this.base = server.text;
    this.version = server.version;
    this.text = merged.text;
    this.keep();
    if (merged.text !== mine) this.io.apply(merged.text, { before, after: server.text });
    if (this.dirty) {
      this.set("saving");
      this.schedule();
    } else this.set("saved");
  }

  /** The doc changed on the server (an agent or another person saved it). */
  remote(): Promise<void> {
    return this.queue(async () => {
      const server = await this.io.load();
      if (server.version !== this.version) await this.take(server);
    });
  }

  /** Back online, or connected again. */
  retry(): Promise<void> {
    return this.remote().then(() => (this.dirty && !this.theirs ? this.flush() : undefined));
  }

  /** A conflict settled by a person. Nothing is thrown away: what isn't shown stays in earlier versions. */
  resolve(choice: Choice): Promise<void> {
    return this.queue(async () => {
      if (!this.theirs) return;
      const theirs = await this.io.load();
      const mine = this.text;
      if (choice === "theirs") {
        // mine goes in first, so it's among the earlier versions
        const kept = await this.io.save(mine, theirs.version);
        const back = await this.io.save(theirs.text, kept.version);
        this.version = back.version;
        this.base = this.text = theirs.text;
      } else {
        const next = choice === "mine" ? mine : (merge(this.base, mine, theirs.text, true) as { text: string }).text;
        const saved = await this.io.save(next, theirs.version);
        this.version = saved.version;
        this.base = this.text = next;
      }
      this.theirs = null;
      this.keep();
      this.set("saved");
      if (this.text !== mine) this.io.apply(this.text, { before: mine, after: this.text });
    });
  }

  /** Leaving: save what's left and stop the timers. */
  async close() {
    const last = this.flush();
    this.done = true;
    clearTimeout(this.timer);
    await last;
  }
}
