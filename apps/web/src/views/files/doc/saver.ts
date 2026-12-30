/**
 * A doc saving itself. About a second after you stop typing it sends the text with the version it
 * was read at; if someone else got in first, changes to other paragraphs are merged and the same
 * paragraph changed twice waits for a person. What's typed is also kept on this device until the
 * server has it, so going offline or closing the tab loses nothing. Notes in the Vault save this way too.
 */
import { merge } from "./merge.ts";

export type SaveState = "saved" | "saving" | "offline" | "error" | "conflict";

/** What's kept on this device while the server doesn't have it yet. */
export interface Draft {
  text: string;
  base: string;
  version: number;
  /** what the saves nobody answered carried, oldest first: one of them may have got there */
  sent?: string[];
  /** when the last of them left, unless it came back as failed */
  sentAt?: number;
  saved?: number;
}
export interface Version {
  text: string;
  version: number;
  /** when it was last saved, where the version is only about the words (a note put back as it was has its old one) */
  saved?: number;
}

export interface SaverIo {
  save(text: string, version: number): Promise<Omit<Version, "text">>;
  load(): Promise<Version>;
  keep(draft: Draft | null): void;
  /** show this text: it came from somewhere other than the keyboard. `theirs`: the part someone else wrote */
  apply(text: string, theirs: { before: string; after: string }): void;
  state(state: SaveState, message?: string): void;
  /** resolves once no half-composed word is being typed */
  settled?(): Promise<void>;
  /** what a person calls this, "doc" unless said */
  noun?: string;
  delay?: number;
}

export type Choice = "mine" | "theirs" | "both";

/** An answer from the server says why; no status means it couldn't be reached. */
const statusOf = (e: unknown) => (e && typeof e === "object" && "status" in e ? Number((e as { status: unknown }).status) : 0);
const RETRY = [2000, 4000, 8000, 15_000, 30_000];
/** A save gone this long that the server doesn't have was taken out again, not merely slow. */
const SLOW = 60_000;
/** How many unanswered saves are remembered. */
const UNANSWERED = 8;

/** Whether `server` already holds every change from `base` to `text`. */
function has(base: string, text: string, server: string) {
  const merged = merge(base, text, server);
  return merged.ok && merged.text === server;
}

export class Saver {
  private base: string;
  private version: number;
  private saved: number | undefined;
  text: string;
  private theirs: Version | null = null;
  /** what the saves nobody answered carried, as kept in the draft */
  private sent: string[] = [];
  private sentAt: number | undefined;
  /** the waiting choice is about words someone took out, so merging can't settle it */
  private removed = false;
  /** a choice on its way to the server: what it was made between, and what it comes to */
  private choice: { mine: string; theirs: string; result: string } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> = Promise.resolve();
  private look: Promise<void> | null = null;
  private tries = 0;
  private done = false;
  status: SaveState = "saved";

