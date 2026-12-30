import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Caller } from "./api.ts";
import { deviceLabel } from "./api-settings.ts";
import { hashPassword, issueSignIn, lastWorkspace, sha } from "./auth.ts";
import type { Hub } from "./hub.ts";
import { forgetPasskeys } from "./passkeys.ts";
import { localReset, spendLocalReset } from "./password-reset-local.ts";

/**
 * A forgotten password. Nothing on the sign-in page can change one: it takes a code, and a code only
 * comes from someone who proved something else.
 *
 *   - at the computer Bubble AI runs on: the desktop app (after Touch ID or its own question) or
 *     `bubble-ai reset-password` leaves one in <data>/password-reset. Whoever can write there owns this
 *     Bubble AI, so it's for its owners.
 *   - yourself: a passkey, used just now (proof.ts), on a phone or on this screen (device-signin.ts, /reset/mine).
 *   - an owner, for someone they invited: a link to send them.
 *
 *   POST /api/auth/reset/look     { code } → { people }                    whose password it can change
 *   POST /api/auth/reset          { code, password, userId? } → { token }
 *   POST /api/auth/reset/mine     → { code }
 *   POST /api/members/:id/reset-link → { code, expiresAt }
 *
 * Only a code's hash is kept, it works once, and using it ends every other way in from before.
 */

export const OWN_RESET_MS = 10 * 60_000;
export const LINK_RESET_MS = 60 * 60_000;

const GONE = "This code has run out or was already used. Get a new one.";

/** A code for one person. Asking again replaces the last one. */
export function createReset(hub: Hub, userId: string, ms: number, by: { userId: string; workspaceId: string } | null = null): { code: string; expiresAt: string } {
  const { db } = hub.store;
  const code = crypto.randomBytes(24).toString("base64url");
  const expiresAt = new Date(Date.now() + ms).toISOString();
  db.prepare("DELETE FROM password_resets WHERE user_id = ? OR expires_at <= ?").run(userId, new Date().toISOString());
  db.prepare("INSERT INTO password_resets (hash, user_id, workspace_id, created_by, expires_at) VALUES (?, ?, ?, ?, ?)").run(sha(code), userId, by?.workspaceId ?? null, by?.userId ?? null, expiresAt);
  return { code, expiresAt };
}

/** The codes for someone, and the links they made for others. */
export function dropResets(hub: Hub, userId: string) {
  hub.store.db.prepare("DELETE FROM password_resets WHERE user_id = ? OR created_by = ?").run(userId, userId);
}

/**
 * A new password without the old one is a clean start: no way in from before is left. Not their sign-ins or
 * passkeys, not another code, an invite or a link they made, and not a yes on a phone that a new screen
 * hasn't collected yet.
 */
export function setNewPassword(hub: Hub, userId: string, password: string) {
  const { store } = hub;
  store.updateUser(userId, { passwordHash: hashPassword(password) });
  store.db.prepare("DELETE FROM tokens WHERE kind = 'session' AND subject_id = ?").run(userId);
  dropResets(hub, userId);
  // whoever had their sign-in may have made these
  store.db.prepare("UPDATE invites SET revoked = 1 WHERE created_by = ? AND used_by IS NULL").run(userId);
  forgetPasskeys(store.db, userId);
  hub.signInsEndedAt.set(userId, Date.now());
  hub.proof.itsThem(userId);
  hub.disconnectRevokedSessions(userId);
}

/** Why this owner can't give that person a new password (null: they can). */
export function whyNotReset(hub: Hub, by: { userId: string; workspaceId: string }, userId: string): string | null {
  const { store } = hub;
  if (store.role(by.workspaceId, by.userId) !== "owner") return "Only an owner can do that.";
  if (!store.role(by.workspaceId, userId)) return "They aren't in this organization.";
  // their own needs the old password or a passkey: a stolen sign-in mustn't be able to lock its owner out
  if (userId === by.userId) return "Change your own password in Settings.";
  // accounts are hub-wide: someone who's also in another organization is only the hub owner's to reset
  const first = store.firstWorkspace();
  const hubOwner = !!first && store.role(first.id, by.userId) === "owner";
  const elsewhere = store.db.prepare("SELECT 1 FROM memberships WHERE user_id = ? AND workspace_id != ? LIMIT 1").get(userId, by.workspaceId);
  return elsewhere && !hubOwner ? "They're also in another organization, so only the hub's owner can reset their password." : null;
}

