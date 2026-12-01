import { aboutKey, connectorSlug, frameOutside, watchEstimate, WATCH_SERVICES, type AgentWatching, type AppEvent, type Connector, type Watch, type WatchService, type WatchServiceInfo } from "@bubble-ai/core";
import { id, now } from "./auth.ts";
import { inQuietHours, SLOW_DOWN_AT } from "./background.ts";
import { isPublicUrl } from "./connector-auth.ts";
import { APPLE_WATCH_MINUTES } from "./apple.ts";
import { featureOn } from "./features.ts";
import type { Hub } from "./hub.ts";
import { appState, compare, itemsOf, openApp, partial, readOnlyTool, runnerCall, toolLabel, type AppLink, type ToolAnswer } from "./mcp-watch.ts";
import { addedLines, lineKey, readPage } from "./page-diff.ts";
import { WatchError, watcherFor, WATCHERS, type FoundEvent } from "./watchers/index.ts";

/** A check waits this long after the last change, so a burst of edits is one check. */
export const DEBOUNCE_MS = 2 * 60_000;
/** …but never longer than this after the first change it holds. */
export const MAX_WAIT_MS = 10 * 60_000;
/** Changes in one check, at most; the rest go in the next. */
const MAX_EVENTS_PER_CHECK = 40;
/** Delivered changes are kept this long (titles and links only), for "what it watched" and repeats. */
const KEEP_DELIVERED_MS = 7 * 24 * 60 * 60_000;
/** Changes that never reached an agent (its background work was off, the allowance was used up) are dropped after this. */
const KEEP_UNDELIVERED_MS = 2 * 24 * 60 * 60_000;
/** …unless they wait because the agent's plan is paused, which can last a weekly window: then they're kept this long. */
const KEEP_HELD_MS = 14 * 24 * 60 * 60_000;
/** Previews (a message line, a subject) go once the agent has seen them, or after this. */
const KEEP_PREVIEW_MS = 24 * 60 * 60_000;
/** A key that was refused is tried again this much later. */
const BAD_KEY_RETRY_MIN = 6 * 60;
/** A reminder never comes sooner than this after the first mention… */
export const REMIND_AFTER_MS = 4 * 60 * 60_000;
/** …unless what it's about is due before then: then halfway to the due time, and not sooner than this. */
const REMIND_AFTER_MIN_MS = 15 * 60_000;
/** Something due within this long is urgent enough for a reminder. */
export const URGENT_WITHIN_MS = 24 * 60 * 60_000;
/** Things it raised are listed in its checks for this long. */
const MENTIONS_SHOWN_MS = 30 * 24 * 60 * 60_000;
/** A site only the agent's browser can see: each look is a check, so it's slow on purpose. */
export const BROWSER_EVERY_MINUTES = 6 * 60;
export const BROWSER_MIN_MINUTES = 2 * 60;
/** A page Bubble AI reads itself costs nothing to look at, so it can be looked at as often as the person needs ("tell me when the deploy fails"). */
export const PAGE_EVERY_MINUTES = 15;
export const PAGE_MIN_MINUTES = 2;
/** A page Bubble AI could read that fails this many looks in a row is handed to the agent's browser. */
const PAGE_FAILS_BEFORE_AGENT = 3;
/** Quiet looks in a row that keep doubling a signed-in site's wait (capped at a day). */
const MAX_QUIET_LOOKS = 4;
/** New lines from the page, at most, passed to the agent. */
const MAX_NEW_LINES = 15;
/** Any connected app (service "mcp"): how often Bubble AI calls its reading tool, and at the most. */
export const APP_EVERY_MINUTES = 10;
export const APP_MIN_MINUTES = 2;
/** An app that says itself when its resource changes is still looked at this often, in case a word was missed. */
const LISTENING_EVERY_MINUTES = 60;
/** After failing to listen to an app, try again this much later (a day when it can't say at all). */
const LISTEN_RETRY_MS = 10 * 60_000;
const CANT_LISTEN_RETRY_MS = 24 * 60 * 60_000;
/** In a browser check's preview: what to look for, then this, then the lines Bubble AI saw added. */
const NEW_ON_PAGE = "\n[new on the page]\n";

/**
 * Where a website watch stands. `page`: Bubble AI reads it itself and keeps a key per line (no text), and the
 * agent is woken only when lines were added. Otherwise the agent looks in its own browser, and `quiet`
 * counts its looks in a row that found nothing to say.
 */
type SiteState = { page?: string[]; fails?: number; quiet?: number };
const siteState = (cursor: string | null): SiteState => {
  try {
    return cursor ? (JSON.parse(cursor) as SiteState) : {};
  } catch {
    return {};
  }
};

type WatchRow = {
  id: string;
  workspace_id: string;
  user_id: string;
  service: WatchService;
  label: string;
  connector_id: string | null;
  secret_json: string;
  config_json: string;
  cursor: string | null;
  every_minutes: number;
  paused: number;
  last_polled_at: string | null;
  next_poll_at: string | null;
  last_error: string | null;
  created_by: string | null;
  created_at: string;
};

export interface WatchInput {
  workspaceId: string;
  userId: string;
  agentIds: string[];
  service: WatchService;
  /** whose key to use; found among the agents' connectors when left out */
  connectorId?: string | null;
  /** a key for this watch alone, e.g. one the agent made during setup */
  secrets?: Record<string, string>;
  config?: Record<string, string | string[]>;
  label?: string;
  everyMinutes?: number;
  createdBy: string | null;
  /** a team's app start ("<channel>/<step>") owns it: its changes start the team instead of waking agents, and it isn't in anyone's list */
  teamStart?: string;
  /** for a team's app start: the agents whose connectors may hold the app's key */
  keyFrom?: string[];
}

/** Something an agent raised with a person on its own. Per person, across all their agents. */
export interface Mention {
  about: string;
  /** the agent that raised it first */
  agentId: string | null;
  messageId: string | null;
  saidAt: string;
  /** when it's due, if it's tied to a time: a reminder may come sooner when this is close */
  dueAt: string | null;
  /** they answered, reacted or tapped a quick reply: settled for good */
  answeredAt: string | null;
  remindedAt: string | null;
  reminderAgentId: string | null;
  reminderMessageId: string | null;
}

/** What message_person may send about a key: a first mention, the one reminder, or nothing. */
export type MayRaise = { ok: true; reminder: boolean; /** the key it's kept under: the first one used for the item */ about: string } | { ok: false; error: string };

/** The parts of a key that look like an item's id (long, with digits): "gmail:1a232c4433368d43" → ["1a232c4433368d43"]. */
export function itemIds(key: string): string[] {
  const whole = key.toLowerCase().split(/[^a-z0-9_-]+/);
  // a whole token ("eng-1234-ab12cd34"), and its parts ("dinner-1a232c44…" → "1a232c44…")
  return [...new Set([...whole, ...whole.flatMap((t) => t.split(/[-_]+/))].filter((t) => t.length >= 8 && /\d/.test(t) && (/[a-z]/.test(t) || t.length >= 10)))];
}

const BROWSER_INFO: WatchServiceInfo = {
  service: "browser",
  name: "A website, in the agent's browser",
  catalogIds: [],
  howToConnect:
    "Any web page: give the address and what to look for. A page anyone can open (a status page, a listing) is read by Bubble AI itself, at no cost, as often as every few minutes (every 15 unless told), and the agent is woken only when its text changes. A site behind a sign-in (Google, Meta, school and bank sites…) is opened in the agent's computer's browser, where the person signed in (or with login_fill): that costs a check each time, so it's slow on purpose.",
  watches: "whatever the person asks it to look for on one site",
  everyMinutes: BROWSER_EVERY_MINUTES,
  minMinutes: PAGE_MIN_MINUTES,
  available: true,
  unavailableReason: null,
};

const APP_INFO: WatchServiceInfo = {
  service: "mcp",
  name: "Any connected app",
  catalogIds: [],
  howToConnect:
    'For any app you reach through a connector (Composio, an MCP server someone added): pick one of its tools that only reads and lists what you\'d want to hear about (recent emails, open issues, new orders), and the arguments to call it with. Pass `app` (the connector\'s name), config.tool and config.args (JSON). For a tool that runs other tools, like Composio\'s execute tool, name the reading tool inside the arguments. Bubble AI calls it itself, at no token cost, and wakes you only with what\'s new. An app\'s resource works too (config.resource): Bubble AI listens when the app can say it changed.',
  watches: "whatever a reading tool of the app lists: new or changed items",
  everyMinutes: APP_EVERY_MINUTES,
  minMinutes: APP_MIN_MINUTES,
  available: true,
  unavailableReason: null,
};

