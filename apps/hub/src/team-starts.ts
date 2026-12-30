import { randomBytes } from "node:crypto";
import { HOOK_MARK, stepAgentId, WATCH_APP_NAMES, watchStartMatches, type ChannelTeam, type TeamFlow, type TeamStartsState, type TeamStep } from "@bubble-ai/core";
import type { Hub } from "./hub.ts";
import { HOOK_PATH } from "./reach.ts";
import type { FoundEvent } from "./watchers/index.ts";

/** A web link's secret: 24 url-safe characters. */
export const newHookToken = () => randomBytes(18).toString("base64url");

/** What one web link may take: a message's worth, and this many calls a minute. */
export const HOOK_MAX_BODY = 64 * 1024;
export const HOOK_PER_MINUTE = 20;
/** A web link's message, at most. */
const HOOK_MAX_TEXT = 8000;
/** Changes listed in the message an app start opens its run with, at most. */
const MAX_CHANGES = 20;
/** An app start that couldn't be watched (no key yet) is tried again this much later. */
const RETRY_MS = 5 * 60_000;

/** What a team hears when its web link ends with whoever made it. */
export const LINK_ENDED = "This team's web link stopped working, because the person who made it can't change this team any more. Make a new link in the team's steps.";

/** "<channel id>/<step id>": how an app start's watch knows the start it belongs to. */
const keyOf = (channelId: string, stepId: string) => `${channelId}/${stepId}`;

/** What another app sent, as the team's first message: its own words when it sent some, else the data as it came. */
export function hookText(body: unknown): string {
  if (typeof body === "string") return body.trim().slice(0, HOOK_MAX_TEXT);
  if (Buffer.isBuffer(body)) return body.toString("utf8").trim().slice(0, HOOK_MAX_TEXT);
  if (body && typeof body === "object" && !Array.isArray(body)) {
    for (const k of ["text", "message", "content", "body"]) {
      const v = (body as Record<string, unknown>)[k];
      if (typeof v === "string" && v.trim()) return v.trim().slice(0, HOOK_MAX_TEXT);
    }
  }
  if (body === undefined || body === null) return "";
  return JSON.stringify(body, null, 2).slice(0, HOOK_MAX_TEXT);
}

/**
 * A team's starts besides a message and a schedule: app starts (an app's change starts the team) and
 * web links (what another app sends starts it). App starts ride on the hub's watches: each one has a
 * watch of its own, marked with `teamStart` in its config, that hands its changes here instead of to
 * agents. Schedules stay in TeamSchedules; every start runs through `schedules.runStart`.
 */
export class TeamStarts {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  /** why an app start has no watch yet, and when that was found */
  private errors = new Map<string, { why: string; at: number }>();
  private hits = new Map<string, number[]>();
  private soon: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(private hub: Hub) {}

