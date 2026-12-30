import { BUILTIN_SKILLS, BUILTIN_SKILL_SLUGS, webAppKind, type WebAppKind, catalogConnector, connectorDoes, connectorSlug, fillTemplate, isMasked, maskSecret, type Connector, type ConnectorKind, type ConnectorSpec, type LinkedApps, type Skill, type SkillSource } from "@bubble-ai/core";
import { id, now } from "./auth.ts";
import type { Db } from "./db.ts";
import { ConnectorAuth } from "./connector-auth.ts";
import { SecretBox } from "./secret-box.ts";
import { hostOf } from "./redact.ts";

/**
 * Connectors (MCP servers and secrets agents can use) and skills (SKILL.md instructions agents
 * can follow), with which agents have each. SQL for both lives here, apart from the main store.
 */

type ConnectorRow = {
  id: string;
  workspace_id: string;
  name: string;
  kind: ConnectorKind;
  catalog_id: string | null;
  command: string | null;
  args_json: string;
  url: string | null;
  headers_json: string;
  env_json: string;
  enabled: number;
  all_agents: number;
  all_agents_at: string | null;
  node_id: string | null;
  created_by: string | null;
  created_at: string;
  hosts_json?: string;
};

export interface ConnectorInput {
  name: string;
  kind: ConnectorKind;
  catalogId?: string | null;
  command?: string | null;
  args?: string[];
  url?: string | null;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  enabled?: boolean;
  allAgents?: boolean;
  /** a command that lives on this device (see Connector.nodeId) */
  nodeId?: string | null;
  /** a key: hosts agents may send it to with vault_fetch, besides its catalog entry's */
  hosts?: string[];
}

/** How long a new app counts as just connected, for the one-time "You can now use …" line. */
export const RECENT_CONNECT_MS = 7 * 86_400_000;

/** A header value is a secret unless it only fills in `{{KEY}}`s (then the secret lives in env). */
const literalHeader = (v: string) => !/\{\{\s*[A-Za-z_]\w*\s*\}\}/.test(v);

/** Headers a catalog sign-in sets itself (GitHub's read-only switch): not secrets, shown as they are. */
const plainHeader = (catalogId: string | null, k: string, v: string) => {
  const s = catalogConnector(catalogId ?? "")?.signIn;
  return s?.via === "app" && s.headers?.[k] === v;
};

/** Values a catalog entry says aren't secret (a folder, a team ID, a URL). */
const plainFields = (catalogId: string | null) => new Set((catalogConnector(catalogId ?? "")?.fields ?? []).filter((f) => !f.secret).map((f) => f.key));

/** A command as a computer gets it, its values filled in. */
interface Running {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export class ConnectorStore {
  /** sign-ins to remote MCP servers */
  readonly auth: ConnectorAuth;
  /** what an app hub (Composio) last said about the apps inside it, by connector */
  readonly linked = new Map<string, LinkedApps>();
  /**
   * Whether this agent's harness runs on that device itself (so a command living there starts
   * for it directly). The hub sets this; without it, an agent placed on the device counts.
   */
  runsOn: (agentId: string, nodeId: string) => boolean = (agentId, nodeId) =>
    (this.db.prepare("SELECT node_id FROM agents WHERE id = ?").get(agentId) as { node_id: string | null } | undefined)?.node_id === nodeId;
  /** Whether this agent's AI app takes apps at a web address of this kind; one it doesn't take isn't its tool. The hub sets this. */
  takesWeb: (agentId: string, kind: WebAppKind) => boolean = () => true;
  /** Whether this agent has a VM for vault_run (its own, or the shared one). The hub sets this. */
  hasVm: (agentId: string) => boolean = () => false;

  /** A key's hosts for vault_fetch: its catalog entry's plus the ones people added. */
  private hostsOf(r: ConnectorRow): string[] {
    if (r.kind !== "secret") return [];
    const extra = JSON.parse(r.hosts_json ?? "[]") as string[];
    return [...new Set([...(catalogConnector(r.catalog_id ?? "")?.apiHosts ?? []), ...extra])];
  }

  /**
   * Whether an agent gets a key as plain text in its environment. Only when nothing else works: it
   * has no VM to run a command with it (vault_run) and the key names no host to send it to
   * (vault_fetch). Otherwise the key stays on the hub and the agent uses it through those tools.
   */
  private envVisible(agentId: string, r: ConnectorRow): boolean {
    return r.kind === "secret" && !this.hasVm(agentId) && !this.hostsOf(r).length;
  }

  /** A key the agent has, with its values: for vault_run and vault_fetch (`app:<id>`). Undefined when it doesn't have it. */
  keyFor(agentId: string, connectorId: string): { id: string; name: string; values: Record<string, string>; hosts: string[] } | undefined {
    const r = this.forAgentRows(agentId).find((x) => x.id === connectorId && x.enabled && x.kind === "secret");
    return r ? { id: r.id, name: r.name, values: this.envOf(r), hosts: this.hostsOf(r) } : undefined;
  }

