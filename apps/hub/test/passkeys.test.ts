import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { CHALLENGE_TTL_MS, Challenges, passkeySite } from "../src/passkeys.ts";
import { SoftPasskey } from "./soft-passkey.ts";

let dir: string;
let port: number;
let hub: Hub;
let close: () => Promise<void>;
let owner: string;

const HOME = () => `http://localhost:${port}`;

/** Ask as a page opened at `origin` would (the hub only listens on this computer). */
async function api<T = any>(method: string, url: string, body?: unknown, token: string | null = owner, origin = HOME()): Promise<{ status: number; data: T }> {
  const res = await new Promise<{ status: number; text: string }>((resolve, reject) => {
    import("node:http").then(({ request }) => {
      const at = new URL(origin);
      const req = request(
        { host: "127.0.0.1", port, method, path: url, headers: { host: at.host, origin, "x-forwarded-proto": at.protocol.slice(0, -1), "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/150.0 Safari/537.36", ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) } },
        (r) => {
          let text = "";
          r.on("data", (d) => (text += d)).on("end", () => resolve({ status: r.statusCode!, text }));
        },
      );
      req.on("error", reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    }, reject);
  });
  return { status: res.status, data: (res.text ? JSON.parse(res.text) : null) as T };
}

async function addPasskey(key = new SoftPasskey(), origin = HOME(), token = owner) {
  const options = await api("POST", "/api/me/passkeys/options", { password: "password123" }, token, origin);
  expect(options.status).toBe(200);
  const added = await api("POST", "/api/me/passkeys", { response: key.create(options.data, { origin }) }, token, origin);
  expect(added.status).toBe(200);
  return { key, added: added.data };
}
const signInOptions = async (origin = HOME()) => (await api("POST", "/api/auth/passkey/options", {}, null, origin)).data;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-passkeys-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  port = (built.app.server.address() as { port: number }).port;
  close = () => built.app.close();
  owner = (await api("POST", "/api/setup", { email: "me@example.com", name: "Alex", password: "password123", features: "everything", workspaceName: "Lab" }, null)).data.token;
});

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("where passkeys work", () => {
  const at = (origin: string, page = origin) => passkeySite({ protocol: new URL(origin).protocol.slice(0, -1), host: new URL(origin).host, headers: { origin: page } } as never);
  it("on https names and on this computer, not on a bare number or plain http", () => {
    expect(at("https://mac.tail1234.ts.net")).toMatchObject({ ok: true, rpId: "mac.tail1234.ts.net" });
    expect(at("http://localhost:4747")).toMatchObject({ ok: true, rpId: "localhost", origin: "http://localhost:4747" });
    expect(at("http://192.168.1.20:4747")).toMatchObject({ ok: false });
    expect(at("https://192.168.1.20")).toMatchObject({ ok: false });
    expect(at("http://bubble.lan")).toMatchObject({ ok: false });
  });
  it("never for a page that isn't this Bubble AI's own", () => {
    expect(at("https://mac.tail1234.ts.net", "https://evil.example")).toMatchObject({ ok: false });
    expect(at("https://mac.tail1234.ts.net", "null")).toMatchObject({ ok: false });
  });
});

