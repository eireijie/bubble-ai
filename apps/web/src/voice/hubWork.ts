/**
 * The hub's side of one piece of work on this Mac (mac-work.ts). The same request starts it, keeps it
 * alive and changes it, one at a time, so a later state never lands before an earlier one. The hub
 * answers with a name and a key only this app has; the work is named on the live connection so the
 * agent's steps come here. The key is kept for this tab only, so a reload can end what it left behind.
 */
import type { api } from "../api.ts";

const KEY = "wisp.macWork";

/** What the hub says to a start or a change. `note`: a few words for the person, said once. */
export interface Started {
  id: string;
  key?: string;
  note?: string;
}
export type Tab = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export interface HubDeps {
  api: typeof api;
  /** say something on the live connection */
  say?(message: object): void;
  storage?: Tab;
  /** nothing is posted before this: the work a reload left behind has been ended */
  ready?: Promise<unknown>;
}

/** This tab's own memory, when it has one. */
export function tab(): Tab | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** An end that doesn't answer holds the next start back this long at most. */
const END_WAIT_MS = 5000;
/** The last end still on its way. */
let ending: Promise<unknown> | null = null;
/** The hub takes a start that overtakes the last end for a second window, and refuses it. */
function ended() {
  const last = ending;
  return last && new Promise<void>((resolve) => {
    // waited for once: an end that hangs doesn't hold the ones after it too
    const done = () => { clearTimeout(timer); if (ending === last) ending = null; resolve(); };
    const timer = setTimeout(done, END_WAIT_MS);
    void last.finally(done);
  });
}
const header = (work: string) => ({ headers: { "x-bubble-work": work } });
const UNSENT = { ok: false, code: "failed", error: "Their Mac's answer couldn't be sent. Try that step again." };

/** A reload lost the work it had, and the Mac app has ended it: tell the hub, with the key it gave. */
export async function endLeftOver({ api, storage }: Pick<HubDeps, "api" | "storage">) {
  const left = storage?.getItem(KEY);
  if (!left) return;
  storage!.removeItem(KEY);
  await api("POST", `/api/work/mac/${left.slice(0, left.indexOf("."))}/end`, { apps: [] }, header(left)).catch(() => {});
}

export class HubWork {
  private at: Started | null = null;
  private next: object | null = null;
  private busy: Promise<void> | null = null;
  private over = false;
  private closed: string | null = null;

  constructor(private deps: HubDeps, private on: { took(r: Started, renamed: boolean): void; failed(e: Error): void }) {}

  get id() {
    return this.at?.id ?? null;
  }
  /** "<id>.<key>", as the header and the live connection carry it. */
  get name() {
    return this.at?.key ? `${this.at.id}.${this.at.key}` : null;
  }
  private auth(at: Started | null = this.at) {
    return at?.key ? [header(`${at.id}.${at.key}`)] : [];
  }

  /** Start it, say it's still there, or say what changed. The newest goes once the one on its way is back. */
  post(body: object): Promise<void> {
    this.next = body;
    return (this.busy ??= this.flush());
  }

  private async flush() {
    try {
      await this.deps.ready;
      await ended();
      while (this.next && !this.over) {
        const body = this.next;
        this.next = null;
        let r: Started;
        try {
          r = await this.deps.api<Started>("POST", "/api/work/mac", body, ...this.auth());
        } catch (e) {
          if (!this.over) this.on.failed(e as Error);
          continue;
        }
        // it ended while this was on its way: whatever that made is ended too
        if (this.over) {
          if (r.id !== this.closed) this.close(r, []);
          return;
        }
        const renamed = r.id !== this.at?.id || r.key !== this.at?.key;
        this.at = r;
        if (renamed && this.name) {
          this.deps.storage?.setItem(KEY, this.name);
          this.announce();
        }
        this.on.took(r, renamed);
      }
    } finally {
      this.busy = null;
    }
  }

  /** Name it on the live connection: again after every reconnect. */
  announce() {
    if (this.name) this.deps.say?.({ type: "mac_work", work: this.name });
  }

  /** What came of a step. When it can't be sent, the agent hears that once instead of waiting minutes. */
  async answer(requestId: string, answer: object) {
    const at = this.at;
    if (!at) return;
    const send = (body: object) => this.deps.api("POST", `/api/work/mac/${at.id}/answers/${requestId}`, body, ...this.auth(at));
    try {
      await send(answer);
    } catch {
      await send(UNSENT).catch(() => {});
    }
  }

  /** It's over: nothing more is sent about it. `apps`: the ones it worked in, for the line in the chat. */
  end(apps: string[] = []) {
    if (this.over) return;
    this.over = true;
    this.next = null;
    const at = this.at;
    this.at = null;
    if (at) this.close(at, apps);
  }

  private close(at: Started, apps: string[]) {
    this.closed = at.id;
    if (at.key && this.deps.storage?.getItem(KEY) === `${at.id}.${at.key}`) this.deps.storage.removeItem(KEY);
    ending = this.deps.api("POST", `/api/work/mac/${at.id}/end`, { apps }, ...this.auth(at)).catch(() => {});
  }
}
