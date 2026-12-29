import type { FastifyReply, FastifyRequest } from "fastify";
import { verifyPassword } from "./auth.ts";
import type { Store } from "./store.ts";

/**
 * Proof that it's the person, not only their sign-in. A sign-in can be stolen or borrowed, so what would
 * outlive it or lock its owner out (a new password, another owner) takes their password again. How long
 * ago they signed in doesn't count here: a thief may be quick.
 */

/** Tells the web app to ask. As text: the iPhone app reads a refusal only when everything in it is. */
const WANTED = { needsPassword: "true" };

const TRIES = 10;
const TRIES_WINDOW_MS = 15 * 60_000;

export class Proof {
  private wrong = new Map<string, number[]>();
  constructor(private store: Store) {}

  /**
   * They got in without a sign-in to begin with (their password): wrong passwords from someone who only
   * had their sign-in don't make them wait. Nothing a sign-in alone can do may lead here, or it would
   * give a thief endless guesses.
   */
  itsThem(userId: string) {
    this.wrong.delete(userId);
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

  /**
   * Before anything that makes an owner, unmakes or removes one, or gives one a new password or email: `ownPassword` sent along.
   * Apps that can't ask for it show the words.
   */
  forOwners(req: FastifyRequest, reply: FastifyReply, userId: string): boolean {
    const own = (req.body as { ownPassword?: unknown } | null)?.ownPassword;
    return this.byPassword(reply, userId, typeof own === "string" ? own.slice(0, 1000) : undefined, "Anything about owners needs your password. Do this in Bubble AI on a computer.");
  }
}