  /** The agent's keys, each with whether it's in its environment as plain text. */
  keysFor(agentId: string): { id: string; name: string; keys: string[]; hosts: string[]; visible: boolean }[] {
    return this.forAgentRows(agentId)
      .filter((r) => r.enabled && r.kind === "secret")
      .map((r) => ({ id: r.id, name: r.name, keys: Object.keys(this.envOf(r)), hosts: this.hostsOf(r), visible: this.envVisible(agentId, r) }));
  }

  /** The agents that get a key as plain text (see envVisible). */
  private visibleTo(r: ConnectorRow): string[] {
    if (r.kind !== "secret" || !r.enabled) return [];
    const ids = r.all_agents ? (this.db.prepare("SELECT id FROM agents WHERE workspace_id = ? ORDER BY id").all(r.workspace_id) as { id: string }[]).map((a) => a.id) : this.agentIds(r.id);
    return ids.filter((a) => this.forAgentRows(a).some((x) => x.id === r.id) && this.envVisible(a, r));
  }

  constructor(readonly db: Db, readonly secrets: SecretBox = new SecretBox()) {
    this.auth = new ConnectorAuth(db, secrets);
  }

  /** A remote connector's address with its values filled in, as agents reach it. */
  serverUrl(connectorId: string): string | null {
    const r = this.row(connectorId);
    return r?.kind === "mcp-http" && r.url ? fillTemplate(r.url, this.envOf(r)) : null;
  }

  /** A connector's own values, secrets in the clear: for the hub itself (watches), never for an API answer. */
  values(connectorId: string): Record<string, string> | null {
    const r = this.row(connectorId);
    return r?.enabled ? this.envOf(r) : null;
  }

