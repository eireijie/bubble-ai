import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { hasEmbeddedCredentials, hasUserinfo, scrubCredentials, stripUserinfo } from "../src/url-userinfo.ts";
import { encryptBackup } from "../src/vault-transfer.ts";

/** A sign-in written into an address (https://user:secret@host) never lands in plain-text Vault metadata. */

const SECRET = "hunter2SECRET";
const BAD_URL = `https://alice:${SECRET}@example.com/login`;
const PCT_URL = "https://alice:p%40ss@example.com/login";
const SCHEMELESS = `alice:${SECRET}@example.com`;

interface Res { statusCode: number; body: string; json: () => any }
interface Box {
  app: FastifyInstance;
  hub: Hub;
  owner: string;
  member: string;
  ws: string;
  call: (method: string, url: string, token: string | null, body?: unknown) => Promise<Res>;
}

const dirs: string[] = [];
const boxes: Box[] = [];

async function makeBox(): Promise<Box> {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "bubble-vault-userinfo-"));
  dirs.push(base);
  const { app, hub } = await buildHub({ dataDir: path.join(base, "data"), setupCode: false });
  const call: Box["call"] = (method, url, token, body) =>
    app.inject({
      method: method as "GET",
      url,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      payload: body !== undefined ? JSON.stringify(body) : undefined,
    });
  const setup = (await call("POST", "/api/setup", null, { email: "me@example.com", name: "Me", password: "password123", features: "everything" })).json();
  const { code } = (await call("POST", "/api/invites", setup.token, { role: "member" })).json();
  const acc = await call("POST", "/api/invites/accept", null, { code, email: "member@example.com", name: "member", password: "password123" });
  expect(acc.statusCode, acc.body).toBe(200);
  const box = { app, hub, owner: setup.token as string, member: acc.json().token as string, ws: setup.workspace.id as string, call };
  boxes.push(box);
  return box;
}

afterAll(async () => {
  for (const b of boxes) await b.app.close();
  for (const d of dirs) await fsp.rm(d, { recursive: true, force: true });
});

const items = async (b: Box, token = b.owner) => (await b.call("GET", "/api/vault/items", token)).json().items as any[];
const login = (extra: Record<string, unknown>) => ({ type: "login", name: "Example", password: "pw-real", ...extra });

