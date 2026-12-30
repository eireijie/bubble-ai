import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ResourceUpdatedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Connector } from "@bubble-ai/core";
import type { Hub } from "./hub.ts";
import { RELATIVE_TIME } from "./page-diff.ts";
import { line, WatchError, type FoundEvent } from "./watchers/types.ts";

/**
 * Watching any connected app: Composio, an MCP server someone added by address or command, anything
 * that speaks MCP. While setting up, the agent picks one of the app's tools that only reads (Gmail's
 * "list messages", Linear's "list issues") and the arguments to call it with, or a resource the app
 * offers. From then on Bubble AI calls it itself on a schedule, with no model, keeps a short key per
 * item it saw (the way a website watch keeps one per line), and wakes the agent only with items that
 * are new or changed. Apps that can say themselves when a resource changes (MCP resource
 * subscriptions) are listened to, and the schedule is only the fallback.
 */

/** Item keys remembered per watch; past this the oldest go. */
const MAX_KEYS = 3000;
/** Items, at most, handed on from one look. */
const MAX_NEW = 25;
/** An answer bigger than this isn't read. */
const MAX_TEXT = 2_000_000;
/** How long connecting to an app, or one call, may take. */
const CALL_TIMEOUT_MS = 60_000;
/** A list where every item is new twice in a row, at least this long, has no stable ids: Bubble AI can't tell what changed. */
const UNSTABLE_AT = 10;

// --- what only reads -----------------------------------------------------------------------------

/** Words in a tool's name that mean it changes something. */
const WRITES = new Set(
  "create add insert new update upsert edit modify patch put set save write delete del remove rm destroy drop purge clear erase trash archive unarchive send post reply respond forward publish unpublish upload move rename copy merge close reopen resolve assign unassign invite kick ban approve reject decline accept cancel pay charge refund transfer withdraw deposit buy sell order book reserve schedule unschedule run start stop restart kill trigger deploy rollback execute exec invoke call share unshare star unstar like unlike react vote follow unfollow subscribe unsubscribe mark label tag untag apply commit push submit enable disable install uninstall import sync toggle grant revoke lock unlock pin unpin mute unmute block unblock join leave login logout signin signup register generate draft".split(" "),
);
/** Words in a tool's name that mean it only reads. */
const READS = new Set("list get fetch search find read query retrieve lookup look show describe count browse view check inspect watch poll recent latest unread history stats status info summary summarize peek preview export download head select whoami me".split(" "));
/** Words that make a tool a runner of other tools (Composio's COMPOSIO_MULTI_EXECUTE_TOOL): it only reads if what it runs does. */
const RUNS = /(^|_)(multi_)?(execute|exec|invoke|call|run)(_|$)/;
/** Where a runner's arguments name the tools it runs. */
const INNER_NAME_KEYS = new Set(["tool_slug", "toolslug", "tool", "tool_name", "toolname", "action", "action_name", "slug", "name"]);

/** "GMAIL_FETCH_EMAILS", "listIssues", "search-files" → ["gmail", "fetch", "emails"]… */
export function nameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Whether a tool's name says it only reads: a reading word and no writing one. */
function nameOnlyReads(name: string): { ok: true } | { ok: false; why: string } {
  const words = nameWords(name);
  const writes = words.find((w) => WRITES.has(w));
  if (writes) return { ok: false, why: `"${name}" looks like it changes things ("${writes}")` };
  if (!words.some((w) => READS.has(w))) return { ok: false, why: `Bubble AI can't tell that "${name}" only reads (its name has no word like list, get, fetch or search)` };
  return { ok: true };
}

/** The tool names a runner's arguments ask it to run. */
function innerTools(args: unknown, depth = 0, out: string[] = []): string[] {
  if (depth > 6 || !args || typeof args !== "object") return out;
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    if (typeof v === "string" && INNER_NAME_KEYS.has(k.toLowerCase())) out.push(v);
    else if (v && typeof v === "object") innerTools(v, depth + 1, out);
  }
  return out;
}

