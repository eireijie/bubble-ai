/**
 * iPhone widgets on the hub: agents' custom widgets, the widget-only sign-in an extension holds,
 * which widgets a phone has placed, and telling phones to refresh. What a widget is sent is in
 * widget-snapshot.ts, Live Activities in live-activities.ts, the routes in api-widgets.ts.
 */
import crypto from "node:crypto";
import type { FastifyRequest } from "fastify";
import { WIDGET_LIMITS, type ClientEvent, type CustomWidget, type PlacedWidget, type Role, type WidgetContent } from "@bubble-ai/core";
import type { Caller } from "./api.ts";
import type { PushPayload } from "./apns.ts";
import { bearer, id, now, sha } from "./auth.ts";
import type { Hub } from "./hub.ts";
import { LiveActivities } from "./live-activities.ts";
import { approvalNeed, openQuestion, viewOf } from "./widget-snapshot.ts";

export const WIDGET_TOKEN_PREFIX = "wr_widget_";
/** Apple asks for no more than two or three background pushes an hour (and may drop the rest). */
export const WIDGET_PUSH_EVERY_MS = 20 * 60_000;

/** The person a widget request is for, from their full sign-in or the widget-only one. */
export interface WidgetSignIn {
  userId: string;
  workspaceId: string;
  role: Role;
  /** the full sign-in it belongs to: what it stores goes when that one ends */
  sessionHash: string;
}

