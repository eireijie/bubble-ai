/**
 * The action gate: an agent may send, post, buy, delete, sign up or share only when a person's own
 * words cover it (docs/action-gate-plan.md). This file is the part both the hub and devices need:
 * what kind of action a tool call is, how a quote is matched against a message, and what an action
 * card carries.
 */

/** What an action does to the world. Only "commit" actions are checked. */
export type ActionKind = "read" | "prepare" | "commit";

/** Which ask-before rule a commit falls under (policy.ts ASK_BEFORE), or "change" for edits to someone's data. */
export type ActionCategory = "send" | "spend" | "delete" | "post" | "signup" | "share" | "change";

export interface ActionClass {
  kind: ActionKind;
  /** set for commits */
  category?: ActionCategory;
  /** the verb for the card's main button ("Send", "Delete") */
  verb?: string;
}

/** MCP tool annotations (MCP spec 2025-03-26), when the server gives them. */
export interface ToolHints {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
}

const VERBS: Record<ActionCategory, string> = { send: "Send", spend: "Pay", delete: "Delete", post: "Post", signup: "Sign up", share: "Share", change: "Save" };

/**
 * Tools whose effect is known, by name with the server prefix taken off. Names are matched
 * lowercased, so Composio's GMAIL_SEND_EMAIL and Gmail's send_email both land here.
 */
const KNOWN: Record<string, ActionClass> = {
  // email
  gmail_send_email: c("send"),
  send_email: c("send"),
  gmail_reply_to_thread: c("send"),
  reply_to_email: c("send"),
  gmail_forward_message: c("send"),
  outlook_send_email: c("send"),
  outlook_reply_email: c("send"),
  gmail_create_email_draft: { kind: "prepare" },
  create_draft: { kind: "prepare" },
  gmail_delete_message: c("delete"),
  gmail_move_to_trash: c("delete"),
  gmail_delete_draft: c("delete"),
  // chat
  slack_send_message: c("post"),
  slack_sends_a_message_to_a_slack_channel: c("post"),
  slack_chat_post_message: c("post"),
  chat_postmessage: c("post"),
  slack_post_message: c("post"),
  slack_reply_to_thread: c("post"),
  slack_delete_message: c("delete"),
  discord_send_message: c("post"),
  telegram_send_message: c("send"),
  // social
  twitter_creation_of_a_post: c("post"),
  twitter_post_tweet: c("post"),
  linkedin_create_linked_in_post: c("post"),
  // calendar
  googlecalendar_create_event: c("change", "Add"),
  googlecalendar_update_event: c("change"),
  googlecalendar_delete_event: c("delete"),
  create_event: c("change", "Add"),
  delete_event: c("delete"),
  // files and sharing
  googledrive_delete_file: c("delete"),
  googledrive_share_file: c("share"),
  googledrive_add_file_sharing_preference: c("share"),
  dropbox_delete_file: c("delete"),
  // work trackers
  linear_create_linear_issue: c("change", "Create"),
  linear_create_issue: c("change", "Create"),
  create_issue: c("change", "Create"),
  github_create_an_issue: c("change", "Create"),
  github_create_issue_comment: c("post"),
  add_issue_comment: c("post"),
  github_merge_a_pull_request: c("change", "Merge"),
  merge_pull_request: c("change", "Merge"),
  notion_create_notion_page: c("change", "Create"),
  notion_delete_block: c("delete"),
  // money
  stripe_create_refund: c("spend", "Refund"),
  stripe_create_payment_intent: c("spend"),
  stripe_create_charge: c("spend"),
};

function c(category: ActionCategory, verb?: string): ActionClass {
  return { kind: "commit", category, verb: verb ?? VERBS[category] };
}

/** Read-only words: the tool only looks. */
const READ = /^(get|list|search|find|fetch|read|view|query|lookup|describe|retrieve|check|count|show|download|export|whoami|resolve)(_|$)|_(get|list|search|find|fetch|read|view|query|lookup|retrieve|details|info|status)(_|$)/;
const PREPARE = /(^|_)(draft|preview|suggest|plan|estimate|validate|dry_run)(_|$)/;
const DELETE = /(^|_)(delete|remove|trash|archive|destroy|purge|revoke|cancel|unsubscribe|close)(_|$)/;
const SEND = /(^|_)(send|reply|forward|email|message|notify|invite|dm)(_|$)/;
const POST = /(^|_)(post|publish|tweet|comment|announce)(_|$)/;
const SPEND = /(^|_)(pay|payment|charge|purchase|buy|order|checkout|refund|transfer|subscribe)(_|$)/;
const SIGNUP = /(^|_)(signup|sign_up|register|create_account)(_|$)/;
const SHARE = /(^|_)(share|permission|permissions|grant|make_public)(_|$)/;