export interface ToolInfo {
  name: string;
  description?: string;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } | null;
  /** its arguments, as the app describes them (to ask a runner to run another tool) */
  inputSchema?: unknown;
}

/**
 * Whether Bubble AI may call this tool on its own, over and over: only one that reads. The app's own
 * word wins when it gives one (MCP's `readOnlyHint`); otherwise the name has to say it reads and
 * nothing in it may say it writes. A runner of other tools (Composio's execute tool) only passes when
 * every tool it's asked to run passes.
 */
export function readOnlyTool(tool: ToolInfo, args: Record<string, unknown> = {}): { ok: true } | { ok: false; why: string } {
  // a runner is judged by what it's asked to run: its own word is about anything it could run (Composio marks it as changing things)
  if (RUNS.test(nameWords(tool.name).join("_"))) {
    const inner = innerTools(args);
    if (!inner.length) return { ok: false, why: `"${tool.name}" runs other tools; say which one in its arguments (a reading one, like a list or fetch tool)` };
    for (const t of inner) {
      const r = nameOnlyReads(t);
      if (!r.ok) return r;
    }
    return { ok: true };
  }
  const hint = tool.annotations?.readOnlyHint;
  if (hint === false || tool.annotations?.destructiveHint === true) return { ok: false, why: `the app says "${tool.name}" changes things` };
  const r = nameOnlyReads(tool.name);
  // the app's word that it only reads is taken, unless its name says otherwise
  if (hint === true && (r.ok || !nameWords(tool.name).some((w) => WRITES.has(w)))) return { ok: true };
  return r;
}

/**
 * How to ask one of the app's runners to run a tool the app doesn't list itself (Composio lists only
 * its own few tools; GMAIL_FETCH_EMAILS runs through COMPOSIO_MULTI_EXECUTE_TOOL): a runner whose
 * arguments are a list of { tool name, arguments }. Other required switches are left off.
 */
export function runnerCall(tools: ToolInfo[], inner: string, args: Record<string, unknown>): { tool: string; args: Record<string, unknown> } | null {
  type Schema = { type?: string; properties?: Record<string, Schema>; items?: Schema; required?: string[] };
  for (const t of tools) {
    if (!RUNS.test(nameWords(t.name).join("_"))) continue;
    const schema = (t.inputSchema ?? {}) as Schema;
    const list = Object.entries(schema.properties ?? {}).find(([, p]) => p?.type === "array" && p.items?.properties);
    if (!list) continue;
    const item = list[1].items!.properties!;
    const nameKey = Object.keys(item).find((k) => INNER_NAME_KEYS.has(k.toLowerCase()));
    const argsKey = Object.keys(item).find((k) => /^(arguments|args|params|input)$/i.test(k));
    if (!nameKey || !argsKey) continue;
    const out: Record<string, unknown> = { [list[0]]: [{ [nameKey]: inner, [argsKey]: args }] };
    for (const k of schema.required ?? []) if (!(k in out) && schema.properties?.[k]?.type === "boolean") out[k] = false;
    return { tool: t.name, args: out };
  }
  return null;
}

// --- what came back, as items --------------------------------------------------------------------

/** One thing in an app's answer: an email, an issue, a row, a line. */
export interface FoundItem {
  /** the thing itself, the same from one look to the next */
  id: string;
  /** changes when the thing changes (an edit, a new status) */
  version: string;
  title: string;
  url: string | null;
  actor: string | null;
  preview: string | null;
  happenedAt: string | null;
}

export type ToolAnswer = { content?: unknown[]; structuredContent?: unknown; isError?: boolean };

