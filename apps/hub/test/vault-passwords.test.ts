import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

/** Editing a login: url, notes and tags, change tracking in the audit, the reveal reason, and logins without a site. */

const PW = "CANARY-pw-one-5a1f";
const PW2 = "CANARY-pw-two-9c2e";
const NOTES = "CANARY-notes-recovery-8d3b";
const NOTES2 = "CANARY-notes-newer-1b7a";
const CANARIES = [PW, PW2, NOTES, NOTES2];

let dir: string;
let app: FastifyInstance;
let hub: Hub;
let token: string;
let ws: string;
const auth = () => ({ authorization: `Bearer ${token}` });
const wait = () => new Promise((r) => setTimeout(r, 5));
const patch = (id: string, payload: unknown) => app.inject({ method: "PATCH", url: `/api/vault/items/${id}`, headers: auth(), payload: payload as never });
const reveal = async (id: string, payload?: unknown) => (await app.inject({ method: "POST", url: `/api/vault/items/${id}/reveal`, headers: auth(), ...(payload ? { payload: payload as never } : {}) })).json();
const lines = async (id: string) => (await app.inject({ method: "GET", url: `/api/vault/audit?item=vault:${id}`, headers: auth() })).json() as { action: string; detail: string }[];
const create = async (payload: unknown) => {
  const r = await app.inject({ method: "POST", url: "/api/vault/items", headers: auth(), payload: payload as never });
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
};

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-vault-passwords-"));
  ({ app, hub } = await buildHub({ dataDir: dir, setupCode: false }));
  token = (await app.inject({ method: "POST", url: "/api/setup", payload: { email: "me@example.com", name: "Me", password: "password123", features: "everything" } })).json().token;
  ws = hub.store.firstWorkspace()!.id;
});
afterAll(async () => {
  await app?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("a login with url, notes and tags", () => {
  let id: string;
  let at: string;

  it("saves them, showing only hasNotes", async () => {
    const s = await create({ type: "login", name: "Mail", url: "https://www.Example.com/login?x=1", username: "me", password: PW, notes: NOTES, tags: [" work ", "Work", "mail"] });
    id = s.id;
    at = s.updatedAt;
    expect(s).toMatchObject({ site: "example.com", url: "https://www.example.com/login?x=1", tags: ["work", "mail"], hasNotes: true, hosts: ["example.com"] });
    const text = JSON.stringify(s);
    expect(text).not.toContain(NOTES);
    expect(text).not.toContain(PW);
    expect(s).not.toHaveProperty("notes");
    expect(s).not.toHaveProperty("password");
    expect(await reveal(id)).toMatchObject({ password: PW, notes: NOTES });
  });

  it("changes one field at a time, bumping updatedAt and keeping the rest", async () => {
    const step = async (body: Record<string, unknown>, check: (s: any) => void) => {
      await wait();
      const r = await patch(id, body);
      expect(r.statusCode, r.body).toBe(200);
      const s = r.json();
      check(s);
      expect(s.updatedAt > at).toBe(true);
      at = s.updatedAt;
    };
    await step({ name: "Mail 2" }, (s) => expect(s.name).toBe("Mail 2"));
    await step({ username: "you" }, (s) => expect(s.username).toBe("you"));
    await step({ site: "other.org" }, (s) => expect(s).toMatchObject({ site: "other.org", hosts: ["other.org"] }));
    await step({ url: "http://other.org/signin" }, (s) => expect(s.url).toBe("http://other.org/signin"));
    await step({ password: PW2 }, () => {});
    await step({ notes: NOTES2 }, (s) => expect(s.hasNotes).toBe(true));
    await step({ tags: ["a", "b", "A"] }, (s) => expect(s.tags).toEqual(["a", "b"]));
    expect(await reveal(id)).toMatchObject({ password: PW2, notes: NOTES2 });
    const s = (await app.inject({ method: "GET", url: "/api/vault/items", headers: auth() })).json().items.find((x: { id: string }) => x.id === id);
    expect(s).toMatchObject({ name: "Mail 2", username: "you", site: "other.org", url: "http://other.org/signin", hasNotes: true, tags: ["a", "b"] });
  });

  it("audits the names of what changed, never a value", async () => {
    await wait();
    await patch(id, { password: "CANARY-pw-three-4e4e", tags: ["z"] });
    const up = (await lines(id)).filter((l) => l.action === "update");
    expect(up[0].detail).toBe("changed password, tags");
    for (const l of up) for (const c of [...CANARIES, "CANARY-pw-three-4e4e"]) expect(l.detail).not.toContain(c);
    expect(up.some((l) => l.detail === "changed notes")).toBe(true);
  });

  it("an empty or masked password keeps it; no change writes and audits nothing", async () => {
    const before = (await lines(id)).length;
    const cur = (await app.inject({ method: "GET", url: "/api/vault/items", headers: auth() })).json().items.find((x: { id: string }) => x.id === id);
    await wait();
    for (const body of [{}, { password: "" }, { password: "••••••••" }, { name: "Mail 2", username: "you", tags: ["z"], url: "http://other.org/signin", notes: NOTES2 }]) {
      const r = await patch(id, body);
      expect(r.statusCode).toBe(200);
      expect(r.json().updatedAt).toBe(cur.updatedAt);
    }
    const now = (await app.inject({ method: "GET", url: "/api/vault/items", headers: auth() })).json().items.find((x: { id: string }) => x.id === id);
    expect(now.updatedAt).toBe(cur.updatedAt);
    expect((await lines(id)).length).toBe(before);
    expect((await reveal(id)).password).toBe("CANARY-pw-three-4e4e");
  });

  it("clears url, notes and tags", async () => {
    await wait();
    const r = await patch(id, { url: null, notes: null, tags: [] });
    expect(r.json()).toMatchObject({ url: null, hasNotes: false, tags: [], site: "other.org" });
    expect((await reveal(id)).notes).toBeUndefined();
    expect((await lines(id)).find((l) => l.action === "update")!.detail).toBe("changed url, notes, tags");
  });

  it("reveal with why:edit audits 'to edit'; a bare reveal says nothing", async () => {
    await reveal(id, { why: "edit" });
    expect((await lines(id))[0]).toMatchObject({ action: "reveal", detail: "to edit" });
    await reveal(id);
    expect((await lines(id))[0]).toMatchObject({ action: "reveal", detail: "" });
    expect((await app.inject({ method: "POST", url: `/api/vault/items/${id}/reveal`, headers: auth(), payload: { why: "other" } })).statusCode).toBe(400);
  });

  it("delete then reveal is a 404", async () => {
    expect((await app.inject({ method: "DELETE", url: `/api/vault/items/${id}`, headers: auth() })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: `/api/vault/items/${id}/reveal`, headers: auth() })).statusCode).toBe(404);
  });
});

