import { HIDDEN } from "./redact.ts";
import { holdsSecret } from "./connectors.ts";
import type { Hub } from "./hub.ts";

/**
 * Takes what's private out of text that is about to leave the workspace (an agent being shared):
 * saved keys and passwords, things shaped like them, email addresses, phone numbers, file paths,
 * network addresses, internal ids, and the names of the people and devices here. It counts what it
 * took, and `suspects` names what is left that a person should still read. A safety net, not a
 * proof: the person sees the whole package before sharing it.
 */

export interface Hidden {
  what: string;
  count: number;
}

type Rule = { what: string; re: RegExp; to: string | ((m: string, ...groups: string[]) => string); test?: (m: string) => boolean };

const KEY = "something shaped like a key or password";
const PATH_END = String.raw`[^\s"'\x60<>|,;()\[\]{}]*`;

const PATTERNS: Rule[] = [
  { what: KEY, re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, to: HIDDEN },
  { what: KEY, re: /\b(?:wr_(?:session|agent|node|vault)_|sk-|sk_live_|sk_test_|rk_live_|gh[pousr]_|github_pat_|xox[abprs]-|AIza|AKIA|hf_|glpat-|npm_)[A-Za-z0-9_-]{8,}/g, to: HIDDEN },
  { what: KEY, re: /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, to: HIDDEN },
  { what: KEY, re: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/g, to: (_m, kind) => `${kind} ${HIDDEN}` },
  // "password: hunter2", "- **API key** = abc123"
  {
    what: KEY,
    re: /((?:password|passwd|pwd|passcode|token|api[_ -]?key|secret|pin)(?:\*\*)?\s*[:=]\s*)(?!\[hidden\])(["']?)(?=[^\s"']*\d)[^\s"']{4,}\2/gi,
    to: (_m, lead) => `${lead}${HIDDEN}`,
  },
  // a sign-in written into an address
  { what: "a sign-in in a web address", re: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi, to: (_m, scheme) => scheme },
  { what: "an email address", re: /[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g, to: "[email]" },
  { what: "a file path", re: new RegExp(String.raw`\bfile:\/\/${PATH_END}`, "gi"), to: "[file path]" },
  // Windows: C:\Users\… and \\server\share
  { what: "a file path", re: new RegExp(String.raw`(?<![\w])(?:[A-Za-z]:\\|\\\\[\w.-]+\\)${PATH_END}`, "g"), to: "[file path]" },
  // Unix and ~: not the path part of a web address (a letter, digit, dot or slash comes before it there)
  { what: "a file path", re: new RegExp(String.raw`(?<![\w.:/-])(?:~|\$HOME)\/${PATH_END}`, "g"), to: "[file path]" },
  { what: "a file path", re: new RegExp(String.raw`(?<![\w.:/-])\/(?:Users|home|var|Volumes|private|tmp|etc|opt|mnt|media|root|srv|Library|Applications)\/${PATH_END}`, "g"), to: "[file path]" },
  { what: "an uploaded file", re: /\/api\/files\/[\w-]+/g, to: "[file]" },
  { what: "a private network address", re: /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}\b/g, to: "[address]" },
  { what: "a private network address", re: /\b[\w-]+(?:\.[\w-]+)*\.(?:ts\.net|local|lan|internal)\b/gi, to: "[address]" },
  { what: "a phone number", re: /(?<![\w+])(?:\+\d{1,3}[ .-]?(?:\(\d{1,4}\)[ .-]?)?\d{1,4}(?:[ .-]?\d{2,4}){1,4}|\(\d{3}\)[ .-]?\d{3}[ .-]?\d{4}|\d{3}-\d{3}-\d{4})(?!\w)/g, to: "[phone number]" },
  { what: "a card number", re: /(?<![\d-])\d(?:[ -]?\d){14,18}(?![\d-])/g, to: HIDDEN, test: (m) => holdsSecret(m) },
  { what: "an internal id", re: /\b(?:agt|agent|usr|user|ws|node|chn|ch|cmp|skill|rtn|msg|tsk|con|apr|file)_[A-Za-z0-9_-]{8,}/g, to: "[id]" },
];

/** Device names too ordinary to say anything about anyone. */
const PLAIN_DEVICE = new Set(["server", "home", "desktop", "laptop", "computer", "mac", "pc", "linux", "windows", "device", "node", "vm"]);

/** Parts of names that are also ordinary words: only removed as part of the full name. */
const PLAIN_WORDS = new Set(["the", "and", "van", "von", "der", "den", "del", "las", "los"]);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const word = (s: string, flags: string) => new RegExp(String.raw`(?<![\p{L}\p{N}])${escape(s)}(?![\p{L}\p{N}])`, flags);

/** Names of the people and devices in this workspace, longest first so a full name goes before its parts. */
function nameRules(hub: Hub, workspaceId: string): Rule[] {
  const full = new Set<string>();
  const parts = new Set<string>();
  for (const m of hub.store.members(workspaceId)) {
    const u = hub.store.user(m.id);
    for (const name of [u?.name, u?.preferredName]) {
      if (!name || name.trim().length < 3) continue;
      full.add(name.trim());
      for (const p of name.trim().split(/\s+/)) if (p.length >= 3 && !PLAIN_WORDS.has(p.toLowerCase())) parts.add(p);
    }
  }
  const byLength = (a: string, b: string) => b.length - a.length;
  const devices = hub.store.nodes(workspaceId).map((n) => n.name.trim()).filter((n) => n.length >= 3 && !PLAIN_DEVICE.has(n.toLowerCase()));
  const computers = hub.store.computers(workspaceId).map((c) => c.name.trim()).filter((n) => n.length >= 3 && !/^(the )?shared computer$/i.test(n) && !PLAIN_DEVICE.has(n.toLowerCase()));
  return [
    ...[...new Set([...devices, ...computers])].sort(byLength).map((n) => ({ what: "a device's name", re: word(n, "giu"), to: "[device]" })),
    ...[...full].sort(byLength).map((n) => ({ what: "a person's name", re: word(n, "giu"), to: "[name]" })),
    // one part of a name only as written, so "will" isn't taken for someone called Will
    ...[...parts].sort(byLength).map((n) => ({ what: "a person's name", re: word(n, "gu"), to: "[name]" })),
  ];
}

/** Every saved secret in the workspace, including the keys of its model connections. */
function knownSecrets(hub: Hub, workspaceId: string): string[] {
  const rows = hub.store.db.prepare("SELECT id FROM model_connections WHERE workspace_id = ?").all(workspaceId) as { id: string }[];
  const out: string[] = [];
  const strings = (v: unknown) => {
    if (typeof v === "string" && v.length >= 8) out.push(v);
    else if (v && typeof v === "object") Object.values(v).forEach(strings);
  };
  for (const r of rows) strings(hub.models.secret(r.id));
  return out.sort((a, b) => b.length - a.length);
}

export class Scrubber {
  private rules: Rule[];
  private secrets: string[];
  private redact: (text: string) => string;

  constructor(hub: Hub, workspaceId: string) {
    const redactor = hub.vaultItems.redactor(workspaceId);
    this.redact = (t) => redactor.redact(t);
    this.secrets = knownSecrets(hub, workspaceId);
    this.rules = [...PATTERNS, ...nameRules(hub, workspaceId)];
  }

  /** `text` with what's private replaced; what was replaced is added to `hidden`. */
  clean(text: string, hidden: Map<string, number> = new Map()): string {
    const count = (what: string, n = 1) => hidden.set(what, (hidden.get(what) ?? 0) + n);
    let out = this.redact(text);
    for (const s of this.secrets) out = out.split(s).join(HIDDEN);
    const known = out.split(HIDDEN).length - text.split(HIDDEN).length;
    if (known > 0) count("a saved key or password", known);
    for (const r of this.rules) {
      out = out.replace(r.re, (m: string, ...rest: unknown[]) => {
        if (r.test && !r.test(m)) return m;
        count(r.what);
        return typeof r.to === "string" ? r.to : r.to(m, ...(rest as string[]));
      });
    }
    return out;
  }
}

/** What in already cleaned text still looks like it could be private: said to the person, not removed. */
export function suspects(text: string): string[] {
  const out: string[] = [];
  if (holdsSecret(text)) out.push("has a line that reads like a password, key or card number");
  // a long run mixing upper case, lower case and digits is rarely a word
  if ((text.match(/[A-Za-z0-9_+=-]{24,}/g) ?? []).some((t) => /[a-z]/.test(t) && /[A-Z]/.test(t) && /\d/.test(t)) || /\b[a-f0-9]{32,}\b/i.test(text)) out.push("has a long random-looking string that could be a key");
  if (/\b(?:password|passcode|pin|api[_ -]?key|token|secret)\b(?:\s+\w+){0,2}\s+(?:is|:)\s*\S/i.test(text)) out.push("mentions a password or key and may include it");
  if (/(?<![\d.])\d{9,}(?![\d.])/.test(text)) out.push("has a long number (an account, phone or order number)");
  return out;
}

/** The hidden counts as report lines. */
export const hiddenList = (where: string, hidden: Map<string, number>) => [...hidden].map(([what, count]) => ({ where, what, count }));