describe("signing in with a passkey", () => {
  it("adds one, then signs in with it and no password", async () => {
    expect((await api("GET", "/api/auth/passkey", undefined, null)).data).toEqual({ available: false });
    const { key, added } = await addPasskey();
    expect(added).toMatchObject({ name: "Mac", address: "localhost", synced: false, lastUsed: null });
    expect((await api("GET", "/api/auth/passkey", undefined, null)).data).toEqual({ available: true });

    const r = await api("POST", "/api/auth/passkey", { response: key.get(await signInOptions(), { origin: HOME() }) }, null);
    expect(r.status).toBe(200);
    expect((await api("GET", "/api/me", undefined, r.data.token)).data).toMatchObject({ kind: "user", user: { email: "me@example.com" } });
    const list = (await api("GET", "/api/me/passkeys")).data;
    expect(list.available).toBe(true);
    expect(list.passkeys[0].lastUsed).toBeTruthy();
    // what's kept never leaves the hub
    expect(JSON.stringify(list)).not.toContain("public_key");
  });

  it("offers one behind a proxy that doesn't say the page was https", async () => {
    const page = encodeURIComponent("https://bubble.example");
    expect((await api("GET", `/api/me/passkeys?origin=${page}`, undefined, owner, "http://bubble.example")).data.available).toBe(true);
    expect((await api("GET", "/api/me/passkeys", undefined, owner, "http://bubble.example")).data.available).toBe(false);
  });

  it("the question doesn't say who has an account", async () => {
    const o = await signInOptions();
    expect(o.allowCredentials ?? []).toEqual([]);
    expect(JSON.stringify(o)).not.toContain("example.com");
  });

  it("an answer works once", async () => {
    const { key } = await addPasskey();
    const answer = key.get(await signInOptions(), { origin: HOME() });
    expect((await api("POST", "/api/auth/passkey", { response: answer }, null)).status).toBe(200);
    expect((await api("POST", "/api/auth/passkey", { response: answer }, null)).status).toBe(400);
  });

  it("refuses a made-up challenge, another site's page, an unknown key and one that didn't check the person", async () => {
    const { key } = await addPasskey();
    expect((await api("POST", "/api/auth/passkey", { response: key.get({ challenge: "bWFkZXVw", rpId: "localhost" }, { origin: HOME() }) }, null)).status).toBe(400);
    expect((await api("POST", "/api/auth/passkey", { response: key.get(await signInOptions(), { origin: "https://evil.example" }) }, null)).status).toBe(401);
    expect((await api("POST", "/api/auth/passkey", { response: key.get(await signInOptions(), { origin: HOME(), verified: false }) }, null)).status).toBe(401);
    const stranger = new SoftPasskey();
    expect((await api("POST", "/api/auth/passkey", { response: stranger.get(await signInOptions(), { origin: HOME() }) }, null)).status).toBe(401);
    // the right key's name on somebody else's signature
    const forged = { ...stranger.get(await signInOptions(), { origin: HOME() }), id: key.id.toString("base64url"), rawId: key.id.toString("base64url") };
    expect((await api("POST", "/api/auth/passkey", { response: forged }, null)).status).toBe(401);
  });

  it("refuses a copy of a key whose count went backwards", async () => {
    const { key } = await addPasskey();
    key.counter = 9;
    expect((await api("POST", "/api/auth/passkey", { response: key.get(await signInOptions(), { origin: HOME() }) }, null)).status).toBe(200);
    key.counter = 3;
    expect((await api("POST", "/api/auth/passkey", { response: key.get(await signInOptions(), { origin: HOME() }) }, null)).status).toBe(401);
  });

  it("a passkey for one address does nothing on another", async () => {
    const { key } = await addPasskey();
    const other = "https://mac.tail1234.ts.net";
    const o = await signInOptions(other);
    expect(o.rpId).toBe("mac.tail1234.ts.net");
    expect((await api("POST", "/api/auth/passkey", { response: key.get(o, { origin: other }) }, null, other)).status).toBe(401);
  });

  it("an answer for adding a key can't sign in, and the other way round", async () => {
    const { key } = await addPasskey();
    const adding = (await api("POST", "/api/me/passkeys/options", { password: "password123" })).data;
    expect((await api("POST", "/api/auth/passkey", { response: key.get({ challenge: adding.challenge, rpId: "localhost" }, { origin: HOME() }) }, null)).status).toBe(400);
    const signing = await signInOptions();
    expect((await api("POST", "/api/me/passkeys", { response: new SoftPasskey().create({ challenge: signing.challenge, rp: { id: "localhost" }, user: { id: "x" } }, { origin: HOME() }) })).status).toBe(400);
  });
});

