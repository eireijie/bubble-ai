import crypto from "node:crypto";
import { VaultError } from "./vault-items.ts";

/**
 * The encrypted Vault backup: a passphrase becomes a key (scrypt), the items are sealed with AES-256-GCM,
 * and the whole header is bound in as associated data so any edit to it fails authentication.
 * Pure: no database, no files.
 */

export interface ExportItem {
  type: "login" | "credential" | "note";
  name: string;
  site?: string | null;
  url?: string | null;
  username?: string | null;
  hosts?: string[];
  tags?: string[];
  password?: string;
  totp?: string;
  values?: Record<string, string>;
  body?: string;
  notes?: string;
}

export interface BackupPayload {
  items: ExportItem[];
}

interface Kdf {
  name: "scrypt";
  N: number;
  r: number;
  p: number;
  salt: string;
}
interface Cipher {
  name: "aes-256-gcm";
  iv: string;
}
export interface BackupEnvelope {
  format: "bubble-vault";
  version: 1;
  kdf: Kdf;
  cipher: Cipher;
  data: string;
  tag: string;
  exportedAt: string;
  count: number;
}

export const DEFAULT_KDF = { N: 2 ** 17, r: 8, p: 1 };
const MAXMEM = 256 * 1024 * 1024;
const NOT_BACKUP = "That file isn't a Bubble vault backup.";
const NEWER = "This backup was made by a newer version of Bubble.";
const WRONG = "Wrong passphrase, or the file was changed.";

const aad = (e: { format: string; version: number; kdf: Kdf; cipher: Cipher }) =>
  Buffer.from(JSON.stringify({ format: e.format, version: e.version, kdf: e.kdf, cipher: e.cipher }), "utf8");

const scrypt = (pass: string, salt: Buffer, k: { N: number; r: number; p: number }) =>
  new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(pass.normalize("NFKC"), salt, 32, { N: k.N, r: k.r, p: k.p, maxmem: MAXMEM }, (err, key) => (err ? reject(err) : resolve(key)));
  });

export async function encryptBackup(payload: BackupPayload, passphrase: string, opts: { N?: number; r?: number; p?: number } = {}): Promise<BackupEnvelope> {
  const kdf: Kdf = { name: "scrypt", N: opts.N ?? DEFAULT_KDF.N, r: opts.r ?? DEFAULT_KDF.r, p: opts.p ?? DEFAULT_KDF.p, salt: crypto.randomBytes(16).toString("base64") };
  const cipher: Cipher = { name: "aes-256-gcm", iv: crypto.randomBytes(12).toString("base64") };
  const head = { format: "bubble-vault" as const, version: 1 as const, kdf, cipher };
  const key = await scrypt(passphrase, Buffer.from(kdf.salt, "base64"), kdf);
  const c = crypto.createCipheriv("aes-256-gcm", key, Buffer.from(cipher.iv, "base64"));
  c.setAAD(aad(head));
  const data = Buffer.concat([c.update(JSON.stringify(payload), "utf8"), c.final()]);
  key.fill(0);
  return { ...head, data: data.toString("base64"), tag: c.getAuthTag().toString("base64"), exportedAt: new Date().toISOString(), count: payload.items.length };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const b64 = (v: unknown, bytes?: number): Buffer | null => {
  if (typeof v !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(v)) return null;
  const b = Buffer.from(v, "base64");
  return bytes !== undefined && b.length !== bytes ? null : b;
};
const pow2 = (n: number) => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;

export async function decryptBackup(input: string | unknown, passphrase: string): Promise<BackupPayload> {
  let e: unknown = input;
  if (typeof input === "string") {
    try {
      e = JSON.parse(input);
    } catch {
      throw new VaultError(NOT_BACKUP);
    }
  }
  if (!isObj(e) || e.format !== "bubble-vault" || typeof e.version !== "number") throw new VaultError(NOT_BACKUP);
  if (e.version > 1) throw new VaultError(NEWER);
  if (e.version !== 1) throw new VaultError(NOT_BACKUP);
  const kdf = e.kdf;
  const ciph = e.cipher;
  if (!isObj(kdf) || !isObj(ciph) || kdf.name !== "scrypt" || ciph.name !== "aes-256-gcm") throw new VaultError(NOT_BACKUP);
  const { N, r, p } = kdf as { N: number; r: number; p: number };
  const salt = b64(kdf.salt, 16);
  const iv = b64(ciph.iv, 12);
  const tag = b64(e.tag, 16);
  const data = b64(e.data);
  if (!salt || !iv || !tag || !data) throw new VaultError(NOT_BACKUP);
  if (typeof N !== "number" || typeof r !== "number" || typeof p !== "number") throw new VaultError(NOT_BACKUP);
  // refuse costs that would hang the server (or weaken the key) before running anything
  if (!pow2(N) || N < 2 ** 14 || N > 2 ** 20 || !Number.isInteger(r) || r < 1 || r > 16 || !Number.isInteger(p) || p < 1 || p > 4) throw new VaultError(NOT_BACKUP);
  const head = { format: e.format, version: e.version, kdf: kdf as unknown as Kdf, cipher: ciph as unknown as Cipher };
  let key: Buffer;
  try {
    key = await scrypt(passphrase, salt, { N, r, p });
  } catch {
    throw new VaultError(NOT_BACKUP);
  }
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
    d.setAAD(aad(head));
    d.setAuthTag(tag);
    const text = Buffer.concat([d.update(data), d.final()]).toString("utf8");
    const payload = JSON.parse(text) as unknown;
    if (!isObj(payload) || !Array.isArray(payload.items)) throw new VaultError(NOT_BACKUP);
    return payload as unknown as BackupPayload;
  } catch (err) {
    if (err instanceof VaultError) throw err;
    throw new VaultError(WRONG);
  } finally {
    key.fill(0);
  }
}