/** A tool name as a lowercase, underscore-separated name, without an `mcp__server__` or `server.` prefix. */
export function toolKey(name: string): string {
  const bare = name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, "").replace(/^[a-z0-9-]+\./i, "");
  return bare
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

/**
 * What a tool call does. Known tools first, then the server's own hints, then the verb in the name.
 * Anything it can't place counts as a commit: unknown tools get checked, never waved through.
 */
export function classifyTool(name: string, hints?: ToolHints | null): ActionClass {
  const key = toolKey(name);
  const known = KNOWN[key];
  if (known) return known;
  if (hints?.readOnlyHint === true) return { kind: "read" };
  if (PREPARE.test(key) && !SEND.test(key)) return { kind: "prepare" };
  if (READ.test(key) && !DELETE.test(key) && !SEND.test(key) && !SPEND.test(key)) return { kind: "read" };
  if (hints?.destructiveHint === true || DELETE.test(key)) return c("delete");
  if (SPEND.test(key)) return c("spend");
  if (SIGNUP.test(key)) return c("signup");
  if (SHARE.test(key)) return c("share");
  if (POST.test(key)) return c("post");
  if (SEND.test(key)) return c("send");
  return c("change");
}

/** Composio's meta tools carry the real tool slugs inside their arguments. */
const COMPOSIO_EXECUTE = /^composio_(multi_execute_tool|execute_tool|execute)$/;
const COMPOSIO_READ_ONLY = /^composio_(search_tools|get_tool_schemas|manage_connections|list_toolkits|check_active_connection|get_connected_accounts|wait_for_connection|initiate_connection|remote_workbench|remote_bash_tool|create_plan)$/;

/** The tool calls inside one call: one for most tools, several for Composio's multi-execute. */
export function innerCalls(name: string, args: unknown): { name: string; args: unknown }[] {
  const key = toolKey(name);
  if (!COMPOSIO_EXECUTE.test(key)) return [{ name, args }];
  const a = (args ?? {}) as Record<string, unknown>;
  const list = Array.isArray(a.tools) ? a.tools : [a];
  const out: { name: string; args: unknown }[] = [];
  for (const t of list) {
    const o = (t ?? {}) as Record<string, unknown>;
    const slug = typeof o.tool_slug === "string" ? o.tool_slug : typeof o.slug === "string" ? o.slug : typeof o.action === "string" ? o.action : null;
    if (slug) out.push({ name: slug, args: o.arguments ?? o.args ?? o.params ?? {} });
  }
  return out.length ? out : [{ name, args }];
}

/**
 * The class of a whole call: a commit if any inner call is one (the first commit names it).
 * Composio's own housekeeping tools only look or connect, so they read.
 */
export function classifyCall(name: string, args: unknown, hints?: ToolHints | null): ActionClass & { tool: string } {
  if (COMPOSIO_READ_ONLY.test(toolKey(name))) return { kind: "read", tool: name };
  const inner = innerCalls(name, args);
  const classes = inner.map((x) => ({ ...classifyTool(x.name, inner.length === 1 && x.name === name ? hints : null), tool: x.name }));
  return classes.find((x) => x.kind === "commit") ?? classes.find((x) => x.kind === "prepare") ?? classes[0] ?? { kind: "commit", category: "change", verb: VERBS.change, tool: name };
}

/** An HTTP request through the key proxy: GET and HEAD read, everything else commits. */
export function classifyHttp(method: string, path: string): ActionClass {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return { kind: "read" };
  // a few well-known POSTs only search
  if (m === "POST" && /\/(search|query|_search|graphql\/query)(\/|$|\?)/i.test(path)) return { kind: "read" };
  // REST paths name things in the plural (/v1/refunds): each word in the singular, to match the verbs
  const key = path
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w))
    .join("_");
  if (m === "DELETE") return c("delete");
  if (SPEND.test(key)) return c("spend");
  if (SEND.test(key)) return c("send");
  if (POST.test(key)) return c("post");
  if (SHARE.test(key)) return c("share");
  return c("change");
}

// --- quotes ---------------------------------------------------------------------------------------