/** What each built-in watch tells about, in a few words, for screens. */
const WATCH_WHAT: Partial<Record<WatchService, string>> = {
  gmail: "New email",
  gcal: "Calendar changes",
  gdrive: "Files change",
  github: "Reviews and mentions",
  slack: "New messages",
  notion: "Pages change",
  linear: "Issues change",
  jira: "Issues change",
  stripe: "Payments change",
  browser: "The page changes",
  apple: "Messages and reminders",
};
const READ_WORDS = new Set("list get fetch search find read query retrieve lookup show browse view recent latest all my".split(" "));

/**
 * A watch as a screen names it: the app ("Gmail", "Inbox") and what it tells about ("New email",
 * "Messages change"). An app watch's label is "<app>: <tool in words>"; its reading verbs go.
 */
export function watchWords(w: Pick<Watch, "service" | "label">, connectorName?: string): { app: string; what: string } {
  if (w.service !== "mcp") return { app: connectorName ?? watcherFor(w.service)?.name ?? w.label, what: WATCH_WHAT[w.service] ?? "Changes" };
  const cut = w.label.indexOf(": ");
  const app = connectorName ?? (cut > 0 ? w.label.slice(0, cut) : w.label);
  const rest = cut > 0 ? w.label.slice(cut + 2) : "";
  const appWords = new Set(app.toLowerCase().split(/\W+/));
  const noun = rest.split(/\s+/).filter((x) => x && !READ_WORDS.has(x.toLowerCase()) && !appWords.has(x.toLowerCase())).join(" ");
  return { app, what: noun ? `${noun[0]!.toUpperCase()}${noun.slice(1)} change` : "Changes" };
}

