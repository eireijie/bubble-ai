import { siteMatches, siteOf, type Agent, type Approval, type Computer, type LoginFillResult, type LoginRequest, type VaultAuditLine, type VaultGrant, type VaultItemSummary, type VaultItemType, type VaultListing } from "@bubble-ai/core";
import { id, now } from "./auth.ts";
import type { Hub } from "./hub.ts";
import { LoginError } from "./logins.ts";
import { Redactor, hostAllowed, hostOf, totpCode, totpSecretOf } from "./redact.ts";
import { shareOnDemand } from "./shared-computer.ts";
import { madeBy } from "./spawn.ts";

/**
 * Bubble AI's own Vault: logins, app keys and settings, and private notes, sealed on the server with
 * the hub's key (secret-box.ts). Each item is given to agents one by one (a grant, or a one-time yes
 * that runs out), and every grant, take-back, use and refusal leaves an audit line.
 *
 * An agent never gets a secret value. It lists what there is (vault_list), and uses an item through
 * an action Bubble AI carries out with the value put in on the way: a login typed into the page on
 * its site (login_fill), one HTTP request to a host the item names (vault_fetch), or one command on
 * its own computer with the values in that command's environment (vault_run). What comes back has
 * every known secret hidden, as do chat, run updates, the computer log and memory (Hub.redact).
 *
 * Grants are kept by reference: `vault:<id>` for these items, `op:<id>` for a 1Password login
 * (logins.ts uses the same grants). An agent with neither a grant nor a block asks with a card; a
 * blocked one ("No") is refused outright.
 */

