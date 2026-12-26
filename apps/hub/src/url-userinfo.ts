import { siteOf, type Approval } from "@bubble-ai/core";
import { hostOf } from "./redact.ts";

/**
 * A sign-in written into an address (https://user:password@example.com) is a credential, and the Vault
 * keeps addresses, names and sites in plain text that members, agents, previews and the audit log see.
 * These helpers find and remove that part so it never lands in plain-text metadata.
 *
 * They follow the WHATWG URL parser (`new URL`, which is what saving an address uses), not a tidy idea of
 * what an address looks like: for http, https, ws, wss and ftp any run of / or \ after the colon (even
 * none) starts the host, so `https:alice:pw@host`, `https:/alice:pw@host` and `https:\alice:pw@host` all
 * become `https://alice:pw@host/`. The userinfo runs to the last @ before / \ ? or #, spaces included,
 * and tabs and line breaks anywhere are dropped before parsing.
 */

/** Schemes the parser treats as special: no // needed before the host. */
const SPECIAL = new Set(["http", "https", "ws", "wss", "ftp"]);
const DELIM = new Set(["/", "\\", "?", "#"]);
const SCHEME_CHAR = /[a-z0-9+.-]/i;
const LETTER = /[a-z]/i;
/** A schemeless address that starts with `userinfo@` (user:pass@example.com/path); runs to the last @ before the path. */
const LEADING = /^[^/\\?#]*@/;

type Hit = {
  /** where the userinfo starts and where its @ is, as indexes into the original text */
  from: number;
  at: number;
};

/**
 * Every place in free text where an address carries a userinfo, and (`open`) the first address whose host
 * part runs to the end of the text without an @. Linear in the text's length, so a long name can't stall it.
 */
function scan(text: string): { hits: Hit[]; open: { from: number; colon: boolean } | null; trailing: number | null } {
  // the parser drops tabs and line breaks anywhere; scan a copy without them and map back
  const map: number[] = [];
  let s = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\t" || ch === "\n" || ch === "\r") continue;
    map.push(i);
    s += ch;
  }
  map.push(text.length);
  const n = s.length;
  // for each index: the last @ from there to the next delimiter (-1 if none), and whether that run has a colon
  const lastAt = new Int32Array(n + 1).fill(-1);
  const colonAhead = new Uint8Array(n + 1);
  let runAt = -1;
  let runColon = 0;
  let lastDelim = -1;
  for (let i = n - 1; i >= 0; i--) {
    const ch = s[i]!;
    if (DELIM.has(ch)) {
      runAt = -1;
      runColon = 0;
      if (lastDelim < 0) lastDelim = i;
      continue;
    }
    if (ch === "@" && runAt < 0) runAt = i;
    if (ch === ":") runColon = 1;
    lastAt[i] = runAt;
    colonAhead[i] = runColon;
  }
  const hits: Hit[] = [];
  let open: { from: number; colon: boolean } | null = null;
  // where the first address that runs to the end of the text (no / \ ? # after it) starts, past its scheme
  let trailing: number | null = null;
  let skipTo = 0;
  for (let c = s.indexOf(":"); c !== -1; c = s.indexOf(":", c + 1)) {
    if (c < skipTo) continue;
    // the letters right before the colon name a special scheme ("Site https:…", "(https:…")
    let tail = c;
    while (tail > 0 && LETTER.test(s[tail - 1]!)) tail--;
    const special = SPECIAL.has(s.slice(tail, c).toLowerCase());
    let from = c + 1;
    if (special) {
      while (from < n && (s[from] === "/" || s[from] === "\\")) from++;
    } else {
      if (s[from] !== "/" || s[from + 1] !== "/") continue;
      let start = c;
      while (start > 0 && SCHEME_CHAR.test(s[start - 1]!)) start--;
      if (!LETTER.test(s.slice(start, c))) continue;
      from += 2;
    }
    if (from >= n) continue;
    if (trailing === null && from > lastDelim) trailing = map[from]!;
    const at = lastAt[from]!;
    if (at > from) {
      hits.push({ from: map[from]!, at: map[at]! });
      skipTo = at + 1;
    } else if (at < 0 && from > lastDelim && !open) open = { from: map[from]!, colon: !!colonAhead[from] };
  }
  return { hits, open, trailing };
}

const tryUrl = (raw: string): URL | null => {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
};

const signedIn = (u: URL | null) => !!u && !!(u.username || u.password);

/**
 * Whether an address (with or without its scheme) carries a username or password before its host: read the
 * way saving it reads it (`new URL`), as a schemeless address (`https://` + it), and as text.
 */
export function hasUserinfo(raw: string | null | undefined): boolean {
  const t = (raw ?? "").trim();
  if (!t) return false;
  const u = tryUrl(t);
  if (signedIn(u)) return true;
  if (!u || !SPECIAL.has(u.protocol.slice(0, -1))) {
    if (signedIn(tryUrl(`https://${t}`))) return true;
  }
  return scan(t).hits.length > 0;
}

