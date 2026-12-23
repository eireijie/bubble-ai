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
function scan(text: string): { hits: Hit[]; open: { from: number; colon: boolean } | null } {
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
    const at = lastAt[from]!;
    if (at > from) {
      hits.push({ from: map[from]!, at: map[at]! });
      skipTo = at + 1;
    } else if (at < 0 && from > lastDelim && !open) open = { from: map[from]!, colon: !!colonAhead[from] };
  }
  return { hits, open };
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

/**
 * A name an earlier import cut at `max` characters before taking its sign-in out can end in
 * `https://user:secret…` with the `@host` cut off, which no longer reads as a sign-in. Only a name exactly
 * `max` long whose last address runs to the end with a colon after the scheme (user:password, not a plain
 * host) is read that way; that address is cut back to its scheme. Anything else is returned as it was.
 */
export function scrubCutName<T extends string | null | undefined>(name: T, max = 200): T {
  if (!name || name.length !== max) return name;
  const { open } = scan(name);
  if (!open?.colon) return name;
  return name.slice(0, open.from) as T;
}
