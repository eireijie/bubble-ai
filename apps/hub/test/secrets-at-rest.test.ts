import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { SecretBox } from "../src/secret-box.ts";

/** Tokens the hub keeps (password manager, connected apps) are encrypted on disk; old plain rows still read and get sealed at startup. */

let dir: string;
let hub: Hub;
let close: () => Promise<void>;
let ws: string;
let ownerId: string;

const TOKEN = "ops_SUPER_SECRET_service_token";
const raw = (sql: string, ...a: unknown[]) => hub.store.db.prepare(sql).get(...a) as Record<string, string | null>;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-secrets-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  await fetch(base + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) });
  ws = hub.store.firstWorkspace()!.id;
  ownerId = hub.store.db.prepare("SELECT id FROM users LIMIT 1").get()!["id" as never] as string;
});

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("SecretBox", () => {
  it("round-trips, never stores the plain text, and reads old plain JSON", () => {
    const box = new SecretBox();
    box.configure(dir);
    const packed = box.pack({ token: TOKEN });
    expect(packed.startsWith("v1:")).toBe(true);
    expect(packed).not.toContain(TOKEN);
    expect(box.open<{ token: string }>(packed)).toEqual({ token: TOKEN });
    expect(box.open<{ token: string }>(JSON.stringify({ token: TOKEN }))).toEqual({ token: TOKEN });
    expect(box.sealPlain(packed)).toBeNull();
    expect(box.open(box.sealPlain('{"a":1}'))).toEqual({ a: 1 });
    // a tampered value reads as nothing, never as garbage
    expect(box.open<unknown>(packed.slice(0, -4) + "AAAA")).toBeNull();
    // before it has a folder nothing is sealed
    expect(new SecretBox().pack({ a: 1 })).toBe('{"a":1}');
  });

  it("shares the Storage mod's key file (one key, mode 0600)", async () => {
    const st = await fs.stat(path.join(dir, "storage.key"));
    // Windows has no file modes to look at
    if (process.platform !== "win32") expect(st.mode & 0o777).toBe(0o600);
  });
});

describe("password-manager token", () => {
  it("is saved sealed", async () => {
    hub.logins.open = async () => ({ vaultName: "Home", list: async () => [] }) as any;
    await hub.logins.connect(ws, ownerId, "1password", TOKEN);
    const stored = raw("SELECT value FROM workspace_settings WHERE workspace_id = ? AND key = 'logins.source'", ws).value!;
    expect(stored.startsWith("v1:")).toBe(true);
    expect(stored).not.toContain(TOKEN);
    expect(hub.logins.status(ws)).toMatchObject({ kind: "1password", vaultName: "Home" });
    expect(JSON.stringify(hub.logins.status(ws))).not.toContain(TOKEN);
  });

  it("an old plain-JSON row still reads, and startup seals it", () => {
    const plain = JSON.stringify({ kind: "1password", token: TOKEN, vaultName: "Old", connectedBy: ownerId, connectedAt: "2026-01-01T00:00:00Z" });
    hub.store.setSetting(ws, "logins.source", plain);
    expect(hub.logins.status(ws)).toMatchObject({ vaultName: "Old" });
    expect(hub.logins.sealSaved()).toBe(1);
    const stored = raw("SELECT value FROM workspace_settings WHERE workspace_id = ? AND key = 'logins.source'", ws).value!;
    expect(stored.startsWith("v1:")).toBe(true);
    expect(stored).not.toContain(TOKEN);
    expect(hub.logins.status(ws)).toMatchObject({ vaultName: "Old" });
    expect(hub.logins.sealSaved()).toBe(0);
  });
});

describe("connected-app sign-ins", () => {
  it("are saved sealed, read back, and old plain rows are sealed at startup", () => {
    const c = hub.connectors.create(ws, ownerId, { name: "Notes", kind: "mcp-http", url: "https://mcp.example.com/mcp" } as any);
    const auth = hub.connectors.auth;
    const plain = JSON.stringify({ access_token: "at-PLAIN", refresh_token: "rt-PLAIN", token_type: "Bearer" });
    hub.store.db.prepare("INSERT INTO connector_auth (connector_id, required, tokens_json, client_json, updated_at) VALUES (?, 1, ?, ?, 'now')").run(c.id, plain, JSON.stringify({ client_id: "cid", client_secret: "cs-PLAIN" }));
    // an old row works before anything is migrated
    expect(auth.accessToken(c.id)).toBe("at-PLAIN");
    expect(auth.sealSaved()).toBe(2);
    const row = raw("SELECT tokens_json, client_json FROM connector_auth WHERE connector_id = ?", c.id);
    for (const v of [row.tokens_json!, row.client_json!]) expect(v.startsWith("v1:")).toBe(true);
    expect(row.tokens_json).not.toContain("at-PLAIN");
    expect(row.client_json).not.toContain("cs-PLAIN");
    expect(auth.accessToken(c.id)).toBe("at-PLAIN");
    expect(auth.status(c.id)).toMatchObject({ signedIn: true });
    // the device still gets a usable token
    expect(hub.connectors.specFor(c.id)).toMatchObject({ headers: { Authorization: "Bearer at-PLAIN" } });
    expect(auth.sealSaved()).toBe(0);
  });

  it("read as signed out when the hub's key can't open them (storage.key lost or replaced)", async () => {
    const c = hub.connectors.create(ws, ownerId, { name: "Calendar", kind: "mcp-http", url: "https://mcp.example.com/cal" } as any);
    const otherDir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-other-key-"));
    try {
      const other = new SecretBox();
      other.configure(otherDir);
      const sealedElsewhere = other.seal({ access_token: "at-OTHER", token_type: "Bearer" });
      hub.store.db.prepare("INSERT INTO connector_auth (connector_id, required, tokens_json, updated_at) VALUES (?, 1, ?, 'now')").run(c.id, sealedElsewhere);
      const auth = hub.connectors.auth;
      expect(auth.accessToken(c.id)).toBeNull();
      expect(auth.signedIn(c.id)).toBe(false);
      expect(auth.status(c.id)).toMatchObject({ required: true, signedIn: false });
    } finally {
      await fs.rm(otherDir, { recursive: true, force: true });
    }
  });
});