const ID_KEYS = ["id", "_id", "uid", "uuid", "guid", "key", "identifier", "messageId", "message_id", "issue_id", "number", "ts", "permalink", "html_url", "url", "link"];
const VERSION_KEYS = ["updated_at", "updatedAt", "updated", "last_edited_time", "lastEditedTime", "modified", "modifiedTime", "modified_at", "modifiedAt", "lastModified", "last_modified", "lastModifiedDateTime", "edited_at", "editedAt", "version", "revision", "etag", "status", "state"];
const TITLE_KEYS = ["title", "subject", "name", "summary", "headline", "display_name", "displayName", "text", "message", "snippet", "description", "body"];
const URL_KEYS = ["html_url", "htmlUrl", "web_url", "webUrl", "webViewLink", "permalink", "url", "link", "href"];
const ACTOR_KEYS = ["sender", "from", "author", "user", "creator", "created_by", "createdBy", "owner", "actor", "by", "user_name", "username"];
const TIME_KEYS = ["created_at", "createdAt", "created", "created_time", "date", "messageTimestamp", "internalDate", "timestamp", "time", "ts", "sent_at", "received_at", "updated_at", "updatedAt", "last_edited_time"];
const PREVIEW_KEYS = ["snippet", "preview", "messageText", "body", "text", "content", "description", "summary", "message"];
/** Fields that change on every answer without anything happening: never part of an item's key. */
const VOLATILE = /^(log_?id|request_?id|trace_?id|fetched_?at|retrieved_?at|generated_?at|server_?time|now|took|duration|elapsed(_?ms)?|cursor|next_?cursor|next_?page(_?token)?|nextpagetoken|page_?token|etag_?header|expires(_?at|_?in)?|signed_?url|rate_?limit.*)$/i;

const hash = (s: string) => createHash("sha256").update(s).digest("base64url").slice(0, 16);

