import type { FastifyReply, FastifyRequest } from "fastify";
import { bearer, sha, verifyPassword } from "./auth.ts";
import type { Store } from "./store.ts";

/**
 * Proof that it's the person, not only their sign-in. A sign-in can be stolen or borrowed, so what would
 * outlive it, lock its owner out or reach further (a new password, another owner, a command on a computer)
 * takes their password again, or a passkey used just now. How long ago they signed in doesn't count here: a thief may be quick.
 */

/** Tells the web app to ask. As text: the iPhone app reads a refusal only when everything in it is. */
const WANTED = { needsPassword: "true" };

export const PASSKEY_PROOF_MS = 2 * 60_000;
const TRIES = 10;
const TRIES_WINDOW_MS = 15 * 60_000;

export class Proof {
  private wrong = new Map<string, number[]>();
  constructor(private store: Store) {}

  /** Remember that this sign-in was made with a passkey. Adding one took the password, so it's as good. */
  passkeyUsed(token: string, userId: string) {
    this.store.db.prepare("UPDATE tokens SET passkey_at = ? WHERE hash = ?").run(new Date().toISOString(), sha(token));
    this.itsThem(userId);
  }

  /**
   * They got in without a sign-in to begin with (password, passkey, reset): wrong passwords from someone who
   * only had their sign-in don't make them wait. Nothing a sign-in alone can do may lead here, or it would
   * give a thief endless guesses.
   */
  itsThem(userId: string) {
    this.wrong.delete(userId);
  }

  /** This very sign-in was made with a passkey in the last moments. */
  byPasskey(req: FastifyRequest): boolean {
    const row = this.store.db.prepare("SELECT passkey_at FROM tokens WHERE hash = ? AND kind = 'session'").get(sha(bearer(req.headers.authorization) ?? "")) as { passkey_at: string | null } | undefined;
    return !!row?.passkey_at && Date.now() - Date.parse(row.passkey_at) <= PASSKEY_PROOF_MS;
  }

  /** Is this their password? Answers the request itself when it isn't, with `ask` for when none was given. */
  byPassword(reply: FastifyReply, userId: string, password: string | undefined, ask: string): boolean {
    const recent = (this.wrong.get(userId) ?? []).filter((t) => Date.now() - t < TRIES_WINDOW_MS);
    if (recent.length >= TRIES) return void reply.code(429).send({ error: "too many attempts, try again in a few minutes" }), false;
    if (!password) return void reply.code(403).send({ error: ask, ...WANTED }), false;
    const hash = this.store.passwordHash(userId);
    if (!hash || !verifyPassword(password, hash)) {
      this.wrong.set(userId, [...recent, Date.now()]);
      return void reply.code(403).send({ error: "That password isn't right.", ...WANTED }), false;
    }
    this.wrong.delete(userId);
    return true;
  }

  /** Before anything that makes an owner, unmakes or removes one, or gives one a new password or email. */
  forOwners(req: FastifyRequest, reply: FastifyReply, userId: string): boolean {
    return this.given(req, reply, userId, "Anything about owners needs your password. Do this in Bubble AI on a computer.");
  }

  /**
   * Before a command somebody typed runs on a computer, as an app. On a cloud server nobody sits there to
   * say yes, and its device can use the server's Docker: a stolen sign-in would have the whole server.
   */
  forCommand(req: FastifyRequest, reply: FastifyReply, userId: string): boolean {
    return this.given(req, reply, userId, "An app that runs a command needs your password. Do this in Bubble AI on a computer.");
  }

  /** `ownPassword` sent along, or a passkey. Apps that can't ask for the password show the words. */
  private given(req: FastifyRequest, reply: FastifyReply, userId: string, words: string): boolean {
    const own = (req.body as { ownPassword?: unknown } | null)?.ownPassword;
    return this.byPasskey(req) || this.byPassword(reply, userId, typeof own === "string" ? own.slice(0, 1000) : undefined, words);
  }
}
