import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { cleanSavedName, hasEmbeddedCredentials, hasUserinfo, HIDDEN, safeApproval, safeName, scrubCredentials, stripUserinfo } from "../src/url-userinfo.ts";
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

// ---------------------------------------------------------------------------------------------------------
// Forms the URL parser reads as a sign-in even though they don't look like `https://user:pw@host`.
// The marker is distinct from the older tests' secret; `leaks` catches the user and any piece of the password.

const MARK = "SECRETxyz";
const FORMS: Record<string, string> = {
  "one slash": `https:/alice:${MARK}@example.com`,
  "no slash": `https:alice:${MARK}@example.com`,
  "http one slash": `http:/alice:${MARK}@example.com`,
  backslash: `https:\\alice:${MARK}@example.com`,
  "three slashes": `https:///alice:${MARK}@example.com`,
  "space in password": "https://alice:SEC RETxyz@example.com",
  "tab in password": "https://alice:SEC\tRETxyz@example.com",
  "percent-encoded": "https://alice:SEC%20RETxyz@example.com",
};
const FORM_LIST = Object.entries(FORMS);
const leaks = (text: string) => /alice|RETxyz|SEC%20|SEC RET|SEC\tRET/.test(text);
const expectNoLeak = (s: Record<string, string>) => {
  for (const [where, text] of Object.entries(s)) expect(leaks(text), `${where}: ${text.slice(0, 300)}`).toBe(false);
};
const dbDump = (b: Box) => JSON.stringify([b.hub.store.db.prepare("SELECT * FROM vault_items").all(), b.hub.store.db.prepare("SELECT * FROM vault_audit").all()]);
const cell = (v: string) => `"${v.replace(/"/g, '""')}"`;
const ENC = { passphrase: "a long passphrase" };
const encFile = async (list: unknown[]) => JSON.stringify(await encryptBackup({ items: list as any }, ENC.passphrase, { N: 2 ** 14 }));
const agentFor = async (b: Box) => {
  const nodeId = (await b.call("POST", "/api/nodes", b.owner, { name: "box" })).json().node.id;
  return (await b.call("POST", "/api/agents", b.owner, { handle: "larry", name: "Larry", harness: "custom", nodeId, greet: "later" })).json().id as string;
};

describe("create rejects every parser form of a sign-in", () => {
  let b: Box;
  beforeAll(async () => {
    b = await makeBox();
  });
  for (const [label, form] of FORM_LIST) {
    it(`${label}: as url, as site, inside a name`, async () => {
      const bodies = [login({ url: form, site: "example.com" }), login({ site: form }), login({ name: `Bank <form> login ${form}` }), login({ name: `Bank ${form} login`, url: "https://example.com/" })];
      for (const body of bodies) {
        const r = await b.call("POST", "/api/vault/items", b.owner, body);
        expect(r.statusCode, JSON.stringify(body) + r.body).toBeGreaterThanOrEqual(400);
        expect(r.statusCode, r.body).toBeLessThan(500);
        expect(r.json().error, r.body).toEqual(expect.any(String));
        expect(leaks(r.body), r.body).toBe(false);
      }
      expect(await items(b)).toEqual([]);
      expect(leaks(JSON.stringify(b.hub.vaultItems.history(b.ws, undefined, 500)))).toBe(false);
      expect(leaks(dbDump(b))).toBe(false);
    });
  }
});

describe("edit rejects every parser form of a sign-in", () => {
  it("url, site and name leave the clean login unchanged", async () => {
    const b = await makeBox();
    const made = await b.call("POST", "/api/vault/items", b.owner, login({ url: "https://example.com/login", site: "example.com" }));
    expect(made.statusCode, made.body).toBe(200);
    const [it] = await items(b);
    const before = JSON.stringify(await items(b));
    for (const [label, form] of FORM_LIST) {
      for (const patch of [{ url: form }, { site: form }, { name: `Bank <form> login ${form}` }]) {
        const r = await b.call("PATCH", `/api/vault/items/${it.id}`, b.owner, patch);
        expect(r.statusCode, `${label} ${JSON.stringify(patch)} ${r.body}`).toBeGreaterThanOrEqual(400);
        expect(r.statusCode, r.body).toBeLessThan(500);
        expect(leaks(r.body), r.body).toBe(false);
      }
    }
    expect(JSON.stringify(await items(b))).toBe(before);
    expect(leaks(JSON.stringify(b.hub.vaultItems.history(b.ws, undefined, 500)))).toBe(false);
    expect(leaks(dbDump(b))).toBe(false);
  });
});

describe("CSV import strips every parser form", () => {
  for (const [label, form] of FORM_LIST) {
    it(`${label}: url column and name column; dry run, import, update`, async () => {
      const b = await makeBox();
      const agentId = await agentFor(b);
      const csv = `name,url,username,password\n,${cell(form)},bob,pw-1\n${cell(`Bank ${form} login`)},https://other.example.org/,bob,pw-2\n`;
      const dry = await b.call("POST", "/api/vault/import/csv", b.owner, { csv, dryRun: true });
      expect(dry.statusCode, dry.body).toBe(200);
      expect(leaks(dry.body), dry.body).toBe(false);
      expect(await items(b)).toEqual([]);
      const imp = await b.call("POST", "/api/vault/import/csv", b.owner, { csv });
      expect(imp.statusCode, imp.body).toBe(200);
      expect(leaks(imp.body), imp.body).toBe(false);
      const upd = await b.call("POST", "/api/vault/import/csv", b.owner, { csv, duplicates: "update" });
      expect(upd.statusCode, upd.body).toBe(200);
      expect(leaks(upd.body), upd.body).toBe(false);
      expectNoLeak({ ...(await surfaces(b, agentId)), items: JSON.stringify(await items(b)), db: dbDump(b) });
    });
  }
});