/** JSON with keys in order and volatile ones dropped, so the same thing hashes the same. */
function stable(v: unknown, depth = 0): string {
  if (depth > 8) return "";
  if (Array.isArray(v)) return `[${v.map((x) => stable(x, depth + 1)).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .filter((k) => !VOLATILE.test(k))
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k], depth + 1)}`)
      .join(",")}}`;
  return JSON.stringify(v) ?? "";
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A person or account as a short name: a string, or an object's name, login or email. */
function who(v: unknown): string | null {
  if (typeof v === "string") return line(v, 120);
  if (isObj(v)) for (const k of ["name", "display_name", "displayName", "real_name", "login", "username", "email", "emailAddress", "address"]) if (typeof v[k] === "string" && v[k]) return line(v[k] as string, 120);
  if (isObj(v) && isObj(v.emailAddress)) return who(v.emailAddress);
  return null;
}

/** A time from seconds, milliseconds or text, or null when it isn't one. */
function when(v: unknown): string | null {
  let n: number | null = null;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && /^\d{9,13}(\.\d+)?$/.test(v.trim())) n = Number(v);
  if (n !== null) {
    const ms = n > 1e12 ? n : n * 1000;
    const d = new Date(ms);
    return d.getFullYear() > 2000 && d.getFullYear() < 2100 ? d.toISOString() : null;
  }
  if (typeof v === "string" && /\d{4}-\d\d-\d\d|\d{1,2} \w{3} \d{4}/.test(v)) {
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

const first = <T>(o: Record<string, unknown>, keys: string[], f: (v: unknown) => T | null): T | null => {
  for (const k of keys) if (k in o) {
    const r = f(o[k]);
    if (r !== null && r !== undefined && r !== "") return r;
  }
  return null;
};
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : null);

/** One object in a list, as an item. */
function itemOf(o: Record<string, unknown>): FoundItem {
  const rawId = first(o, ID_KEYS, str);
  const id = rawId ?? hash(stable(o));
  const version = rawId ? hash(VERSION_KEYS.map((k) => stable(o[k])).join("|")) : "";
  const previewObj = isObj(o.preview) ? o.preview : null;
  const title = line(first(o, TITLE_KEYS, (v) => (typeof v === "string" && v.trim() ? v : null)) ?? (previewObj && typeof previewObj.subject === "string" ? previewObj.subject : null) ?? Object.values(o).find((v): v is string => typeof v === "string" && v.length > 2 && v.length < 200 && /\p{L}{3}/u.test(v)) ?? rawId ?? "an item", 200)!;
  const previewText = first(o, PREVIEW_KEYS, (v) => (typeof v === "string" && v.trim() && line(v) !== title ? v : isObj(v) && typeof v.body === "string" ? v.body : null));
  return {
    id: String(id).slice(0, 200),
    version,
    title,
    url: first(o, URL_KEYS, (v) => (typeof v === "string" && /^https?:\/\//i.test(v) ? v.slice(0, 1000) : null)),
    actor: first(o, ACTOR_KEYS, who),
    preview: line(previewText, 200),
    happenedAt: first(o, TIME_KEYS, when),
  };
}

const hasId = (x: unknown) => isObj(x) && ID_KEYS.some((k) => typeof x[k] === "string" || typeof x[k] === "number");

/**
 * Every list in a value, with how deep it sits and whether its objects have ids (things, not
 * wrappers). Lists inside things (an issue's labels) aren't looked into: they're part of the thing.
 */
function lists(v: unknown, depth = 0, out: { list: unknown[]; depth: number; things: boolean }[] = []) {
  if (depth > 8) return out;
  if (Array.isArray(v)) {
    const things = v.some(hasId);
    out.push({ list: v, depth, things });
    if (!things) for (const x of v.slice(0, 50)) if (x && typeof x === "object") lists(x, depth + 1, out);
  } else if (isObj(v)) for (const x of Object.values(v)) if (x && typeof x === "object") lists(x, depth + 1, out);
  return out;
}

/** The lines of a plain-text answer worth comparing: words in them, no "3 minutes ago". */
export function textLines(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.replace(RELATIVE_TIME, " ").replace(/\s+/g, " ").trim();
    if ((l.match(/\p{L}/gu)?.length ?? 0) < 3 || seen.has(l)) continue;
    seen.add(l);
    out.push(l);
    if (out.length >= MAX_KEYS) break;
  }
  return out;
}

/**
 * The items in a tool's answer. It looks for the main list (the longest list of objects anywhere in
 * the answer, however the app wraps it: Composio's runner nests it a few levels down) and makes an
 * item of each. An answer with no list is one item, or for plain text, one item per line.
 */
export function itemsOf(answer: ToolAnswer): FoundItem[] {
  const values: unknown[] = [];
  const texts: string[] = [];
  if (answer.structuredContent !== undefined) values.push(answer.structuredContent);
  for (const c of answer.content ?? []) {
    if (!isObj(c)) continue;
    const text = c.type === "text" && typeof c.text === "string" ? c.text : c.type === "resource" && isObj(c.resource) && typeof c.resource.text === "string" ? c.resource.text : null;
    if (!text || text.length > MAX_TEXT) continue;
    try {
      values.push(JSON.parse(text));
    } catch {
      texts.push(text);
    }
  }
  const found = values.flatMap((v) => lists(v));
  // lists of things with ids first (a runner's list of results only wraps them), the longest, then the shallowest
  const objectLists = found.filter((f) => f.list.length && f.list.every(isObj));
  if (objectLists.length) {
    const best = objectLists.sort((a, b) => Number(b.things) - Number(a.things) || b.list.length - a.list.length || a.depth - b.depth)[0];
    return dedupe((best.list as Record<string, unknown>[]).map(itemOf));
  }
  const stringLists = found.filter((f) => f.list.length && f.list.every((x) => typeof x === "string"));
  if (stringLists.length) {
    const best = stringLists.sort((a, b) => b.list.length - a.list.length)[0];
    return dedupe((best.list as string[]).map(lineItem));
  }
  // an empty list is an answer: nothing there
  if (found.some((f) => !f.list.length)) return [];
  const single = values.find(isObj);
  if (single) {
    // a wrapper that only says it worked carries nothing to compare
    const meaningful = Object.keys(single).filter((k) => !VOLATILE.test(k) && !/^(success(ful)?|ok|error|errors|status_?code)$/i.test(k));
    if (meaningful.length) return [itemOf(single)];
  }
  return dedupe(texts.flatMap(textLines).map(lineItem));
}

/** A list entry that stands for what was cut ("...49 more items"), as Composio writes in a preview. */
const CUT = /^\.{3}\s*\d+ more (items?|characters?|chars?|keys?|entries)$/i;

/**
 * Whether the app sent only part of its answer. Composio does this when an answer is long: a
 * `data_preview` with each list cut to its first entries ("...49 more items") and the whole answer in
 * a file of its own. A preview can't show what's new, so a watch must ask for less instead.
 */
export function partial(answer: ToolAnswer): boolean {
  const values: unknown[] = [];
  if (answer.structuredContent !== undefined) values.push(answer.structuredContent);
  for (const c of answer.content ?? []) {
    if (!isObj(c) || c.type !== "text" || typeof c.text !== "string" || c.text.length > MAX_TEXT) continue;
    try {
      values.push(JSON.parse(c.text));
    } catch {
      // plain text is whole as far as anyone can tell
    }
  }
  let budget = 20_000;
  const cut = (v: unknown, depth: number): boolean => {
    if (depth > 10 || --budget < 0) return false;
    if (Array.isArray(v)) return v.some((x) => (typeof x === "string" ? CUT.test(x) : cut(x, depth + 1)));
    if (isObj(v)) return isObj(v.data_preview) || Array.isArray(v.data_preview) || Object.values(v).some((x) => !!x && typeof x === "object" && cut(x, depth + 1));
    return false;
  };
  return values.some((v) => cut(v, 0));
}

const lineItem = (l: string): FoundItem => ({ id: hash(l.toLowerCase()), version: "", title: line(l, 200) ?? l.slice(0, 200), url: null, actor: null, preview: null, happenedAt: null });

function dedupe(items: FoundItem[]): FoundItem[] {
  const seen = new Set<string>();
  return items.filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true))).slice(0, MAX_KEYS);
}

/** What a watch keeps between looks: a short key per item, never the items. */
export type AppState = { seen?: string[]; allNew?: number; subscribed?: boolean };

export const appState = (cursor: string | null): AppState => {
  try {
    return cursor ? (JSON.parse(cursor) as AppState) : {};
  } catch {
    return {};
  }
};

const idKey = (i: FoundItem) => hash(i.id);
const itemKey = (i: FoundItem) => `${idKey(i)}${i.version ? `.${i.version.slice(0, 8)}` : ""}`;

/**
 * Compare a look with the last one. The first look only learns what's there. After that, an item
 * whose id wasn't seen is new, and one whose id was seen with another version changed. A list where
 * everything is new two looks running has ids that change by themselves: nothing is handed on, and it
 * says why.
 */
export function compare(state: AppState, items: FoundItem[], slug: string, at: Date): { events: FoundEvent[]; state: AppState; unstable: boolean } {
  const keys = items.map(itemKey);
  if (!state.seen) return { events: [], state: { seen: keys.slice(0, MAX_KEYS) }, unstable: false };
  const had = new Set(state.seen);
  const hadIds = new Set(state.seen.map((k) => k.split(".")[0]));
  const fresh = items.filter((i) => !had.has(itemKey(i)));
  const allNew = items.length >= UNSTABLE_AT && fresh.length === items.length ? (state.allNew ?? 0) + 1 : 0;
  const seen = [...new Set([...keys, ...state.seen])].slice(0, MAX_KEYS);
  if (allNew >= 2) return { events: [], state: { ...state, seen, allNew }, unstable: true };
  const events = fresh.slice(0, MAX_NEW).map((i) => ({
    kind: hadIds.has(idKey(i)) ? "changed" : "new",
    itemId: `${slug}/${i.id}`.slice(0, 300),
    title: i.title,
    url: i.url,
    actor: i.actor,
    preview: i.preview,
    happenedAt: i.happenedAt ?? at.toISOString(),
  }));
  return { events, state: { ...state, seen, allNew }, unstable: false };
}

// --- reaching the app ----------------------------------------------------------------------------

/** One open line to an app, for a look or for listening. */
export interface AppLink {
  listTools(): Promise<ToolInfo[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<ToolAnswer>;
  readResource(uri: string): Promise<ToolAnswer>;
  /** listen for changes to a resource (`onGone` when the line drops); false when the app can't say */
  subscribe?(uri: string, onChange: () => void, onGone?: () => void): Promise<boolean>;
  close(): Promise<void>;
}

const withTimeout = <T>(p: Promise<T>, what: string, ms = CALL_TIMEOUT_MS): Promise<T> =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new WatchError(`${what} took too long`)), ms).unref?.())]);

/** A plain-words failure from an MCP error. */
const failed = (app: string, e: unknown): WatchError => {
  if (e instanceof WatchError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  const refused = /\b(401|403)\b|unauthori[sz]ed|forbidden|invalid[_ ]token|sign in/i.test(msg);
  if (refused) return new WatchError(`${app} refused Bubble AI's sign-in. Sign in to it again on its page.`, true);
  // the app's address doesn't answer (it's down, or its computer is off)
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|socket hang up/i.test(msg)) return new WatchError(`Can't reach ${app}`);
  return new WatchError(`${app}: ${msg.slice(0, 200)}`);
};