  constructor(private io: SaverIo, server: Version, draft?: Draft | null) {
    // what was typed last time and never saved, on the version it was typed on
    this.text = draft?.text ?? server.text;
    this.base = draft?.base ?? server.text;
    this.version = draft?.version ?? server.version;
    this.saved = draft ? draft.saved : server.saved;
    if (draft) {
      // the last save, or the one sent as the page closed, may have got there: then the rest was typed on that
      this.sent = draft.sent ?? [draft.text];
      this.sentAt = draft.sentAt;
      this.arrived(server.text);
      // it was saved since, and yet what was sent isn't in it: someone took that out again
      const since = server.version !== this.version || (this.saved !== undefined && server.saved !== undefined && server.saved !== this.saved);
      this.removed = since && !!draft.sent && this.sent.length > 0 && (server.text === this.base || (draft.sentAt !== undefined && Date.now() - draft.sentAt > SLOW));
    }
    const merged = this.text === server.text ? ({ ok: true, text: server.text } as const) : merge(this.base, this.text, server.text);
    if (this.dirty && this.text !== server.text && (this.removed || !merged.ok)) {
      // still on the draft's own version, so the next one kept doesn't look up to date
      this.theirs = server;
      this.set("conflict");
      return;
    }
    // sent for an earlier version, so they can't go in any more
    if (server.version !== this.version) this.sent = [];
    this.removed = false;
    this.base = server.text;
    this.version = server.version;
    this.saved = server.saved;
    if (merged.ok) this.text = merged.text;
    this.keep();
    if (!this.dirty) return;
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
    const sent = this.sent.length && { sent: this.sent, sentAt: this.sentAt };
    this.io.keep(this.dirty || this.theirs || sent ? { text: this.text, base: this.base, version: this.version, saved: this.saved, ...sent } : null);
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
    // back to what was last saved, but a save nobody answered may have carried what's gone again
    if (this.dirty || this.sent.length) {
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
    if (this.theirs) {
      // nobody said whether the choice got there
      if (this.choice) await this.take(await this.io.load());
      return;
    }
    // nobody said whether the last save got there: look, before sending more on top of it
    if (this.sent.length) {
      await this.take(await this.io.load());
      if (this.theirs) return;
      if (!this.dirty) return this.set("saved");
    }
    if (!this.dirty) return;
    const text = this.text;
    const unanswered = this.sent;
    this.set("saving");
    // on this device before it leaves: the page may be gone before the answer
    this.sent = [...unanswered.filter((t) => t !== text), text].slice(-UNANSWERED);
    this.sentAt = Date.now();
    this.keep();
    try {
      const { version, saved } = await this.io.save(text, this.version);
      this.version = version;
      this.saved = saved;
      this.base = text;
      this.sent = [];
      this.tries = 0;
      this.keep();
      if (this.dirty) this.schedule();
      else this.set("saved");
    } catch (e) {
      // refused as out of date, so it never went in. Otherwise it may have: keep the words, not the time
      const refused = statusOf(e) === 409;
      if (refused) this.sent = unanswered;
      this.sentAt = undefined;
      this.keep();
      if (!refused || tries >= 3) throw e;
      await this.take(await this.io.load());
      await this.push(tries + 1);
    }
  }

  private failed(e: unknown) {
    const status = statusOf(e);
    const noun = this.io.noun ?? "doc";
    const gone = noun === "doc" ? "This doc was moved to Trash or deleted. Your text is still here: save it as a new doc." : `This ${noun} was moved or deleted. Your text is still here: copy it before you leave.`;
    if (status === 0 || status >= 500 || status === 429) {
      this.set("offline");
      this.schedule(RETRY[Math.min(this.tries++, RETRY.length - 1)]);
    } else if (status === 404) this.set("error", gone);
    else if (status === 403) this.set("error", `You can't change this ${noun} any more. Copy your text before you leave.`);
    else this.set("error", `${(e as Error).message} Your text is still here.`);
  }

  /** If the server has a save nobody answered, those words are in, and only what came after is still unsaved. */
  private arrived(server: string) {
    const newest = [...this.sent].reverse();
    const got = newest.find((text) => text === server) ?? newest.find((text) => has(this.base, text, server));
    if (got === undefined) return;
    this.base = got;
    this.sent = [];
    this.removed = false;
  }

  /** Someone else's text arrived: merge it in, or ask. */
  private async take(server: Version) {
    if (server.version === this.version && !this.theirs) return;
    if (this.halfway(server.text)) return this.finish(server);
    this.arrived(server.text);
    if (server.text === this.text) {
      this.base = server.text;
      this.version = server.version;
      this.saved = server.saved;
      this.theirs = this.choice = null;
      this.sent = [];
      this.removed = false;
      this.keep();
      this.set("saved");
      return;
    }
    const before = this.base;
    const merged = merge(this.base, this.text, server.text);
    if (this.removed || !merged.ok) {
      this.theirs = server;
      this.keep();
      this.set("conflict");
      return;
    }
    const mine = this.text;
    this.theirs = this.choice = null;
    // sent for an earlier version, so they can't go in any more
    this.sent = [];
    this.base = server.text;
    this.version = server.version;
    this.saved = server.saved;
    this.text = merged.text;
    this.keep();
    if (merged.text !== mine) this.io.apply(merged.text, { before, after: server.text });
    if (this.dirty) {
      this.set("saving");
      this.schedule();
    } else this.set("saved");
  }

  /** The doc changed on the server (an agent or another person saved it). News that comes while a look still waits its turn needs no other. */
  remote(): Promise<void> {
    return (this.look ??= this.queue(async () => {
      this.look = null;
      const server = await this.io.load();
      if (server.version !== this.version) await this.take(server);
    }));
  }

  /** Back online, or connected again. */
  retry(): Promise<void> {
    return this.remote().then(() => (this.dirty && !this.theirs ? this.flush() : undefined));
  }

  /** A conflict settled by a person. Nothing is thrown away: what isn't shown stays in earlier versions. */
  resolve(choice: Choice): Promise<void> {
    return this.queue(async () => {
      if (!this.theirs) return;
      const now = await this.io.load();
      // pressed again because nobody answered: what's there may be the last try, not theirs
      const last = this.halfway(now.text) ? this.choice : null;
      const theirs = last?.theirs ?? now.text;
      const mine = this.text;
      const result = choice === "mine" ? mine : choice === "theirs" ? theirs : (merge(this.base, mine, theirs, true) as { text: string }).text;
      this.choice = { mine, theirs, result };
      // mine goes in first, so it's among the earlier versions
      await this.finish(choice === "theirs" && !last ? { text: mine, ...(await this.io.save(mine, now.version)) } : now);
    });
  }

  /** Is this what the last choice came to, or half of it, there without anyone having said so? */
  private halfway(text: string) {
    return !!this.choice && (text === this.choice.result || text === this.choice.mine);
  }

  /** Save what a choice comes to, if it isn't there yet. What was typed meanwhile goes on top. */
  private async finish(server: Version) {
    const { mine, result } = this.choice!;
    const at = server.text === result ? server : await this.io.save(result, server.version);
    await this.io.settled?.();
    const typed = this.text;
    this.base = result;
    this.version = at.version;
    this.saved = at.saved;
    this.text = typed === mine ? result : (merge(mine, typed, result, true) as { text: string }).text;
    this.theirs = this.choice = null;
    this.sent = [];
    this.removed = false;
    this.keep();
    if (this.text !== typed) this.io.apply(this.text, { before: typed, after: this.text });
    if (this.dirty) {
      this.set("saving");
      this.schedule();
    } else this.set("saved");
  }

  /** Leaving: save what's left and stop the timers. */
  async close() {
    const last = this.flush();
    this.done = true;
    clearTimeout(this.timer);
    await last;
  }
}