  /** The headers a remote connector sends, values filled in (no sign-in token). */
  serverHeaders(connectorId: string): Record<string, string> {
    const r = this.row(connectorId);
    if (!r) return {};
    const env = this.envOf(r);
    return Object.fromEntries(Object.entries(this.headersOf(r)).map(([k, v]) => [k, fillTemplate(v, env)]).filter(([, v]) => !/\{\{/.test(v)));
  }

  /** Before a run: refresh sign-ins to the agent's remote connectors that are about to expire. */
  async prepare(agentId: string) {
    const ids = this.forAgentRows(agentId)
      .filter((r) => r.enabled && r.kind === "mcp-http" && this.auth.signedIn(r.id))
      .map((r) => r.id);
    await Promise.all(ids.map((cid) => this.auth.fresh(cid, this.serverUrl(cid)!).catch(() => {})));
  }

  private agentIds(connectorId: string): string[] {
    return (this.db.prepare("SELECT agent_id FROM agent_connectors WHERE connector_id = ? ORDER BY agent_id").all(connectorId) as { agent_id: string }[]).map((r) => r.agent_id);
  }

  private row(connectorId: string) {
    return this.db.prepare("SELECT * FROM connectors WHERE id = ?").get(connectorId) as ConnectorRow | undefined;
  }

  /** As people see it: secret values masked. */
  private view(r: ConnectorRow): Connector {
    const env = this.envOf(r);
    const headers = this.headersOf(r);
    const plain = plainFields(r.catalog_id);
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      name: r.name,
      kind: r.kind,
      catalogId: r.catalog_id,
      command: r.command,
      args: JSON.parse(r.args_json),
      url: r.url,
      headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, literalHeader(v) && !plainHeader(r.catalog_id, k, v) ? maskSecret(v) : v])),
      // values a catalog entry says aren't secret (a folder, a team ID, a URL) are shown as they are
      env: Object.fromEntries(Object.entries(env).map(([k, v]) => [k, plain.has(k) ? v : maskSecret(v)])),
      enabled: !!r.enabled,
      auth: r.kind === "mcp-http" ? this.auth.status(r.id) : null,
      agentIds: this.agentIds(r.id),
      allAgents: !!r.all_agents,
      createdBy: r.created_by,
      createdAt: r.created_at,
      nodeId: r.node_id ?? null,
      ...(r.kind === "secret" ? { hosts: this.hostsOf(r), visibleTo: this.visibleTo(r) } : {}),
      ...(catalogConnector(r.catalog_id ?? "")?.appsPage ? { linkedApps: this.linked.get(r.id) ?? null } : {}),
    };
  }

  list(workspaceId: string): Connector[] {
    return (this.db.prepare("SELECT * FROM connectors WHERE workspace_id = ? ORDER BY created_at, rowid").all(workspaceId) as ConnectorRow[]).map((r) => this.view(r));
  }

  get(connectorId: string): Connector | undefined {
    const r = this.row(connectorId);
    return r && this.view(r);
  }

  byName(workspaceId: string, name: string) {
    return this.db.prepare("SELECT id FROM connectors WHERE workspace_id = ? AND lower(name) = lower(?)").get(workspaceId, name) as { id: string } | undefined;
  }

  create(workspaceId: string, by: string, c: ConnectorInput): Connector {
    const cid = id("conn");
    this.db
      .prepare(
        "INSERT INTO connectors (id, workspace_id, name, kind, catalog_id, command, args_json, url, headers_json, env_json, enabled, all_agents, all_agents_at, node_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        cid,
        workspaceId,
        c.name,
        c.kind,
        c.catalogId ?? null,
        c.kind === "mcp-stdio" ? (c.command ?? null) : null,
        JSON.stringify(c.kind === "mcp-stdio" ? (c.args ?? []) : []),
        c.kind === "mcp-http" ? (c.url ?? null) : null,
        this.secrets.pack(c.kind === "mcp-http" ? dropBlank(c.headers ?? {}) : {}),
        this.secrets.pack(dropBlank(c.env ?? {})),
        c.enabled === false ? 0 : 1,
        c.allAgents ? 1 : 0,
        c.allAgents ? now() : null,
        c.kind === "mcp-stdio" ? (c.nodeId ?? null) : null,
        by,
        now(),
      );
    if (c.kind === "secret" && c.hosts) this.setHosts(cid, c.hosts);
    this.version++;
    return this.get(cid)!;
  }

  /**
   * Change a connector. In `env` and `headers`, a masked value (as returned on read) keeps what
   * was saved; a key left out is removed. Saved secrets belong to the address or command they were
   * given for: when that changes they're gone, along with any sign-in, and only values sent with
   * the change are kept.
   */
  update(connectorId: string, patch: Partial<Omit<ConnectorInput, "kind" | "catalogId">>): Connector | undefined {
    const r = this.row(connectorId);
    if (!r) return undefined;
    const keep = (next: Record<string, string> | undefined, prev: Record<string, string>) =>
      next === undefined ? prev : dropBlank(Object.fromEntries(Object.entries(next).map(([k, v]) => [k, isMasked(v) ? (prev[k] ?? "") : v])));
    const savedEnv = this.envOf(r);
    const savedHeaders = this.headersOf(r);
    let env = keep(patch.env, savedEnv);
    let headers = keep(patch.headers, savedHeaders);
    // a `{{KEY}}` in the URL means a new value can move it too, so compare where it really goes
    const moved =
      r.kind === "mcp-http"
        ? fillTemplate(patch.url ?? r.url ?? "", env) !== fillTemplate(r.url ?? "", savedEnv)
        : r.kind === "mcp-stdio" && patch.command !== undefined && patch.command !== r.command;
    if (moved) {
      const plain = plainFields(r.catalog_id);
      env = keep(patch.env, Object.fromEntries(Object.entries(savedEnv).filter(([k]) => plain.has(k))));
      headers = keep(patch.headers, Object.fromEntries(Object.entries(savedHeaders).filter(([, v]) => !literalHeader(v))));
      this.auth.forget(connectorId);
    }
    this.db
      .prepare("UPDATE connectors SET name = ?, command = ?, args_json = ?, url = ?, headers_json = ?, env_json = ?, enabled = ?, all_agents = ?, all_agents_at = ?, node_id = ? WHERE id = ?")
      .run(
        patch.name ?? r.name,
        r.kind === "mcp-stdio" ? (patch.command ?? r.command) : null,
        r.kind === "mcp-stdio" && patch.args ? JSON.stringify(patch.args) : r.args_json,
        r.kind === "mcp-http" ? (patch.url ?? r.url) : null,
        this.secrets.pack(r.kind === "mcp-http" ? headers : {}),
        this.secrets.pack(env),
        patch.enabled === undefined ? r.enabled : patch.enabled ? 1 : 0,
        patch.allAgents === undefined ? r.all_agents : patch.allAgents ? 1 : 0,
        // turning "every agent" on is when they all got it
        patch.allAgents && !r.all_agents ? now() : r.all_agents_at,
        r.kind === "mcp-stdio" && patch.nodeId !== undefined ? patch.nodeId : r.node_id,
        connectorId,
      );
    if (r.kind === "mcp-stdio" && patch.nodeId !== undefined && patch.nodeId !== r.node_id) this.db.prepare("DELETE FROM device_tools WHERE connector_id = ?").run(connectorId);
    if (r.kind === "secret" && patch.hosts !== undefined) this.setHosts(connectorId, patch.hosts);
    this.version++;
    return this.get(connectorId);
  }

  /** What a command app would run with these values, as its computer gets it. */
  wouldRun(input: { command?: string | null; args?: string[]; env?: Record<string, string> }): Running {
    const env = dropBlank(input.env ?? {});
    return { command: fillTemplate(input.command ?? "", env), args: (input.args ?? []).map((a) => fillTemplate(a, env)), env };
  }

  /** The same for a change to one: null when it goes on running what it runs now, where it does. */
  wouldRunInstead(connectorId: string, patch: Partial<Pick<ConnectorInput, "command" | "args" | "env" | "nodeId">>): Running | null {
    const r = this.row(connectorId);
    if (r?.kind !== "mcp-stdio") return null;
    const saved = this.envOf(r);
    const env = patch.env ? Object.fromEntries(Object.entries(patch.env).map(([k, v]) => [k, isMasked(v) ? (saved[k] ?? "") : v])) : saved;
    const args = JSON.parse(r.args_json) as string[];
    const next = this.wouldRun({ command: patch.command ?? r.command, args: patch.args ?? args, env });
    const text = (s: Running) => JSON.stringify([s.command, s.args, Object.entries(s.env).sort(([a], [b]) => (a < b ? -1 : 1))]);
    const moves = patch.nodeId !== undefined && (patch.nodeId ?? null) !== (r.node_id ?? null);
    return !moves && text(next) === text(this.wouldRun({ command: r.command, args, env: saved })) ? null : next;
  }

  remove(connectorId: string) {
    this.db.prepare("DELETE FROM connectors WHERE id = ?").run(connectorId);
    this.version++;
  }

  /**
   * A connector's values and headers are sealed with the hub's key (secret-box.ts) like every other
   * secret it keeps; a row saved before that was plain JSON and still reads.
   */
  private envOf(r: ConnectorRow): Record<string, string> {
    return this.secrets.open<Record<string, string>>(r.env_json) ?? {};
  }

  private headersOf(r: ConnectorRow): Record<string, string> {
    return this.secrets.open<Record<string, string>>(r.headers_json) ?? {};
  }

  /** Startup: seal values and headers an earlier version saved as plain JSON. Returns how many rows changed. */
  sealSaved(): number {
    let n = 0;
    for (const r of this.db.prepare("SELECT id, env_json, headers_json FROM connectors").all() as { id: string; env_json: string; headers_json: string }[]) {
      const env = this.secrets.sealPlain(r.env_json);
      const headers = this.secrets.sealPlain(r.headers_json);
      if (!env && !headers) continue;
      this.db.prepare("UPDATE connectors SET env_json = ?, headers_json = ? WHERE id = ?").run(env ?? r.env_json, headers ?? r.headers_json, r.id);
      n++;
    }
    if (n) this.version++;
    return n;
  }

  /** A key's own hosts for vault_fetch ("api.example.com", "https://x.dev/v1", "*.example.com"); bad ones are dropped. */
  private setHosts(connectorId: string, hosts: string[]) {
    this.db.prepare("UPDATE connectors SET hosts_json = ? WHERE id = ?").run(JSON.stringify([...new Set(hosts.map(hostOf).filter((h): h is string => !!h))]), connectorId);
  }

  /** Bumped on every change, so the hub knows when to re-read the secret values it hides from chat. */
  version = 0;

  /**
   * The secret values a workspace's connectors hold (not the ones a catalog entry calls plain, nor
   * `{{KEY}}`-only headers), for the hub to hide wherever they'd otherwise be shown or saved.
   */
  secretValues(workspaceId: string): string[] {
    const out: string[] = [];
    for (const r of this.db.prepare("SELECT * FROM connectors WHERE workspace_id = ?").all(workspaceId) as ConnectorRow[]) {
      const plain = plainFields(r.catalog_id);
      for (const [k, v] of Object.entries(this.envOf(r))) if (!plain.has(k)) out.push(v);
      for (const [k, v] of Object.entries(this.headersOf(r))) if (literalHeader(v) && !plainHeader(r.catalog_id, k, v)) out.push(v.replace(/^(Bearer|Basic|Token)\s+/i, ""));
    }
    return out;
  }

  /**
   * The agent is moving to a device owned by `newOwner`, at `by`'s request. Secrets it was given only
   * go along if their owner is the one moving it, or owns the device: nobody gets someone else's
   * keys by moving an agent to their own computer.
   */
  leaveBehindOnMove(agentId: string, by: string, newOwner: string | null) {
    const given = this.db.prepare("SELECT c.* FROM connectors c JOIN agent_connectors g ON g.connector_id = c.id WHERE g.agent_id = ?").all(agentId) as ConnectorRow[];
    for (const r of given) if (this.rowHoldsSecrets(r) && r.created_by !== by && r.created_by !== newOwner) this.attach(r.id, agentId, false);
  }

  /** Give exactly these agents the connector. Ones that already had it keep when they got it. */
  setAgents(connectorId: string, agentIds: string[]) {
    this.db.transaction(() => {
      const want = new Set(agentIds);
      for (const a of this.agentIds(connectorId)) if (!want.has(a)) this.attach(connectorId, a, false);
      for (const a of want) this.attach(connectorId, a, true);
    })();
  }

  attach(connectorId: string, agentId: string, on: boolean) {
    if (on) this.db.prepare("INSERT OR IGNORE INTO agent_connectors (agent_id, connector_id, connected_at) VALUES (?, ?, ?)").run(agentId, connectorId, now());
    else {
      this.db.prepare("DELETE FROM agent_connectors WHERE agent_id = ? AND connector_id = ?").run(agentId, connectorId);
      // given again later, it's news again
      this.db.prepare("DELETE FROM connector_told WHERE agent_id = ? AND connector_id = ?").run(agentId, connectorId);
    }
  }

  /**
   * Connectors the agent has: given to it, or on for every agent in its workspace. One on for every
   * agent that holds secrets (values, a literal header, a sign-in) only reaches agents on its
   * creator's own devices (a VM counts as its device), like a model connection.
   */
  private forAgentRows(agentId: string): ConnectorRow[] {
    // Oldest first, and in the order they were made when two share a millisecond (Gmail and Calendar
    // from one sign-in usually do): without the tie-break these come out in id order, which is random,
    // so an agent's apps, and which of two same-named ones gets the "-2", could swap.
    const rows = this.db
      .prepare(
        "SELECT c.*, (SELECT role FROM memberships m WHERE m.workspace_id = c.workspace_id AND m.user_id = c.created_by) AS creator_role, c.id IN (SELECT connector_id FROM agent_connectors WHERE agent_id = ?) AS given FROM connectors c WHERE c.id IN (SELECT connector_id FROM agent_connectors WHERE agent_id = ?) OR (c.all_agents = 1 AND c.workspace_id = (SELECT workspace_id FROM agents WHERE id = ?)) ORDER BY c.created_at, c.rowid",
      )
      .all(agentId, agentId, agentId) as (ConnectorRow & { given: number; creator_role: string | null })[];
    const deviceOwner = (this.db.prepare("SELECT n.owner_id FROM agents a JOIN nodes n ON n.id = a.node_id WHERE a.id = ?").get(agentId) as { owner_id: string | null } | undefined)?.owner_id ?? null;
    const onCreatorsDevice = (r: ConnectorRow) => !!r.created_by && r.created_by === deviceOwner;
    return rows
      .filter((r) => {
        // a command only runs if an owner added it, or the person whose device it runs on (older ones may not be either)
        if (r.kind === "mcp-stdio" && r.creator_role !== "owner" && !onCreatorsDevice(r)) return false;
        if (r.given || onCreatorsDevice(r)) return true;
        // on for every agent: what runs or holds secrets stays on its creator's devices; a member's can't reach someone else's
        return !this.rowHoldsSecrets(r) && (!deviceOwner || (r.creator_role === "owner" && r.kind !== "mcp-stdio"));
      })
      .map(({ given: _given, creator_role: _role, ...r }) => r);
  }

  /** Whether a connector carries anything secret: a value, a header that isn't only `{{KEY}}`s, or a sign-in. */
  holdsSecrets(connectorId: string): boolean {
    const r = this.row(connectorId);
    return !!r && this.rowHoldsSecrets(r);
  }

  private rowHoldsSecrets(r: ConnectorRow): boolean {
    if (Object.keys(this.envOf(r)).length) return true;
    if (Object.values(this.headersOf(r)).some(literalHeader)) return true;
    // any saved sign-in counts, even one this hub can't open (storage.key replaced): erring towards
    // "holds secrets" keeps the connector on its creator's devices until it's signed in again
    return !!this.db.prepare("SELECT 1 FROM connector_auth WHERE connector_id = ? AND tokens_json IS NOT NULL").get(r.id);
  }

  /** The agent's enabled connectors, as people see them. */
  forAgent(agentId: string): Connector[] {
    return this.forAgentRows(agentId)
      .filter((r) => r.enabled)
      .map((r) => this.view(r));
  }

  /**
   * The agent's enabled connectors that run where it does, resolved for its device: `{{KEY}}`s
   * filled, secrets in the clear. A command living on another device isn't among them (see deviceRows),
   * nor an app at a web address that its AI app doesn't take, so that app's token stays here.
   */
  specsFor(agentId: string): ConnectorSpec[] {
    const slugs = this.slugs(agentId);
    // a key only goes along as plain text when the agent has no other way to use it
    return this.localRows(agentId)
      .filter((r) => r.kind !== "secret" || this.envVisible(agentId, r))
      .map((r) => this.specOf(r, slugs.get(r.id)!));
  }

  private localRows(agentId: string): ConnectorRow[] {
    return this.forAgentRows(agentId).filter((r) => r.enabled && this.reaches(agentId, r) && (r.kind !== "mcp-stdio" || !r.node_id || this.runsOn(agentId, r.node_id)));
  }

  private reaches(agentId: string, r: ConnectorRow): boolean {
    return r.kind !== "mcp-http" || this.takesWeb(agentId, webAppKind(fillTemplate(r.url ?? "", this.envOf(r))));
  }

  /** The agent's MCP name for each of its connectors ("github", "notes-2"), the same in every list. */
  private slugs(agentId: string): Map<string, string> {
    const used = new Set<string>();
    const out = new Map<string, string>();
    for (const r of this.forAgentRows(agentId).filter((x) => x.enabled)) {
      let name = connectorSlug(r.name);
      for (let i = 2; used.has(name); i++) name = `${connectorSlug(r.name)}-${i}`;
      used.add(name);
      out.set(r.id, name);
    }
    return out;
  }

  /** One connector resolved for the device it runs on. */
  specFor(connectorId: string): ConnectorSpec | null {
    const r = this.row(connectorId);
    return r ? this.specOf(r, connectorSlug(r.name)) : null;
  }

  /**
   * The agent's enabled commands that live on another device: it reaches their tools through the
   * hub (DeviceApps), with its own name for each.
   */
  deviceRows(agentId: string): { id: string; name: string; title: string; nodeId: string; catalogId: string | null; createdBy: string | null }[] {
    const slugs = this.slugs(agentId);
    return this.forAgentRows(agentId)
      .filter((r) => r.enabled && r.kind === "mcp-stdio" && r.node_id && !this.runsOn(agentId, r.node_id))
      .map((r) => ({ id: r.id, name: slugs.get(r.id)!, title: r.name, nodeId: r.node_id!, catalogId: r.catalog_id, createdBy: r.created_by }));
  }

  /** Connectors that live on this device (enabled commands), for it to list and run. */
  onDevice(nodeId: string): string[] {
    return (this.db.prepare("SELECT id FROM connectors WHERE node_id = ? AND kind = 'mcp-stdio' AND enabled = 1 ORDER BY created_at, rowid").all(nodeId) as { id: string }[]).map((r) => r.id);
  }

  private specOf(r: ConnectorRow, name: string): ConnectorSpec {
    const env = this.envOf(r);
      if (r.kind === "mcp-stdio") return { name, kind: r.kind, command: fillTemplate(r.command ?? "", env), args: (JSON.parse(r.args_json) as string[]).map((a) => fillTemplate(a, env)), env };
      if (r.kind === "mcp-http") {
        const headers = Object.fromEntries(
          Object.entries(this.headersOf(r))
            .map(([k, v]) => [k, fillTemplate(v, env)] as const)
            // a header whose only value was optional and left empty isn't sent
            .filter(([, v]) => !/\{\{\s*[A-Za-z_]\w*\s*\}\}/.test(v) && v.replace(/^Bearer\s*/i, "").trim() !== ""),
        );
        // signed in: the access token goes along, unless someone set their own Authorization header
        const token = this.auth.accessToken(r.id);
        if (token && !Object.keys(headers).some((k) => k.toLowerCase() === "authorization")) headers.Authorization = `Bearer ${token}`;
        return { name, kind: r.kind, url: fillTemplate(r.url ?? "", env), headers };
      }
    return { name, kind: r.kind, env };
  }

  /**
   * The agent's apps, one line each saying what it does and how to reach it, for its prompt (and
   * the connected_apps tool). `devices` are its apps living on other devices (DeviceApps.forAgent).
   */
  appLines(agentId: string, devices: DeviceAppLine[] = []): string[] {
    const slugs = this.slugs(agentId);
    const local = this.localRows(agentId).map((r) => {
      const name = slugs.get(r.id)!;
      const does = connectorDoes(r.catalog_id);
      const label = oneLine(r.name) === name ? name : `${oneLine(r.name)} (${name})`;
      if (r.kind === "secret") {
        const keys = Object.keys(this.envOf(r));
        if (this.envVisible(agentId, r)) return `- ${label}: ${does ? `${does} ` : ""}A key in your environment: ${keys.join(", ")}.`;
        const hosts = this.hostsOf(r);
        const ways = [this.hasVm(agentId) ? `vault_run (item "app:${r.id}", as ${keys.map((k) => "$" + k).join(", ")})` : "", hosts.length ? `vault_fetch (item "app:${r.id}", ${keys.map((k) => "{{" + k + "}}").join(", ")} in a header, only to ${hosts.join(", ")})` : ""].filter(Boolean);
        return `- ${label}: ${does ? `${does} ` : ""}A key kept in the Vault, not in your environment: use it with ${ways.join(" or ")}.`;
      }
      const linked = this.linked.get(r.id);
      const hub = linked?.picked === false ? ` No apps are picked inside ${oneLine(r.name)} yet; if a task needs one, ask them to pick it on ${oneLine(r.name)}'s page.` : linked?.picked && linked.names.length ? ` Apps picked there: ${linked.names.slice(0, 12).join(", ")}.` : "";
      return `- ${label}: ${does ?? "Tools from an MCP server your owner added."}${hub} Its tools are named mcp__${name}__… (or ${name}.…, depending on your harness).`;
    });
    const remote = devices.map((d) => {
      const does = connectorDoes(d.catalogId);
      const label = `${oneLine(d.title)} (${d.name}, on ${oneLine(d.device)})`;
      if (d.unavailable) return `- ${label}: ${does ? `${does} ` : ""}${d.unavailable}`;
      const tools = d.tools.slice(0, 15).map((t) => t.name);
      return `- ${label}: ${does ? `${does} ` : ""}It lives on ${oneLine(d.device)}, so call its tools with device_app_call (app "${d.name}")${tools.length ? `: ${tools.join(", ")}${d.tools.length > tools.length ? ", …" : ""}` : "; list them with device_apps"}.`;
    });
    return [...local, ...remote];
  }

  /** The agent's apps for its prompt: what each does and how to reach it. */
  promptSection(agentId: string, devices: DeviceAppLine[] = []): string {
    const lines = this.appLines(agentId, devices);
    if (!lines.length) return "";
    return [`## Your connected apps`, `Your owner connected these for you. Use them when they fit the task; never print secret values.`, ...lines].join("\n");
  }

  /**
   * Apps the agent got since it last ran (given to it, or turned on for every agent, after it was
   * made and within RECENT_CONNECT_MS), that it hasn't been told about: for a one-time line.
   */
  recentlyConnected(agentId: string, at = Date.now()): { ids: string[]; line: string } {
    const agent = this.db.prepare("SELECT created_at FROM agents WHERE id = ?").get(agentId) as { created_at: string } | undefined;
    if (!agent) return { ids: [], line: "" };
    const given = new Map((this.db.prepare("SELECT connector_id, connected_at FROM agent_connectors WHERE agent_id = ?").all(agentId) as { connector_id: string; connected_at: string | null }[]).map((r) => [r.connector_id, r.connected_at]));
    const told = new Set((this.db.prepare("SELECT connector_id FROM connector_told WHERE agent_id = ?").all(agentId) as { connector_id: string }[]).map((r) => r.connector_id));
    const born = Date.parse(agent.created_at);
    const fresh = this.forAgentRows(agentId).filter((r) => {
      if (!r.enabled || told.has(r.id) || !this.reaches(agentId, r)) return false;
      const since = [given.get(r.id), r.all_agents ? r.all_agents_at : null].filter((x): x is string => !!x).map(Date.parse);
      const t = since.length ? Math.min(...since) : NaN;
      return t > born && at - t < RECENT_CONNECT_MS;
    });
    if (!fresh.length) return { ids: [], line: "" };
    const what = fresh.map((r) => {
      const does = connectorDoes(r.catalog_id);
      return `${oneLine(r.name)}${does ? `: ${does.charAt(0).toLowerCase()}${does.slice(1)}` : "."}`;
    });
    return { ids: fresh.map((r) => r.id), line: `Recently connected: You can now use ${what.join(" You can now use ")}` };
  }

  /** The agent was told about these apps (its run's prompt had the line). */
  markTold(agentId: string, connectorIds: string[]) {
    const ins = this.db.prepare("INSERT OR IGNORE INTO connector_told (agent_id, connector_id, told_at) VALUES (?, ?, ?)");
    for (const c of connectorIds) ins.run(agentId, c, now());
  }
}

