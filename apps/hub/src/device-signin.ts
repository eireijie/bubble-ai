import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Caller } from "./api.ts";
import { deviceLabel } from "./api-settings.ts";
import { issueToken } from "./auth.ts";
import type { Hub } from "./hub.ts";
import { pairingAddresses } from "./pairing.ts";
import { NEEDS_PASSKEY, OWN_RESET_MS, createReset } from "./password-reset.ts";

/**
 * Signing in on a new screen with a phone (or any browser) that's already signed in: the other way
 * round from pairing.ts, where the computer is signed in and the phone is new.
 *
 *   POST /api/auth/device               → { id, secret, code, link, expiresAt }     the new screen starts
 *   POST /api/auth/device/:id/status    { secret } → { state, token? }              the new screen waits
 *   POST /api/auth/device/:id/look      { scan } → { device, address, code }        the phone reads the QR code
 *   POST /api/auth/device/:id/approve   { scan }
 *   POST /api/auth/device/:id/deny      { scan }
 *
 * Two secrets, on purpose. The QR code only holds `scan`, which lets a signed-in person say yes. The
 * sign-in itself goes to whoever holds `secret`, which never leaves the new screen: a photo of the QR
 * code is worth nothing. Both screens show the same six digits, so a yes goes to the screen in front of you.
 *
 * With { for: "reset" } the new screen has a forgotten password to change. That outlives any sign-in, so a
 * phone that's only signed in isn't enough: it has to use its passkey first. Without one its yes can still
 * sign the new screen in ({ signIn: true }), like any other.
 */

export const DEVICE_SIGNIN_TTL_MS = 5 * 60_000;
const PER_ADDRESS = 10;
const MAX_WAITING = 1000;

type State = "waiting" | "approved" | "denied" | "expired";

interface Waiting {
  id: string;
  secret: string;
  scan: string;
  code: string;
  device: string;
  address: string;
  state: State;
  expiresAt: number;
  /** the new screen wants to choose a new password (password-reset.ts), not only to sign in */
  reset: boolean;
  /** who said yes, and to what; the sign-in or the code is only made when the new screen collects it */
  by?: { userId: string; workspaceId: string; at: number; reset: boolean };
}

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { user?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
}

/** Why a code no longer works, in the words the phone shows. */
const GONE = {
  wrong: "That code isn't right. Show a new one on the screen you're signing in to.",
  expired: "That code ran out. Show a new one on the screen you're signing in to.",
  used: "That code was already used. Show a new one on the screen you're signing in to.",
  denied: "That code was already turned down. Show a new one on the screen you're signing in to.",
};

const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function deviceSignInLink(w: { id: string; scan: string; addresses: string[] }): string {
  const q = new URLSearchParams({ v: "1", id: w.id, s: w.scan });
  for (const a of w.addresses) q.append("u", a);
  return `wisp://signin?${q}`;
}