describe("encrypted import strips every parser form", () => {
  for (const [label, form] of FORM_LIST) {
    it(`${label}: url, site, name and credential hosts; dry run and real`, async () => {
      const b = await makeBox();
      const agentId = await agentFor(b);
      const file = await encFile([
        { type: "login", name: `Bank ${form} login`, url: form, site: form, username: "bob", password: "pw-1" },
        { type: "login", name: "Other", url: form, site: "other.example.org", username: "bob", password: "pw-2" },
        { type: "credential", name: "API", values: { KEY: "k-1" }, hosts: [form, "api.example.org"] },
      ]);
      const dry = await b.call("POST", "/api/vault/import/bubble", b.owner, { file, ...ENC, dryRun: true });
      expect(dry.statusCode, dry.body).toBe(200);
      expect(leaks(dry.body), dry.body).toBe(false);
      expect(await items(b)).toEqual([]);
      const imp = await b.call("POST", "/api/vault/import/bubble", b.owner, { file, ...ENC });
      expect(imp.statusCode, imp.body).toBe(200);
      expect(leaks(imp.body), imp.body).toBe(false);
      expect((await items(b)).length).toBeGreaterThan(0);
      const upd = await b.call("POST", "/api/vault/import/bubble", b.owner, { file, ...ENC, duplicates: "update" });
      expect(leaks(upd.body), upd.body).toBe(false);
      expectNoLeak({ ...(await surfaces(b, agentId)), items: JSON.stringify(await items(b)), db: dbDump(b) });
    });
  }
});

