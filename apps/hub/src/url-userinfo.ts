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
 * A name at least this long may be one an earlier import cut at MAX_NAME before taking its sign-in out, so
 * it can end in `https://user:secret…` with the `@host` cut off. The margin covers a cut that ended in
 * spaces later trimmed away. Lengths are JavaScript's (UTF-16 code units), the unit the cut was made in;
 * SQLite's length() counts code points and reads a name with emoji in it as shorter.
 */
const MAYBE_CUT = MAX_NAME - 10;
/** What stands in for the part of a name that is hidden when it's shown. */
export const HIDDEN = "…";

/**
 * Whether the end of an address whose host runs to the end of a name, read as `user:secret`, looks like a
 * sign-in rather than a host and port or more of the name. `strict` (rewriting what's saved) only says yes
 * when nothing else fits: a non-empty user, a non-empty secret that isn't a port. Otherwise (showing it) a
 * number after a host with no dot in it (`alice:1234`) counts too.
 */
function signInShaped(tail: string, strict: boolean): boolean {
  const c = tail.indexOf(":");
  if (c < 0) return false;
  const user = tail.slice(0, c);
  const rest = tail.slice(c + 1);
  // words before the colon (`example.com - note: …`) or an IPv6 host (`[::1]:8080`): not a sign-in
  if (/\s/.test(user) || user.startsWith("[")) return false;
  // a port: up to five digits not run into more letters or digits (`:443`, `:443.`, `:8080),`), or nothing yet
  const port = /^(?:\d{1,5}(?![\p{L}\p{N}_])|(?=\s)|$)/u.test(rest);
  if (strict) return !!user && !!rest && !port;
  return !(port && (user.includes(".") || /^localhost$/i.test(user)));
}

/**
 * A saved name as it may be shown to anyone: members, agents, the audit log, links and search. Any sign-in
 * is taken out (scrubCredentials). A name long enough to be one an import cut (MAYBE_CUT) loses everything
 * after the scheme of an address running to its end, since the cut may have kept part of a password even
 * when what's left reads as a host or a port (`https://alice:p@ss…` reads as host `ss…`). A shorter name
 * loses that part only when it's shaped like a sign-in. Only for showing: what's saved isn't changed.
 */
export function safeName<T extends string | null | undefined>(name: T): T {
  if (!name) return name;
  if (name.length >= MAYBE_CUT) {
    const { trailing } = scan(name);
    if (trailing !== null) return (scrubCredentials(name.slice(0, trailing)) + HIDDEN) as T;
    return scrubCredentials(name);
  }
  const s = scrubCredentials(name);
  const { open } = scan(s);
  if (open?.colon && signInShaped(s.slice(open.from), false)) return (s.slice(0, open.from) + HIDDEN) as T;
  return s as T;
}

/**
 * A saved name with what can only be a sign-in taken out, for the startup clean-up. Any complete sign-in is
 * scrubbed. A name long enough to be one an import cut (MAYBE_CUT) is also cut back to the scheme of an
 * address running to its end when that address held a sign-in (what's after it may be part of the password)
 * or ends in `user:secret` with a secret that isn't a port. Anything that could be a real name
 * (`… https://example.com:443`) is kept as it is; safeName hides it when it's shown.
 */
export function cleanSavedName<T extends string | null | undefined>(name: T): T {
  if (!name) return name;
  if (name.length >= MAYBE_CUT) {
    const { hits, trailing } = scan(name);
    if (trailing !== null) {
      const held = hits.some((h) => h.from >= trailing);
      if (held || signInShaped(name.slice(trailing), true)) return scrubCredentials(name.slice(0, trailing)) as T;
    }
  }
  return scrubCredentials(name);
}