export function registerDeviceSignInApi(app: FastifyInstance, hub: Hub, h: Helpers) {
  const { need, parse } = h;
  const db = hub.store.db;
  const waiting = new Map<string, Waiting>();
  // codes that are finished, kept a little longer only to say why (told to whoever holds the same `scan`)
  const done = new Map<string, { scan: string; why: "expired" | "used" | "denied" }>();
  const finish = (w: Waiting, why: "expired" | "used" | "denied") => {
    waiting.delete(w.id);
    done.set(w.id, { scan: w.scan, why });
    for (const id of done.keys()) {
      if (done.size <= MAX_WAITING) break;
      done.delete(id);
    }
  };

  const get = (id: string): Waiting | null => {
    const w = waiting.get(id);
    if (!w) return null;
    if (Date.now() > w.expiresAt) {
      w.state = "expired";
      finish(w, "expired");
    }
    return w;
  };

  app.post("/api/auth/device", async (req, reply) => {
    const body = parse(z.object({ for: z.enum(["signin", "reset"]).default("signin") }).default({}), req.body ?? {}, reply);
    if (!body) return;
    for (const id of [...waiting.keys()]) get(id);
    const own = [...waiting.values()].filter((w) => w.address === req.ip);
    // asking again from one address only drops that address's oldest
    for (const w of own.slice(0, Math.max(0, own.length - PER_ADDRESS + 1))) waiting.delete(w.id);
    if (waiting.size >= MAX_WAITING) return reply.code(429).send({ error: "Too many people are signing in right now. Try again in a few minutes." });
    const w: Waiting = {
      id: crypto.randomBytes(9).toString("base64url"),
      secret: crypto.randomBytes(24).toString("base64url"),
      scan: crypto.randomBytes(24).toString("base64url"),
      code: String(crypto.randomInt(0, 1_000_000)).padStart(6, "0"),
      device: deviceLabel(req.headers["user-agent"]),
      address: req.ip,
      state: "waiting",
      reset: body.for === "reset",
      expiresAt: Date.now() + DEVICE_SIGNIN_TTL_MS,
    };
    waiting.set(w.id, w);
    const anywhere = await hub.reach.publicUrl().catch(() => null);
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : null;
    const addresses = [...new Set([...(anywhere ? [anywhere] : []), ...pairingAddresses(origin, req.socket.localPort ?? 4747)])];
    return { id: w.id, secret: w.secret, code: w.code, link: deviceSignInLink({ id: w.id, scan: w.scan, addresses }), expiresAt: new Date(w.expiresAt).toISOString() };
  });

  /** The new screen asks until someone answers; the sign-in is handed over once. */
  app.post("/api/auth/device/:id/status", async (req, reply) => {
    const body = parse(z.object({ secret: z.string().max(100) }), req.body, reply);
    if (!body) return;
    const w = get((req.params as { id: string }).id);
    if (!w || !same(body.secret, w.secret)) return reply.code(404).send({ error: "That sign-in has ended. Start again." });
    if (w.state === "approved" && w.by) {
      finish(w, "used");
      // removed from the organization in the meantime: their yes no longer counts
      if (!hub.store.role(w.by.workspaceId, w.by.userId)) return { state: "denied" };
      // their sign-ins were ended in the meantime (a new password, "Sign out others"): so was this yes
      if ((hub.signInsEndedAt.get(w.by.userId) ?? 0) >= w.by.at) return { state: "denied" };
      if (w.by.reset) return { state: "approved", reset: createReset(hub, w.by.userId, OWN_RESET_MS).code };
      return { state: "approved", token: issueToken(db, "session", w.by.userId, w.by.workspaceId, w.device) };
    }
    if (w.state === "denied") finish(w, "denied");
    return { state: w.state };
  });

  /** The signed-in side: a person (never an agent) who scanned the code. */
  const scanned = (req: FastifyRequest, reply: FastifyReply): { c: Caller; w: Waiting } | null => {
    const c = need(req, reply, { user: true });
    if (!c) return null;
    const body = parse(z.object({ scan: z.string().max(100) }), req.body, reply);
    if (!body) return null;
    const { id } = req.params as { id: string };
    const w = get(id);
    if (!w || w.state !== "waiting" || !same(body.scan, w.scan)) {
      const over = w && same(body.scan, w.scan) ? (w.state === "denied" ? "denied" : w.state === "expired" ? "expired" : "used") : null;
      const before = done.get(id);
      reply.code(404).send({ error: GONE[over ?? (before && same(body.scan, before.scan) ? before.why : "wrong")] });
      return null;
    }
    return { c, w };
  };

  app.post("/api/auth/device/:id/look", async (req, reply) => {
    const s = scanned(req, reply);
    if (!s) return;
    return { device: s.w.device, address: s.w.address, code: s.w.code, reset: s.w.reset, expiresAt: new Date(s.w.expiresAt).toISOString() };
  });

  app.post("/api/auth/device/:id/approve", async (req, reply) => {
    const s = scanned(req, reply);
    if (!s) return;
    const reset = s.w.reset && (req.body as { signIn?: unknown }).signIn !== true;
    if (reset && !hub.proof.byPasskey(req)) return reply.code(403).send({ error: NEEDS_PASSKEY, needsProof: true });
    s.w.state = "approved";
    s.w.by = { userId: s.c.actor.id, workspaceId: s.c.workspaceId, at: Date.now(), reset };
    return { ok: true };
  });

  app.post("/api/auth/device/:id/deny", async (req, reply) => {
    const s = scanned(req, reply);
    if (!s) return;
    s.w.state = "denied";
    return { ok: true };
  });
}