/** A sign-in that is still good: not signed out, not expired. */
export const LIVE_SESSION = "JOIN tokens t ON t.hash = w.session_hash AND t.kind = 'session' AND (t.expires_at IS NULL OR t.expires_at > ?)";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS widgets (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  key TEXT NOT NULL, content_json TEXT NOT NULL, channel_id TEXT, updated_at TEXT NOT NULL, stale_after TEXT,
  UNIQUE (agent_id, user_id, key)
);
CREATE TABLE IF NOT EXISTS widgets_off (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, agent_id)
);
CREATE TABLE IF NOT EXISTS widget_tokens (
  hash TEXT PRIMARY KEY, session_hash TEXT NOT NULL UNIQUE REFERENCES tokens(hash) ON DELETE CASCADE,
  user_id TEXT NOT NULL, workspace_id TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS widget_placed (
  session_hash TEXT PRIMARY KEY REFERENCES tokens(hash) ON DELETE CASCADE,
  user_id TEXT NOT NULL, workspace_id TEXT NOT NULL, kinds_json TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS widget_pushed (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, at INTEGER NOT NULL);
`;

interface Row {
  id: string;
  agent_id: string;
  key: string;
  content_json: string;
  channel_id: string | null;
  updated_at: string;
  stale_after: string | null;
}

export class Widgets {
  /** how often a person's phone may be woken for custom widgets */
  pushEveryMs = WIDGET_PUSH_EVERY_MS;
  clock = () => Date.now();
  readonly activities: LiveActivities;
  private trailing = new Map<string, NodeJS.Timeout>();

  constructor(private hub: Hub) {
    hub.store.db.exec(SCHEMA);
    this.activities = new LiveActivities(hub);
  }

  private get db() {
    return this.hub.store.db;
  }

  shutdown() {
    for (const t of this.trailing.values()) clearTimeout(t);
    this.trailing.clear();
    this.activities.shutdown();
  }

  onBroadcast(workspaceId: string, event: ClientEvent) {
    this.activities.onBroadcast(workspaceId, event);
  }

  // --- custom widgets -----------------------------------------------------------

  private toWidget(r: Row): CustomWidget {
    return {
      ...(JSON.parse(r.content_json) as WidgetContent),
      id: r.id,
      agentId: r.agent_id,
      key: r.key,
      ...(r.channel_id ? { channelId: r.channel_id } : {}),
      updatedAt: r.updated_at,
      ...(r.stale_after ? { staleAfter: r.stale_after } : {}),
    };
  }

  /** A person's custom widgets in a workspace, oldest first. `shown` leaves out agents they turned off. */
  list(workspaceId: string, userId: string, only: { agentId?: string; shown?: boolean } = {}): CustomWidget[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM widgets WHERE workspace_id = ? AND user_id = ?${only.agentId ? " AND agent_id = ?" : ""}${only.shown ? " AND agent_id NOT IN (SELECT agent_id FROM widgets_off WHERE user_id = widgets.user_id)" : ""} ORDER BY rowid`,
      )
      .all(...[workspaceId, userId, ...(only.agentId ? [only.agentId] : [])]) as Row[];
    return rows.map((r) => this.toWidget(r));
  }

  /** Make one, or replace the agent's own with the same key for this person. */
  set(w: { workspaceId: string; userId: string; agentId: string; key: string; content: WidgetContent; channelId: string | null; staleAfter: string | null }): { widget: CustomWidget } | { error: string } {
    const have = this.db.prepare("SELECT * FROM widgets WHERE agent_id = ? AND user_id = ? AND key = ?").get(w.agentId, w.userId, w.key) as Row | undefined;
    if (!have) {
      const count = (sql: string, ...args: string[]) => (this.db.prepare(`SELECT COUNT(*) AS n FROM widgets WHERE ${sql}`).get(...args) as { n: number }).n;
      if (count("agent_id = ? AND user_id = ?", w.agentId, w.userId) >= WIDGET_LIMITS.perAgent) return { error: `You already have ${WIDGET_LIMITS.perAgent} widgets for them. Change one by using its key, or remove one first.` };
      if (count("user_id = ?", w.userId) >= WIDGET_LIMITS.perPerson) return { error: `They already have ${WIDGET_LIMITS.perPerson} widgets, the most there can be. Remove one first.` };
    }
    const content = JSON.stringify(w.content);
    const widgetId = have?.id ?? id("wdg");
    this.db
      .prepare(
        `INSERT INTO widgets (id, workspace_id, user_id, agent_id, key, content_json, channel_id, updated_at, stale_after) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (agent_id, user_id, key) DO UPDATE SET content_json = excluded.content_json, channel_id = excluded.channel_id, updated_at = excluded.updated_at, stale_after = excluded.stale_after`,
      )
      .run(widgetId, w.workspaceId, w.userId, w.agentId, w.key, content, w.channelId, now(), w.staleAfter);
    // the same numbers again only move "updated": not worth waking a phone for
    this.changed(w.workspaceId, w.userId, have?.content_json !== content);
    return { widget: this.toWidget(this.db.prepare("SELECT * FROM widgets WHERE id = ?").get(widgetId) as Row) };
  }

  /** Remove one of a person's widgets; `agentId` limits it to that agent's own. */
  remove(workspaceId: string, userId: string, widgetId: string, agentId?: string): boolean {
    const gone = this.db.prepare(`DELETE FROM widgets WHERE id = ? AND workspace_id = ? AND user_id = ?${agentId ? " AND agent_id = ?" : ""}`).run(...[widgetId, workspaceId, userId, ...(agentId ? [agentId] : [])]).changes > 0;
    if (gone) this.changed(workspaceId, userId);
    return gone;
  }

  turnedOff(userId: string): string[] {
    return (this.db.prepare("SELECT agent_id FROM widgets_off WHERE user_id = ?").all(userId) as { agent_id: string }[]).map((r) => r.agent_id);
  }

  /** Off hides an agent's widgets and refuses new ones; on brings them back. */
  setAllowed(workspaceId: string, userId: string, agentId: string, allowed: boolean) {
    if (allowed) this.db.prepare("DELETE FROM widgets_off WHERE user_id = ? AND agent_id = ?").run(userId, agentId);
    else this.db.prepare("INSERT OR IGNORE INTO widgets_off (user_id, agent_id) VALUES (?, ?)").run(userId, agentId);
    this.changed(workspaceId, userId);
  }

  // --- the widget-only sign-in ----------------------------------------------------

  /** A new token for the widget extension; it replaces this sign-in's last one. */
  issueToken(sessionHash: string, userId: string, workspaceId: string): string {
    const token = WIDGET_TOKEN_PREFIX + crypto.randomBytes(24).toString("base64url");
    this.db.prepare("INSERT OR REPLACE INTO widget_tokens (hash, session_hash, user_id, workspace_id, created_at) VALUES (?, ?, ?, ?, ?)").run(sha(token), sessionHash, userId, workspaceId, now());
    return token;
  }

  /** Who a widget token is, while the sign-in it came from lasts and they're still in the workspace. */
  resolve(token: string | undefined): WidgetSignIn | null {
    if (!token?.startsWith(WIDGET_TOKEN_PREFIX)) return null;
    const r = this.db.prepare(`SELECT w.session_hash, w.user_id, w.workspace_id FROM widget_tokens w ${LIVE_SESSION} WHERE w.hash = ?`).get(now(), sha(token)) as { session_hash: string; user_id: string; workspace_id: string } | undefined;
    const role = r && this.hub.store.role(r.workspace_id, r.user_id);
    return r && role ? { userId: r.user_id, workspaceId: r.workspace_id, role, sessionHash: r.session_hash } : null;
  }

  /**
   * The two places outside /api/widgets a widget token works: answering what the snapshot offers
   * to answer. Null means "not a widget token answering", and the usual sign-in check goes on (which
   * refuses it). Whatever is allowed here must be handled without an await before it takes effect,
   * so two taps can't both get through.
   */
  answering(req: FastifyRequest): { caller: Caller } | { status: number; error: string } | null {
    const route = `${req.method} ${req.routeOptions?.url}`;
    if (route !== "POST /api/approvals/:id/decide" && route !== "POST /api/channels/:id/messages") return null;
    const who = this.resolve(bearer(req.headers.authorization));
    if (!who) return null;
    const target = (req.params as { id: string }).id;
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const only = (...keys: string[]) => Object.keys(body).every((k) => keys.includes(k));
    const inApp = { status: 403, error: "Open Bubble AI to answer this one." };
    const view = viewOf(this.hub, who);
    if (route === "POST /api/approvals/:id/decide") {
      const a = this.hub.store.approval(target);
      const need = a && approvalNeed(this.hub, view, a);
      if (!a || !need) return { status: 404, error: "That request is gone." };
      if (a.status !== "pending") return { status: 409, error: "That was already answered." };
      const choice = typeof body.approve === "boolean" ? need.choices.find((c) => c.id === (body.approve ? "approve" : "deny")) : undefined;
      if (!choice || choice.openInApp || !only("approve")) return inApp;
    } else {
      const ch = this.hub.store.channel(target);
      const question = ch && openQuestion(this.hub, view, ch);
      if (!question || question.id !== body.replyToId) return { status: 409, error: "That question was already answered." };
      if (!only("body", "replyToId") || !question.choices.some((c) => !c.openInApp && c.label === body.body)) return inApp;
    }
    const actor = { kind: "user" as const, id: who.userId };
    return { caller: { principal: { kind: "session", subjectId: who.userId, workspaceId: who.workspaceId, createdBy: null }, workspaceId: who.workspaceId, actor, viewer: { actor, role: who.role } } };
  }

  // --- what's on the phone, and telling it to refresh ---------------------------------

  setPlaced(who: WidgetSignIn, kinds: PlacedWidget[]) {
    this.db
      .prepare("INSERT OR REPLACE INTO widget_placed (session_hash, user_id, workspace_id, kinds_json, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(who.sessionHash, who.userId, who.workspaceId, JSON.stringify([...new Set(kinds)]), now());
  }

  /** The widgets on any of this person's phones. */
  placed(userId: string, workspaceId: string): PlacedWidget[] {
    const rows = this.db.prepare(`SELECT w.kinds_json FROM widget_placed w ${LIVE_SESSION} WHERE w.user_id = ? AND w.workspace_id = ?`).all(now(), userId, workspaceId) as { kinds_json: string }[];
    return [...new Set(rows.flatMap((r) => JSON.parse(r.kinds_json) as PlacedWidget[]))];
  }

  /**
   * A push already going to someone with a widget on a screen also says to refresh it, and wakes
   * the app to do so. Anyone else's push is left as it was.
   */
  ride(workspaceId: string, userId: string, payload: PushPayload): PushPayload {
    if (!this.placed(userId, workspaceId).length) return payload;
    return { ...payload, aps: { ...payload.aps, "content-available": 1 }, wisp: { ...payload.wisp, widgets: true } };
  }

  /**
   * A person's custom widgets changed: their open app hears at once, and a closed one gets a silent
   * push, at most one per `pushEveryMs`. A change inside that window is sent when it ends.
   */
  private changed(workspaceId: string, userId: string, wake = true) {
    this.hub.broadcast(workspaceId, { type: "widgets_changed" }, (u) => u === userId);
    if (!wake || this.trailing.has(userId) || !this.placed(userId, workspaceId).includes("custom")) return;
    const last = (this.db.prepare("SELECT at FROM widget_pushed WHERE user_id = ?").get(userId) as { at: number } | undefined)?.at;
    const wait = last === undefined ? 0 : last + this.pushEveryMs - this.clock();
    if (wait <= 0) return this.push(workspaceId, userId);
    const timer = setTimeout(() => {
      this.trailing.delete(userId);
      if (this.placed(userId, workspaceId).includes("custom")) this.push(workspaceId, userId);
    }, wait);
    timer.unref?.();
    this.trailing.set(userId, timer);
  }

  private push(workspaceId: string, userId: string) {
    this.db.prepare("INSERT OR REPLACE INTO widget_pushed (user_id, at) VALUES (?, ?)").run(userId, this.clock());
    void this.hub.apns.sendSilent(workspaceId, userId, { kind: "widgets" }).catch(() => {});
  }
}
