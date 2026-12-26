import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

/** Who may reach the Vault (notes, files, passwords), what leaks to nobody, and what a path can't escape. */

const CANARY = "CANARY-pw-9f3a1c77";
const OUTSIDE_CANARY = "OUTSIDE-canary-51d8e2b0";

let base: string;
let dir: string;
let outsideDir: string;
let app: FastifyInstance;
let hub: Hub;
let owner: string;
let member: string;
let guest: string;
let agentToken: string;
let otherOwner: string;
let firstOrg: string;
let secondOrg: string;
let itemId: string;
let agentId: string;
let otherAgentId: string;
let fileId: string;

async function call(method: string, url: string, token: string | null, body?: unknown, headers: Record<string, string> = {}) {
  return app.inject({
    method: method as "GET",
    url,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    payload: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function upload(token: string, name: string, mime: string, bytes: Buffer) {
  const r = await app.inject({
    method: "POST",
    url: "/api/files",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream", "x-filename": encodeURIComponent(name), "x-mime-type": mime },
    payload: bytes,
  });
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as { id: string };
}

beforeAll(async () => {
  base = await fsp.mkdtemp(path.join(os.tmpdir(), "bubble-vault-auth-"));
  dir = path.join(base, "data");
  outsideDir = path.join(base, "outside");
  await fsp.mkdir(outsideDir);
  ({ app, hub } = await buildHub({ dataDir: dir, setupCode: false }));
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

  // a password item holding the canary, a node and an agent (with its own token) in the first organization
  const made = await call("POST", "/api/vault/items", owner, { type: "login", name: "Bank", site: "bank.example.com", username: "me", password: CANARY });
  expect(made.statusCode, made.body).toBe(200);
  itemId = made.json().id;
  const nodeId = (await call("POST", "/api/nodes", owner, { name: "box" })).json().node.id;
  agentId = (await call("POST", "/api/agents", owner, { handle: "larry", name: "Larry", harness: "custom", nodeId, greet: "later" })).json().id;
  agentToken = (await call("POST", `/api/agents/${agentId}/token`, owner)).json().token;
  fileId = (await upload(owner, "private.txt", "text/plain", Buffer.from(`file holding ${CANARY}`))).id;

  // a second organization: making it moves the creating token there, so a fresh sign-in (a separate session) goes back to the first
  const org = await call("POST", "/api/orgs", owner, { name: "Side project" });
  expect(org.statusCode, org.body).toBe(200);
  secondOrg = org.json().org.id;
  otherOwner = org.json().token;
  const session = (await call("POST", "/api/auth/login", null, { email: "me@example.com", password: "password123" })).json().token;
  const back = await call("POST", `/api/orgs/${firstOrg}/switch`, session);
  expect(back.statusCode, back.body).toBe(200);
  owner = back.json().token;
  // the other organization has its own device and agent
  const n2 = (await call("POST", "/api/nodes", otherOwner, { name: "box2" }));
  if (n2.statusCode === 200) {
    const a2 = await call("POST", "/api/agents", otherOwner, { handle: "mallory", name: "Mallory", harness: "custom", nodeId: n2.json().node.id, greet: "later" });
    if (a2.statusCode === 200) otherAgentId = a2.json().id;
  }
}, 120_000);

afterAll(async () => {
  await app?.close();
  await fsp.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const vaultRoot = () => hub.vault(firstOrg).root;

// --- 1. nobody without a sign-in -------------------------------------------------------------------

const ROUTES: Array<[string, string, unknown?]> = [
  ["GET", "/api/vault/notes"],
  ["GET", "/api/vault/graph"],
  ["GET", "/api/vault/note?path=x"],
  ["PUT", "/api/vault/note", { path: "shared/x.md", content: "x" }],
  ["POST", "/api/vault/append", { path: "shared/x.md", content: "x" }],
  ["POST", "/api/vault/move", { from: "shared/a.md", to: "shared/b.md" }],
  ["GET", "/api/vault/mentions"],
  ["POST", "/api/vault/link-mention", { path: "shared/x.md" }],
  ["GET", "/api/vault/handoffs"],
  ["DELETE", "/api/vault/note?path=shared/x.md"],
  ["GET", "/api/vault/search?q=x"],
  ["GET", "/api/vault/resolve?target=x"],
  ["GET", "/api/vault/history?path=shared/x.md"],
  ["GET", "/api/vault/at?path=shared/x.md&rev=abc"],
  ["POST", "/api/vault/sync", {}],
  ["GET", "/api/vault/blame?path=shared/x.md"],
  ["GET", "/api/vault/changes"],
  ["GET", "/api/vault/items"],
  ["POST", "/api/vault/items", { type: "note", name: "n", body: "b" }],
  ["PATCH", "/api/vault/items/ITEM", { name: "n" }],
  ["DELETE", "/api/vault/items/ITEM"],
  ["POST", "/api/vault/items/ITEM/reveal", {}],
  ["PUT", "/api/vault/grants/vault:ITEM/AGENT", {}],
  ["DELETE", "/api/vault/grants/vault:ITEM/AGENT"],
  ["GET", "/api/vault/audit"],
  ["GET", "/api/vault/mine"],
  ["POST", "/api/vault/fetch", { item: "x", url: "https://example.com" }],
  ["POST", "/api/vault/run", { item: "x", command: "true" }],
  ["POST", "/api/vault/read", { item: "x" }],
  ["POST", "/api/files", undefined],
  ["GET", "/api/files"],
  ["GET", "/api/files/FILE"],
];

describe("no sign-in, no Vault", () => {
  const fill = (u: string) => u.replace("ITEM", itemId).replace("AGENT", agentId).replace("FILE", fileId);
  const cases = ROUTES.flatMap(([m, u, b]) => [[m, u, b, null], [m, u, b, "garbage-token-123"]] as const);
  it.each(cases)("%s %s → 401 (token: %s, %s)", async (method, url, body, token) => {
    const r = await app.inject({
      method: method as "GET",
      url: fill(url),
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      payload: body !== undefined ? JSON.stringify(body) : undefined,
    });
    expect(r.statusCode, r.body).toBe(401);
    expect(r.body).not.toContain(CANARY);
    expect(r.body).not.toContain(itemId);
  });
});

// --- 2. roles ---------------------------------------------------------------------------------------

describe("roles", () => {
  it("a member can't add, change, delete, reveal, give out or audit passwords", async () => {
    const tries: Array<[string, string, unknown?]> = [
      ["POST", "/api/vault/items", { type: "login", name: "x", site: "x.example.com", password: "pw-from-member" }],
      ["PATCH", `/api/vault/items/${itemId}`, { name: "hijacked" }],
      ["DELETE", `/api/vault/items/${itemId}`],
      ["POST", `/api/vault/items/${itemId}/reveal`, {}],
      ["PUT", `/api/vault/grants/vault:${itemId}/${agentId}`, {}],
      ["DELETE", `/api/vault/grants/vault:${itemId}/${agentId}`],
      ["GET", "/api/vault/audit"],
    ];
    for (const [m, u, b] of tries) {
      const r = await call(m, u, member, b);
      expect(r.statusCode, `${m} ${u}: ${r.body}`).toBe(403);
      expect(r.body).not.toContain(CANARY);
    }
    // nothing changed
    const list = (await call("GET", "/api/vault/items", owner)).json();
    expect(list.items.map((i: any) => i.name)).toEqual(["Bank"]);
  });

  it("a member sees what there is but never a value", async () => {
    const r = await call("GET", "/api/vault/items", member);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Bank");
    expect(r.body).not.toContain(CANARY);
  });

  it("a guest can't list the Vault's items", async () => {
    const r = await call("GET", "/api/vault/items", guest);
    expect(r.statusCode).toBe(403);
    expect(r.body).not.toContain(CANARY);
    for (const [m, u] of [["POST", `/api/vault/items/${itemId}/reveal`], ["GET", "/api/vault/audit"]] as const) {
      const g = await call(m, u, guest, m === "POST" ? {} : undefined);
      expect(g.statusCode, `${m} ${u}`).toBe(403);
    }
  });

  it("a person (even the owner) is refused on the agents-only routes", async () => {
    for (const [m, u, b] of [["GET", "/api/vault/mine"], ["POST", "/api/vault/fetch", { item: "x", url: "https://example.com" }], ["POST", "/api/vault/run", { item: "x", command: "true" }], ["POST", "/api/vault/read", { item: "x" }]] as const) {
      const r = await call(m, u, owner, b);
      expect(r.statusCode, `${m} ${u}: ${r.body}`).toBe(403);
      expect(r.body).not.toContain(CANARY);
    }
  });

  it("an agent can't use the people-only password routes", async () => {
    for (const [m, u, b] of [["GET", "/api/vault/items"], ["POST", "/api/vault/items", { type: "note", name: "n", body: "b" }], ["POST", `/api/vault/items/${itemId}/reveal`, {}], ["PATCH", `/api/vault/items/${itemId}`, { name: "x" }], ["DELETE", `/api/vault/items/${itemId}`], ["PUT", `/api/vault/grants/vault:${itemId}/${agentId}`, {}], ["GET", "/api/vault/audit"]] as const) {
      const r = await call(m, u, agentToken, b);
      expect(r.statusCode, `${m} ${u}: ${r.body}`).toBe(403);
      expect(r.body).not.toContain(CANARY);
    }
  });

  it("an agent with no grant can't read an item", async () => {
    const r = await call("POST", "/api/vault/read", agentToken, { item: itemId });
    expect(r.body).not.toContain(CANARY);
    expect(r.statusCode).not.toBe(200);
  });
});

// --- 3. another organization ------------------------------------------------------------------------

describe("another organization", () => {
  it("can't see, change, delete, reveal or give out the first organization's item", async () => {
    const tries: Array<[string, string, unknown?]> = [
      ["PATCH", `/api/vault/items/${itemId}`, { name: "hijacked", password: "stolen" }],
      ["POST", `/api/vault/items/${itemId}/reveal`, {}],
      ["PUT", `/api/vault/grants/vault:${itemId}/${agentId}`, {}],
      ["DELETE", `/api/vault/grants/vault:${itemId}/${agentId}`],
      ["DELETE", `/api/vault/items/${itemId}`],
    ];
    if (otherAgentId) tries.push(["PUT", `/api/vault/grants/vault:${itemId}/${otherAgentId}`, {}]);
    for (const [m, u, b] of tries) {
      const r = await call(m, u, otherOwner, b);
      expect([403, 404], `${m} ${u}: ${r.statusCode} ${r.body}`).toContain(r.statusCode);
      expect(r.body).not.toContain(CANARY);
    }
    const list = await call("GET", "/api/vault/items", otherOwner);
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain(itemId);
    expect(list.json().items).toEqual([]);
    expect(list.body).not.toContain(CANARY);
    // the first organization's item is untouched: same name, not deleted, no grant made
    const mine = (await call("GET", "/api/vault/items", owner)).json();
    expect(mine.items.map((i: any) => i.name)).toEqual(["Bank"]);
    expect(JSON.stringify(mine)).not.toContain("stolen");
    const audit = (await call("GET", "/api/vault/audit", owner)).body;
    expect(audit).not.toContain("hijacked");
  });

  it("can't download the first organization's file, or list it", async () => {
    const r = await call("GET", `/api/files/${fileId}`, otherOwner);
    expect(r.statusCode).toBe(404);
    expect(r.body).not.toContain(CANARY);
    const list = await call("GET", "/api/files", otherOwner);
    expect(list.body).not.toContain(fileId);
    expect((await call("GET", `/api/files/${fileId}`, owner)).statusCode).toBe(200);
  });

  it("doesn't share notes either", async () => {
    expect((await call("PUT", "/api/vault/note", owner, { path: "shared/private-note.md", content: `# note\n${CANARY}` })).statusCode).toBe(200);
    const list = await call("GET", "/api/vault/notes", otherOwner);
    expect(list.body).not.toContain("private-note");
    const r = await call("GET", "/api/vault/note?path=shared/private-note.md", otherOwner);
    expect(r.statusCode).toBe(404);
    expect(r.body).not.toContain(CANARY);
  });
});

// --- 4. paths that try to get out -------------------------------------------------------------------

describe("note paths can't escape the vault", () => {
  /** Raw query-string forms (what a client could send on the wire). */
  const QUERY_BAD = ["../secret", "shared/../../x", "..%2F..%2Fx", "%2e%2e/x", "%2e%2e%2fx", "..%5Cx", "shared%5C..%5C..%5Cx", "a%00b.md", "shared/a%00.md", ".git/config", ".git%2Fconfig", "shared/../.git/config"];
  /** Literal values for a JSON body (a JSON string isn't URL-decoded). */
  const BODY_BAD = ["../secret", "shared/../../x", "..\\x", "a\u0000b.md", ".git/config", "shared/../../../x"];
  const read = ["/api/vault/note", "/api/vault/history", "/api/vault/at"];

  it.each(read.flatMap((u) => QUERY_BAD.map((p) => [u, p] as const)))("GET %s?path=%s → 400", async (u, p) => {
    const r = await call("GET", `${u}?path=${p}&rev=HEAD`, owner);
    expect(r.statusCode, r.body).toBe(400);
  });
  it.each(QUERY_BAD)("DELETE /api/vault/note?path=%s → 400", async (p) => {
    const r = await call("DELETE", `/api/vault/note?path=${p}`, owner);
    expect(r.statusCode, r.body).toBe(400);
  });
  it.each(BODY_BAD)("PUT /api/vault/note %j → 400", async (p) => {
    const r = await call("PUT", "/api/vault/note", owner, { path: p, content: "pwned" });
    expect(r.statusCode, r.body).toBe(400);
  });
  it.each(BODY_BAD)("POST /api/vault/move to or from %j → 400", async (p) => {
    expect((await call("POST", "/api/vault/move", owner, { from: "shared/Welcome.md", to: p })).statusCode).toBe(400);
    expect((await call("POST", "/api/vault/move", owner, { from: p, to: "shared/ok.md" })).statusCode).toBe(400);
  });

  it("wrote nothing outside the vault", async () => {
    expect(fs.readdirSync(base).sort()).toEqual(["data", "outside"]);
    expect(fs.readdirSync(dir)).not.toContain("secret");
    expect(fs.readdirSync(dir)).not.toContain("x");
    expect(fs.existsSync(path.join(vaultRoot(), ".git", "config.md"))).toBe(false);
    expect(fs.existsSync(path.join(vaultRoot(), "shared", "ok.md"))).toBe(false);
  });

  describe("through a symlink", () => {
    let secretFile: string;
    let otherFile: string;
    beforeAll(() => {
      secretFile = path.join(outsideDir, "secret.md");
      otherFile = path.join(outsideDir, "x.md");
      fs.writeFileSync(secretFile, `# secret\n${OUTSIDE_CANARY}\n`);
      fs.writeFileSync(otherFile, `# x\n${OUTSIDE_CANARY}\n`);
      fs.symlinkSync(secretFile, path.join(vaultRoot(), "shared", "evil.md"));
      fs.symlinkSync(outsideDir, path.join(vaultRoot(), "shared", "out"));
    });

    const responses: string[] = [];
    const run = async (m: string, u: string, b?: unknown) => {
      const r = await call(m, u, owner, b);
      responses.push(r.body);
      return r;
    };

    it("refuses to read, write or delete a file symlink", async () => {
      expect((await run("GET", "/api/vault/note?path=shared/evil.md")).statusCode).toBe(400);
      expect((await run("PUT", "/api/vault/note", { path: "shared/evil.md", content: "overwritten" })).statusCode).toBe(400);
      expect((await run("POST", "/api/vault/append", { path: "shared/evil.md", content: "appended" })).statusCode).toBe(400);
      expect((await run("DELETE", "/api/vault/note?path=shared/evil.md")).statusCode).toBe(400);
      expect((await run("GET", "/api/vault/history?path=shared/evil.md")).statusCode).toBe(400);
    });

    it("refuses to read, write or delete through a folder symlink", async () => {
      expect((await run("GET", "/api/vault/note?path=shared/out/x.md")).statusCode).toBe(400);
      expect((await run("PUT", "/api/vault/note", { path: "shared/out/x.md", content: "overwritten" })).statusCode).toBe(400);
      expect((await run("PUT", "/api/vault/note", { path: "shared/out/new.md", content: "new" })).statusCode).toBe(400);
      expect((await run("DELETE", "/api/vault/note?path=shared/out/x.md")).statusCode).toBe(400);
      expect((await run("POST", "/api/vault/move", { from: "shared/Welcome.md", to: "shared/out/moved.md" })).statusCode).toBe(400);
      expect((await run("POST", "/api/vault/move", { from: "shared/out/x.md", to: "shared/moved.md" })).statusCode).toBe(400);
    });

    it("left the outside files as they were, and never showed their contents", () => {
      expect(fs.readFileSync(secretFile, "utf8")).toBe(`# secret\n${OUTSIDE_CANARY}\n`);
      expect(fs.readFileSync(otherFile, "utf8")).toBe(`# x\n${OUTSIDE_CANARY}\n`);
      expect(fs.readdirSync(outsideDir).sort()).toEqual(["secret.md", "x.md"]);
      expect(fs.lstatSync(path.join(vaultRoot(), "shared", "evil.md")).isSymbolicLink()).toBe(true);
      for (const b of responses) expect(b).not.toContain(OUTSIDE_CANARY);
    });

    it("keeps the symlinked files out of listings, search and the graph", async () => {
      for (const u of ["/api/vault/notes", "/api/vault/graph", `/api/vault/search?q=${OUTSIDE_CANARY}`]) {
        const r = await call("GET", u, owner);
        expect(r.body, u).not.toContain(OUTSIDE_CANARY);
      }
    });
  });
});

// --- 5. uploads can't run as part of the app --------------------------------------------------------

describe("uploaded files can't carry a script", () => {
  const uploads: Array<[string, string, string, string]> = [
    ["page.html", "text/html", "<script>alert(1)</script>", "html"],
    ["page-caps.html", "TEXT/HTML; charset=utf-8", "<script>alert(1)</script>", "html with parameters"],
    ["pic.svg", "image/svg+xml", `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>`, "svg"],
    ["page.xhtml", "application/xhtml+xml", `<html xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></html>`, "xhtml"],
    ["data.xml", "text/xml", `<x:s xmlns:x="http://www.w3.org/1999/xhtml"><x:script>alert(1)</x:script></x:s>`, "xml"],
    ["app.js", "application/javascript", "alert(1)", "javascript"],
  ];
  it.each(uploads)("%s as %s is served as a download in a sandbox (%s)", async (name, mime, body) => {
    const f = await upload(owner, name, mime, Buffer.from(body));
    const r = await call("GET", `/api/files/${f.id}`, owner);
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("application/octet-stream");
    expect(String(r.headers["content-disposition"])).toMatch(/^attachment/);
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(String(r.headers["content-security-policy"])).toContain("sandbox");
  });

  it("a PNG stays inline with its own type", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const f = await upload(owner, "pic.png", "image/png", png);
    const r = await call("GET", `/api/files/${f.id}`, owner);
    expect(r.headers["content-type"]).toBe("image/png");
    expect(String(r.headers["content-disposition"])).toMatch(/^inline/);
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(String(r.headers["content-security-policy"])).toContain("sandbox");
  });
});

// --- 6. reveal (the owner's only way to see a password) ---------------------------------------------

describe("reveal", () => {
  it("gives the owner the password, uncached", async () => {
    const r = await call("POST", `/api/vault/items/${itemId}/reveal`, owner, {});
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ id: itemId, type: "login", password: CANARY });
    expect(String(r.headers["cache-control"])).toContain("no-store");
  });

  it("leaves a line in the audit that never holds the value", async () => {
    const r = await call("GET", "/api/vault/audit", owner);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("reveal");
    expect(r.body).not.toContain(CANARY);
  });

  it("is a 404 for the same id from another organization, and a 404 for an unknown id", async () => {
    const r = await call("POST", `/api/vault/items/${itemId}/reveal`, otherOwner, {});
    expect(r.statusCode).toBe(404);
    expect(r.body).not.toContain(CANARY);
    expect((await call("POST", "/api/vault/items/nope/reveal", owner, {})).statusCode).toBe(404);
  });

  it("is stored sealed, not as plain text, on disk", async () => {
    const row = hub.store.db.prepare("SELECT sealed FROM vault_items WHERE id = ?").get(itemId) as { sealed: string };
    expect(row.sealed).not.toContain(CANARY);
    expect(row.sealed.startsWith("v1:")).toBe(true);
  });

  it("every password response is uncacheable", async () => {
    for (const [m, u, b] of [["GET", "/api/vault/items"], ["PATCH", `/api/vault/items/${itemId}`, { name: "Bank" }]] as const) {
      const r = await call(m, u, owner, b);
      expect(String(r.headers["cache-control"]), `${m} ${u}`).toContain("no-store");
    }
  });
});