/** Someone who owns an organization: a new password for them takes more than an owner's sign-in. */
export const ownsOne = (hub: Hub, userId: string) => !!hub.store.db.prepare("SELECT 1 FROM memberships WHERE user_id = ? AND role = 'owner' LIMIT 1").get(userId);

export const NEEDS_PASSKEY = "Use your passkey first, or the computer Bubble runs on.";

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { user?: boolean; owner?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
  dataDir?: string;
}

export function registerPasswordResetApi(app: FastifyInstance, hub: Hub, { need, parse, dataDir }: Helpers) {
  const { store } = hub;
  const db = store.db;

  /** Whose password a code can change, or null when it's no good. */
  function people(code: string): { local: boolean; ids: string[] } | null {
    const row = db.prepare("SELECT user_id, workspace_id, created_by, expires_at FROM password_resets WHERE hash = ?").get(sha(code)) as
      | { user_id: string; workspace_id: string | null; created_by: string | null; expires_at: string }
      | undefined;
    if (row) {
      // an owner's link stands only while they could still make it
      const off = row.expires_at <= new Date().toISOString() || (row.created_by !== null && whyNotReset(hub, { userId: row.created_by, workspaceId: row.workspace_id ?? "" }, row.user_id) !== null);
      return off ? null : { local: false, ids: [row.user_id] };
    }
    const first = store.firstWorkspace();
    if (!dataDir || !first || !localReset(dataDir, code)) return null;
    return { local: true, ids: store.members(first.id).filter((m) => m.role === "owner").map((m) => m.id) };
  }

  /**
   * The same, for whoever is asking. No limit on wrong ones: a code is 59 random bits or more and lasts an hour
   * at most, so guessing is hopeless, while behind a proxy a limit would let any stranger stop everyone else.
   */
  function asked(reply: FastifyReply, code: string) {
    const found = people(code);
    if (found?.ids.length) return found;
    reply.code(404).send({ error: GONE });
    return null;
  }

  const CODE = z.string().trim().min(8).max(200);

  app.post("/api/auth/reset/look", async (req, reply) => {
    const body = parse(z.object({ code: CODE }), req.body, reply);
    if (!body) return;
    const found = asked(reply, body.code);
    if (!found) return;
    return { people: found.ids.flatMap((id) => store.user(id) ?? []).map((u) => ({ id: u.id, name: u.name, email: u.email })) };
  });

  app.post("/api/auth/reset", async (req, reply) => {
    const body = parse(z.object({ code: CODE, password: z.string().min(8).max(200), userId: z.string().max(100).optional() }), req.body, reply);
    if (!body) return;
    const found = asked(reply, body.code);
    if (!found) return;
    const userId = body.userId ?? (found.ids.length === 1 ? found.ids[0] : undefined);
    if (!userId || !found.ids.includes(userId)) return reply.code(400).send({ error: "Choose whose password to change." });
    const ws = lastWorkspace(db, userId);
    if (!ws) return reply.code(403).send({ error: "They aren't in this Bubble AI any more." });
    if (found.local) spendLocalReset(dataDir!);
    setNewPassword(hub, userId, body.password);
    return { token: issueSignIn(db, userId, ws, deviceLabel(req.headers["user-agent"])) };
  });

  /** Signed in, but the old password is forgotten: a passkey used just now stands in for it. */
  app.post("/api/auth/reset/mine", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    if (!hub.proof.byPasskey(req)) return reply.code(403).send({ error: NEEDS_PASSKEY, needsProof: true });
    return createReset(hub, c.actor.id, OWN_RESET_MS);
  });

  /** Someone an owner invited is locked out: a link to send them. Their sign-ins end when they use it. */
  app.post("/api/members/:id/reset-link", async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    const { id } = req.params as { id: string };
    const by = { userId: c.actor.id, workspaceId: c.workspaceId };
    const no = whyNotReset(hub, by, id);
    if (no) return reply.code(403).send({ error: no });
    if (ownsOne(hub, id) && !hub.proof.forOwners(req, reply, c.actor.id)) return;
    return createReset(hub, id, LINK_RESET_MS, by);
  });
}
