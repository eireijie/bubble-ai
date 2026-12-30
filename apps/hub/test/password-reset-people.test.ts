import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import { hashPassword, issueToken } from "../src/auth.ts";
import type { Hub } from "../src/hub.ts";
import { RESET_FILE } from "../src/password-reset-local.ts";
import { SoftPasskey } from "./soft-passkey.ts";

/** Forgot password with a phone, a passkey or an owner's link: a sign-in alone is never enough. */

let dir: string, port: number, hub: Hub, close: () => Promise<void>;
let ws: string, ownerId: string;
const HOME = () => `http://localhost:${port}`;

async function api<T = any>(method: string, url: string, body?: unknown, token: string | null = null): Promise<{ status: number; data: T }> {
  const res = await new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: url, headers: { host: `localhost:${port}`, origin: HOME(), ...(body === undefined ? {} : { "content-type": "application/json" }), ...(token ? { authorization: `Bearer ${token}` } : {}) } }, (r) => {
      let text = "";
      r.on("data", (d) => (text += d)).on("end", () => resolve({ status: r.statusCode!, text }));
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  return { status: res.status, data: (res.text ? JSON.parse(res.text) : null) as T };
}
const login = async (email: string, password: string) => (await api("POST", "/api/auth/login", { email, password })).data.token as string | undefined;
/** A sign-in made from another one (a paired phone), or one that was stolen: it never proved who holds it. */
const unproved = (userId: string) => issueToken(hub.store.db, "session", userId, ws, "iPhone");
const works = async (token: string) => (await api("GET", "/api/me", undefined, token)).status === 200;
let n = 0;
const person = (role: "owner" | "member" | "guest", workspaceId = ws) => {
  const u = hub.store.createUser(`p${++n}@example.com`, `Person ${n}`, hashPassword("password123"));
  hub.store.addMember(workspaceId, u.id, role);
  return u;
};
async function passkeyFor(token: string) {
  const key = new SoftPasskey();
  const options = await api("POST", "/api/me/passkeys/options", { password: "password123" }, token);
  expect(options.status).toBe(200);
  expect((await api("POST", "/api/me/passkeys", { response: key.create(options.data, { origin: HOME() }) }, token)).status).toBe(200);
  return key;
}
const passkeySignIn = async (key: SoftPasskey) => (await api("POST", "/api/auth/passkey", { response: key.get((await api("POST", "/api/auth/passkey/options", {})).data, { origin: HOME() }) })).data.token as string;
async function screen(why: "reset" | "signin") {
  const s = (await api("POST", "/api/auth/device", { for: why })).data;
  return { ...s, scan: new URL(s.link).searchParams.get("s")! } as { id: string; secret: string; scan: string };
}
const answer = (s: { id: string; scan: string }, token: string, more = {}) => api("POST", `/api/auth/device/${s.id}/approve`, { scan: s.scan, ...more }, token);
const collect = async (s: { id: string; secret: string }) => (await api("POST", `/api/auth/device/${s.id}/status`, { secret: s.secret })).data;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-password-reset-people-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  port = (built.app.server.address() as { port: number }).port;
  close = () => built.app.close();
  const setup = (await api("POST", "/api/setup", { email: "me@example.com", name: "Alex", password: "password123", features: "everything" })).data;
  ws = setup.workspace.id;
  ownerId = (await api("GET", "/api/me", undefined, setup.token)).data.user.id;
});
afterAll(async () => {
  await close();
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  hub.store.updateUser(ownerId, { passwordHash: hashPassword("password123") });
  hub.store.db.prepare("DELETE FROM password_resets").run();
  fs.rmSync(path.join(dir, RESET_FILE), { force: true });
});

describe("signed in, but it's forgotten", () => {
  it("takes a passkey used just now, never a sign-in alone", async () => {
    const token = (await login("me@example.com", "password123"))!;
    const key = await passkeyFor(token);
    expect((await api("POST", "/api/auth/reset/mine", {}, unproved(ownerId))).data).toMatchObject({ needsProof: true });
    // nor one from a moment ago with the password: a thief can be that quick
    expect((await api("POST", "/api/auth/reset/mine", {}, token)).status).toBe(403);
    const late = await passkeySignIn(key);
    hub.store.db.prepare("UPDATE tokens SET passkey_at = ? WHERE passkey_at IS NOT NULL").run(new Date(Date.now() - 3 * 60_000).toISOString());
    expect((await api("POST", "/api/auth/reset/mine", {}, late)).status).toBe(403);
    const { code } = (await api("POST", "/api/auth/reset/mine", {}, await passkeySignIn(key))).data;
    // the old password turning up after all ends the code
    expect((await api("POST", "/api/me/password", { current: "password123", next: "password124" }, token)).status).toBe(200);
    expect((await api("POST", "/api/auth/reset/look", { code })).status).toBe(404);
    const again = (await api("POST", "/api/auth/reset/mine", {}, await passkeySignIn(key))).data.code;
    expect((await api("POST", "/api/auth/reset", { code: again, password: "a-new-one-9" })).status).toBe(200);
    expect(await login("me@example.com", "a-new-one-9")).toBeTruthy();
  });
});

