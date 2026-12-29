import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Vault } from "../src/index.ts";

const me = { name: "Tester", email: "t@example.com" };
let dir: string;
let vault: Vault;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-mentions-"));
  vault = new Vault(dir, new Database(":memory:"));
  await vault.init();
  await vault.write("shared/topics/cloudflare-pages.md", "# Cloudflare Pages\nWhere the site is hosted.\n", me);
});
afterEach(async () => {
  await vault.drain();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("mentions", () => {
  it("lists notes linking a note, with the lines holding the links", async () => {
    await vault.write("shared/deploy.md", "---\ntype: topic\nrelated: [[cloudflare-pages]]\n---\n# Deploy\nShip to [[Cloudflare Pages]] after review.\nNothing here.\nAgain: ![[cloudflare-pages#Setup|setup]] and `[[cloudflare-pages]]` in code.\n", me);
    await vault.write("shared/front-only.md", "---\nrelated: [[cloudflare-pages]]\n---\n# Front\nNo link in the text.\n", me);
    const { linked } = await vault.mentions("shared/topics/cloudflare-pages.md");
    expect(linked).toEqual([
      { path: "shared/deploy.md", title: "Deploy", snippets: ["Ship to [[Cloudflare Pages]] after review.", "Again: ![[cloudflare-pages#Setup|setup]] and `[[cloudflare-pages]]` in code."] },
      { path: "shared/front-only.md", title: "Front", snippets: [] },
    ]);
  });

  it("cuts a long line to about 160 characters around the link", async () => {
    const long = `${"a".repeat(300)} see [[cloudflare-pages]] then ${"b".repeat(300)}`;
    await vault.write("shared/long.md", `# Long\n${long}\n`, me);
    const [hit] = (await vault.mentions("shared/topics/cloudflare-pages.md")).linked;
    const s = hit.snippets[0];
    expect(s.startsWith("…") && s.endsWith("…")).toBe(true);
    expect(s.length).toBeLessThanOrEqual(162);
    expect(s).toContain("[[cloudflare-pages]]");
  });

  it("finds notes naming it without a link: title or file name, whole words, any case, not in code or links", async () => {
    await vault.write("shared/a.md", "# A\nWe host on cloudflare pages now.\nAlso Cloudflare-Pages again.\n", me);
    await vault.write("shared/b.md", "# B\nCLOUDFLARE PAGES is fast\n", me);
    await vault.write("shared/code.md", "# Code\n`cloudflare pages` and\n```\ncloudflare pages\n```\n", me);
    await vault.write("shared/part.md", "# Part\nmycloudflare pagesx is not it\n", me);
    await vault.write("shared/url.md", "# Url\nhttps://cloudflare-pages.example and [Cloudflare Pages](https://x.y) and #cloudflare-pages\n", me);
    await vault.write("shared/linked.md", "# Linked\nSee [[cloudflare-pages]], cloudflare pages.\n", me);
    await vault.write("shared/alias.md", "# Alias\n[[other|cloudflare pages]] only\n", me);
    const { unlinked, linked } = await vault.mentions("shared/topics/cloudflare-pages.md");
    expect(linked.map((l) => l.path)).toEqual(["shared/linked.md"]);
    expect(unlinked).toEqual([
      { path: "shared/a.md", title: "A", snippets: ["We host on cloudflare pages now.", "Also Cloudflare-Pages again."] },
      { path: "shared/b.md", title: "B", snippets: ["CLOUDFLARE PAGES is fast"] },
    ]);
  });

  it("leaves out notes the caller can't read, and names too generic to mean the note", async () => {
    await vault.write("shared/a.md", "# A\ncloudflare pages\n", me);
    await vault.write("private/b.md", "# B\n[[cloudflare-pages]] and cloudflare pages\n", me);
    const r = await vault.mentions("shared/topics/cloudflare-pages.md", (p) => !p.startsWith("private/"));
    expect(r.linked).toEqual([]);
    expect(r.unlinked.map((u) => u.path)).toEqual(["shared/a.md"]);

    await vault.write("shared/index.md", "# Index\nhello\n", me);
    await vault.write("shared/c.md", "# C\nthe index of things\n", me);
    expect((await vault.mentions("shared/index.md")).unlinked).toEqual([]);
    await expect(vault.mentions("shared/nope.md")).rejects.toMatchObject({ status: 404 });
  });

  it("caps unlinked mentions at 20 notes, most mentions first, three lines each", async () => {
    for (let i = 0; i < 25; i++) await vault.write(`shared/n${String(i).padStart(2, "0")}.md`, `# N${i}\ncloudflare pages\n`, me);
    await vault.write("shared/many.md", "# Many\ncloudflare pages 1\ncloudflare pages 2\ncloudflare pages 3\ncloudflare pages 4\n", me);
    const { unlinked } = await vault.mentions("shared/topics/cloudflare-pages.md");
    expect(unlinked).toHaveLength(20);
    expect(unlinked[0]).toEqual({ path: "shared/many.md", title: "Many", snippets: ["cloudflare pages 1", "cloudflare pages 2", "cloudflare pages 3"] });
    // 26 notes, each a git commit: slow when the whole suite runs at once
  }, 30_000);
});

describe("linkMention", () => {
  const log = () => execFileSync("git", ["log", "-1", "--format=%an|%s"], { cwd: dir, encoding: "utf8" }).trim();

  it("links the first unlinked mention, keeping the text as written", async () => {
    await vault.write("shared/a.md", "---\nnote: cloudflare pages\n---\n# A\n`cloudflare pages` then [[other|cloudflare pages]], then Cloudflare Pages here, and cloudflare pages later.\n", me);
    await vault.linkMention("shared/a.md", "shared/topics/cloudflare-pages.md", { name: "@scout", email: "scout@agents.wisp" });
    expect((await vault.read("shared/a.md")).content).toBe("---\nnote: cloudflare pages\n---\n# A\n`cloudflare pages` then [[other|cloudflare pages]], then [[Cloudflare Pages]] here, and cloudflare pages later.\n");
    expect(log()).toBe('@scout|Make "Cloudflare Pages" a link');
    expect(vault.backlinks("shared/topics/cloudflare-pages.md")).toEqual(["shared/a.md"]);
  });

  it("uses an alias when the text isn't the name, and the path when the name is taken", async () => {
    await vault.write("shared/people/maya-chen.md", "---\ntitle: Maya\n---\nMaya runs ops.\n", me);
    await vault.write("shared/a.md", "# A\nAsk maya-chen first.\n", me);
    await vault.linkMention("shared/a.md", "shared/people/maya-chen.md", me);
    expect((await vault.read("shared/a.md")).content).toBe("# A\nAsk [[maya-chen]] first.\n");

    // a title alone still links as typed
    await vault.write("shared/topics/acme.md", "# ACME Inc\nA customer.\n", me);
    await vault.write("agents/y/a.md", "# A\nCall acme inc today.\n", me);
    await vault.linkMention("agents/y/a.md", "shared/topics/acme.md", me);
    expect((await vault.read("agents/y/a.md")).content).toBe("# A\nCall [[acme inc]] today.\n");

    await vault.write("shared/topics/acme-corp.md", "# Acme Corp\nA customer.\n", me);
    await vault.write("agents/x/acme-corp.md", "# Acme notes\nPrivate.\n", me);
    await vault.write("agents/y/b.md", "# B\nCall Acme Corp today.\n", me);
    await vault.linkMention("agents/y/b.md", "shared/topics/acme-corp.md", me);
    expect((await vault.read("agents/y/b.md")).content).toBe("# B\nCall [[shared/topics/acme-corp|Acme Corp]] today.\n");
    expect(vault.resolveLink("shared/topics/acme-corp", "agents/y/b.md")).toBe("shared/topics/acme-corp.md");
  });

  it("says so when there's nothing to link", async () => {
    await vault.write("shared/a.md", "# A\nOnly [[cloudflare-pages]] here.\n", me);
    await expect(vault.linkMention("shared/a.md", "shared/topics/cloudflare-pages.md", me)).rejects.toMatchObject({ status: 409 });
    await expect(vault.linkMention("shared/topics/cloudflare-pages.md", "shared/topics/cloudflare-pages.md", me)).rejects.toMatchObject({ status: 400 });
  });
});