/** Every place the secret could show up for this box, as one string per place. */
async function surfaces(b: Box, agentId: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  out.ownerList = JSON.stringify(await b.call("GET", "/api/vault/items", b.owner).then((r) => r.json()));
  out.memberList = JSON.stringify(await b.call("GET", "/api/vault/items", b.member).then((r) => r.json()));
  out.audit = JSON.stringify(await b.call("GET", "/api/vault/audit", b.owner).then((r) => r.json()));
  out.history = JSON.stringify(b.hub.vaultItems.history(b.ws, undefined, 500));
  const list = await items(b);
  out.linkTargets = JSON.stringify((await b.call("GET", "/api/vault/link-targets", b.owner)).json());
  out.linkTargetsQ = JSON.stringify((await b.call("GET", "/api/vault/link-targets?q=example", b.owner)).json());
  out.linkTargetsMember = JSON.stringify((await b.call("GET", "/api/vault/link-targets?q=example&kind=password", b.member)).json());
  const linkRes: unknown[] = [];
  for (const i of list) linkRes.push((await b.call("GET", `/api/vault/links?ref=${encodeURIComponent(`vault://password/${i.id}`)}`, b.owner)).json());
  out.links = JSON.stringify(linkRes);
  const agent = b.hub.store.agent(agentId)!;
  out.forAgent = JSON.stringify(await b.hub.vaultItems.forAgent(agent));
  return out;
}

function expectClean(s: Record<string, string>) {
  for (const [where, text] of Object.entries(s)) {
    expect(text, where).not.toContain(SECRET);
    expect(text, where).not.toContain(`alice:${SECRET}`);
    expect(text, where).not.toMatch(/alice:/);
  }
}

describe("create and edit reject an address with a sign-in in it", () => {
  let b: Box;
  beforeAll(async () => {
    b = await makeBox();
  });

  it("rejects a login url, a schemeless url, a percent-encoded password, a site, and a name; nothing is stored", async () => {
    const bodies = [
      login({ url: BAD_URL }),
      login({ url: PCT_URL }),
      login({ url: SCHEMELESS }),
      login({ site: BAD_URL }),
      login({ site: SCHEMELESS }),
      login({ name: `Visit ${BAD_URL} now` }),
      { type: "note", name: `note ${BAD_URL}`, body: "x" },
      { type: "credential", name: "API", values: { K: "v" }, hosts: [BAD_URL] },
    ];
    for (const body of bodies) {
      const r = await b.call("POST", "/api/vault/items", b.owner, body);
      expect(r.statusCode, JSON.stringify(body) + r.body).toBeGreaterThanOrEqual(400);
      expect(r.statusCode).toBeLessThan(500);
      expect(r.json().error, r.body).toEqual(expect.any(String));
      expect(r.json().error.length).toBeGreaterThan(10);
      expect(r.body).not.toContain(SECRET);
    }
    expect(await items(b)).toEqual([]);
    expect(JSON.stringify(b.hub.vaultItems.history(b.ws, undefined, 500))).not.toContain(SECRET);
  });

  it("accepts the same login once the sign-in is taken out", async () => {
    const r = await b.call("POST", "/api/vault/items", b.owner, login({ url: "https://example.com/login" }));
    expect(r.statusCode, r.body).toBe(200);
  });

  it("rejects editing a clean login to carry one, and leaves it unchanged", async () => {
    const [it] = await items(b);
    const before = JSON.stringify(await items(b));
    for (const patch of [{ url: BAD_URL }, { site: BAD_URL }, { site: SCHEMELESS }, { name: `x ${BAD_URL}` }]) {
      const r = await b.call("PATCH", `/api/vault/items/${it.id}`, b.owner, patch);
      expect(r.statusCode, JSON.stringify(patch) + r.body).toBeGreaterThanOrEqual(400);
      expect(r.statusCode).toBeLessThan(500);
      expect(r.body).not.toContain(SECRET);
    }
    expect(JSON.stringify(await items(b))).toBe(before);
    expect(JSON.stringify(b.hub.vaultItems.history(b.ws, undefined, 500))).not.toContain(SECRET);
  });
});

describe("CSV import strips the sign-in", () => {
  it("dry run, import and update-duplicates never expose it anywhere", async () => {
    const b = await makeBox();
    const nodeId = (await b.call("POST", "/api/nodes", b.owner, { name: "box" })).json().node.id;
    const agentId = (await b.call("POST", "/api/agents", b.owner, { handle: "larry", name: "Larry", harness: "custom", nodeId, greet: "later" })).json().id;
    const csv = `name,url,username,password,note\n,${BAD_URL},alice,pw-real,\n`;

    const dry = await b.call("POST", "/api/vault/import/csv", b.owner, { csv, dryRun: true });
    expect(dry.statusCode, dry.body).toBe(200);
    expect(dry.body).not.toContain(SECRET);
    expect(dry.body).not.toContain("alice:");
    expect(dry.json().preview[0].name).toBe("example.com");
    expect(await items(b)).toEqual([]);

    const imp = await b.call("POST", "/api/vault/import/csv", b.owner, { csv });
    expect(imp.statusCode, imp.body).toBe(200);
    expect(imp.json()).toMatchObject({ created: 1 });
    expect(imp.body).not.toContain(SECRET);
    const list = await items(b);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: "example.com", url: "https://example.com/login", site: "example.com" });
    expectClean(await surfaces(b, agentId));

    // the same file again as an update matches the stripped item and adds no sign-in back
    const dup = await b.call("POST", "/api/vault/import/csv", b.owner, { csv, dryRun: true });
    expect(dup.json()).toMatchObject({ duplicates: 1 });
    expect(dup.body).not.toContain(SECRET);
    const upd = await b.call("POST", "/api/vault/import/csv", b.owner, { csv, duplicates: "update" });
    expect(upd.json()).toMatchObject({ created: 0, updated: 1 });
    expect(upd.body).not.toContain(SECRET);
    expect(await items(b)).toHaveLength(1);
    expect((await items(b))[0].url).toBe("https://example.com/login");
    expectClean(await surfaces(b, agentId));
    const rev = (await b.call("POST", `/api/vault/items/${list[0].id}/reveal`, b.owner)).json();
    expect(rev.password).toBe("pw-real");
  });

  it("strips schemeless and named rows too", async () => {
    const b = await makeBox();
    const csv = `name,url,username,password\nMy ${BAD_URL} bank,${SCHEMELESS}/x,alice,pw1\nPct,${PCT_URL},alice,pw2\n`;
    const dry = await b.call("POST", "/api/vault/import/csv", b.owner, { csv, dryRun: true });
    expect(dry.statusCode, dry.body).toBe(200);
    expect(dry.body).not.toContain(SECRET);
    expect(dry.body).not.toContain("p%40ss");
    const imp = await b.call("POST", "/api/vault/import/csv", b.owner, { csv });
    expect(imp.statusCode, imp.body).toBe(200);
    const all = JSON.stringify([await items(b), await b.call("GET", "/api/vault/audit", b.owner).then((r) => r.json())]);
    expect(all).not.toContain(SECRET);
    expect(all).not.toContain("p%40ss");
    expect(all).not.toContain("alice:");
  });
});

describe("encrypted backup import strips the sign-in", () => {
  it("url, site and name", async () => {
    const b = await makeBox();
    const nodeId = (await b.call("POST", "/api/nodes", b.owner, { name: "box" })).json().node.id;
    const agentId = (await b.call("POST", "/api/agents", b.owner, { handle: "larry", name: "Larry", harness: "custom", nodeId, greet: "later" })).json().id;
    const env = await encryptBackup(
      {
        items: [
          { type: "login", name: `Example ${BAD_URL}`, url: BAD_URL, site: BAD_URL, username: "alice", password: "pw-real" },
          { type: "credential", name: "API", values: { KEY: "k-1" }, hosts: [`alice:${SECRET}@api.example.com`, BAD_URL] },
        ],
      },
      "a long passphrase",
      { N: 2 ** 14 },
    );
    const file = JSON.stringify(env);
    const dry = await b.call("POST", "/api/vault/import/bubble", b.owner, { file, passphrase: "a long passphrase", dryRun: true });
    expect(dry.statusCode, dry.body).toBe(200);
    expect(dry.body).not.toContain(SECRET);
    expect(await items(b)).toEqual([]);
    const imp = await b.call("POST", "/api/vault/import/bubble", b.owner, { file, passphrase: "a long passphrase" });
    expect(imp.statusCode, imp.body).toBe(200);
    expect(imp.body).not.toContain(SECRET);
    const list = await items(b);
    expect(list).toHaveLength(2);
    expect(list.find((i) => i.type === "login")).toMatchObject({ url: "https://example.com/login", site: "example.com" });
    expectClean(await surfaces(b, agentId));
    // again, as a duplicate update
    const upd = await b.call("POST", "/api/vault/import/bubble", b.owner, { file, passphrase: "a long passphrase", duplicates: "update" });
    expect(upd.body).not.toContain(SECRET);
    expect(await items(b)).toHaveLength(2);
    expectClean(await surfaces(b, agentId));
  });
});

describe("rows an earlier build saved", () => {
  it("are scrubbed on read, and scrubSaved cleans them in the database", async () => {
    const b = await makeBox();
    const nodeId = (await b.call("POST", "/api/nodes", b.owner, { name: "box" })).json().node.id;
    const agentId = (await b.call("POST", "/api/agents", b.owner, { handle: "larry", name: "Larry", harness: "custom", nodeId, greet: "later" })).json().id;
    const now = new Date().toISOString();
    const sealed = b.hub.secrets.seal({ password: "pw-real" });
    b.hub.store.db
      .prepare("INSERT INTO vault_items (id, workspace_id, type, name, site, username, hosts_json, keys_json, sealed, created_by, created_at, updated_at, url, tags_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("legacy1", b.ws, "login", `Legacy ${BAD_URL}`, "example.com", "alice", "[]", "[]", sealed, null, now, now, BAD_URL, "[]");
    b.hub.store.db
      .prepare("INSERT INTO vault_audit (id, workspace_id, item_ref, item_name, action, agent_id, actor_kind, actor_id, detail, at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run("aud1", b.ws, "vault:legacy1", `Legacy ${BAD_URL}`, "create", null, "user", null, "", now);

    // before scrubSaved: reads already hide it
    const live = await b.call("GET", "/api/vault/items", b.owner);
    expect(live.body).not.toContain(SECRET);
    expect(live.json().items[0].url).toBe("https://example.com/login");
    const s1 = await surfaces(b, agentId);
    expect(s1.ownerList).not.toContain(SECRET);
    expect(s1.memberList).not.toContain(SECRET);
    expect(s1.audit).not.toContain(SECRET);
    expect(s1.history).not.toContain(SECRET);
    expect(s1.forAgent).not.toContain(SECRET);
    expect(s1.linkTargets).not.toContain(SECRET);
    expect(s1.links).not.toContain(SECRET);
    expect(JSON.stringify(b.hub.vaultItems.get(b.ws, "legacy1"))).not.toContain(SECRET);
    // ...but the database row still has it
    expect(JSON.stringify(b.hub.store.db.prepare("SELECT * FROM vault_items").all())).toContain(SECRET);

    expect(b.hub.vaultItems.scrubSaved()).toBe(1);
    const rows = JSON.stringify([b.hub.store.db.prepare("SELECT name, site, url FROM vault_items").all(), b.hub.store.db.prepare("SELECT item_name FROM vault_audit").all()]);
    expect(rows).not.toContain(SECRET);
    expectClean(await surfaces(b, agentId));
    expect(b.hub.vaultItems.get(b.ws, "legacy1")).toMatchObject({ url: "https://example.com/login", site: "example.com" });
    expect(b.hub.vaultItems.scrubSaved()).toBe(0);
  });
});

describe("legacy site and hosts with a sign-in", () => {
  // view() scrubs name and url but returns site/hosts as stored, so these leak until scrubSaved runs at startup
  it("reads hide a saved site and credential hosts even before scrubSaved", async () => {
    const b = await makeBox();
    const now = new Date().toISOString();
    const sealed = b.hub.secrets.seal({ password: "pw-real" });
    const ins = b.hub.store.db.prepare("INSERT INTO vault_items (id, workspace_id, type, name, site, username, hosts_json, keys_json, sealed, created_by, created_at, updated_at, url, tags_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    ins.run("legacyS", b.ws, "login", "Site", SCHEMELESS, "alice", "[]", "[]", sealed, null, now, now, null, "[]");
    ins.run("legacyH", b.ws, "credential", "Hosts", null, null, JSON.stringify([`alice:${SECRET}@api.example.com`]), '["KEY"]', sealed, null, now, now, null, "[]");
    const body = (await b.call("GET", "/api/vault/items", b.owner)).body;
    expect(body).not.toContain(SECRET);
    expect(JSON.stringify(await b.call("GET", "/api/vault/link-targets?kind=password", b.member).then((r) => r.json()))).not.toContain(SECRET);
    expect(b.hub.vaultItems.scrubSaved()).toBeGreaterThan(0);
    const after = JSON.stringify(b.hub.store.db.prepare("SELECT site, hosts_json FROM vault_items").all());
    expect(after).not.toContain(SECRET);
  });
});

describe("url-userinfo helpers", () => {
  it("hasUserinfo", () => {
    expect(hasUserinfo("https://user:secret@example.com/")).toBe(true);
    expect(hasUserinfo("http://user@host/")).toBe(true);
    expect(hasUserinfo("user:secret@example.com/path")).toBe(true);
    expect(hasUserinfo("https://user:p@ss@example.com/")).toBe(true);
    expect(hasUserinfo("https://example.com/")).toBe(false);
    expect(hasUserinfo("example.com/path")).toBe(false);
    expect(hasUserinfo("https://example.com/a@b")).toBe(false);
    expect(hasUserinfo("")).toBe(false);
    expect(hasUserinfo(null)).toBe(false);
    expect(hasUserinfo(undefined)).toBe(false);
  });

  it("stripUserinfo", () => {
    expect(stripUserinfo("https://user:secret@example.com/")).toBe("https://example.com/");
    expect(stripUserinfo("http://user@host/")).toBe("http://host/");
    expect(stripUserinfo("user:secret@example.com/path")).toBe("example.com/path");
    expect(stripUserinfo("https://user:p@ss@example.com/")).toBe("https://example.com/");
    expect(stripUserinfo("https://user:p%40ss@example.com/x?y=1#z")).toBe("https://example.com/x?y=1#z");
    expect(stripUserinfo("https://example.com/")).toBe("https://example.com/");
    expect(stripUserinfo("example.com")).toBe("example.com");
    expect(stripUserinfo("")).toBe("");
    expect(stripUserinfo(null)).toBeNull();
    expect(stripUserinfo(undefined)).toBeUndefined();
    for (const s of ["https://user:secret@example.com/", "user:secret@example.com/path", "https://user:p@ss@example.com/"]) {
      expect(stripUserinfo(s)).not.toMatch(/secret|ss@|user/);
    }
  });

  it("scrubCredentials and hasEmbeddedCredentials", () => {
    expect(scrubCredentials("go to https://user:secret@example.com/ now")).toBe("go to https://example.com/ now");
    expect(scrubCredentials("go to https://user:secret@example.com/ now")).not.toContain("secret");
    expect(scrubCredentials("go to https://user:secret@example.com/ now")).toContain("example.com");
    expect(scrubCredentials("a http://user@host/ b https://u:p@ss@h.com/")).not.toMatch(/user@|p@ss|u:p/);
    expect(scrubCredentials("mail me@example.com please")).toBe("mail me@example.com please");
    expect(scrubCredentials("https://example.com/")).toBe("https://example.com/");
    expect(scrubCredentials("")).toBe("");
    expect(scrubCredentials(null)).toBeNull();
    expect(scrubCredentials(undefined)).toBeUndefined();
    expect(hasEmbeddedCredentials("see https://u:p@example.com")).toBe(true);
    expect(hasEmbeddedCredentials("me@example.com")).toBe(false);
    expect(hasEmbeddedCredentials(null)).toBe(false);
  });
});