describe("someone holding a stolen sign-in", () => {
  it("can't leave a passkey of their own behind to come back with, however quick they are", async () => {
    const stolen = (await login("me@example.com", "password123"))!;
    expect((await api("POST", "/api/me/passkeys/options", {}, stolen)).data).toMatchObject({ needsPassword: "true" });
    expect(hub.store.db.prepare("SELECT count(*) AS n FROM passkeys WHERE user_id = ?").get(ownerId)).toEqual({ n: 0 });
  });

  it("can't keep a member's link until that member is an owner", async () => {
    const stolen = unproved(ownerId);
    const own = { ownPassword: "password123" };
    const mine = (await login("me@example.com", "password123"))!;
    for (const how of ["role", "invite"]) {
      const sam = person("member");
      const { code } = (await api("POST", `/api/members/${sam.id}/reset-link`, {}, stolen)).data;
      expect((await api("POST", "/api/auth/reset/look", { code })).status).toBe(200);
      if (how === "role") expect((await api("PATCH", `/api/members/${sam.id}`, { role: "owner", ...own }, mine)).status).toBe(200);
      else hub.store.addMember(ws, sam.id, "owner");
      expect((await api("POST", "/api/auth/reset", { code, password: "the-thiefs-1" })).status, how).toBe(404);
      hub.store.removeMember(ws, sam.id);
    }
  });

  it("can't make a second owner to take over the first, whichever way", async () => {
    const accomplice = person("member");
    for (const stolen of [unproved(ownerId), (await login("me@example.com", "password123"))!]) {
      await api("PUT", "/api/features", { invite: true }, stolen);
      const tries = [
        await api("POST", "/api/invites", { role: "owner", days: 30 }, stolen),
        await api("PATCH", `/api/members/${accomplice.id}`, { role: "owner" }, stolen),
        await api("POST", "/api/members", { email: `new${++n}@example.com`, name: "New", password: "the-thiefs-1", role: "owner" }, stolen),
        await api("POST", "/api/invites", { role: "owner", days: 30, ownPassword: "a-guess-1" }, stolen),
      ];
      expect(tries.map((t) => [t.status, t.data.needsPassword])).toEqual(tries.map(() => [403, "true"]));
    }
    expect(hub.store.members(ws).filter((m) => m.role === "owner").map((m) => m.id)).toEqual([ownerId]);
  });

  it("can't take another owner's place, or get at them by making them a member first", async () => {
    const boss = person("owner");
    const stolen = unproved(ownerId);
    for (const [method, path, body] of [["POST", "reset-link", {}], ["POST", "password", { password: "the-thiefs-1" }], ["PATCH", "", { role: "member" }]] as const)
      expect((await api(method, `/api/members/${boss.id}${path && `/${path}`}`, body, stolen)).data).toMatchObject({ needsPassword: "true" });
    expect(await login(boss.email, "password123")).toBeTruthy();
    hub.store.removeMember(ws, boss.id);
  });

  it("can't cancel the link a real owner made for another", async () => {
    const boss = person("owner");
    const { code } = (await api("POST", `/api/members/${boss.id}/reset-link`, { ownPassword: "password123" }, (await login("me@example.com", "password123"))!)).data;
    // nothing changes, so nothing is asked, and nothing goes
    expect((await api("PATCH", `/api/members/${boss.id}`, { role: "owner" }, unproved(ownerId))).status).toBe(200);
    expect((await api("POST", "/api/auth/reset/look", { code })).status).toBe(200);
    hub.store.removeMember(ws, boss.id);
  });

  it("guesses the password only so often, whichever way they ask, and signing the real one in again ends the wait", async () => {
    const boss = person("owner");
    const stolen = unproved(boss.id);
    const ways: ((guess: string) => ReturnType<typeof api>)[] = [
      (g) => api("POST", "/api/me/password", { current: g, next: "the-thiefs-1" }, stolen),
      (g) => api("POST", "/api/invites", { role: "owner", ownPassword: g }, stolen),
      (g) => api("POST", "/api/me/passkeys/options", { password: g }, stolen),
    ];
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await ways[i % 3](`guess-${i}`)).status);
    expect(codes).toEqual([...Array(10).fill(403), 429, 429]);
    // even the right one, from that sign-in, and signing the others out doesn't give more guesses
    expect((await ways[0]("password123")).status).toBe(429);
    await api("POST", "/api/me/sessions/sign-out-others", {}, stolen);
    expect((await ways[0]("password123")).status).toBe(429);
    // the real one only has to sign in
    const real = (await login(boss.email, "password123"))!;
    expect((await api("POST", "/api/me/password", { current: "password123", next: "password124" }, real)).status).toBe(200);
    expect(await works(stolen)).toBe(false);
    hub.store.removeMember(ws, boss.id);
  });

  it("keeps nothing they made once the real owner chose a new password", async () => {
    const stolen = unproved(ownerId);
    const sam = person("member");
    const { code } = (await api("POST", `/api/members/${sam.id}/reset-link`, {}, stolen)).data;
    await api("PUT", "/api/features", { invite: true }, stolen);
    const invite = (await api("POST", "/api/invites", { role: "member", days: 30 }, stolen)).data;
    const key = await passkeyFor((await login("me@example.com", "password123"))!);
    const mine = (await api("POST", "/api/auth/reset/mine", {}, await passkeySignIn(key))).data.code;
    expect((await api("POST", "/api/auth/reset", { code: mine, password: "a-new-one-9" })).status).toBe(200);
    expect((await api("POST", "/api/auth/reset/look", { code })).status).toBe(404);
    expect((await api("GET", `/api/invites/check?code=${invite.code}`)).status).toBe(404);
    expect(await login(sam.email, "password123")).toBeTruthy();
  });

  it("is out for good once their sign-in is ended, even with a yes they hadn't used yet", async () => {
    const mine = (await login("me@example.com", "password123"))!;
    const ends: [string, () => Promise<{ status: number }>][] = [
      ["a new password", () => api("POST", "/api/me/password", { current: "password123", next: "password123" }, mine)],
      ["signing out the others", () => api("POST", "/api/me/sessions/sign-out-others", {}, mine)],
      ["ending that one", async () => api("DELETE", `/api/me/sessions/${(await api("GET", "/api/me/sessions", undefined, mine)).data.find((s: any) => !s.current).id}`, undefined, mine)],
    ];
    for (const [how, end] of ends) {
      const stolen = unproved(ownerId);
      const s = await screen("signin");
      expect((await answer(s, stolen)).status).toBe(200);
      expect((await end()).status, how).toBe(200);
      expect(await collect(s), how).toEqual({ state: "denied" });
    }
  });
});

