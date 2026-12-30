import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Vault, VaultError, noteVersion, parseNote } from "@bubble-ai/vault";
import { Profiles } from "../src/profile.ts";

/** Memories by names that a Mac keeps as one file and Linux as two, on a stand-in for the vault that has them apart. */
const folder = "people/usr_1/details";
const setup = (names: string[]) => {
  const files = new Map(names.map((n) => [`${folder}/${n}.md`, `---\nkind: detail\ntitle: ${n}\n---\nLives at ${n}\n`]));
  let saves = 0;
  const vault = {
    list: (allow: (p: string) => boolean) => [...files.keys()].filter(allow).map((path) => ({ path, title: path, tags: [], links: [], updatedAt: 0 })),
    read: async (path: string) => ({ ...parseNote(path, files.get(path)!), path, content: files.get(path)!, updatedAt: 0 }),
    write: async (path: string, content: string, _by: unknown, _message: string, opts: { ifVersion?: number }) => {
      if (++saves > 5) throw new Error("tried again and again");
      if (opts.ifVersion !== (files.has(path) ? noteVersion(files.get(path)!) : 0)) throw new VaultError("changed", 409, undefined, true);
      files.set(path, content);
      return { path };
    },
  };
  return { files, profiles: new Profiles(vault as unknown as Vault) };
};
const origin = { by: "@scout", source: null, channelId: null, messageId: null };
const all = { read: () => true, edit: () => true };
const replace = (p: Profiles, path: string, text: string) => p.remember("usr_1", { kind: "detail", replaces: path, text }, origin, { name: "Scout", email: "scout@agents.wisp" }, all);

it("replaces the memory by exactly that name, also with another that differs by its capitals or ß", async () => {
  for (const [one, other] of [["Hauptstrasse", "Hauptstraße"], ["Oak street", "Oak Street"]]) {
    const { files, profiles } = setup([one, other]);
    expect(await replace(profiles, `${folder}/${other}.md`, "Moved to the harbour")).toEqual({ saved: true, path: `${folder}/${other}.md` });
    expect(files.get(`${folder}/${other}.md`)).toContain("Moved to the harbour");
    expect(files.get(`${folder}/${one}.md`)).toContain(`Lives at ${one}`);
  }
});

it("finds one whose name is written with other capitals", async () => {
  const { files, profiles } = setup(["Oak Street"]);
  expect(await replace(profiles, `${folder}/oak street.md`, "Moved to the harbour")).toMatchObject({ saved: true });
  expect([...files]).toEqual([[`${folder}/Oak Street.md`, expect.stringContaining("Moved to the harbour")]]);
});

describe("in a real folder", () => {
  const by = { name: "Scout", email: "scout@agents.wisp" };
  let dir: string;
  let vault: Vault;
  let profiles: Profiles;
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-remember-"));
    vault = new Vault(dir, new Database(":memory:"));
    await vault.init();
    profiles = new Profiles(vault);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const did = (text: string) => profiles.remember("usr_1", { kind: "did", text }, origin, by, all);

  it("begins today's journal anew when it was deleted outside Bubble AI", async () => {
    const saved = (await did("Baked bread")) as { path: string };
    fs.rmSync(path.join(dir, saved.path));
    expect(await did("Fixed the bike")).toEqual(saved);
    expect((await vault.read(saved.path)).content).toContain("Fixed the bike");
  });

  it("takes another name when a note gets this one just before it's saved", async () => {
    vault.making = async (p) => {
      vault.making = () => {};
      await vault.write(p, "# Somebody else's\n", by);
    };
    expect(await profiles.remember("usr_1", { kind: "detail", title: "Shoes", text: "Size 43" }, origin, by, all)).toEqual({ saved: true, path: `${folder}/shoes-2.md` });
    expect((await vault.read(`${folder}/shoes.md`)).content).toBe("# Somebody else's\n");
  });

  it("isn't saved when it was closed just before", async () => {
    let open = true;
    vault.making = () => { open = false; };
    const can = { read: () => open, edit: () => open };
    await expect(profiles.remember("usr_1", { kind: "detail", title: "Shoes", text: "Size 43" }, origin, by, can)).rejects.toMatchObject({ status: 403 });
    open = true;
    await expect(profiles.remember("usr_1", { kind: "did", text: "Baked bread" }, origin, by, can)).rejects.toMatchObject({ status: 403 });
    expect(vault.list()).toEqual([]);
  });
});
