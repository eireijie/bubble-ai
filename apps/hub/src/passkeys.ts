import net from "node:net";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse, type AuthenticationResponseJSON, type RegistrationResponseJSON } from "@simplewebauthn/server";
import type { Caller } from "./api.ts";
import { bearer, issueSignIn, lastWorkspace, now, provedAt, verifyPassword } from "./auth.ts";
import type { Db } from "./db.ts";
import { deviceLabel } from "./api-settings.ts";
import type { Hub } from "./hub.ts";

/**
 * Passkeys: signing in with Touch ID, a phone or a security key instead of a password.
 *
 *   GET    /api/auth/passkey?origin=     → { available, reason? }        whether one is set up on this address
 *   POST   /api/auth/passkey/options     → what navigator.credentials.get takes
 *   POST   /api/auth/passkey             { response } → { token }
 *   GET    /api/me/passkeys?origin=      → { available, reason?, passkeys }
 *   POST   /api/me/passkeys/options      { password? } → what navigator.credentials.create takes
 *   POST   /api/me/passkeys              { response, name? } → Passkey
 *   PATCH  /api/me/passkeys/:id          { name }
 *   DELETE /api/me/passkeys/:id
 *
 * A passkey belongs to one address: the browser itself refuses to use it anywhere else, which is what
 * makes it safe against look-alike pages. Browsers only offer them on https:// names and on localhost,
 * so a Bubble AI opened by its number on the network (http://192.168…) keeps using a password.
 */

export interface Passkey {
  id: string;
  name: string;
  /** the address it works on */
  address: string;
  /** kept in iCloud Keychain, Google Password Manager…, so it survives losing the device */
  synced: boolean;
  createdAt: string;
  lastUsed: string | null;
}

interface PasskeyRow {
  id: string;
  user_id: string;
  public_key: Buffer;
  counter: number;
  transports_json: string;
  rp_id: string;
  name: string;
  synced: number;
  created_at: string;
  last_used: string | null;
}

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { user?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
}

export const CHALLENGE_TTL_MS = 5 * 60_000;
/** Right after signing in, adding a passkey needs no password again. */
export const FRESH_SIGN_IN_MS = 10 * 60_000;
const MAX_PASSKEYS = 20;

/** The site a page was opened on, when passkeys can work there. */
export function passkeySite(req: Pick<FastifyRequest, "headers" | "protocol" | "host">): { ok: true; rpId: string; origin: string } | { ok: false; reason: string } {
  let site: URL;
  try {
    // a page always sends its Origin with a POST; it must be this Bubble AI's own page, not another site's
    const here = new URL(`${req.protocol}://${req.host}`);
    const sent = req.headers.origin;
    site = sent ? new URL(sent) : here;
    if (site.host !== here.host) return { ok: false, reason: "Open Bubble AI at its own address to use a passkey." };
  } catch {
    return { ok: false, reason: "Open Bubble AI at its own address to use a passkey." };
  }
  const host = site.hostname;
  const local = host === "localhost" || host.endsWith(".localhost");
  if (net.isIP(host.replace(/^\[|\]$/g, ""))) return { ok: false, reason: "Passkeys don't work at an address made of numbers. Open Bubble AI at its web address instead." };
  if (site.protocol !== "https:" && !local) return { ok: false, reason: "Passkeys need a secure address, one that starts with https." };
  return { ok: true, rpId: host, origin: site.origin };
}

/**
 * Challenges that were handed out and not used yet. Each works once, for the one thing it was made
 * for. Anyone can ask for one without signing in, so each address holds a few and the whole list is
 * capped: one address asking over and over only pushes out its own.
 */
export class Challenges<T> {
  private live = new Map<string, { who: string; expiresAt: number; value: T }>();
  constructor(private perAddress = 20, private max = 2000) {}

  add(challenge: string, who: string, value: T, at = Date.now()) {
    let own = 0;
    for (const [k, c] of this.live) {
      if (c.expiresAt <= at) this.live.delete(k);
      else if (c.who === who) own++;
    }
    for (const [k, c] of this.live) {
      if (own < this.perAddress) break;
      if (c.who === who) {
        this.live.delete(k);
        own--;
      }
    }
    if (this.live.size >= this.max) return false;
    this.live.set(challenge, { who, expiresAt: at + CHALLENGE_TTL_MS, value });
    return true;
  }

  /** Use a challenge up; null when it was never given, was used already, or ran out. */
  take(challenge: string, at = Date.now()): T | null {
    const c = this.live.get(challenge);
    this.live.delete(challenge);
    return c && c.expiresAt > at ? c.value : null;
  }
}

/** The challenge a browser's answer says it signed (checked against the signature afterwards). */
function answeredChallenge(response: { response?: { clientDataJSON?: unknown } }): string | null {
  try {
    const data = JSON.parse(Buffer.from(String(response.response?.clientDataJSON ?? ""), "base64url").toString("utf8")) as { challenge?: unknown };
    return typeof data.challenge === "string" ? data.challenge : null;
  } catch {
    return null;
  }
}

