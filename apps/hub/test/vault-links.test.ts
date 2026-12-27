import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { formatVaultRef, type LinkedItem, type VaultLinks } from "@bubble-ai/core";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

/** Cross-links between notes, files and passwords: both directions, who may draw them, and that no secret ever rides along. */

const PW = "CANARY-login-password-4b1e77";
const KEYVAL = "CANARY-credential-value-d3a902";
const NOTEBODY = "CANARY-secret-note-body-88c0f1";
const CANARIES = [PW, KEYVAL, NOTEBODY];

let base: string;
let app: FastifyInstance;
let hub: Hub;
let owner: string;
let member: string;
let guest: string;
let agentToken: string;
let otherOwner: string;
let firstOrg: string;
let loginId: string;
let credId: string;
let secretNoteId: string;
let fileId: string;
let bgFileId: string;
const NOTE_A = "shared/Plan ✓ #1.md";
const NOTE_B = "shared/other.md";
const pw = (id: string) => formatVaultRef("password", id);
const file = (id: string) => formatVaultRef("file", id);
const note = (p: string) => formatVaultRef("note", p);

async function call(method: string, url: string, token: string | null, body?: unknown) {
  return app.inject({
    method: method as "GET",
    url,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    payload: body !== undefined ? JSON.stringify(body) : undefined,
  });
}
const links = async (token: string, ref: string) => call("GET", `/api/vault/links?ref=${encodeURIComponent(ref)}`, token);
const get = async (token: string, ref: string) => {
  const r = await links(token, ref);
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as VaultLinks;
};
const link = (token: string, from: string, to: string) => call("POST", "/api/vault/links", token, { from, to });
const unlink = (token: string, from: string, to: string) => call("DELETE", "/api/vault/links", token, { from, to });
const refs = (xs: LinkedItem[]) => xs.map((x) => x.ref).sort();
const put = async (p: string, content: string) => expect((await call("PUT", "/api/vault/note", owner, { path: p, content })).statusCode).toBe(200);

