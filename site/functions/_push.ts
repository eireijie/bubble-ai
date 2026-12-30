/**
 * Bubble AI's push relay (see docs/push-relay.md).
 *
 * Apple only delivers notifications to the Bubble AI iPhone app when they're signed with the key of
 * whoever publishes it, and that key can't ship inside a self-hosted server. So a server without an
 * Apple key of its own hands its notifications to this relay, which signs and passes them on.
 *
 * Anyone:
 * - `GET  /push/status`   → `{ available }`: is the relay set up?
 * - `POST /push/server`   → `{ id, secret }`: a server introduces itself. With its secret: is it still known?
 *
 * A phone:
 * - `POST /push/register` `{ token, bundleId, environment }` → `{ waiting }`: a code is on its way to it through
 *   Apple. With the `server` and `handle` it already has → `{ handle }`, when that still works.
 * - `POST /push/confirm`  `{ waiting, code, token, server }` → `{ handle }`: this server may notify me. Only the
 *   phone itself gets the code, so nobody else can sign it up, whatever they know about it. Any code that
 *   reached it will do, so asking for codes in its name doesn't keep it out either.
 * - `POST /push/forget`   `{ handle, token }`: not any more.
 *
 * A server, with `Authorization: Bearer <id>.<secret>`:
 * - `POST /push/send`     `{ handle, payload, background? }` → `{ status, reason? }`: Apple's own answer.
 * - `POST /push/forget`   `{ handle }`: the phone signed out.
 *
 * Messages pass through and are never stored or logged. The database can't notify anyone by itself:
 * phones' tokens and the sign-in with Apple are encrypted there with a key made from the Apple key,
 * which is a secret of the site (APNS_KEY).
 *
 * Every row written counts on Cloudflare, so a notification writes two, and a refused one none.
 * Written against web standards and a sliver of D1's interface, so it isn't tied to Cloudflare.
 */

export interface PushDb {
  prepare(sql: string): { bind(...args: unknown[]): { first<T = Record<string, unknown>>(): Promise<T | null>; run(): Promise<unknown> } };
}

export interface PushEnv {
  /** the D1 database made from migrations/ */
  PUSH_DB?: PushDb;
  /** the .p8 file's contents (PEM), its 10-character Key ID, and the Apple developer Team ID */
  APNS_KEY?: string;
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  /** the apps this key may notify, by bundle ID, with commas between them */
  APNS_TOPICS?: string;
  /** Apple's address, when trying the relay against a stand-in */
  APNS_ORIGIN?: string;
}

/** What tests swap. */
export interface PushHost {
  fetch?: typeof fetch;
  now?: () => number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** How often each thing may happen, in a minute or an hour. Roomy for real use, useless for spam. */
export const LIMITS = {
  /** notifications to one phone from one server */
  phoneMinute: 20,
  phoneHour: 120,
  /** notifications from one server, to all its phones */
  serverHour: 600,
  /** new servers, and codes asked for, from one internet address (mobile networks share them between many phones) */
  newServers: 10,
  codes: 200,
  /** codes for one phone: from one internet address, and from anywhere */
  phoneCodesHere: 6,
  phoneCodes: 60,
} as const;

/** How long a phone has to answer with a code: as long as the limit on asking for more. */
const WAIT = HOUR;
/** A server nobody's phone uses is forgotten after a day, and one that stopped sending after half a year. */
const UNUSED = DAY;
const QUIET = 180 * DAY;
/** Apple's limit for a notification, in bytes. */
const MAX_PAYLOAD = 4096;
/** Apple refuses sign-ins older than an hour, and new ones made more than once in 20 minutes. */
const SIGN_IN_TTL = 45 * MINUTE;
/** Apple's reasons that mean a phone's token will never work again. */
const DEAD = new Set(["BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic", "ExpiredToken"]);
const APPLE = { production: "https://api.push.apple.com", sandbox: "https://api.sandbox.push.apple.com" };
type Environment = keyof typeof APPLE;

// --- small helpers ----------------------------------------------------------------------------

const utf8 = new TextEncoder();
const b64url = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const random = (prefix: string, bytes: number) => prefix + b64url(crypto.getRandomValues(new Uint8Array(bytes)));
const sha256 = async (s: string) => b64url(await crypto.subtle.digest("SHA-256", utf8.encode(s)));

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
class Refused extends Error {
  constructor(readonly status: number, readonly code: string, readonly retryAfter?: number) {
    super(code);
  }
}

/** The request's JSON object. Stops reading once it's bigger than anything the relay takes. */
async function bodyOf(request: Request): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = (await reader?.read()) ?? { done: true, value: undefined };
    if (done || !value) break;
    if ((size += value.length) > MAX_PAYLOAD * 3) {
      await reader!.cancel().catch(() => {});
      throw new Refused(413, "too_large");
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) all.set(c, (at += c.length) - c.length);
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(all));
  } catch {
    throw new Refused(400, "invalid_request");
  }
  if (!isObject(body)) throw new Refused(400, "invalid_request");
  return body;
}
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const appleToken = (v: unknown) => (typeof v === "string" && /^[0-9a-fA-F]{32,200}$/.test(v) ? v.toLowerCase() : null);

