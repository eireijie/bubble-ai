import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Vault } from "../src/index.ts";

const me = { name: "Tester", email: "t@example.com" };
let dir: string;
let vault: Vault;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-refs-"));
  vault = new Vault(dir, new Database(":memory:"));
  await vault.init();
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

describe("vault:// refs in notes", () => {
  it("indexes refs written in a note, once each, and finds the notes that hold one", async () => {
    await vault.write("shared/a.md", "# A\nSee vault://password/pw1 and [f](vault://file/f1) and <vault://note/shared/b.md>.\nAgain vault://password/pw1, and vault://file/f1.\n", me);
    await vault.write("shared/b.md", "# B\nOnly vault://password/pw1 here\n", me);
    expect(vault.refsFrom("shared/a.md").sort()).toEqual(["vault://file/f1", "vault://note/shared/b.md", "vault://password/pw1"]);
    expect(vault.referencing("vault://password/pw1")).toEqual(["shared/a.md", "shared/b.md"]);
    expect(vault.referencing("vault://file/f1")).toEqual(["shared/a.md"]);
    expect(vault.referencing("vault://file/none")).toEqual([]);
    expect(vault.referencing("vault://password/pw1", (p) => p !== "shared/b.md")).toEqual(["shared/a.md"]);
  });

  it("indexes [[vault://…|label]] as a ref, never as a link to a note", async () => {
    await vault.write("shared/a.md", "# A\n[[vault://password/pw1|Bank]] and [[Real note]]\n", me);
    expect(vault.refsFrom("shared/a.md")).toEqual(["vault://password/pw1"]);
    expect((await vault.read("shared/a.md")).links).toEqual(["real note"]);
    expect(vault.graph().nodes.some((n) => n.title.includes("vault:") || n.id.includes("vault:"))).toBe(false);
  });

  it("replaces refs when a note is overwritten", async () => {
    await vault.write("shared/a.md", "# A\nvault://file/old\n", me);
    await vault.write("shared/a.md", "# A\nvault://file/new\n", me);
    expect(vault.refsFrom("shared/a.md")).toEqual(["vault://file/new"]);
    expect(vault.referencing("vault://file/old")).toEqual([]);
  });

  it("follows a note when it moves", async () => {
    await vault.write("shared/a.md", "# A\nvault://file/f1\n", me);
    await vault.move("shared/a.md", "shared/deep/c.md", me);
    expect(vault.refsFrom("shared/a.md")).toEqual([]);
    expect(vault.refsFrom("shared/deep/c.md")).toEqual(["vault://file/f1"]);
    expect(vault.referencing("vault://file/f1")).toEqual(["shared/deep/c.md"]);
  });

  it("forgets refs when a note is removed, and rebuilds them on a reindex", async () => {
    await vault.write("shared/a.md", "# A\nvault://file/f1\n", me);
    await vault.write("shared/b.md", "# B\nvault://file/f1.\n", me);
    // trailing sentence punctuation isn't part of the address
    expect(vault.refsFrom("shared/b.md")).toEqual(["vault://file/f1"]);
    await vault.remove("shared/a.md", me);
    expect(vault.referencing("vault://file/f1")).toEqual(["shared/b.md"]);
    await vault.reindex();
    expect(vault.referencing("vault://file/f1")).toEqual(["shared/b.md"]);
  });
});