async function upload(token: string, name: string, mime: string, bytes: Buffer) {
  const r = await app.inject({ method: "POST", url: "/api/files", headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream", "x-filename": encodeURIComponent(name), "x-mime-type": mime }, payload: bytes });
  expect(r.statusCode, r.body).toBe(200);
  return (r.json() as { id: string }).id;
}

beforeAll(async () => {
  base = await fsp.mkdtemp(path.join(os.tmpdir(), "bubble-vault-links-"));
  ({ app, hub } = await buildHub({ dataDir: path.join(base, "data"), setupCode: false }));
  const setup = (await call("POST", "/api/setup", null, { email: "me@example.com", name: "Me", password: "password123", features: "everything" })).json();
  owner = setup.token;
  firstOrg = setup.workspace.id;
  const invite = async (role: "member" | "guest", email: string) => {
    const { code } = (await call("POST", "/api/invites", owner, { role })).json();
    const r = await call("POST", "/api/invites/accept", null, { code, email, name: role, password: "password123" });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().token as string;
  };
  member = await invite("member", "member@example.com");
  guest = await invite("guest", "guest@example.com");
  const nodeId = (await call("POST", "/api/nodes", owner, { name: "box" })).json().node.id;
  const agentId = (await call("POST", "/api/agents", owner, { handle: "larry", name: "Larry", harness: "custom", nodeId, greet: "later" })).json().id;
  agentToken = (await call("POST", `/api/agents/${agentId}/token`, owner)).json().token;

  loginId = (await call("POST", "/api/vault/items", owner, { type: "login", name: "Bank login", site: "bank.example.com", username: "me", password: PW })).json().id;
  credId = (await call("POST", "/api/vault/items", owner, { type: "credential", name: "Cloud key", values: { API_KEY: KEYVAL } })).json().id;
  secretNoteId = (await call("POST", "/api/vault/items", owner, { type: "note", name: "Recovery codes", body: NOTEBODY })).json().id;
  fileId = await upload(owner, "report.pdf", "application/pdf", Buffer.from("%PDF-1.4 hello"));
  bgFileId = await upload(owner, "wallpaper.png", "image/png", Buffer.from("png"));
  await call("PUT", "/api/me/prefs", owner, { background: { kind: "photo", url: `/api/files/${bgFileId}` } }).catch(() => undefined);

  await put(NOTE_A, `# Plan\nSee vault://password/${loginId} and [the report](vault://file/${fileId}).\nKeys: <vault://password/${credId}> and vault://password/${secretNoteId}\n`);
  await put(NOTE_B, "# Other\nPlain note.\n");

  const org = await call("POST", "/api/orgs", owner, { name: "Side project" });
  expect(org.statusCode, org.body).toBe(200);
  otherOwner = org.json().token;
  const session = (await call("POST", "/api/auth/login", null, { email: "me@example.com", password: "password123" })).json().token;
  const back = await call("POST", `/api/orgs/${firstOrg}/switch`, session);
  owner = back.json().token;
}, 120_000);

afterAll(async () => {
  await app?.close();
  await fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("bidirectional results", () => {
  it("note → file: the note lists the file, the file lists the note as a backlink", async () => {
    expect((await link(owner, note(NOTE_B), file(fileId))).statusCode).toBe(200);
    const a = await get(owner, note(NOTE_B));
    expect(a.item).toMatchObject({ kind: "note", title: "Other", subtitle: "shared" });
    expect(a.linked.find((x) => x.ref === file(fileId))).toMatchObject({ kind: "file", title: "report.pdf", subtitle: "application/pdf", via: "link" });
    const b = await get(owner, file(fileId));
    expect(b.backlinks.find((x) => x.ref === note(NOTE_B))).toMatchObject({ kind: "note", via: "link" });
  });

  it("file → password: shown on both sides", async () => {
    expect((await link(owner, file(fileId), pw(loginId))).statusCode).toBe(200);
    expect(refs((await get(owner, file(fileId))).linked)).toContain(pw(loginId));
    const p = await get(owner, pw(loginId));
    expect(p.item).toMatchObject({ kind: "password", title: "Bank login", subtitle: "bank.example.com" });
    expect(p.backlinks.find((x) => x.ref === file(fileId))).toMatchObject({ via: "link" });
  });

  it("password → note: shown on both sides", async () => {
    expect((await link(owner, pw(credId), note(NOTE_B))).statusCode).toBe(200);
    const c = await get(owner, pw(credId));
    expect(c.item.subtitle).toBe("Credential");
    expect(c.linked.find((x) => x.ref === note(NOTE_B))).toMatchObject({ via: "link", title: "Other" });
    expect((await get(owner, note(NOTE_B))).backlinks.find((x) => x.ref === pw(credId))).toMatchObject({ via: "link", title: "Cloud key", subtitle: "Credential" });
  });

  it("a vault:// address written in a note shows as via text, both ways, and an explicit link wins", async () => {
    const a = await get(owner, note(NOTE_A));
    expect(a.linked.find((x) => x.ref === pw(loginId))).toMatchObject({ via: "text", title: "Bank login" });
    expect(a.linked.find((x) => x.ref === file(fileId))).toMatchObject({ via: "text", title: "report.pdf" });
    expect(a.linked.find((x) => x.ref === pw(secretNoteId))).toMatchObject({ via: "text", subtitle: "Secure note" });
    const p = await get(owner, pw(loginId));
    expect(p.backlinks.find((x) => x.ref === note(NOTE_A))).toMatchObject({ via: "text", title: "Plan", subtitle: "shared" });
    // linking explicitly turns the entry into a "link"
    expect((await link(owner, note(NOTE_A), pw(loginId))).statusCode).toBe(200);
    const again = await get(owner, note(NOTE_A));
    expect(again.linked.filter((x) => x.ref === pw(loginId))).toHaveLength(1);
    expect(again.linked.find((x) => x.ref === pw(loginId))!.via).toBe("link");
    await unlink(owner, note(NOTE_A), pw(loginId));
    expect((await get(owner, note(NOTE_A))).linked.find((x) => x.ref === pw(loginId))!.via).toBe("text");
  });

  it("DELETE removes only the explicit link, and a note moved to a new path keeps its links", async () => {
    expect((await unlink(owner, file(fileId), pw(loginId))).statusCode).toBe(200);
    expect(refs((await get(owner, file(fileId))).linked)).not.toContain(pw(loginId));
    await put("shared/mover.md", "# Mover\nhi\n");
    await link(owner, note("shared/mover.md"), file(fileId));
    await link(owner, pw(credId), note("shared/mover.md"));
    const moved = await call("POST", "/api/vault/move", owner, { from: "shared/mover.md", to: "shared/moved here.md" });
    expect(moved.statusCode, moved.body).toBe(200);
    const m = await get(owner, note("shared/moved here.md"));
    expect(refs(m.linked)).toContain(file(fileId));
    expect(refs(m.backlinks)).toContain(pw(credId));
    expect((await links(owner, note("shared/mover.md"))).statusCode).toBe(404);
    expect(refs((await get(owner, pw(credId))).linked)).toContain(note("shared/moved here.md"));
    expect(refs((await get(owner, pw(credId))).linked)).not.toContain(note("shared/mover.md"));
  });
});

describe("no secret ever rides along", () => {
  const everyone = () => [note(NOTE_A), note(NOTE_B), file(fileId), pw(loginId), pw(credId), pw(secretNoteId)];

  it("links, targets, search and the note itself carry no canary", async () => {
    for (const to of [pw(loginId), pw(credId), pw(secretNoteId)]) {
      await link(owner, note(NOTE_B), to);
      await link(owner, file(fileId), to);
      await link(owner, to, note(NOTE_B));
      await link(owner, to, file(fileId));
    }
    const seen: string[] = [];
    for (const ref of everyone()) seen.push((await links(owner, ref)).body);
    for (const q of ["Bank", "Cloud", "Recovery", "bank.example.com", "", ...CANARIES]) {
      for (const kind of ["", "&kind=password", "&kind=file", "&kind=note"]) {
        const r = await call("GET", `/api/vault/link-targets?q=${encodeURIComponent(q)}${kind}`, owner);
        expect(r.statusCode).toBe(200);
        seen.push(r.body);
      }
    }
    for (const q of CANARIES) seen.push((await call("GET", `/api/vault/search?q=${encodeURIComponent(q)}`, owner)).body);
    seen.push((await call("GET", `/api/vault/note?path=${encodeURIComponent(NOTE_A)}`, owner)).body.replace(/CANARY-NONE/g, ""));
    seen.push((await call("GET", "/api/vault/notes", owner)).body, (await call("GET", "/api/vault/graph", owner)).body);
    for (const body of seen) for (const c of CANARIES) expect(body).not.toContain(c);
    // the picker finds a password by name, with a label and nothing else
    const found = (await call("GET", "/api/vault/link-targets?q=Bank", owner)).json() as LinkedItem[];
    expect(found.find((x) => x.ref === pw(loginId))).toEqual({ ref: pw(loginId), kind: "password", id: loginId, title: "Bank login", subtitle: "bank.example.com", via: "link" });
    expect((await call("GET", `/api/vault/link-targets?q=${KEYVAL}`, owner)).json()).toEqual([]);
  });

  it("the stored link rows hold addresses only", () => {
    const rows = hub.store.db.prepare("SELECT * FROM vault_item_links").all();
    const dump = JSON.stringify(rows);
    for (const c of CANARIES) expect(dump).not.toContain(c);
    expect(rows.length).toBeGreaterThan(0);
  });
});

describe("who may use it", () => {
  it("is for people: 401 without a token, 403 for agents", async () => {
    const calls: Array<[string, string, unknown?]> = [
      ["GET", `/api/vault/links?ref=${encodeURIComponent(note(NOTE_A))}`],
      ["POST", "/api/vault/links", { from: note(NOTE_A), to: note(NOTE_B) }],
      ["DELETE", "/api/vault/links", { from: note(NOTE_A), to: note(NOTE_B) }],
      ["GET", "/api/vault/link-targets?q=a"],
    ];
    for (const [m, u, b] of calls) {
      expect((await call(m, u, null, b)).statusCode, `${m} ${u}`).toBe(401);
      expect((await call(m, u, agentToken, b)).statusCode, `${m} ${u}`).toBe(403);
    }
  });

  it("guests never see passwords in links or targets", async () => {
    expect((await links(guest, pw(loginId))).statusCode).toBe(404);
    const t = await call("GET", "/api/vault/link-targets?q=", guest);
    expect(t.statusCode).toBe(200);
    expect((t.json() as LinkedItem[]).some((x) => x.kind === "password")).toBe(false);
    expect((await call("GET", "/api/vault/link-targets?q=Bank&kind=password", guest)).json()).toEqual([]);
    const f = await get(guest, file(fileId));
    expect(f.linked.some((x) => x.kind === "password")).toBe(false);
    expect(f.backlinks.some((x) => x.kind === "password")).toBe(false);
    const n = await get(guest, note(NOTE_A));
    expect(n.linked.some((x) => x.kind === "password")).toBe(false);
    for (const body of [JSON.stringify(f), JSON.stringify(n)]) expect(body).not.toMatch(/Bank login|Cloud key|Recovery codes/);
  });

  it("permission to draw: note needs edit, password needs owner, file needs a non-guest", async () => {
    expect((await link(guest, file(fileId), note(NOTE_B))).statusCode).toBe(403);
    expect((await unlink(guest, file(fileId), note(NOTE_B))).statusCode).toBe(403);
    expect((await link(guest, note(NOTE_B), file(fileId))).statusCode).toBe(403);
    expect((await link(member, pw(loginId), file(fileId))).statusCode).toBe(403);
    expect((await unlink(member, pw(loginId), file(fileId))).statusCode).toBe(403);
    expect((await link(member, file(fileId), note(NOTE_A))).statusCode).toBe(200);
    expect((await unlink(member, file(fileId), note(NOTE_A))).statusCode).toBe(200);
    expect((await link(member, note(NOTE_B), file(fileId))).statusCode).toBe(200);
    expect((await link(owner, pw(loginId), file(fileId))).statusCode).toBe(200);
    expect((await unlink(owner, pw(loginId), file(fileId))).statusCode).toBe(200);
  });

  it("leaves out other organizations' items and notes the caller can't read; invisible refs are 404", async () => {
    // another organization sees none of this
    for (const ref of [file(fileId), pw(loginId), note(NOTE_A)]) expect((await links(otherOwner, ref)).statusCode, ref).toBe(404);
    expect((await link(otherOwner, file(fileId), pw(loginId))).statusCode).toBe(404);
    const t = (await call("GET", "/api/vault/link-targets?q=", otherOwner)).json() as LinkedItem[];
    expect(t.some((x) => [fileId, loginId, credId].includes(x.id) || x.id === NOTE_A)).toBe(false);
    // and its own items never turn up here
    const otherFile = await upload(otherOwner, "theirs.txt", "text/plain", Buffer.from("x"));
    expect((await links(owner, file(otherFile))).statusCode).toBe(404);
    expect((await link(owner, file(fileId), file(otherFile))).statusCode).toBe(404);
    // a note the caller can't read (a private note of an agent's) is left out, not named
    const lonely = "agents/someone-else/private plans.md";
    await put(lonely, `# Hidden plans\nlinks vault://file/${fileId}\n`);
    await link(owner, note(lonely), file(fileId));
    const f = await get(owner, file(fileId));
    expect(f.backlinks.some((x) => x.ref === note(lonely))).toBe(true);
    const asGuest = await get(guest, file(fileId));
    expect(JSON.stringify(asGuest)).not.toContain("private plans");
    expect(JSON.stringify(asGuest)).not.toContain("Hidden plans");
    expect((await links(guest, note(lonely))).statusCode).toBe(404);
    expect((await call("GET", "/api/vault/link-targets?q=plans", guest)).json()).toEqual([]);
    // chat backgrounds aren't shared files
    expect((await call("GET", "/api/vault/link-targets?q=wallpaper&kind=file", owner)).json()).toEqual([]);
  });

  it("refuses self-links and malformed refs with 400", async () => {
    expect((await link(owner, note(NOTE_A), note(NOTE_A))).statusCode).toBe(400);
    expect((await link(owner, pw(loginId), pw(loginId))).statusCode).toBe(400);
    for (const bad of ["vault://note/../x.md", "vault://password/a b", "javascript:alert(1)", "vault://file/", "not a ref"]) {
      expect((await link(owner, bad, note(NOTE_A))).statusCode, bad).toBe(400);
      expect((await link(owner, note(NOTE_A), bad)).statusCode, bad).toBe(400);
      expect((await unlink(owner, note(NOTE_A), bad)).statusCode, bad).toBe(400);
      expect((await links(owner, bad)).statusCode, bad).toBe(400);
    }
    expect((await link(owner, note(NOTE_A), "vault://file/nope")).statusCode).toBe(404);
    expect((await link(owner, note("shared/ghost.md"), note(NOTE_A))).statusCode).toBe(404);
  });

  it("responses are never cached", async () => {
    for (const r of [await links(owner, note(NOTE_A)), await call("GET", "/api/vault/link-targets?q=", owner), await link(owner, note(NOTE_B), file(fileId))]) expect(r.headers["cache-control"]).toBe("no-store");
  });
});

describe("cleanup", () => {
  it("deleting a password removes its links in both directions", async () => {
    const id = (await call("POST", "/api/vault/items", owner, { type: "login", name: "Temp", site: "temp.example.com", password: "tmp-pw-1" })).json().id as string;
    await link(owner, pw(id), file(fileId));
    await link(owner, note(NOTE_B), pw(id));
    expect(refs((await get(owner, file(fileId))).backlinks)).toContain(pw(id));
    expect((await call("DELETE", `/api/vault/items/${id}`, owner)).statusCode).toBe(200);
    expect(refs((await get(owner, file(fileId))).backlinks)).not.toContain(pw(id));
    expect(refs((await get(owner, note(NOTE_B))).linked)).not.toContain(pw(id));
    expect(hub.vaultLinks.linksOf(firstOrg, pw(id))).toEqual([]);
    expect(hub.vaultLinks.backlinksOf(firstOrg, pw(id))).toEqual([]);
    expect((await links(owner, pw(id))).statusCode).toBe(404);
  });

  it("deleting a note removes its links in both directions", async () => {
    await put("shared/doomed.md", "# Doomed\n");
    await link(owner, note("shared/doomed.md"), file(fileId));
    await link(owner, pw(credId), note("shared/doomed.md"));
    expect((await call("DELETE", `/api/vault/note?path=${encodeURIComponent("shared/doomed.md")}`, owner)).statusCode).toBe(200);
    expect(refs((await get(owner, file(fileId))).backlinks)).not.toContain(note("shared/doomed.md"));
    expect(refs((await get(owner, pw(credId))).linked)).not.toContain(note("shared/doomed.md"));
    expect(hub.vaultLinks.backlinksOf(firstOrg, note("shared/doomed.md"))).toEqual([]);
  });

  it("a text reference to a deleted item shows as deleted, for people who could have read it", async () => {
    await put("shared/dangling.md", "# Dangling\nsee vault://password/gone_item and vault://note/shared/nowhere.md\n");
    const d = await get(owner, note("shared/dangling.md"));
    expect(d.linked.filter((x) => x.missing)).toEqual([
      expect.objectContaining({ ref: "vault://password/gone_item", title: "Deleted item", subtitle: null, via: "text", missing: true }),
      expect.objectContaining({ ref: note("shared/nowhere.md"), title: "Deleted item", missing: true }),
    ]);
    const g = await get(guest, note("shared/dangling.md"));
    expect(g.linked.some((x) => x.ref === "vault://password/gone_item")).toBe(false);
  });
});
