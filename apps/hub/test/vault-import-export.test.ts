import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

/** Importing passwords from CSV or an encrypted backup, and exporting them: who may, what's written, what never leaks. */

interface Box {
  app: FastifyInstance;
  hub: Hub;
  owner: string;
  member: string;
  ws: string;
  call: (method: string, url: string, token: string | null, body?: unknown) => Promise<{ statusCode: number; body: string; headers: Record<string, unknown>; json: () => any }>;
}

const dirs: string[] = [];
const boxes: Box[] = [];

async function makeBox(): Promise<Box> {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "bubble-vault-xfer-"));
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

let a: Box;
beforeAll(async () => {
  a = await makeBox();
});
afterAll(async () => {
  for (const b of boxes) await b.app.close();
  for (const d of dirs) await fsp.rm(d, { recursive: true, force: true });
});

const CHROME = 'name,url,username,password,note\nGitHub,https://github.com/login,octo,GH-secret-1,"has a comma, and\na second line"\nBroken,https://x.example.com,me,,\nMail,https://mail.example.com,me@example.com,MAIL-secret-2,\n';
const ownerPw = async (b: Box, id: string) => (await b.call("POST", `/api/vault/items/${id}/reveal`, b.owner)).json();
const list = async (b: Box) => ((await b.call("GET", "/api/vault/items", b.owner)).json().items as { id: string; name: string; type: string; site: string | null; username: string | null }[]);

describe("CSV import", () => {
  it("dry run shows counts and a preview without any password and writes nothing", async () => {
    const r = await a.call("POST", "/api/vault/import/csv", a.owner, { csv: CHROME, dryRun: true });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers["cache-control"]).toContain("no-store");
    const j = r.json();
    expect(j).toMatchObject({ format: "chrome", total: 3, valid: 2, duplicates: 0 });
    expect(j.invalid).toEqual([{ row: 3, reason: expect.stringContaining("no password") }]);
    expect(j.preview).toHaveLength(2);
    expect(r.body).not.toContain("GH-secret-1");
    expect(r.body).not.toContain("MAIL-secret-2");
    expect((await list(a)).length).toBe(0);
  });

  it("imports, then handles duplicates with skip, update and keep", async () => {
    const first = await a.call("POST", "/api/vault/import/csv", a.owner, { csv: CHROME });
    expect(first.json()).toMatchObject({ format: "chrome", created: 2, updated: 0, skipped: 0 });
    expect(first.body).not.toContain("GH-secret-1");
    let items = await list(a);
    expect(items.map((i) => i.name).sort()).toEqual(["GitHub", "Mail"]);
    const gh = items.find((i) => i.name === "GitHub")!;
    expect(await ownerPw(a, gh.id)).toMatchObject({ password: "GH-secret-1", notes: "has a comma, and\na second line" });

    const changed = CHROME.replace("GH-secret-1", "GH-secret-NEW").replace("MAIL-secret-2", "MAIL-secret-2");
    const dry = await a.call("POST", "/api/vault/import/csv", a.owner, { csv: changed, dryRun: true });
    expect(dry.json()).toMatchObject({ valid: 2, duplicates: 2 });
    expect(dry.json().preview.every((p: { duplicate: boolean }) => p.duplicate)).toBe(true);

    const skip = await a.call("POST", "/api/vault/import/csv", a.owner, { csv: changed, duplicates: "skip" });
    expect(skip.json()).toMatchObject({ created: 0, updated: 0, skipped: 2 });
    expect((await ownerPw(a, gh.id)).password).toBe("GH-secret-1");

    const upd = await a.call("POST", "/api/vault/import/csv", a.owner, { csv: changed, duplicates: "update" });
    expect(upd.json()).toMatchObject({ created: 0, updated: 2, skipped: 0 });
    expect((await ownerPw(a, gh.id)).password).toBe("GH-secret-NEW");

    // an empty cell never wipes what's saved
    const blank = "name,url,username,password,note\nGitHub,https://github.com/login,octo,GH-secret-NEW,\n";
    await a.call("POST", "/api/vault/import/csv", a.owner, { csv: blank, duplicates: "update" });
    expect((await ownerPw(a, gh.id)).notes).toBe("has a comma, and\na second line");

    const keep = await a.call("POST", "/api/vault/import/csv", a.owner, { csv: changed, duplicates: "keep" });
    expect(keep.json()).toMatchObject({ created: 2, updated: 0, skipped: 0 });
    items = await list(a);
    expect(items.length).toBe(4);
  });

  it("imports 1Password, Bitwarden and Apple samples", async () => {
    const b = await makeBox();
    const op = "Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nBank,https://bank.example.com,me,OP-pw,,0,0,money,remember\n";
    const bw = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,0,login,Forum,,,0,https://forum.example.com,me,BW-pw,\n,0,note,Door code,\"4821\",,0,,,,\n";
    const ap = "Title,URL,Username,Password,Notes,OTPAuth\nShop,https://shop.example.com,me,AP-pw,,\n";
    expect((await b.call("POST", "/api/vault/import/csv", b.owner, { csv: op })).json()).toMatchObject({ format: "1password", created: 1 });
    expect((await b.call("POST", "/api/vault/import/csv", b.owner, { csv: bw })).json()).toMatchObject({ format: "bitwarden", created: 2 });
    expect((await b.call("POST", "/api/vault/import/csv", b.owner, { csv: ap })).json()).toMatchObject({ format: "apple", created: 1 });
    const items = await list(b);
    expect(items.map((i) => `${i.type}:${i.name}`).sort()).toEqual(["login:Bank", "login:Forum", "login:Shop", "note:Door code"]);
    const note = items.find((i) => i.type === "note")!;
    expect((await ownerPw(b, note.id)).body).toBe("4821");
    expect((await ownerPw(b, items.find((i) => i.name === "Bank")!.id)).password).toBe("OP-pw");
  });

  it("reports malformed files plainly", async () => {
    const unterminated = await a.call("POST", "/api/vault/import/csv", a.owner, { csv: 'name,password\n"a,b' });
    expect(unterminated.statusCode).toBe(400);
    expect(unterminated.json().error).toContain("line 2");
    const noCol = await a.call("POST", "/api/vault/import/csv", a.owner, { csv: "foo,bar\n1,2" });
    expect(noCol.statusCode).toBe(400);
    expect(noCol.json().error).toContain("password column");
    const empty = await a.call("POST", "/api/vault/import/csv", a.owner, { csv: "" });
    expect(empty.statusCode).toBe(400);
  });
});

