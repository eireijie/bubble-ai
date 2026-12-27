import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Vault } from "../src/index.ts";

const me = { name: "Tester", email: "t@example.com" };
let base: string;
let dir: string;
let outside: string;
let vault: Vault;

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-vault-safety-"));
  dir = path.join(base, "vault");
  outside = path.join(base, "outside");
  await fs.mkdir(outside);
  vault = new Vault(dir, new Database(":memory:"));
  await vault.init();
});
afterEach(() => fs.rm(base, { recursive: true, force: true }));

const refused = (p: Promise<unknown> | (() => unknown)) =>
  expect(typeof p === "function" ? Promise.resolve().then(p) : p).rejects.toThrow();

describe("lexical path safety", () => {
  it("refuses traversal", () => {
    expect(() => vault.resolve("../x")).toThrow("invalid path");
    expect(() => vault.resolve("a/../../x")).toThrow("invalid path");
    expect(() => vault.resolve("..\\x")).toThrow("invalid path");
  });

  it("keeps an absolute-looking path inside the root", () => {
    const abs = vault.resolve("/etc/passwd");
    expect(path.relative(dir, abs).startsWith("..")).toBe(false);
  });

  it("refuses NUL and control characters", () => {
    expect(() => vault.resolve("a\u0000.md")).toThrow("invalid path");
    expect(() => vault.resolve("a\n.md")).toThrow("invalid path");
    expect(() => vault.resolve("a\u007f.md")).toThrow("invalid path");
  });
});

describe.skipIf(process.platform === "win32")("symlinks", () => {
  it("refuses a linked file that points outside", async () => {
    const secret = path.join(outside, "secret.md");
    await fs.writeFile(secret, "secret");
    await fs.symlink(secret, path.join(dir, "shared", "leak.md"));
    await refused(vault.read("shared/leak.md"));
    await refused(vault.write("shared/leak.md", "overwritten", me));
    expect(await fs.readFile(secret, "utf8")).toBe("secret");
    await refused(vault.remove("shared/leak.md", me));
    expect(await fs.readFile(secret, "utf8")).toBe("secret");
  });

  it("refuses a dangling link", async () => {
    await fs.symlink(path.join(outside, "nope.md"), path.join(dir, "shared", "dangle.md"));
    await refused(vault.write("shared/dangle.md", "x", me));
    await expect(fs.stat(path.join(outside, "nope.md"))).rejects.toThrow();
  });

  it("refuses a linked folder that points outside", async () => {
    await fs.writeFile(path.join(outside, "x.md"), "secret");
    await fs.symlink(outside, path.join(dir, "link"));
    await refused(vault.read("link/x.md"));
    await refused(vault.write("link/x.md", "changed", me));
    await refused(vault.write("link/new/y.md", "new", me));
    expect(await fs.readFile(path.join(outside, "x.md"), "utf8")).toBe("secret");
    expect(await fs.readdir(outside)).toEqual(["x.md"]);
  });

  it("refuses moving to or from a path through an outside link", async () => {
    await fs.symlink(outside, path.join(dir, "link"));
    await vault.write("shared/a.md", "hi", me);
    await refused(vault.move("shared/a.md", "link/a.md", me));
    await refused(vault.move("link/a.md", "shared/b.md", me));
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("allows a link to another note inside the vault", async () => {
    await vault.write("shared/real.md", "inside", me);
    await fs.symlink(path.join(dir, "shared", "real.md"), path.join(dir, "shared", "alias.md"));
    expect((await vault.read("shared/alias.md")).content).toBe("inside");
  });

  it("never indexes notes that live through an outside link", async () => {
    await fs.writeFile(path.join(outside, "x.md"), "# Secret\n");
    await fs.symlink(outside, path.join(dir, "linkdir"));
    await fs.symlink(path.join(outside, "x.md"), path.join(dir, "shared", "leak.md"));
    await vault.reindex();
    expect(vault.list().map((n) => n.path).filter((p) => p.includes("leak") || p.startsWith("linkdir"))).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("modes", () => {
  it("creates files 0600 and folders 0700", async () => {
    await vault.write("fresh/deep/n.md", "hi", me);
    expect((await fs.stat(path.join(dir, "fresh", "deep", "n.md"))).mode & 0o777).toBe(0o600);
    expect((await fs.stat(path.join(dir, "fresh", "deep"))).mode & 0o777).toBe(0o700);
    expect((await fs.stat(dir)).mode & 0o777).toBe(0o700);
  });
});
