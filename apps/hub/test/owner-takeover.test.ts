import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import { hashPassword, issueToken } from "../src/auth.ts";
import type { Hub } from "../src/hub.ts";

/** Someone holding an owner's stolen sign-in: whatever they try, the account stays its owner's. */

let dir: string, base: string, hub: Hub, close: () => Promise<void>, ws: string, ownerId: string, stolen: string;
const own = { ownPassword: "password123" };
const asks = { status: 403, data: { needsPassword: "true" } };
const api = async (method: string, url: string, body?: unknown, token: string | null = stolen) => {
  const res = await fetch(base + url, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: (await res.json().catch(() => null)) as any };
};
const login = async (email: string, password = "password123") => (await api("POST", "/api/auth/login", { email, password }, null)).data?.token as string | undefined;
const signInOf = (userId: string) => issueToken(hub.store.db, "session", userId, ws, "iPhone");
const owners = () => hub.store.members(ws).filter((m) => m.role === "owner").map((m) => m.id);
let n = 0;
const person = (role: "owner" | "member" | "guest") => {
  const u = hub.store.createUser(`p${++n}@example.com`, `Person ${n}`, hashPassword("password123"));
  hub.store.addMember(ws, u.id, role);
  return u;
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-owner-takeover-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = (await api("POST", "/api/setup", { email: "me@example.com", name: "Alex", password: "password123", features: "everything" }, null)).data;
  ws = setup.workspace.id;
  ownerId = setup.user.id;
});
beforeEach(() => {
  for (const id of owners()) if (id !== ownerId) hub.store.removeMember(ws, id);
  hub.store.updateUser(ownerId, { passwordHash: hashPassword("password123") });
  hub.proof.itsThem(ownerId);
  stolen = signInOf(ownerId);
});
afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("with an owner's stolen sign-in", () => {
  it("can't set that owner's password without the old one", async () => {
    expect((await api("POST", `/api/members/${ownerId}/password`, { password: "the-thiefs-1" })).status).toBe(403);
    // not even knowing it: that's what Settings is for
    expect((await api("POST", `/api/members/${ownerId}/password`, { password: "the-thiefs-1", ...own })).status).toBe(403);
    expect(await login("me@example.com")).toBeTruthy();
  });

  it("can't change the email that owner signs in with", async () => {
    expect(await api("PATCH", "/api/me", { email: "thief@example.com", name: "Alex" })).toMatchObject(asks);
    expect(await login("me@example.com")).toBeTruthy();
    // somebody who's only an owner in another organization has as much to lose
    const guest = person("guest");
    hub.store.addMember(hub.store.createWorkspace("Theirs").id, guest.id, "owner");
    expect(await api("PATCH", "/api/me", { email: "thief@example.com" }, signInOf(guest.id))).toMatchObject(asks);
  });

  it("can't make a second owner, whichever way, however fresh the sign-in", async () => {
    const accomplice = person("member");
    for (const token of [stolen, (await login("me@example.com"))!]) {
      hub.proof.itsThem(ownerId);
      for (const [method, url, body] of [
        ["POST", "/api/invites", { role: "owner", days: 30 }],
        ["PATCH", `/api/members/${accomplice.id}`, { role: "owner" }],
        ["POST", "/api/members", { email: `new${++n}@example.com`, name: "New", password: "the-thiefs-1", role: "owner" }],
        ["POST", "/api/invites", { role: "owner", days: 30, ownPassword: "a-guess-1" }],
      ] as const) expect(await api(method, url, body, token)).toMatchObject(asks);
    }
    expect(owners()).toEqual([ownerId]);
  });

  it("can't take over another owner, or make them a member first", async () => {
    const boss = person("owner");
    expect(await api("POST", `/api/members/${boss.id}/password`, { password: "the-thiefs-1" })).toMatchObject(asks);
    expect(await api("PATCH", `/api/members/${boss.id}`, { role: "member" })).toMatchObject(asks);
    expect(await api("DELETE", `/api/members/${boss.id}`)).toMatchObject(asks);
    expect(await login(boss.email)).toBeTruthy();
    // nor by way of a member they may reset: that one can't be made an owner either
    const sam = person("member");
    expect((await api("POST", `/api/members/${sam.id}/password`, { password: "the-thiefs-1" })).status).toBe(200);
    expect(await api("PATCH", `/api/members/${sam.id}`, { role: "owner" })).toMatchObject(asks);
  });

  it("hears so in a way the iPhone app can read, which takes only text", async () => {
    for (const r of [await api("PATCH", "/api/me", { email: "thief@example.com" }), await api("POST", "/api/me/password", { current: "a-guess-1", next: "the-thiefs-1" })])
      expect([r.status, Object.values(r.data).map((v) => typeof v)]).toEqual([403, ["string", "string"]]);
  });

  it("gets ten guesses at the password in all, and signing the real owner in again ends the wait", async () => {
    const ways = [
      (g: string) => api("POST", "/api/me/password", { current: g, next: "the-thiefs-1" }),
      (g: string) => api("POST", "/api/invites", { role: "owner", ownPassword: g }),
    ];
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await ways[i % 2](`guess-${i}`)).status);
    expect(codes).toEqual([...Array(10).fill(403), 429, 429]);
    await api("POST", "/api/me/sessions/sign-out-others", {});
    expect((await ways[0]("password123")).status).toBe(429);
    const real = (await login("me@example.com"))!;
    expect((await api("POST", "/api/me/password", { current: "password123", next: "password124" }, real)).status).toBe(200);
    expect((await api("GET", "/api/me")).status).toBe(401);
  });

  it("leaves no invite behind once that person's password was reset", async () => {
    const boss = person("owner");
    await api("PUT", "/api/features", { invite: true });
    const { code } = (await api("POST", "/api/invites", { role: "member" }, signInOf(boss.id))).data;
    expect((await api("GET", `/api/invites/check?code=${code}`, undefined, null)).status).toBe(200);
    expect((await api("POST", `/api/members/${boss.id}/password`, { password: "a-new-one-9", ...own })).status).toBe(200);
    expect((await api("GET", `/api/invites/check?code=${code}`, undefined, null)).status).toBe(404);
  });
});

