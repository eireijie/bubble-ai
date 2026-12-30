/**
 * Live Activities for an agent's long job: what it's doing, since when, and how far its sub-agents
 * are. A phone gives the hub a push-to-start token and, per activity, an update token; the hub
 * follows the sessions engine's events and pushes through APNs. Format per Apple's "Starting and
 * updating Live Activities with ActivityKit push notifications".
 */
import {
  ACTIVITY_ATTRIBUTES_TYPE,
  defaultAppearance,
  parseSessionId,
  widgetLook,
  type ActivityEvent,
  type AgentJobAttributes,
  type AgentJobState,
  type ClientEvent,
  type Session,
} from "@bubble-ai/core";
import { now } from "./auth.ts";
import type { Hub } from "./hub.ts";
import { ownChannel, viewOf, widgetText } from "./widget-snapshot.ts";
import { LIVE_SESSION, type WidgetSignIn } from "./widgets.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS widget_activities (
  token TEXT PRIMARY KEY, session_hash TEXT NOT NULL REFERENCES tokens(hash) ON DELETE CASCADE,
  user_id TEXT NOT NULL, workspace_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('start','update')),
  activity TEXT NOT NULL DEFAULT '', bundle_id TEXT, environment TEXT, created_at TEXT NOT NULL,
  UNIQUE (session_hash, kind, activity)
);
CREATE INDEX IF NOT EXISTS widget_activities_by_activity ON widget_activities(workspace_id, activity);
`;

interface Row {
  token: string;
  user_id: string;
  session_hash: string;
  bundle_id: string | null;
  environment: "production" | "sandbox" | null;
}

export interface ActivityToken {
  kind: "start" | "update";
  token: string;
  /** which activity an update token is for */
  sessionId?: string;
  bundleId?: string;
  environment?: "production" | "sandbox";
}

/** An update that says nothing new is not sent; "stale" after this long without one. */
const STALE_S = 10 * 60;
/** How long a finished one stays on the Lock Screen. */
const DISMISS_S = 15 * 60;
const LINE_MAX = 80;
const DEAD = new Set(["BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic", "ExpiredToken"]);
const ENDED = new Set(["done", "failed", "stopped"]);
const VAGUE = new Set(["Thinking", "Writing a reply", "Using a tool"]);
const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

export class LiveActivities {
  /** how long a job runs before the hub puts it on the Lock Screen */
  longJobMs = 60_000;
  updateEveryMs = 15_000;
  private starting = new Map<string, NodeJS.Timeout>();
  /** runs already started on someone's phone, so one job starts one activity */
  private started = new Set<string>();
  private sent = new Map<string, { at: number; signature: string; state: string; timer?: NodeJS.Timeout }>();

  constructor(private hub: Hub) {
    hub.store.db.exec(SCHEMA);
  }

  private get db() {
    return this.hub.store.db;
  }

  shutdown() {
    for (const t of this.starting.values()) clearTimeout(t);
    for (const s of this.sent.values()) clearTimeout(s.timer);
    this.starting.clear();
    this.sent.clear();
  }

  register(who: WidgetSignIn, t: ActivityToken): { error: string } | null {
    const activity = t.kind === "update" ? (t.sessionId ?? "") : "";
    const session = activity ? this.session(who.workspaceId, activity) : null;
    if (t.kind === "update" && (!session || !this.mayFollow(who, session))) return { error: "That job is gone." };
    const token = t.token.toLowerCase();
    this.db.prepare("DELETE FROM widget_activities WHERE token = ?").run(token);
    this.db
      .prepare("INSERT OR REPLACE INTO widget_activities (token, session_hash, user_id, workspace_id, kind, activity, bundle_id, environment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(token, who.sessionHash, who.userId, who.workspaceId, t.kind, activity, t.bundleId ?? null, t.environment ?? null, now());
    // the job may have moved on, or ended, before the token arrived
    if (session) this.follow(who.workspaceId, session);
    return null;
  }

  onBroadcast(workspaceId: string, event: ClientEvent) {
    if (event.type !== "session_changed" && event.type !== "session_progress" && event.type !== "session_removed") return;
    if (!this.db.prepare("SELECT 1 FROM widget_activities WHERE workspace_id = ? LIMIT 1").get(workspaceId)) return;
    try {
      if (event.type === "session_removed") return this.removed(workspaceId, event.id);
      const session = event.type === "session_changed" ? event.session : this.session(workspaceId, event.id);
      if (!session) return;
      this.follow(workspaceId, session);
      if (event.type === "session_changed") this.maybeStart(workspaceId, session);
    } catch {}
  }

  private session(workspaceId: string, sid: string): Session | null {
    const key = parseSessionId(sid);
    const row = key && this.hub.sessions.rows(workspaceId, key)[0];
    return row ? this.hub.sessions.view(workspaceId, row) : null;
  }

  private mayFollow(who: { workspaceId: string; userId: string; sessionHash: string }, s: Session): boolean {
    const role = this.hub.store.role(who.workspaceId, who.userId);
    return (role === "owner" || role === "member") && ownChannel(viewOf(this.hub, { ...who, role }), this.hub.store.channel(s.channelId));
  }

  private rows(workspaceId: string, kind: "start" | "update", activity: string, userId?: string): Row[] {
    return this.db
      .prepare(`SELECT w.token, w.user_id, w.session_hash, w.bundle_id, w.environment FROM widget_activities w ${LIVE_SESSION} WHERE w.workspace_id = ? AND w.kind = ? AND w.activity = ?${userId ? " AND w.user_id = ?" : ""}`)
      .all(...[now(), workspaceId, kind, activity, ...(userId ? [userId] : [])]) as Row[];
  }

  private forget(token: string) {
    this.db.prepare("DELETE FROM widget_activities WHERE token = ?").run(token);
    clearTimeout(this.sent.get(token)?.timer);
    this.sent.delete(token);
  }

  private state(workspaceId: string, s: Session): AgentJobState {
    // the phone's activity knows no "paused": it ends it, and the line says why
    const state = s.state === "queued" ? "working" : s.state === "paused" ? "stopped" : s.state;
    const said =
      state === "waiting" ? (s.note ?? "Needs your OK")
      : state === "done" ? "Done"
      : state === "failed" ? (s.note ?? "Couldn't finish")
      : state === "stopped" ? (s.state === "paused" ? "Paused" : "Stopped")
      : s.state === "queued" ? "Waiting for its turn"
      : (s.step && !VAGUE.has(s.step) ? s.step : null) || s.asked || "Working";
    return {
      state,
      line: widgetText(this.hub, workspaceId, said, LINE_MAX).text,
      startedAt: seconds(s.startedAt),
      ...(ENDED.has(state) ? { endedAt: seconds(s.finishedAt ?? s.lastActivityAt) } : {}),
      ...(s.subAgents.length ? { done: s.subAgents.filter((a) => a.state !== "working").length, total: s.subAgents.length } : {}),
    };
  }

  private attributes(workspaceId: string, s: Session): AgentJobAttributes {
    const agent = this.hub.store.agent(s.agentId)!;
    return {
      sessionId: s.id,
      agentId: agent.id,
      agentName: widgetText(this.hub, workspaceId, agent.name, 40).text,
      channelId: s.channelId,
      ...(s.threadId ? { threadId: s.threadId } : {}),
      look: widgetLook(agent.settings.appearance ?? defaultAppearance(agent.handle)),
    };
  }

  /** Bring every activity showing this job up to date. */
  private follow(workspaceId: string, s: Session) {
    if (s.state !== "working") {
      clearTimeout(this.starting.get(s.id));
      this.starting.delete(s.id);
    }
    const rows = this.rows(workspaceId, "update", s.id);
    if (!rows.length) return;
    const state = this.state(workspaceId, s);
    for (const r of rows) {
      // someone who can no longer see the chat stops hearing about it
      if (!this.mayFollow({ workspaceId, userId: r.user_id, sessionHash: r.session_hash }, s)) this.forget(r.token);
      else this.update(workspaceId, r, s.id, state);
    }
  }

  private update(workspaceId: string, r: Row, sid: string, state: AgentJobState) {
    const had = this.sent.get(r.token);
    clearTimeout(had?.timer);
    const signature = JSON.stringify(state);
    if (had?.signature === signature) return;
    // a new step can wait its turn; needing the person, or being over, can't
    const wait = had && had.state === state.state ? had.at + this.updateEveryMs - Date.now() : 0;
    if (wait > 0) {
      had!.timer = setTimeout(() => {
        const s = this.session(workspaceId, sid);
        if (s) this.follow(workspaceId, s);
      }, wait);
      had!.timer.unref?.();
      return;
    }
    const at = Math.floor(Date.now() / 1000);
    const ended = ENDED.has(state.state);
    this.sent.set(r.token, { at: Date.now(), signature, state: state.state });
    this.send(workspaceId, r, ended ? "end" : "update", { "content-state": state, ...(ended ? { "dismissal-date": at + DISMISS_S } : { "stale-date": at + STALE_S }) }, ended || state.state === "waiting" ? 10 : 5);
    if (ended) this.forget(r.token);
  }

  private removed(workspaceId: string, sid: string) {
    clearTimeout(this.starting.get(sid));
    this.starting.delete(sid);
    const at = Math.floor(Date.now() / 1000);
    for (const r of this.rows(workspaceId, "update", sid)) {
      this.send(workspaceId, r, "end", { "content-state": { state: "stopped", line: "Stopped", startedAt: at, endedAt: at } satisfies AgentJobState, "dismissal-date": at }, 10);
      this.forget(r.token);
    }
  }

  /** A job someone asked for that keeps going gets an activity on their phone. */
  private maybeStart(workspaceId: string, s: Session) {
    if (s.state !== "working" || s.background || this.starting.has(s.id) || this.started.has(s.runId)) return;
    const who = this.hub.store.run(s.runId)?.requestedBy;
    if (!who || !this.rows(workspaceId, "start", "", who).length) return;
    const timer = setTimeout(() => {
      this.starting.delete(s.id);
      const current = this.session(workspaceId, s.id);
      if (!current || current.state !== "working" || current.runId !== s.runId) return;
      // already showing on their phone (the app started it, or an earlier run of this chat did)
      if (this.rows(workspaceId, "update", s.id, who).length) return;
      this.started.add(s.runId);
      if (this.started.size > 2000) this.started.delete(this.started.values().next().value!);
      const state = this.state(workspaceId, current);
      const attributes = this.attributes(workspaceId, current);
      for (const r of this.rows(workspaceId, "start", "", who)) {
        if (!this.mayFollow({ workspaceId, userId: who, sessionHash: r.session_hash }, current)) continue;
        this.send(workspaceId, r, "start", { "content-state": state, "attributes-type": ACTIVITY_ATTRIBUTES_TYPE, attributes, "input-push-token": 1, alert: { title: attributes.agentName, body: state.line }, "stale-date": Math.floor(Date.now() / 1000) + STALE_S }, 10);
      }
    }, this.longJobMs);
    timer.unref?.();
    this.starting.set(s.id, timer);
  }

  private send(workspaceId: string, r: Row, event: ActivityEvent, aps: Record<string, unknown>, priority: 5 | 10) {
    const body = JSON.stringify({ aps: { timestamp: Math.floor(Date.now() / 1000), event, ...aps } });
    void this.hub.apns
      .sendActivity(workspaceId, { token: r.token, bundleId: r.bundle_id, environment: r.environment }, body, priority)
      .then((res) => {
        if (res && (res.status === 410 || (res.status === 400 && DEAD.has(res.reason ?? "")))) this.forget(r.token);
      })
      .catch(() => {});
  }
}