/** A device-local app as the prompt lists it. */
export interface DeviceAppLine {
  name: string;
  title: string;
  device: string;
  catalogId: string | null;
  unavailable: string | null;
  tools: { name: string }[];
}

type SkillRow = {
  id: string;
  workspace_id: string;
  name: string;
  slug: string;
  description: string;
  source: SkillSource;
  catalog_id: string | null;
  tags_json: string;
  content: string;
  all_agents: number;
  learned_by: string | null;
  uses: number;
  last_used_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

/** How many skills one agent can learn. */
export const MAX_LEARNED = 200;

export class SkillStore {
  constructor(readonly db: Db) {}

  private view(r: SkillRow): Skill {
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      name: r.name,
      slug: r.slug,
      description: r.description,
      source: r.source,
      catalogId: r.catalog_id,
      tags: JSON.parse(r.tags_json),
      content: r.content,
      agentIds: (this.db.prepare("SELECT agent_id FROM agent_skills WHERE skill_id = ? ORDER BY agent_id").all(r.id) as { agent_id: string }[]).map((x) => x.agent_id),
      allAgents: !!r.all_agents,
      learnedBy: r.learned_by,
      uses: r.uses,
      lastUsedAt: r.last_used_at,
      createdBy: r.created_by,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  list(workspaceId: string): Skill[] {
    return (this.db.prepare("SELECT * FROM skills WHERE workspace_id = ? ORDER BY name COLLATE NOCASE").all(workspaceId) as SkillRow[]).map((r) => this.view(r));
  }

  get(skillId: string): Skill | undefined {
    const r = this.db.prepare("SELECT * FROM skills WHERE id = ?").get(skillId) as SkillRow | undefined;
    return r && this.view(r);
  }

  byCatalog(workspaceId: string, catalogId: string): Skill | undefined {
    const r = this.db.prepare("SELECT * FROM skills WHERE workspace_id = ? AND catalog_id = ?").get(workspaceId, catalogId) as SkillRow | undefined;
    return r && this.view(r);
  }

  /** A slug not yet used in the workspace (nor in `reserved`, names "/" already means something else by). */
  freeSlug(workspaceId: string, base: string, reserved: Iterable<string> = []): string {
    const taken = new Set([...BUILTIN_SKILL_SLUGS, ...reserved, ...(this.db.prepare("SELECT slug FROM skills WHERE workspace_id = ?").all(workspaceId) as { slug: string }[]).map((r) => r.slug)]);
    let s = base;
    for (let i = 2; taken.has(s); i++) s = `${base}-${i}`;
    return s;
  }

  create(
    workspaceId: string,
    by: string | null,
    s: { name: string; slug: string; description: string; source: SkillSource; catalogId?: string | null; tags?: string[]; content: string; allAgents?: boolean; learnedBy?: string | null },
  ): Skill {
    const sid = id("skill");
    const ts = now();
    this.db
      .prepare("INSERT INTO skills (id, workspace_id, name, slug, description, source, catalog_id, tags_json, content, all_agents, learned_by, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(sid, workspaceId, s.name, s.slug, s.description, s.source, s.catalogId ?? null, JSON.stringify(s.tags ?? []), s.content, s.allAgents ? 1 : 0, s.learnedBy ?? null, by, ts, ts);
    return this.get(sid)!;
  }

  update(skillId: string, patch: Partial<{ name: string; description: string; tags: string[]; content: string; allAgents: boolean }>): Skill | undefined {
    const s = this.get(skillId);
    if (!s) return undefined;
    this.db
      .prepare("UPDATE skills SET name = ?, description = ?, tags_json = ?, content = ?, all_agents = ?, updated_at = ? WHERE id = ?")
      .run(patch.name ?? s.name, patch.description ?? s.description, JSON.stringify(patch.tags ?? s.tags), patch.content ?? s.content, (patch.allAgents ?? s.allAgents) ? 1 : 0, now(), skillId);
    return this.get(skillId);
  }

  /** A run read the skill: count it. */
  used(skillId: string) {
    this.db.prepare("UPDATE skills SET uses = uses + 1, last_used_at = ? WHERE id = ?").run(now(), skillId);
  }

  bySlug(workspaceId: string, slug: string): Skill | undefined {
    const r = this.db.prepare("SELECT * FROM skills WHERE workspace_id = ? AND slug = ?").get(workspaceId, slug) as SkillRow | undefined;
    return r && this.view(r);
  }

  /** The skills an agent learned. */
  learnedBy(workspaceId: string, agentId: string): Skill[] {
    return (this.db.prepare("SELECT * FROM skills WHERE workspace_id = ? AND source = 'learned' AND learned_by = ? ORDER BY created_at, rowid").all(workspaceId, agentId) as SkillRow[]).map((r) => this.view(r));
  }

  /** Every-agent skills in the workspace. */
  allAgentsIn(workspaceId: string): Skill[] {
    return (this.db.prepare("SELECT * FROM skills WHERE workspace_id = ? AND all_agents = 1 ORDER BY name COLLATE NOCASE").all(workspaceId) as SkillRow[]).map((r) => this.view(r));
  }

  remove(skillId: string) {
    this.db.prepare("DELETE FROM skills WHERE id = ?").run(skillId);
  }

  attach(skillId: string, agentId: string, on: boolean) {
    if (on) this.db.prepare("INSERT OR IGNORE INTO agent_skills (agent_id, skill_id) VALUES (?, ?)").run(agentId, skillId);
    else this.db.prepare("DELETE FROM agent_skills WHERE agent_id = ? AND skill_id = ?").run(agentId, skillId);
  }

  /** The agent's skills: given to it, or on for every agent in its workspace. */
  forAgent(agentId: string): Skill[] {
    return (
      this.db
        .prepare(
          "SELECT s.* FROM skills s WHERE s.id IN (SELECT skill_id FROM agent_skills WHERE agent_id = ?) OR (s.all_agents = 1 AND s.workspace_id = (SELECT workspace_id FROM agents WHERE id = ?)) ORDER BY s.name COLLATE NOCASE",
        )
        .all(agentId, agentId) as SkillRow[]
    ).map((r) => this.view(r));
  }

  /**
   * The agent's skills, built-in ones first, for its prompt: what each is for and where to read it.
   * With `learn`, it's also asked to save how it did things it'll likely be asked to do again.
   */
  promptSection(agentId: string, opts: { learn?: boolean } = {}): string {
    const skills = [...BUILTIN_SKILLS.map((s) => ({ name: s.name, slug: s.id, description: s.description })), ...this.forAgent(agentId)];
    return [
      `## Your skills`,
      `You have these skills: step-by-step instructions for kinds of work. When a request matches one, read its SKILL.md first (memory_read) and follow it.`,
      ...skills.map((s) => `- ${oneLine(s.name)} (me/skills/${s.slug}/SKILL.md): ${oneLine(s.description)}`),
      opts.learn ? `\n${LEARN_NOTE}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
}

/** Text on one line, so a name or description can't add lines of its own to a prompt. */
const oneLine = (s: string) => s.replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ").trim();

/** How agents learn skills on their own (when the workspace has that on). */
export const LEARN_NOTE =
  "After you finish a task you'd likely be asked to do again (several steps, a particular site or app, the person's preferences), save how with skill_save: short numbered steps with the specifics that mattered and where to stop and ask a person. Before a task, if one of your skills fits, read it and follow it; if the steps changed, save it again under the same name. Never save one-off answers or anything secret (passwords, keys, card numbers).";

// in core, so a recorder can ask the same before anything leaves the page
export { holdsKey, holdsSecret } from "@bubble-ai/core";

function dropBlank(o: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(o).filter(([k, v]) => k.trim() && v !== ""));
}
