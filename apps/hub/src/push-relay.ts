import { envVar } from "@bubble-ai/core";
import type { PushResult } from "./apns.ts";
import type { Store } from "./store.ts";

/**
 * Notifications to the iPhone app through Bubble AI's push relay (site/functions/_push.ts, docs/push-relay.md),
 * for hubs without an Apple key of their own: Apple only takes notifications for the app signed by
 * whoever publishes it, so the relay signs and passes them on.
 *
 * Nothing goes to the relay until an iPhone app that can use it signs in. Then the workspace introduces itself, once, and
 * keeps the secret it gets. The phone signs up with the relay itself and gives this hub a handle
 * that works for this workspace only; the hub never needs the phone's Apple token.
 *
 * On unless it's turned off: BUBBLE_PUSH_RELAY=off for the hub, or PUT /api/settings/push/relay for a workspace.
 */
export const DEFAULT_PUSH_RELAY = "https://bubble-ai.pages.dev";
const SERVER = "push.relay";
const OFF = "push.relay.off";
/** how long the relay's word that it knows this workspace is good for */
const FRESH_MS = 10 * 60_000;
const SWEEP_MS = 15 * 60_000;

/** The relay's address, or null when this hub was told not to use one. */
export function pushRelayUrl(): string | null {
  const v = envVar("PUSH_RELAY")?.trim();
  if (v === "off" || v === "none") return null;
  return (v || DEFAULT_PUSH_RELAY).replace(/\/+$/, "");
}

/** Who a workspace is at the relay. Kept as a setting, and copied beside each phone that leaves (db.ts). */
interface Server {
  url: string;
  id: string;
  secret: string;
}
type Answer = { status: number; data: Record<string, unknown> };

const parse = (json: string | null): Server | null => {
  try {
    const s = JSON.parse(json ?? "null") as Server | null;
    return s?.url && s.id && s.secret ? s : null;
  } catch {
    return null;
  }
};