/** An app reached by address: Composio and any remote MCP server, with its sign-in. */
async function httpLink(hub: Hub, conn: Connector): Promise<AppLink> {
  const url = hub.connectors.serverUrl(conn.id);
  if (!url) throw new WatchError(`${conn.name} has no address.`, true);
  if (hub.connectors.auth.signedIn(conn.id)) await hub.connectors.auth.fresh(conn.id, url).catch(() => {});
  const headers = hub.connectors.serverHeaders(conn.id);
  const token = hub.connectors.auth.accessToken(conn.id);
  if (token && !Object.keys(headers).some((k) => k.toLowerCase() === "authorization")) headers.Authorization = `Bearer ${token}`;
  const fetchFn = hub.connectors.auth.fetchFor(conn.id);
  const open = async (transport: StreamableHTTPClientTransport | SSEClientTransport) => {
    const client = new Client({ name: "bubble-ai-watch", version: "0.1" });
    await withTimeout(client.connect(transport), `Reaching ${conn.name}`);
    return client;
  };
  let client: Client;
  try {
    client = await open(new StreamableHTTPClientTransport(new URL(url), { fetch: fetchFn, requestInit: { headers } }));
  } catch (e) {
    // older servers only speak SSE
    try {
      client = await open(new SSEClientTransport(new URL(url), { fetch: fetchFn, requestInit: { headers }, eventSourceInit: { fetch: (u, init) => fetchFn(u, { ...init, headers: { ...(init?.headers as Record<string, string>), ...headers } }) } }));
    } catch {
      throw failed(conn.name, e);
    }
  }
  return {
    async listTools() {
      const out: ToolInfo[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const r = await withTimeout(client.listTools(cursor ? { cursor } : undefined), `Listing ${conn.name}'s tools`).catch((e) => Promise.reject(failed(conn.name, e)));
        out.push(...r.tools.map((t) => ({ name: t.name, description: t.description, annotations: t.annotations ?? null, inputSchema: t.inputSchema })));
        cursor = r.nextCursor;
        if (!cursor) break;
      }
      return out;
    },
    async callTool(name, args) {
      return (await withTimeout(client.callTool({ name, arguments: args }), `${conn.name}'s ${name}`).catch((e) => Promise.reject(failed(conn.name, e)))) as ToolAnswer;
    },
    async readResource(uri) {
      const r = await withTimeout(client.readResource({ uri }), `Reading ${uri}`).catch((e) => Promise.reject(failed(conn.name, e)));
      return { content: r.contents.map((c) => ({ type: "text", text: "text" in c && typeof c.text === "string" ? c.text : "" })) };
    },
    async subscribe(uri, onChange, onGone) {
      if (!client.getServerCapabilities()?.resources?.subscribe) return false;
      client.onclose = () => onGone?.();
      client.setNotificationHandler(ResourceUpdatedNotificationSchema, (n) => {
        if (n.params.uri === uri) onChange();
      });
      await withTimeout(client.subscribeResource({ uri }), `Listening to ${uri}`);
      return true;
    },
    async close() {
      await client.close().catch(() => {});
    },
  };
}