/** Whether free text (a name) has an address with a sign-in in it. */
export function hasEmbeddedCredentials(text: string | null | undefined): boolean {
  return !!text && scan(text).hits.length > 0;
}

/** Free text with every address's `user:password@` taken out (`https://alice:pw@host` → `https://host`). */
export function scrubCredentials<T extends string | null | undefined>(text: T): T {
  if (!text) return text;
  const { hits } = scan(text);
  if (!hits.length) return text;
  let out = "";
  let pos = 0;
  for (const h of hits) {
    out += text.slice(pos, h.from);
    pos = h.at + 1;
  }
  return (out + text.slice(pos)) as T;
}

/**
 * The address with any `user:password@` taken out; text that isn't an address is returned as it was. An
 * address the parser would rewrite (`https:/alice:pw@host`) comes back in its usual form, without the sign-in.
 * If a sign-in somehow still reads in the result, nothing of the address is kept ("").
 */
export function stripUserinfo<T extends string | null | undefined>(raw: T): T {
  if (!raw) return raw;
  const t = raw.trim();
  let out = t;
  const u = tryUrl(t);
  if (u && signedIn(u)) {
    u.username = "";
    u.password = "";
    out = u.href;
  } else if ((!u || !SPECIAL.has(u.protocol.slice(0, -1))) && signedIn(tryUrl(`https://${t}`))) {
    out = t.replace(LEADING, "");
  }
  out = scrubCredentials(out);
  if (hasUserinfo(out)) return "" as T;
  return (out === t ? raw : out) as T;
}

/** Longest a name gets: imports cut names to this many characters (JavaScript length, UTF-16 code units). */
export const MAX_NAME = 200;
/**
 * A name at least this long may be one an earlier import cut at MAX_NAME with nothing trimmed after, so even
 * an address that reads as `host:port` at its end may be `user:` and the first digits of a password. Shorter
 * names can be cut ones too (the cut may have ended in spaces that were trimmed away), so no length is ever
 * taken as proof that a name wasn't cut: this only narrows the one `host:port` case safeName shows.
 * Lengths are JavaScript's (UTF-16 code units), the unit the cut was made in.
 */
const MAYBE_CUT = MAX_NAME - 10;
/** What stands in for the part of a name that is hidden when it's shown. */
export const HIDDEN = "…";

/**
 * An address at the very end of a name with a host and a port and nothing else: a dotted host name or IP
 * address, `localhost` or `[IPv6]`, then up to five digits and at most one closing mark. The only tail
 * with a colon safeName shows, since a real address like this is common in names ("Router http://192.168.1.1:8080").
 */
const HOST_PORT = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)+|localhost|\[[0-9a-f:.]+\]):\d{1,5}[).,;!\]]?$/i;

/**
 * Whether the end of an address whose host runs to the end of a name, read as `user:secret`, looks like a
 * sign-in rather than a host and port or more of the name, for the startup clean-up: only when nothing else
 * fits (a non-empty user with no space in it, a non-empty secret that isn't a port).
 */
function signInShaped(tail: string): boolean {
  const c = tail.indexOf(":");
  if (c < 0) return false;
  const user = tail.slice(0, c);
  const rest = tail.slice(c + 1);
  // words before the colon (`example.com - note: …`) or an IPv6 host (`[::1]:8080`): not a sign-in
  if (/\s/.test(user) || user.startsWith("[")) return false;
  // a port: up to five digits not run into more letters or digits (`:443`, `:443.`, `:8080),`), or nothing yet
  const port = /^(?:\d{1,5}(?![\p{L}\p{N}_])|(?=\s)|$)/u.test(rest);
  return !!user && !!rest && !port;
}

/**
 * Where the address that runs to the end of a name (no / \\ ? or # after it) starts, past its scheme, when what
 * follows could be part of a password: it has a colon and an @ (an import may have cut it short, so even what
 * reads as the host after its @ may be the rest of the password: `https://alice:p@SECRET…`), a colon and isn't a
 * plain host and port, or an @ that isn't a username-only sign-in (which scrubbing takes out, leaving the
 * host). Null when there's no such address or its end can only be a host. Whatever the name's length.
 */
function ambiguousTail(name: string): number | null {
  const { hits, trailing } = scan(name);
  if (trailing === null) return null;
  const tail = name.slice(trailing).replace(/[\t\n\r]/g, "");
  // a password only starts after a colon: a sign-in with none is only a username, and taking it out leaves the
  // host (`https://git@github.com`); any other @ is hidden
  if (!tail.includes(":")) return tail.includes("@") && !hits.some((h) => h.from >= trailing) ? trailing : null;
  if (tail.includes("@")) return trailing;
  if (name.length < MAYBE_CUT && HOST_PORT.test(tail)) return null;
  return trailing;
}