describe("a login without a website", () => {
  it("is allowed, with no hosts, and agents are refused with a plain reason", async () => {
    const s = await create({ type: "login", name: "Wi-Fi router", username: "admin", password: PW });
    expect(s).toMatchObject({ site: null, url: null, hosts: [], tags: [], hasNotes: false });
    const agent = { id: "agent_x", workspaceId: ws } as never;
    await expect(hub.vaultItems.fillLogin(agent, s.id, null)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("no website saved") });
    await expect(hub.vaultItems.fetch(agent, s.id, { url: "https://example.com", headers: { a: "{{password}}" } }, null)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("add one in the Vault") });
    const r = await patch(s.id, { url: "https://router.example.org/" });
    expect(r.json()).toMatchObject({ site: "router.example.org", hosts: ["router.example.org"] });
  });
});

describe("validation", () => {
  it("rejects a non-http url, too many tags and long tags with 400, echoing no secret", async () => {
    const base = { type: "login", name: "x", site: "example.com", password: PW };
    const bad = [
      { ...base, url: "javascript:alert(1)" },
      { ...base, tags: Array.from({ length: 21 }, (_, i) => `t${i}`) },
      { ...base, tags: ["x".repeat(41)] },
      { ...base, tags: ["a,b"] },
      { ...base, url: "ftp://example.com/x" },
      { ...base, site: undefined, url: "not a url" },
    ];
    for (const payload of bad) {
      const r = await app.inject({ method: "POST", url: "/api/vault/items", headers: auth(), payload });
      expect(r.statusCode, JSON.stringify(payload).slice(0, 80)).toBe(400);
      expect(r.body).not.toContain(PW);
    }
    const keep = await create({ type: "login", name: "keep", site: "example.com", password: PW });
    for (const payload of [{ url: "javascript:alert(1)" }, { tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }, { notes: 5 }]) {
      const r = await patch(keep.id, payload);
      expect(r.statusCode).toBe(400);
      expect(r.body).not.toContain(PW);
    }
  });

  it("notes are ignored on a credential and a note", async () => {
    const c = await create({ type: "credential", name: "Svc", values: { API_KEY: PW }, hosts: ["api.example.com"], tags: ["k"] });
    expect(c).toMatchObject({ hasNotes: false, tags: ["k"], url: null });
    expect(Object.keys(await reveal(c.id))).not.toContain("notes");
  });
});

describe("findDuplicate", () => {
  it("matches logins by site (or name) and username, others by type and name", async () => {
    const a = await create({ type: "login", name: "GitHub", url: "https://github.com/login", username: "Octo", password: PW });
    const n = await create({ type: "login", name: "Door code", username: "", password: PW });
    const k = await create({ type: "credential", name: "Stripe", values: { K: PW }, hosts: ["api.stripe.com"] });
    const note = await create({ type: "note", name: "Plan", body: "hello" });
    const f = (x: Parameters<typeof hub.vaultItems.findDuplicate>[1]) => hub.vaultItems.findDuplicate(ws, x)?.id;
    expect(f({ type: "login", name: "anything", site: "www.GitHub.com", username: "octo" })).toBe(a.id);
    expect(f({ type: "login", name: "x", url: "https://github.com/", username: "OCTO" })).toBe(a.id);
    expect(f({ type: "login", name: "x", site: "github.com", username: "other" })).toBeUndefined();
    expect(f({ type: "login", name: "x", site: "gitlab.com", username: "octo" })).toBeUndefined();
    expect(f({ type: "login", name: "door CODE", username: null })).toBe(n.id);
    expect(f({ type: "login", name: "Door code", username: "someone" })).toBeUndefined();
    expect(f({ type: "credential", name: "stripe" })).toBe(k.id);
    expect(f({ type: "note", name: "PLAN" })).toBe(note.id);
    expect(f({ type: "note", name: "Stripe" })).toBeUndefined();
  });
});