describe("provider model connections", () => {
  it("encrypts new keys and migrates old keys without losing run credentials", () => {
    const cid = hub.models.create({ workspaceId: ws, userId: ownerId, provider: "openai", kind: "key", label: "Synthetic", secret: { key: TOKEN } });
    const stored = () => raw("SELECT secret_json FROM model_connections WHERE id = ?", cid).secret_json!;
    expect(stored()).toMatch(/^v1:/);
    expect(stored()).not.toContain(TOKEN);
    expect(hub.models.credentialFor(cid)?.secret).toEqual({ key: TOKEN });
    hub.store.db.prepare("UPDATE model_connections SET secret_json = ? WHERE id = ?").run(JSON.stringify({ key: TOKEN }), cid);
    expect(hub.models.sealSaved()).toBe(1);
    expect(hub.models.sealSaved()).toBe(0);
    expect(stored()).toMatch(/^v1:/);
    expect(hub.models.secret(cid)).toEqual({ key: TOKEN });
    hub.models.replaceShared(cid, { key: "replacement-secret" }, null, null);
    expect(stored()).not.toContain("replacement-secret");
    hub.store.db.prepare("UPDATE model_connections SET secret_json = ? WHERE id = ?").run("v1:corrupt", cid);
    expect(hub.models.credentialFor(cid)).toBeNull();
    expect(hub.models.view(hub.models.row(cid)!, ownerId, [])).toMatchObject({ keyHint: null });
  });
});

describe("connector keys and headers", () => {
  it("are saved sealed, still reach the device, and old plain rows are sealed at startup", () => {
    const key = "ghp_SEALED_connector_value_1";
    const c = hub.connectors.create(ws, ownerId, { name: "GitHub key", kind: "secret", env: { GH_TOKEN: key } });
    const row = raw("SELECT env_json, headers_json FROM connectors WHERE id = ?", c.id);
    expect(row.env_json!.startsWith("v1:")).toBe(true);
    expect(row.env_json).not.toContain(key);
    expect(hub.connectors.values(c.id)).toEqual({ GH_TOKEN: key });
    expect(hub.connectors.specFor(c.id)).toMatchObject({ env: { GH_TOKEN: key } });
    // people see it masked
    expect(JSON.stringify(hub.connectors.get(c.id))).not.toContain(key);
    // a row an earlier version kept in plain text
    const h = hub.connectors.create(ws, ownerId, { name: "Docs", kind: "mcp-http", url: "https://docs.example.com/mcp", headers: { "X-Api-Key": "plain-header-SECRET" } } as any);
    hub.store.db.prepare("UPDATE connectors SET headers_json = ?, env_json = '{}' WHERE id = ?").run(JSON.stringify({ "X-Api-Key": "plain-header-SECRET" }), h.id);
    expect(hub.connectors.serverHeaders(h.id)).toEqual({ "X-Api-Key": "plain-header-SECRET" });
    expect(hub.connectors.sealSaved()).toBe(1);
    expect(raw("SELECT headers_json FROM connectors WHERE id = ?", h.id).headers_json).not.toContain("plain-header-SECRET");
    expect(hub.connectors.serverHeaders(h.id)).toEqual({ "X-Api-Key": "plain-header-SECRET" });
    expect(hub.connectors.sealSaved()).toBe(0);
    // and both are hidden wherever they'd be shown
    expect(hub.redact(ws, `token ${key} and plain-header-SECRET`)).toBe("token [hidden] and [hidden]");
  });
});

describe("Vault items", () => {
  it("are sealed with the same key, and old 'always' login lists become grants", () => {
    const item = hub.vaultItems.create(ws, ownerId, { type: "credential", name: "Stripe", values: { STRIPE_KEY: "sk_test_STRIPE_secret_9" }, hosts: ["api.stripe.com"] });
    const sealed = raw("SELECT sealed FROM vault_items WHERE id = ?", item.id).sealed!;
    expect(sealed.startsWith("v1:")).toBe(true);
    expect(sealed).not.toContain("sk_test_STRIPE_secret_9");
    expect(hub.redact(ws, "key=sk_test_STRIPE_secret_9")).toBe("key=[hidden]");
    // values sent back masked keep what was saved
    hub.vaultItems.update(ws, ownerId, item.id, { values: { STRIPE_KEY: "••••" } });
    expect(hub.redact(ws, "sk_test_STRIPE_secret_9")).toBe("[hidden]");
    const agent = hub.store.createAgent({ workspaceId: ws, handle: "keeper", name: "Keeper", harness: "custom" } as any);
    hub.store.setSetting(ws, "logins.always", JSON.stringify({ "op-item": [agent.id, "agt_gone"] }));
    expect(hub.vaultItems.adoptOldGrants()).toBe(1);
    expect(hub.vaultItems.allowed(ws, "op:op-item", agent.id)).toBe(true);
    expect(hub.store.setting(ws, "logins.always")).toBeNull();
  });
});