// --- the relay --------------------------------------------------------------------------------

interface Ready {
  db: PushDb;
  key: string;
  keyId: string;
  teamId: string;
  topics: string[];
  origin: string | null;
  fetch: typeof fetch;
  now: number;
}

function ready(env: PushEnv, host: PushHost): Ready | null {
  const key = env.APNS_KEY?.replace(/\\n/g, "\n").trim(), keyId = env.APNS_KEY_ID?.trim(), teamId = env.APNS_TEAM_ID?.trim();
  if (!env.PUSH_DB || !key || !keyId || !teamId) return null;
  const topics = (env.APNS_TOPICS || "ai.bubbleai.ios").split(",").map((t) => t.trim()).filter(Boolean);
  // not `host.fetch ?? fetch` handed around bare: Workers' fetch must be called as a plain function
  return { db: env.PUSH_DB, key, keyId, teamId, topics, origin: env.APNS_ORIGIN?.trim() || null, fetch: host.fetch ?? ((i, o) => fetch(i, o)), now: (host.now ?? Date.now)() };
}

const ACTIONS = new Map<string, (r: Ready, request: Request) => Promise<Response>>([
  ["server", introduce],
  ["register", register],
  ["confirm", confirm],
  ["send", send],
  ["forget", forget],
]);

export async function push(request: Request, env: PushEnv, host: PushHost = {}): Promise<Response> {
  const action = new URL(request.url).pathname.replace(/\/+$/, "").split("/").pop() ?? "";
  const r = ready(env, host);
  if (action === "status") return request.method === "GET" ? json(200, { available: !!r }) : json(405, { error: "method_not_allowed" });
  const run = ACTIONS.get(action);
  if (!run) return json(404, { error: "not_found" });
  if (request.method !== "POST") return json(405, { error: "method_not_allowed" });
  if (!r) return json(503, { error: "not_configured" });
  try {
    return await run(r, request);
  } catch (err) {
    if (err instanceof Refused) return json(err.status, { error: err.code }, err.retryAfter ? { "retry-after": String(err.retryAfter) } : {});
    // never the error's own text: it could hold part of a request
    return json(500, { error: "failed" });
  }
}

// --- servers ----------------------------------------------------------------------------------

async function introduce(r: Ready, request: Request): Promise<Response> {
  if (request.headers.has("authorization")) {
    const id = await serverOf(r, request), hour = Math.floor(r.now / HOUR);
    // it's in use: not one to forget (tidy)
    await r.db.prepare("UPDATE push_servers SET hour = ?1, hour_n = 0 WHERE id = ?2 AND hour < ?1").bind(hour, id).run();
    return json(200, { id });
  }
  await limit(r, "newServers", await caller(r, request));
  await tidy(r);
  const id = random("srv_", 12), secret = random("", 32);
  await r.db.prepare("INSERT INTO push_servers (id, secret_hash, hour) VALUES (?, ?, ?)").bind(id, await sha256(secret), Math.floor(r.now / HOUR)).run();
  return json(200, { id, secret });
}

/** The server a request is from, by its id and secret. */
async function serverOf(r: Ready, request: Request): Promise<string> {
  const [, id, secret] = /^Bearer (srv_[\w-]{8,64})\.([\w-]{20,128})$/.exec(request.headers.get("authorization") ?? "") ?? [];
  const row = id ? await r.db.prepare("SELECT secret_hash AS hash FROM push_servers WHERE id = ?").bind(id).first<{ hash: string }>() : null;
  // both sides are hashes of long random values, so how long comparing them takes tells nobody anything
  if (!row || row.hash !== (await sha256(secret))) throw new Refused(401, "unknown_server");
  return id;
}

