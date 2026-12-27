/**
 * Logins and keys agents use without seeing them: from Bubble AI's own Vault (sealed on the server)
 * or the person's password manager. A secret is read at the moment it's used and goes straight into
 * the action (a page on the right site, one command, one request), never to the agent.
 */

/** Where a login comes from: Bubble AI's own Vault, or a password manager. */
export type LoginSourceKind = "1password" | "bubble";

export const LOGIN_SOURCE_LABEL: Record<LoginSourceKind, string> = { "1password": "1Password", bubble: "Vault" };

/** What a Vault item holds: a website login, an app key or setting, or a private note. */
export type VaultItemType = "login" | "credential" | "note";

/** A Vault item as people see it: never a secret value. */
export interface VaultItemSummary {
  id: string;
  type: VaultItemType;
  name: string;
  /** login: the website it's for, e.g. "zendesk.com" */
  site: string | null;
  username: string | null;
  /** login: the full address it was saved with (http or https), when given */
  url: string | null;
  /** labels the owner put on it */
  tags: string[];
  /** login: whether it has notes (recovery codes and the like); the text is only in the reveal */
  hasNotes: boolean;
  /** login: whether it has a one-time-code (TOTP) secret */
  hasTotp: boolean;
  /** credential: the names of its values (e.g. API_KEY), never the values */
  keys: string[];
  /** credential: the only hosts vault_fetch may send it to */
  hosts: string[];
  /** agents that may use it without asking, with who said so and when */
  grants: VaultGrant[];
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One agent's access to one item. `until` set: a one-time yes that runs out. */
export interface VaultGrant {
  agentId: string;
  grantedBy: string | null;
  grantedAt: string;
  until: string | null;
}

/** One line of a Vault item's history: who did what, when (never a value). */
export interface VaultAuditLine {
  id: string;
  itemRef: string;
  itemName: string;
  action: "create" | "update" | "delete" | "grant" | "revoke" | "use" | "denied" | "asked" | "reveal" | "import" | "export";
  agentId: string | null;
  actorKind: "user" | "agent" | "system";
  actorId: string | null;
  detail: string;
  at: string;
}

/** What vault_list shows an agent: names, types and sites, and whether it may use each. */
export interface VaultListing {
  ref: string;
  type: VaultItemType | "skill";
  name: string;
  site: string | null;
  source: "vault" | "1password" | "app";
  access: "granted" | "ask";
  /** credential: the names it fills, e.g. {{API_KEY}} */
  keys?: string[];
  hosts?: string[];
  /** a connected key in your environment as plain text (no computer for vault_run, no host for vault_fetch) */
  visible?: boolean;
}

/** A login as people and agents see it: never the password. */
export interface LoginSummary {
  id: string;
  title: string;
  /** e.g. "zendesk.com" */
  site: string;
  username: string;
  /** agents allowed to use it without asking each time */
  always: string[];
}

/** What an agent asks for when it wants to use a login (an approval's `login`). */
export interface LoginRequest {
  /** a password manager's item id, or `vault:<id>` for a Vault item */
  itemId: string;
  /** a Vault item that isn't a login (an app key, a note); absent means a login */
  kind?: VaultItemType;
  title: string;
  site: string;
  username: string;
  source: LoginSourceKind;
  /** the person who connected the password manager: only they can say yes */
  ownerId: string;
  /** the person the agent was working for */
  requestedBy: string | null;
}

/** "https://www.zendesk.com/login" → "zendesk.com"; also takes a bare "zendesk.com". */
export function siteOf(url: string): string | null {
  const raw = url.trim();
  if (!raw) return null;
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
    if (!host.includes(".") && host !== "localhost") return null;
    return host.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * A page on `host` may use a login saved for `site` only when it's that exact site (with or
 * without www.): on a subdomain anyone can sign up for (acme.zendesk.com), the page could be theirs.
 */
export function siteMatches(host: string, site: string): boolean {
  const bare = (h: string) => h.toLowerCase().replace(/^www\./, "");
  return bare(host) === bare(site);
}
