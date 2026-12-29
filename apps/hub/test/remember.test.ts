import { expect, it } from "vitest";
import { ChangedMeanwhile, parseNote, type Vault } from "@bubble-ai/vault";
import { Profiles } from "../src/profile.ts";

/** Memories by names that a Mac keeps as one file and Linux as two, on a stand-in for the vault that has them apart. */
const folder = "people/usr_1/details";
const setup = (names: string[]) => {
  const files = new Map(names.map((n) => [`${folder}/${n}.md`, `---\nkind: detail\ntitle: ${n}\n---\nLives at ${n}\n`]));
  let saves = 0;
  const vault = {
    list: (allow: (p: string) => boolean) => [...files.keys()].filter(allow).map((path) => ({ path, title: path, tags: [], links: [], updatedAt: 0 })),
    read: async (path: string) => ({ ...parseNote(path, files.get(path)!), path, content: files.get(path)!, updatedAt: 0 }),
    write: async (path: string, content: string, _by: unknown, _message: string, opts: { was?: { content: string } | null }) => {
      if (++saves > 5) throw new Error("tried again and again");
      if (opts.was !== undefined && files.get(path) !== opts.was?.content) throw new ChangedMeanwhile(path);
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
