import { siteOf, type VaultAuditLine, type VaultGrant, type VaultItemSummary, type VaultItemType } from "@bubble-ai/core";

/**
 * What the Passwords screen works out, with no React in it: the list and its groups, who may use an
 * item, what a change sends, and whether what was typed is good enough to send. Nothing here ever
 * holds a saved secret; the hub doesn't send them.
 */

/** A login the connected password manager has, as GET /api/vault/items lists it. */
export interface SourceItem {
  ref: string;
  name: string;
  site: string;
  username: string;
  grants: VaultGrant[];
  blocked: string[];
}

export interface VaultData {
  items: VaultItemSummary[];
  logins: SourceItem[];
}

export interface Entry {
  /** what the address says: a Vault item's id, or `op:<id>` */
  id: string;
  /** what grants and history are kept by */
  ref: string;
  source: "vault" | "1password";
  type: VaultItemType;
  name: string;
  site: string | null;
  username: string | null;
  hasTotp: boolean;
  keys: string[];
  hosts: string[];
  grants: VaultGrant[];
  blocked: string[];
}

export function entriesOf(data: VaultData): Entry[] {
  const own = data.items.map((i): Entry => ({ id: i.id, ref: `vault:${i.id}`, source: "vault", type: i.type, name: i.name, site: i.site, username: i.username, hasTotp: i.hasTotp, keys: i.keys, hosts: i.hosts, grants: i.grants, blocked: i.blocked ?? [] }));
  const theirs = data.logins.map((l): Entry => ({ id: l.ref, ref: l.ref, source: "1password", type: "login", name: l.name, site: l.site, username: l.username || null, hasTotp: false, keys: [], hosts: [l.site], grants: l.grants, blocked: l.blocked ?? [] }));
  return [...own, ...theirs].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

/** Search by what's on screen: names, sites, usernames and the names of a key's values. */
export function matches(e: Entry, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || [e.name, e.site, e.username, ...e.hosts, ...e.keys].some((s) => s?.toLowerCase().includes(q));
}

const GROUPS: [VaultItemType, string][] = [
  ["login", "Sign-ins"],
  ["credential", "Keys"],
  ["note", "Notes"],
];

export function groupsOf(entries: Entry[], query = ""): { type: VaultItemType; title: string; items: Entry[] }[] {
  return GROUPS.map(([type, title]) => ({ type, title, items: entries.filter((e) => e.type === type && matches(e, query)) })).filter((g) => g.items.length > 0);
}

type Named = { id: string; name: string };

/** "Atlas", "Atlas and Scout", "Atlas, Scout and Fern", "Atlas, Scout and 4 others". */
export function namesList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length > 3) return `${names[0]}, ${names[1]} and ${names.length - 2} others`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Agents that can use it without asking right now (a one-time yes included, until it runs out). */
export const holders = (e: Entry, agents: Named[]) => agents.filter((a) => e.grants.some((g) => g.agentId === a.id)).map((a) => a.name);

/** The grey line under a name in the list. `owner`: the person looking is the one who keeps these. */
export function subLabel(e: Entry, agents: Named[], owner = true): string {
  if (e.type === "login") {
    // a login named after its site says who it signs in as instead of saying the site twice
    const line = e.name.toLowerCase() === e.site?.toLowerCase() ? (e.username ?? e.site ?? "") : (e.site ?? "");
    return e.source === "1password" ? `${line} · 1Password` : line;
  }
  if (e.type === "credential") return e.hosts[0] ?? e.keys.join(", ");
  return namesList(holders(e, agents)) || (owner ? "Only you" : "No agents");
}

export type Access = "always" | "ask" | "no";

export function accessOf(e: Entry, agentId: string): Access {
  if (e.blocked.includes(agentId)) return "no";
  // a one-time yes runs out: it asks again after, so it isn't "Always"
  return e.grants.some((g) => g.agentId === agentId && !g.until) ? "always" : "ask";
}

