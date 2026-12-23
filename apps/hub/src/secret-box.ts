import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Encryption at rest for the secrets the hub keeps (password-manager tokens, connected-app
 * sign-ins, the Storage mod's passwords): AES-256-GCM with a key made once and kept beside the
 * database (`storage.key`, mode 0600), readable only by the hub. Sealed values look like `v1:…`;
 * anything else is an old plain-text value, still read, and sealed by `migrate` at startup.
 *
 * Before `configure` (tests that build pieces without a data folder) `seal`/`unseal` use a random
 * key kept only in memory (never written), so anything sealed there still isn't readable text;
 * `pack` alone stays plain JSON in that state.
 */
export class SecretBox {
  private dataDir = "";
  private key: Buffer | null = null;
  /** made on first use when there's no data folder; never written anywhere */
  private ephemeral: Buffer | null = null;

  configure(dataDir: string) {
    this.dataDir = dataDir;
    this.key = null;
  }

  get ready() {
    return !!this.dataDir;
  }

  private secretKey(): Buffer {
    if (this.key) return this.key;
    if (!this.dataDir) return (this.ephemeral ??= crypto.randomBytes(32));
    const file = path.join(this.dataDir, "storage.key");
    if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString("base64"), { mode: 0o600, flag: "wx" });
    try {
      fs.chmodSync(file, 0o600);
    } catch {}
    this.key = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64");
    return this.key;
  }

  static isSealed(v: string | null | undefined): v is string {
    return !!v?.startsWith("v1:");
  }

  seal(value: unknown): string {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", this.secretKey(), iv);
    const body = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
    return `v1:${Buffer.concat([iv, c.getAuthTag(), body]).toString("base64")}`;
  }

  unseal<T>(sealed: string | null): T | null {
    if (!SecretBox.isSealed(sealed)) return null;
    const raw = Buffer.from(sealed.slice(3), "base64");
    const d = crypto.createDecipheriv("aes-256-gcm", this.secretKey(), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8")) as T;
  }

  /** A JSON document to store: sealed when this box is configured, else plain JSON. */
  pack(value: unknown): string {
    return this.ready ? this.seal(value) : JSON.stringify(value);
  }

  /** What `pack` stored, or an old plain-JSON value. Null when it can't be read (bad JSON, wrong key). */
  open<T>(stored: string | null | undefined): T | null {
    if (!stored) return null;
    try {
      return SecretBox.isSealed(stored) ? this.unseal<T>(stored) : (JSON.parse(stored) as T);
    } catch {
      return null;
    }
  }

  /** The value to write back for a stored one that is still plain text; null when there is nothing to do. */
  sealPlain(stored: string | null | undefined): string | null {
    if (!this.ready || !stored || SecretBox.isSealed(stored)) return null;
    try {
      return this.seal(JSON.parse(stored));
    } catch {
      return null;
    }
  }
}