export class PushRelay {
  /** tests swap it */
  fetchFn: typeof fetch = (input, init) => fetch(input, init);
  /** when the relay last knew each workspace */
  private known = new Map<string, number>();
  /** introductions under way, so two phones at once don't make two */
  private meeting = new Map<string, Promise<Server | null>>();
  /** handles the relay is being told to forget right now */
  private leaving = new Set<string>();
  private sweeping: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private store: Store,
    /** does this workspace have an Apple key of its own? Then the relay has no part in it */
    private hasKey: (workspaceId: string) => boolean,
  ) {}

  /** Whatever the relay couldn't be told before the hub stopped, or while it was unreachable, is told from here. */
  start() {
    this.settle();
    this.timer = setInterval(() => void this.sweep(), SWEEP_MS);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Whether this workspace may use the relay. */
  on(workspaceId: string) {
    return !!pushRelayUrl() && this.store.setting(workspaceId, OFF) !== "true";
  }

  /** Off means the relay forgets this workspace's phones as well. */
  turn(workspaceId: string, on: boolean) {
    this.store.setSetting(workspaceId, OFF, on ? null : "true");
    this.settle();
  }

  /** Phones of workspaces that don't use the relay now, or use another one: they go, and the relay hears of it. */
  settle() {
    for (const { id } of this.store.db.prepare("SELECT DISTINCT workspace_id AS id FROM push_devices WHERE via = 'relay'").all() as { id: string }[])
      if (!this.on(id) || this.hasKey(id) || !this.saved(id)) this.store.db.prepare("DELETE FROM push_devices WHERE workspace_id = ? AND via = 'relay'").run(id);
    void this.sweep();
  }

  /** What an iPhone needs to sign up: the relay's address and who this workspace is there. Null when it can't be used now. */
  async forPhone(workspaceId: string): Promise<{ url: string; server: string } | null> {
    if (!this.on(workspaceId)) return null;
    let p = this.meeting.get(workspaceId);
    if (!p) {
      p = this.meet(workspaceId).finally(() => this.meeting.delete(workspaceId));
      this.meeting.set(workspaceId, p);
    }
    const s = await p;
    return s && { url: s.url, server: s.id };
  }

  /** Can this handle be used here? Not when it was made for another server, or the relay is just being told to forget it. */
  takes(workspaceId: string, server: string, handle: string) {
    return this.on(workspaceId) && this.saved(workspaceId)?.id === server && !this.leaving.has(handle);
  }

  /** Pass a notification on, and say what Apple answered. */
  async send(workspaceId: string, handle: string, payload: object, background = false): Promise<PushResult> {
    const s = this.on(workspaceId) ? this.saved(workspaceId) : null;
    if (!s) return { status: 0, reason: "the push relay is off" };
    const r = await this.call(s, "send", { handle, payload, ...(background ? { background } : {}) });
    if (r.status === 200) return { status: Number(r.data.status) || 0, ...(typeof r.data.reason === "string" ? { reason: r.data.reason } : {}) };
    // the relay doesn't know this phone any more (the app signs up again when it's next opened)
    if (r.status === 404 && r.data.error === "unknown_phone") return { status: 410, reason: "Unregistered" };
    if (r.status === 401 && r.data.error === "unknown_server") {
      this.forgotten(workspaceId, s);
      return { status: 410, reason: "Unregistered" };
    }
    return { status: r.status, reason: `the push relay said ${String(r.data.error ?? "no")}` };
  }

  /** Tell the relay about phones that left here, however they left (db.ts notes each one). What can't be told now is told next time. */
  sweep(): Promise<void> {
    this.sweeping ??= this.tellAll()
      .catch(() => {})
      .finally(() => (this.sweeping = null));
    return this.sweeping;
  }

  // --- helpers ----------------------------------------------------------------------------------

  private async tellAll() {
    const { db } = this.store;
    // a relay that hasn't answered in two months isn't coming back
    db.prepare("DELETE FROM push_relay_gone WHERE at < datetime('now', '-60 days')").run();
    /** relays that don't answer now: the others still hear */
    const silent = new Set<string>();
    for (const { handle } of db.prepare("SELECT handle FROM push_relay_gone").all() as { handle: string }[]) {
      // it may have come back while the ones before it were being told
      const row = db.prepare("SELECT server FROM push_relay_gone WHERE handle = ?").get(handle) as { server: string | null } | undefined;
      if (!row) continue;
      const s = parse(row.server);
      if (s && silent.has(s.url)) continue;
      this.leaving.add(handle);
      try {
        const r = s && (await this.call(s, "forget", { handle }).catch(() => null));
        // a relay that doesn't know the server has nothing of its left to forget
        if (s && r?.status !== 200 && r?.status !== 401) {
          silent.add(s.url);
          continue;
        }
        db.prepare("DELETE FROM push_relay_gone WHERE handle = ?").run(handle);
      } finally {
        this.leaving.delete(handle);
      }
    }
  }

  /** Who this workspace is at the relay in use now. */
  private saved(workspaceId: string): Server | null {
    const s = parse(this.store.setting(workspaceId, SERVER));
    return s && s.url === pushRelayUrl() ? s : null;
  }

  /** Make sure the relay knows this workspace, introducing it when it doesn't. */
  private async meet(workspaceId: string): Promise<Server | null> {
    const url = pushRelayUrl();
    if (!url) return null;
    const s = this.saved(workspaceId);
    if (s) {
      if (Date.now() - (this.known.get(workspaceId) ?? 0) < FRESH_MS) return s;
      const r = await this.call(s, "server", {}).catch(() => null);
      if (r?.status === 200) return this.known.set(workspaceId, Date.now()), s;
      if (r?.status !== 401 || r.data.error !== "unknown_server") return null;
      this.forgotten(workspaceId, s);
    }
    const r = await this.call({ url, id: "", secret: "" }, "server", {}).catch(() => null);
    if (r?.status !== 200 || typeof r.data.id !== "string" || typeof r.data.secret !== "string") return null;
    const made: Server = { url, id: r.data.id, secret: r.data.secret };
    this.store.setSetting(workspaceId, SERVER, JSON.stringify(made));
    this.known.set(workspaceId, Date.now());
    return made;
  }

  /** The relay lost this workspace: its phones' handles are no use, and it introduces itself again when one next asks. */
  private forgotten(workspaceId: string, was: Server) {
    this.known.delete(workspaceId);
    if (this.saved(workspaceId)?.id !== was.id) return;
    this.store.db.prepare("DELETE FROM push_devices WHERE workspace_id = ? AND via = 'relay'").run(workspaceId);
    this.store.db.prepare("DELETE FROM push_relay_gone WHERE workspace_id = ?").run(workspaceId);
    this.store.setSetting(workspaceId, SERVER, null);
  }

  private async call(s: Server, action: string, body: object): Promise<Answer> {
    const res = await this.fetchFn(`${s.url}/push/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(s.id ? { authorization: `Bearer ${s.id}.${s.secret}` } : {}) },
      body: JSON.stringify(body),
      // the secret goes to the relay's own address, not wherever it points
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    const data = (await res.json().catch(() => ({}))) as unknown;
    return { status: res.status, data: data && typeof data === "object" ? (data as Record<string, unknown>) : {} };
  }
}
