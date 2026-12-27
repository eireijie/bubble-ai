import { scrubCredentials, stripUserinfo } from "./url-userinfo.ts";

/**
 * CSV for the Vault, pure functions: a careful RFC 4180 reader, a guess at which password manager made
 * a file, the mapping from rows to importable items, and the writer for Bubble's own CSV export.
 */

export class CsvError extends Error {
  constructor(message: string, public line?: number) {
    super(message);
  }
}

export const MAX_CSV_ROWS = 10_000;

export type CsvFormat = "bubble-csv" | "chrome" | "1password" | "bitwarden" | "apple" | "firefox" | "generic";

export interface CsvColumns {
  name?: number;
  url?: number;
  username?: number;
  password?: number;
  notes?: number;
  totp?: number;
  type?: number;
  tags?: number;
}

export interface ImportItem {
  type: "login" | "note" | "credential";
  name: string;
  url?: string;
  site?: string;
  username?: string;
  password?: string;
  notes?: string;
  totp?: string;
  tags?: string[];
  body?: string;
  values?: Record<string, string>;
  hosts?: string[];
}

export interface ParsedCsv {
  rows: string[][];
  /** the row number a spreadsheet would show for each row (the first line is 1; blank lines count) */
  numbers: number[];
}

/** Read CSV text into rows (header included), remembering where each row sat. Blank lines are skipped. */
export function parseCsvDetailed(input: string): ParsedCsv {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  const numbers: number[] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false; // inside quotes
  let wasQuoted = false; // the current field started with a quote
  let any = false; // the current record has any content
  let record = 1; // spreadsheet row of the current record
  let line = 1; // physical line (for errors)
  let quoteLine = 1;
  const endField = () => {
    row.push(field);
    field = "";
    wasQuoted = false;
  };
  const endRecord = () => {
    if (any || row.length) {
      endField();
      if (row.length === 1 && row[0] === "" && !any) {
        // blank line
      } else {
        rows.push(row);
        numbers.push(record);
      }
    }
    row = [];
    any = false;
    record++;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else {
        if (ch === "\n" || (ch === "\r" && text[i + 1] !== "\n")) line++;
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === "" && !wasQuoted) {
      quoted = true;
      wasQuoted = true;
      any = true;
      quoteLine = line;
    } else if (ch === ",") {
      any = true;
      endField();
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRecord();
      line++;
    } else {
      field += ch;
      any = true;
    }
  }
  if (quoted) throw new CsvError(`A quoted value starting on line ${quoteLine} never closes (a closing " is missing).`, quoteLine);
  endRecord();
  return { rows, numbers };
}

/** Read CSV text into rows. */
export function parseCsv(text: string): string[][] {
  return parseCsvDetailed(text).rows;
}

const ALIASES: Record<keyof CsvColumns, string[]> = {
  name: ["name", "title"],
  url: ["url", "website", "login_uri", "uri", "web site", "site"],
  username: ["username", "login_username", "login", "email", "user", "user name"],
  password: ["password", "login_password"],
  notes: ["notes", "note", "extra", "comments"],
  totp: ["totp", "otpauth", "login_totp", "one-time password"],
  type: ["type"],
  tags: ["tags", "folder", "grouping"],
};

export function detectCsvFormat(headers: string[]): { format: CsvFormat; columns: CsvColumns } | null {
  const h = headers.map((x) => x.replace(/^\uFEFF/, "").trim().toLowerCase());
  const has = (n: string) => h.includes(n);
  const columns: CsvColumns = {};
  for (const key of Object.keys(ALIASES) as (keyof CsvColumns)[]) {
    for (const a of ALIASES[key]) {
      const at = h.indexOf(a);
      if (at >= 0) {
        columns[key] = at;
        break;
      }
    }
  }
  if (columns.password === undefined) return null;
  let format: CsvFormat = "generic";
  if (h.join(",") === BUBBLE_HEADER) format = "bubble-csv";
  else if (has("login_uri") || has("login_password")) format = "bitwarden";
  else if (has("favorite") || has("archived") || (has("otpauth") && has("title") && has("url") && has("tags"))) format = "1password";
  else if (has("title") && has("url") && has("username") && has("password") && has("notes") && has("otpauth")) format = "apple";
  else if (has("url") && has("username") && has("password") && has("httprealm")) format = "firefox";
  else if (has("name") && has("url") && has("username") && has("password") && h.length <= 6) format = "chrome";
  return { format, columns };
}

/** The header of Bubble's own CSV export, which alone gets its formula guard taken off on the way back in. */
const BUBBLE_HEADER = "name,url,username,password,notes,totp";