describe("encrypted export and import", () => {
  it("round-trips every item into a second, fresh hub", async () => {
    const b = await makeBox();
    await b.call("POST", "/api/vault/items", b.owner, { type: "login", name: "Bank", site: "bank.example.com", username: "me", password: "BANK-pw-ü😀", totp: "JBSWY3DPEHPK3PXP", notes: "codes 1 2 3", tags: ["money"] });
    await b.call("POST", "/api/vault/items", b.owner, { type: "credential", name: "API", values: { API_KEY: "key-123" }, hosts: ["api.example.com"] });
    await b.call("POST", "/api/vault/items", b.owner, { type: "note", name: "Wifi", body: "hunter2" });

    const bad = await b.call("POST", "/api/vault/export", b.owner, { format: "bubble", passphrase: "short" });
    expect(bad.statusCode).toBe(400);

    const exp = await b.call("POST", "/api/vault/export", b.owner, { format: "bubble", passphrase: "a long passphrase" });
    expect(exp.statusCode, exp.body).toBe(200);
    expect(exp.headers["content-type"]).toContain("application/json");
    expect(exp.headers["content-disposition"]).toMatch(/^attachment; filename="bubble-vault-\d{4}-\d{2}-\d{2}\.bubble-vault\.json"/);
    expect(exp.headers["cache-control"]).toContain("no-store");
    expect(exp.body).not.toContain("BANK-pw");
    expect(exp.body).not.toContain("hunter2");

    const c = await makeBox();
    const wrong = await c.call("POST", "/api/vault/import/bubble", c.owner, { file: exp.body, passphrase: "not the passphrase" });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe("Wrong passphrase, or the file was changed.");
    const tampered = JSON.parse(exp.body);
    const raw = Buffer.from(tampered.data, "base64");
    raw[0] = raw[0]! ^ 1;
    tampered.data = raw.toString("base64");
    expect((await c.call("POST", "/api/vault/import/bubble", c.owner, { file: JSON.stringify(tampered), passphrase: "a long passphrase" })).statusCode).toBe(400);
    expect((await c.call("POST", "/api/vault/import/bubble", c.owner, { file: "nope", passphrase: "a long passphrase" })).json().error).toBe("That file isn't a Bubble vault backup.");

    const dry = await c.call("POST", "/api/vault/import/bubble", c.owner, { file: exp.body, passphrase: "a long passphrase", dryRun: true });
    expect(dry.json()).toMatchObject({ valid: 3, duplicates: 0, invalid: [] });
    expect(dry.body).not.toContain("BANK-pw");
    expect((await list(c)).length).toBe(0);

    const imp = await c.call("POST", "/api/vault/import/bubble", c.owner, { file: exp.body, passphrase: "a long passphrase" });
    expect(imp.json()).toMatchObject({ created: 3, updated: 0, skipped: 0, invalid: [] });
    expect(imp.body).not.toContain("BANK-pw");

    const from = await list(b);
    const to = await list(c);
    expect(to.map((i) => i.name)).toEqual(from.map((i) => i.name));
    for (const item of from) {
      const twin = to.find((t) => t.name === item.name)!;
      const left = await ownerPw(b, item.id);
      const right = await ownerPw(c, twin.id);
      expect({ ...right, id: "" }).toEqual({ ...left, id: "" });
    }
    const login = (await c.call("GET", "/api/vault/items", c.owner)).json().items.find((i: { name: string }) => i.name === "Bank");
    expect(login).toMatchObject({ site: "bank.example.com", username: "me", tags: ["money"] });

    // the same file again skips everything
    expect((await c.call("POST", "/api/vault/import/bubble", c.owner, { file: exp.body, passphrase: "a long passphrase" })).json()).toMatchObject({ created: 0, skipped: 3 });
  });
});