/** "Chrome on Mac" reads better as "Mac" for the thing you'll touch, when the passkey stays on it. */
const defaultName = (ua: string | undefined) => deviceLabel(ua).replace(/^.* on /, "");

const view = (r: PasskeyRow): Passkey => ({ id: r.id, name: r.name, address: r.rp_id, synced: !!r.synced, createdAt: r.created_at, lastUsed: r.last_used });

/** Forget a person's passkeys: when an owner resets a locked-out account, nothing from before keeps working. */
export function forgetPasskeys(db: Db, userId: string) {
  db.prepare("DELETE FROM passkeys WHERE user_id = ?").run(userId);
}

const B64URL = z.string().max(20_000).regex(/^[A-Za-z0-9_-]*$/);
/** Only the shape; what's inside is checked by the library. */
const CREDENTIAL = z
  .object({ id: B64URL.min(1).max(2000), rawId: B64URL.min(1).max(2000), type: z.literal("public-key"), response: z.record(z.unknown()), clientExtensionResults: z.record(z.unknown()).default({}), authenticatorAttachment: z.string().max(40).optional() })
  .refine((c) => c.id === c.rawId, "invalid passkey");

export function registerPasskeyApi(app: FastifyInstance, hub: Hub, h: Helpers) {
  const { store } = hub;
  const db = store.db;
  const { need, parse } = h;
  const signIns = new Challenges<{ rpId: string; origin: string }>();
  const additions = new Challenges<{ rpId: string; origin: string; userId: string }>();
  const NOT_VALID = "That passkey didn't work. Try again, or use your password.";
  const ENDED = "That took too long. Try again.";

  // --- signing in -------------------------------------------------------------------------------

  // a browser sends no Origin with a GET, and a proxy may not say the page was https, so the page says where it is
  const siteOfPage = (req: FastifyRequest) => {
    const { origin } = req.query as { origin?: unknown };
    return passkeySite({ protocol: req.protocol, host: req.host, headers: { ...req.headers, ...(typeof origin === "string" ? { origin } : {}) } });
  };

  app.get("/api/auth/passkey", async (req) => {
    const site = siteOfPage(req);
    if (!site.ok) return { available: false, reason: site.reason };
    // says only whether anyone set one up on this address, never who
    return { available: !!db.prepare("SELECT 1 FROM passkeys WHERE rp_id = ? LIMIT 1").get(site.rpId) };
  });

  app.post("/api/auth/passkey/options", async (req, reply) => {
    const site = passkeySite(req);
    if (!site.ok) return reply.code(400).send({ error: site.reason });
    // no list of keys: the browser shows the ones it has for this address, and the hub tells nobody who has an account
    const options = await generateAuthenticationOptions({ rpID: site.rpId, userVerification: "required", timeout: CHALLENGE_TTL_MS });
    if (!signIns.add(options.challenge, req.ip, { rpId: site.rpId, origin: site.origin })) return reply.code(429).send({ error: "Too many people are signing in right now. Try again in a few minutes." });
    return options;
  });

  app.post("/api/auth/passkey", async (req, reply) => {
    const body = parse(z.object({ response: CREDENTIAL }), req.body, reply);
    if (!body) return;
    const response = body.response as unknown as AuthenticationResponseJSON;
    const challenge = answeredChallenge(response);
    const asked = challenge ? signIns.take(challenge) : null;
    if (!challenge || !asked) return reply.code(400).send({ error: ENDED });
    const row = db.prepare("SELECT * FROM passkeys WHERE id = ? AND rp_id = ?").get(response.id, asked.rpId) as PasskeyRow | undefined;
    if (!row) return reply.code(401).send({ error: NOT_VALID });
    // the passkey says whose it is; it has to agree with the hub
    const handle = (response.response as { userHandle?: unknown }).userHandle;
    if (typeof handle === "string" && handle && Buffer.from(handle, "base64url").toString("utf8") !== row.user_id) return reply.code(401).send({ error: NOT_VALID });
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: asked.origin,
      expectedRPID: asked.rpId,
      requireUserVerification: true,
      credential: { id: row.id, publicKey: new Uint8Array(row.public_key), counter: row.counter, transports: JSON.parse(row.transports_json) },
    }).catch((err: Error) => {
      req.log.warn(`passkey sign-in refused: ${err.message}`);
      return null;
    });
    if (!result?.verified) return reply.code(401).send({ error: NOT_VALID });
    db.prepare("UPDATE passkeys SET counter = ?, synced = ?, last_used = ? WHERE id = ?").run(result.authenticationInfo.newCounter, result.authenticationInfo.credentialBackedUp ? 1 : 0, now(), row.id);
    const ws = lastWorkspace(db, row.user_id);
    if (!ws) return reply.code(403).send({ error: "not a member of any workspace" });
    return { token: issueSignIn(db, row.user_id, ws, deviceLabel(req.headers["user-agent"])) };
  });

  // --- your passkeys ------------------------------------------------------------------------------

  const mine = (userId: string) => db.prepare("SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at").all(userId) as PasskeyRow[];

  app.get("/api/me/passkeys", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const site = siteOfPage(req);
    return { available: site.ok, ...(site.ok ? {} : { reason: site.reason }), passkeys: mine(c.actor.id).map(view) };
  });

  // Someone who borrows an unlocked computer (or steals a sign-in) shouldn't be able to leave a key behind that
  // outlives it, so adding one needs a sign-in from the last few minutes or the password again.
  const tries = new Map<string, number[]>();
  app.post("/api/me/passkeys/options", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const body = parse(z.object({ password: z.string().max(1000).optional() }).default({}), req.body ?? {}, reply);
    if (!body) return;
    const site = passkeySite(req);
    if (!site.ok) return reply.code(400).send({ error: site.reason });
    const user = store.user(c.actor.id);
    if (!user) return reply.code(404).send({ error: "no such person" });
    const proved = provedAt(db, bearer(req.headers.authorization));
    if (!proved || Date.now() - proved > FRESH_SIGN_IN_MS) {
      const recent = (tries.get(user.id) ?? []).filter((t) => Date.now() - t < 15 * 60_000);
      if (recent.length >= 10) return reply.code(429).send({ error: "too many attempts, try again in a few minutes" });
      const hash = store.passwordHash(user.id);
      if (!body.password) return reply.code(403).send({ error: "Enter your password to add a passkey.", needsPassword: true });
      if (!hash || !verifyPassword(body.password, hash)) {
        tries.set(user.id, [...recent, Date.now()]);
        return reply.code(403).send({ error: "That password isn't right.", needsPassword: true });
      }
      tries.delete(user.id);
    }
    const have = mine(user.id);
    if (have.length >= MAX_PASSKEYS) return reply.code(409).send({ error: "You have a lot of passkeys. Remove one first." });
    const options = await generateRegistrationOptions({
      rpName: "Bubble AI",
      rpID: site.rpId,
      userName: user.email,
      userDisplayName: user.name,
      userID: new Uint8Array(Buffer.from(user.id, "utf8")),
      attestationType: "none",
      timeout: CHALLENGE_TTL_MS,
      excludeCredentials: have.filter((p) => p.rp_id === site.rpId).map((p) => ({ id: p.id, transports: JSON.parse(p.transports_json) })),
      // kept on the device or its password manager, so signing in needs no email first; and it always checks it's you
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    if (!additions.add(options.challenge, user.id, { rpId: site.rpId, origin: site.origin, userId: user.id })) return reply.code(429).send({ error: "Try again in a few minutes." });
    return options;
  });

  app.post("/api/me/passkeys", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const body = parse(z.object({ response: CREDENTIAL, name: z.string().trim().max(60).optional() }), req.body, reply);
    if (!body) return;
    const response = body.response as unknown as RegistrationResponseJSON;
    const challenge = answeredChallenge(response);
    const asked = challenge ? additions.take(challenge) : null;
    if (!challenge || !asked || asked.userId !== c.actor.id) return reply.code(400).send({ error: ENDED });
    const result = await verifyRegistrationResponse({ response, expectedChallenge: challenge, expectedOrigin: asked.origin, expectedRPID: asked.rpId, requireUserVerification: true }).catch((err: Error) => {
      req.log.warn(`adding a passkey was refused: ${err.message}`);
      return null;
    });
    if (!result?.verified) return reply.code(400).send({ error: "That passkey couldn't be added. Try again." });
    const { credential, credentialBackedUp } = result.registrationInfo;
    if (db.prepare("SELECT 1 FROM passkeys WHERE id = ?").get(credential.id)) return reply.code(409).send({ error: "That passkey is already added." });
    db.prepare("INSERT INTO passkeys (id, user_id, public_key, counter, transports_json, rp_id, name, synced, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      credential.id,
      c.actor.id,
      Buffer.from(credential.publicKey),
      credential.counter,
      JSON.stringify((credential.transports ?? []).slice(0, 10)),
      asked.rpId,
      body.name || defaultName(req.headers["user-agent"]),
      credentialBackedUp ? 1 : 0,
      now(),
    );
    return view(db.prepare("SELECT * FROM passkeys WHERE id = ?").get(credential.id) as PasskeyRow);
  });

  app.patch("/api/me/passkeys/:id", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const body = parse(z.object({ name: z.string().trim().min(1).max(60) }), req.body, reply);
    if (!body) return;
    const { id } = req.params as { id: string };
    if (!db.prepare("UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ?").run(body.name, id, c.actor.id).changes) return reply.code(404).send({ error: "passkey not found" });
    return view(db.prepare("SELECT * FROM passkeys WHERE id = ?").get(id) as PasskeyRow);
  });

  app.delete("/api/me/passkeys/:id", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    if (!db.prepare("DELETE FROM passkeys WHERE id = ? AND user_id = ?").run((req.params as { id: string }).id, c.actor.id).changes) return reply.code(404).send({ error: "passkey not found" });
    return { ok: true };
  });
}
