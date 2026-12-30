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

/** Endings of the files people and programs keep. After one, a path without quotes is over. */
const ENDINGS =
  "pdf|docx?|dotx|odt|rtf|txt|md|pages|tex|xlsx?|xlsm|csv|tsv|ods|numbers|pptx?|odp|key|epub|ics|vcf|eml|msg|mbox|qbw|qbo|qfx|ofx|kdbx|pem|p12|pfx|crt|cer" +
  "|png|jpe?g|gif|heic|webp|svg|bmp|tiff?|psd|sketch|fig|indd|dwg|stl|mp3|mp4|m4a|m4v|mov|wav|aac|flac|avi|mkv|webm" +
  "|zip|gz|tgz|tar|rar|7z|dmg|pkg|iso|msi|exe|dll|app|apk|ipa|bak|old|tmp|part|lnk|url" +
  "|json|jsonl|ya?ml|toml|xml|html?|css|[cm]?jsx?|[cm]?tsx?|py|ipynb|rb|go|rs|java|swift|php|sh|zsh|bat|cmd|ps1|sql|sqlite3?|db|log|env|ini|conf|cfg|plist|lock";
const ENDING = String.raw`\.(?:${ENDINGS}|${ENDINGS.toUpperCase()})(?![\p{L}\p{N}_])`;

/**
 * Where a path starts: file://, C:\ or C:/, \\server\, ~/ and the folders at the top of a disk. A slash after a
 * letter, digit, dot or another slash is part of a web address or of a longer path.
 */
const PATH_START = String.raw`(?:\b[Ff]ile:\/\/|(?<!\w)(?:[A-Za-z]:(?:\\|\/(?!\/))|\\\\[\w.$-]+\\)|(?<![\w.\/-])(?:~|\$HOME|\/(?:Users|home|var|Volumes|private|tmp|etc|opt|mnt|media|root|srv|Library|Applications))\/)`;
/** Without quotes: what belongs to it up to the next space (one written "\ " doesn't end it, nor does the ' in Olive's). */
const PATH_REST = String.raw`(?:\\[ ()]|[^\s"'’“”\x60<>|,;()\[\]{}]|['’](?=\p{L}))*`;
/** Words that only look like folders. */
const SLASH_WORDS = String.raw`(?<![\p{L}\p{N}])(?:[Aa]nd\/or|[Yy]es\/no|[Oo]n\/off|[Tt]rue\/false|he\/she|[Nn]\/[Aa]|w\/o|I\/O|TCP\/IP|CI\/CD|\d+(?:\/\d+)+|[Nn]ode\.js)(?![\p{L}\p{N}\/\\]|\.\p{L})`;
/** What a path doesn't run on into: another one, a web address, Bubble AI's own code, a setting, a comma, the end of a sentence. */
const PATH_STOP = String.raw`${PATH_START}|:\/\/|bubble-ai\/|=|(?<=[:!?,]|\p{L}{4}\.)\s|(?<=\.)\s+(?=\p{Lu})|(?<=\s)[\\/]|${SLASH_WORDS}`;
/** What a computer says about a file: "ls: /Users/…: No such file or directory", or the other way round. */
const FILE_ERROR = String.raw`: (?:No such|Permission denied|Operation not|Is a dir|Not a dir|File exists|Directory not)`;
/** On over spaces to the next slash, file ending or error on the same line (no name is longer than 255). */
const PATH_ON = String.raw`(?<!\.(?:${ENDINGS}|${ENDINGS.toUpperCase()})(?::\d+)*[.:!?]?)(?:(?!${PATH_STOP})(?:\([^()\n]{0,80}\)|\[[^\[\]\n]{0,80}\]|[^\n"'’“”\x60<>|;()\[\]{}]|['’](?=\p{L}))){1,255}?(?:(?<=\S)[\\/]|${ENDING}|(?=${FILE_ERROR}))`;
/** A path: right after a quote or bracket it goes on to the closing one, whatever is in it; after an error about a file, to the end of the line. */
const PATH = new RegExp(
  [
    String.raw`(?<=")${PATH_START}[^"\n]*`,
    String.raw`(?<=\x60)${PATH_START}[^\x60\n]*`,
    String.raw`(?<=“)${PATH_START}[^”\n]*`,
    String.raw`(?<=['‘])${PATH_START}(?:[^'’\n]|['’](?=\p{L}))*`,
    String.raw`(?<=\()${PATH_START}(?:[^()\n]|\([^()\n]*\))*(?=\))`,
    String.raw`(?<=(?:such file or directory|ermission denied|not permitted|ile exists): )${PATH_START}[^\n"'“”\x60]*`,
    String.raw`${PATH_START}${PATH_REST}(?:${PATH_ON}${PATH_REST})*`,
  ].join("|"),
  "gu",
);
/** The home folder in a path. Only Windows has spaces in its name. */
const HOME = /(?:\\[Uu]sers\\+|:\/[Uu]sers\/)([^\\/:\n]{1,40})(?=[\\/])|[\\/](?:Users|users|home)[\\/]+([^\\/:\s,;]{1,64})/g;

