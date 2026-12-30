import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import { hashPassword, issueToken } from "../src/auth.ts";
import type { Hub } from "../src/hub.ts";
import { LOCAL_RESET_MS, RESET_FILE, writeLocalReset } from "../src/password-reset-local.ts";
import { SoftPasskey } from "./soft-passkey.ts";

/** Forgot password: who can choose a new one, and everyone who can't. */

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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-password-reset-"));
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

describe("at the computer Bubble AI runs on", () => {
  it("lets its owner choose a new password once, and ends every way in from before", async () => {
    const before = (await login("me@example.com", "password123"))!;
    const key = await passkeyFor(before);
    const phone = unproved(ownerId);
    const code = writeLocalReset(dir);
    if (process.platform !== "win32") expect(fs.statSync(path.join(dir, RESET_FILE)).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(path.join(dir, RESET_FILE), "utf8")).not.toContain(code);
    // typed off a screen: capitals and spaces are fine
    expect((await api("POST", "/api/auth/reset/look", { code: ` ${code.toUpperCase().replace(/-/g, " ")} ` })).data).toEqual({ people: [{ id: ownerId, name: "Alex", email: "me@example.com" }] });
    const done = await api("POST", "/api/auth/reset", { code, password: "a-new-one-9" });
    expect(done.status).toBe(200);
    expect(await works(done.data.token)).toBe(true);
    expect([await works(before), await works(phone)]).toEqual([false, false]);
    expect(await login("me@example.com", "password123")).toBeUndefined();
    expect(await login("me@example.com", "a-new-one-9")).toBeTruthy();
    expect(await passkeySignIn(key)).toBeUndefined();
    expect(fs.existsSync(path.join(dir, RESET_FILE))).toBe(false);
    expect((await api("POST", "/api/auth/reset", { code, password: "again-again" })).status).toBe(404);
  });

  it("is for its owners only, and asks which when there are several", async () => {
    const member = person("member");
    const other = person("owner");
    const code = writeLocalReset(dir);
    const { people } = (await api("POST", "/api/auth/reset/look", { code })).data;
    expect(people.map((p: any) => p.id).sort()).toEqual([ownerId, other.id].sort());
    expect((await api("POST", "/api/auth/reset", { code, password: "a-new-one-9" })).status).toBe(400);
    expect((await api("POST", "/api/auth/reset", { code, password: "a-new-one-9", userId: member.id })).status).toBe(400);
    expect((await api("POST", "/api/auth/reset", { code, password: "a-new-one-9", userId: other.id })).status).toBe(200);
    expect(await login("me@example.com", "password123")).toBeTruthy();
    hub.store.removeMember(ws, other.id);
  });

  it("takes no code that ran out, was made to last, or isn't a plain file", async () => {
    const file = path.join(dir, RESET_FILE);
    const refused = async (code: string) => expect((await api("POST", "/api/auth/reset/look", { code })).status).toBe(404);
    await refused(writeLocalReset(dir, Date.now() - LOCAL_RESET_MS - 1000));
    expect(fs.existsSync(file)).toBe(false);
    await refused(writeLocalReset(dir, Date.now() + 86_400_000));
    const code = writeLocalReset(dir);
    if (process.platform !== "win32") {
      fs.renameSync(file, `${file}.elsewhere`);
      fs.symlinkSync(`${file}.elsewhere`, file);
      await refused(code);
      fs.rmSync(`${file}.elsewhere`);
      fs.rmSync(file);
    }
    for (const junk of ["", "null", "[]", "{}", '{"hash":5,"expiresAt":"x"}']) {
      fs.writeFileSync(file, junk);
      await refused(code);
    }
  });
});

describe("the sign-in page alone", () => {
  it("can't change a password, says nothing about who has an account, and nobody's guessing gets in anyone's way", async () => {
    expect((await api("POST", "/api/auth/reset", { password: "a-new-one-9", userId: ownerId })).status).toBe(400);
    expect((await api("POST", "/api/auth/reset/mine", {})).status).toBe(401);
    const said = new Set<string>();
    for (let i = 0; i < 30; i++) {
      const r = await api("POST", "/api/auth/reset", { code: `wrong-code-${i}`, password: "a-new-one-9", userId: i % 2 ? ownerId : "usr_nobody" });
      expect(r.status).toBe(404);
      said.add(r.data.error);
    }
    expect([...said]).toEqual(["This code has run out or was already used. Get a new one."]);
    // behind a proxy everyone has the same address: a stranger's wrong codes mustn't stop the right one
    expect((await api("POST", "/api/auth/reset/look", { code: writeLocalReset(dir) })).status).toBe(200);
    expect(await login("me@example.com", "password123")).toBeTruthy();
  });
});
