import { LOGIN_SOURCE_LABEL, siteMatches, siteOf, type Agent, type Approval, type LoginFillResult, type LoginRequest, type LoginSourceKind, type LoginSummary } from "@bubble-ai/core";
import type { Hub } from "./hub.ts";
import { shareOnDemand } from "./shared-computer.ts";

/**
 * Agents signing in to websites with a login from Bubble AI's own Vault (vault-items.ts) or the
 * person's password manager (connected on the Passwords screen). For a password manager Bubble AI keeps only its
 * access token: each password is read at the moment it's filled, goes straight to the agent's
 * computer, and is put into the page there only if the page is on the login's site. The agent hears
 * "filled", never the password. Who may use which login lives in the Vault's grants (`op:<id>`).
 */

/** A login as the password manager has it, without its secrets. */
export interface SourceLogin {
  id: string;
  title: string;
  site: string;
  username: string;
}

/** One password manager, opened with its token. */
export interface LoginSource {
  /** the vault Bubble AI reads from */
  vaultName: string;
  list(): Promise<SourceLogin[]>;
  secret(itemId: string): Promise<{ username: string; password: string; otp?: string }>;
}

/** Opens a password manager; throws a LoginError people can read when the token is wrong. */
export type LoginSourceOpener = (kind: LoginSourceKind, token: string) => Promise<LoginSource>;

export class LoginError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

interface Connection {
  kind: LoginSourceKind;
  token: string;
  vaultName: string;
  connectedBy: string;
  connectedAt: string;
}

const SOURCE_KEY = "logins.source";
/** how long the list from the password manager is reused */
const LIST_TTL_MS = 60_000;
/** after a yes, more fills of the same login (a sign-in spread over two pages) don't ask again */
const PASS_MS = 10 * 60_000;
const opRef = (itemId: string) => `op:${itemId}`;

/** 1Password, through a service account that can see a vault named "Agents" (or only one vault). */
export const openOnePassword: LoginSourceOpener = async (_kind, token) => {
  const sdk = await import("@1password/sdk");
  let client: Awaited<ReturnType<typeof sdk.createClient>>;
  try {
    client = await sdk.createClient({ auth: token, integrationName: "Bubble AI", integrationVersion: "1.0.0" });
  } catch (err) {
    throw new LoginError(`1Password didn't accept that token: ${(err as Error).message}`);
  }
  const vaults = await client.vaults.list();
  const vault = vaults.find((v) => v.title.trim().toLowerCase() === "agents") ?? (vaults.length === 1 ? vaults[0] : undefined);
  if (!vault)
    throw new LoginError(
      vaults.length ? `That token can see ${vaults.length} vaults but none is called “Agents”. Give the service account only the Agents vault.` : "That token can't see any vault. Give the service account read access to your Agents vault.",
    );
  const field = (item: { fields: { id: string; value: string }[] }, id: string) => item.fields.find((f) => f.id === id)?.value ?? "";
  return {
    vaultName: vault.title,
    async list() {
      const overviews = (await client.items.list(vault.id)).filter((i) => i.category === sdk.ItemCategory.Login);
      if (!overviews.length) return [];
      const full = await client.items.getAll(vault.id, overviews.map((i) => i.id));
      const out: SourceLogin[] = [];
      for (const r of full.individualResponses) {
        const item = r.content;
        if (!item) continue;
        const site = item.websites.map((w) => siteOf(w.url)).find((s): s is string => !!s);
        if (site) out.push({ id: item.id, title: item.title, site, username: field(item, "username") });
      }
      return out;
    },
    async secret(itemId) {
      const item = await client.items.get(vault.id, itemId);
      const otp = item.fields.find((f) => f.fieldType === sdk.ItemFieldType.Totp)?.details;
      const code = otp?.type === "Otp" ? otp.content.code : undefined;
      return { username: field(item, "username"), password: field(item, "password"), ...(code ? { otp: code } : {}) };
    },
  };
};

export class Logins {
  /** tests swap this for a fake password manager */
  open: LoginSourceOpener = openOnePassword;
  private sources = new Map<string, { token: string; source: Promise<LoginSource> }>();
  private lists = new Map<string, { at: number; logins: Promise<SourceLogin[]> }>();

  constructor(private hub: Hub) {}