describe("an owner who proves it", () => {
  it("makes and unmakes owners, and lets one back in, with their password or a passkey", async () => {
    const token = (await login("me@example.com", "password123"))!;
    const own = { ownPassword: "password123" };
    const sam = person("member");
    expect((await api("PATCH", `/api/members/${sam.id}`, { role: "owner", ...own }, token)).data).toMatchObject({ role: "owner" });
    expect((await api("POST", `/api/members/${sam.id}/reset-link`, own, token)).data.code).toBeTruthy();
    expect((await api("PATCH", `/api/members/${sam.id}`, { role: "member", ...own }, token)).data).toMatchObject({ role: "member" });
    const viaPasskey = await passkeySignIn(await passkeyFor(token));
    expect((await api("PATCH", `/api/members/${sam.id}`, { role: "owner" }, viaPasskey)).status).toBe(200);
    hub.store.removeMember(ws, sam.id);
    // everything about members goes on without being asked
    const jo = person("member");
    expect((await api("PATCH", `/api/members/${jo.id}`, { role: "guest" }, unproved(ownerId))).status).toBe(200);
    expect((await api("POST", `/api/members/${jo.id}/reset-link`, {}, unproved(ownerId))).status).toBe(200);
  });
});

describe("with a phone", () => {
  it("a phone that's only signed in can sign the screen in, not change the password", async () => {
    const phone = unproved(ownerId);
    const s = await screen("reset");
    expect((await api("POST", `/api/auth/device/${s.id}/look`, { scan: s.scan }, phone)).data).toMatchObject({ reset: true });
    expect(await answer(s, phone)).toMatchObject({ status: 403, data: { needsProof: true } });
    expect(await collect(s)).toEqual({ state: "waiting" });
    expect((await answer(s, phone, { signIn: true })).status).toBe(200);
    const got = await collect(s);
    expect(got.reset).toBeUndefined();
    expect(await works(got.token)).toBe(true);
    // and what it got is no better than the phone was
    expect((await api("POST", "/api/auth/reset/mine", {}, got.token)).status).toBe(403);
  });

  it("with its passkey it gives the screen a code, once, and no sign-in", async () => {
    const key = await passkeyFor((await login("me@example.com", "password123"))!);
    const s = await screen("reset");
    expect((await answer(s, await passkeySignIn(key))).status).toBe(200);
    expect((await api("POST", `/api/auth/device/${s.id}/status`, { secret: s.scan })).status).toBe(404);
    const got = await collect(s);
    expect(Object.keys(got).sort()).toEqual(["reset", "state"]);
    expect((await api("POST", `/api/auth/device/${s.id}/status`, { secret: s.secret })).status).toBe(404);
    expect((await api("POST", "/api/auth/reset", { code: got.reset, password: "a-new-one-9" })).status).toBe(200);
  });

  it("an ordinary sign-in never turns into a reset", async () => {
    const s = await screen("signin");
    expect((await answer(s, (await login("me@example.com", "password123"))!)).status).toBe(200);
    expect(Object.keys(await collect(s)).sort()).toEqual(["state", "token"]);
  });

  it("a yes from before a reset, not collected yet, is worth nothing after it", async () => {
    const thief = await screen("signin");
    expect((await answer(thief, unproved(ownerId))).status).toBe(200);
    const key = await passkeyFor((await login("me@example.com", "password123"))!);
    const { code } = (await api("POST", "/api/auth/reset/mine", {}, await passkeySignIn(key))).data;
    expect((await api("POST", "/api/auth/reset", { code, password: "a-new-one-9" })).status).toBe(200);
    expect(await collect(thief)).toEqual({ state: "denied" });
  });
});

