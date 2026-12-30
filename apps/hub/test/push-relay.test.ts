import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { issueToken } from "../src/auth.ts";
import { createOrganization } from "../src/api-orgs.ts";
import { LIMITS, network64, push, type PushDb, type PushEnv } from "../../../site/functions/_push.ts";

/**
 * iPhone notifications through Bubble AI's push relay, for hubs without an Apple key: the hub runs for
 * real against the real relay code (site/functions/_push.ts) and its real tables. Only Apple is faked.
 */

const RELAY = "https://relay.test";
const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const PHONE = "a".repeat(64), OTHER = "b".repeat(64);

/** D1's interface over SQLite, with the relay's own migration, counting the rows written as Cloudflare bills them. */
let sql: Database.Database;
let written = 0;
const d1 = (): PushDb => ({
  prepare: (text) => ({
    bind: (...args) => {
      // better-sqlite3 takes ?1, ?2 by name
      const given = (/\?\d/.test(text) ? [Object.fromEntries(args.map((a, i) => [i + 1, a]))] : args) as never[];
      const run = <T,>(fn: () => T) => {
        const before = (sql.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
        const out = fn();
        written += (sql.prepare("SELECT total_changes() AS n").get() as { n: number }).n - before;
        return out;
      };
      return {
        first: async <T,>() => run(() => (sql.prepare(text).get(...given) as T | undefined) ?? null),
        run: async () => run(() => sql.prepare(text).run(...given)),
      };
    },
  }),
});
let env: PushEnv;
let now = Date.now();

/** Apple: checks who signed it, as Apple does, and records what it got. */
const got: { url: string; headers: Headers; body: any }[] = [];
/** the codes Apple brought each phone: only the phone itself sees them */
const codes = new Map<string, { waiting: string; code: string }>();
const gone = new Set<string>();
const expired = new Set<string>();
let appleDown = false;
const apple: typeof fetch = async (input, init) => {
  if (appleDown) throw new Error("no route to Apple");
  const headers = new Headers(init?.headers);
  const bearer = headers.get("authorization")!.replace(/^bearer /, "");
  const [h, p, sig] = bearer.split(".");
  const signed = crypto.verify("sha256", Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"));
  const who = { ...JSON.parse(Buffer.from(h, "base64url").toString()), ...JSON.parse(Buffer.from(p, "base64url").toString()) };
  const say = (status: number, reason?: string) => new Response(reason ? JSON.stringify({ reason }) : null, { status });
  if (!signed || who.kid !== "KEY1234567" || who.iss !== "TEAM123456") return say(403, "InvalidProviderToken");
  if (expired.has(bearer)) return say(403, "ExpiredProviderToken");
  const phone = String(input).split("/").pop()!, body = JSON.parse(String(init?.body));
  if (gone.has(phone)) return say(410, "Unregistered");
  if (body.wisp?.kind === "push_code") codes.set(phone, body.wisp);
  else got.push({ url: String(input), headers, body });
  return say(200);
};

/** The relay, reached the way a hub or a phone reaches it. */
let relayDown = false;
const reach: typeof fetch = async (input, init) => {
  if (relayDown || !String(input).startsWith(RELAY)) throw new Error("unreachable");
  const req = new Request(input as string, init);
  if (!req.headers.has("cf-connecting-ip")) req.headers.set("cf-connecting-ip", "203.0.113.7");
  return push(req, env, { fetch: apple, now: () => now });
};
const relay = async (action: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await reach(`${RELAY}/push/${action}`, body === undefined ? { headers } : { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { status: res.status, data: (await res.json()) as any, headers: res.headers };
};
const as = (s: { id: string; secret: string }) => ({ authorization: `Bearer ${s.id}.${s.secret}` });
const hello = { aps: { alert: { title: "Atlas", body: "The report is ready." } } };

beforeAll(async () => {
  sql = new Database(":memory:");
  sql.exec(await fs.readFile(path.join(import.meta.dirname, "../../../site/migrations/0001_push.sql"), "utf8"));
});
beforeEach(() => {
  env = { PUSH_DB: d1(), APNS_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), APNS_KEY_ID: "KEY1234567", APNS_TEAM_ID: "TEAM123456" };
  // each test has its own clock
  sql.exec("DELETE FROM push_counts; DELETE FROM push_state; DELETE FROM push_waiting");
});
afterEach(() => {
  now = Date.now();
  gone.clear();
  expired.clear();
  relayDown = appleDown = false;
  got.length = 0;
  codes.clear();
});

/** What the iPhone app does (Push.swift): ask, get the code from Apple, answer with it. */
const signUp = async (server: string, token: string, extra: object = {}, headers: Record<string, string> = {}) => {
  const asked = await relay("register", { server, token, bundleId: "ai.bubbleai.ios", environment: "production", ...extra }, headers);
  if (!asked.data.waiting) return asked;
  const { waiting, code } = codes.get(token)!;
  expect(waiting).toBe(asked.data.waiting);
  return relay("confirm", { waiting, code, token, server });
};

describe("the relay", () => {
  let address = 0;
  const elsewhere = () => ({ "cf-connecting-ip": `198.51.100.${++address % 250}` });
  const server = async () => (await relay("server", {}, elsewhere())).data as { id: string; secret: string };
  const phone = async (s: { id: string }, token = PHONE) => (await signUp(s.id, token)).data.handle as string;

  it("signs a server's notification to its phone and passes it to Apple", async () => {
    const s = await server();
    const handle = await phone(s);
    expect((await relay("send", { handle, payload: hello }, as(s))).data).toEqual({ status: 200 });
    expect(got).toHaveLength(1);
    expect(got[0].url).toBe(`https://api.push.apple.com/3/device/${PHONE}`);
    expect(got[0].body).toEqual(hello);
    expect(Object.fromEntries(got[0].headers)).toMatchObject({ "apns-topic": "ai.bubbleai.ios", "apns-push-type": "alert", "apns-priority": "10" });
    await relay("send", { handle, payload: { aps: { "content-available": 1 } }, background: true }, as(s));
    expect(Object.fromEntries(got[1].headers)).toMatchObject({ "apns-push-type": "background", "apns-priority": "5" });
  });

  it("signs up a phone only when the phone itself answers, whoever knows its Apple token", async () => {
    const theirs = await server();
    const asked = await relay("register", { token: PHONE });
    const answer = (waiting: string, code: string, token = PHONE) => relay("confirm", { waiting, code, token, server: theirs.id });
    expect(Object.keys(asked.data)).toEqual(["waiting"]);
    expect(JSON.stringify(asked.data)).not.toContain(codes.get(PHONE)!.code);
    for (const code of ["", "guess", codes.get(PHONE)!.waiting]) expect((await answer(asked.data.waiting, code)).status).toBe(404);
    expect((await relay("send", { handle: asked.data.waiting, payload: hello }, as(theirs))).status).toBe(404);
    // the code works once, and not for long
    const { waiting, code } = codes.get(PHONE)!;
    now += 61 * 60_000;
    expect((await answer(waiting, code)).status).toBe(404);
    now -= 61 * 60_000;
    // nor can a server trick another phone into answering with it
    expect((await answer(waiting, code, OTHER)).status).toBe(404);
    expect((await answer(waiting, code)).status).toBe(200);
    expect((await answer(waiting, code)).status).toBe(404);
  });

  it("can't be used to silence a phone by someone who knows its token and its server", async () => {
    const s = await server();
    const handle = await phone(s);
    // re-registering as something else changes nothing and gives nothing away
    const meddled = await relay("register", { server: s.id, token: PHONE, environment: "sandbox" }, elsewhere());
    expect(JSON.stringify(meddled.data)).not.toContain(handle);
    expect((await relay("register", { server: s.id, token: PHONE, handle: "ph_guess" }, elsewhere())).data.handle).toBeUndefined();
    expect((await relay("forget", { handle: "ph_guess", token: PHONE })).status).toBe(200);
    expect((await relay("send", { handle, payload: hello }, as(s))).data).toEqual({ status: 200 });
    expect(got.at(-1)!.url).toBe(`https://api.push.apple.com/3/device/${PHONE}`);
    // nor does asking for codes over and over from one place keep the phone from joining another server
    const annoying = { "cf-connecting-ip": "192.0.2.66" };
    const answers = [];
    for (let i = 0; i < 30; i++) answers.push((await relay("register", { server: s.id, token: PHONE }, annoying)).status);
    expect(answers.filter((a) => a === 200)).toHaveLength(LIMITS.phoneCodesHere);
    expect((await signUp((await server()).id, PHONE)).status).toBe(200);
    // from many places at once the limit runs out, but any of the codes they set off lets the phone in
    for (let i = 0; i < 80; i++) await relay("register", { token: PHONE }, elsewhere());
    expect((await relay("register", { token: PHONE }, elsewhere())).status).toBe(429);
    const other = await server();
    expect((await relay("confirm", { ...codes.get(PHONE)!, kind: undefined, token: PHONE, server: other.id })).status).toBe(200);
  });

  it("refuses a handle made for another server, exactly like one that never was", async () => {
    const mine = await server(), theirs = await server();
    const handle = await phone(mine);
    const stolen = await relay("send", { handle, payload: hello }, as(theirs));
    const madeUp = await relay("send", { handle: "ph_nope", payload: hello }, as(theirs));
    expect([stolen.status, stolen.data]).toEqual([404, { error: "unknown_phone" }]);
    expect([madeUp.status, madeUp.data]).toEqual([stolen.status, stolen.data]);
    // nor can another server make it forget the phone
    await relay("forget", { handle }, as(theirs));
    expect((await relay("send", { handle, payload: hello }, as(mine))).data).toEqual({ status: 200 });
    expect(got).toHaveLength(1);
  });

  it("takes nothing without the right secret", async () => {
    const s = await server();
    const handle = await phone(s);
    for (const headers of [{ authorization: "" }, { authorization: "Bearer nonsense" }, as({ id: s.id, secret: "x".repeat(43) }), as({ id: "srv_unknownunknown", secret: s.secret })] as Record<string, string>[]) {
      for (const [action, body] of [["send", { handle, payload: hello }], ["forget", { handle }], ["server", {}]] as const) expect((await relay(action, body, headers)).status).toBe(401);
    }
    expect((await relay("send", { handle, payload: hello })).status).toBe(401);
    expect((await relay("forget", { handle })).status).toBe(400);
    expect((await relay("server", {}, as(s))).data).toEqual({ id: s.id });
    expect(got).toHaveLength(0);
  });

  it("lets a phone keep its handle, get a new one when it lost it, and take it back by itself", async () => {
    const s = await server();
    const first = await phone(s);
    expect((await relay("register", { server: s.id, token: PHONE.toUpperCase(), bundleId: "ai.bubbleai.ios", handle: first })).data).toEqual({ handle: first });
    const second = await phone(s);
    expect(second).not.toBe(first);
    expect((await relay("send", { handle: first, payload: hello }, as(s))).status).toBe(404);
    expect((await relay("send", { handle: second, payload: hello }, as(s))).status).toBe(200);
    expect((await relay("forget", { handle: second, token: OTHER })).status).toBe(200);
    expect((await relay("send", { handle: second, payload: hello }, as(s))).status).toBe(200);
    await relay("forget", { handle: second, token: PHONE });
    expect((await relay("send", { handle: second, payload: hello }, as(s))).status).toBe(404);
  });

  it("only notifies the apps its key is for, on servers it knows, and phones Apple knows", async () => {
    const s = await server();
    expect((await relay("register", { server: s.id, token: PHONE, bundleId: "com.someone.else" })).data).toEqual({ error: "unknown_app" });
    expect((await signUp("srv_unknownunknown", PHONE)).data).toEqual({ error: "unknown_server" });
    // which doesn't use up the code
    expect((await relay("confirm", { ...codes.get(PHONE)!, token: PHONE, server: s.id })).status).toBe(200);
    expect((await relay("register", { server: s.id, token: "not hex" })).status).toBe(400);
    gone.add(PHONE);
    expect((await relay("register", { server: s.id, token: PHONE })).data).toEqual({ error: "unknown_phone" });
  });

  it("stops at a phone's limits, and starts again when the time is up", async () => {
    const s = await server();
    const handle = await phone(s);
    now = Math.ceil(now / 3_600_000) * 3_600_000; // the start of an hour
    for (let i = 0; i < LIMITS.phoneMinute; i++) expect((await relay("send", { handle, payload: hello }, as(s))).status).toBe(200);
    const over = await relay("send", { handle, payload: hello }, as(s));
    expect([over.status, over.data]).toEqual([429, { error: "too_many" }]);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(got).toHaveLength(LIMITS.phoneMinute);
    // the hour's limit holds however it's spread out
    for (let minute = 1; minute < 30; minute++) {
      now += 60_000;
      for (let i = 0; i < LIMITS.phoneMinute; i++) await relay("send", { handle, payload: hello }, as(s));
    }
    expect(got).toHaveLength(LIMITS.phoneHour);
    now += 31 * 60_000;
    expect((await relay("send", { handle, payload: hello }, as(s))).status).toBe(200);
  });

  it("doesn't let one noisy phone use up its server's notifications", async () => {
    const s = await server();
    const [noisy, quiet] = [await phone(s), await phone(s, OTHER)];
    now = Math.ceil(now / 3_600_000) * 3_600_000;
    for (let i = 0; i < LIMITS.serverHour + 50; i++) await relay("send", { handle: noisy, payload: hello }, as(s));
    expect((await relay("send", { handle: quiet, payload: hello }, as(s))).status).toBe(200);
    // the server's own limit is there all the same
    sql.prepare("UPDATE push_servers SET hour = ?, hour_n = ? WHERE id = ?").run(Math.floor(now / 3_600_000), LIMITS.serverHour, s.id);
    expect((await relay("send", { handle: quiet, payload: hello }, as(s))).status).toBe(429);
  });

  it("writes two rows for a notification and none for what it refuses", async () => {
    const s = await server();
    const handle = await phone(s);
    await relay("send", { handle, payload: hello }, as(s));
    now = Math.ceil(now / 60_000) * 60_000;
    written = 0;
    await relay("send", { handle, payload: hello }, as(s));
    expect(written).toBe(2);
    while ((await relay("send", { handle, payload: hello }, as(s))).status === 200);
    written = 0;
    for (let i = 0; i < 50; i++) expect((await relay("send", { handle, payload: hello }, as(s))).status).toBe(429);
    await relay("send", { handle, payload: hello });
    expect(written).toBe(0);
    const home = { "cf-connecting-ip": "192.0.2.9" };
    for (let i = 0; i < LIMITS.newServers; i++) expect((await relay("server", {}, home)).status).toBe(200);
    written = 0;
    for (let i = 0; i < 50; i++) expect((await relay("server", {}, home)).status).toBe(429);
    expect(written).toBe(0);
  });

  it("counts an IPv6 network as one address, however it's written", async () => {
    expect(network64("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2");
    expect(network64("2001:0DB8:0001:0002::1")).toBe("2001:db8:1:2");
    expect(network64("2001:db8::1")).toBe("2001:db8:0:0");
    expect(network64("::1")).toBe("0:0:0:0");
    expect(network64("::ffff:192.0.2.1")).toBe("192.0.2.1");
    let made = 0;
    for (let i = 0; i < 40; i++) if ((await relay("server", {}, { "cf-connecting-ip": `2001:db8:1:2::${i.toString(16)}` })).status === 200) made++;
    expect(made).toBe(LIMITS.newServers);
    expect((await relay("server", {}, { "cf-connecting-ip": "2001:db8:1:3::1" })).status).toBe(200);
  });

  it("clears out what's over: old counts, unanswered codes, and servers nobody uses", async () => {
    const [used, unused] = [await server(), await server()];
    const handle = await phone(used);
    await relay("register", { server: unused.id, token: OTHER });
    now += 25 * 3_600_000;
    await server();
    expect(sql.prepare("SELECT COUNT(*) AS n FROM push_counts WHERE until < ?").get(now)).toEqual({ n: 0 });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM push_waiting").get()).toEqual({ n: 0 });
    expect((await relay("server", {}, as(unused))).status).toBe(401);
    expect((await relay("send", { handle, payload: hello }, as(used))).status).toBe(200);
    now += 181 * 24 * 3_600_000;
    await server();
    expect((await relay("server", {}, as(used))).status).toBe(401);
    expect(sql.prepare("SELECT COUNT(*) AS n FROM push_phones WHERE server_id = ?").get(used.id)).toEqual({ n: 0 });
  });

  it("keeps a server that checked in lately, however long ago it introduced itself", async () => {
    const s = await server();
    now += 30 * 3_600_000;
    expect((await relay("server", {}, as(s))).status).toBe(200);
    // the first of the hour to sign up clears out what's unused, itself not included
    expect((await signUp(s.id, PHONE)).status).toBe(200);
    now += 3_600_000;
    await server();
    expect((await relay("server", {}, as(s))).status).toBe(200);
  });

  it("forgets a phone Apple says is gone, and one that signed out", async () => {
    const s = await server();
    const [a, b] = [await phone(s), await phone(s, OTHER)];
    gone.add(PHONE);
    expect((await relay("send", { handle: a, payload: hello }, as(s))).data).toEqual({ status: 410, reason: "Unregistered" });
    expect((await relay("send", { handle: a, payload: hello }, as(s))).status).toBe(404);
    expect((await relay("forget", { handle: b }, as(s))).status).toBe(200);
    expect((await relay("send", { handle: b, payload: hello }, as(s))).status).toBe(404);
  });

  it("reuses one sign-in with Apple, even when many are sent at once, and makes another when it's old or refused", async () => {
    const s = await server();
    const handle = await phone(s);
    const send = () => relay("send", { handle, payload: hello }, as(s));
    const used = () => got.at(-1)!.headers.get("authorization")!;
    await send();
    const first = used();
    await send();
    expect(used()).toBe(first);
    now += 46 * 60_000;
    got.length = 0;
    await Promise.all(Array.from({ length: 15 }, send));
    expect(got).toHaveLength(15);
    expect(new Set(got.map((g) => g.headers.get("authorization"))).size).toBe(1);
    const second = used();
    expect(second).not.toBe(first);
    expired.add(second.replace("bearer ", ""));
    now += 60_000;
    expect((await send()).data).toEqual({ status: 200 });
    expect(used()).not.toBe(second);
  });

  it("keeps nothing in its database that could notify anyone or say who they are", async () => {
    const s = await server();
    const handle = await phone(s);
    await relay("register", { server: s.id, token: OTHER });
    await relay("send", { handle, payload: hello }, as(s));
    const jwt = got[0].headers.get("authorization")!.replace("bearer ", "");
    const tables = (sql.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    const all = JSON.stringify(tables.map((t) => sql.prepare(`SELECT * FROM ${t}`).all()));
    expect(all).toContain(s.id);
    for (const secret of [PHONE, OTHER, codes.get(OTHER)!.code, "The report is ready", "Atlas", s.secret, "203.0.113.7", "198.51.100", jwt, jwt.split(".")[2]]) expect(all).not.toContain(secret);
  });

  it("lets phones sign up again when its Apple key changes", async () => {
    const s = await server();
    const handle = await phone(s);
    env = { ...env, APNS_KEY: crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
    expect((await relay("send", { handle, payload: hello }, as(s))).data).toEqual({ status: 410, reason: "Unregistered" });
    expect((await relay("send", { handle, payload: hello }, as(s))).status).toBe(404);
  });

  it("refuses what's too big or isn't a notification, and says when Apple can't be reached", async () => {
    const s = await server();
    const handle = await phone(s);
    expect((await relay("send", { handle, payload: { aps: { alert: "é".repeat(2100) } } }, as(s))).status).toBe(413);
    expect((await relay("send", "x".repeat(50_000), as(s))).status).toBe(413);
    expect((await relay("send", "not json", as(s))).status).toBe(400);
    expect((await relay("send", { handle, payload: { wisp: {} } }, as(s))).status).toBe(400);
    for (const action of ["constructor", "__proto__", "toString", "nothing"]) expect((await relay(action, {})).status).toBe(404);
    expect(got).toHaveLength(0);
    appleDown = true;
    const r = await relay("send", { handle, payload: hello }, as(s));
    expect([r.status, r.data]).toEqual([502, { error: "apple_unreachable" }]);
  });

  it("says it isn't available until its key and database are there", async () => {
    expect((await relay("status")).data).toEqual({ available: true });
    env = { ...env, APNS_KEY: undefined };
    expect((await relay("status")).data).toEqual({ available: false });
    expect((await relay("server", {})).status).toBe(503);
  });
});

describe("a hub without an Apple key", () => {
  let dir: string, base: string, hub: Hub, owner: string;
  let close: () => Promise<void>;
  const before = process.env.BUBBLE_PUSH_RELAY;

  async function api<T = any>(method: string, url: string, body?: unknown, token = owner): Promise<{ status: number; data: T }> {
    const res = await fetch(base + url, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
  }
  const status = async (session = owner) => (await api("GET", "/api/me/push?relay=1", undefined, session)).data;
  /** What the iPhone app does after you allow notifications, with the handle it kept if it has one. */
  const iphone = async (token: string, session = owner, kept?: string) => {
    const { relay: r } = await status(session);
    const { handle } = (await signUp(r.server, token, kept ? { handle: kept } : {})).data;
    return { handle, server: r.server, res: await api("POST", "/api/me/push", { relay: { server: r.server, handle }, bundleId: "ai.bubbleai.ios", environment: "production" }, session) };
  };
  const signIn = async () => (await api<{ token: string }>("POST", "/api/auth/login", { email: "me@example.com", password: "password123" }, "")).data.token;
  const handles = () => (sql.prepare("SELECT handle FROM push_phones").all() as { handle: string }[]).map((r) => r.handle);
  const until = async (ok: () => boolean) => {
    for (const end = Date.now() + 3000; !ok(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error("timed out");
  };
  const count = (table: string) => (sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  beforeAll(async () => {
    process.env.BUBBLE_PUSH_RELAY = RELAY;
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-push-relay-"));
    const built = await buildHub({ dataDir: dir, setupCode: false });
    hub = built.hub;
    hub.apns.relay.fetchFn = reach;
    hub.apns.transport = async () => {
      throw new Error("the hub called Apple itself");
    };
    await built.app.listen({ port: 0, host: "127.0.0.1" });
    base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
    close = () => built.app.close();
    owner = (await api("POST", "/api/setup", { email: "me@example.com", name: "Alex Morgan", password: "password123", features: "everything", workspaceName: "Lab" }, "")).data.token;
  });
  afterAll(async () => {
    if (before === undefined) delete process.env.BUBBLE_PUSH_RELAY;
    else process.env.BUBBLE_PUSH_RELAY = before;
    await close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  beforeEach(async () => {
    await hub.apns.relay.sweep();
    sql.exec("DELETE FROM push_phones");
    hub.store.db.exec("DELETE FROM push_devices; DELETE FROM push_relay_gone");
  });

  it("asks nothing of the relay until an iPhone that can use it does", async () => {
    const servers = count("push_servers");
    expect((await api("GET", "/api/me/push")).data).toMatchObject({ available: false, devices: 0 });
    expect(count("push_servers")).toBe(servers);
    // an app from before the relay is told the truth: it can't be notified from here
    expect((await api("POST", "/api/me/push", { token: PHONE })).data).toEqual({ ok: true, available: false });
    expect(count("push_servers")).toBe(servers);
    await status();
    expect(count("push_servers")).toBe(servers + 1);
  });

  it("notifies an iPhone with nothing set up, and never learns its Apple token", async () => {
    const phone = await iphone(PHONE);
    expect(phone.res.data).toEqual({ ok: true, available: true });
    expect(await status()).toMatchObject({ available: true, devices: 1, relay: { url: RELAY, server: phone.server } });
    const atlas = (await api("POST", "/api/agents", { handle: "atlas", name: "Atlas", harness: "custom" })).data;
    const agent = (await api("POST", `/api/agents/${atlas.id}/token`, {})).data.token;
    const dm = (await api("POST", `/api/dm/${atlas.id}`, {})).data;
    await api("POST", `/api/channels/${dm.id}/messages`, { body: "The report is ready." }, agent);
    await until(() => got.length === 1);
    expect(got[0].url).toContain(PHONE);
    expect(got[0].body).toMatchObject({ aps: { alert: { title: "Atlas", body: "The report is ready." }, sound: "default", badge: 1 }, wisp: { kind: "message", category: "dm", channelId: dm.id } });
    const { user, workspace } = (await api("GET", "/api/me")).data;
    expect(await hub.apns.sendSilent(workspace.id, user.id, { kind: "apple_location", requestId: "r1" })).toEqual({ sent: 1 });
    expect(got[1].headers.get("apns-push-type")).toBe("background");
    expect(JSON.stringify(hub.store.db.prepare("SELECT * FROM push_devices").all())).not.toContain(PHONE);
  });

  it("refreshes the widgets of a phone with a notification that goes through the relay", async () => {
    await iphone(PHONE);
    const { user, workspace } = (await api("GET", "/api/me")).data;
    const { hash } = hub.store.db.prepare("SELECT session_hash AS hash FROM push_devices WHERE user_id = ?").get(user.id) as { hash: string };
    const send = () => hub.apns.sendTo(workspace.id, user.id, { aps: { alert: { title: "Atlas", body: "Done." } }, wisp: { kind: "test", category: "other" } });
    await send();
    expect(got[0].body.aps).not.toHaveProperty("content-available");
    hub.widgets.setPlaced({ sessionHash: hash, userId: user.id, workspaceId: workspace.id, role: "owner" }, ["custom"]);
    await send();
    expect(got[1].body).toMatchObject({ aps: { alert: { title: "Atlas" }, "content-available": 1 }, wisp: { kind: "test", widgets: true } });
  });

  it("turns away a handle made for another server, or both kinds at once", async () => {
    const { handle, server } = await iphone(PHONE);
    expect((await api("POST", "/api/me/push", { relay: { server: "srv_someoneelse", handle } })).status).toBe(409);
    expect((await api("POST", "/api/me/push", { token: PHONE, relay: { server, handle } })).status).toBe(400);
    expect((await api("POST", "/api/me/push", {})).status).toBe(400);
  });

  it("keeps a phone that works when the relay is down as the app opens", async () => {
    await iphone(PHONE);
    relayDown = true;
    // an app that sends its token anyway doesn't lose the phone its handle
    expect((await api("POST", "/api/me/push", { token: PHONE })).data).toEqual({ ok: true, available: false });
    relayDown = false;
    expect((await api("POST", "/api/me/push/test")).data.sent).toBe(1);
  });

  it("has the relay forget a phone that signs out, even the only one", async () => {
    const session = await signIn();
    await iphone(PHONE, session);
    expect(handles()).toHaveLength(1);
    await api("POST", "/api/auth/logout", {}, session);
    await until(() => handles().length === 0);
  });

  it("tells the relay later when it's down as a phone signs out, or after the relay is turned off", async () => {
    const session = await signIn();
    await iphone(PHONE, session);
    relayDown = true;
    await api("POST", "/api/auth/logout", {}, session);
    await hub.apns.relay.sweep();
    expect(handles()).toHaveLength(1);
    process.env.BUBBLE_PUSH_RELAY = "off";
    relayDown = false;
    try {
      await hub.apns.relay.sweep();
      expect(handles()).toEqual([]);
    } finally {
      process.env.BUBBLE_PUSH_RELAY = RELAY;
    }
  });

  it("isn't held up by another relay that never answers", async () => {
    const session = await signIn();
    await iphone(PHONE, session);
    const { workspace } = (await api("GET", "/api/me")).data;
    hub.store.db.prepare("INSERT INTO push_relay_gone (handle, workspace_id, server) VALUES ('ph_0old', ?, ?)").run(workspace.id, JSON.stringify({ url: "https://gone.test", id: "srv_old", secret: "x" }));
    await api("POST", "/api/auth/logout", {}, session);
    await until(() => handles().length === 0);
    hub.store.db.prepare("UPDATE push_relay_gone SET at = datetime('now', '-61 days')").run();
    await hub.apns.relay.sweep();
    expect(hub.store.db.prepare("SELECT COUNT(*) AS n FROM push_relay_gone").get()).toEqual({ n: 0 });
  });

  it("has the relay forget the phones of an organization that's deleted", async () => {
    const { user } = (await api("GET", "/api/me")).data;
    const side = await createOrganization(hub, user, "Side project", "everything");
    await iphone(PHONE, issueToken(hub.store.db, "session", user.id, side.id));
    expect(handles()).toHaveLength(1);
    hub.store.deleteWorkspace(side.id);
    await hub.apns.relay.sweep();
    expect(handles()).toEqual([]);
  });

  it("keeps a phone that signs out and straight back in, even while the relay is being told", async () => {
    const session = await signIn();
    const { handle } = await iphone(PHONE, session);
    relayDown = true;
    await api("POST", "/api/auth/logout", {}, session);
    await hub.apns.relay.sweep();
    relayDown = false;
    const again = await iphone(PHONE, await signIn(), handle);
    expect(again.res.status).toBe(200);
    await hub.apns.relay.sweep();
    expect(handles()).toEqual([again.handle]);
    expect((await api("POST", "/api/me/push/test")).data).toEqual({ sent: 1, failed: [] });

    // caught in the middle: the hub won't take a handle the relay is just forgetting
    const last = await signIn();
    await iphone(PHONE, last, again.handle);
    let arrived = () => {}, go = () => {};
    const there = new Promise<void>((r) => (arrived = r)), wait = new Promise<void>((r) => (go = r));
    hub.apns.relay.fetchFn = async (i, o) => {
      if (String(i).endsWith("/forget")) arrived(), await wait;
      return reach(i, o);
    };
    await api("POST", "/api/auth/logout", {}, last);
    await there;
    const { relay: r } = await status();
    expect((await api("POST", "/api/me/push", { relay: { server: r.server, handle: again.handle } })).status).toBe(409);
    go();
    await hub.apns.relay.sweep();
    hub.apns.relay.fetchFn = reach;
    expect((await iphone(PHONE, owner, again.handle)).res.status).toBe(200);
    expect((await api("POST", "/api/me/push/test")).data).toEqual({ sent: 1, failed: [] });
  });

  it("drops a phone that's gone, and introduces itself again if the relay lost it", async () => {
    await iphone(PHONE);
    gone.add(PHONE);
    expect((await api("POST", "/api/me/push/test")).data).toEqual({ sent: 0, failed: [{ status: 410, reason: "Unregistered" }] });
    expect((await status()).devices).toBe(0);
    gone.clear();
    const { server } = await iphone(PHONE);
    sql.exec("DELETE FROM push_phones; DELETE FROM push_servers");
    expect((await api("POST", "/api/me/push/test")).data.sent).toBe(0);
    const again = await iphone(PHONE);
    expect(again.server).not.toBe(server);
    expect((await api("POST", "/api/me/push/test")).data).toEqual({ sent: 1, failed: [] });
  });

  it("says when a notification didn't get through, without blaming a key this server doesn't have", async () => {
    await iphone(PHONE);
    expect((await status()).problem).toBeNull();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const undelivered = "Bubble AI's notification service couldn't deliver the last notification.";
    try {
      appleDown = true;
      expect((await api("POST", "/api/me/push/test")).data.sent).toBe(0);
      expect((await status()).problem).toBe(undelivered);
      appleDown = false;
      expect((await api("POST", "/api/me/push/test")).data).toEqual({ sent: 1, failed: [] });
      expect((await status()).problem).toBeNull();
      // off and on again starts over
      relayDown = true;
      await api("POST", "/api/me/push/test");
      relayDown = false;
      expect((await status()).problem).toBe(undelivered);
      await api("PUT", "/api/settings/push/relay", { on: false });
      expect((await status()).problem).toBe("This server can't send iPhone notifications yet.");
      await api("PUT", "/api/settings/push/relay", { on: true });
      expect((await status()).problem).toBeNull();
      // a phone whose app was deleted says nothing about the next one
      await iphone(PHONE);
      gone.add(PHONE);
      await api("POST", "/api/me/push/test");
      expect((await status()).problem).toBeNull();
    } finally {
      warn.mockRestore();
      await api("PUT", "/api/settings/push/relay", { on: true });
    }
  });

  it("lets an owner turn the relay off: nothing goes through it, and it forgets the phones", async () => {
    await iphone(PHONE);
    expect((await api("GET", "/api/settings/push/relay")).data).toEqual({ on: true, url: RELAY, used: true });
    expect((await api("PUT", "/api/settings/push/relay", { on: false })).data).toEqual({ on: false, url: RELAY, used: false });
    try {
      await until(() => handles().length === 0);
      const s = await status();
      expect([s.available, s.relay, s.devices]).toEqual([false, undefined, 0]);
      expect((await api("POST", "/api/me/push/test")).status).toBe(409);
      expect(got).toHaveLength(0);
    } finally {
      await api("PUT", "/api/settings/push/relay", { on: true });
    }
  });

  it("goes straight to Apple with a key of its own, and leaves the relay out of it", async () => {
    await iphone(PHONE);
    const sent: string[] = [];
    const { transport } = hub.apns;
    hub.apns.transport = async (_origin, p) => (sent.push(p), { status: 200 });
    await api("PUT", "/api/settings/push", { keyId: "KEY7654321", teamId: "TEAM123456", key: env.APNS_KEY });
    try {
      // from the moment there's a key, not from when each app is next opened
      await until(() => handles().length === 0);
      expect((await api("POST", "/api/me/push/test")).data.sent).toBe(0);
      expect((await status()).relay).toBeUndefined();
      expect((await api("POST", "/api/me/push", { token: PHONE })).data).toEqual({ ok: true, available: true });
      expect((await api("POST", "/api/me/push/test")).data).toEqual({ sent: 1, failed: [] });
      expect(sent).toEqual([`/3/device/${PHONE}`]);
      expect(got).toHaveLength(0);
    } finally {
      await api("DELETE", "/api/settings/push");
      hub.apns.transport = transport;
    }
  });
});