/**
 * Formula guard, reversible: Bubble's export puts a ' before a value a spreadsheet would run as a formula
 * (=, +, -, @, tab, return) and before one that already starts with ', so taking exactly one ' off on
 * import gives back the value as saved ('=secret → ''=secret → '=secret). Other managers' files are read
 * as they are: their values aren't guarded by this rule, so nothing is taken off.
 */
const GUARDED = /^[=+\-@\t\r']/;
const unguard = (s: string) => (s.startsWith("'") && GUARDED.test(s.slice(1)) ? s.slice(1) : s);

/** The part of an address a name can use: its host, never the user:password@ before it. */
const hostnameOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

function hostLike(s: string): boolean {
  return /^[^\s/@:]+\.[^\s/@:]+(:\d+)?(\/\S*)?$/.test(s) || /^localhost(:\d+)?(\/\S*)?$/i.test(s);
}

/** Turn data rows (header excluded) into items; rows that can't be imported are listed with why. */
export function csvToItems(
  rows: string[][],
  mapping: { columns: CsvColumns; format?: CsvFormat },
  numbers?: number[],
): { items: ImportItem[]; invalid: { row: number; reason: string }[] } {
  if (rows.length > MAX_CSV_ROWS) throw new CsvError(`That file has more than ${MAX_CSV_ROWS.toLocaleString("en-US")} rows; split it into smaller files.`);
  const c = mapping.columns;
  const read = mapping.format === "bubble-csv" ? unguard : (v: string) => v;
  const items: ImportItem[] = [];
  const invalid: { row: number; reason: string }[] = [];
  rows.forEach((cells, i) => {
    const row = numbers?.[i] ?? i + 2;
    const get = (k: keyof CsvColumns) => (c[k] === undefined ? "" : read(cells[c[k]!] ?? "").trim());
    const raw = (k: keyof CsvColumns) => (c[k] === undefined ? "" : read(cells[c[k]!] ?? ""));
    const type = get("type").toLowerCase();
    const notes = raw("notes");
    // a name, site or address is plain text people and agents see: a sign-in written into one is dropped
    let name = scrubCredentials(get("name"));
    if (type && type !== "login" && type !== "note" && type !== "securenote") {
      invalid.push({ row, reason: `${type} items can't be imported (only logins and notes).` });
      return;
    }
    if (type === "note" || type === "securenote") {
      if (!notes.trim()) invalid.push({ row, reason: "this note is empty" });
      else if (notes.length > 20_000) invalid.push({ row, reason: "this note is too long" });
      else items.push({ type: "note", name: (name || "Imported note").slice(0, 200), body: notes, ...tagsOf(get("tags")) });
      return;
    }
    const password = raw("password");
    const addr = stripUserinfo(get("url"));
    const username = get("username");
    if (!password) {
      invalid.push({ row, reason: "no password in this row" });
      return;
    }
    if (password.length > 20_000) {
      invalid.push({ row, reason: "the password is too long" });
      return;
    }
    const item: ImportItem = { type: "login", name: "", password };
    let extra = "";
    if (addr) {
      if (/^https?:\/\//i.test(addr)) item.url = addr;
      else if (hostLike(addr)) item.site = addr;
      else extra = `Original address: ${addr}`;
    }
    if (username) item.username = username;
    const n = [notes.trim() ? notes : "", extra].filter(Boolean).join("\n");
    if (n) item.notes = n;
    const totp = get("totp");
    if (totp) item.totp = totp;
    Object.assign(item, tagsOf(get("tags")));
    // scrubbed again whole before the cut: the fallback is plain text too, and a cut could hide an @host
    name = name || item.site || (item.url ? hostnameOf(item.url) : "") || username || "Imported login";
    item.name = scrubCredentials(name).slice(0, 200);
    items.push(item);
  });
  return { items, invalid };
}

function tagsOf(s: string): { tags?: string[] } {
  const tags = s.split(/[;,]/).map((t) => t.trim().slice(0, 40)).filter(Boolean);
  return tags.length ? { tags } : {};
}

const cell = (v: string | undefined | null) => {
  let s = v ?? "";
  if (GUARDED.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Bubble's own CSV: logins only, with a guard so a spreadsheet can't run a cell as a formula. */
export function itemsToCsv(logins: { name: string; url?: string | null; site?: string | null; username?: string | null; password?: string | null; notes?: string | null; totp?: string | null }[]): string {
  const lines = ["name,url,username,password,notes,totp"];
  for (const l of logins) lines.push([l.name, l.url || l.site, l.username, l.password, l.notes, l.totp].map(cell).join(","));
  return lines.join("\r\n") + "\r\n";
}
