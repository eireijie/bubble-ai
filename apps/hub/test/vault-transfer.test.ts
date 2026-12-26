import { describe, expect, it } from "vitest";
import { decryptBackup, encryptBackup, type BackupPayload } from "../src/vault-transfer.ts";

const SMALL = { N: 2 ** 14 };
const PLANT = "PLANTED-pw-77c1e9";
const payload: BackupPayload = {
  items: [
    { type: "login", name: "Bank", site: "bank.example.com", url: "https://bank.example.com/in", username: "me", password: PLANT, totp: "JBSWY3DPEHPK3PXP", notes: "codes 1 2 3", tags: ["money"] },
    { type: "credential", name: "API", hosts: ["api.example.com"], values: { API_KEY: "k-123" } },
    { type: "note", name: "Wifi", body: "hunter2 ünï 😀" },
  ],
};
const PASS = "correct horse battery";
const MSG_WRONG = "Wrong passphrase, or the file was changed.";
const MSG_NOT = "That file isn't a Bubble vault backup.";

const b64flip = (s: string) => {
  const b = Buffer.from(s, "base64");
  b[0] = b[0]! ^ 1;
  return b.toString("base64");
};

describe("vault backup", () => {
  it("round-trips every item type, as text or object", async () => {
    const env = await encryptBackup(payload, PASS, SMALL);
    expect(env).toMatchObject({ format: "bubble-vault", version: 1, count: 3, kdf: { name: "scrypt", N: 2 ** 14, r: 8, p: 1 }, cipher: { name: "aes-256-gcm" } });
    expect(await decryptBackup(JSON.stringify(env), PASS)).toEqual(payload);
    expect(await decryptBackup(env, PASS)).toEqual(payload);
  });
  it("never shows a password in the file", async () => {
    const env = await encryptBackup(payload, PASS, SMALL);
    const text = JSON.stringify(env);
    expect(text).not.toContain(PLANT);
    expect(Buffer.from(env.data, "base64").toString("latin1")).not.toContain(PLANT);
    expect(text).not.toContain("hunter2");
  });
  it("uses a fresh salt and iv each time", async () => {
    const a = await encryptBackup(payload, PASS, SMALL);
    const b = await encryptBackup(payload, PASS, SMALL);
    expect(a.kdf.salt).not.toBe(b.kdf.salt);
    expect(a.cipher.iv).not.toBe(b.cipher.iv);
  });
  it("rejects a wrong passphrase", async () => {
    const env = await encryptBackup(payload, PASS, SMALL);
    await expect(decryptBackup(env, "something else entirely")).rejects.toMatchObject({ message: MSG_WRONG, status: 400 });
  });
  it("rejects a flipped byte in data, tag or iv", async () => {
    const env = await encryptBackup(payload, PASS, SMALL);
    await expect(decryptBackup({ ...env, data: b64flip(env.data) }, PASS)).rejects.toThrow(MSG_WRONG);
    await expect(decryptBackup({ ...env, tag: b64flip(env.tag) }, PASS)).rejects.toThrow(MSG_WRONG);
    await expect(decryptBackup({ ...env, cipher: { ...env.cipher, iv: b64flip(env.cipher.iv) } }, PASS)).rejects.toThrow(MSG_WRONG);
  });
  it("rejects header edits", async () => {
    const env = await encryptBackup(payload, PASS, SMALL);
    await expect(decryptBackup({ ...env, kdf: { ...env.kdf, N: 2 ** 15 } }, PASS)).rejects.toThrow(MSG_WRONG);
    await expect(decryptBackup({ ...env, kdf: { ...env.kdf, salt: b64flip(env.kdf.salt) } }, PASS)).rejects.toThrow(MSG_WRONG);
    await expect(decryptBackup({ ...env, kdf: { ...env.kdf, r: 9 } }, PASS)).rejects.toThrow(MSG_WRONG);
    await expect(decryptBackup({ ...env, kdf: { ...env.kdf, extra: 1 } }, PASS)).rejects.toThrow(MSG_WRONG);
    await expect(decryptBackup({ ...env, version: 2 }, PASS)).rejects.toThrow("This backup was made by a newer version of Bubble.");
    await expect(decryptBackup({ ...env, format: "other" }, PASS)).rejects.toThrow(MSG_NOT);
  });
  it("rejects anything that isn't a backup", async () => {
    const env = await encryptBackup(payload, PASS, SMALL);
    for (const bad of ["not json", "[]", "null", "{}", '{"format":"bubble-vault"}', JSON.stringify({ ...env, data: undefined }), JSON.stringify({ ...env, tag: "AAAA" }), JSON.stringify({ ...env, kdf: "x" }), JSON.stringify({ ...env, cipher: { name: "aes-256-gcm", iv: "AAAA" } }), JSON.stringify({ ...env, version: "1" })]) {
      await expect(decryptBackup(bad, PASS)).rejects.toMatchObject({ message: MSG_NOT, status: 400 });
    }
  });
  it("refuses dangerous KDF costs fast, without running scrypt", async () => {
    const env = await encryptBackup(payload, PASS, SMALL);
    const t = Date.now();
    for (const kdf of [{ N: 2 ** 25 }, { N: 2 ** 13 }, { N: 3 * 2 ** 14 }, { r: 1000 }, { r: 0 }, { p: 100 }, { p: 0 }]) {
      await expect(decryptBackup({ ...env, kdf: { ...env.kdf, ...kdf } }, PASS)).rejects.toThrow(MSG_NOT);
    }
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
