import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildHub } from "../src/app.ts";
import { fileMime } from "../src/api.ts";
import type { Hub } from "../src/hub.ts";
import { SecretBox } from "../src/secret-box.ts";

/** Vault items are never plain text: not in the database, not on disk, not in a list, an error or a log; only the owner's audited reveal shows a value. */

const PW = "CANARY-login-password-7f3a";
const KEY = "CANARY-credential-value-91bd";
const NOTE = "CANARY-secret-note-body-c0de";
const NEWPW = "CANARY-changed-password-2e8c";
const CANARIES = [PW, KEY, NOTE, NEWPW];

let dir: string;
let app: FastifyInstance;
let hub: Hub;
let token: string;
let ws: string;
const logs: string[] = [];
const auth = () => ({ authorization: `Bearer ${token}` });
const posix = process.platform !== "win32";

function allFiles(d: string): string[] {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? allFiles(path.join(d, e.name)) : [path.join(d, e.name)]));
}
function leaks(): string[] {
  return allFiles(dir).filter((f) => {
    let b: Buffer;
    try {
      b = fs.readFileSync(f);
    } catch {
      return false;
    }
    return CANARIES.some((c) => b.includes(c));
  });
}
const mode = (p: string) => fs.statSync(p).mode & 0o777;

let loginId: string;
let credId: string;
let noteId: string;
let patchBody = "";
let errBody = "";

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-vault-secrets-"));
  ({ app, hub } = await buildHub({ dataDir: dir, setupCode: false, logger: { level: "info", stream: { write: (l: string) => void logs.push(l) } } as never }));
  const r = await app.inject({ method: "POST", url: "/api/setup", payload: { email: "me@example.com", name: "Me", password: "password123", features: "everything" } });
  token = r.json().token;
  ws = hub.store.firstWorkspace()!.id;
  const post = async (payload: unknown) => {
    const x = await app.inject({ method: "POST", url: "/api/vault/items", headers: auth(), payload: payload as never });
    expect(x.statusCode, x.body).toBe(200);
    return x.json().id as string;
  };
  loginId = await post({ type: "login", name: "Example", site: "example.com", username: "me", password: PW });
  credId = await post({ type: "credential", name: "Service", values: { API_KEY: KEY }, hosts: ["api.example.com"] });
  noteId = await post({ type: "note", name: "Private", body: NOTE });
  const p = await app.inject({ method: "PATCH", url: `/api/vault/items/${loginId}`, headers: auth(), payload: { password: NEWPW } });
  expect(p.statusCode, p.body).toBe(200);
  patchBody = p.body + JSON.stringify(p.headers);
  const bad = await app.inject({ method: "POST", url: "/api/vault/items", headers: auth(), payload: { type: "login", name: "x", site: "", password: PW + "-bad" } });
  expect(bad.statusCode).toBe(400);
  errBody = bad.body;
});
afterAll(async () => {
  await app?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("vault items at rest", () => {
  it("stores every item sealed", () => {
    for (const row of hub.store.db.prepare("SELECT sealed FROM vault_items").all() as { sealed: string }[]) expect(row.sealed.startsWith("v1:")).toBe(true);
  });

  it("leaves no secret in any file under the data folder", () => {
    expect(leaks()).toEqual([]);
    hub.store.db.pragma("wal_checkpoint(TRUNCATE)");
    expect(leaks()).toEqual([]);
  });

  it("never returns a secret from the list, the audit, a change or a bad request", async () => {
    const list = await app.inject({ method: "GET", url: "/api/vault/items", headers: auth() });
    const audit = await app.inject({ method: "GET", url: "/api/vault/audit", headers: auth() });
    expect(list.statusCode).toBe(200);
    expect(list.headers["cache-control"]).toBe("no-store");
    expect(audit.statusCode).toBe(200);
    for (const text of [list.body, audit.body, patchBody, errBody]) for (const c of CANARIES) expect(text).not.toContain(c);
    expect(errBody).not.toContain("-bad");
  });

  it("keeps secrets out of the hub's log", () => {
    expect(logs.length).toBeGreaterThan(0);
    const text = logs.join("");
    for (const c of CANARIES) expect(text).not.toContain(c);
  });
});

describe("reveal", () => {
  it("returns the saved values to the owner, with no-store, and audits it without a value", async () => {
    const hdr = auth();
    const l = await app.inject({ method: "POST", url: `/api/vault/items/${loginId}/reveal`, headers: hdr });
    expect(l.statusCode, l.body).toBe(200);
    expect(l.headers["cache-control"]).toBe("no-store");
    expect(l.json()).toMatchObject({ id: loginId, type: "login", password: NEWPW });
    expect((await app.inject({ method: "POST", url: `/api/vault/items/${credId}/reveal`, headers: hdr })).json()).toMatchObject({ type: "credential", values: { API_KEY: KEY } });
    expect((await app.inject({ method: "POST", url: `/api/vault/items/${noteId}/reveal`, headers: hdr })).json()).toMatchObject({ type: "note", body: NOTE });
    const audit = await app.inject({ method: "GET", url: "/api/vault/audit", headers: hdr });
    const lines = (audit.json().lines ?? audit.json()) as { action: string; detail: string }[];
    const reveals = lines.filter((x) => x.action === "reveal");
    expect(reveals.length).toBe(3);
    for (const x of reveals) for (const c of CANARIES) expect(x.detail).not.toContain(c);
    for (const c of CANARIES) expect(audit.body).not.toContain(c);
  });

  it("needs a signed-in owner and 404s for an unknown item", async () => {
    expect((await app.inject({ method: "POST", url: `/api/vault/items/${loginId}/reveal` })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/vault/items/vlt_nope/reveal", headers: auth() })).statusCode).toBe(404);
  });
});

describe("SecretBox without a folder", () => {
  it("seals with a memory-only key, and pack still stores plain JSON", () => {
    const box = new SecretBox();
    const s = box.seal({ a: CANARIES[0] });
    expect(s.startsWith("v1:")).toBe(true);
    expect(s).not.toContain(CANARIES[0]);
    expect(box.unseal<{ a: string }>(s)).toEqual({ a: CANARIES[0] });
    expect(box.pack({ a: 1 })).toBe('{"a":1}');
    // another box has another memory-only key, so it can't read it
    expect(() => new SecretBox().unseal(s)).toThrow();
  });

  it("a VaultItems on an unconfigured box still stores nothing readable", () => {
    const box = new SecretBox();
    const fake = Object.assign(Object.create(hub), { secrets: box }) as Hub;
    const items = new (hub.vaultItems.constructor as new (h: Hub) => typeof hub.vaultItems)(fake);
    const made = items.create(ws, "usr_x", { type: "note", name: "tmp", body: "CANARY-unconfigured-body" });
    const row = hub.store.db.prepare("SELECT sealed FROM vault_items WHERE id = ?").get(made.id) as { sealed: string };
    expect(row.sealed.startsWith("v1:")).toBe(true);
    expect(row.sealed).not.toContain("CANARY-unconfigured-body");
    items.remove(ws, "usr_x", made.id);
  });
});

describe("sealSaved", () => {
  it("re-seals an old plain row and reveal still reads it", async () => {
    const at = new Date().toISOString();
    hub.store.db.prepare("INSERT INTO vault_items (id, workspace_id, type, name, site, username, hosts_json, keys_json, sealed, created_by, created_at, updated_at) VALUES (?, ?, 'login', 'Old', 'old.example.com', 'u', '[]', '[]', ?, NULL, ?, ?)").run("vlt_old", ws, JSON.stringify({ password: "OLD-PLAIN" }), at, at);
    expect(hub.vaultItems.sealSaved()).toBe(1);
    const row = hub.store.db.prepare("SELECT sealed FROM vault_items WHERE id = 'vlt_old'").get() as { sealed: string };
    expect(row.sealed.startsWith("v1:")).toBe(true);
    expect(row.sealed).not.toContain("OLD-PLAIN");
    const r = await app.inject({ method: "POST", url: "/api/vault/items/vlt_old/reveal", headers: auth() });
    expect(r.json().password).toBe("OLD-PLAIN");
    expect(hub.vaultItems.sealSaved()).toBe(0);
  });
});

describe("uploads", () => {
  const upload = async (mime: string, bytes = Buffer.from("hello " + mime)) => {
    const r = await app.inject({ method: "POST", url: "/api/files", headers: { ...auth(), "content-type": "application/octet-stream", "x-filename": "f.bin", "x-mime-type": mime }, payload: bytes });
    expect(r.statusCode, r.body).toBe(200);
    return r.json() as { id: string; mime: string; sha256: string };
  };

  it.skipIf(!posix)("keeps files, folders and the key private", async () => {
    const f = await upload("text/plain", Buffer.from("private bytes"));
    const folder = path.join(dir, "files", f.sha256.slice(0, 2));
    expect(mode(path.join(folder, f.sha256))).toBe(0o600);
    expect(mode(folder)).toBe(0o700);
    expect(mode(path.join(dir, "files"))).toBe(0o700);
    expect(mode(path.join(dir, "storage.key"))).toBe(0o600);
  });

  it("normalises the type and serves risky ones as a download", async () => {
    for (const m of ["text/html; charset=utf-8", "TEXT/HTML"]) {
      const f = await upload(m);
      expect(f.mime).toBe("text/html");
      const r = await app.inject({ method: "GET", url: `/api/files/${f.id}`, headers: auth() });
      expect(r.headers["content-type"]).toBe("application/octet-stream");
      expect(String(r.headers["content-disposition"])).toMatch(/^attachment;/);
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(String(r.headers["content-security-policy"])).toContain("sandbox");
      expect(r.headers["cross-origin-resource-policy"]).toBe("same-origin");
    }
    expect((await upload('"><script>')).mime).toBe("application/octet-stream");
    const svg = await upload("image/svg+xml");
    const r = await app.inject({ method: "GET", url: `/api/files/${svg.id}`, headers: auth() });
    expect(String(r.headers["content-disposition"])).toMatch(/^attachment;/);
    expect(r.headers["content-type"]).toBe("application/octet-stream");
  });

  it("fileMime accepts only type/subtype tokens", () => {
    expect(fileMime("Image/PNG ; x=1")).toBe("image/png");
    expect(fileMime(undefined)).toBe("application/octet-stream");
    expect(fileMime("a/b/c")).toBe("application/octet-stream");
  });
});