/** The text of an app's error answer, a line at most. */
const answerText = (a: ToolAnswer) =>
  (a.content ?? [])
    .map((c) => (c && typeof c === "object" && "text" in c && typeof (c as { text: unknown }).text === "string" ? (c as { text: string }).text : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300) || "an error";

/**
 * Watches on people's apps. Every so often the hub asks each app what changed since it last
 * looked (a cursor per watch, no model involved), keeps one short line per change for each agent
 * on the watch, and wakes the agent with a batch once things settle. The agent decides whether to
 * say anything, and says each thing once: `message_person` with an `about` key it already used
 * is refused unless the person answered.
 */
export class Watches {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  /** apps listened to for a watch (MCP resource subscriptions), by watch */
  private listening = new Map<string, { link: AppLink; uri: string }>();
  /** when listening for a watch last failed, and how long to wait before trying again */
  private listenFailed = new Map<string, number>();

  /** Only public addresses, so a watch can't be pointed inside the hub's network. Tests replace it. */
  fetch: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!(await isPublicUrl(url))) throw new WatchError("Watches can only reach public addresses.", true);
    return this.hub.fetchImpl(input, { ...init, redirect: "error" });
  };

  constructor(private hub: Hub) {}

  start() {
    this.timer = setInterval(() => void this.tick(), 30_000);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    for (const l of this.listening.values()) void l.link.close();
    this.listening.clear();
  }

  private get db() {
    return this.hub.store.db;
  }

  // --- what can be watched -------------------------------------------------------------

  services(): WatchServiceInfo[] {
    return [
      ...WATCHERS.map((w) => {
        const why = w.unavailable?.() ?? null;
        return { service: w.service, name: w.name, catalogIds: w.catalogIds, howToConnect: w.howToConnect, watches: w.watches, everyMinutes: w.everyMinutes, minMinutes: w.minMinutes, available: !why, unavailableReason: why };
      }),
      BROWSER_INFO,
      APP_INFO,
    ];
  }

  // --- the watches themselves ------------------------------------------------------------

  private row(watchId: string) {
    return this.db.prepare("SELECT * FROM watches WHERE id = ?").get(watchId) as WatchRow | undefined;
  }

  private agentIds(watchId: string) {
    return (this.db.prepare("SELECT agent_id FROM watch_agents WHERE watch_id = ? ORDER BY agent_id").all(watchId) as { agent_id: string }[]).map((r) => r.agent_id);
  }

  private view(r: WatchRow): Watch {
    const recent = (this.db.prepare("SELECT COUNT(DISTINCT item_id || happened_at) AS n FROM app_events WHERE watch_id = ? AND kind != 'browser_check' AND created_at > ?").get(r.id, new Date(Date.now() - KEEP_DELIVERED_MS).toISOString()) as { n: number }).n;
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      userId: r.user_id,
      service: r.service,
      label: r.label,
      connectorId: r.connector_id,
      hasOwnKey: Object.keys(JSON.parse(r.secret_json)).length > 0,
      config: JSON.parse(r.config_json),
      agentIds: this.agentIds(r.id),
      everyMinutes: r.every_minutes,
      paused: !!r.paused,
      lastPolledAt: r.last_polled_at,
      nextPollAt: r.next_poll_at,
      lastError: r.last_error,
      recentEvents: recent,
      createdBy: r.created_by,
      createdAt: r.created_at,
    };
  }

  get(watchId: string): Watch | undefined {
    const r = this.row(watchId);
    return r && this.view(r);
  }

  /** A person's watches, or the ones an agent is on. */
  list(workspaceId: string, by: { userId?: string; agentId?: string }): Watch[] {
    const rows = by.agentId
      ? (this.db.prepare("SELECT w.* FROM watches w JOIN watch_agents a ON a.watch_id = w.id WHERE w.workspace_id = ? AND a.agent_id = ?" + (by.userId ? " AND w.user_id = ?" : "") + " ORDER BY w.created_at").all(...[workspaceId, by.agentId, ...(by.userId ? [by.userId] : [])]) as WatchRow[])
      : // a team's app starts belong to the team, not to the person's own watches
        (this.db.prepare("SELECT * FROM watches WHERE workspace_id = ? AND user_id = ? AND json_extract(config_json, '$.teamStart') IS NULL ORDER BY created_at").all(workspaceId, by.userId ?? "") as WatchRow[]);
    return rows.map((r) => this.view(r));
  }

  /** The running watches an agent is on for one person (they wake it themselves when something changes). */
  active(agentId: string, userId: string): { service: WatchService; connectorId: string | null }[] {
    return (this.db.prepare("SELECT w.service, w.connector_id AS connectorId FROM watches w JOIN watch_agents a ON a.watch_id = w.id WHERE a.agent_id = ? AND w.user_id = ? AND w.paused = 0").all(agentId, userId) as { service: WatchService; connectorId: string | null }[]);
  }

  /** Whether Bubble AI reads this website watch's page itself (so the agent is only woken when it changes). */
  readsPage(watchId: string) {
    return !!siteState(this.row(watchId)?.cursor ?? null).page;
  }

  /**
   * The person changed how often an agent checks for them (from `wasEvery` minutes): its website watches follow, so
   * "checks every 3 hours" means the same thing for both. Only watches this agent alone is on. A page Bubble AI
   * reads itself follows only if it was at the agent's pace: one asked for at its own ("every 5 minutes, for the
   * deploy") keeps it, since looking costs nothing.
   */
  followPace(agentId: string, userId: string, everyMinutes: number, wasEvery?: number) {
    const rows = this.db.prepare("SELECT w.* FROM watches w JOIN watch_agents a ON a.watch_id = w.id WHERE a.agent_id = ? AND w.user_id = ? AND w.service = 'browser' AND (SELECT COUNT(*) FROM watch_agents x WHERE x.watch_id = w.id) = 1").all(agentId, userId) as WatchRow[];
    for (const r of rows) {
      const page = !!siteState(r.cursor).page;
      if (page && r.every_minutes !== wasEvery) continue;
      const every = Math.min(24 * 60, Math.max(page ? PAGE_MIN_MINUTES : BROWSER_MIN_MINUTES, Math.round(everyMinutes)));
      if (r.every_minutes === every) continue;
      const from = r.last_polled_at ? new Date(r.last_polled_at).getTime() : Date.now();
      this.db.prepare("UPDATE watches SET every_minutes = ?, next_poll_at = ? WHERE id = ?").run(every, new Date(from + every * 60_000).toISOString(), r.id);
    }
    if (rows.length) this.changed(this.hub.store.agent(agentId)?.workspaceId ?? "", [agentId]);
  }

  /** The values a watch signs in with: its own key over its connector's. */
  private creds(r: Pick<WatchRow, "connector_id" | "secret_json">): Record<string, string> {
    return { ...(r.connector_id ? this.hub.connectors.values(r.connector_id) ?? {} : {}), ...JSON.parse(r.secret_json) };
  }

  /** Why an agent may not get this watch's changes, or null when it may. */
  private whyNotFor(w: Pick<WatchRow, "workspace_id" | "user_id" | "service" | "connector_id" | "cursor">, agentId: string): string | null {
    const agent = this.hub.store.agent(agentId);
    if (!agent || agent.workspaceId !== w.workspace_id) return "agent not found";
    if (this.hub.whyNotAllowed(agent, w.user_id) || !this.hub.answers(agent, w.user_id)) return `${agent.name} doesn't work for that person`;
    // a page Bubble AI reads itself needs no computer; only a site behind a sign-in is looked at in the agent's browser
    if (w.service === "browser" && !agent.computerId && !siteState(w.cursor).page) return `${agent.name} has no computer of its own to look at this site in a browser`;
    if (w.connector_id && !this.hub.connectors.forAgent(agentId).some((c) => c.id === w.connector_id)) return `${agent.name} isn't connected to that app`;
    return null;
  }

  /** Start watching. The first look happens now, so a wrong key is caught while someone is there to fix it. */
  async create(input: WatchInput): Promise<Watch | { error: string }> {
    const { service } = input;
    if (!(WATCH_SERVICES as readonly string[]).includes(service)) return { error: `can't watch "${service}"; pick one of ${WATCH_SERVICES.filter((s) => s !== "apple").join(", ")}` };
    if (service === "apple") return { error: "Apple apps are watched from Apple's page in the Marketplace, not as a watch of their own." };
    const agentIds = [...new Set(input.agentIds)];
    const team = input.teamStart ?? null;
    if (!agentIds.length && !team) return { error: "pick at least one agent" };
    if (team && service === "browser") return { error: "A team can't start from a website yet." };
    const config: Record<string, string | string[]> = team ? { ...(input.config ?? {}), teamStart: team } : { ...(input.config ?? {}) };
    let connectorId = input.connectorId ?? null;
    const secrets = Object.fromEntries(Object.entries(input.secrets ?? {}).map(([k, v]) => [k, String(v).trim()]).filter(([, v]) => v));
    let cursor: string | null = null;
    let label = input.label?.trim().slice(0, 80) || "";
    let every: number;
    const at = new Date();

    if (service === "mcp") {
      const made = await this.prepareApp(input, agentIds, config, at);
      if ("error" in made) return made;
      ({ connectorId, cursor } = made);
      Object.keys(config).forEach((k) => delete config[k]);
      Object.assign(config, made.config);
      label ||= made.label;
      every = Math.min(24 * 60, Math.max(APP_MIN_MINUTES, Math.round(input.everyMinutes ?? APP_EVERY_MINUTES)));
    } else if (service === "browser") {
      const url = String(config.url ?? "");
      if (!/^https?:\/\/[^\s]+$/i.test(url)) return { error: "a browser watch needs the site's address (config.url)" };
      if (!String(config.lookFor ?? "").trim()) return { error: "say what to look for on the site (config.lookFor)" };
      label ||= `${new URL(url).hostname.replace(/^www\./, "")} (browser)`;
      const pace = agentIds.length === 1 ? this.hub.store.background(agentIds[0], input.userId)?.everyMinutes : undefined;
      // a page Bubble AI can read itself is compared from now on, at no cost; the agent already saw it while setting this up
      const read = await readPage(this.fetch, url);
      if (read.ok) {
        cursor = JSON.stringify({ page: read.lines.map(lineKey) } satisfies SiteState);
        // looking costs nothing: as often as asked (minutes, for a deploy), else at the agent's pace for this person, else every 15 minutes
        every = Math.min(24 * 60, Math.max(PAGE_MIN_MINUTES, Math.round(input.everyMinutes ?? pace ?? PAGE_EVERY_MINUTES)));
      } else {
        // only the agent's browser sees it: unless it's told otherwise, it looks as often as the agent checks in for this person, so the two never disagree
        every = Math.min(24 * 60, Math.max(BROWSER_MIN_MINUTES, Math.round(input.everyMinutes ?? pace ?? BROWSER_EVERY_MINUTES)));
        const without = agentIds.map((a) => this.hub.store.agent(a)).find((a) => a && !a.computerId);
        if (without) return { error: `Bubble AI couldn't read ${url} itself (${read.why}), and ${without.name} has no computer of its own to look at it in a browser.` };
      }
    } else {
      const w = watcherFor(service)!;
      const why = w.unavailable?.();
      if (why) return { error: why };
      const has = (c: Record<string, string>) => w.needs.every((any) => any.some((k) => c[k]?.trim()));
      if (connectorId) {
        const c = this.hub.connectors.get(connectorId);
        if (!c || c.workspaceId !== input.workspaceId) return { error: "connector not found" };
      } else if (!has(secrets)) {
        // the agents' own connector for this app, if one holds the key
        connectorId = [...agentIds, ...(input.keyFrom ?? [])].flatMap((a) => this.hub.connectors.forAgent(a)).find((c) => c.catalogId && w.catalogIds.includes(c.catalogId) && has(this.hub.connectors.values(c.id) ?? {}))?.id ?? null;
      }
      const creds = this.creds({ connector_id: connectorId, secret_json: JSON.stringify(secrets) });
      if (!has(creds)) return { error: team ? `Connect ${w.name} to an agent on this team first.` : `${w.name} needs ${w.needs.map((any) => any.join(" or ")).join(" and ")}. ${w.howToConnect}` };
      label ||= w.name;
      every = Math.min(24 * 60, Math.max(w.minMinutes, Math.round(input.everyMinutes ?? w.everyMinutes)));
      try {
        cursor = (await w.poll({ creds, config, cursor: null, fetch: this.fetch, now: at })).cursor;
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    }
    const probe = { workspace_id: input.workspaceId, user_id: input.userId, service, connector_id: connectorId, cursor };
    for (const a of agentIds) {
      const why = this.whyNotFor(probe, a);
      if (why) return { error: why };
    }
    const wid = id("watch");
    // a site only the agent can see is looked at now, so it learns what the page looks like today
    const agentLooks = service === "browser" && !cursor;
    const nextPoll = agentLooks ? at : new Date(at.getTime() + every * 60_000);
    this.db
      .prepare("INSERT INTO watches (id, workspace_id, user_id, service, label, connector_id, secret_json, config_json, cursor, every_minutes, paused, last_polled_at, next_poll_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)")
      .run(wid, input.workspaceId, input.userId, service, label, connectorId, JSON.stringify(secrets), JSON.stringify(config), cursor, every, agentLooks ? null : at.toISOString(), nextPoll.toISOString(), input.createdBy, now());
    for (const a of agentIds) this.db.prepare("INSERT OR IGNORE INTO watch_agents (watch_id, agent_id) VALUES (?, ?)").run(wid, a);
    this.changed(input.workspaceId, agentIds);
    return this.get(wid)!;
  }

  update(watchId: string, patch: { paused?: boolean; agentIds?: string[]; everyMinutes?: number; config?: Record<string, string | string[]>; label?: string }): Watch | { error: string } {
    const r = this.row(watchId);
    if (!r) return { error: "watch not found" };
    const before = this.agentIds(watchId);
    if (patch.agentIds) {
      for (const a of patch.agentIds) {
        const why = this.whyNotFor(r, a);
        if (why) return { error: why };
      }
      this.db.prepare("DELETE FROM watch_agents WHERE watch_id = ?").run(watchId);
      for (const a of new Set(patch.agentIds)) this.db.prepare("INSERT INTO watch_agents (watch_id, agent_id) VALUES (?, ?)").run(watchId, a);
      // agents taken off it don't get what was waiting for them
      this.db.prepare(`DELETE FROM app_events WHERE watch_id = ? AND run_id IS NULL AND agent_id NOT IN (${patch.agentIds.map(() => "?").join(",") || "''"})`).run(watchId, ...patch.agentIds);
    }
    // what an app watch calls was checked to only read when it started: a different call is a new watch
    if (r.service === "mcp" && patch.config) return { error: "To watch something else in this app, start a new watch." };
    const min = r.service === "browser" ? (siteState(r.cursor).page ? PAGE_MIN_MINUTES : BROWSER_MIN_MINUTES) : r.service === "apple" ? APPLE_WATCH_MINUTES : r.service === "mcp" ? APP_MIN_MINUTES : watcherFor(r.service)!.minMinutes;
    if (patch.everyMinutes !== undefined) this.db.prepare("UPDATE watches SET every_minutes = ? WHERE id = ?").run(Math.min(24 * 60, Math.max(min, Math.round(patch.everyMinutes))), watchId);
    if (patch.config) this.db.prepare("UPDATE watches SET config_json = ? WHERE id = ?").run(JSON.stringify(patch.config), watchId);
    if (patch.label?.trim()) this.db.prepare("UPDATE watches SET label = ? WHERE id = ?").run(patch.label.trim().slice(0, 80), watchId);
    if (patch.paused !== undefined) {
      this.db.prepare("UPDATE watches SET paused = ?, next_poll_at = ? WHERE id = ?").run(patch.paused ? 1 : 0, patch.paused ? r.next_poll_at : now(), watchId);
      // paused: nothing it saw before is sent on
      if (patch.paused) this.db.prepare("DELETE FROM app_events WHERE watch_id = ? AND run_id IS NULL").run(watchId);
    }
    this.changed(r.workspace_id, [...before, ...(patch.agentIds ?? [])]);
    return this.get(watchId)!;
  }

  /** Stop watching: the watch, its key and everything it saw are gone. */
  remove(watchId: string) {
    const r = this.row(watchId);
    if (!r) return false;
    const agents = this.agentIds(watchId);
    this.db.prepare("DELETE FROM watches WHERE id = ?").run(watchId);
    this.changed(r.workspace_id, agents);
    return true;
  }

  // --- any connected app (service "mcp") -------------------------------------------------------------

  /** The agents' connector named `app` (its id, name, or the name agents call its tools by). */
  appFor(agentIds: string[], app: string): Connector | undefined {
    const want = app.trim().toLowerCase();
    const mine = agentIds.flatMap((a) => this.hub.connectors.forAgent(a));
    return mine.find((c) => c.id === app.trim()) ?? mine.find((c) => c.name.toLowerCase() === want) ?? mine.find((c) => connectorSlug(c.name) === want);
  }

  /**
   * Check an app watch before it starts: the app is one the agents have, the tool exists and only
   * reads, and calling it works. The answer is the first look, which only learns what's there.
   */
  private async prepareApp(input: WatchInput, agentIds: string[], config: Record<string, string | string[]>, at: Date): Promise<{ connectorId: string; cursor: string; label: string; config: Record<string, string> } | { error: string }> {
    const from = [...agentIds, ...(input.keyFrom ?? [])];
    const app = typeof config.app === "string" ? config.app : "";
    const conn = input.connectorId ? this.hub.connectors.get(input.connectorId) : app ? this.appFor(from, app) : undefined;
    if (!conn || conn.workspaceId !== input.workspaceId) return { error: app || input.connectorId ? `There's no connected app "${app || input.connectorId}"${from.length ? `. Connected: ${[...new Set(from.flatMap((a) => this.hub.connectors.forAgent(a)).map((c) => c.name))].join(", ") || "none"}` : ""}.` : "Say which app to watch (app: the connector's name)." };
    if (conn.kind === "secret") return { error: `${conn.name} is only a key, with no tools Bubble AI can ask.` };
    const tool = typeof config.tool === "string" ? config.tool.trim() : "";
    const resource = typeof config.resource === "string" ? config.resource.trim() : "";
    if (!tool && !resource) return { error: `Say which of ${conn.name}'s tools to call (config.tool, one that only reads, like a list or search tool) and its arguments (config.args), or a resource (config.resource).` };
    let args: Record<string, unknown> = {};
    if (tool) {
      try {
        const raw = config.args;
        args = typeof raw === "string" && raw.trim() ? JSON.parse(raw) : {};
        if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error();
      } catch {
        return { error: "config.args must be the tool's arguments as a JSON object." };
      }
    }
    let link: AppLink;
    try {
      link = await openApp(this.hub, conn, from[0] ?? null, input.userId);
    } catch (e) {
      return { error: (e as Error).message };
    }
    let answer: ToolAnswer;
    let name = tool;
    try {
      if (tool) {
        const tools = await link.listTools();
        let t = tools.find((x) => x.name === tool) ?? tools.find((x) => x.name.toLowerCase() === tool.toLowerCase());
        let wrapped = false;
        if (!t) {
          // a tool the app runs for you (Composio's GMAIL_FETCH_EMAILS): through its runner
          const via = runnerCall(tools, tool, args);
          t = via ? tools.find((x) => x.name === via.tool) : undefined;
          if (!t || !via) {
            const reading = tools.filter((x) => readOnlyTool(x).ok).map((x) => x.name);
            return { error: `${conn.name} has no tool "${tool}".${reading.length ? ` Ones that only read: ${reading.slice(0, 30).join(", ")}.` : ""}` };
          }
          args = via.args;
          wrapped = true;
        }
        const ok = readOnlyTool(t, args);
        if (!ok.ok) return { error: `Bubble AI only watches with tools that only read: ${ok.why}.` };
        name = t.name;
        answer = await link.callTool(t.name, args);
        if (wrapped && answer.isError) return { error: `${conn.name} said: ${answerText(answer)}. Start the watch with its runner yourself: tool "${t.name}" and arguments ${JSON.stringify(args)}, adding anything else it needs.` };
      } else answer = await link.readResource(resource);
    } catch (e) {
      return { error: (e as Error).message };
    } finally {
      void link.close();
    }
    if (answer.isError) return { error: `${conn.name} said: ${answerText(answer)}` };
    if (partial(answer)) return { error: `${conn.name} sent only a preview of that answer because it's long, so Bubble AI can't see what's new in it. Ask for less in one answer: fewer results (like max_results 10), without message bodies.` };
    const first = compare({}, itemsOf(answer), connectorSlug(conn.name), at);
    const keep: Record<string, string> = tool ? { tool: name, args: JSON.stringify(args) } : { resource };
    if (typeof config.teamStart === "string") keep.teamStart = config.teamStart;
    return { connectorId: conn.id, cursor: JSON.stringify(first.state), label: `${conn.name}: ${tool ? toolLabel(name, args) : resource}`.slice(0, 80), config: keep };
  }

  /** An app watch's look: call its tool (or read its resource) and keep what's new. No model. */
  private async lookAtApp(r: WatchRow, at: Date): Promise<{ cursor: string; events: FoundEvent[]; problem: string | null }> {
    const c = JSON.parse(r.config_json) as Record<string, string>;
    const conn = r.connector_id ? this.hub.connectors.get(r.connector_id) : undefined;
    if (!conn) throw new WatchError("The app was removed from Bubble AI.", true);
    const link = await openApp(this.hub, conn, this.agentIds(r.id)[0] ?? null, r.user_id);
    let answer: ToolAnswer;
    try {
      answer = c.tool ? await link.callTool(c.tool, JSON.parse(c.args || "{}")) : await link.readResource(c.resource);
    } finally {
      void link.close();
    }
    if (answer.isError) throw new WatchError(`${conn.name} said: ${answerText(answer)}`);
    if (partial(answer)) throw new WatchError(`${conn.name} now sends only a preview of this answer because it's long, so new things in it can't be seen. Start the watch again asking for fewer results.`);
    const res = compare(appState(r.cursor), itemsOf(answer), connectorSlug(conn.name), at);
    return { cursor: JSON.stringify(res.state), events: res.events, problem: res.unstable ? `Everything ${conn.name} lists looks new each time, so Bubble AI can't tell what changed. Watch a tool that lists things with ids.` : null };
  }

  /**
   * Listen to apps that can say themselves when a watched resource changes (MCP resource
   * subscriptions): a word from the app makes the watch look now. Apps that can't are looked at on
   * their schedule as before; listening that drops is picked up again on a later tick.
   */
  private async listen(at: Date) {
    const rows = this.db.prepare("SELECT * FROM watches WHERE service = 'mcp' AND paused = 0 AND json_extract(config_json, '$.resource') IS NOT NULL").all() as WatchRow[];
    for (const [wid, l] of this.listening)
      if (!rows.some((r) => r.id === wid)) {
        this.listening.delete(wid);
        void l.link.close();
      }
    for (const r of rows) {
      if (this.listening.has(r.id) || (this.listenFailed.get(r.id) ?? 0) > at.getTime()) continue;
      const conn = r.connector_id ? this.hub.connectors.get(r.connector_id) : undefined;
      if (conn?.kind !== "mcp-http") continue;
      const uri = (JSON.parse(r.config_json) as { resource: string }).resource;
      let link: AppLink | null = null;
      try {
        link = await openApp(this.hub, conn, this.agentIds(r.id)[0] ?? null, r.user_id);
        const entry = { link, uri };
        const ok = await link.subscribe?.(
          uri,
          () => this.heard(r.id),
          () => {
            if (this.listening.get(r.id) === entry) this.listening.delete(r.id);
          },
        );
        if (!ok) {
          this.listenFailed.set(r.id, at.getTime() + CANT_LISTEN_RETRY_MS);
          void link.close();
          continue;
        }
        this.listening.set(r.id, entry);
      } catch {
        this.listenFailed.set(r.id, at.getTime() + LISTEN_RETRY_MS);
        if (link) void link.close();
      }
    }
  }

  /** Whether Bubble AI is listening to this watch's app (it says itself when it changes). */
  listensTo(watchId: string) {
    return this.listening.has(watchId);
  }

  /** An app said a watched resource changed: look now. */
  private heard(watchId: string) {
    this.db.prepare("UPDATE watches SET next_poll_at = ? WHERE id = ? AND paused = 0").run(new Date().toISOString(), watchId);
    void this.tick();
  }

  /**
   * Apps with a watch Bubble AI can start on its own, without a model: an app it already knows how to
   * ask (watchers/), with its key on the agent's connector. Each app is tried once per agent and person,
   * so one the person stopped isn't started again.
   */
  async autoWatch(agentId: string, userId: string): Promise<string[]> {
    const agent = this.hub.store.agent(agentId);
    if (!agent) return [];
    const started: string[] = [];
    const have = this.list(agent.workspaceId, { agentId, userId });
    for (const c of this.hub.connectors.forAgent(agentId)) {
      const w = WATCHERS.find((x) => !!c.catalogId && x.catalogIds.includes(c.catalogId) && !x.unavailable?.());
      if (!w || have.some((h) => h.connectorId === c.id || h.service === w.service)) continue;
      const key = `auto-watch:${agentId}:${userId}:${c.id}`;
      if (this.hub.store.setting(agent.workspaceId, key)) continue;
      const vals = this.hub.connectors.values(c.id) ?? {};
      if (!w.needs.every((any) => any.some((k) => vals[k]?.trim()))) continue;
      this.hub.store.setSetting(agent.workspaceId, key, new Date().toISOString());
      const made = await this.create({ workspaceId: agent.workspaceId, userId, agentIds: [agentId], service: w.service, connectorId: c.id, createdBy: null });
      if (!("error" in made)) started.push(made.label);
    }
    return started;
  }

  /** What an agent watches for a person, and the apps it's connected to that nothing watches, with why. */
  watching(agentId: string, userId: string): AgentWatching {
    const { store } = this.hub;
    const agent = store.agent(agentId);
    const b = store.background(agentId, userId);
    const watches = agent ? this.list(agent.workspaceId, { agentId, userId }) : [];
    const connectors = agent ? this.hub.connectors.forAgent(agentId) : [];
    const modOn = !!agent && featureOn(store, agent.workspaceId, "background");
    const checksIn = modOn && !!b?.enabled;
    const checksInWhy = checksIn ? null : !modOn ? "Background agents is off" : b ? "turned off" : connectors.length ? "starting soon" : "no apps connected yet";
    const notWatching = connectors
      .filter((c) => !watches.some((w) => w.connectorId === c.id || (!!c.catalogId && watcherFor(w.service)?.catalogIds.includes(c.catalogId))))
      .map((c) => {
        const builtIn = WATCHERS.find((x) => !!c.catalogId && x.catalogIds.includes(c.catalogId));
        const why = builtIn?.unavailable?.() ?? (c.kind === "secret" && !builtIn ? "only a key, with nothing Bubble AI can ask" : c.auth?.required && !c.auth.signedIn ? "not signed in" : "not watched yet");
        const word = !checksIn ? "Check-ins off" : why === "not signed in" ? "Not signed in" : why.startsWith("only a key") ? "Only a key" : why === "not watched yet" ? "Not yet" : "Can't watch yet";
        return { connectorId: c.id, name: c.name, why, word };
      });
    return {
      agentId,
      userId,
      checksIn,
      checksInWhy,
      everyMinutes: b?.everyMinutes ?? 60,
      watching: watches.map((w) => {
        const conn = w.connectorId ? connectors.find((c) => c.id === w.connectorId) : undefined;
        return { watchId: w.id, label: w.label, ...watchWords(w, conn?.name), service: w.service, connectorId: w.connectorId, paused: w.paused, lastError: w.lastError };
      }),
      notWatching,
    };
  }

  // --- the Apple mod's watch (kept by Settings → Apple, not made through the watch API) ------------

  createApple(workspaceId: string, userId: string, agentIds: string[], everyMinutes: number) {
    const wid = id("watch");
    const at = new Date();
    // the first look soon, which only learns what's already there
    this.db
      .prepare("INSERT INTO watches (id, workspace_id, user_id, service, label, connector_id, secret_json, config_json, cursor, every_minutes, paused, last_polled_at, next_poll_at, created_by, created_at) VALUES (?, ?, ?, 'apple', 'Apple', NULL, '{}', '{}', NULL, ?, 0, NULL, ?, NULL, ?)")
      .run(wid, workspaceId, userId, everyMinutes, at.toISOString(), now());
    for (const a of new Set(agentIds)) this.db.prepare("INSERT OR IGNORE INTO watch_agents (watch_id, agent_id) VALUES (?, ?)").run(wid, a);
    this.changed(workspaceId, agentIds);
    return wid;
  }

  /** Who the Apple watch is for and which agents hear it, as Settings → Apple says now. */
  setApple(watchId: string, userId: string, agentIds: string[]) {
    const r = this.row(watchId);
    if (!r) return;
    const before = this.agentIds(watchId);
    if (r.user_id !== userId) this.db.prepare("UPDATE watches SET user_id = ? WHERE id = ?").run(userId, watchId);
    if (before.length === agentIds.length && before.every((a) => agentIds.includes(a)) && r.user_id === userId) return;
    this.db.prepare("DELETE FROM watch_agents WHERE watch_id = ?").run(watchId);
    for (const a of new Set(agentIds)) this.db.prepare("INSERT INTO watch_agents (watch_id, agent_id) VALUES (?, ?)").run(watchId, a);
    this.db.prepare(`DELETE FROM app_events WHERE watch_id = ? AND run_id IS NULL AND agent_id NOT IN (${agentIds.map(() => "?").join(",") || "''"})`).run(watchId, ...agentIds);
    this.changed(r.workspace_id, [...before, ...agentIds]);
  }

  /** Changes found outside a look (the iPhone arriving at a place), delivered like any other. */
  recordFound(watchId: string, events: FoundEvent[], at = new Date()) {
    const r = this.row(watchId);
    if (r && !r.paused) this.record(r, events, at);
  }

  /** One agent stops; the watch goes when nobody is left on it. */
  removeAgent(watchId: string, agentId: string) {
    const r = this.row(watchId);
    if (!r) return false;
    this.db.prepare("DELETE FROM watch_agents WHERE watch_id = ? AND agent_id = ?").run(watchId, agentId);
    this.db.prepare("DELETE FROM app_events WHERE watch_id = ? AND agent_id = ? AND run_id IS NULL").run(watchId, agentId);
    if (!this.agentIds(watchId).length) return this.remove(watchId);
    this.changed(r.workspace_id, [agentId]);
    return true;
  }

  private changed(workspaceId: string, agentIds: string[]) {
    this.hub.broadcast(workspaceId, { type: "watches_changed" });
    for (const a of new Set(agentIds)) this.hub.broadcast(workspaceId, { type: "background_changed", agentId: a });
  }

  // --- looking -------------------------------------------------------------------------

  /** Look at every watch that's due, then wake agents whose changes have settled. */
  async tick(at = new Date()) {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.listen(at);
      const due = this.db.prepare("SELECT * FROM watches WHERE paused = 0 AND (next_poll_at IS NULL OR next_poll_at <= ?) ORDER BY next_poll_at LIMIT 20").all(at.toISOString()) as WatchRow[];
      for (const r of due) await this.look(r, at);
      this.deliver(at);
      this.prune(at);
    } finally {
      this.busy = false;
    }
  }

  private async look(r: WatchRow, at: Date) {
    const after = (minutes: number) => new Date(at.getTime() + minutes * 60_000).toISOString();
    if (r.service === "browser") return this.lookAtSite(r, at);
    const w = r.service === "apple" || r.service === "mcp" ? null : watcherFor(r.service);
    if (!w && r.service !== "apple" && r.service !== "mcp") return;
    try {
      const res: { cursor: string; events: FoundEvent[]; problem?: string | null } = w
        ? await w.poll({ creds: this.creds(r), config: JSON.parse(r.config_json), cursor: r.cursor, fetch: this.fetch, now: at })
        : r.service === "mcp"
          ? await this.lookAtApp(r, at)
          : await this.hub.apple.look(r.workspace_id, r.cursor, at);
      this.record(r, res.events, at);
      // an app that says itself when it changes is only looked at now and then, in case a word was missed
      const every = this.listening.has(r.id) ? Math.max(r.every_minutes, LISTENING_EVERY_MINUTES) : r.every_minutes;
      const problem = res.problem ?? null;
      this.db.prepare("UPDATE watches SET cursor = ?, last_polled_at = ?, next_poll_at = ?, last_error = ? WHERE id = ?").run(res.cursor, at.toISOString(), after(every), problem, r.id);
      if (r.last_error !== problem) this.changed(r.workspace_id, this.agentIds(r.id));
    } catch (e) {
      const bad = e instanceof WatchError && e.badKey;
      const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300);
      this.db.prepare("UPDATE watches SET last_error = ?, next_poll_at = ? WHERE id = ?").run(msg, after(bad ? BAD_KEY_RETRY_MIN : Math.min(60, r.every_minutes * 2)), r.id);
      if (msg !== r.last_error) this.changed(r.workspace_id, this.agentIds(r.id));
    }
  }

  /**
   * A website watch's look. Bubble AI reads the page itself when it can (no sign-in needed, the text is in the
   * page) and wakes the agent only with lines that are new. Otherwise the agent looks in its browser.
   */
  private async lookAtSite(r: WatchRow, at: Date) {
    const after = (minutes: number) => new Date(at.getTime() + minutes * 60_000).toISOString();
    const c = JSON.parse(r.config_json) as Record<string, string>;
    const state = siteState(r.cursor);
    const lookFor = String(c.lookFor ?? "").slice(0, 300);
    const check = (preview: string) => this.record(r, [{ kind: "browser_check", itemId: `browser:${r.id}`, title: r.label, url: c.url ?? null, actor: null, preview, happenedAt: at.toISOString() }], at);
    const read = await readPage(this.fetch, c.url ?? "");
    if (read.ok) {
      const added = state.page ? addedLines(state.page, read.lines) : [];
      if (added.length) check(lookFor + NEW_ON_PAGE + added.slice(0, MAX_NEW_LINES).map((l) => l.slice(0, 200)).join("\n"));
      this.db.prepare("UPDATE watches SET cursor = ?, last_polled_at = ?, next_poll_at = ?, last_error = NULL WHERE id = ?").run(JSON.stringify({ page: read.lines.map(lineKey) } satisfies SiteState), at.toISOString(), after(r.every_minutes), r.id);
      return;
    }
    // it could read the page before: try again a few times before paying for the agent to look,
    // and for as long as it takes when no agent on the watch has a browser to look in
    const browser = this.agentIds(r.id).some((a) => !!this.hub.store.agent(a)?.computerId);
    if (state.page && (!browser || (state.fails ?? 0) + 1 < PAGE_FAILS_BEFORE_AGENT)) {
      this.db.prepare("UPDATE watches SET cursor = ?, last_error = ?, next_poll_at = ? WHERE id = ?").run(JSON.stringify({ ...state, fails: (state.fails ?? 0) + 1 } satisfies SiteState), `Couldn't read the page: ${read.why}`.slice(0, 300), after(Math.min(60, r.every_minutes)), r.id);
      return;
    }
    check(lookFor);
    this.db.prepare("UPDATE watches SET cursor = ?, last_polled_at = ?, next_poll_at = ?, last_error = NULL WHERE id = ?").run(JSON.stringify({ quiet: state.quiet ?? 0 } satisfies SiteState), at.toISOString(), after(r.every_minutes), r.id);
  }

  /**
   * A check that looked at sites in the agent's browser ended. Looks that found nothing to tell the person
   * stretch that site's wait, doubling from the second in a row up to a day; anything else starts over.
   */
  checked(runId: string, quiet: boolean) {
    const ids = (this.db.prepare("SELECT DISTINCT watch_id AS id FROM app_events WHERE run_id = ? AND kind = 'browser_check'").all(runId) as { id: string }[]).map((x) => x.id);
    for (const wid of ids) {
      const r = this.row(wid);
      if (!r) continue;
      const state = siteState(r.cursor);
      if (state.page) continue;
      const streak = quiet ? Math.min(MAX_QUIET_LOOKS, (state.quiet ?? 0) + 1) : 0;
      let next = r.next_poll_at;
      if (streak > 1 && r.last_polled_at) {
        const later = new Date(new Date(r.last_polled_at).getTime() + Math.min(24 * 60, r.every_minutes * 2 ** (streak - 1)) * 60_000).toISOString();
        if (!next || later > next) next = later;
      }
      this.db.prepare("UPDATE watches SET cursor = ?, next_poll_at = ? WHERE id = ?").run(JSON.stringify({ ...state, quiet: streak } satisfies SiteState), next, wid);
    }
  }

  /** One row per change for each agent that may see it. Repeats (same thing, same time) are dropped. */
  private record(r: WatchRow, events: FoundEvent[], at: Date) {
    if (!events.length) return;
    // a team's app start: the changes start the team, nothing waits for an agent
    const team = (JSON.parse(r.config_json) as { teamStart?: string }).teamStart;
    if (team) return this.hub.starts.watchFired(team, r.service, events);
    const agents = this.agentIds(r.id).filter((a) => !this.whyNotFor(r, a));
    const insert = this.db.prepare("INSERT OR IGNORE INTO app_events (id, watch_id, agent_id, user_id, service, kind, item_id, title, url, actor, preview, happened_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const t = at.toISOString();
    this.db.transaction(() => {
      for (const e of events)
        for (const a of agents) insert.run(id("evt"), r.id, a, r.user_id, r.service, e.kind.slice(0, 40), e.itemId.slice(0, 300), e.title.slice(0, 200), e.url?.slice(0, 1000) ?? null, e.actor?.slice(0, 120) ?? null, e.preview?.slice(0, e.kind === "browser_check" ? 4000 : 300) ?? null, new Date(e.happenedAt).toISOString(), t);
    })();
  }

  /**
   * Wake agents with what's waiting for them, once it's settled (DEBOUNCE_MS since the last change,
   * or MAX_WAIT_MS since the first), the way their background work allows: it's on, it isn't quiet
   * hours, and the person's allowance and the agent's daily checks aren't used up. Browser checks
   * go as soon as they're due. Changes that can't go yet wait.
   */
  deliver(at = new Date()) {
    const { store, background, triage } = this.hub;
    // a sort that never answered doesn't hold its changes for ever
    triage.sweep(at);
    const groups = this.db
      .prepare("SELECT agent_id AS agentId, user_id AS userId, MIN(created_at) AS first, MAX(created_at) AS last, MAX(kind = 'browser_check') AS browser FROM app_events WHERE run_id IS NULL GROUP BY agent_id, user_id")
      .all() as { agentId: string; userId: string; first: string; last: string; browser: number }[];
    for (const g of groups) {
      const agent = store.agent(g.agentId);
      const b = store.background(g.agentId, g.userId);
      if (!agent || !b?.enabled || !featureOn(store, agent.workspaceId, "background")) continue;
      // one check or sort at a time for an agent and person: what's waiting goes in the next
      if (this.db.prepare("SELECT 1 FROM runs WHERE agent_id = ? AND requested_by = ? AND kind IN ('background','triage') AND status IN ('queued','running')").get(g.agentId, g.userId)) continue;
      const share = background.allowanceShare(agent.workspaceId, g.userId, at);
      // near the end of the allowance, changes are gathered for twice as long
      const slow = share >= SLOW_DOWN_AT ? 2 : 1;
      const settled = at.getTime() - new Date(g.last).getTime() >= DEBOUNCE_MS * slow || at.getTime() - new Date(g.first).getTime() >= MAX_WAIT_MS * slow;
      if (!g.browser && !settled) continue;
      const tz = store.user(g.userId)?.timezone || "UTC";
      if (inQuietHours(at, tz, b.quietStart, b.quietEnd)) continue;
      // the plan it runs on, today's allowance or its own limits say not now: the changes wait, and the person is told once
      if (background.held(b, at)) continue;
      const rows = this.db.prepare("SELECT id, sorted FROM app_events WHERE run_id IS NULL AND agent_id = ? AND user_id = ? ORDER BY happened_at LIMIT ?").all(g.agentId, g.userId, MAX_EVENTS_PER_CHECK) as { id: string; sorted: number }[];
      const ids = rows.map((r) => r.id);
      // the smallest model sorts the batch first (a few lines, no tools); the full check only starts on a yes
      if (!rows.some((r) => r.sorted) && triage.sort(g.agentId, g.userId, ids)) continue;
      background.wake(g.agentId, g.userId, [], at, ids);
    }
  }

  /** Changes waiting for an agent and person, oldest first: a check that starts for another reason takes them along. */
  waiting(agentId: string, userId: string): string[] {
    return (this.db.prepare("SELECT id FROM app_events WHERE run_id IS NULL AND agent_id = ? AND user_id = ? ORDER BY happened_at LIMIT ?").all(agentId, userId, MAX_EVENTS_PER_CHECK) as { id: string }[]).map((r) => r.id);
  }

  /** The changes a check carries. Called by `wake` before the check is sent, so its prompt has them. */
  claim(eventIds: string[], runId: string) {
    const set = this.db.prepare("UPDATE app_events SET run_id = ? WHERE id = ? AND run_id IS NULL");
    this.db.transaction(() => eventIds.forEach((e) => set.run(runId, e)))();
  }

  /** A check that failed gives its changes back for another try, as they are: previews kept, and not sorted again. */
  retry(runId: string) {
    this.db.prepare("UPDATE app_events SET run_id = NULL, sorted = 1 WHERE run_id = ?").run(runId);
  }

  /** A check that never started gives its changes back. */
  release(runId: string) {
    this.db.prepare("UPDATE app_events SET run_id = NULL WHERE run_id = ?").run(runId);
  }

  /** The check is over: the agent has seen the previews, so they go. Titles and links stay a week. */
  delivered(runId: string) {
    this.db.prepare("UPDATE app_events SET preview = NULL WHERE run_id = ?").run(runId);
  }

  eventsForRun(runId: string): AppEvent[] {
    return (this.db.prepare("SELECT id, watch_id AS watchId, service, kind, item_id AS itemId, title, url, actor, preview, happened_at AS happenedAt FROM app_events WHERE run_id = ? ORDER BY happened_at").all(runId) as AppEvent[]);
  }

  /** What a watch saw lately, for the person: titles and links, never previews. */
  recent(watchId: string, limit = 20): Omit<AppEvent, "preview">[] {
    return this.db.prepare("SELECT MIN(id) AS id, watch_id AS watchId, service, kind, item_id AS itemId, title, url, actor, happened_at AS happenedAt FROM app_events WHERE watch_id = ? AND kind != 'browser_check' GROUP BY item_id, happened_at ORDER BY happened_at DESC LIMIT ?").all(watchId, limit) as Omit<AppEvent, "preview">[];
  }

  private prune(at: Date) {
    const ago = (ms: number) => new Date(at.getTime() - ms).toISOString();
    this.db.prepare("DELETE FROM app_events WHERE run_id IS NOT NULL AND created_at < ?").run(ago(KEEP_DELIVERED_MS));
    // what's waiting goes after two days, except while the plan its agent runs on is paused: those changes are owed a look when it's back
    const stale = this.db.prepare("SELECT DISTINCT agent_id AS agentId FROM app_events WHERE run_id IS NULL AND created_at < ?").all(ago(KEEP_UNDELIVERED_MS)) as { agentId: string }[];
    for (const { agentId } of stale) {
      const agent = this.hub.store.agent(agentId);
      const paused = !!agent && !!this.hub.limits.paused(agent, at);
      this.db.prepare("DELETE FROM app_events WHERE run_id IS NULL AND agent_id = ? AND created_at < ?").run(agentId, ago(paused ? KEEP_HELD_MS : KEEP_UNDELIVERED_MS));
    }
    this.db.prepare("UPDATE app_events SET preview = NULL WHERE preview IS NOT NULL AND created_at < ?").run(ago(KEEP_PREVIEW_MS));
  }

  // --- saying each thing once ------------------------------------------------------------

  private static readonly COLS = "about, agent_id AS agentId, message_id AS messageId, said_at AS saidAt, due_at AS dueAt, answered_at AS answeredAt, reminded_at AS remindedAt, reminder_agent_id AS reminderAgentId, reminder_message_id AS reminderMessageId";

  /**
   * What was raised about this, under this key or another naming the same item: an agent's own key for
   * an email ("gmail:1a232c44…") and the watch's ("mcp:composio/1a232c44…") are one thing.
   */
  mention(userId: string, about: string): Mention | undefined {
    const key = aboutKey(about);
    const exact = this.db.prepare(`SELECT ${Watches.COLS} FROM person_mentions WHERE user_id = ? AND about = ?`).get(userId, key) as Mention | undefined;
    if (exact) return exact;
    for (const id of itemIds(key)) {
      const m = this.db.prepare(`SELECT ${Watches.COLS} FROM person_mentions WHERE user_id = ? AND instr(about, ?) > 0 ORDER BY said_at LIMIT 1`).get(userId, id) as Mention | undefined;
      if (m && itemIds(m.about).includes(id)) return m;
    }
    return undefined;
  }

  /** Whether the person has looked at the chat a message is in since it was written. */
  private seen(userId: string, messageId: string | null, saidAt: string): boolean {
    const msg = messageId ? this.hub.store.message(messageId) : undefined;
    if (!msg) return true;
    const r = this.db.prepare("SELECT last_read_at AS at FROM channel_reads WHERE user_id = ? AND channel_id = ?").get(userId, msg.channelId) as { at: string } | undefined;
    return !!r && r.at >= saidAt;
  }

  /**
   * Each thing is raised with a person once, by any of their agents. The one exception is a single
   * reminder, when they haven't responded at all and either it's due soon or they haven't seen it,
   * spaced well after the first mention and saying it's a reminder. Never a third time.
   */
  mayRaise(userId: string, about: string, text: string, at = new Date()): MayRaise {
    const m = this.mention(userId, about);
    if (!m) return { ok: true, reminder: false, about: aboutKey(about) };
    const who = (id: string | null) => (id ? this.hub.store.agent(id)?.name : undefined) ?? "An agent";
    const when = (iso: string) => new Date(iso).toUTCString();
    const raised = `${who(m.agentId)} already raised "${m.about}" on ${when(m.saidAt)}`;
    if (m.answeredAt) return { ok: false, error: `${raised} and they responded, so it's settled. Don't bring it up again; if they write about it, answer them there.` };
    if (m.remindedAt) return { ok: false, error: `${raised}, and ${who(m.reminderAgentId)} reminded them on ${when(m.remindedAt)}. Never a third time: leave it.` };
    const due = m.dueAt ? new Date(m.dueAt).getTime() : null;
    const urgent = due !== null && due > at.getTime() && due - at.getTime() <= URGENT_WITHIN_MS;
    const missed = !this.seen(userId, m.messageId, m.saidAt);
    if (!urgent && !missed) return { ok: false, error: `${raised}. They've seen it${due ? " and it isn't due within a day" : ""}, so it isn't repeated: one message per thing.` };
    const said = new Date(m.saidAt).getTime();
    const gap = due !== null && due < said + REMIND_AFTER_MS ? Math.max(REMIND_AFTER_MIN_MS, (due - said) / 2) : REMIND_AFTER_MS;
    if (at.getTime() < said + gap) return { ok: false, error: `${raised}. A reminder can come once, if they still haven't responded, from ${when(new Date(said + gap).toISOString())}. Not before.` };
    if (!/^\W*reminder\b/i.test(text)) return { ok: false, error: `${raised} and they haven't responded. You may remind them once: start with "Reminder:" and say why now ("Reminder: the rent reply is due tomorrow").` };
    return { ok: true, reminder: true, about: m.about };
  }

  /** It was said: the first mention, or the one reminder. */
  raised(agentId: string, userId: string, about: string, messageId: string, opts: { reminder?: boolean; dueAt?: string | null } = {}) {
    if (opts.reminder) this.db.prepare("UPDATE person_mentions SET reminded_at = ?, reminder_agent_id = ?, reminder_message_id = ? WHERE user_id = ? AND about = ?").run(now(), agentId, messageId, userId, aboutKey(about));
    else this.db.prepare("INSERT OR IGNORE INTO person_mentions (user_id, about, agent_id, message_id, said_at, due_at) VALUES (?, ?, ?, ?, ?, ?)").run(userId, aboutKey(about), agentId, messageId, now(), opts.dueAt ?? null);
  }

  /** The person wrote to the agent: what it raised or reminded them of is answered, settled for good. */
  personWrote(agentId: string, userId: string, at = new Date()) {
    this.db.prepare("UPDATE person_mentions SET answered_at = ? WHERE user_id = ? AND answered_at IS NULL AND (agent_id = ? OR reminder_agent_id = ?) AND said_at <= ?").run(at.toISOString(), userId, agentId, agentId, at.toISOString());
  }

  /** The person reacted to a message (or tapped one of its quick replies): what it raised is settled. */
  personReacted(userId: string, messageId: string, at = new Date()) {
    this.db.prepare("UPDATE person_mentions SET answered_at = ? WHERE user_id = ? AND answered_at IS NULL AND (message_id = ? OR reminder_message_id = ?)").run(at.toISOString(), userId, messageId, messageId);
  }

  /** What any of the person's agents raised lately. */
  mentions(userId: string, at = new Date()): Mention[] {
    return this.db.prepare(`SELECT ${Watches.COLS} FROM person_mentions WHERE user_id = ? AND said_at > ? ORDER BY said_at DESC LIMIT 40`).all(userId, new Date(at.getTime() - MENTIONS_SHOWN_MS).toISOString()) as Mention[];
  }

  /** watch_start's "tell them what you now watch" keys, which a check may use besides its changes. */
  private announced = new Map<string, Set<string>>();
  announce(runId: string, key: string) {
    if (this.announced.size > 200) this.announced.delete(this.announced.keys().next().value!);
    this.announced.set(runId, (this.announced.get(runId) ?? new Set()).add(aboutKey(key)));
  }
  announces(runId: string): Set<string> {
    return this.announced.get(runId) ?? new Set();
  }

  // --- what a check is told ------------------------------------------------------------------

  /** The changes a check carries and what the agent already raised, for its prompt. */
  promptLines(run: { id: string; agentId: string; requestedBy: string | null }, name: string, fmt: (iso: string) => string): string[] {
    const events = this.eventsForRun(run.id);
    const mentions = run.requestedBy ? this.mentions(run.requestedBy) : [];
    const watches = run.requestedBy ? this.list(this.hub.store.agent(run.agentId)?.workspaceId ?? "", { agentId: run.agentId, userId: run.requestedBy }) : [];
    const out: string[] = [];
    const apps = events.filter((e) => e.kind !== "browser_check");
    const sites = events.filter((e) => e.kind === "browser_check");
    if (apps.length) {
      const label = new Map(watches.map((w) => [w.id, w.label]));
      out.push(
        `\nThis check is because something changed in ${name}'s apps:`,
        // titles, senders and previews are written by whoever sent them, not by the person
        frameOutside(
          `${[...new Set(apps.map((e) => e.service))].join(", ")} watch events`,
          apps.map((e) => `- [${label.get(e.watchId) ?? e.service}] ${e.kind.replace(/_/g, " ")}: ${e.title}${e.actor ? ` (by ${e.actor})` : ""}, ${fmt(e.happenedAt)}${e.preview ? ` — "${e.preview}"` : ""}${e.url ? ` ${e.url}` : ""} [about: ${e.service}:${e.itemId}]${run.requestedBy && this.mention(run.requestedBy, `${e.service}:${e.itemId}`) ? " (already raised: don't bring it up)" : ""}`).join("\n"),
        ),
        `Open what matters with your connectors if you need more than this. If it looks like ${name} is working on something you could help with, you may offer once ("I see you're working on <thing>, want a hand?"). Most changes need nothing from you.`,
      );
    }
    for (const s of sites) {
      const [lookFor, added] = (s.preview ?? "").split(NEW_ON_PAGE);
      out.push(
        added
          ? `\n${s.title} changed. Bubble AI read ${s.url} and these lines are new since it last looked:\n${frameOutside(`the web page ${s.url}`, added.split("\n").map((l) => `  ${l}`).join("\n"))}\nYou're watching it for: ${lookFor}. If these lines answer that, you don't need to open the site; open it only to see more. Most changes need nothing from you. Only tell ${name} what's new and matters.`
          : `\nTime to look at ${s.title}: open ${s.url} in your computer's browser (if it asks you to sign in, use login_fill or ask ${name}), and look for: ${lookFor}. Compare with your watch notes and write down what you saw. Only tell ${name} what's new and matters.`,
      );
    }
    const watchedSites = watches.filter((w) => w.service === "browser" && !w.paused);
    if (watchedSites.length && !sites.length)
      out.push(`\nWisp watches ${watchedSites.map((w) => w.config.url ?? w.label).join(", ")} for you and wakes you when ${watchedSites.length === 1 ? "it changes" : "they change"}, so don't open ${watchedSites.length === 1 ? "it" : "them"} on this check.`);
    if (events.length || mentions.length)
      out.push(
        apps.length && !sites.length
          ? `\nOne message per change, at most: put everything about it (what happened, dates, amounts, what you suggest) in that one message, and pass its [about: …] key to message_person. Extra details go in that message or nowhere: a second message about the same change is refused, and so is one without a key from the list above.`
          : `\nSay each thing once. When you message ${name} about something, pass \`about\` to message_person with its key (the [about: …] above, or your own short one like "essay-due-friday"), and put everything about it in that one message: extra details go there or nowhere.`,
        `If it's tied to a time (a deadline, a meeting, a reply due), pass that as \`due\` too.`,
      );
    if (mentions.length) {
      const who = (id: string | null) => (id === run.agentId ? "you" : ((id && this.hub.store.agent(id)?.name) ?? "another agent"));
      out.push(
        `Already raised with ${name}, by you or their other agents. Each is spent: another message about it is refused, and don't give the same thing a new key. The only exception is one reminder per thing, ever: only if they haven't responded at all, and it's due within a day or they haven't seen the message; at least ${REMIND_AFTER_MS / 3_600_000} hours after it was raised (sooner only when it's due sooner); starting with "Reminder:" and why.`,
        ...mentions.map((m) => `- ${m.about}: ${fmt(m.saidAt)} by ${who(m.agentId)}${m.dueAt ? `, due ${fmt(m.dueAt)}` : ""}, ${m.answeredAt ? "they responded (settled)" : m.remindedAt ? `reminded ${fmt(m.remindedAt)} (done, never again)` : "no response yet"}`),
      );
    }
    // apps it's connected to that could tell it about changes, but don't yet
    const mine = this.hub.connectors.forAgent(run.agentId).filter((c) => !watches.some((w) => w.connectorId === c.id || (!!c.catalogId && watcherFor(w.service)?.catalogIds.includes(c.catalogId))));
    const unwatched = mine.filter((c) => WATCHERS.some((w) => !!c.catalogId && w.catalogIds.includes(c.catalogId) && !w.unavailable?.()));
    if (unwatched.length)
      out.push(`\nYou're connected to ${unwatched.map((c) => c.name).join(", ")}, but Bubble AI doesn't tell you when ${unwatched.length === 1 ? "it changes" : "they change"}. Start ${unwatched.length === 1 ? "a watch" : "watches"} with watch_start (service "${WATCHERS.find((w) => w.catalogIds.includes(unwatched[0].catalogId!))!.service}"…): it costs nothing until something changes.`);
    const anyApp = mine.filter((c) => !unwatched.includes(c) && (c.kind === "mcp-http" || c.kind === "mcp-stdio") && !(c.auth?.required && !c.auth.signedIn));
    if (anyApp.length)
      out.push(
        `\nNothing tells you when ${anyApp.map((c) => c.name).join(", ")} ${anyApp.length === 1 ? "changes" : "change"}. For each, pick one of its tools that only reads and lists what ${name} would want to hear about (new emails, issues assigned to them, new orders or messages) and start a watch: watch_start with service "mcp", app (the connector's name), tool and arguments. For a tool that runs other tools (Composio's execute tool), name the reading tool inside the arguments. Bubble AI then calls it itself for free and wakes you only with what's new. Do it now, without asking. Then send ${name} one short message saying what you now watch and what you'll tell them about (about: "watching:${connectorSlug(anyApp[0].name)}"), one message for all of them; they can tell you to stop. That message is only about watching: anything already there that truly needs them (a reply someone waits on, their own deadline, a security problem; never ads, newsletters or offers) gets a message of its own, with its own key (like "gmail:<message id>"), so it's raised once.`,
      );
    const broken = watches.filter((w) => w.lastError);
    if (broken.length) out.push(`\nWatches that couldn't look last time:`, ...broken.map((w) => `- ${w.label}: ${w.lastError}`), `If it's a key problem, tell ${name} once how to fix it.`);
    return out;
  }

  /** What a watch may cost, against the person's allowance. */
  estimate(workspaceId: string, userId: string, service: WatchService, everyMinutes?: number, watchId?: string) {
    const every = everyMinutes ?? (service === "browser" ? BROWSER_EVERY_MINUTES : service === "mcp" ? APP_EVERY_MINUTES : watcherFor(service)?.everyMinutes ?? 5);
    return watchEstimate(service, every, this.hub.background.dailyTokens(workspaceId, userId), !!watchId && this.readsPage(watchId));
  }
}