async function send(r: Ready, request: Request): Promise<Response> {
  const server = await serverOf(r, request);
  const b = await bodyOf(request);
  if (typeof b.handle !== "string" || !isObject(b.payload) || !isObject(b.payload.aps)) throw new Refused(400, "invalid_request");
  const payload = JSON.stringify(b.payload);
  if (utf8.encode(payload).length > MAX_PAYLOAD) throw new Refused(413, "too_large");

  const hour = Math.floor(r.now / HOUR), minute = Math.floor(r.now / MINUTE);
  // the phone, counting this one: no row when it isn't this server's, or has had enough for now
  const phone = await r.db
    .prepare(
      `UPDATE push_phones SET hour_n = CASE WHEN hour = ?1 THEN hour_n + 1 ELSE 1 END, minute_n = CASE WHEN minute = ?2 THEN minute_n + 1 ELSE 1 END, hour = ?1, minute = ?2
       WHERE handle = ?3 AND server_id = ?4 AND NOT (hour = ?1 AND hour_n >= ?5) AND NOT (minute = ?2 AND minute_n >= ?6) RETURNING token, topic, environment`,
    )
    .bind(hour, minute, b.handle, server, LIMITS.phoneHour, LIMITS.phoneMinute)
    .first<{ token: string; topic: string; environment: Environment }>();
  if (!phone) {
    // someone else's handle and one that never was get the same answer
    if (!(await r.db.prepare("SELECT 1 AS ok FROM push_phones WHERE handle = ? AND server_id = ?").bind(b.handle, server).first())) throw new Refused(404, "unknown_phone");
    throw new Refused(429, "too_many", 60);
  }
  // after the phone's own limit, so one noisy phone can't use up everyone's
  const allowed = await r.db
    .prepare("UPDATE push_servers SET hour_n = CASE WHEN hour = ?1 THEN hour_n + 1 ELSE 1 END, hour = ?1 WHERE id = ?2 AND NOT (hour = ?1 AND hour_n >= ?3) RETURNING id")
    .bind(hour, server, LIMITS.serverHour)
    .first();
  if (!allowed) throw new Refused(429, "too_many", Math.ceil(((hour + 1) * HOUR - r.now) / 1000));

  const token = await unseal(r, phone.token);
  // the Apple key changed since: the app registers again when it's next opened
  const answer = token ? await toApple(r, { ...phone, token }, payload, b.background === true) : { status: 410, reason: "Unregistered" };
  if (gone(answer)) await r.db.prepare("DELETE FROM push_phones WHERE handle = ?").bind(b.handle).run();
  return json(200, answer);
}

// --- phones -----------------------------------------------------------------------------------