describe("the owner themself", () => {
  it("does all of it with their password", async () => {
    const sam = person("member");
    expect((await api("PATCH", `/api/members/${sam.id}`, { role: "owner", ...own })).data).toMatchObject({ role: "owner" });
    expect((await api("POST", `/api/members/${sam.id}/password`, { password: "a-new-one-9", ...own })).status).toBe(200);
    expect(await login(sam.email, "a-new-one-9")).toBeTruthy();
    expect((await api("PATCH", `/api/members/${sam.id}`, { role: "member", ...own })).data).toMatchObject({ role: "member" });
    const added = await api("POST", "/api/members", { email: `new${++n}@example.com`, name: "New", password: "password123", role: "owner", ...own });
    expect(added.status).toBe(200);
    expect(JSON.stringify(added.data)).not.toContain("password123");
    expect((await api("POST", "/api/me/password", { current: "password123", next: "password124" })).status).toBe(200);
  });

  it("removes another owner and changes their own email with it, and the rest of their profile without", async () => {
    const boss = person("owner");
    expect((await api("DELETE", `/api/members/${boss.id}`, own)).status).toBe(200);
    expect(owners()).toEqual([ownerId]);
    // (the page sends the email along, unchanged)
    expect((await api("PATCH", "/api/me", { name: "Alex B", email: "Me@Example.com", timezone: "UTC" })).data).toMatchObject({ name: "Alex B", email: "me@example.com" });
    expect((await api("PATCH", "/api/me", { email: "alex@example.com", ...own })).data).toMatchObject({ email: "alex@example.com" });
    expect(await login("alex@example.com")).toBeTruthy();
    expect((await api("PATCH", "/api/me", { email: "me@example.com", ...own })).status).toBe(200);
    const jo = person("member");
    expect((await api("PATCH", "/api/me", { email: `jo${++n}@example.com` }, signInOf(jo.id))).status).toBe(200);
  });

  it("isn't asked for anything about members and guests", async () => {
    const jo = person("member");
    expect((await api("PATCH", `/api/members/${jo.id}`, { role: "guest" })).status).toBe(200);
    expect((await api("POST", `/api/members/${jo.id}/password`, { password: "a-new-one-9" })).status).toBe(200);
    expect((await api("POST", "/api/members", { email: `new${++n}@example.com`, name: "New", password: "password123" })).status).toBe(200);
    expect((await api("DELETE", `/api/members/${jo.id}`)).status).toBe(200);
    // an owner said to be one again: nothing changes
    expect((await api("PATCH", `/api/members/${ownerId}`, { role: "owner" })).status).toBe(200);
  });
});