/** Text folded for matching: accents off, curly quotes straight, spaces collapsed, lowercase. */
export function foldQuote(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[‘’‚‛′´`]/g, "'")
    .replace(/[“”„‟″«»]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Whether `quote` is really in `text` (folded). A quote of under 3 characters proves nothing. */
export function quoteIn(quote: string, text: string): boolean {
  const q = foldQuote(quote).replace(/^["']+|["'.!?]+$/g, "");
  return q.length >= 3 && foldQuote(text).includes(q);
}

// --- what a card carries --------------------------------------------------------------------------

/** One row on an action card, read from the saved arguments. */
export interface ActionField {
  label: string;
  value: string;
}

/** An action an agent tried that nobody's words covered: saved exactly, run once on a yes. */
export interface ActionRequest {
  /**
   * mcp: an http app the hub calls; http: a key proxy request; local: an app on the agent's device (it
   * runs it itself, once); device: an app living on another device, which the hub asks to run it
   */
  via: "mcp" | "http" | "local" | "device";
  connectorId: string;
  connectorName: string;
  /** the MCP tool, or "POST /v1/refunds" */
  tool: string;
  /** the MCP arguments, or `{ method, path, query, body, contentType }` for http */
  args: unknown;
  category: ActionCategory;
  verb: string;
  title: string;
  fields: ActionField[];
  /** a long text value (an email body, a message) shown whole, editable before a send */
  body?: { key: string; text: string } | null;
  /** why it wasn't covered, in a few words */
  why: string;
  requestedBy: string | null;
  runId: string | null;
  /** set once the yes ran it: done, failed, or uncertain (the hub stopped mid-call; never retried) */
  outcome?: { state: "running" | "done" | "failed" | "uncertain"; text: string; at: string } | null;
}

const BODY_KEYS = ["body", "text", "message", "content", "message_body", "html", "markdown", "comment", "description"];
const SKIP_KEYS = new Set(["user_id", "userid", "connected_account_id", "entity_id", "thread_ts", "is_html", "format", "mime_type", "access_token"]);

/** A label from a key: "recipient_email" → "Recipient email". */
function labelOf(key: string): string {
  const words = key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  const nice: Record<string, string> = { to: "To", cc: "Cc", bcc: "Bcc", recipient: "To", "recipient email": "To", recipients: "To", subject: "Subject", channel: "Channel", amount: "Amount", title: "Title" };
  return nice[words] ?? words.charAt(0).toUpperCase() + words.slice(1);
}

function show(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number")) return v.join(", ");
  return JSON.stringify(v);
}

/** The rows and body a card shows, read only from the saved arguments (never the agent's summary). */
export function describeArgs(args: unknown, max = 8): { fields: ActionField[]; body: { key: string; text: string } | null } {
  const a = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : { value: args };
  let body: { key: string; text: string } | null = null;
  for (const k of BODY_KEYS) {
    const v = a[k];
    if (typeof v === "string" && v.trim()) {
      body = { key: k, text: v };
      break;
    }
  }
  const fields: ActionField[] = [];
  for (const [k, v] of Object.entries(a)) {
    if (body?.key === k || SKIP_KEYS.has(k.toLowerCase()) || v == null || v === "") continue;
    const value = show(v);
    if (!value) continue;
    fields.push({ label: labelOf(k), value: value.length > 300 ? `${value.slice(0, 300)}…` : value });
    if (fields.length >= max) break;
  }
  return { fields, body };
}

/** "Gmail send email" from a tool name: the card's title when no better one is known. */
/** Argument names that say who or what an action is for, best first. */
const TARGET_KEYS = ["to", "recipient", "recipient_email", "recipients", "email", "channel", "channel_id", "chat", "phone", "number", "path", "file", "file_id", "url", "repo", "charge", "invoice", "customer", "account", "title", "name", "amount", "id"];

/**
 * A card's title, with what the action is for ("Send: Mail · send email · bob@example.com"), so two
 * held calls of one tool never read the same, to the person or to the agent told about the answer.
 */
export function actionTitle(connectorName: string, tool: string, verb: string, args?: unknown): string {
  const key = toolKey(tool).replace(new RegExp(`^${toolKey(connectorName)}_`), "");
  const words = key.replace(/_/g, " ").trim();
  const a = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  const found = TARGET_KEYS.find((k) => show(a[k]).trim());
  const target = found ? show(a[found]).trim().replace(/\s+/g, " ") : "";
  return `${verb}: ${connectorName} · ${words || tool}${target ? ` · ${target.length > 80 ? `${target.slice(0, 80)}…` : target}` : ""}`;
}

const LEAD_VERBS = /^(send|post|create|add|make|delete|remove|trash|pay|charge|refund|share|invite|update|edit|set|save|reply|forward|publish|upload|move|archive|cancel|submit|sign)\b/i;

/**
 * What an action card leads with: what happens and to what ("Send email to bob@example.com"), and,
 * smaller, which app and call it is ("Mail · send_email"). From the saved request, so old cards work too.
 */
export function actionHeadline(a: Pick<ActionRequest, "via" | "connectorName" | "tool" | "args" | "verb" | "category">): { title: string; source: string; button: string } {
  const args = (a.via === "http" ? ((a.args as { body?: unknown })?.body ?? {}) : a.args) as unknown;
  const o = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  const found = TARGET_KEYS.find((k) => show(o[k]).trim());
  const raw = found ? show(o[found]).trim().replace(/\s+/g, " ") : "";
  const target = raw.length > 60 ? `${raw.slice(0, 60)}…` : raw;
  let what: string;
  if (a.via === "http") {
    const [, path = ""] = a.tool.split(" ");
    const seg = path.split("?")[0].split("/").filter((w) => w && !/^v\d+$/i.test(w) && !/\d/.test(w)).pop() ?? "";
    const word = seg.replace(/[_-]+/g, " ").toLowerCase();
    what = word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
  } else what = toolKey(a.tool).replace(new RegExp(`^${toolKey(a.connectorName)}_`), "").replace(/_/g, " ").trim();
  // "send email" already leads with a verb; "refund" is one too; "message" isn't
  const own = what.match(LEAD_VERBS)?.[1];
  const lead = own ? what : `${a.verb.toLowerCase()} ${what}`.trim();
  // the call's own verb names the button when it has one ("Refund", "Delete"), else the category's ("Send", "Pay")
  const button = own && !/^(set|make|add|create|update|edit|move|submit|sign)$/i.test(own) ? own.charAt(0).toUpperCase() + own.slice(1).toLowerCase() : a.verb;
  const sentence = lead.charAt(0).toUpperCase() + lead.slice(1);
  const join = a.category === "send" || a.category === "share" || a.category === "post" ? " to " : " ";
  return { title: target ? `${sentence}${join}${target}` : sentence, source: `${a.connectorName} · ${a.tool}`, button };
}

// --- connectors that go through the hub -----------------------------------------------------------

/**
 * A connector the hub checks reaches the agent pointing at the hub, not the app: its URL starts
 * with HUB_MARKER and its token header is TOKEN_MARKER. The device fills them in for each run (the
 * hub address as the harness sees it, the agent's own token, the run), so the hub never has to know
 * how a device or its VM reaches it, and the app's real token never leaves the hub.
 */
export const HUB_MARKER = "bubble-hub:";
export const TOKEN_MARKER = "bubble-token:";
export const RUN_MARKER = "bubble-run:";

/** The header a proxied call names its run with (the hub's other agent calls use the same one). */
export const RUN_HEADER = "x-wisp-run";

interface MarkedSpec {
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
}

/** Whether a connector spec needs filling in on the device. */
export function usesHubMarkers(spec: MarkedSpec): boolean {
  const vals = [spec.url ?? "", ...Object.values(spec.headers ?? {}), ...Object.values(spec.env ?? {})];
  return vals.some((v) => v.startsWith(HUB_MARKER) || v === TOKEN_MARKER || v === RUN_MARKER);
}

/** Fills in a spec's markers; a spec without them comes back as it was. */
export function resolveHubMarkers<T extends MarkedSpec>(spec: T, to: { hub: string; token: string | null; runId: string }): T {
  const hub = to.hub.replace(/\/+$/, "");
  const one = (v: string, header: boolean) => {
    if (v.startsWith(HUB_MARKER)) return hub + v.slice(HUB_MARKER.length);
    if (v === TOKEN_MARKER) return header ? `Bearer ${to.token ?? ""}` : (to.token ?? "");
    if (v === RUN_MARKER) return to.runId;
    return v;
  };
  const map = (o: Record<string, string> | undefined, header: boolean) => (o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, one(v, header)])) : o);
  return { ...spec, ...(spec.url !== undefined ? { url: one(spec.url, false) } : {}), ...(spec.headers ? { headers: map(spec.headers, true) } : {}), ...(spec.env ? { env: map(spec.env, false) } : {}) };
}

/** An address the hub can't reach for the device (the device itself, or its home network): such a connector stays direct. */
export function deviceLocalUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return true;
  }
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "::1" || host === "0.0.0.0") return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return /^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host);
}