/** How long listing a command's tools on a device may take (starting it included). */
const DEVICE_TIMEOUT_MS = 90_000;

/**
 * An app that runs as a command: on the device it lives on, or else where the agent runs. The hub
 * asks that device to run it, the way agents elsewhere use a device's apps (device-apps.ts).
 */
function deviceLink(hub: Hub, conn: Connector, nodeId: string): AppLink {
  const spec = hub.connectors.specFor(conn.id);
  const device = hub.store.node(nodeId)?.name ?? "its device";
  const ask = async (op: "list" | "call", tool?: string, args?: Record<string, unknown>) => {
    if (!spec) throw new WatchError(`${conn.name} was removed.`, true);
    if (!hub.isNodeOnline(nodeId)) throw new WatchError(`${device} is offline, so Bubble AI can't run ${conn.name} there; it will look again later.`);
    if (hub.isNodePaused(nodeId)) throw new WatchError(`${device} is paused.`);
    try {
      return (await hub.computers.nodeRequest(nodeId, (requestId) => ({ type: "device_mcp", requestId, connectorId: conn.id, spec, op, ...(tool ? { tool, args: args ?? {} } : {}) }), DEVICE_TIMEOUT_MS)) as Record<string, unknown>;
    } catch (e) {
      throw failed(`${conn.name} on ${device}`, e);
    }
  };
  return {
    async listTools() {
      const r = await ask("list");
      return ((r?.tools as ToolInfo[]) ?? []).map((t) => ({ name: String(t.name), description: t.description, annotations: t.annotations ?? null, inputSchema: t.inputSchema }));
    },
    async callTool(name, args) {
      return (await ask("call", name, args)) as ToolAnswer;
    },
    async readResource() {
      throw new WatchError(`${conn.name} runs as a command: watch one of its tools instead of a resource.`, true);
    },
    async close() {},
  };
}