/**
 * A saved name as it may be shown to anyone: members, agents, the audit log, links, search and approval
 * cards. Any complete sign-in is taken out (scrubCredentials), and when the address at the very end of the
 * name could still hold part of one (ambiguousTail), everything after its scheme is hidden, whatever the
 * name's length. An address with only a host (`https://example.com`, `… https://example.com is the site`)
 * shows, as does a plain `host:port` in a name that can't have been cut at MAX_NAME without trimming.
 * Only for showing: what's saved isn't changed.
 */
export function safeName<T extends string | null | undefined>(name: T): T {
  if (!name) return name;
  // what's left after hiding can, in odd text, end in another such address: shown again it must read the same
  let out: string = name;
  for (let i = 0; i < 8; i++) {
    const at = ambiguousTail(out);
    const next = at !== null ? scrubCredentials(out.slice(0, at)) + HIDDEN : scrubCredentials(out);
    if (next === out) break;
    out = next;
  }
  return out as T;
}

/**
 * A saved name with every sign-in taken out, for the startup clean-up and edits that keep the name. Any
 * complete sign-in is scrubbed. When the address at the end of the name held one, the name is cut back to
 * that address's scheme: what followed its @ can't be told apart from the rest of a password an import cut
 * short, and scrubbing only `user:password@` would leave that fragment reading as a host that safeName shows.
 * A name long enough to be one an import cut (MAYBE_CUT) is also cut back when its end reads only as
 * `user:secret`. Anything else that could be a real name (`… https://example.com:443`, `NAS http://nas:5000`)
 * is kept as it is; safeName hides it when it's shown.
 */
export function cleanSavedName<T extends string | null | undefined>(name: T): T {
  if (!name) return name;
  const { hits, trailing } = scan(name);
  if (trailing !== null) {
    // held one with a password (a colon in it): `https://git@github.com` has only a username, and loses just that
    const held = hits.some((h) => h.from >= trailing) && name.slice(trailing).includes(":");
    if (held || (name.length >= MAYBE_CUT && signInShaped(name.slice(trailing)))) return scrubCredentials(name.slice(0, trailing)) as T;
  }
  return scrubCredentials(name);
}

// --- saved site, address and hosts -------------------------------------------------------------

/** A saved login site with any sign-in taken out: the bare site (as saving one now makes it), or null. */
export function cleanSite(site: string | null | undefined): string | null {
  if (!site) return site ?? null;
  return hasUserinfo(site) ? siteOf(stripUserinfo(site) || "") : site;
}

/** A saved address with any sign-in taken out, or null when nothing of it is left. */
export function cleanUrl(url: string | null | undefined): string | null {
  if (!url) return url ?? null;
  return hasUserinfo(url) ? stripUserinfo(url) || null : url;
}

/**
 * A saved hosts list (JSON) with any sign-in taken out of it: each such host becomes its bare host name.
 * Unreadable JSON is kept unless it could hold a sign-in, and is then dropped ("[]").
 */
export function cleanHostsJson(json: string | null | undefined): string {
  let list: unknown;
  try {
    list = JSON.parse(json ?? "[]");
  } catch {
    list = undefined;
  }
  if (!Array.isArray(list)) return json?.includes("@") ? "[]" : (json ?? "[]");
  if (!list.some((h) => typeof h !== "string" || hasUserinfo(h))) return json ?? "[]";
  return JSON.stringify(list.filter((h): h is string => typeof h === "string").map((h) => (hasUserinfo(h) ? (hostOf(stripUserinfo(h) || "") ?? "") : h)).filter(Boolean));
}

// --- approval cards ------------------------------------------------------------------------------

/**
 * A login approval (a Vault item or a password manager login) as it may be shown or told to anyone. The
 * card keeps a copy of the item's name and site from when it was asked, which an earlier build saved as
 * they were: its title is shown as safeName shows names, its site as cleanSite cleans one, the name inside
 * its summary is swapped for the shown one (or the summary is shown as a name when it isn't in there), and
 * a "sign in to <site>" reason gets the clean site. Other approvals are returned as they are.
 */
export function safeApproval(a: Approval): Approval {
  if (!a.login) return a;
  const raw = typeof a.login.title === "string" ? a.login.title : "";
  const title = typeof a.login.title === "string" ? safeName(raw) : a.login.title;
  const site = a.login.site ? (cleanSite(a.login.site) ?? "") : a.login.site;
  // the name swapped for the shown one when the rest of the summary has nothing to hide; else all of it as a name
  const rest = raw ? a.summary.split(raw).join(" ") : a.summary;
  const summary = raw && a.summary.includes(raw) && safeName(rest) === rest ? a.summary.split(raw).join(title) : safeName(a.summary);
  const reason = /^sign in to (.*)$/s.exec(a.details ?? "");
  const details = reason ? `sign in to ${cleanSite(reason[1]) ?? HIDDEN}` : a.details;
  if (title === raw && site === a.login.site && summary === a.summary && details === a.details) return a;
  return { ...a, summary, details, login: { ...a.login, title, site } };
}