/** The request that moves an agent to `next`; null when there's nothing to change. */
export function accessRequest(e: Entry, agentId: string, next: Access): { method: "PUT" | "DELETE"; path: string } | null {
  const at = (kind: "grants" | "blocks", method: "PUT" | "DELETE") => ({ method, path: `/api/vault/${kind}/${encodeURIComponent(e.ref)}/${encodeURIComponent(agentId)}` });
  if (next === accessOf(e, agentId) && !(next === "ask" && e.grants.some((g) => g.agentId === agentId))) return null;
  if (next === "always") return at("grants", "PUT");
  if (next === "no") return at("blocks", "PUT");
  return e.blocked.includes(agentId) ? at("blocks", "DELETE") : at("grants", "DELETE");
}

/** What deleting says: who loses it. */
export function deleteWarning(e: Entry, agents: Named[]): string {
  const who = holders(e, agents);
  return who.length ? `${namesList(who)} ${who.length === 1 ? "loses" : "lose"} it. This can't be undone.` : "No agent has it. This can't be undone.";
}

/** "Today, 7:38 PM", "Yesterday, 7:38 PM", "Dec 3, 7:38 PM" (with the year when it isn't this one). */
export function whenUsed(iso: string, time: (d: Date) => string, now = new Date()): string {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86_400_000);
  const date = days === 0 ? "Today" : days === 1 ? "Yesterday" : d.toLocaleDateString([], { month: "short", day: "numeric", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
  return `${date}, ${time(d)}`;
}

/** One time an agent used an item, as a sentence. */
export interface Use {
  id: string;
  agentId: string | null;
  text: string;
  at: string;
}

/** Every real use in an item's history (newest first), as sentences. */
export function usesOf(history: VaultAuditLine[], e: Entry, agents: Named[]): Use[] {
  return history
    .filter((l) => l.action === "use")
    .map((line) => {
      const who = agents.find((a) => a.id === line.agentId)?.name ?? "A removed agent";
      const d = line.detail;
      const filled = /^filled on (.+)$/.exec(d);
      const request = /^[A-Z]+ ([^/\s]+)\S* → \d+$/.exec(d);
      const failed = /^[A-Z]+ (\S+) failed$/.exec(d);
      const did = filled
        ? `signed in to ${filled[1]}`
        : d.startsWith("nothing filled")
          ? `tried to sign in to ${e.site ?? e.name}`
          : d === "read"
            ? "read it"
            : request
              ? `used it with ${request[1]}`
              : failed
                ? `couldn't reach ${failed[1]}`
                : d.startsWith("ran ")
                  ? "used it in a command"
                  : "used it";
      return { id: line.id, agentId: line.agentId, text: `${who} ${did}`, at: line.at };
    });
}

/** Over the list of agents. A note is the one thing an agent reads; the rest it uses without seeing. */
export const whoTitle = (type: VaultItemType) => (type === "note" ? "Who can read it" : "Who can use it");

// --- what was typed ------------------------------------------------------------------------------

export type FieldErrors = Record<string, string>;

/**
 * Attributes for every field that takes a secret: the browser and password-manager add-ons don't
 * fill it, save it, capitalise it or send it to a spell checker.
 */
export const SECRET_ATTRS = { autoComplete: "new-password", autoCorrect: "off", autoCapitalize: "none", spellCheck: false, "data-1p-ignore": "true", "data-lpignore": "true", "data-bwignore": "true", "data-form-type": "other" } as const;
/** The same for a field that isn't secret but mustn't be autofilled with the person's own sign-in. */
export const PLAIN_ATTRS = { ...SECRET_ATTRS, autoComplete: "off" } as const;

export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A host a key may be sent to: "api.stripe.com", or "*.example.com". */
export const validHost = (h: string) => /^\*\.[a-z0-9.-]+\.[a-z]+$/i.test(h.trim()) || !!siteOf(h.trim());

/** "api.stripe.com, files.stripe.com" → the list the hub takes. */
export const hostList = (text: string) => text.split(/[\s,]+/).filter(Boolean);

/** Whether this is a login-code setup key or otpauth link the hub can use. */
export function validTotp(input: string): boolean {
  const raw = input.trim();
  let key = raw;
  if (/^otpauth:/i.test(raw)) {
    try {
      const url = new URL(raw);
      if (url.hostname.toLowerCase() === "hotp") return false;
      key = url.searchParams.get("secret") ?? "";
    } catch {
      return false;
    }
  }
  const clean = key.toUpperCase().replace(/[\s=-]/g, "");
  return clean.length >= 16 && /^[A-Z2-7]+$/.test(clean);
}

export const SAY = {
  site: "Enter a website, like example.com.",
  password: "Enter the password.",
  name: "Give it a name.",
  value: "Enter the key.",
  variable: "Use letters, numbers and _ only, like API_KEY.",
  host: "Enter websites, like api.stripe.com.",
  note: "Write the note.",
  totp: "That isn't a setup key.",
};

const none = (errors: FieldErrors) => Object.keys(errors).length === 0;

/** Each form: what's wrong with what was typed, and the body to send when nothing is. */
export type Checked = { errors: FieldErrors; body: Record<string, unknown> | null };
const checked = (errors: FieldErrors, body: Record<string, unknown>): Checked => ({ errors, body: none(errors) ? body : null });

export function addLogin(v: Record<string, string>): Checked {
  const errors: FieldErrors = {};
  const site = siteOf(v.site ?? "");
  if (!site) errors.site = SAY.site;
  if (!v.password) errors.password = SAY.password;
  return checked(errors, { type: "login", name: (v.name ?? "").trim() || (site ?? ""), site: (v.site ?? "").trim(), ...(v.username?.trim() ? { username: v.username.trim() } : {}), password: v.password });
}

export function addKey(v: Record<string, string>): Checked {
  const errors: FieldErrors = {};
  const name = (v.name ?? "").trim();
  const variable = (v.variable ?? "").trim();
  const hosts = hostList(v.hosts ?? "");
  if (!name) errors.name = SAY.name;
  if (!v.value?.trim()) errors.value = SAY.value;
  if (!ENV_NAME.test(variable)) errors.variable = SAY.variable;
  if (!hosts.every(validHost)) errors.hosts = SAY.host;
  return checked(errors, { type: "credential", name, values: { [variable]: (v.value ?? "").trim() }, hosts });
}

export function addNote(v: Record<string, string>): Checked {
  const errors: FieldErrors = {};
  const name = (v.name ?? "").trim();
  if (!name) errors.name = SAY.name;
  if (!v.body?.trim()) errors.body = SAY.note;
  return checked(errors, { type: "note", name, body: v.body });
}

/** The one form that changes an item. What's secret is asked for empty: left empty, it stays as it is. */
export function editEntry(e: Entry, v: Record<string, string>): Checked {
  const errors: FieldErrors = {};
  const body: Record<string, unknown> = {};
  const name = (v.name ?? "").trim();
  if (!name) errors.name = SAY.name;
  else if (name !== e.name) body.name = name;
  if (e.type === "login") {
    const site = siteOf(v.site ?? "");
    if (!site) errors.site = SAY.site;
    else if (site !== e.site) body.site = (v.site ?? "").trim();
    const username = (v.username ?? "").trim();
    if (username !== (e.username ?? "")) body.username = username || null;
    if (v.password) body.password = v.password;
  }
  if (e.type === "credential") {
    const hosts = hostList(v.hosts ?? "");
    if (!hosts.every(validHost)) errors.hosts = SAY.host;
    else if (hosts.join() !== e.hosts.join()) body.hosts = hosts;
    // the names go along with every value; the empty ones keep what's saved
    const values = Object.fromEntries(e.keys.map((k) => [k, (v[valueField(k)] ?? "").trim()]));
    if (Object.values(values).some(Boolean)) body.values = values;
  }
  if (e.type === "note" && v.body?.trim()) body.body = v.body;
  return checked(errors, body);
}

/** What a key's value is called in the form, so it can't be mixed up with the other fields. */
export const valueField = (key: string) => `value:${key}`;

export function setLoginCode(v: Record<string, string>): Checked {
  return checked(validTotp(v.totp ?? "") ? {} : { totp: SAY.totp }, { totp: (v.totp ?? "").trim() });
}

/** What to say when a save or load didn't work. The hub's own words when it answered, else the line. */
export function problem(err: unknown, verb: "save" | "load" | "change" | "delete"): string {
  const status = (err as { status?: number } | null)?.status;
  if (typeof status === "number" && status < 500) {
    const said = (err as Error).message;
    return said.charAt(0).toUpperCase() + said.slice(1) + (/[.!?]$/.test(said) ? "" : ".");
  }
  return typeof status === "number" ? `Couldn't ${verb} that. Try again.` : `Couldn't ${verb} that. Check your connection and try again.`;
}