describe("CSV export", () => {
  it("needs confirm, downloads as an attachment, neutralises formulas and round-trips", async () => {
    const b = await makeBox();
    await b.call("POST", "/api/vault/items", b.owner, { type: "login", name: "=SUM(1)", site: "evil.example.com", username: "+cmd", password: "-pw,with \"quotes\"" });
    await b.call("POST", "/api/vault/items", b.owner, { type: "note", name: "skipme", body: "not a login" });
    expect((await b.call("POST", "/api/vault/export", b.owner, { format: "csv" })).statusCode).toBe(400);
    const no = await b.call("POST", "/api/vault/export", b.owner, { format: "csv", confirm: false });
    expect(no.statusCode).toBe(400);
    expect(no.body).not.toContain("-pw");

    const r = await b.call("POST", "/api/vault/export", b.owner, { format: "csv", confirm: true });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers["content-type"]).toContain("text/csv");
    expect(r.headers["content-disposition"] as string).toMatch(/^attachment; filename="bubble-passwords-\d{4}-\d{2}-\d{2}\.csv"/);
    expect(r.headers["cache-control"]).toContain("no-store");
    expect(r.body).toContain("'=SUM(1)");
    expect(r.body).toContain("'+cmd");
    expect(r.body).not.toContain("skipme");

    const c = await makeBox();
    const imp = await c.call("POST", "/api/vault/import/csv", c.owner, { csv: r.body });
    expect(imp.json()).toMatchObject({ created: 1, invalid: [] });
    const [item] = await list(c);
    expect(item).toMatchObject({ name: "=SUM(1)", username: "+cmd" });
    expect((await ownerPw(c, item!.id)).password).toBe('-pw,with "quotes"');
  });
});

describe("access and audit", () => {
  const routes: [string, unknown][] = [
    ["/api/vault/import/csv", { csv: "name,password\na,b" }],
    ["/api/vault/import/bubble", { file: "x", passphrase: "whatever" }],
    ["/api/vault/export", { format: "csv", confirm: true }],
  ];
  it("401 without a token, 403 for a member, and nothing written", async () => {
    const b = await makeBox();
    for (const [url, body] of routes) {
      expect((await b.call("POST", url, null, body)).statusCode).toBe(401);
      expect((await b.call("POST", url, b.member, body)).statusCode).toBe(403);
    }
    expect((await list(b)).length).toBe(0);
  });

  it("audit lines say what happened and never hold a secret", async () => {
    const b = await makeBox();
    await b.call("POST", "/api/vault/import/csv", b.owner, { csv: "name,url,username,password\nA,https://a.example.com,u,AUDIT-secret-A\nB,https://b.example.com,u,\n" });
    await b.call("POST", "/api/vault/export", b.owner, { format: "csv", confirm: true });
    await b.call("POST", "/api/vault/export", b.owner, { format: "bubble", passphrase: "AUDIT-passphrase-1" });
    const lines = b.hub.vaultItems.history(b.ws, "vault:*");
    const imp = lines.find((l) => l.action === "import")!;
    expect(imp).toMatchObject({ itemRef: "vault:*", itemName: "Vault" });
    expect(imp.detail).toBe("chrome: 1 added, 0 updated, 0 skipped, 1 couldn't be read");
    expect(lines.filter((l) => l.action === "export").map((l) => l.detail).sort()).toEqual(["encrypted backup, 1 items", "plain-text CSV, 1 logins"]);
    expect(JSON.stringify(lines)).not.toMatch(/AUDIT-/);
  });
});