  /** What the Passwords screen shows: the connected manager (never its token). */
  status(workspaceId: string) {
    const c = this.connection(workspaceId);
    return c ? { kind: c.kind, label: LOGIN_SOURCE_LABEL[c.kind], vaultName: c.vaultName, connectedBy: c.connectedBy, connectedAt: c.connectedAt } : null;
  }

  /** Check the token works and remember it. */
  async connect(workspaceId: string, userId: string, kind: LoginSourceKind, token: string) {
    const source = await this.open(kind, token.trim());
    const logins = await source.list();
    const c: Connection = { kind, token: token.trim(), vaultName: source.vaultName, connectedBy: userId, connectedAt: new Date().toISOString() };
    this.hub.store.setSetting(workspaceId, SOURCE_KEY, this.hub.secrets.pack(c));
    this.sources.set(workspaceId, { token: c.token, source: Promise.resolve(source) });
    this.lists.set(workspaceId, { at: Date.now(), logins: Promise.resolve(logins) });
    return { ...this.status(workspaceId)!, count: logins.length };
  }

  /** Startup: seal a token an earlier version saved as plain JSON. Returns how many were sealed. */
  sealSaved(): number {
    let n = 0;
    const rows = this.hub.store.db.prepare("SELECT workspace_id, value FROM workspace_settings WHERE key = ?").all(SOURCE_KEY) as { workspace_id: string; value: string }[];
    for (const r of rows) {
      const sealed = this.hub.secrets.sealPlain(r.value);
      if (sealed) {
        this.hub.store.setSetting(r.workspace_id, SOURCE_KEY, sealed);
        n++;
      }
    }
    return n;
  }

  disconnect(workspaceId: string) {
    this.hub.store.setSetting(workspaceId, SOURCE_KEY, null);
    this.hub.store.db.prepare("DELETE FROM vault_grants WHERE workspace_id = ? AND item_ref LIKE 'op:%'").run(workspaceId);
    this.hub.store.db.prepare("DELETE FROM vault_blocks WHERE workspace_id = ? AND item_ref LIKE 'op:%'").run(workspaceId);
    this.sources.delete(workspaceId);
    this.lists.delete(workspaceId);
  }

  /** The logins agents can use, with who may use each without asking. */
  async list(workspaceId: string, fresh = false): Promise<LoginSummary[]> {
    return (await this.sourceLogins(workspaceId, fresh)).map((l) => ({ ...l, always: this.hub.vaultItems.grants(workspaceId, opRef(l.id)).filter((g) => !g.until).map((g) => g.agentId) }));
  }

  /** Stop letting an agent use a login (for good or for the moment). */
  forget(workspaceId: string, itemId: string, agentId: string, by: string | null = null) {
    this.hub.vaultItems.revoke(workspaceId, opRef(itemId), itemId, agentId, { kind: by ? "user" : "system", id: by });
  }