type Row = {
  id: string;
  workspace_id: string;
  type: VaultItemType;
  name: string;
  site: string | null;
  username: string | null;
  hosts_json: string;
  keys_json: string;
  sealed: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

/** What's sealed: never in a column of its own. */
interface Secret {
  password?: string;
  /** base32 TOTP secret */
  totp?: string;
  /** credential: name → value */
  values?: Record<string, string>;
  /** note */
  body?: string;
}

export interface VaultItemInput {
  type: VaultItemType;
  name: string;
  site?: string | null;
  username?: string | null;
  password?: string;
  totp?: string | null;
  values?: Record<string, string>;
  hosts?: string[];
  body?: string;
}

/** After a yes, using the same item again (a sign-in over two pages, a second request) doesn't ask again. */
export const PASS_MS = 10 * 60_000;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_FETCH_BODY = 100_000;

/** "Allowed" is the agent's to use; "needs" says what it needs from the person, in a sentence it can pass on. */
export class VaultError extends LoginError {}

export const vaultRef = (itemId: string) => `vault:${itemId}`;

export class VaultItems {
  private redactors = new Map<string, { key: string; r: Redactor }>();
  /** secrets read from elsewhere (a 1Password password just filled), hidden for a while too */
  private passing = new Map<string, { value: string; until: number }[]>();
  /** bumped on every change to items, for Hub.redact's cache */
  version = 0;

  constructor(private hub: Hub) {}

  private get db() {
    return this.hub.store.db;
  }

  private row(workspaceId: string, itemId: string): Row | undefined {
    return this.db.prepare("SELECT * FROM vault_items WHERE id = ? AND workspace_id = ?").get(itemId, workspaceId) as Row | undefined;
  }

  private secret(r: Row): Secret {
    return this.hub.secrets.open<Secret>(r.sealed) ?? {};
  }

  private view(r: Row): VaultItemSummary {
    const s = this.secret(r);
    return {
      id: r.id,
      type: r.type,
      name: r.name,
      site: r.site,
      username: r.username,
      hasTotp: !!s.totp,
      keys: JSON.parse(r.keys_json),
      hosts: JSON.parse(r.hosts_json),
      grants: this.grants(r.workspace_id, vaultRef(r.id)),
      blocked: this.blockedAgents(r.workspace_id, vaultRef(r.id)),
      createdBy: r.created_by,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  // --- people: items ----------------------------------------------------------------------------

  list(workspaceId: string): VaultItemSummary[] {
    return (this.db.prepare("SELECT * FROM vault_items WHERE workspace_id = ? ORDER BY name COLLATE NOCASE").all(workspaceId) as Row[]).map((r) => this.view(r));
  }

  get(workspaceId: string, itemId: string): VaultItemSummary | undefined {
    const r = this.row(workspaceId, itemId);
    return r ? this.view(r) : undefined;
  }

  /** Check an item's fields and work out what goes in columns and what's sealed. */
  private shape(input: VaultItemInput, prev?: { row: Row; secret: Secret }) {
    const name = input.name.trim();
    if (!name) throw new VaultError("give it a name");
    let site: string | null = null;
    let username: string | null = null;
    let hosts: string[] = [];
    let keys: string[] = [];
    const secret: Secret = {};
    if (input.type === "login") {
      site = siteOf(input.site ?? "");
      if (!site) throw new VaultError(`"${input.site ?? ""}" isn't a website address`);
      username = (input.username ?? "").trim() || null;
      const password = input.password ?? prev?.secret.password ?? "";
      if (!password) throw new VaultError("a login needs a password");
      secret.password = password;
      let totp: string | undefined;
      try {
        totp = input.totp === null ? undefined : input.totp !== undefined ? totpSecretOf(input.totp) : prev?.secret.totp;
        if (totp) totpCode(totp);
      } catch {
        // a link that isn't one, or has no secret: the message never repeats what was typed
        throw new VaultError("that one-time-code secret isn't valid (it's the base32 text, or an otpauth:// link)");
      }
      if (totp) secret.totp = totp;
      hosts = [site];
      keys = ["username", "password"];
    } else if (input.type === "credential") {
      const prevValues = prev?.secret.values ?? {};
      const values = input.values ?? prevValues;
      // a value sent back masked or empty keeps what was saved
      const merged = Object.fromEntries(Object.entries(values).map(([k, v]) => [k.trim(), v === "" || /^•+/.test(v) ? (prevValues[k] ?? "") : v]).filter(([, v]) => v));
      if (!Object.keys(merged).length) throw new VaultError("add at least one value");
      for (const k of Object.keys(merged)) if (!ENV_NAME.test(k)) throw new VaultError(`"${k}" can't be a name: use letters, digits and _ (like API_KEY)`);
      secret.values = merged;
      keys = Object.keys(merged);
      const given: string[] = input.hosts ?? (prev ? (JSON.parse(prev.row.hosts_json) as string[]) : []);
      hosts = [...new Set(given.map(hostOf).filter((h): h is string => !!h))];
      site = hosts[0] ?? null;
    } else {
      secret.body = input.body ?? prev?.secret.body ?? "";
      if (!secret.body.trim()) throw new VaultError("a note needs some text");
    }
    return { name, site, username, hosts, keys, secret };
  }

  create(workspaceId: string, userId: string, input: VaultItemInput): VaultItemSummary {
    const s = this.shape(input);
    const itemId = id("vlt");
    const at = now();
    this.db
      .prepare("INSERT INTO vault_items (id, workspace_id, type, name, site, username, hosts_json, keys_json, sealed, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(itemId, workspaceId, input.type, s.name, s.site, s.username, JSON.stringify(s.hosts), JSON.stringify(s.keys), this.hub.secrets.pack(s.secret), userId, at, at);
    this.version++;
    this.audit(workspaceId, vaultRef(itemId), s.name, "create", null, { kind: "user", id: userId });
    return this.get(workspaceId, itemId)!;
  }

  /** Change an item; a secret left out (or sent back masked) keeps what was saved. Its type stays. */
  update(workspaceId: string, userId: string, itemId: string, patch: Partial<Omit<VaultItemInput, "type">>): VaultItemSummary {
    const r = this.row(workspaceId, itemId);
    if (!r) throw new VaultError("no such item", 404);
    const prev = { row: r, secret: this.secret(r) };
    const s = this.shape({ type: r.type, name: patch.name ?? r.name, site: patch.site ?? r.site, username: patch.username !== undefined ? patch.username : r.username, password: patch.password || undefined, totp: patch.totp, values: patch.values, hosts: patch.hosts, body: patch.body }, prev);
    this.db
      .prepare("UPDATE vault_items SET name = ?, site = ?, username = ?, hosts_json = ?, keys_json = ?, sealed = ?, updated_at = ? WHERE id = ?")
      .run(s.name, s.site, s.username, JSON.stringify(s.hosts), JSON.stringify(s.keys), this.hub.secrets.pack(s.secret), now(), itemId);
    this.version++;
    this.audit(workspaceId, vaultRef(itemId), s.name, "update", null, { kind: "user", id: userId });
    return this.get(workspaceId, itemId)!;
  }

  remove(workspaceId: string, userId: string, itemId: string) {
    const r = this.row(workspaceId, itemId);
    if (!r) return;
    this.db.prepare("DELETE FROM vault_items WHERE id = ?").run(itemId);
    this.db.prepare("DELETE FROM vault_grants WHERE workspace_id = ? AND item_ref = ?").run(workspaceId, vaultRef(itemId));
    this.db.prepare("DELETE FROM vault_blocks WHERE workspace_id = ? AND item_ref = ?").run(workspaceId, vaultRef(itemId));
    this.version++;
    this.audit(workspaceId, vaultRef(itemId), r.name, "delete", null, { kind: "user", id: userId });
  }

  // --- grants -----------------------------------------------------------------------------------

  /** Agents that may use an item now: standing grants and unexpired one-time yeses. */
  grants(workspaceId: string, ref: string): VaultGrant[] {
    const t = now();
    return (this.db.prepare("SELECT agent_id, granted_by, granted_at, until FROM vault_grants WHERE workspace_id = ? AND item_ref = ? AND (until IS NULL OR until > ?) ORDER BY granted_at").all(workspaceId, ref, t) as { agent_id: string; granted_by: string | null; granted_at: string; until: string | null }[]).map((g) => ({
      agentId: g.agent_id,
      grantedBy: g.granted_by,
      grantedAt: g.granted_at,
      until: g.until,
    }));
  }

  allowed(workspaceId: string, ref: string, agentId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM vault_grants WHERE workspace_id = ? AND item_ref = ? AND agent_id = ? AND (until IS NULL OR until > ?)").get(workspaceId, ref, agentId, now());
  }

  /**
   * Let an agent use an item: for good, or (`untilMs`) for a while. A standing grant isn't cut short
   * by a later one-time yes.
   */
  grant(workspaceId: string, ref: string, name: string, agentId: string, by: { kind: "user" | "system"; id: string | null }, untilMs?: number) {
    const agent = this.hub.store.agent(agentId);
    if (!agent || agent.workspaceId !== workspaceId) throw new VaultError("no such agent", 404);
    const until = untilMs ? new Date(Date.now() + untilMs).toISOString() : null;
    // a yes (on the item or on a card) takes an earlier "No" back
    this.unblock(workspaceId, ref, agentId);
    const standing = this.db.prepare("SELECT 1 FROM vault_grants WHERE workspace_id = ? AND item_ref = ? AND agent_id = ? AND until IS NULL").get(workspaceId, ref, agentId);
    if (standing && until) return;
    this.db
      .prepare("INSERT INTO vault_grants (workspace_id, item_ref, agent_id, granted_by, granted_at, until) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, item_ref, agent_id) DO UPDATE SET granted_by = excluded.granted_by, granted_at = excluded.granted_at, until = excluded.until")
      .run(workspaceId, ref, agentId, by.id, now(), until);
    this.audit(workspaceId, ref, name, "grant", agentId, by, until ? `until ${until}` : "");
  }

  revoke(workspaceId: string, ref: string, name: string, agentId: string, by: { kind: "user" | "system"; id: string | null }) {
    const r = this.db.prepare("DELETE FROM vault_grants WHERE workspace_id = ? AND item_ref = ? AND agent_id = ?").run(workspaceId, ref, agentId);
    if (r.changes) this.audit(workspaceId, ref, name, "revoke", agentId, by);
  }

  // --- "No" -------------------------------------------------------------------------------------

  blockedAgents(workspaceId: string, ref: string): string[] {
    return (this.db.prepare("SELECT agent_id FROM vault_blocks WHERE workspace_id = ? AND item_ref = ? ORDER BY blocked_at").all(workspaceId, ref) as { agent_id: string }[]).map((b) => b.agent_id);
  }

  blocked(workspaceId: string, ref: string, agentId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM vault_blocks WHERE workspace_id = ? AND item_ref = ? AND agent_id = ?").get(workspaceId, ref, agentId);
  }

  /**
   * A person says this agent may never use the item: any grant goes, and it can't ask. The same for
   * the agents it made, except one a person gave the item to.
   */
  block(workspaceId: string, ref: string, name: string, agentId: string, by: { kind: "user"; id: string }) {
    const agent = this.hub.store.agent(agentId);
    if (!agent || agent.workspaceId !== workspaceId) throw new VaultError("no such agent", 404);
    this.deny(workspaceId, ref, name, agentId, by);
    for (const kid of madeBy(this.hub, workspaceId, agentId)) if (!this.allowed(workspaceId, ref, kid)) this.deny(workspaceId, ref, name, kid, by);
  }

  /** An agent takes over the No's of the one it was made by, except for an item a person gave it. */
  inheritBlocks(workspaceId: string, makerId: string, agentId: string) {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO vault_blocks (workspace_id, item_ref, agent_id, blocked_by, blocked_at)
         SELECT workspace_id, item_ref, ?, blocked_by, blocked_at FROM vault_blocks b WHERE workspace_id = ? AND agent_id = ?
           AND NOT EXISTS (SELECT 1 FROM vault_grants g WHERE g.workspace_id = b.workspace_id AND g.item_ref = b.item_ref AND g.agent_id = ?)`,
      )
      .run(agentId, workspaceId, makerId, agentId);
  }

  private deny(workspaceId: string, ref: string, name: string, agentId: string, by: { kind: "user"; id: string }) {
    this.revoke(workspaceId, ref, name, agentId, by);
    const added = this.db.prepare("INSERT OR IGNORE INTO vault_blocks (workspace_id, item_ref, agent_id, blocked_by, blocked_at) VALUES (?, ?, ?, ?, ?)").run(workspaceId, ref, agentId, by.id, now());
    if (added.changes) this.audit(workspaceId, ref, name, "denied", agentId, by, "set to No");
  }

  /** Back to "Ask me". */
  unblock(workspaceId: string, ref: string, agentId: string) {
    this.db.prepare("DELETE FROM vault_blocks WHERE workspace_id = ? AND item_ref = ? AND agent_id = ?").run(workspaceId, ref, agentId);
  }

  /** What an agent hears about an item it was told "No" for. */
  refusal(what: string): VaultError {
    return new VaultError(`A person chose not to let you use ${what}, so don't ask for it. Use computer_ask_human so they do this step themselves.`, 403);
  }

  /** Startup: the "always" list an earlier version kept in a setting becomes grants. Returns how many. */
  adoptOldGrants(): number {
    let n = 0;
    const rows = this.db.prepare("SELECT workspace_id, value FROM workspace_settings WHERE key = 'logins.always'").all() as { workspace_id: string; value: string }[];
    for (const r of rows) {
      let always: Record<string, string[]> = {};
      try {
        always = JSON.parse(r.value);
      } catch {}
      for (const [itemId, agents] of Object.entries(always))
        for (const agentId of agents) {
          if (!this.hub.store.agent(agentId)) continue;
          this.db.prepare("INSERT OR IGNORE INTO vault_grants (workspace_id, item_ref, agent_id, granted_by, granted_at, until) VALUES (?, ?, ?, NULL, ?, NULL)").run(r.workspace_id, `op:${itemId}`, agentId, now());
          n++;
        }
      this.hub.store.setSetting(r.workspace_id, "logins.always", null);
    }
    return n;
  }

  // --- audit ------------------------------------------------------------------------------------

  audit(workspaceId: string, ref: string, itemName: string, action: VaultAuditLine["action"], agentId: string | null, by: { kind: "user" | "agent" | "system"; id: string | null }, detail = "") {
    this.db
      .prepare("INSERT INTO vault_audit (id, workspace_id, item_ref, item_name, action, agent_id, actor_kind, actor_id, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id("vau"), workspaceId, ref, itemName, action, agentId, by.kind, by.id, this.redactor(workspaceId).redact(detail).slice(0, 500), now());
  }

  history(workspaceId: string, ref?: string, limit = 100): VaultAuditLine[] {
    const rows = (ref
      ? this.db.prepare("SELECT * FROM vault_audit WHERE workspace_id = ? AND item_ref = ? ORDER BY at DESC, rowid DESC LIMIT ?").all(workspaceId, ref, limit)
      : this.db.prepare("SELECT * FROM vault_audit WHERE workspace_id = ? ORDER BY at DESC, rowid DESC LIMIT ?").all(workspaceId, limit)) as Record<string, string | null>[];
    return rows.map((r) => ({ id: r.id!, itemRef: r.item_ref!, itemName: r.item_name!, action: r.action as VaultAuditLine["action"], agentId: r.agent_id, actorKind: r.actor_kind as VaultAuditLine["actorKind"], actorId: r.actor_id, detail: r.detail ?? "", at: r.at! }));
  }

  // --- redaction --------------------------------------------------------------------------------

  /** Remember a secret read from elsewhere (a password manager) so it's hidden too for a while. */
  passingThrough(workspaceId: string, value: string | undefined, ms = 24 * 3600_000) {
    if (!value) return;
    const list = (this.passing.get(workspaceId) ?? []).filter((p) => p.until > Date.now() && p.value !== value);
    list.push({ value, until: Date.now() + ms });
    this.passing.set(workspaceId, list.slice(-200));
    this.version++;
  }

  /** Every secret value this workspace's Vault, connectors and recent fills hold, as one matcher. */
  redactor(workspaceId: string): Redactor {
    const passing = (this.passing.get(workspaceId) ?? []).filter((p) => p.until > Date.now());
    const key = `${this.version}:${this.hub.connectors.version}:${passing.length}`;
    const cached = this.redactors.get(workspaceId);
    if (cached?.key === key) return cached.r;
    const values: string[] = [...passing.map((p) => p.value), ...this.hub.connectors.secretValues(workspaceId)];
    for (const r of this.db.prepare("SELECT * FROM vault_items WHERE workspace_id = ?").all(workspaceId) as Row[]) {
      const s = this.secret(r);
      // notes are private text agents with access may read, not keys: they're not hidden
      if (s.password) values.push(s.password);
      if (s.totp) values.push(s.totp);
      for (const v of Object.values(s.values ?? {})) values.push(v);
    }
    const r = new Redactor(values);
    this.redactors.set(workspaceId, { key, r });
    return r;
  }

  // --- agents -----------------------------------------------------------------------------------

  /** vault_list: what the agent could use, by name, type and site, and whether it may now or must ask. */
  async forAgent(agent: Agent): Promise<VaultListing[]> {
    const ws = agent.workspaceId;
    const out: VaultListing[] = this.list(ws).filter((i) => !i.blocked.includes(agent.id)).map((i) => ({
      ref: vaultRef(i.id),
      type: i.type,
      name: i.name,
      site: i.site,
      source: "vault" as const,
      access: this.allowed(ws, vaultRef(i.id), agent.id) ? ("granted" as const) : ("ask" as const),
      ...(i.type !== "note" ? { keys: i.keys, hosts: i.hosts } : {}),
    }));
    // the password manager's logins, when one is connected (a token that stopped working lists none)
    const op = await this.hub.logins.list(ws).catch(() => []);
    for (const l of op) if (!this.blocked(ws, `op:${l.id}`, agent.id)) out.push({ ref: `op:${l.id}`, type: "login", name: l.title, site: l.site, source: "1password", access: this.allowed(ws, `op:${l.id}`, agent.id) ? "granted" : "ask" });
    // keys an owner connected as apps for this agent: used through these tools, unless nothing else works (visible)
    for (const k of this.hub.connectors.keysFor(agent.id)) out.push({ ref: `app:${k.id}`, type: "credential", name: k.name, site: k.hosts[0] ?? null, source: "app", access: "granted", keys: k.keys, hosts: k.hosts, visible: k.visible });
    return out;
  }

  /** An item by `vault:<id>`, its bare id, or its name (case aside); a login also by its site. */
  find(workspaceId: string, item: string, type?: VaultItemType): Row {
    const q = item.trim();
    const bare = q.replace(/^vault:/, "");
    let rows = this.db.prepare("SELECT * FROM vault_items WHERE workspace_id = ?").all(workspaceId) as Row[];
    if (type) rows = rows.filter((r) => r.type === type);
    const byId = rows.find((r) => r.id === bare);
    if (byId) return byId;
    const byName = rows.filter((r) => r.name.toLowerCase() === q.toLowerCase());
    if (byName.length === 1) return byName[0];
    const site = siteOf(q);
    const bySite = site ? rows.filter((r) => r.site && siteMatches(site, r.site)) : [];
    if (bySite.length === 1) return bySite[0];
    const many = byName.length > 1 ? byName : bySite;
    if (many.length > 1) throw new VaultError(`More than one Vault item matches "${q}": ${many.map((r) => `${r.name} (vault:${r.id})`).join(", ")}. Call again with item set to one of the vault: references.`, 409);
    throw new VaultError(`There's no Vault item "${q}". Call vault_list to see what there is; if what you need isn't there, ask the person to add it in Passwords.`, 404);
  }

  /** Vault logins for a site, narrowed to an account when given. */
  loginsFor(workspaceId: string, site: string, account?: string): VaultItemSummary[] {
    let rows = (this.db.prepare("SELECT * FROM vault_items WHERE workspace_id = ? AND type = 'login'").all(workspaceId) as Row[]).filter((r) => r.site && siteMatches(site, r.site));
    if (account) rows = rows.filter((r) => (r.username ?? "").toLowerCase() === account.trim().toLowerCase() || r.name.toLowerCase() === account.trim().toLowerCase());
    return rows.map((r) => this.view(r));
  }

  /**
   * The agent doesn't have this item: put a card up asking the person who added it (once while one
   * is waiting), and say so in words the agent can act on.
   */
  ask(agent: Agent, r: Row, requestedBy: string | null, why: string): { asked: string; message: string } {
    const ref = vaultRef(r.id);
    const ownerId = r.created_by && this.hub.store.user(r.created_by) ? r.created_by : this.ownerOf(agent.workspaceId);
    const who = (ownerId && this.hub.store.user(ownerId)?.name) || "the person who added it";
    const what = r.type === "login" ? `the ${r.name} login` : r.type === "credential" ? `the ${r.name} key` : `the ${r.name} note`;
    if (this.blocked(agent.workspaceId, ref, agent.id)) throw this.refusal(what);
    const message = `This needs ${what} from ${who}: you don't have access to it. A card now asks them; end your turn without a reply and you'll get a message with their answer.`;
    const waiting = this.db.prepare("SELECT id FROM approvals WHERE agent_id = ? AND status = 'pending' AND json_extract(login_json, '$.itemId') = ?").get(agent.id, ref) as { id: string } | undefined;
    if (waiting) return { asked: waiting.id, message };
    const where = this.hub.whereIs(agent.id);
    if (!where || !ownerId) throw new VaultError(`This needs ${what} from a person, and there's nobody to ask here. Ask the workspace owner to give you access in Passwords.`, 409);
    const ask: LoginRequest = { itemId: ref, kind: r.type === "login" ? undefined : r.type, title: r.name, site: r.site ?? "", username: r.username ?? "", source: "bubble", ownerId, requestedBy };
    const approval = this.hub.store.createApproval({ workspaceId: agent.workspaceId, agentId: agent.id, ...where, summary: `Use ${what}`, details: why.slice(0, 500), login: ask });
    this.hub.postMessage({ ...where, author: { kind: "agent", id: agent.id }, body: r.type === "login" ? `Can I use your ${r.name} login?` : `Can I use ${what}?`, parts: [{ type: "approval", approvalId: approval.id }], route: false });
    this.hub.broadcast(agent.workspaceId, { type: "approval", approval }, this.hub.audience(approval.channelId));
    this.audit(agent.workspaceId, ref, r.name, "asked", agent.id, { kind: "agent", id: agent.id }, why);
    return { asked: approval.id, message };
  }

  private ownerOf(workspaceId: string): string | null {
    return (this.db.prepare("SELECT user_id FROM memberships WHERE workspace_id = ? AND role = 'owner' ORDER BY rowid LIMIT 1").get(workspaceId) as { user_id: string } | undefined)?.user_id ?? null;
  }

  /** The computer a Vault action runs on: the agent's own VM, or the shared one when it works there. */
  private vmOf(agent: Agent, what: string): Computer {
    const own = agent.computerId ? this.hub.store.computer(agent.computerId) : null;
    const comp = own ?? shareOnDemand(this.hub, agent.id);
    if (!comp || comp.kind !== "vm") throw new VaultError(`${what} runs on your own computer (a VM), and you don't have one. Ask the person to do this step, or to give you a computer.`, 409);
    return comp;
  }

  /** Checked access: the item and its secret, or a card up and the reason why not. */
  private use(agent: Agent, r: Row, requestedBy: string | null, why: string): { ok: true; secret: Secret } | { ok: false; asked: string; message: string } {
    if (this.allowed(agent.workspaceId, vaultRef(r.id), agent.id)) return { ok: true, secret: this.secret(r) };
    return { ok: false, ...this.ask(agent, r, requestedBy, why) };
  }

  /** login_fill with a Vault login: fill it now if the agent may, else ask. */
  async fillLogin(agent: Agent, itemId: string, requestedBy: string | null): Promise<{ status: "filled" | "not_filled" | "asked"; message: string; approvalId?: string }> {
    const r = this.row(agent.workspaceId, itemId);
    if (!r || r.type !== "login") throw new VaultError("no such login", 404);
    const got = this.use(agent, r, requestedBy, `sign in to ${r.site}`);
    if (!got.ok) return { status: "asked", approvalId: got.asked, message: got.message };
    const result = await this.fill(agent, r, got.secret);
    return { status: result.filled.length ? "filled" : "not_filled", message: this.hub.logins.say({ id: vaultRef(r.id), title: r.name, site: r.site!, username: r.username ?? "", always: [] }, result) };
  }

  private async fill(agent: Agent, r: Row, s: Secret): Promise<LoginFillResult> {
    const comp = this.vmOf(agent, "Signing in");
    const otp = s.totp ? totpCode(s.totp) : undefined;
    const result = (await this.hub.computers.act(comp, { action: "fill_login", site: r.site!, username: r.username ?? "", password: s.password ?? "", ...(otp ? { otp } : {}) }, { kind: "agent", id: agent.id })) as LoginFillResult;
    this.audit(agent.workspaceId, vaultRef(r.id), r.name, "use", agent.id, { kind: "agent", id: agent.id }, result.filled.length ? `filled on ${r.site}` : `nothing filled${result.wrongSite ? ` (page on ${result.wrongSite})` : ""}`);
    if (result.filled.length) this.hub.computers.log(comp, { kind: "agent", id: agent.id }, `Used the ${r.name} login`);
    return result;
  }

  /**
   * vault_fetch: one HTTP request made by the hub with the item's values put into `{{KEY}}`s in its
   * headers and body. It only goes to a host the item names (over https, unless the owner listed a
   * local address), doesn't follow redirects (they'd carry the key elsewhere), and the answer comes
   * back with the values hidden.
   */
  async fetch(agent: Agent, item: string, req: { url: string; method?: string; headers?: Record<string, string>; body?: string }, requestedBy: string | null): Promise<{ status: "done" | "asked"; message: string; approvalId?: string; response?: { status: number; contentType: string | null; body: string } }> {
    const r = this.usable(agent, item);
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      throw new VaultError(`"${req.url}" isn't a full address (https://…)`);
    }
    const hosts = r.hosts;
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (!hosts.some((h) => hostAllowed(host, h)))
      throw new VaultError(hosts.length ? `${r.name} can only be sent to ${hosts.join(", ")}, not ${url.hostname}.` : `${r.name} isn't set up for requests: it names no website to send it to. Ask the person to add one in Passwords, or use vault_run.`, 403);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL.has(host))) throw new VaultError(`Only https:// addresses get ${r.name}.`, 403);
    if (/\{\{/.test(req.url)) throw new VaultError("Put {{KEY}}s in headers or the body, not the address (addresses end up in logs).");
    const got = r.get(requestedBy, `send it to ${url.hostname}`);
    if (!got.ok) return { status: "asked", approvalId: got.asked, message: got.message };
    const values = got.values;
    const fill = (t: string) =>
      t.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (m, k: string) => {
        if (!(k in values)) throw new VaultError(`${r.name} has no ${k}: it has ${Object.keys(values).join(", ")}.`);
        return values[k];
      });
    const headers = Object.fromEntries(Object.entries(req.headers ?? {}).map(([k, v]) => [k, fill(v)]));
    const body = req.body !== undefined ? fill(req.body) : undefined;
    if (!Object.values(req.headers ?? {}).concat(req.body ?? "").some((v) => /\{\{/.test(v))) throw new VaultError(`Nothing in the request uses ${r.name}: put {{${Object.keys(values)[0]}}} where it goes, e.g. a header "Authorization": "Bearer {{${Object.keys(values)[0]}}}".`);
    const method = (req.method ?? (body !== undefined ? "POST" : "GET")).toUpperCase();
    let res: Response;
    try {
      res = await this.hub.fetchImpl(url.toString(), { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      this.audit(agent.workspaceId, r.ref, r.name, "use", agent.id, { kind: "agent", id: agent.id }, `${method} ${url.host} failed`);
      throw new VaultError(`The request to ${url.host} failed: ${this.redactor(agent.workspaceId).redact((err as Error).message)}`, 502);
    }
    const text = await res.text().catch(() => "");
    this.audit(agent.workspaceId, r.ref, r.name, "use", agent.id, { kind: "agent", id: agent.id }, `${method} ${url.host}${url.pathname} → ${res.status}`);
    const red = this.redactor(agent.workspaceId);
    const shown = red.redact(text.length > MAX_FETCH_BODY ? text.slice(0, MAX_FETCH_BODY) + "\n…(cut)" : text);
    const where = res.status >= 300 && res.status < 400 ? ` It redirects to ${red.redact(res.headers.get("location") ?? "?")}; redirects aren't followed with a key.` : "";
    return { status: "done", message: `${method} ${url.host}${url.pathname} answered ${res.status}.${where}`, response: { status: res.status, contentType: res.headers.get("content-type"), body: shown } };
  }

  /**
   * vault_run: one command on the agent's computer with the item's values in its environment (a
   * login gives USERNAME and PASSWORD). The values go to the computer on stdin, never in the
   * command line, and the output comes back with them hidden.
   */
  async run(agent: Agent, item: string, command: string, timeout: number | undefined, requestedBy: string | null): Promise<{ status: "done" | "asked"; message: string; approvalId?: string; exitCode?: number; output?: string }> {
    const r = this.usable(agent, item);
    const comp = this.vmOf(agent, "vault_run");
    const got = r.get(requestedBy, `run \`${command.slice(0, 200)}\``);
    if (!got.ok) return { status: "asked", approvalId: got.asked, message: got.message };
    const values = got.values;
    const env = r.type === "login" ? { USERNAME: values.username, PASSWORD: values.password } : values;
    const out = (await this.hub.computers.act(comp, { action: "run", command, ...(timeout ? { timeout } : {}), secretEnv: env }, { kind: "agent", id: agent.id })) as { exitCode: number; output: string };
    this.audit(agent.workspaceId, r.ref, r.name, "use", agent.id, { kind: "agent", id: agent.id }, `ran ${command.split(/\s+/)[0]} → exit ${out.exitCode}`);
    return { status: "done", message: `exit ${out.exitCode}`, exitCode: out.exitCode, output: this.redactor(agent.workspaceId).redact(out.output ?? "") };
  }

  /**
   * What vault_fetch and vault_run use: a Vault login or key (checked against its grants), or a key
   * connected as an app for this agent (`app:<id>`, its own access list), by reference or name.
   */
  private usable(agent: Agent, item: string): { ref: string; name: string; type: VaultItemType; hosts: string[]; get: (requestedBy: string | null, why: string) => { ok: true; values: Record<string, string> } | { ok: false; asked: string; message: string } } {
    const q = item.trim();
    const appId = q.startsWith("app:") ? q.slice(4) : this.hub.connectors.keysFor(agent.id).find((k) => k.name.toLowerCase() === q.toLowerCase())?.id;
    if (appId) {
      const key = this.hub.connectors.keyFor(agent.id, appId);
      if (!key) throw new VaultError(`You don't have the key "${q}". Ask the person to give it to you on its page in Apps, or to add it in Passwords.`, 404);
      return { ref: `app:${key.id}`, name: key.name, type: "credential", hosts: key.hosts, get: () => ({ ok: true, values: key.values }) };
    }
    const r = this.find(agent.workspaceId, q);
    if (r.type === "note") throw new VaultError(`${r.name} is a note: read it with vault_read.`);
    return {
      ref: vaultRef(r.id),
      name: r.name,
      type: r.type,
      hosts: JSON.parse(r.hosts_json),
      get: (requestedBy, why) => {
        const got = this.use(agent, r, requestedBy, why);
        return got.ok ? { ok: true, values: valuesOf(r, got.secret) } : got;
      },
    };
  }

  /** vault_read: a note's text, for an agent with access. */
  read(agent: Agent, item: string, requestedBy: string | null): { status: "done" | "asked"; message: string; approvalId?: string; text?: string } {
    const r = this.find(agent.workspaceId, item, "note");
    const got = this.use(agent, r, requestedBy, "read it");
    if (!got.ok) return { status: "asked", approvalId: got.asked, message: got.message };
    this.audit(agent.workspaceId, vaultRef(r.id), r.name, "use", agent.id, { kind: "agent", id: agent.id }, "read");
    return { status: "done", message: r.name, text: got.secret.body ?? "" };
  }

  /**
   * The person answered a card for a Vault item. Yes: the agent may use it for PASS_MS (or for good
   * with "always"); a login is filled right away. Returns the message for the agent.
   */
  async decide(a: Approval, approve: boolean, always: boolean, by: string): Promise<string> {
    const ask = a.login!;
    const agent = this.hub.store.agent(a.agentId);
    const r = this.row(a.workspaceId, ask.itemId.replace(/^vault:/, ""));
    const what = !r || r.type === "login" ? `the ${ask.title} login` : r.type === "credential" ? `the ${ask.title} key` : `the ${ask.title} note`;
    if (!approve || !agent) {
      this.audit(a.workspaceId, ask.itemId, ask.title, "denied", a.agentId, { kind: "user", id: by });
      return `Not allowed: don't use ${what}. If you still need it, ask the person to do that step themselves.`;
    }
    if (!r) return `Allowed, but ${what} is gone from the Vault now.`;
    this.grant(a.workspaceId, ask.itemId, r.name, agent.id, { kind: "user", id: by }, always ? undefined : PASS_MS);
    if (r.type !== "login") return `Allowed: you may use ${what}${always ? "" : " for the next 10 minutes"}. Call the tool again now.`;
    try {
      return `Allowed. ${this.hub.logins.say({ id: ask.itemId, title: r.name, site: r.site!, username: r.username ?? "", always: [] }, await this.fill(agent, r, this.secret(r)))}`;
    } catch (err) {
      const why = (err as Error).message.replace(/\.$/, "");
      return err instanceof LoginError ? `Allowed, but ${why[0].toLowerCase()}${why.slice(1)}.` : `Allowed, but filling it didn't work: ${why}. Call login_fill again once its sign-in page is open.`;
    }
  }
}

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);


function valuesOf(r: Row, s: Secret): Record<string, string> {
  if (r.type === "login") return { username: r.username ?? "", password: s.password ?? "" };
  return s.values ?? {};
}
