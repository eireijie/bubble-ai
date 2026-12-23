/**
 * A sign-in written into an address (https://user:password@example.com) is a credential, and the Vault
 * keeps addresses, names and sites in plain text that members, agents, previews and the audit log see.
 * These helpers find and remove that part so it never lands in plain-text metadata.
 */

/** `scheme://userinfo@` anywhere in text. Like the WHATWG parser, the userinfo runs to the last @ before the host ends. */
const IN_TEXT = /([a-z][a-z0-9+.-]*:\/\/)[^\s/\\?#]*@/gi;
/** A schemeless address that starts with `userinfo@` (user:pass@example.com/path). */
const LEADING = /^[^\s/\\?#@]*(?:@[^\s/\\?#@]*)*@(?=[^\s@])/;

const parse = (raw: string): URL | null => {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
};

/** Whether an address (with or without its scheme) carries a username or password before its host. */
export function hasUserinfo(raw: string | null | undefined): boolean {
  const t = (raw ?? "").trim();
  if (!t) return false;
  const u = parse(t);
  if (u && (u.username || u.password)) return true;
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? new RegExp(IN_TEXT.source, "i").test(t) : LEADING.test(t);
}

/** Whether free text (a name) has an address with a sign-in in it. */
export function hasEmbeddedCredentials(text: string | null | undefined): boolean {
  return !!text && new RegExp(IN_TEXT.source, "i").test(text);
}

/** The address with any `user:password@` taken out; text that isn't an address is returned as it was. */
export function stripUserinfo<T extends string | null | undefined>(raw: T): T {
  if (!raw) return raw;
  const t = raw.trim();
  if (/^https?:\/\//i.test(t)) {
    const u = parse(t);
    if (u) {
      if (!u.username && !u.password) return raw;
      u.username = "";
      u.password = "";
      return u.href as T;
    }
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return t.replace(IN_TEXT, "$1") as T;
  return t.replace(LEADING, "") as T;
}

/** Free text with every `scheme://user:password@` reduced to `scheme://`. */
export function scrubCredentials<T extends string | null | undefined>(text: T): T {
  return (text ? text.replace(IN_TEXT, "$1") : text) as T;
}