const PATTERNS: Rule[] = [
  { what: KEY, re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, to: HIDDEN },
  { what: KEY, re: /\b(?:wr_(?:session|agent|node|vault)_|sk-|sk_live_|sk_test_|rk_live_|gh[pousr]_|github_pat_|xox[abprs]-|AIza|AKIA|hf_|glpat-|npm_)[A-Za-z0-9_-]{8,}/g, to: HIDDEN },
  { what: KEY, re: /\beyJ[\w-]{1,2000}\.[\w-]+\.[\w-]+/g, to: HIDDEN },
  { what: KEY, re: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/g, to: (_m, kind) => `${kind} ${HIDDEN}` },
  // before the settings: PWD=/Users/… is a folder with spaces in it, not a password
  { what: "a file path", re: PATH, to: "[file path]" },
  // written as a setting (DB_PASSWORD=correcthorse, "token": "abc"), the value goes whatever it looks like
  {
    what: KEY,
    re: /((?:pass(?:word|wd|code|phrase)|pwd|token|secret|credentials?|(?:api|access|private|auth|encryption|signing)[_-]?key|(?<![a-z])pin)(?:[_-]?(?:access|key|base|hash|value|\d{1,2})){0,3}(?:=|\\?["']\s*:\s*(?=\\?["'])))(?!\\?["']?\[(?:hidden|file path)\])(?:\\?"[^"\n]+"?|\\?'[^'\n]+'?|[^\s"'\x60]+)/gi,
    to: (_m, lead) => `${lead}${HIDDEN}`,
  },
  // "password: hunter2", "- **API key** = abc123"
  {
    what: KEY,
    re: /((?:password|passwd|pwd|passcode|token|api[_ -]?key|secret|pin)(?:\*\*)?\s*[:=]\s*)(?!\[hidden\])(["']?)(?=[^\s"']{0,255}\d)[^\s"']{4,}\2/gi,
    to: (_m, lead) => `${lead}${HIDDEN}`,
  },
  // a sign-in written into an address
  { what: "a sign-in in a web address", re: /\b([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/@"']+@/gi, to: (_m, scheme) => scheme },
  { what: "an email address", re: /[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,}/g, to: "[email]" },
  { what: "an uploaded file", re: /\/api\/files\/[\w-]+/g, to: "[file]" },
  { what: "a private network address", re: /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}\b/g, to: "[address]" },
  { what: "a private network address", re: /\b[\w-]{1,63}(?:\.[\w-]{1,63}){0,9}\.(?:ts\.net|local|lan|internal)\b/gi, to: "[address]" },
  { what: "a phone number", re: /(?<![\w+])(?:\+\d{1,3}[ .-]?(?:\(\d{1,4}\)[ .-]?)?\d{1,4}(?:[ .-]?\d{2,4}){1,4}|\(\d{3}\)[ .-]?\d{3}[ .-]?\d{4}|\d{3}-\d{3}-\d{4})(?!\w)/g, to: "[phone number]" },
  { what: "a card number", re: /(?<![\d-])\d(?:[ -]?\d){14,18}(?![\d-])/g, to: HIDDEN, test: (m) => holdsSecret(m) },
  { what: "an internal id", re: /\b(?:agt|agent|usr|user|ws|node|chn|ch|cmp|skill|rtn|msg|tsk|con|apr|file)_[A-Za-z0-9_-]{8,}/g, to: "[id]" },
];

/** Device names too ordinary to say anything about anyone. */
const PLAIN_DEVICE = new Set(["server", "home", "desktop", "laptop", "computer", "mac", "pc", "linux", "windows", "device", "node", "vm"]);

/** Parts of names that are also ordinary words: only removed as part of the full name. */
const PLAIN_WORDS = new Set(["the", "and", "van", "von", "der", "den", "del", "las", "los"]);

/** Home folders named after nobody, or with a name that's also an ordinary word: only removed in the path itself. */
const PLAIN_HOME = new Set(
  "shared public default user users guest admin administrator owner root home node npm git docker runner ubuntu debian ec2-user azureuser linuxbrew vscode bubble wisp agent agents claude codex hermes app apps server service desktop laptop computer mac macbook windows linux dev developer test tester demo build work office media data file path name email device hidden address will mark bill max may art rob grant grace hope joy faith dawn june april august rose ruby jack frank pat chase drew chance".split(" "),
);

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
  /** the names of the home folders seen in paths so far */
  private homes = new Map<string, Rule>();

  constructor(hub: Hub, workspaceId: string) {
    const redactor = hub.vaultItems.redactor(workspaceId);
    this.redact = (t) => redactor.redact(t);
    this.secrets = knownSecrets(hub, workspaceId);
    this.rules = [...PATTERNS, ...nameRules(hub, workspaceId)];
  }

  /** Remember the home folders in the paths of `text`: from now on their names are taken out where they stand alone too. */
  notice(text: string): void {
    const add = (name: string, flags: string) => {
      // each one is another look through the text; nobody has 50
      if (name.length >= 3 && this.homes.size < 50 && !PLAIN_HOME.has(name.toLowerCase()) && !this.homes.has(name)) this.homes.set(name, { what: "a person's name", re: word(name, flags), to: "[name]" });
    };
    for (const [path] of text.matchAll(PATH)) {
      for (const [, spaced, plain] of path.matchAll(HOME)) {
        const name = (spaced ?? plain).trim().replace(/[.!?]+$/, "");
        add(name, "giu");
        for (const p of name.split(/\s+/)) if (!PLAIN_WORDS.has(p.toLowerCase())) add(p, "gu");
      }
    }
  }

  /** `text` with what's private replaced; what was replaced is added to `hidden`. */
  clean(text: string, hidden: Map<string, number> = new Map()): string {
    const count = (what: string, n = 1) => hidden.set(what, (hidden.get(what) ?? 0) + n);
    this.notice(text);
    let out = this.redact(text);
    for (const s of this.secrets) out = out.split(s).join(HIDDEN);
    const known = out.split(HIDDEN).length - text.split(HIDDEN).length;
    if (known > 0) count("a saved key or password", known);
    for (const r of [...this.rules, ...this.homes.values()]) {
      out = out.replace(r.re, (m: string, ...rest: unknown[]) => {
        if (r.test && !r.test(m)) return m;
        count(r.what);
        return typeof r.to === "string" ? r.to : r.to(m, ...(rest as string[]));
      });
    }
    return out;
  }
}

/** What's fine to name: web addresses, and where in Bubble AI's or Node's own code something broke. */
const FINE_PATHS = /\b(?:(?:https?:\/\/|bubble-ai\/|node:)[^\s"'<>]*|[Nn]ode\.js\b)/g;
/** A path that's still there, whole or in part: its start, a home folder, a file in a folder, \Documents\, or what follows a path that was cut. */
const PATH_LEFT = new RegExp(
  [PATH_START, String.raw`[\\/](?:Users|home)[\\/]\w`, String.raw`[\\/][^\\/\s"'<>]{1,255}${ENDING}`, String.raw`\\[A-Z][\p{L}\p{N} _.-]{2,60}\\`, String.raw`\[file path\],? [^\n:;"()]{0,100}?${ENDING}`].join("|"),
  "u",
);

/** What in already cleaned text still looks like it could be private: said to the person, not removed. */
export function suspects(text: string): string[] {
  const out: string[] = [];
  if (PATH_LEFT.test(text.replace(FINE_PATHS, ""))) out.push("has what looks like the name of a file or folder");
  // without its empty lines: thousands of them take holdsSecret seconds
  if (holdsSecret(text.split("\n").filter((l) => /[^\s>*-]/.test(l)).join("\n"))) out.push("has a line that reads like a password, key or card number");
  // a long run mixing upper case, lower case and digits is rarely a word
  if ((text.match(/[A-Za-z0-9_+=-]{24,}/g) ?? []).some((t) => /[a-z]/.test(t) && /[A-Z]/.test(t) && /\d/.test(t)) || /\b[a-f0-9]{32,}\b/i.test(text)) out.push("has a long random-looking string that could be a key");
  if (/\b(?:password|passcode|pin|api[_ -]?key|token|secret)\b(?:\s+\w+){0,2}\s+(?:is|:)\s*\S/i.test(text)) out.push("mentions a password or key and may include it");
  if (/(?<![\d.])\d{9,}(?![\d.])/.test(text)) out.push("has a long number (an account, phone or order number)");
  return out;
}

/** The hidden counts as report lines. */
export const hiddenList = (where: string, hidden: Map<string, number>) => [...hidden].map(([what, count]) => ({ where, what, count }));