  start() {
    this.timer = setInterval(() => void this.sync().catch(() => {}), 30_000);
    this.timer.unref();
    // left over from before links ended with their maker
    for (const w of this.db.prepare("SELECT id FROM workspaces").all() as { id: string }[]) this.endLinks(w.id);
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.soon) clearTimeout(this.soon);
  }

  private get db() {
    return this.hub.store.db;
  }

  /** A team was saved: its app starts are looked at now rather than on the next round. */
  changed() {
    if (this.stopped || this.soon) return;
    this.soon = setTimeout(() => {
      this.soon = null;
      if (!this.stopped) void this.sync().catch(() => {});
    }, 0);
    this.soon.unref?.();
  }

  // --- app starts ---------------------------------------------------------------------------

  /** The app starts that should be watching now, by "<channel>/<step>". */
  private wanted(): Map<string, { workspaceId: string; channelId: string; team: ChannelTeam; step: TeamStep; userId: string }> {
    const out = new Map<string, { workspaceId: string; channelId: string; team: ChannelTeam; step: TeamStep; userId: string }>();
    const rows = this.db.prepare(`SELECT id FROM channels WHERE kind = 'channel' AND archived_at IS NULL AND settings_json LIKE '%"kind":"watch"%'`).all() as { id: string }[];
    for (const { id } of rows) {
      const ch = this.hub.store.channel(id);
      const team = ch?.settings.team;
      if (!ch || !team) continue;
      for (const s of team.steps ?? []) {
        if (s.kind !== "watch" || s.enabled === false || !s.watchService || !s.scheduledBy) continue;
        // it watches the app of whoever set it up, while they're still here
        if (!this.hub.store.members(ch.workspaceId).some((m) => m.id === s.scheduledBy)) continue;
        out.set(keyOf(id, s.id), { workspaceId: ch.workspaceId, channelId: id, team, step: s, userId: s.scheduledBy });
      }
    }
    return out;
  }

  /** The watches behind app starts. */
  private teamWatches(): { id: string; service: string; userId: string; start: string }[] {
    return this.db.prepare("SELECT id, service, user_id AS userId, json_extract(config_json, '$.teamStart') AS start FROM watches WHERE json_extract(config_json, '$.teamStart') IS NOT NULL").all() as { id: string; service: string; userId: string; start: string }[];
  }

  /** Every app start has a watch on the app it names, and nothing else has one. */
  async sync(at = new Date()) {
    if (this.busy) return;
    this.busy = true;
    try {
      const want = this.wanted();
      const have = new Set<string>();
      for (const w of this.teamWatches()) {
        const s = want.get(w.start);
        if (!s || s.step.watchService !== w.service || s.userId !== w.userId) this.hub.watches.remove(w.id);
        else have.add(w.start);
      }
      for (const k of [...this.errors.keys()]) if (!want.has(k)) this.errors.delete(k);
      for (const [k, s] of want) {
        if (have.has(k)) {
          this.errors.delete(k);
          continue;
        }
        const tried = this.errors.get(k);
        if (tried && at.getTime() - tried.at < RETRY_MS) continue;
        // the key comes from the agents on the team, the way their own watches find it
        const agents = [...new Set((s.team.steps ?? []).map((x) => stepAgentId(s.team, x)).filter((a): a is string => !!a))];
        const made = await this.hub.watches.create({ workspaceId: s.workspaceId, userId: s.userId, agentIds: [], service: s.step.watchService!, teamStart: k, keyFrom: agents, createdBy: s.userId });
        if ("error" in made) this.errors.set(k, { why: made.error, at: at.getTime() });
        else this.errors.delete(k);
      }
    } finally {
      this.busy = false;
    }
  }

  /** An app start's watch saw changes: the ones it waits for start the team, all in one message. */
  watchFired(start: string, service: string, events: FoundEvent[]) {
    const [channelId, stepId] = start.split("/");
    const ch = this.hub.store.channel(channelId);
    const step = ch?.settings.team?.steps?.find((s) => s.id === stepId && s.kind === "watch");
    if (!ch || !step || step.enabled === false) return;
    const hits = events.filter((e) => watchStartMatches(step, e.kind));
    if (!hits.length) return;
    const app = WATCH_APP_NAMES[step.watchService!] ?? service;
    // an agent on the team is at its plan's limit: the steps would only fail, so this one is skipped and said once
    const team = ch.settings.team!;
    const stuck = (team.steps ?? []).flatMap((x) => {
      const a = this.hub.store.agent(stepAgentId(team, x) ?? "");
      const reached = a && this.hub.limits.reached(a, new Date());
      return a && reached ? [{ a, reached }] : [];
    })[0];
    if (stuck) {
      this.hub.limits.saySkipped(stuck.a, channelId, `watch:${start}`, step.scheduledBy ?? null, stuck.reached, `what changed in ${app}`, new Date());
      return;
    }
    const lines = hits.slice(0, MAX_CHANGES).map((e) => `- ${e.title}${e.actor ? ` (${e.actor})` : ""}${e.preview ? `: ${e.preview}` : ""}${e.url ? `\n  ${e.url}` : ""}`);
    const more = hits.length > MAX_CHANGES ? `\n…and ${hits.length - MAX_CHANGES} more.` : "";
    this.hub.schedules.runStart(channelId, stepId, null, `${hits.length === 1 ? "Something changed" : `${hits.length} things changed`} in ${app}:\n${lines.join("\n")}${more}`, app);
  }

  // --- web links ----------------------------------------------------------------------------

  /** The team and start a web link's secret belongs to. */
  private byToken(token: string): { channelId: string; step: TeamStep } | null {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
    const needle = `"hookToken":"${token}"`;
    const rows = this.db.prepare("SELECT id FROM channels WHERE kind = 'channel' AND archived_at IS NULL AND instr(settings_json, ?) > 0").all(needle) as { id: string }[];
    for (const { id } of rows) {
      const step = this.hub.store.channel(id)?.settings.team?.steps?.find((s) => s.kind === "hook" && s.hookToken === token);
      if (step) return { channelId: id, step };
    }
    return null;
  }

  /**
   * A web link lasts as long as whoever made it (or had an agent make it) can change its team: they know the address, and
   * whoever has it can start the team. Then its secret is gone for good, and the team hears about it if it was on, since
   * what used the link needs a new one. (`hookBy` null: made for nobody, so it stays. Older ones only have who switched it on.)
   */
  endLinks(workspaceId: string) {
    const { store } = this.hub;
    const rows = this.db.prepare(`SELECT id FROM channels WHERE workspace_id = ? AND kind = 'channel' AND instr(settings_json, '"hookToken":"') > 0`).all(workspaceId) as { id: string }[];
    for (const { id } of rows) {
      const ch = store.channel(id);
      const team = ch?.settings.team;
      if (!ch || !team?.steps) continue;
      const sees = this.hub.audience(id);
      const over = (s: TeamStep) => {
        const by = s.kind === "hook" && s.hookToken ? (s.hookBy !== undefined ? s.hookBy : s.scheduledBy) : null;
        const role = by && store.role(workspaceId, by);
        return !!by && (!role || role === "guest" || sees?.(by) === false);
      };
      if (!team.steps.some(over)) continue;
      const steps = team.steps.map((s) => (over(s) ? { ...s, hookToken: undefined, hookBy: undefined } : s));
      store.updateChannel(id, { settings: { ...ch.settings, team: { ...team, steps } } });
      if (!ch.archivedAt && team.steps.some((s) => over(s) && s.enabled !== false)) {
        const said = store.insertMessage({ channelId: id, threadId: null, author: { kind: "user", id: "system" }, body: "", parts: [{ type: "status", text: LINK_ENDED }], hop: 0 });
        this.hub.broadcast(workspaceId, { type: "message", message: said }, sees);
      }
      this.hub.broadcast(workspaceId, { type: "channels_changed" });
    }
  }

  /** Too many calls to one link in the last minute? */
  private tooMany(token: string, at = Date.now()): boolean {
    const recent = (this.hits.get(token) ?? []).filter((t) => at - t < 60_000);
    if (recent.length >= HOOK_PER_MINUTE) {
      this.hits.set(token, recent);
      return true;
    }
    this.hits.set(token, [...recent, at]);
    if (this.hits.size > 1000) for (const [k, v] of this.hits) if (!v.some((t) => at - t < 60_000)) this.hits.delete(k);
    return false;
  }

  /** Another app called a web link. */
  hookCalled(token: string, body: unknown): { code: number; flow?: TeamFlow; error?: string } {
    const found = this.byToken(token);
    if (!found || found.step.enabled === false) return { code: 404, error: "There's no web link here." };
    if (this.tooMany(token)) return { code: 429, error: "Too many calls to this link. Try again in a minute." };
    const text = hookText(body);
    if (!text) return { code: 400, error: "Send some text (or JSON) to start the team." };
    const flow = this.hub.schedules.runStart(found.channelId, found.step.id, null, text, HOOK_MARK);
    return flow ? { code: 202, flow } : { code: 409, error: "This team can't start right now." };
  }

  /** Try it: a person sends a test through a web link (or starts an app start by hand). */
  tryStart(channelId: string, stepId: string, by: string | null): TeamFlow | null {
    const step = this.hub.store.channel(channelId)?.settings.team?.steps?.find((s) => s.id === stepId);
    if (!step) return null;
    if (step.kind === "hook") return this.hub.schedules.runStart(channelId, stepId, by, "A test from Try it on the team's web link.", HOOK_MARK);
    if (step.kind === "watch") return this.hub.schedules.runStart(channelId, stepId, by, `A test: pretend something changed in ${WATCH_APP_NAMES[step.watchService!] ?? "the app"}.`, WATCH_APP_NAMES[step.watchService!] ?? "App");
    return null;
  }

  // --- what apps show -----------------------------------------------------------------------

  async state(channelId: string, isOwner: boolean): Promise<TeamStartsState> {
    const steps = this.hub.store.channel(channelId)?.settings.team?.steps ?? [];
    const hooks: TeamStartsState["hooks"] = {};
    const watches: TeamStartsState["watches"] = {};
    const byStart = new Map(this.teamWatches().map((w) => [w.start, w.id]));
    for (const s of steps) {
      if (s.kind === "hook" && s.hookToken) hooks[s.id] = { path: `${HOOK_PATH}/${s.hookToken}` };
      if (s.kind === "watch") {
        const wid = byStart.get(keyOf(channelId, s.id));
        const w = wid ? this.hub.watches.get(wid) : undefined;
        const why = this.errors.get(keyOf(channelId, s.id))?.why ?? null;
        watches[s.id] = { error: w ? w.lastError : (why ?? (s.enabled === false ? null : "Setting it up…")), lastLookedAt: w?.lastPolledAt ?? null };
      }
    }
    const door = await this.hub.reach.hookUrl();
    return { hooks, watches, publicBase: door ?? this.hub.reach.cloudflare.status().url ?? null, canOpenDoor: isOwner };
  }
}