describe("rows an earlier build saved, in every parser form", () => {
  for (const [label, form] of FORM_LIST) {
    it(`${label}: name, url, site, hosts and audit are hidden on read and cleaned by scrubSaved`, async () => {
      const b = await makeBox();
      const agentId = await agentFor(b);
      const now = new Date().toISOString();
      const sealed = b.hub.secrets.seal({ password: "pw-real" });
      const ins = b.hub.store.db.prepare("INSERT INTO vault_items (id, workspace_id, type, name, site, username, hosts_json, keys_json, sealed, created_by, created_at, updated_at, url, tags_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
      ins.run("lgName", b.ws, "login", `Bank ${form} login`, "example.com", "bob", "[]", "[]", sealed, null, now, now, null, "[]");
      ins.run("lgUrl", b.ws, "login", "Url", "example.com", "bob", "[]", "[]", sealed, null, now, now, form, "[]");
      ins.run("lgSite", b.ws, "login", "Site", form, "bob", "[]", "[]", sealed, null, now, now, null, "[]");
      ins.run("lgHosts", b.ws, "credential", "Hosts", null, null, JSON.stringify([form, "api.example.org"]), '["KEY"]', sealed, null, now, now, null, "[]");
      b.hub.store.db
        .prepare("INSERT INTO vault_audit (id, workspace_id, item_ref, item_name, action, agent_id, actor_kind, actor_id, detail, at) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run("audX", b.ws, "vault:lgName", `Bank ${form} login`, "create", null, "user", null, "", now);

      const s = await surfaces(b, agentId);
      expectNoLeak({ ...s, items: JSON.stringify(await items(b)) });
      expect(leaks(dbDump(b)), "precondition: the rows really hold it").toBe(true);

      expect(b.hub.vaultItems.scrubSaved()).toBeGreaterThan(0);
      expect(leaks(dbDump(b)), dbDump(b).slice(0, 600)).toBe(false);
      expectNoLeak({ ...(await surfaces(b, agentId)), items: JSON.stringify(await items(b)) });
      expect(b.hub.vaultItems.scrubSaved()).toBe(0);
    });
  }
});

describe("a long sign-in whose @host is past character 200", () => {
  const LONG = `Bank https://alice:${"S".repeat(300)}@example.com`;
  const ok = (name: string) => {
    expect(name).not.toMatch(/SSSS/);
    expect(name).not.toContain("alice");
  };

  it("encrypted import: preview and saved name", async () => {
    const b = await makeBox();
    const file = await encFile([{ type: "login", name: LONG, username: "bob", password: "pw-1" }]);
    const dry = await b.call("POST", "/api/vault/import/bubble", b.owner, { file, ...ENC, dryRun: true });
    expect(dry.statusCode, dry.body).toBe(200);
    expect(dry.body).not.toMatch(/SSSS|alice/);
    ok(dry.json().preview[0].name);
    const imp = await b.call("POST", "/api/vault/import/bubble", b.owner, { file, ...ENC });
    expect(imp.statusCode, imp.body).toBe(200);
    expect(imp.body).not.toMatch(/SSSS|alice/);
    const list = await items(b);
    expect(list).toHaveLength(1);
    ok(list[0].name);
    expect(JSON.stringify(b.hub.vaultItems.history(b.ws, undefined, 500))).not.toMatch(/SSSS|alice/);
    expect(dbDump(b)).not.toMatch(/SSSS|alice/);
  });

  it("CSV import: long name column", async () => {
    const b = await makeBox();
    const csv = `name,url,username,password\n${cell(LONG)},https://example.com/,bob,pw-1\n`;
    const dry = await b.call("POST", "/api/vault/import/csv", b.owner, { csv, dryRun: true });
    expect(dry.statusCode, dry.body).toBe(200);
    expect(dry.body).not.toMatch(/SSSS|alice/);
    ok(dry.json().preview[0].name);
    const imp = await b.call("POST", "/api/vault/import/csv", b.owner, { csv });
    expect(imp.statusCode, imp.body).toBe(200);
    const list = await items(b);
    expect(list).toHaveLength(1);
    ok(list[0].name);
    expect(dbDump(b)).not.toMatch(/SSSS|alice/);
  });

  it("CSV import: empty name falls back to a username that is such an address", async () => {
    const b = await makeBox();
    const csv = `name,url,username,password\n,,${cell(`https://alice:${"S".repeat(300)}@example.com`)},pw-1\n`;
    const dry = await b.call("POST", "/api/vault/import/csv", b.owner, { csv, dryRun: true });
    expect(dry.statusCode, dry.body).toBe(200);
    ok(dry.json().preview[0].name);
    const imp = await b.call("POST", "/api/vault/import/csv", b.owner, { csv });
    expect(imp.statusCode, imp.body).toBe(200);
    for (const i of await items(b)) ok(i.name);
    const audit = JSON.stringify(b.hub.store.db.prepare("SELECT item_name FROM vault_audit").all());
    expect(audit).not.toMatch(/SSSS|alice/);
  });

  it("scrubSaved cuts a name an older import cut at exactly 200; leaves other names alone", async () => {
    const b = await makeBox();
    const now = new Date().toISOString();
    const sealed = b.hub.secrets.seal({ password: "pw-real" });
    const cut = LONG.slice(0, 200);
    expect(cut).toHaveLength(200);
    expect(cut).not.toContain("@");
    const plain200 = "a".repeat(200);
    const short = "https://example.com:8080";
    const ins = b.hub.store.db.prepare("INSERT INTO vault_items (id, workspace_id, type, name, site, username, hosts_json, keys_json, sealed, created_by, created_at, updated_at, url, tags_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    for (const [id, name] of [["cut", cut], ["plain", plain200], ["short", short]]) ins.run(id, b.ws, "login", name, "example.com", "bob", "[]", "[]", sealed, null, now, now, null, "[]");
    b.hub.store.db
      .prepare("INSERT INTO vault_audit (id, workspace_id, item_ref, item_name, action, agent_id, actor_kind, actor_id, detail, at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run("audCut", b.ws, "vault:cut", cut, "create", null, "user", null, "", now);
    expect(b.hub.vaultItems.scrubSaved()).toBe(1);
    const name = (id: string) => (b.hub.store.db.prepare("SELECT name FROM vault_items WHERE id = ?").get(id) as any).name as string;
    ok(name("cut"));
    expect(name("plain")).toBe(plain200);
    expect(name("short")).toBe(short);
    expect(JSON.stringify(b.hub.store.db.prepare("SELECT item_name FROM vault_audit").all())).not.toMatch(/SSSS|alice/);
    expect(b.hub.vaultItems.scrubSaved()).toBe(0);
  });
});

describe("scrubSaved is defensive", () => {
  const insert = (b: Box, id: string, hosts: string) => {
    const now = new Date().toISOString();
    b.hub.store.db
      .prepare("INSERT INTO vault_items (id, workspace_id, type, name, site, username, hosts_json, keys_json, sealed, created_by, created_at, updated_at, url, tags_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(id, b.ws, "credential", id, null, null, hosts, '["KEY"]', b.hub.secrets.seal({ KEY: "v" }), null, now, now, null, "[]");
  };

  it("a malformed hosts_json doesn't throw, the good row is cleaned, the bad one loses the secret", async () => {
    const b = await makeBox();
    insert(b, "bad", `[not json alice:${MARK}@x `);
    insert(b, "good", JSON.stringify([`alice:${MARK}@api.example.com`, "keep.example.org"]));
    let n = -1;
    expect(() => {
      n = b.hub.vaultItems.scrubSaved();
    }).not.toThrow();
    expect(n).toBeGreaterThan(0);
    const hosts = (id: string) => (b.hub.store.db.prepare("SELECT hosts_json FROM vault_items WHERE id = ?").get(id) as any).hosts_json as string;
    expect(leaks(hosts("bad"))).toBe(false);
    expect(leaks(hosts("good"))).toBe(false);
    expect(hosts("good")).toContain("keep.example.org");
    expect(leaks(dbDump(b))).toBe(false);
    expect(b.hub.vaultItems.scrubSaved()).toBe(0);
  });

  it("is one transaction: a failure part-way rolls every change back and doesn't throw", async () => {
    const b = await makeBox();
    const now = new Date().toISOString();
    insert(b, "good", JSON.stringify([`alice:${MARK}@api.example.com`]));
    b.hub.store.db
      .prepare("INSERT INTO vault_audit (id, workspace_id, item_ref, item_name, action, agent_id, actor_kind, actor_id, detail, at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run("audT", b.ws, "vault:good", `Bank ${FORMS["one slash"]} login`, "create", null, "user", null, "", now);
    b.hub.store.db.exec("CREATE TRIGGER boom BEFORE UPDATE ON vault_audit BEGIN SELECT RAISE(ABORT, 'boom'); END");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const before = dbDump(b);
      let n = -1;
      expect(() => {
        n = b.hub.vaultItems.scrubSaved();
      }).not.toThrow();
      expect(n).toBe(0);
      expect(dbDump(b)).toBe(before);
    } finally {
      warn.mockRestore();
      b.hub.store.db.exec("DROP TRIGGER boom");
    }
    // with the fault gone it cleans normally
    expect(b.hub.vaultItems.scrubSaved()).toBeGreaterThan(0);
    expect(leaks(dbDump(b))).toBe(false);
  });
});

describe("url-userinfo helpers, parser forms", () => {
  for (const [label, form] of FORM_LIST) {
    it(`${label}`, () => {
      expect(hasUserinfo(form)).toBe(true);
      expect(hasEmbeddedCredentials(`Name ${form} end`)).toBe(true);
      expect(leaks(stripUserinfo(form)), stripUserinfo(form)).toBe(false);
      const scrubbed = scrubCredentials(`Name ${form} end`);
      expect(leaks(scrubbed), scrubbed).toBe(false);
      expect(scrubbed).toContain("example.com");
      expect(scrubbed.startsWith("Name ")).toBe(true);
      expect(scrubbed.endsWith(" end")).toBe(true);
    });
  }

  it("leaves things that aren't a sign-in untouched", () => {
    for (const t of ["mail me@example.com please", "Gmail: me@gmail.com", "GitHub (https://github.com/) - bob@x.com", "https://example.com/a@b"]) {
      expect(hasEmbeddedCredentials(t), t).toBe(false);
      expect(scrubCredentials(t), t).toBe(t);
    }
    expect(hasUserinfo("https://example.com/a@b")).toBe(false);
    expect(stripUserinfo("https://example.com/a@b")).toBe("https://example.com/a@b");
  });

  it("stays fast on hostile input", () => {
    for (const text of ["https:".repeat(200000), "a".repeat(1_000_000) + "://x"]) {
      const t0 = performance.now();
      scrubCredentials(text);
      expect(performance.now() - t0).toBeLessThan(2000);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------
// Names an earlier import cut at 200 JavaScript characters. SQLite's length() counts code points, so a name
// with an emoji in it is 199 there; startup must not miss it, and reads must hide it even if startup didn't
// clean it. A real name that happens to be 200 long and end in host:port must never be rewritten.

describe("names an import cut at 200, with emoji, and real 200-character names", () => {
  const EMOJI_CUT = ("😀 https://alice:" + "S".repeat(240) + "@example.com").slice(0, 200);
  const PORT_200 = "a".repeat(176) + " https://example.com:443";
  const AT_CUT = ("x".repeat(170) + " https://alice:p@ss" + "W".repeat(60) + "@example.com").slice(0, 200);
  const NUM_CUT = ("x".repeat(170) + " https://alice:" + "1".repeat(60) + "@example.com").slice(0, 200);
  const noFragment = (text: string, where = "") => {
    expect(text, where).not.toMatch(/SSSS|WWWW|1111/);
    expect(text, where).not.toContain("alice");
  };
  const insert = (b: Box, id: string, name: string, type = "login") => {
    const now = new Date().toISOString();
    b.hub.store.db
      .prepare("INSERT INTO vault_items (id, workspace_id, type, name, site, username, hosts_json, keys_json, sealed, created_by, created_at, updated_at, url, tags_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(id, b.ws, type, name, "example.com", "bob", "[]", "[]", b.hub.secrets.seal({ password: "pw-real" }), null, now, now, null, "[]");
    b.hub.store.db
      .prepare("INSERT INTO vault_audit (id, workspace_id, item_ref, item_name, action, agent_id, actor_kind, actor_id, detail, at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(`aud-${id}`, b.ws, `vault:${id}`, name, "create", null, "user", null, "", now);
  };
  const savedName = (b: Box, id: string) => (b.hub.store.db.prepare("SELECT name FROM vault_items WHERE id = ?").get(id) as { name: string }).name;

  it("the cases are what they say", async () => {
    expect(EMOJI_CUT).toHaveLength(200);
    expect(EMOJI_CUT).not.toContain("@");
    expect(PORT_200).toHaveLength(200);
    expect(AT_CUT).toHaveLength(200);
    expect(NUM_CUT).toHaveLength(200);
    const b = await makeBox();
    // SQLite reads the emoji one as 199: the old length(name) = 200 check skipped it
    expect((b.hub.store.db.prepare("SELECT length(?) AS n").get(EMOJI_CUT) as { n: number }).n).toBe(199);
  });

  it("safeName hides the cut part on reads; cleanSavedName only rewrites what can only be a sign-in", () => {
    for (const cut of [EMOJI_CUT, AT_CUT, NUM_CUT]) {
      noFragment(safeName(cut));
      expect(safeName(cut).endsWith(`https://${HIDDEN}`)).toBe(true);
      noFragment(cleanSavedName(cut));
    }
    expect(cleanSavedName(EMOJI_CUT)).toBe("😀 https://");
    // a real 200-character name ending in host:port is kept as saved, and only hidden on reads
    expect(cleanSavedName(PORT_200)).toBe(PORT_200);
    expect(safeName(PORT_200)).toBe("a".repeat(176) + ` https://${HIDDEN}`);
    expect(cleanSavedName("a".repeat(170) + " https://[::1]:8080")).toBe("a".repeat(170) + " https://[::1]:8080");
    expect(cleanSavedName("a".repeat(170) + " https://example.com:443 notes")).toBe("a".repeat(170) + " https://example.com:443 notes");
    for (const tail of ["https://example.com:443.", "https://example.com:8080,", "(https://example.com:443),", "https://example.com:443)", "http://192.168.1.10:8080."]) {
      const real = "a".repeat(170) + " " + tail;
      expect(cleanSavedName(real), tail).toBe(real);
    }
    // short names: real addresses show as they are; only a sign-in shape is hidden, and nothing is rewritten
    for (const n of ["Router http://192.168.1.1:8080", "Dev http://localhost:3000", "Box http://[::1]:8080", "Gmail", "Site https://example.com:443"]) {
      expect(safeName(n)).toBe(n);
      expect(cleanSavedName(n)).toBe(n);
    }
    // a colon in an address's end that isn't a plain host and port could be `user:` and the start of a password
    expect(safeName("Wiki https://wiki.example.com - note: shared")).toBe(`Wiki https://${HIDDEN}`);
    expect(cleanSavedName("Wiki https://wiki.example.com - note: shared")).toBe("Wiki https://wiki.example.com - note: shared");
    expect(safeName("Server https://admin:hunter2")).toBe(`Server https://${HIDDEN}`);
    expect(cleanSavedName("Server https://admin:hunter2")).toBe("Server https://admin:hunter2");
    // shown names read the same shown again (an edit sending one back keeps the saved name)
    for (const n of [EMOJI_CUT, PORT_200, AT_CUT, NUM_CUT, "Server https://admin:hunter2", "Gmail", `Bank ${BAD_URL}`]) expect(safeName(safeName(n))).toBe(safeName(n));
  });

  it("reads hide an emoji-cut name before startup cleans it, and startup cleans it", async () => {
    const b = await makeBox();
    const agentId = await agentFor(b);
    insert(b, "emoji", EMOJI_CUT);
    insert(b, "atcut", AT_CUT);
    expect(dbDump(b)).toMatch(/SSSS/);
    // what startup would miss (or roll back) never shows: list, audit, links and search, the agent's listing
    for (const [where, text] of Object.entries({ ...(await surfaces(b, agentId)), items: JSON.stringify(await items(b)) })) noFragment(text, where);
    for (const q of ["alice", "SSSS", "WWWW"]) {
      const found = (await b.call("GET", `/api/vault/link-targets?q=${q}`, b.owner)).json();
      noFragment(JSON.stringify(found), `search ${q}`);
    }
    // an agent asking for it by the cut name doesn't find it, and messages name it as shown
    expect(() => b.hub.vaultItems.find(b.ws, EMOJI_CUT)).toThrow();
    noFragment(b.hub.vaultItems.find(b.ws, "vault:emoji").name);

    expect(b.hub.vaultItems.scrubSaved()).toBe(2);
    noFragment(dbDump(b));
    expect(savedName(b, "emoji")).toBe("😀 https://");
    for (const [where, text] of Object.entries(await surfaces(b, agentId))) noFragment(text, where);
    expect(b.hub.vaultItems.scrubSaved()).toBe(0);
  });

  it("a real 200-character name ending in host:port is never rewritten, by startup, an edit or an export", async () => {
    const b = await makeBox();
    insert(b, "port", PORT_200);
    expect(b.hub.vaultItems.scrubSaved()).toBe(0);
    expect(savedName(b, "port")).toBe(PORT_200);
    expect((b.hub.store.db.prepare("SELECT item_name FROM vault_audit WHERE id = 'aud-port'").get() as { item_name: string }).item_name).toBe(PORT_200);
    // shown hidden, since it can't be told apart from a cut sign-in
    const shown = (await items(b)).find((i) => i.id === "port")!;
    expect(shown.name).toBe("a".repeat(176) + ` https://${HIDDEN}`);
    // an edit that sends the name back as shown changes the username and keeps the saved name
    const res = await b.call("PATCH", "/api/vault/items/port", b.owner, { name: shown.name, username: "carol" });
    expect(res.statusCode, res.body).toBe(200);
    expect(savedName(b, "port")).toBe(PORT_200);
    expect(res.json().username).toBe("carol");
    // the owner's own backup keeps it whole
    expect(b.hub.vaultItems.exportAll(b.ws).find((i) => i.id === "port")!.name).toBe(PORT_200);
    // a new name is taken as typed
    const ren = await b.call("PATCH", "/api/vault/items/port", b.owner, { name: "Renamed" });
    expect(ren.statusCode, ren.body).toBe(200);
    expect(savedName(b, "port")).toBe("Renamed");
  });
});

describe("cut names whatever their length: trimmed cuts, an @ inside the password, no @host", () => {
  // the reviewer's case: cut at 200 inside a password with spaces in it, then trimmed to 176
  const TRIM_CUT = ("x".repeat(145) + " https://alice:p@SECRETFRAGMENT" + " ".repeat(80) + "@example.com").slice(0, 200).trim();
  // an @ inside the password, the name short (the cut ended in spaces that were trimmed)
  const AT_SHORT = "Box https://alice:p@SECRETFRAGMENT";
  const AT_TWICE = "Box https://alice:p@SECRET@FRAGMENT";
  const AT_FIRST = "Box https://@SECRETFRAGMENT";
  const NO_HOST = "Box https://alice:SECRETFRAGMENT";
  const noFragment = (text: string, where = "") => {
    expect(text, where).not.toMatch(/SECRET|FRAGMENT|URLSECRET/);
    expect(text, where).not.toContain("alice");
  };
  const insert = (b: Box, id: string, name: string) => {
    const now = new Date().toISOString();
    b.hub.store.db
      .prepare("INSERT INTO vault_items (id, workspace_id, type, name, site, username, hosts_json, keys_json, sealed, created_by, created_at, updated_at, url, tags_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(id, b.ws, "login", name, "example.com", "bob", "[]", "[]", b.hub.secrets.seal({ password: "pw-real" }), null, now, now, null, "[]");
    b.hub.store.db
      .prepare("INSERT INTO vault_audit (id, workspace_id, item_ref, item_name, action, agent_id, actor_kind, actor_id, detail, at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(`aud-${id}`, b.ws, `vault:${id}`, name, "create", null, "user", null, "", now);
  };
  const savedName = (b: Box, id: string) => (b.hub.store.db.prepare("SELECT name FROM vault_items WHERE id = ?").get(id) as { name: string }).name;

  it("the reviewer's trimmed cut is what it says", () => {
    expect(TRIM_CUT).toHaveLength(176);
    expect(TRIM_CUT.endsWith("https://alice:p@SECRETFRAGMENT")).toBe(true);
    // scrubbing only the sign-in leaves the password's rest reading as a host
    expect(scrubCredentials(TRIM_CUT).endsWith("https://SECRETFRAGMENT")).toBe(true);
  });

  it("safeName hides, and cleanSavedName cuts back, every such name at any length", () => {
    for (const n of [TRIM_CUT, AT_SHORT, AT_TWICE, AT_FIRST, NO_HOST]) {
      noFragment(safeName(n), n);
      expect(safeName(n).endsWith(`https://${HIDDEN}`), n).toBe(true);
      // what startup saves never shows a fragment either, and reads the same shown again
      noFragment(safeName(cleanSavedName(n)), n);
      expect(safeName(safeName(n))).toBe(safeName(n));
    }
    expect(cleanSavedName(TRIM_CUT)).toBe("x".repeat(145) + " https://");
    expect(cleanSavedName(AT_SHORT)).toBe("Box https://");
    expect(cleanSavedName(AT_TWICE)).toBe("Box https://");
    // no sign-in to take out: kept as saved, hidden when shown
    expect(cleanSavedName(AT_FIRST)).toBe(AT_FIRST);
    expect(cleanSavedName(NO_HOST)).toBe(NO_HOST);
    // a complete sign-in with a path after it isn't at the end of the name: only the sign-in goes
    expect(safeName("Bank https://alice:pw@example.com/login")).toBe("Bank https://example.com/login");
    expect(cleanSavedName("Bank https://alice:pw@example.com/login")).toBe("Bank https://example.com/login");
    // names that can't hold a sign-in still show
    for (const n of ["Router http://192.168.1.1:8080", "Docs https://example.com is the site", "Plain https://example.com", "Dev (http://localhost:3000)"]) expect(safeName(n), n).toBe(n);
    // a sign-in with only a username has no password to cut: just the username goes, the host stays
    for (const [n, out] of [["https://git@github.com", "https://github.com"], ["Repo ssh://git@github.com", "Repo ssh://github.com"]]) {
      expect(safeName(n), n).toBe(out);
      expect(cleanSavedName(n), n).toBe(out);
    }
    // odd text whose shown form ends in another such address still reads the same shown again
    for (const n of ["-ws://\u2026:b\t@\\http:http:http:", "a https://b:c@d https://e:f", "x http://:@ y http:a:b"]) expect(safeName(safeName(n)), JSON.stringify(n)).toBe(safeName(n));
    // a dotless host:port can't be told from `user:secret`: hidden when shown, kept as saved
    expect(safeName("NAS http://nas:5000")).toBe(`NAS http://${HIDDEN}`);
    expect(cleanSavedName("NAS http://nas:5000")).toBe("NAS http://nas:5000");
  });

  it("no cut of a sign-in, trimmed or not, ever shows a piece of its password", () => {
    const pass = "PWa@PWb PWc";
    for (const prefix of ["", "x".repeat(20), "Bank (", "😀 "]) {
      for (const pad of [0, 3, 40]) {
        const full = `${prefix} https://alice:${pass}${" ".repeat(pad)}@example.com/login`;
        const start = full.indexOf("alice:") + "alice:".length;
        for (let k = start + 1; k <= full.length; k++) {
          const cut = full.slice(0, k);
          for (const name of [cut, cut.trim()]) {
            // shown as saved, and as saved after startup (which keeps a name with no complete sign-in as it is)
            expect(safeName(name), JSON.stringify(name)).not.toContain("PW");
            expect(safeName(cleanSavedName(name)), JSON.stringify(name)).not.toContain("PW");
            // startup never leaves a fragment where a complete sign-in was
            if (hasEmbeddedCredentials(name)) expect(cleanSavedName(name), JSON.stringify(name)).not.toContain("PW");
          }
        }
      }
    }
  });

  it("every read hides them before startup runs, startup cuts them back, and an edit keeping the name doesn't uncover them", async () => {
    const b = await makeBox();
    const agentId = await agentFor(b);
    insert(b, "trim", TRIM_CUT);
    insert(b, "at", AT_SHORT);
    insert(b, "nohost", NO_HOST);
    for (const [where, text] of Object.entries({ ...(await surfaces(b, agentId)), items: JSON.stringify(await items(b)) })) noFragment(text, where);
    for (const q of ["SECRET", "FRAGMENT", "alice"]) noFragment(JSON.stringify((await b.call("GET", `/api/vault/link-targets?q=${q}`, b.owner)).json()), `search ${q}`);
    noFragment(b.hub.vaultItems.find(b.ws, "vault:trim").name);

    // an edit that sends the name back as shown saves it cleaned, never scrubbed down to the fragment
    const shownName = (await items(b)).find((i) => i.id === "at")!.name;
    const res = await b.call("PATCH", "/api/vault/items/at", b.owner, { name: shownName, username: "carol" });
    expect(res.statusCode, res.body).toBe(200);
    expect(savedName(b, "at")).toBe("Box https://");
    noFragment(res.body);

    expect(b.hub.vaultItems.scrubSaved()).toBe(1);
    expect(savedName(b, "trim")).toBe("x".repeat(145) + " https://");
    expect(savedName(b, "nohost")).toBe(NO_HOST);
    expect(JSON.stringify(b.hub.store.db.prepare("SELECT name FROM vault_items WHERE id != 'nohost'").all())).not.toMatch(/SECRET|FRAGMENT/);
    expect(JSON.stringify(b.hub.store.db.prepare("SELECT item_name FROM vault_audit WHERE item_ref != 'vault:nohost'").all())).not.toMatch(/SECRET|FRAGMENT/);
    for (const [where, text] of Object.entries({ ...(await surfaces(b, agentId)), items: JSON.stringify(await items(b)) })) noFragment(text, where);
    expect(b.hub.vaultItems.exportAll(b.ws).find((i) => i.id === "trim")!.name).toBe("x".repeat(145) + " https://");
    expect(b.hub.vaultItems.scrubSaved()).toBe(0);
  });
});

describe("approval cards an earlier build saved", () => {
  const EMOJI_CUT = ("😀 https://alice:" + "SECRET".repeat(40) + "@example.com").slice(0, 200);
  const TRIM_CUT = ("x".repeat(145) + " https://alice:p@SECRETFRAGMENT" + " ".repeat(80) + "@example.com").slice(0, 200).trim();
  const RAW_SITE = "https://alice:URLSECRET@api.example.com";
  const noFragment = (text: string, where = "") => {
    expect(text, where).not.toMatch(/SECRET|FRAGMENT/);
    expect(text, where).not.toContain("alice");
  };
  const setup = async () => {
    const b = await makeBox();
    const agentId = await agentFor(b);
    const now = new Date().toISOString();
    b.hub.store.db
      .prepare("INSERT INTO vault_items (id, workspace_id, type, name, site, username, hosts_json, keys_json, sealed, created_by, created_at, updated_at, url, tags_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("emoji", b.ws, "login", EMOJI_CUT, RAW_SITE, "bob", "[]", "[]", b.hub.secrets.seal({ password: "pw-real" }), null, now, now, null, "[]");
    const owner = (b.hub.store.db.prepare("SELECT user_id FROM memberships WHERE workspace_id = ? AND role = 'owner'").get(b.ws) as { user_id: string }).user_id;
    const where = b.hub.whereIs(agentId)!;
    const card = (itemId: string, title: string) =>
      b.hub.store.createApproval({
        workspaceId: b.ws,
        agentId,
        ...where,
        summary: `Use the ${title} login`,
        details: `sign in to ${RAW_SITE}`,
        login: { itemId, title, site: RAW_SITE, username: "bob", source: "bubble", ownerId: owner, requestedBy: null },
      });
    const live = card("vault:emoji", EMOJI_CUT);
    const gone = card("vault:deleted", TRIM_CUT);
    const raw = (id: string) => JSON.stringify(b.hub.store.db.prepare("SELECT summary, details, login_json FROM approvals WHERE id = ?").get(id));
    return { b, agentId, owner, where, live, gone, raw };
  };

  it("the saved cards hold the fragments (what an earlier build left)", async () => {
    const { live, gone, raw } = await setup();
    expect(raw(live.id)).toMatch(/SECRET/);
    expect(raw(gone.id)).toMatch(/FRAGMENT/);
    expect(raw(live.id)).toContain("URLSECRET");
  });

  it("reads, the API, decisions and the agent's answer never show them, before and after startup", async () => {
    const { b, agentId, live, gone, raw } = await setup();
    const check = async (stage: string) => {
      noFragment(JSON.stringify((await b.call("GET", "/api/approvals", b.owner)).json()), `${stage} list`);
      noFragment(JSON.stringify((await b.call("GET", `/api/approvals/${live.id}`, b.owner)).json()), `${stage} get live`);
      noFragment(JSON.stringify((await b.call("GET", `/api/approvals/${gone.id}`, b.owner)).json()), `${stage} get gone`);
      noFragment(JSON.stringify(b.hub.store.approvals(b.ws)), `${stage} store`);
      // decide() reads what it's given as shown, even a card read straight from the row
      const rawCard = (id: string) => {
        const r = b.hub.store.db.prepare("SELECT * FROM approvals WHERE id = ?").get(id) as Record<string, string>;
        return { ...b.hub.store.approval(id)!, summary: r.summary, details: r.details, login: JSON.parse(r.login_json) };
      };
      noFragment(await b.hub.vaultItems.decide(rawCard(live.id), false, false, "u"), `${stage} deny live`);
      noFragment(await b.hub.vaultItems.decide(rawCard(gone.id), false, false, "u"), `${stage} deny gone`);
      noFragment(await b.hub.vaultItems.decide(rawCard(gone.id), true, false, "u"), `${stage} allow gone`);
      noFragment(JSON.stringify(b.hub.vaultItems.history(b.ws, undefined, 500)), `${stage} audit`);
    };
    await check("before startup");
    // the card shows the item's site and name as the Vault shows them
    const shown = (await b.call("GET", `/api/approvals/${live.id}`, b.owner)).json();
    expect(shown.login.site).toBe("api.example.com");
    expect(shown.details).toBe("sign in to api.example.com");
    expect(shown.summary).toBe(`Use the 😀 https://${HIDDEN} login`);

    // startup saves the cards as shown
    b.hub.vaultItems.scrubSaved();
    noFragment(raw(live.id), "saved live");
    noFragment(raw(gone.id), "saved gone");
    await check("after startup");
    // and a second run has nothing left to do with them
    const before = raw(live.id);
    b.hub.vaultItems.scrubSaved();
    expect(raw(live.id)).toBe(before);

    // answering through the API: the decision and what the agent is told
    const res = await b.call("POST", `/api/approvals/${live.id}/decide`, b.owner, { approve: false });
    expect(res.statusCode, res.body).toBe(200);
    noFragment(res.body, "decide");
    await new Promise((r) => setTimeout(r, 50));
    noFragment(JSON.stringify(b.hub.store.db.prepare("SELECT body FROM messages").all()), "messages");
    void agentId;
  });

  it("an answer through the API before startup cleans them tells the agent nothing of them", async () => {
    const { b, gone } = await setup();
    const res = await b.call("POST", `/api/approvals/${gone.id}/decide`, b.owner, { approve: false });
    expect(res.statusCode, res.body).toBe(200);
    noFragment(res.body, "decide");
    await new Promise((r) => setTimeout(r, 50));
    noFragment(JSON.stringify(b.hub.store.db.prepare("SELECT body FROM messages").all()), "messages");
    noFragment(JSON.stringify(b.hub.vaultItems.history(b.ws, undefined, 500)), "audit");
  });

  it("the background check's list of cards still waiting names them as shown", async () => {
    const { b, agentId, where } = await setup();
    const text = await b.hub.background.promptSection({ id: "run-x", agentId, channelId: where.channelId, requestedBy: null });
    expect(text).toContain("Still waiting for an OK on:");
    noFragment(text, "background prompt");
  });

  it("a summary with more than the name in it is shown as a name when that part could hold a sign-in", () => {
    const base = { id: "a", workspaceId: "w", agentId: "g", channelId: "c", threadId: null, status: "pending", decidedBy: null, note: "", createdAt: "", decidedAt: null } as const;
    const odd = { ...base, summary: "Use the x login https://alice:SECRET", details: "", login: { itemId: "vault:x", title: "x", site: "x.com", username: "bob", source: "bubble", ownerId: "o", requestedBy: null } };
    noFragment(JSON.stringify(safeApproval(odd as any)));
  });

  it("safeApproval leaves other cards and clean cards alone", () => {
    const base = { id: "a", workspaceId: "w", agentId: "g", channelId: "c", threadId: null, status: "pending", decidedBy: null, note: "", createdAt: "", decidedAt: null } as const;
    const plain = { ...base, summary: "Open http://nas:5000", details: "run it", login: null };
    expect(safeApproval(plain as any)).toBe(plain);
    const clean = { ...base, summary: "Use the Gmail login", details: "sign in to gmail.com", login: { itemId: "vault:x", title: "Gmail", site: "gmail.com", username: "bob", source: "bubble", ownerId: "o", requestedBy: null } };
    expect(safeApproval(clean as any)).toBe(clean);
  });
});

describe("site and hosts an earlier build saved, with startup's clean-up skipped", () => {
  const RAW = "https://alice:URLSECRET@api.example.com";
  const noSecret = (text: string, where = "") => {
    expect(text, where).not.toContain("URLSECRET");
    expect(text, where).not.toContain("alice");
  };
  const setup = async () => {
    const b = await makeBox();
    const agentId = await agentFor(b);
    const now = new Date().toISOString();
    const ins = b.hub.store.db.prepare("INSERT INTO vault_items (id, workspace_id, type, name, site, username, hosts_json, keys_json, sealed, created_by, created_at, updated_at, url, tags_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    ins.run("key", b.ws, "credential", "Api key", RAW, null, JSON.stringify([RAW]), '["KEY"]', b.hub.secrets.seal({ values: { KEY: "k-real" } }), null, now, now, null, "[]");
    ins.run("site", b.ws, "login", "Api login", RAW, "bob", JSON.stringify([RAW]), '["username","password"]', b.hub.secrets.seal({ password: "pw-real" }), null, now, now, RAW + "/login", "[]");
    return { b, agent: b.hub.store.agent(agentId)! };
  };
  const err = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return (e as Error).message;
    }
    throw new Error("expected it to fail");
  };

  it("a vault_fetch to another host is refused without naming the saved sign-in", async () => {
    const { b, agent } = await setup();
    const msg = await err(b.hub.vaultItems.fetch(agent, "vault:key", { url: "https://other.example.org/x", headers: { authorization: "{{KEY}}" } }, null));
    noSecret(msg);
    expect(msg).toContain("api.example.com");
    // with no grant, a vault_fetch to its own host asks, and neither the answer nor the card hold it
    const asked = await b.hub.vaultItems.fetch(agent, "vault:key", { url: "https://api.example.com/x", headers: { authorization: "{{KEY}}" } }, null);
    expect(asked.status).toBe("asked");
    noSecret(JSON.stringify(asked));
    noSecret(JSON.stringify(b.hub.store.db.prepare("SELECT summary, details, login_json FROM approvals").all()), "approval rows");
    noSecret(JSON.stringify(await b.hub.vaultItems.forAgent(agent)), "vault_list");
    expect(JSON.stringify(b.hub.store.db.prepare("SELECT hosts_json FROM vault_items WHERE id = 'key'").get())).toContain("URLSECRET");
  });

  it("a login_fill without a grant puts up a card with the clean site", async () => {
    const { b, agent } = await setup();
    const asked = await b.hub.vaultItems.fillLogin(agent, "site", null);
    expect(asked.status).toBe("asked");
    noSecret(JSON.stringify(asked));
    const rows = b.hub.store.db.prepare("SELECT summary, details, login_json FROM approvals").all() as { summary: string; details: string; login_json: string }[];
    expect(rows).toHaveLength(1);
    noSecret(JSON.stringify(rows), "approval rows");
    expect(JSON.parse(rows[0].login_json).site).toBe("api.example.com");
    expect(rows[0].details).toBe("sign in to api.example.com");
    noSecret(JSON.stringify((await b.call("GET", "/api/approvals", b.owner)).json()), "approvals api");
    noSecret(JSON.stringify(b.hub.vaultItems.history(b.ws, undefined, 500)), "audit");
    noSecret(JSON.stringify(b.hub.vaultItems.loginsFor(b.ws, "api.example.com")), "loginsFor");
    noSecret(JSON.stringify(b.hub.store.db.prepare("SELECT body FROM messages").all()), "messages");
  });
});