  /**
   * An agent wants to sign in to `site` on its computer: fill it now if it may, else ask the
   * person who connected the password manager.
   */
  async request(agent: Agent, site: string, account: string | undefined, requestedBy: string | null): Promise<{ filled: LoginFillResult; login: LoginSummary } | { asked: string; login: LoginSummary } | { vault: { status: "filled" | "not_filled" | "asked"; message: string; approvalId?: string } }> {
    this.computerOf(agent);
    const want = siteOf(site);
    if (!want) throw new LoginError(`"${site}" isn't a website address`);
    // the Vault's own logins come first
    const found = this.hub.vaultItems.loginsFor(agent.workspaceId, want, account);
    // one a person said "No" to isn't offered; when that's all there is, say so
    const own = found.filter((l) => !l.blocked.includes(agent.id));
    if (found.length && !own.length) throw this.hub.vaultItems.refusal(`the ${found[0].name} login`);
    if (own.length > 1) throw new LoginError(`There are ${own.length} logins for ${want}: ${own.map((l) => l.username || l.name).join(", ")}. Call again with account set to one of them.`, 409);
    if (own.length === 1) return { vault: await this.hub.vaultItems.fillLogin(agent, own[0].id, requestedBy) };
    const c = this.connection(agent.workspaceId);
    if (!c) throw new LoginError(`There's no saved login for ${want}${account ? ` as ${account}` : ""}. Use computer_ask_human so the person signs in themselves, or ask them to add it in Passwords.`, 404);
    const all = await this.list(agent.workspaceId);
    let matches = all.filter((l) => siteMatches(want, l.site));
    if (account) matches = matches.filter((l) => l.username.toLowerCase() === account.trim().toLowerCase() || l.title.toLowerCase() === account.trim().toLowerCase());
    const refused = matches.find((l) => this.hub.vaultItems.blocked(agent.workspaceId, opRef(l.id), agent.id));
    matches = matches.filter((l) => !this.hub.vaultItems.blocked(agent.workspaceId, opRef(l.id), agent.id));
    if (refused && !matches.length) throw this.hub.vaultItems.refusal(`the ${refused.title} login`);
    if (!matches.length) throw new LoginError(`There's no saved login for ${want}${account ? ` as ${account}` : ""}. Use computer_ask_human so the person signs in themselves.`, 404);
    if (matches.length > 1) throw new LoginError(`There are ${matches.length} logins for ${want}: ${matches.map((l) => l.username || l.title).join(", ")}. Call again with account set to one of them.`, 409);
    const login = matches[0];
    if (this.allowed(agent, login)) return { filled: await this.fill(agent, login), login };
    const where = this.hub.whereIs(agent.id);
    if (!where) throw new LoginError("nobody to ask: this workspace has no owner", 409);
    const ask: LoginRequest = { itemId: login.id, title: login.title, site: login.site, username: login.username, source: c.kind, ownerId: c.connectedBy, requestedBy };
    const waiting = this.hub.store.db.prepare("SELECT id FROM approvals WHERE agent_id = ? AND status = 'pending' AND json_extract(login_json, '$.itemId') = ?").get(agent.id, login.id) as { id: string } | undefined;
    if (waiting) return { asked: waiting.id, login };
    const approval = this.hub.store.createApproval({ workspaceId: agent.workspaceId, agentId: agent.id, ...where, summary: `Use your ${login.title} login`, details: "", login: ask });
    this.hub.vaultItems.audit(agent.workspaceId, opRef(login.id), login.title, "asked", agent.id, { kind: "agent", id: agent.id }, `sign in to ${login.site}`);
    this.hub.postMessage({ ...where, author: { kind: "agent", id: agent.id }, body: `Can I use your ${login.title} login?`, parts: [{ type: "approval", approvalId: approval.id }], route: false });
    this.hub.broadcast(agent.workspaceId, { type: "approval", approval }, this.hub.audience(approval.channelId));
    return { asked: approval.id, login };
  }

  /**
   * The person answered: on yes, fill it right away (and remember "always"); either way the agent
   * hears about it where it asked. Returns the message for the agent.
   */
  async decide(a: Approval, approve: boolean, always: boolean, by: string | null = null): Promise<string> {
    const ask = a.login!;
    if (ask.source === "bubble") return this.hub.vaultItems.decide(a, approve, always, by ?? ask.ownerId);
    const agent = this.hub.store.agent(a.agentId);
    const who = { kind: by ? ("user" as const) : ("system" as const), id: by ?? ask.ownerId };
    if (!approve || !agent) {
      this.hub.vaultItems.audit(a.workspaceId, opRef(ask.itemId), ask.title, "denied", a.agentId, who);
      return `Not allowed: don't use the ${ask.title} login. If you still need to sign in, use computer_ask_human so the person does it.`;
    }
    // "always" is a standing grant; a plain yes lasts PASS_MS, kept in the database so a restart doesn't lose it
    this.hub.vaultItems.grant(a.workspaceId, opRef(ask.itemId), ask.title, agent.id, who, always ? undefined : PASS_MS);
    const login = (await this.list(a.workspaceId).catch(() => [])).find((l) => l.id === ask.itemId);
    if (!login) return `Allowed, but the ${ask.title} login is gone from the password manager now.`;
    try {
      return `Allowed. ${say(login, await this.fill(agent, login))}`;
    } catch (err) {
      const why = (err as Error).message.replace(/\.$/, "");
      // a problem with the page or computer can clear up; one with the setup (no VM, say) won't
      return err instanceof LoginError ? `Allowed, but ${why[0].toLowerCase()}${why.slice(1)}.` : `Allowed, but filling it didn't work: ${why}. Call login_fill again once its sign-in page is open.`;
    }
  }