/**
 * Open a line to a connected app for a watch that's for `userId`. A command runs on the device it
 * lives on, or where `agentId` runs; someone's own device that isn't shared only runs it for them.
 */
export async function openApp(hub: Hub, conn: Connector, agentId: string | null, userId: string): Promise<AppLink> {
  if (!conn.enabled) throw new WatchError(`${conn.name} is turned off.`, true);
  if (conn.kind === "mcp-http") return httpLink(hub, conn);
  if (conn.kind !== "mcp-stdio") throw new WatchError(`${conn.name} is only a key, with no tools Bubble AI can ask.`, true);
  const agent = agentId ? hub.store.agent(agentId) : undefined;
  const nodeId = conn.nodeId ?? agent?.nodeId ?? null;
  if (!nodeId) throw new WatchError(`${conn.name} runs as a command, and there's no device to run it on.`, true);
  const node = hub.store.node(nodeId);
  if (node && !node.shared && node.ownerId && node.ownerId !== userId) throw new WatchError(`${conn.name} runs on ${node.name}, someone else's own device.`, true);
  return deviceLink(hub, conn, nodeId);
}

/** "GMAIL_FETCH_EMAILS" → "fetch emails", for a watch's label. */
export function toolLabel(tool: string, args: Record<string, unknown>): string {
  const inner = innerTools(args)[0];
  const words = nameWords(inner ?? tool);
  return words.join(" ");
}