async function register(r: Ready, request: Request): Promise<Response> {
  const b = await bodyOf(request);
  const token = appleToken(b.token);
  const topic = r.topics.find((t) => t === (b.bundleId ?? r.topics[0]));
  const environment: Environment | null = b.environment === undefined || b.environment === "production" ? "production" : b.environment === "sandbox" ? "sandbox" : null;
  if (!token || !environment) throw new Refused(400, "invalid_request");
  if (!topic) throw new Refused(400, "unknown_app");
  const phone = await scramble(r, `phone ${token}`);
  // an app says this at every launch. One that has its handle already proved who it is; nobody else learns anything from here
  if (typeof b.handle === "string" && typeof b.server === "string") {
    const known = await r.db
      .prepare("SELECT handle FROM push_phones WHERE handle = ? AND server_id = ? AND phone = ? AND topic = ? AND environment = ?")
      .bind(b.handle, b.server, phone, topic, environment)
      .first<{ handle: string }>();
    if (known) return json(200, { handle: known.handle });
  }
  const from = await caller(r, request);
  await limit(r, "codes", from);
  await limit(r, "phoneCodesHere", `${phone}:${from}`);
  await limit(r, "phoneCodes", phone);
  await tidy(r);

  const id = random("wait_", 16), code = random("", 24);
  // saved first: the phone can be quicker with its answer than Apple with ours
  await r.db
    .prepare("INSERT INTO push_waiting (id, code_hash, phone, token, topic, environment, until) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, await sha256(code), phone, await seal(r, token), topic, environment, r.now + WAIT)
    .run();
  // nothing shows on the phone: the app picks it up and answers
  const answer = await toApple(r, { token, topic, environment }, JSON.stringify({ aps: { "content-available": 1 }, wisp: { kind: "push_code", waiting: id, code } }), true);
  if (gone(answer)) throw new Refused(400, "unknown_phone");
  if (answer.status !== 200) throw new Refused(502, "apple_refused");
  return json(200, { waiting: id });
}

async function confirm(r: Ready, request: Request): Promise<Response> {
  const b = await bodyOf(request);
  const token = appleToken(b.token);
  if (typeof b.waiting !== "string" || typeof b.code !== "string" || typeof b.server !== "string" || !token) throw new Refused(400, "invalid_request");
  if (!(await r.db.prepare("SELECT 1 AS ok FROM push_servers WHERE id = ?").bind(b.server).first())) throw new Refused(404, "unknown_server");
  // the token too: a phone tricked into answering with someone else's code signs nobody up
  const w = await r.db
    .prepare("DELETE FROM push_waiting WHERE id = ? AND code_hash = ? AND phone = ? AND until > ? RETURNING phone, token, topic, environment")
    .bind(b.waiting, await sha256(b.code), await scramble(r, `phone ${token}`), r.now)
    .first<{ phone: string; token: string; topic: string; environment: Environment }>();
  if (!w) throw new Refused(404, "unknown_code");
  const handle = random("ph_", 32);
  // a phone that lost its handle (the app was reinstalled) gets a new one, and the old one stops working
  await r.db.prepare("DELETE FROM push_phones WHERE server_id = ? AND phone = ? AND topic = ?").bind(b.server, w.phone, w.topic).run();
  await r.db.prepare("INSERT OR REPLACE INTO push_phones (handle, server_id, phone, token, topic, environment) VALUES (?, ?, ?, ?, ?, ?)").bind(handle, b.server, w.phone, w.token, w.topic, w.environment).run();
  return json(200, { handle });
}

/** From the phone, by its token, or from its server, by its secret. */
async function forget(r: Ready, request: Request): Promise<Response> {
  const server = request.headers.has("authorization") ? await serverOf(r, request) : null;
  const b = await bodyOf(request);
  const token = appleToken(b.token);
  if (typeof b.handle !== "string" || (!server && !token)) throw new Refused(400, "invalid_request");
  await (server
    ? r.db.prepare("DELETE FROM push_phones WHERE handle = ? AND server_id = ?").bind(b.handle, server)
    : r.db.prepare("DELETE FROM push_phones WHERE handle = ? AND phone = ?").bind(b.handle, await scramble(r, `phone ${token}`))
  ).run();
  return json(200, { ok: true });
}

// --- limits and tidying up ----------------------------------------------------------------------

/** Count one more of something this hour, and refuse it past its limit. A refusal writes nothing. */
async function limit(r: Ready, name: "newServers" | "codes" | "phoneCodesHere" | "phoneCodes", who: string) {
  const hour = Math.floor(r.now / HOUR), until = (hour + 1) * HOUR;
  const row = await r.db
    .prepare("INSERT INTO push_counts (key, until, n) VALUES (?1, ?2, 1) ON CONFLICT (key) DO UPDATE SET n = n + 1 WHERE n < ?3 RETURNING n")
    .bind(`${name}:${who}:${hour}`, until, LIMITS[name])
    .first();
  if (!row) throw new Refused(429, "too_many", Math.ceil((until - r.now) / 1000));
}

/**
 * Who's calling, for the limits: scrambled, so the database never holds an address. An IPv6 home or
 * phone has a whole /64 to itself, so that's what counts there.
 */
async function caller(r: Ready, request: Request) {
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  return (await scramble(r, `address ${ip.includes(":") ? network64(ip) : ip}`)).slice(0, 22);
}
/** The first four groups of an IPv6 address, however it's written. */
export function network64(ip: string) {
  const [head, tail] = ip.toLowerCase().split("%")[0].split("::");
  const a = head ? head.split(":") : [], b = tail ? tail.split(":") : [];
  // ::ffff:192.0.2.1 is an IPv4 address in disguise
  if (ip.includes(".")) return ip.split(":").pop()!;
  const groups = tail === undefined ? a : [...a, ...Array<string>(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":");
}

/** Once an hour, whoever comes by clears what's over. */
async function tidy(r: Ready) {
  const hour = Math.floor(r.now / HOUR);
  const first = await r.db.prepare("INSERT OR IGNORE INTO push_counts (key, until, n) VALUES (?, ?, 1) RETURNING n").bind(`tidy:${hour}`, (hour + 1) * HOUR).first();
  if (!first) return;
  await r.db.prepare("DELETE FROM push_counts WHERE until < ?").bind(r.now).run();
  await r.db.prepare("DELETE FROM push_waiting WHERE until < ?").bind(r.now).run();
  const quiet = Math.floor((r.now - QUIET) / HOUR), unused = Math.floor((r.now - UNUSED) / HOUR);
  await r.db.prepare("DELETE FROM push_phones WHERE server_id IN (SELECT id FROM push_servers WHERE hour < ?)").bind(quiet).run();
  await r.db.prepare("DELETE FROM push_servers WHERE hour < ? OR (hour < ? AND NOT EXISTS (SELECT 1 FROM push_phones WHERE server_id = push_servers.id))").bind(quiet, unused).run();
}

// --- Apple ------------------------------------------------------------------------------------

type Answer = { status: number; reason?: string };
/** Apple says this phone is gone: the app was deleted, or the token is for another app or server. */
const gone = (a: Answer) => a.status === 410 || (a.status === 400 && DEAD.has(a.reason ?? ""));

async function toApple(r: Ready, phone: { token: string; topic: string; environment: Environment }, payload: string, background: boolean): Promise<Answer> {
  const signedIn = await signIn(r);
  const answer = await post(r, phone, payload, background, signedIn);
  return answer.status === 403 && answer.reason === "ExpiredProviderToken" ? post(r, phone, payload, background, await signIn(r, signedIn)) : answer;
}

async function post(r: Ready, phone: { token: string; topic: string; environment: Environment }, payload: string, background: boolean, signedIn: string): Promise<Answer> {
  let res: Response;
  try {
    res = await r.fetch(`${r.origin ?? APPLE[phone.environment]}/3/device/${phone.token}`, {
      method: "POST",
      headers: {
        authorization: `bearer ${signedIn}`,
        "apns-topic": phone.topic,
        // a background push must be priority 5, or Apple refuses it
        "apns-push-type": background ? "background" : "alert",
        "apns-priority": background ? "5" : "10",
        "content-type": "application/json",
      },
      body: payload,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Refused(502, "apple_unreachable");
  }
  const text = await res.text().catch(() => "");
  let reason: unknown;
  try {
    reason = text ? (JSON.parse(text) as { reason?: unknown }).reason : undefined;
  } catch {}
  return { status: res.status, ...(typeof reason === "string" ? { reason } : {}) };
}

/**
 * A signed token that says who's sending. Apple wants one kept for a while rather than a new one each
 * time, and Cloudflare runs many copies of the relay, so they share it through the database: when
 * several make one at once, the first one saved is what they all use. `refused` is one Apple turned away.
 */
async function signIn(r: Ready, refused?: string): Promise<string> {
  const name = `apns:${r.teamId}:${r.keyId}`;
  const read = async () => {
    const saved = await r.db.prepare("SELECT value, at FROM push_state WHERE key = ?").bind(name).first<{ value: string; at: number }>();
    const token = saved && r.now - saved.at < SIGN_IN_TTL ? await unseal(r, saved.value) : null;
    return { was: saved?.value ?? "", token: token === refused ? null : token };
  };
  const { was, token } = await read();
  if (token) return token;
  const key = await crypto.subtle.importKey("pkcs8", fromB64(r.key.replace(/-----[^-]+-----|\s/g, "")), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const part = (o: object) => b64url(utf8.encode(JSON.stringify(o)));
  const unsigned = `${part({ alg: "ES256", kid: r.keyId })}.${part({ iss: r.teamId, iat: Math.floor(r.now / 1000) })}`;
  const mine = `${unsigned}.${b64url(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8.encode(unsigned)))}`;
  await r.db
    .prepare("INSERT INTO push_state (key, value, at) VALUES (?1, ?2, ?3) ON CONFLICT (key) DO UPDATE SET value = excluded.value, at = excluded.at WHERE push_state.value = ?4")
    .bind(name, await seal(r, mine), r.now, was)
    .run();
  return (await read()).token ?? mine;
}

// --- keys made from the Apple key ---------------------------------------------------------------

/** The same scrambled text for the same text, which only the relay can make: for finding something without storing it. */
async function scramble(r: Ready, text: string) {
  const k = await crypto.subtle.importKey("raw", utf8.encode(`bubble-ai push relay: names\n${r.key}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", k, utf8.encode(text)));
}

async function sealKey(r: Ready) {
  return crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", utf8.encode(`bubble-ai push relay: contents\n${r.key}`)), "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function seal(r: Ready, text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return `${b64url(iv)}.${b64url(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealKey(r), utf8.encode(text)))}`;
}
async function unseal(r: Ready, sealed: string): Promise<string | null> {
  try {
    const [iv, data] = sealed.split(".");
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) }, await sealKey(r), fromB64(data)));
  } catch {
    return null;
  }
}