  /** Read the secret now and put it in the page on the agent's computer. */
  async fill(agent: Agent, login: LoginSummary): Promise<LoginFillResult> {
    const comp = this.computerOf(agent);
    const secret = await (await this.source(agent.workspaceId)).secret(login.id);
    // hidden from chat, logs and memory from here on, should it turn up anywhere
    this.hub.vaultItems.passingThrough(agent.workspaceId, secret.password);
    const result = (await this.hub.computers.act(comp, { action: "fill_login", site: login.site, username: secret.username, password: secret.password, ...(secret.otp ? { otp: secret.otp } : {}) }, { kind: "agent", id: agent.id })) as LoginFillResult;
    if (result.filled.length) this.hub.computers.log(comp, { kind: "agent", id: agent.id }, `Used the ${login.title} login`);
    this.hub.vaultItems.audit(agent.workspaceId, opRef(login.id), login.title, "use", agent.id, { kind: "agent", id: agent.id }, result.filled.length ? `filled on ${login.site}` : "nothing filled");
    return result;
  }

  /**
   * A login's username and password, read from the password manager now and not kept: the Storage
   * mod signs in to a file server with it. `agentId`: the agent it's for, which must be allowed to
   * use that login (a person setting it up passes null).
   */
  async credentials(workspaceId: string, itemId: string, agentId: string | null): Promise<{ username: string; password: string }> {
    if (agentId && !this.hub.vaultItems.allowed(workspaceId, opRef(itemId), agentId)) throw new LoginError("That agent isn't allowed to use this login. Give it the login in Passwords first.", 403);
    const { username, password } = await (await this.source(workspaceId)).secret(itemId);
    this.hub.vaultItems.passingThrough(workspaceId, password);
    return { username, password };
  }

  /** What the agent hears after a fill, in a sentence. */
  say = say;

  private allowed(agent: Agent, login: LoginSummary) {
    return this.hub.vaultItems.allowed(agent.workspaceId, opRef(login.id), agent.id);
  }

  private computerOf(agent: Agent) {
    // its own VM, or the shared one it works on when it has none
    const comp = (agent.computerId ? this.hub.store.computer(agent.computerId) : null) ?? shareOnDemand(this.hub, agent.id);
    if (!comp || comp.kind !== "vm") throw new LoginError("Logins are filled in the browser on your own VM, and you don't have one. Use computer_ask_human so the person signs in.", 409);
    return comp;
  }

  private connection(workspaceId: string): Connection | null {
    // sealed with the hub's key; a value saved before that was plain JSON and still reads
    return this.hub.secrets.open<Connection>(this.hub.store.setting(workspaceId, SOURCE_KEY));
  }

  private source(workspaceId: string): Promise<LoginSource> {
    const c = this.connection(workspaceId);
    if (!c) return Promise.reject(new LoginError("No password manager is connected (Passwords).", 412));
    const cached = this.sources.get(workspaceId);
    if (cached && cached.token === c.token) return cached.source;
    const source = this.open(c.kind, c.token);
    this.sources.set(workspaceId, { token: c.token, source });
    source.catch(() => this.sources.delete(workspaceId));
    return source;
  }

  private async sourceLogins(workspaceId: string, fresh: boolean): Promise<SourceLogin[]> {
    if (!this.connection(workspaceId)) return [];
    const cached = this.lists.get(workspaceId);
    if (cached && !fresh && Date.now() - cached.at < LIST_TTL_MS) return cached.logins;
    const logins = this.source(workspaceId).then((s) => s.list());
    this.lists.set(workspaceId, { at: Date.now(), logins });
    logins.catch(() => this.lists.delete(workspaceId));
    return logins;
  }
}

function say(login: LoginSummary, r: LoginFillResult): string {
  if (r.wrongSite) return `Nothing was filled: the page open is on ${r.wrongSite}, not ${login.site}. Open ${login.site}'s sign-in page and call login_fill again.`;
  if (!r.filled.length) return `Nothing was filled: ${r.problem ?? "no sign-in boxes on the page"}. Open ${login.site}'s sign-in page and call login_fill again.`;
  const what = r.filled.length === 1 && r.filled[0] === "username" ? `filled the ${login.title} username${r.submitted ? " and went on" : ""}; if a password page comes next, call login_fill again` : `filled the ${login.title} login (${r.filled.join(", ")})${r.submitted ? " and pressed sign in" : ""}`;
  if (r.cleared) return `Bubble AI ${what}, but ${r.submitted ? "the page didn't move on" : r.problem ?? "nothing pressed sign in"}, so Bubble AI took the password back out. Take a screenshot: if it shows why, fix that and call login_fill again; otherwise use computer_ask_human.`;
  return `Bubble AI ${what}. Take a screenshot to check it worked.`;
}
