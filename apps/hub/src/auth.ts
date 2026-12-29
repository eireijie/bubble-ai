import crypto from "node:crypto";
import type { Db } from "./db.ts";

export type TokenKind = "session" | "agent" | "node";

export interface Principal {
  kind: TokenKind;
  subjectId: string; // user id, agent id, or node id
  workspaceId: string;
  /** the person who made an agent's connection token: an agent connected that way works for them */
  createdBy: string | null;
}

export function id(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(9).toString("base64url")}`;
}

export function now(): string {
  return new Date().toISOString();
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, 32);
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [algo, saltB64, keyB64] = stored.split("$");
  if (algo !== "scrypt") return false;
  const key = Buffer.from(keyB64, "base64");
  const test = crypto.scryptSync(password, Buffer.from(saltB64, "base64"), key.length);
  return crypto.timingSafeEqual(key, test);
}

export const sha = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

/** Issue a bearer token. Only the hash is stored; the plaintext is shown once. */
export function issueToken(db: Db, kind: TokenKind, subjectId: string, workspaceId: string, label = "", createdBy: string | null = null, expiresAt: string | null = null): string {
  const token = `wr_${kind}_${crypto.randomBytes(24).toString("base64url")}`;
  db.prepare("INSERT INTO tokens (hash, kind, subject_id, workspace_id, label, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(sha(token), kind, subjectId, workspaceId, label, createdBy, now(), expiresAt);
  return token;
}

/**
 * A sign-in someone just proved with a password, a passkey or their own invite. It remembers when, so
 * something sensitive soon after needs no second proof. Sign-ins made from another one (a paired phone,
 * switching organization) don't count: whoever holds a stolen one could make those too.
 */
export function issueSignIn(db: Db, userId: string, workspaceId: string, label = ""): string {
  const token = issueToken(db, "session", userId, workspaceId, label);
  db.prepare("UPDATE tokens SET proved_at = ? WHERE hash = ?").run(now(), sha(token));
  return token;
}

/** When the person behind this sign-in last proved it was them; null when it was made from another sign-in. */
export function provedAt(db: Db, token: string | undefined): number | null {
  if (!token) return null;
  const row = db.prepare("SELECT proved_at FROM tokens WHERE hash = ? AND kind = 'session'").get(sha(token)) as { proved_at: string | null } | undefined;
  return row?.proved_at ? Date.parse(row.proved_at) : null;
}

/** The organization someone lands in when they sign in: the one they used last, else the first they joined. */
export function lastWorkspace(db: Db, userId: string): string | null {
  const row = (db
    .prepare(
      `SELECT t.workspace_id FROM tokens t JOIN memberships m ON m.workspace_id = t.workspace_id AND m.user_id = t.subject_id
       WHERE t.kind = 'session' AND t.subject_id = ? ORDER BY COALESCE(t.last_used, t.created_at) DESC LIMIT 1`,
    )
    .get(userId) ??
    db.prepare("SELECT m.workspace_id FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ? ORDER BY w.created_at LIMIT 1").get(userId)) as { workspace_id: string } | undefined;
  return row?.workspace_id ?? null;
}

export function resolveToken(db: Db, token: string | undefined): Principal | null {
  if (!token) return null;
  const row = db.prepare("SELECT kind, subject_id, workspace_id, created_by, expires_at FROM tokens WHERE hash = ?").get(sha(token)) as
    | { kind: TokenKind; subject_id: string; workspace_id: string; created_by: string | null; expires_at: string | null }
    | undefined;
  if (!row) return null;
  if (row.expires_at && row.expires_at <= now()) {
    db.prepare("DELETE FROM tokens WHERE hash = ?").run(sha(token));
    return null;
  }
  db.prepare("UPDATE tokens SET last_used = ? WHERE hash = ?").run(now(), sha(token));
  return { kind: row.kind, subjectId: row.subject_id, workspaceId: row.workspace_id, createdBy: row.created_by };
}

export function revokeToken(db: Db, token: string) {
  db.prepare("DELETE FROM tokens WHERE hash = ?").run(sha(token));
}

export function revokeSubjectTokens(db: Db, kind: TokenKind, subjectId: string) {
  db.prepare("DELETE FROM tokens WHERE kind = ? AND subject_id = ?").run(kind, subjectId);
}

/** The keys a computer got for its agents, with the code it had until now. With a new code it asks for new ones by itself. */
export function revokeHarnessTokens(db: Db, nodeId: string) {
  db.prepare("DELETE FROM tokens WHERE kind = 'agent' AND label = ?").run(`harness:${nodeId}`);
}

/**
 * A computer's key for an agent lasts as long as that agent works there (it lives there, or a chat of its moved there) and
 * the computer has its code. One the agent is still answering with there (`busy`) goes after that: returns whether there are any.
 */
export function sweepHarnessTokens(db: Db, workspaceId: string, busy: (agentId: string, nodeId: string) => boolean): boolean {
  const stray = db
    .prepare(
      `SELECT hash, subject_id AS agent, substr(label, 9) AS node, substr(label, 9) IN (SELECT subject_id FROM tokens WHERE kind = 'node') AS coded
       FROM tokens WHERE kind = 'agent' AND workspace_id = ? AND label LIKE 'harness:%' AND NOT (
         coded AND (subject_id, substr(label, 9)) IN (SELECT id, node_id FROM agents WHERE node_id IS NOT NULL UNION SELECT agent_id, node_id FROM chat_placements))`,
    )
    .all(workspaceId) as { hash: string; agent: string; node: string; coded: 0 | 1 }[];
  const over = stray.filter((k) => !k.coded || !busy(k.agent, k.node));
  for (const k of over) db.prepare("DELETE FROM tokens WHERE hash = ?").run(k.hash);
  return over.length < stray.length;
}

export function bearer(header: string | undefined): string | undefined {
  const m = header?.match(/^Bearer\s+(\S+)$/i);
  return m?.[1];
}

/** Check a stored session hash without extending its activity. */
export function sessionActive(db: Db, hash: string, userId: string, workspaceId: string): boolean {
  return !!db.prepare("SELECT 1 FROM tokens WHERE hash = ? AND kind = 'session' AND subject_id = ? AND workspace_id = ? AND (expires_at IS NULL OR expires_at > ?)").get(hash, userId, workspaceId, now());
}