describe("an owner, for someone they invited", () => {
  const link = (id: string, token: string) => api("POST", `/api/members/${id}/reset-link`, {}, token);

  it("makes a link that works once, for that person only", async () => {
    const owner = (await login("me@example.com", "password123"))!;
    const sam = person("member");
    const first = (await link(sam.id, owner)).data;
    expect(Date.parse(first.expiresAt) - Date.now()).toBeLessThanOrEqual(60 * 60_000);
    const { code } = (await link(sam.id, owner)).data;
    // asking again replaced the first; what Sam has works until the link is used
    expect((await api("POST", "/api/auth/reset/look", { code: first.code })).status).toBe(404);
    const sams = (await login(sam.email, "password123"))!;
    expect((await api("POST", "/api/auth/reset/look", { code })).data.people).toEqual([{ id: sam.id, name: sam.name, email: sam.email }]);
    expect((await api("POST", "/api/auth/reset", { code, password: "a-new-one-9", userId: ownerId })).status).toBe(400);
    expect((await api("POST", "/api/auth/reset", { code, password: "a-new-one-9" })).status).toBe(200);
    expect(await works(sams)).toBe(false);
    expect((await api("POST", "/api/auth/reset", { code, password: "again-again" })).status).toBe(404);
    expect(await works(owner)).toBe(true);
  });

  it("never for themself: a stolen sign-in could lock its owner out", async () => {
    const stolen = unproved(ownerId);
    expect((await link(ownerId, stolen)).status).toBe(403);
    expect((await api("POST", `/api/members/${ownerId}/password`, { password: "the-thiefs-1" }, stolen)).status).toBe(403);
    expect(await login("me@example.com", "password123")).toBeTruthy();
  });

  it("not by members, guests or agents, and not for people somewhere else", async () => {
    const sam = person("member");
    const boss = person("owner");
    for (const role of ["member", "guest"] as const) expect((await link(sam.id, unproved(person(role).id))).status).toBe(403);
    const agent = hub.store.createAgent({ workspaceId: ws, handle: `a${++n}`, name: "A", harness: "custom" } as never);
    expect((await link(sam.id, issueToken(hub.store.db, "agent", agent.id, ws, "", ownerId))).status).toBeGreaterThanOrEqual(401);
    const away = hub.store.createWorkspace("Elsewhere");
    const stranger = person("member", away.id);
    expect((await link(stranger.id, unproved(boss.id))).status).toBe(403);
    hub.store.removeMember(ws, boss.id);
  });

  it("stops working once whoever made it couldn't make it any more", async () => {
    const sam = person("member");
    const boss = person("owner");
    const { code } = (await link(sam.id, unproved(boss.id))).data;
    expect((await api("POST", "/api/auth/reset/look", { code })).status).toBe(200);
    hub.store.db.prepare("UPDATE memberships SET role = 'member' WHERE user_id = ?").run(boss.id);
    expect((await api("POST", "/api/auth/reset", { code, password: "a-new-one-9" })).status).toBe(404);
    expect(await login(sam.email, "password123")).toBeTruthy();
  });
});