describe("adding and removing", () => {
  it("asks for the password again, however fresh the sign-in", async () => {
    const fresh = (await api("POST", "/api/auth/login", { email: "me@example.com", password: "password123" }, null)).data.token;
    const no = await api("POST", "/api/me/passkeys/options", {}, fresh);
    expect(no.status).toBe(403);
    expect(no.data.needsPassword).toBe("true");
    expect((await api("POST", "/api/me/passkeys/options", { password: "wrong-password" })).status).toBe(403);
    expect((await api("POST", "/api/me/passkeys/options", { password: "password123" })).status).toBe(200);
  });

  it("or another passkey, used just now", async () => {
    const { key } = await addPasskey();
    const token = (await api("POST", "/api/auth/passkey", { response: key.get(await signInOptions(), { origin: HOME() }) }, null)).data.token;
    expect((await api("POST", "/api/me/passkeys/options", {}, token)).status).toBe(200);
  });

  it("a sign-in made from another sign-in isn't proof", async () => {
    // a paired phone's sign-in is minutes old, but nobody typed a password for it
    const pair = (await api("POST", "/api/pair", {})).data;
    const q = new URL(pair.link).searchParams;
    await api("POST", `/api/pair/${pair.id}/claim`, { secret: q.get("s"), deviceName: "Phone" }, null);
    await api("POST", `/api/pair/${pair.id}/confirm`);
    const phone = (await api("POST", `/api/pair/${pair.id}/status`, { secret: q.get("s") }, null)).data.token;
    expect((await api("POST", "/api/me/passkeys/options", {}, phone)).data.needsPassword).toBe("true");
  });

  it("only you can rename or remove yours", async () => {
    const { added } = await addPasskey();
    await api("POST", "/api/members", { email: "sam@example.com", name: "Sam", password: "password456" });
    const sam = (await api("POST", "/api/auth/login", { email: "sam@example.com", password: "password456" }, null)).data.token;
    expect((await api("GET", "/api/me/passkeys", undefined, sam)).data.passkeys).toEqual([]);
    expect((await api("DELETE", `/api/me/passkeys/${added.id}`, undefined, sam)).status).toBe(404);
    expect((await api("PATCH", `/api/me/passkeys/${added.id}`, { name: "Mine now" }, sam)).status).toBe(404);
    expect((await api("PATCH", `/api/me/passkeys/${added.id}`, { name: "Work Mac" })).data.name).toBe("Work Mac");
    expect((await api("DELETE", `/api/me/passkeys/${added.id}`)).status).toBe(200);
  });

  it("someone else's half-finished passkey can't be finished on your account", async () => {
    const sam = (await api("POST", "/api/auth/login", { email: "sam@example.com", password: "password456" }, null)).data.token;
    const o = (await api("POST", "/api/me/passkeys/options", { password: "password456" }, sam)).data;
    expect((await api("POST", "/api/me/passkeys", { response: new SoftPasskey().create(o, { origin: HOME() }) })).status).toBe(400);
  });

  it("an owner's reset leaves no passkey behind", async () => {
    const sam = (await api("POST", "/api/auth/login", { email: "sam@example.com", password: "password456" }, null)).data.token;
    const o = (await api("POST", "/api/me/passkeys/options", { password: "password456" }, sam)).data;
    const key = new SoftPasskey();
    expect((await api("POST", "/api/me/passkeys", { response: key.create(o, { origin: HOME() }) }, sam)).status).toBe(200);
    const samId = (await api("GET", "/api/members")).data.find((m: { email: string }) => m.email === "sam@example.com").id;
    expect((await api("POST", `/api/members/${samId}/password`, { password: "temporary-789" })).status).toBe(200);
    expect((await api("POST", "/api/auth/passkey", { response: key.get(await signInOptions(), { origin: HOME() }) }, null)).status).toBe(401);
  });
});

describe("challenges", () => {
  it("work once, run out, and one address can only push out its own", () => {
    const c = new Challenges<string>(2, 3);
    c.add("a", "one", "A", 0);
    c.add("b", "two", "B", 0);
    c.add("c", "one", "C", 0);
    c.add("d", "one", "D", 0);
    expect(c.take("a", 1)).toBeNull();
    expect(c.take("b", 1)).toBe("B");
    expect(c.take("b", 1)).toBeNull();
    expect(c.take("d", CHALLENGE_TTL_MS + 1)).toBeNull();
  });
  it("when full, says so instead of dropping someone else's", () => {
    const c = new Challenges<string>(2, 2);
    expect(c.add("a", "one", "A", 0)).toBe(true);
    expect(c.add("b", "two", "B", 0)).toBe(true);
    expect(c.add("c", "three", "C", 0)).toBe(false);
    expect(c.take("a", 1)).toBe("A");
  });
});
