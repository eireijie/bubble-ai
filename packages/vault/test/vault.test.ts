import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { OUTSIDE_AUTHOR, Vault, fillFrontmatter, guessType, linkResolver, parseNote, parseSearch, rewriteLinks } from "../src/index.ts";

const me = { name: "Tester", email: "t@example.com" };
let dir: string;
let vault: Vault;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-vault-"));
  vault = new Vault(dir, new Database(":memory:"));
  await vault.init();
});
afterEach(async () => {
  await vault.drain();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("parseNote", () => {
  it("doesn't take numbers like order #1001 for tags", () => {
    expect(parseNote("a.md", "Order #1001 and #1002, see #q3-budget and #2026/plans\n").tags.sort()).toEqual(["2026/plans", "q3-budget"]);
  });

  it("parses frontmatter, wikilinks, tags", () => {
    const n = parseNote("shared/a.md", "---\ntitle: Alpha\ntags: [x, y]\n---\nSee [[Beta|b]] and ![[img.png]] #todo\n");
    expect(n.title).toBe("Alpha");
    expect(n.links.sort()).toEqual(["beta", "img.png"]);
    expect(n.tags.sort()).toEqual(["todo", "x", "y"]);
  });

  it("reads a [[link]] property as one value that links, and ignores links shown as code", () => {
    const n = parseNote("shared/a.md", "---\nowner: [[Maya Chen]]\npeople: [\"[[A]]\", \"[[B]]\"]\n---\nSee [[Real]], not `[[Example]]` or\n```\n[[Fenced]]\n```\n");
    expect(n.frontmatter.owner).toBe("[[Maya Chen]]");
    expect(n.frontmatter.people).toEqual(["[[A]]", "[[B]]"]);
    // front matter links count; code doesn't
    expect(n.links.sort()).toEqual(["a", "b", "maya chen", "real"]);
    expect(parseNote("a.md", "---\nby: [[[Maya Chen]], [[Sam]]]\n---\n").links.sort()).toEqual(["maya chen", "sam"]);
  });
});

describe("links", () => {
  it("skips examples in code and counts links in front matter", () => {
    const n = parseNote("shared/a.md", '---\nrelated: ["[[Acme]]", "[[pricing]]"]\n---\nWrite `[[note-name]]` like this:\n```\n[[example]]\n```\nSee [[Beta]].\n');
    expect(n.links.sort()).toEqual(["acme", "beta", "pricing"]);
  });
});

describe("filing notes", () => {
  it("guesses a note's type from its folder", () => {
    expect(guessType("shared/people/dana.md")).toBe("person");
    expect(guessType("agents/a/projects/acme.md")).toBe("project");
    expect(guessType("shared/projects/acme-pricing-decision.md")).toBe("decision");
    expect(guessType("teams/web/topics/caching.md")).toBe("topic");
    expect(guessType("shared/journal/2026-10-17.md")).toBe("journal");
    expect(guessType("shared/research/llms.md")).toBe("reference");
  });

  it("adds missing front matter without touching what's there", () => {
    expect(fillFrontmatter("# A\n", { type: "topic", created: "2026-10-17" })).toBe("---\ntype: topic\ncreated: 2026-10-17\n---\n\n# A\n");
    expect(fillFrontmatter("---\ntype: decision\nrelated:\n  - x\n---\n# A\n", { type: "topic", updated: "2026-10-17" })).toBe("---\ntype: decision\nrelated:\n  - x\nupdated: 2026-10-17\n---\n# A\n");
    const full = "---\ntype: person\n---\nx";
    expect(fillFrontmatter(full, { type: "topic" })).toBe(full);
  });

  it("saves an agent's note with a header and hints, and keeps the first created date", async () => {
    await vault.write("shared/projects/acme.md", "# Acme\nOur biggest customer.", me);
    await vault.write("shared/topics/pricing.md", "# Pricing\nHow we charge.", me);
    await vault.write("shared/projects/acme-pricing.md", "# Acme pricing\nAcme pays per seat, billed yearly, with a discount for nonprofits.", me);

    const r = await vault.save("shared/projects/acme-seats.md", "# Acme seats\nAcme pays per seat, billed yearly; nonprofits get a discount. See [[acme]].\nPricing review next month.", me, { today: "2026-10-01" });
    expect(r.similar).toEqual([{ path: "shared/projects/acme-pricing.md", title: "Acme pricing" }]);
    expect(r.linkable).toEqual(["[[pricing]]"]); // acme is already linked
    // the note's own links are still there, next to the suggestions
    expect(r.links).toEqual(["acme"]);
    expect((await vault.read("shared/projects/acme-seats.md")).content).toMatch(/^---\ntype: project\ncreated: 2026-10-01\nupdated: 2026-10-01\n---\n\n# Acme seats/);

    // rewritten without a header: it keeps its type and first date, and gets a new updated date
    await vault.save("shared/projects/acme-seats.md", "---\ntype: decision\n---\n# Acme seats\nPer seat.", me, { today: "2026-10-17" });
    expect((await vault.read("shared/projects/acme-seats.md")).content).toBe("---\ntype: decision\ncreated: 2026-10-01\nupdated: 2026-10-17\n---\n# Acme seats\nPer seat.");

    // hints only cover notes the writer can read, and fill can be turned off
    const hidden = await vault.save("shared/x.md", "Pricing for Acme", me, { fill: false, allow: (p) => !p.includes("pricing") });
    expect(hidden.linkable).toEqual(["[[acme]]"]);
    expect((await vault.read("shared/x.md")).content).toBe("Pricing for Acme");
  });

  it("adds links only to notes it may name there, and goes by those the writer can see", async () => {
    const text = (title: string) => `# ${title}\n\nThe office espresso machine needs descaling every month.\n`;
    await vault.write("shared/espresso.md", text("Espresso"), me);
    await vault.write("shared/hidden.md", "# Hidden", me);
    const save = (name: string, more: string, nameable?: (p: string) => boolean) => vault.save(`shared/${name}.md`, text(name) + more, me, { guard: true, allow: (p) => p !== "shared/hidden.md", nameable });
    expect((await save("kitchen", "By the sink.")).linked).toEqual(["[[espresso]]"]);
    // the writer still hears of it
    const quiet = await save("pantry", "By the door.", (p) => p === "shared/kitchen.md");
    expect(quiet.linked).toEqual(["[[kitchen]]"]);
    expect(quiet.similar.map((s) => s.path)).toContain("shared/espresso.md");
    // a link to a note they can't see counts for as little as one to none
    for (const name of ["hidden", "nothing"]) expect((await save(`corner ${name}`, `By the window, see [[${name}]].`)).linked?.length, name).toBeGreaterThan(0);
  });

  it("appends with a header for new notes and hints about the new text only", async () => {
    await vault.write("shared/topics/caching.md", "# Caching\nWhat we cache.", me);
    const r = await vault.save("shared/journal/2026-10-17.md", "- Looked at caching for the API", me, { append: true, today: "2026-10-17" });
    expect(r.linkable).toEqual(["[[caching]]"]);
    await vault.save("shared/journal/2026-10-17.md", "- Shipped it", me, { append: true, today: "2026-10-17" });
    expect((await vault.read("shared/journal/2026-10-17.md")).content).toBe("---\ntype: journal\ncreated: 2026-10-17\nupdated: 2026-10-17\n---\n\n- Looked at caching for the API\n- Shipped it\n");
  });
});

describe("Vault", () => {
  it("writes, reads, links, searches, and versions notes", async () => {
    await vault.write("shared/projects/wisp", "# Bubble AI\nUses [[Obsidian]] style links.", me);
    await vault.write("shared/obsidian.md", "# Obsidian\nA markdown knowledge base.", me);
    expect((await vault.read("shared/projects/wisp.md")).title).toBe("Bubble AI");
    expect(vault.backlinks("shared/obsidian.md")).toEqual(["shared/projects/wisp.md"]);
    expect(vault.resolveLink("Obsidian")).toBe("shared/obsidian.md");
    expect(vault.search("knowledge").map((h) => h.path)).toEqual(["shared/obsidian.md"]);

    await vault.write("shared/obsidian.md", "# Obsidian\nEdited.", me, "edit");
    const h = await vault.history("shared/obsidian.md");
    expect(h).toHaveLength(2);
    expect(h[0].author).toBe("Tester");
    expect(await vault.readAt("shared/obsidian.md", h[1].hash)).toContain("knowledge base");
  });

  it("filters by an access check", async () => {
    await vault.write("agents/a/secret.md", "alpha secret", me);
    await vault.write("shared/public.md", "alpha public", me);
    expect(vault.search("alpha", (p) => p.startsWith("shared/")).map((h) => h.path)).toEqual(["shared/public.md"]);
    expect(vault.list((p) => p.startsWith("agents/a/")).map((n) => n.path)).toEqual(["agents/a/secret.md"]);
  });

  it("finds readable notes even when many hidden ones match better", async () => {
    await fs.mkdir(path.join(dir, "hidden"), { recursive: true });
    for (let i = 0; i < 150; i++) await fs.writeFile(path.join(dir, "hidden", `n${i}.md`), "gamma gamma gamma");
    await fs.writeFile(path.join(dir, "shared", "seen.md"), "gamma and a lot of other words that dilute the match");
    await vault.reindex();
    expect(vault.search("gamma", (p) => !p.startsWith("hidden/")).map((h) => h.path)).toEqual(["shared/seen.md"]);
  });

  it("finds notes related to a message by any meaningful word", async () => {
    await vault.write("shared/launch.md", "# Launch\nThe release ships in November.", me);
    await vault.write("shared/other.md", "# Other\nNothing relevant.", me);
    expect(vault.search("what did we decide about the release?", undefined, 5)).toEqual([]);
    expect(vault.search("what did we decide about the release?", undefined, 5, "any").map((h) => h.path)).toEqual(["shared/launch.md"]);
  });

  it("knows who wrote each line and what changed recently", async () => {
    await vault.write("shared/team.md", "# Team\nfirst line\n", { name: "@atlas", email: "atlas@agents.wisp" });
    await vault.append("shared/team.md", "added by nova", { name: "@nova", email: "nova@agents.wisp" });
    const blame = await vault.blame("shared/team.md");
    expect(blame.map((b) => [b.author, b.lines])).toEqual([
      ["@atlas", ["# Team", "first line"]],
      ["@nova", ["added by nova"]],
    ]);
    await vault.move("shared/team.md", "shared/crew.md", me);
    const changes = await vault.changes(3);
    expect(changes[0].files).toEqual([{ path: "shared/crew.md", change: "renamed", from: "shared/team.md" }]);
    expect(changes[1]).toMatchObject({ author: "@nova", files: [{ path: "shared/team.md", change: "modified" }] });
  });

  it("refuses dot folders", async () => {
    await expect(vault.write(".obsidian/x.md", "x", me)).rejects.toThrow("invalid path");
    await expect(vault.write("shared/.trash/x.md", "x", me)).rejects.toThrow("invalid path");
  });

  it("rejects path traversal", async () => {
    await expect(vault.write("../evil.md", "x", me)).rejects.toThrow("invalid path");
    await expect(vault.write(".git/config", "x", me)).rejects.toThrow("invalid path");
  });

  it("picks up external edits", async () => {
    await fs.mkdir(path.join(dir, "shared"), { recursive: true });
    await fs.writeFile(path.join(dir, "shared/external.md"), "made in obsidian");
    expect(await vault.syncFromDisk(me)).toBe(1);
    expect(vault.search("obsidian")[0].path).toBe("shared/external.md");
  });

  it("keeps every line when several are added at the same moment, to a new note and to one that's there", async () => {
    await vault.write("shared/There.md", "# There\n", me);
    for (const p of ["shared/New.md", "shared/There.md"]) {
      await Promise.all(["one", "two", "three"].map((l) => vault.append(p, l, me)));
      await Promise.all(["four", "five", "six"].map((l) => vault.save(p, l, me, { append: true, guard: true })));
      const { content } = await vault.read(p);
      for (const l of ["one", "two", "three", "four", "five", "six"]) expect(content.split("\n").filter((x) => x === l), `${l} in ${p}`).toHaveLength(1);
    }
  });

  it("doesn't save over a note that got the name while a new one was being saved", async () => {
    vault.making = async () => {
      vault.making = () => {};
      await vault.write("shared/Taken.md", "# Taken\n", me);
    };
    await expect(vault.save("shared/Taken.md", "# Mine\n", me, { guard: true })).rejects.toMatchObject({ status: 409 });
    expect((await vault.read("shared/Taken.md")).content).toBe("# Taken\n");
  });

  it("keeps what's written meanwhile in a note that's moved, and in those that link to it", async () => {
    await vault.write("shared/Middle.md", "# Middle\n\nThis is [[Middle]].\n", me);
    for (const n of ["One", "Two", "Three"]) await vault.write(`shared/${n}.md`, "See [[Middle]].\n", me);
    const mayEdit = new Set(["shared/One.md", "shared/Two.md", "shared/Three.md"]);
    const add = (p: string, text: string) => writeFileSync(path.join(dir, p), `${readFileSync(path.join(dir, p), "utf8")}${text}\n`);
    const { relinked, notRelinked } = await vault.move("shared/Middle.md", "shared/Centre.md", me, {
      relink: (p) => mayEdit.has(p),
      around: (rename) => {
        add("shared/Middle.md", "A line of its own.");
        add("shared/One.md", "A line for One.");
        // not theirs to change any more, and gone
        writeFileSync(path.join(dir, "shared/Two.md"), "Another note, with [[Middle]] in it.\n");
        mayEdit.delete("shared/Two.md");
        rmSync(path.join(dir, "shared/Three.md"));
        rename();
      },
    });
    const says = async (p: string) => (await vault.read(p)).content;
    expect(await says("shared/Centre.md")).toBe("# Middle\n\nThis is [[Centre]].\nA line of its own.\n");
    expect(await says("shared/One.md")).toBe("See [[Centre]].\nA line for One.\n");
    expect(await says("shared/Two.md")).toBe("Another note, with [[Middle]] in it.\n");
    expect([relinked, notRelinked]).toEqual([["shared/One.md"], ["shared/Two.md"]]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("moves a note all the same when one that links to it can't be read", async () => {
    await vault.write("shared/Hub.md", "# Hub\n", me);
    for (const n of ["A", "B", "C"]) await vault.write(`shared/${n}.md`, "See [[Hub]].\n", me);
    await fs.chmod(path.join(dir, "shared/B.md"), 0);
    const { relinked, notRelinked } = await vault.move("shared/Hub.md", "shared/Centre.md", me).finally(() => fs.chmod(path.join(dir, "shared/B.md"), 0o644));
    expect([relinked, notRelinked]).toEqual([["shared/A.md", "shared/C.md"], ["shared/B.md"]]);
    expect(vault.list().map((n) => n.path).sort()).toEqual(["shared/A.md", "shared/B.md", "shared/C.md", "shared/Centre.md"]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("moves a note that can't be written to, with the links in it as they were", async () => {
    await vault.write("shared/Rules.md", "# Rules\n\nThese are [[Rules]].\n", me);
    await vault.write("shared/Else.md", "See [[Rules]].\n", me);
    await fs.chmod(path.join(dir, "shared/Rules.md"), 0o444);
    const { relinked } = await vault.move("shared/Rules.md", "shared/House rules.md", me);
    await fs.chmod(path.join(dir, "shared/House rules.md"), 0o644);
    expect(relinked).toEqual(["shared/Else.md"]);
    expect(vault.list().map((n) => n.path).sort()).toEqual(["shared/Else.md", "shared/House rules.md"]);
    expect((await vault.read("shared/House rules.md")).content).toContain("These are [[Rules]].");
  });

  it("links two mentions in a note at once", async () => {
    for (const n of ["Alpha", "Beta"]) await vault.write(`shared/${n}.md`, `# ${n}\n`, me);
    await vault.write("shared/Talk.md", "On Alpha and Beta.\n", me);
    await Promise.all(["Alpha", "Beta"].map((n) => vault.linkMention("shared/Talk.md", `shared/${n}.md`, me)));
    expect((await vault.read("shared/Talk.md")).content).toBe("On [[Alpha]] and [[Beta]].\n");
  });

  it("append and move", async () => {
    await vault.append("agents/a/log", "first", me);
    await vault.append("agents/a/log", "second", me);
    expect((await vault.read("agents/a/log")).content).toBe("first\nsecond\n");
    await vault.move("agents/a/log", "agents/a/archive/log", me);
    expect(vault.list().map((n) => n.path)).toEqual(["agents/a/archive/log.md"]);
  });
});

describe("links people type", () => {
  const notes = [
    { path: "shared/topics/cloudflare-pages.md", title: "Cloudflare Pages" },
    { path: "shared/topics/Deploy_Guide.md", title: "How we deploy" },
    { path: "shared/plan.md", title: "Plan" },
    { path: "agents/a/plan.md", title: "My plan" },
    { path: "shared/Cloudflare Pages.md", title: "Exact name wins" },
  ];

  it("match file names ignoring case, spaces, dashes and underscores, then titles", () => {
    const r = linkResolver(notes.filter((n) => n.path !== "shared/Cloudflare Pages.md"));
    expect(r("Cloudflare Pages")).toBe("shared/topics/cloudflare-pages.md");
    expect(r("cloudflare_pages")).toBe("shared/topics/cloudflare-pages.md");
    expect(r("deploy guide")).toBe("shared/topics/Deploy_Guide.md");
    expect(r("How we deploy")).toBe("shared/topics/Deploy_Guide.md");
    expect(r("topics/Cloudflare Pages")).toBe("shared/topics/cloudflare-pages.md");
    expect(r("shared/topics/cloudflare pages.md")).toBe("shared/topics/cloudflare-pages.md");
    expect(r("Nowhere")).toBeNull();
    expect(r("")).toBeNull();
  });

  it("let the exact path and the exact file name win over looser matches", () => {
    const r = linkResolver(notes);
    expect(r("Cloudflare Pages")).toBe("shared/Cloudflare Pages.md");
    expect(r("cloudflare-pages")).toBe("shared/topics/cloudflare-pages.md");
    expect(r("agents/a/plan")).toBe("agents/a/plan.md");
    // the same name in several places: the linking note's own folder wins
    expect(r("Plan", "agents/a/notes.md")).toBe("agents/a/plan.md");
    expect(r("Plan", "shared/x.md")).toBe("shared/plan.md");
    // a title never beats a file name
    expect(linkResolver([{ path: "a/x.md", title: "Plan" }, { path: "b/plan.md", title: "Other" }])("Plan")).toBe("b/plan.md");
  });

  it("resolve in the vault, its backlinks and its graph", async () => {
    await vault.write("shared/topics/cloudflare-pages.md", "# Cloudflare Pages\nWhere the site lives.", me);
    await vault.write("shared/launch.md", "# Launch\nDeploy to [[Cloudflare Pages]] after [[Missing note]].", me);
    expect(vault.resolveLink("Cloudflare Pages", "shared/launch.md")).toBe("shared/topics/cloudflare-pages.md");
    expect(vault.backlinks("shared/topics/cloudflare-pages.md")).toEqual(["shared/launch.md"]);
    expect(vault.linksOut("shared/launch.md").sort((a, b) => a.target.localeCompare(b.target))).toEqual([
      { target: "cloudflare pages", path: "shared/topics/cloudflare-pages.md" },
      { target: "missing note", path: null },
    ]);
    // only among notes the caller can read
    expect(vault.linksOut("shared/launch.md", (p) => p !== "shared/topics/cloudflare-pages.md").find((l) => l.target === "cloudflare pages")!.path).toBeNull();
    expect(vault.graph().edges).toContainEqual({ source: "shared/launch.md", target: "shared/topics/cloudflare-pages.md" });
  });
});

describe("moving a note", () => {
  it("rewrites links to it in the same commit, keeping headings and aliases", async () => {
    await vault.write("shared/topics/cf.md", "# CF\nSee [[cf#Setup]] here.", me);
    await vault.write("shared/launch.md", "Go to [[cf]], [[cf#Setup|the setup]], ![[cf]] and [[shared/topics/cf]].\nNot `[[cf]]` in code, nor [[other]].\n```\n[[cf]]\n```\n", me);
    await vault.write("shared/other.md", "# Other\n[[launch]]", me);
    const before = gitOut(dir, "rev-list", "--count", "HEAD");
    const moved = await vault.move("shared/topics/cf.md", "shared/topics/cloudflare-pages.md", me);
    expect(moved.relinked).toEqual(["shared/launch.md"]);
    expect((await vault.read("shared/launch.md")).content).toBe(
      "Go to [[cloudflare-pages]], [[cloudflare-pages#Setup|the setup]], ![[cloudflare-pages]] and [[shared/topics/cloudflare-pages]].\nNot `[[cf]]` in code, nor [[other]].\n```\n[[cf]]\n```\n",
    );
    // its own link to itself follows it too
    expect((await vault.read("shared/topics/cloudflare-pages.md")).content).toBe("# CF\nSee [[cloudflare-pages#Setup]] here.");
    expect(Number(gitOut(dir, "rev-list", "--count", "HEAD"))).toBe(Number(before) + 1);
    expect(gitOut(dir, "log", "-1", "--format=%s")).toBe("Move shared/topics/cf.md -> shared/topics/cloudflare-pages.md and update links in 1 note");
    expect(vault.backlinks("shared/topics/cloudflare-pages.md")).toEqual(["shared/launch.md"]);
  });

  it("leaves links that still land on it, and links that went elsewhere", async () => {
    await vault.write("shared/plan.md", "# Plan", me);
    await vault.write("agents/a/plan.md", "# Mine", me);
    await vault.write("agents/a/notes.md", "[[plan]] is mine", me);
    await vault.write("shared/index.md", "[[plan]] and [[Plan]]", me);
    // a move to another folder keeps the name: [[plan]] still finds it, so nothing changes
    const r = await vault.move("shared/plan.md", "shared/projects/plan.md", me);
    expect(r.relinked).toEqual([]);
    expect((await vault.read("shared/index.md")).content).toBe("[[plan]] and [[Plan]]");
    expect((await vault.read("agents/a/notes.md")).content).toBe("[[plan]] is mine");
  });

  it("uses the full path when the new name is taken, skips notes the mover can't change, and won't overwrite", async () => {
    await vault.write("shared/a.md", "# A", me);
    await vault.write("shared/b.md", "# Other B", me);
    await vault.write("shared/links.md", "[[a]] and [[A|the A note]]", me);
    await vault.write("agents/y/links.md", "[[shared/a]]", me);
    const r = await vault.move("shared/a.md", "shared/deep/b.md", me, { relink: (p) => !p.startsWith("agents/y/") });
    expect((await vault.read("shared/links.md")).content).toBe("[[shared/deep/b]] and [[shared/deep/b|the A note]]");
    expect(r.notRelinked).toEqual(["agents/y/links.md"]);
    expect((await vault.read("agents/y/links.md")).content).toBe("[[shared/a]]");
    await expect(vault.move("shared/links.md", "shared/b.md", me)).rejects.toMatchObject({ status: 409 });
  });

  it("goes by the notes the mover can see, whatever else has that name", async () => {
    const see = (p: string) => !p.startsWith("people/ana/");
    await vault.write("people/ana/plan.md", "# Hidden", me);
    await vault.write("work/plan.md", "# Plan", me);
    // for the mover this link is the one to work/plan.md; the hidden note comes first in the list
    await vault.write("notes/index.md", "[[plan]]", me);
    expect(await vault.move("work/plan.md", "work/idea.md", me, { see })).toMatchObject({ relinked: ["notes/index.md"], notRelinked: [] });
    expect((await vault.read("notes/index.md")).content).toBe("[[idea]]");
    await vault.move("work/idea.md", "work/plan.md", me, { see });
    expect((await vault.read("notes/index.md")).content).toBe("[[plan]]");
    await vault.write("notes/today.md", "about the plan", me);
    await vault.linkMention("notes/today.md", "work/plan.md", me, see);
    expect((await vault.read("notes/today.md")).content).toBe("about the [[plan]]");
  });

  it("has what goes with the renaming done around it, or not at all", async () => {
    await vault.write("shared/a.md", "a", me);
    const there = () => vault.list().map((n) => n.path).filter((p) => p !== "shared/Welcome.md");
    await expect(vault.move("shared/a.md", "shared/b.md", me, { around: () => { throw new Error("no"); } })).rejects.toThrow("no");
    // the database can be full once the note has its new name
    await expect(vault.move("shared/a.md", "shared/b.md", me, { around: (rename) => { rename(); throw new Error("full"); } })).rejects.toThrow("full");
    expect(there()).toEqual(["shared/a.md"]);
    let calls = 0;
    await vault.move("shared/a.md", "shared/b.md", me, { around: (rename) => (calls++, rename()) });
    expect([calls, there()]).toEqual([1, ["shared/b.md"]]);
    // not called for a name that's taken
    await vault.write("shared/a.md", "another", me);
    await expect(vault.move("shared/a.md", "shared/b.md", me, { around: () => calls++ })).rejects.toThrow("already a note");
    expect(calls).toBe(1);
  });

  it("rewrites only real links", () => {
    expect(rewriteLinks("[[a]] `[[a]]` [[b|x]] ![[a#h|y]]", (t) => (t === "a" ? "z" : null))).toBe("[[z]] `[[a]]` [[b|x]] ![[z#h|y]]");
  });
});

describe("search operators", () => {
  it("are read like Obsidian's", () => {
    expect(parseSearch('tag:#Launch path:shared/projects file:"Cloudflare Pages" "exact words" plain')).toEqual({
      words: ["plain"],
      phrases: ["exact words"],
      tags: ["launch"],
      paths: ["shared/projects"],
      files: ["cloudflare pages"],
    });
    expect(parseSearch("just words here")).toEqual({ words: ["just", "words", "here"], phrases: [], tags: [], paths: [], files: [] });
  });

  it("narrow a search by tag, folder, file name and phrase", async () => {
    await vault.write("shared/projects/apollo.md", "# Apollo\nThe launch went fine. #launch/q4", me);
    await vault.write("shared/projects/zeus.md", "# Zeus\nWe fine-tuned the launch plan. #ops", me);
    await vault.write("shared/topics/launch-notes.md", "# Launch notes\nThe launch went fine. #launch", me);
    const paths = (q: string) => vault.search(q).map((h) => h.path).sort();
    expect(paths("launch")).toEqual(["shared/projects/apollo.md", "shared/projects/zeus.md", "shared/topics/launch-notes.md"]);
    expect(paths("launch tag:#launch")).toEqual(["shared/projects/apollo.md", "shared/topics/launch-notes.md"]);
    expect(paths("tag:launch path:shared/projects")).toEqual(["shared/projects/apollo.md"]);
    expect(paths("file:launch notes")).toEqual(["shared/topics/launch-notes.md"]);
    expect(paths('"went fine"')).toEqual(["shared/projects/apollo.md", "shared/topics/launch-notes.md"]);
    expect(paths('"launch plan" path:shared')).toEqual(["shared/projects/zeus.md"]);
    // operators alone list matching notes, still filtered by access
    expect(vault.search("path:shared/projects", (p) => !p.includes("zeus")).map((h) => h.path)).toEqual(["shared/projects/apollo.md"]);
    expect(vault.search("tag:ops")[0]).toMatchObject({ path: "shared/projects/zeus.md", snippet: "We fine-tuned the launch plan. #ops" });
  });
});

describe("recent changes", () => {
  it("can start from a date", async () => {
    await vault.write("shared/a.md", "# A", me);
    expect((await vault.changes(10, { since: new Date(Date.now() + 3_600_000) })).length).toBe(0);
    expect((await vault.changes(10, { since: new Date(Date.now() - 3_600_000) }))[0].files).toEqual([{ path: "shared/a.md", change: "added" }]);
  });
});

const gitOut = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const put = async (root: string, rel: string, text: string) => {
  await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await fs.writeFile(path.join(root, rel), text);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(25);
  }
}

describe("an existing Obsidian vault", () => {
  it("is adopted in place: notes indexed, settings and trash left alone and out of git", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-obsidian-"));
    try {
      await put(root, ".obsidian/app.json", '{"theme":"mine"}');
      await put(root, ".obsidian/plugins/thing/README.md", "# plugin readme");
      await put(root, ".trash/old.md", "# thrown away");
      await put(root, "Daily/2026-01-01.md", "# New year\nlinks to [[Ideas]]");
      await put(root, "Ideas.md", "# Ideas\nunicornlantern");
      await put(root, "Attachments/pic.png", "not really a png");
      const v = new Vault(root, new Database(":memory:"));
      await v.init();

      expect(v.list().map((n) => n.path)).toEqual(["Daily/2026-01-01.md", "Ideas.md"]);
      expect(v.backlinks("Ideas.md")).toEqual(["Daily/2026-01-01.md"]);
      expect(v.search("unicornlantern")).toHaveLength(1);
      // Obsidian's own folder is exactly as it was, and git never saw it
      expect(await fs.readFile(path.join(root, ".obsidian/app.json"), "utf8")).toBe('{"theme":"mine"}');
      const tracked = gitOut(root, "ls-files").split("\n");
      expect(tracked).toEqual(expect.arrayContaining(["Daily/2026-01-01.md", "Ideas.md", "Attachments/pic.png", ".gitignore"]));
      expect(tracked.some((f) => f.startsWith(".obsidian") || f.startsWith(".trash"))).toBe(false);
      expect(gitOut(root, "log", "-1", "--format=%s")).toBe("Start tracking this folder");
      // starting again changes nothing
      const head = gitOut(root, "rev-parse", "HEAD");
      await new Vault(root, new Database(":memory:")).init();
      expect(gitOut(root, "rev-parse", "HEAD")).toBe(head);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("keeps the history of a folder that is already a git repository", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-obsidian-"));
    try {
      gitOut(root, "init", "-q");
      await put(root, "note.md", "# Mine");
      await put(root, ".gitignore", "secret/");
      gitOut(root, "add", "-A");
      gitOut(root, "-c", "user.name=Me", "-c", "user.email=me@example.com", "commit", "-q", "-m", "my own commit");
      const v = new Vault(root, new Database(":memory:"));
      await v.init();
      expect(gitOut(root, "log", "--format=%s")).toBe("Keep Obsidian settings and trash out of memory\nmy own commit");
      expect(await fs.readFile(path.join(root, ".gitignore"), "utf8")).toBe("secret/\n.obsidian/\n.trash/\n");
      expect((await v.history("note.md"))[0].author).toBe("Me");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("a broken .git folder", () => {
  it("is repaired instead of stopping the server (an empty .git isn't a repository to git)", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-brokengit-"));
    try {
      await fs.mkdir(path.join(root, ".git"));
      await put(root, "note.md", "# Kept");
      const v = new Vault(root, new Database(":memory:"));
      await v.init();
      expect(gitOut(root, "log", "-1", "--format=%s")).toBe("Start tracking this folder");
      expect(gitOut(root, "ls-files").split("\n")).toContain("note.md");
      expect(await fs.readFile(path.join(root, "note.md"), "utf8")).toBe("# Kept");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("a vault folder git thinks belongs to someone else", () => {
  it("still starts and saves (Windows: folders made by an admin app or on another drive)", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-owner-"));
    const before = process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER;
    process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = "1";
    try {
      const v = new Vault(root, new Database(":memory:"));
      await v.init();
      await v.write("shared/a.md", "# A", me);
      expect(await v.history("shared/a.md")).toHaveLength(1);
    } finally {
      if (before === undefined) delete process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER;
      else process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = before;
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("stopping", () => {
  it("waits for notes that are being saved, and then no program is left in the folder", async () => {
    const saves = [1, 2, 3].map((n) => vault.write(`shared/${n}.md`, `# ${n}\n`, me));
    await vault.drain();
    expect(gitOut(dir, "status", "--porcelain")).toBe("");
    expect(gitOut(dir, "ls-files", "shared").split("\n")).toEqual(["shared/1.md", "shared/2.md", "shared/3.md"]);
    await Promise.all(saves);
    // Windows wouldn't rename it with a program in it
    await fs.rename(dir, `${dir}-moved`);
    await fs.rename(`${dir}-moved`, dir);
  });
});

describe("edits made outside Bubble AI", () => {
  it("are committed as 'Edited in Obsidian', indexed, and never confused with Bubble AI's own saves", async () => {
    await vault.write("shared/ours.md", "# Ours\n", me);
    const stop = vault.watch({ debounceMs: 30, intervalMs: 600_000 });
    try {
      await put(dir, "Notes/outside.md", "# Outside\nmarmotbrigade");
      await until(() => vault.search("marmotbrigade").length > 0);
      const first = (await vault.changes(1))[0];
      expect(first).toMatchObject({ author: OUTSIDE_AUTHOR.name, files: [{ path: "Notes/outside.md", change: "added" }] });

      // Bubble AI's own save while the watcher is running: exactly one commit, by Bubble AI's author
      const count = () => Number(gitOut(dir, "rev-list", "--count", "HEAD"));
      const before = count();
      await vault.write("shared/ours.md", "# Ours\nedited", me);
      await sleep(400);
      expect(count()).toBe(before + 1);
      expect(gitOut(dir, "log", "-1", "--format=%an")).toBe("Tester");

      // edit and delete on disk
      await put(dir, "Notes/outside.md", "# Outside\nlemurcouncil");
      await until(() => vault.search("lemurcouncil").length > 0);
      expect(vault.search("marmotbrigade")).toHaveLength(0);
      await fs.rm(path.join(dir, "Notes/outside.md"));
      await until(() => vault.search("lemurcouncil").length === 0);
      expect(vault.list().map((n) => n.path)).not.toContain("Notes/outside.md");
    } finally {
      stop();
    }
  });

  it("tell the watcher about Bubble AI's own saves, moves and deletes too, so open apps refresh", async () => {
    const onChange = vi.fn();
    const stop = vault.watch({ debounceMs: 30, intervalMs: 600_000, onChange });
    try {
      await vault.write("shared/told.md", "# Told\n", me);
      await until(() => onChange.mock.calls.length > 0);
      onChange.mockClear();
      await vault.remove("shared/told.md", me);
      await until(() => onChange.mock.calls.length > 0);
    } finally {
      stop();
    }
    onChange.mockClear();
    await vault.write("shared/after.md", "# After\n", me);
    await sleep(200);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("are left alone while Bubble AI is saving that very note", async () => {
    const saving = vault.write("shared/race.md", "# Race\n", me);
    // an outside sync that runs while the save is in flight must not commit it as an outside edit
    const sync = vault.syncFromDisk();
    await Promise.all([saving, sync]);
    expect(gitOut(dir, "log", "-1", "--format=%an", "--", "shared/race.md")).toBe("Tester");
  });

  it("notices a git pull or checkout made on the machine, and skips Obsidian's hidden folders", async () => {
    await vault.write("shared/a.md", "# A\nbefore", me);
    const first = gitOut(dir, "rev-parse", "HEAD");
    await vault.write("shared/a.md", "# A\nrabbitwisp", me);
    gitOut(dir, "-c", "advice.detachedHead=false", "checkout", "-q", first, "--", "shared/a.md");
    await put(dir, ".obsidian/workspace.json", "{}");
    await put(dir, ".trash/gone.md", "# gone");
    await vault.syncFromDisk();
    expect(vault.search("rabbitwisp")).toHaveLength(0);
    expect(vault.list().map((n) => n.path)).not.toContain(".trash/gone.md");
    expect(gitOut(dir, "ls-files")).not.toMatch(/\.obsidian|\.trash/);
  });

  it("credits pushed commits to the person in Activity, history and blame", async () => {
    await vault.write("shared/p.md", "# P\n", me);
    const hash = gitOut(dir, "rev-parse", "HEAD");
    vault.attribute([hash], "Sam");
    expect((await vault.changes(1))[0].author).toBe("Sam");
    expect((await vault.history("shared/p.md"))[0].author).toBe("Sam");
    expect((await vault.blame("shared/p.md"))[0].author).toBe("Sam");
  });
});

describe.skipIf(process.platform === "win32")("without a working Git", () => {
  let fakeBin: string;
  let oldPath: string | undefined;
  beforeEach(async () => {
    fakeBin = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-vault-nogit-"));
    oldPath = process.env.PATH;
  });
  afterEach(async () => {
    process.env.PATH = oldPath;
    await fs.rm(fakeBin, { recursive: true, force: true });
  });

  it("says Git is missing when there is none", async () => {
    process.env.PATH = fakeBin;
    await expect(new Vault(await fs.mkdtemp(path.join(fakeBin, "v-")), new Database(":memory:")).init()).rejects.toThrow("Bubble AI needs Git to keep its notes. Install it from git-scm.com");
  });

  it("says how to get Git when the only one is Apple's stand-in (no command line tools)", async () => {
    // what /usr/bin/git prints on a Mac without Xcode's command line tools
    await fs.writeFile(path.join(fakeBin, "git"), '#!/bin/sh\necho "xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools), missing xcrun at: /Library/Developer/CommandLineTools/usr/bin/xcrun" >&2\nexit 1\n', { mode: 0o755 });
    process.env.PATH = fakeBin;
    await expect(new Vault(await fs.mkdtemp(path.join(fakeBin, "v-")), new Database(":memory:")).init()).rejects.toThrow("Install Apple's command line tools (run xcode-select --install) or Git from git-scm.com");
  });
});

// git is slow on GitHub's Windows machines
describe("a note's earlier versions", { timeout: 30_000 }, () => {
  // Windows takes none of these in a file name: " ? *
  const windows = process.platform === "win32";
  const [ask, star, quote] = windows ? ["Why", "[a] star", "'"] : ["Why?", "[a] star*", '"'];

  it("are found by the name it had then, whatever is in the name", async () => {
    for (const n of [ask, star, "plain"]) {
      await vault.write(`shared/${n}.md`, `first ${n}\n`, me);
      await vault.write(`shared/${n}.md`, `second ${n}\n`, me);
      await vault.move(`shared/${n}.md`, `shared/kept/${n}.md`, me);
      const h = await vault.history(`shared/kept/${n}.md`);
      expect(h.map((e) => e.message), n).toEqual([`Move shared/${n}.md -> shared/kept/${n}.md`, `Update shared/${n}.md`, `Update shared/${n}.md`]);
      expect(await Promise.all(h.map((e) => vault.readAt(`shared/kept/${n}.md`, e.hash))), n).toEqual([`second ${n}\n`, `second ${n}\n`, `first ${n}\n`]);
      // another note made under the old name since has its own
      await vault.write(`shared/${n}.md`, `second ${n}\n`, me);
      expect((await vault.history(`shared/kept/${n}.md`)).length, n).toBe(3);
      await vault.write("shared/other.md", `${n}\n`, me);
      await expect(vault.readAt(`shared/kept/${n}.md`, (await vault.history("shared/other.md"))[0].hash)).resolves.toBe(`second ${n}\n`);
    }
    const before = (await vault.history(`shared/${ask}.md`)).at(-1)!.hash;
    await expect(vault.readAt("shared/other.md", before)).rejects.toMatchObject({ status: 404 });
  });

  it("can't be made up by what a save is called", async () => {
    await vault.write("shared/x.md", "one\n", me, `Hi\x1e${"a".repeat(40)}\x1fSomebody else\x1f2026-01-01T00:00:00Z\x1fI wrote this\x1f`);
    // nor by one from before that was looked at
    await fs.writeFile(path.join(dir, "shared/x.md"), "two\n");
    execFileSync("git", ["-c", "user.name=Ana", "-c", "user.email=a@x", "commit", "-q", "-a", "-m", `Hi\x1e${"b".repeat(40)}\x1fSomebody else\x1f2026-01-01T00:00:00Z\x1fI wrote this\x1f`], { cwd: dir });
    const h = await vault.history("shared/x.md", 50, () => true);
    expect(h.map((e) => e.author)).toEqual(["Ana", expect.not.stringContaining("else")]);
    expect((await vault.changes(2)).map((c) => c.files)).toEqual([[{ path: "shared/x.md", change: "modified" }], [{ path: "shared/x.md", change: "added" }]]);
    expect(await vault.readAt("shared/x.md", h[1].hash)).toBe("one\n");
  });

  it("say nothing of notes the reader may not open, whatever is in their names", async () => {
    const open = (p: string) => p.startsWith("shared/");
    await vault.write(`people/ana/Fire ${quote}Bob${quote}.md`, "one two three four five six\n", me);
    await vault.move(`people/ana/Fire ${quote}Bob${quote}.md`, `shared/The ${quote}Plan${quote}.md`, me);
    expect((await vault.history(`shared/The ${quote}Plan${quote}.md`, 50, open)).map((e) => e.message)).toEqual([`Add shared/The ${quote}Plan${quote}.md`]);
    expect((await vault.changes(1)).map((c) => c.files)).toEqual([[{ path: `shared/The ${quote}Plan${quote}.md`, change: "renamed", from: `people/ana/Fire ${quote}Bob${quote}.md` }]]);
    // a link to a note goes by the words in the text, and what it was called before by nothing
    await vault.write("people/ana/Robert.md", "# Let Robert go in January\n", me);
    await vault.write("shared/team.md", "Ask Robert first.\n", me);
    await vault.linkMention("shared/team.md", "people/ana/Robert.md", me);
    await vault.write("shared/team.md", "Ask [[Robert]] or Ben.\n", me, "Link Let Robert go in January");
    const team = async () => (await vault.history("shared/team.md", 2, open)).map((e) => e.message);
    expect(await team()).toEqual(["Update shared/team.md", 'Make "Robert" a link']);
    expect((await vault.changes(2, { allow: open })).map((c) => c.open)).toEqual([false, true]);
    // nor once that note is gone
    await vault.remove("people/ana/Robert.md", me);
    expect(await team()).toEqual(["Update shared/team.md", 'Make "Robert" a link']);
  });

  it("on two sides of a merge are both there, without the merge, which can't say what's in it", async () => {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Ana", "-c", "user.email=a@x", ...args], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] });
    const both = async (shared: string, own: string) => {
      await fs.mkdir(path.join(dir, "people/ana"), { recursive: true });
      await fs.writeFile(path.join(dir, "shared/x.md"), shared);
      await fs.writeFile(path.join(dir, "people/ana/x.md"), own);
      git("add", "-A");
    };
    await both("one\n", "one\n");
    git("commit", "-q", "-m", "start");
    git("checkout", "-q", "-b", "laptop");
    await both("two\n", "two\n");
    git("commit", "-q", "-m", "laptop");
    git("checkout", "-q", "-");
    await both("three\n", "three\n");
    git("commit", "-q", "-m", "here");
    try {
      git("merge", "-q", "laptop");
    } catch {} // they differ: settled by hand
    await both("four\n", "four\n");
    git("commit", "-q", "-m", "Both, and the divorce");
    expect((await vault.history("shared/x.md", 50, (p) => p.startsWith("shared/"))).map((e) => e.message)).toEqual(["Update shared/x.md", "Update shared/x.md", "Add shared/x.md"]);
    // a note that only came in with the merge counts for what a copy of it all would show
    git("checkout", "-q", "-b", "phone");
    await both("five\n", "five\n");
    git("commit", "-q", "-m", "phone");
    git("checkout", "-q", "-");
    await vault.write("shared/y.md", "y\n", me);
    git("merge", "-q", "--no-commit", "phone");
    await fs.writeFile(path.join(dir, "people/ana/late.md"), "x\n");
    git("add", "-A");
    git("commit", "-q", "-m", "Both");
    expect(await vault.pathsEver()).toEqual(expect.arrayContaining(["shared/y.md", "people/ana/late.md"]));
  });

  it("tell whose a name was before", async () => {
    const had = () => vault.hadName(["shared/a.md"], "shared/b.md");
    expect(await vault.hadName([], "shared/b.md")).toEqual({ others: false, last: "nobody" });
    await vault.write("shared/a.md", "one\n", me);
    await vault.move("shared/a.md", "shared/b.md", me);
    expect(await had()).toEqual({ others: false, last: "itself", elsewhere: false });
    // another note, which is gone again
    await vault.write("shared/a.md", "two\n", me);
    await vault.remove("shared/a.md", me);
    expect(await had()).toEqual({ others: true, last: "another" });
    await vault.move("shared/b.md", "shared/a.md", me);
    await vault.move("shared/a.md", "shared/b.md", me);
    expect(await had()).toEqual({ others: true, last: "itself", elsewhere: false });
    // by way of a third name it's too long ago to say anything
    await vault.move("shared/b.md", "shared/b 2.md", me);
    expect(await vault.hadName(["shared/a.md"], "shared/b 2.md")).toEqual({ others: true, last: "another" });
    await vault.move("shared/b 2.md", "shared/b.md", me);
    // one that was gone before this one was made there is another note, also when they read the same
    await vault.write("shared/pay.md", "last year\n", me);
    await vault.remove("shared/pay.md", me);
    await vault.write("shared/pay.md", "last year\n", me);
    await vault.move("shared/pay.md", "shared/pay 2.md", me);
    expect(await vault.hadName(["shared/pay.md"], "shared/pay 2.md")).toEqual({ others: true, last: "itself", elsewhere: false });
    // and so is one it was copied from, which has another name by now
    const long = Array.from({ length: 9 }, (_, i) => `line ${i}\n`).join("");
    for (const n of ["plan", "copy"]) await vault.write(`shared/${n}.md`, long, me);
    await vault.move("shared/plan.md", "shared/old plan.md", me);
    expect(await vault.hadName(["shared/plan.md"], "shared/copy.md")).toEqual({ others: true, last: "another" });
    // a commit can hold two notes: one that's renamed and one that links to it, or two that came in together
    await vault.write("shared/list.md", "last year\n", me);
    await vault.write("shared/draft.md", "As [[list]].\n", me);
    expect((await vault.move("shared/list.md", "shared/old list.md", me)).relinked).toEqual(["shared/draft.md"]);
    expect(await vault.hadName(["shared/list.md"], "shared/draft.md")).toEqual({ others: true, last: "another" });
    expect(await vault.hadName(["shared/list.md"], "shared/old list.md")).toEqual({ others: false, last: "itself", elsewhere: false });
    for (const n of ["one", "two"]) await fs.writeFile(path.join(dir, `shared/${n}.md`), `${n}\n`);
    await vault.syncFromDisk();
    expect(await vault.hadName(["shared/one.md"], "shared/two.md")).toEqual({ others: true, last: "another" });
    // every name there ever was, also those that came since it was last asked
    expect(await vault.pathsEver()).toEqual(expect.arrayContaining(["shared/a.md", "shared/b.md", "shared/list.md", "shared/one.md"]));
    await vault.move("shared/b.md", "shared/c.md", me);
    expect(await vault.pathsEver()).toEqual(expect.arrayContaining(["shared/a.md", "shared/b.md", "shared/c.md"]));
    // renamed in Obsidian
    await fs.rename(path.join(dir, "shared/c.md"), path.join(dir, "shared/d.md"));
    await vault.syncFromDisk();
    expect(await vault.hadName(["shared/c.md"], "shared/d.md")).toEqual({ others: false, last: "itself", elsewhere: true });
  });

  it("tell whose a name was on either side of a merge", async () => {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Ana", "-c", "user.email=a@x", ...args], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] });
    await vault.write("shared/a.md", "one\n", me);
    await vault.move("shared/a.md", "shared/b.md", me);
    git("checkout", "-q", "-b", "laptop");
    await vault.write("shared/x.md", "x\n", me);
    git("checkout", "-q", "-");
    // another note, which the laptop only hears of once it's gone again
    await vault.write("shared/a.md", "two\n", me);
    await vault.remove("shared/a.md", me);
    git("checkout", "-q", "laptop");
    git("merge", "-q", "--no-edit", "-");
    expect(await vault.hadName(["shared/a.md"], "shared/b.md")).toEqual({ others: true, last: "another" });
  });

  it("aren't taken for none when Git doesn't answer", async () => {
    await vault.write("shared/x.md", "x\n", me);
    vi.spyOn(vault as any, "git").mockRejectedValueOnce(Object.assign(new Error("spawn EAGAIN"), { code: "EAGAIN" }));
    await expect(vault.pathsEver()).rejects.toThrow("EAGAIN");
    expect(await vault.pathsEver()).toContain("shared/x.md");
    // before the first save there are none
    const empty = path.join(dir, "empty");
    execFileSync("git", ["init", "-q", empty]);
    expect(await new Vault(empty, new Database(":memory:")).pathsEver()).toEqual([]);
  });

  it("hold only what was saved, moved or deleted, not what lies ready in git", async () => {
    for (const n of ["a", "b"]) await vault.write(`shared/${n}.md`, `${n}\n`, me);
    await fs.writeFile(path.join(dir, "shared/theirs.md"), "x\n");
    execFileSync("git", ["add", "shared/theirs.md"], { cwd: dir });
    await vault.move("shared/a.md", "shared/c.md", me);
    await vault.remove("shared/b.md", me);
    expect((await vault.changes(2)).map((c) => c.files.map((f) => f.path))).toEqual([["shared/b.md"], ["shared/c.md"]]);
  });

  it("leave out what a tool keeps in its own folders", async () => {
    await fs.mkdir(path.join(dir, ".trash"), { recursive: true });
    await fs.writeFile(path.join(dir, ".trash/Diary.md"), "x\n");
    await fs.writeFile(path.join(dir, "shared/plan.md"), "x\n");
    execFileSync("git", ["add", "-f", ".trash/Diary.md", "shared/plan.md"], { cwd: dir });
    execFileSync("git", ["-c", "user.name=Ana", "-c", "user.email=a@x", "commit", "-q", "-m", "both"], { cwd: dir });
    expect((await vault.changes(1))[0].files).toEqual([{ path: "shared/plan.md", change: "added" }]);
  });

  it("of a note made again after it was deleted go back to the first", async () => {
    await vault.write("shared/x.md", "one\n", me);
    await vault.remove("shared/x.md", me);
    await vault.write("shared/x.md", "two\n", me);
    expect((await vault.history("shared/x.md")).map((e) => e.message)).toEqual(["Update shared/x.md", "Delete shared/x.md", "Update shared/x.md"]);
  });

  it("are a note's own, not those of another one that reads the same, also when it was moved and changed at once", async () => {
    const lines = (last: string) => [...Array.from({ length: 9 }, (_, i) => `line ${i}`), last, ""].join("\n");
    await vault.write("shared/a.md", lines("mine"), me);
    await vault.write("people/ana/b.md", lines("hers"), me);
    await fs.rm(path.join(dir, "shared/a.md"));
    await fs.writeFile(path.join(dir, "shared/b.md"), lines("hers"));
    await vault.syncFromDisk();
    const h = await vault.history("shared/b.md");
    expect(h.map((e) => e.message)).toEqual(["Edited in Obsidian", "Update shared/a.md"]);
    expect(await vault.readAt("shared/b.md", h[1].hash)).toBe(lines("mine"));
    await vault.write("shared/c.md", lines("hers"), me);
    expect((await vault.history("shared/c.md")).map((e) => e.message)).toEqual(["Update shared/c.md"]);
  });

  it("stay with a note that is given other capitals, also those git can't fold", async () => {
    for (const p of ["école", "über/a"]) for (const text of ["one", "two"]) await vault.write(`shared/${p}.md`, `${p} ${text}\n`, me);
    await vault.move("shared/école.md", "shared/École.md", me);
    await fs.rename(path.join(dir, "shared/über"), path.join(dir, "shared/Über"));
    await vault.syncFromDisk();
    for (const [was, is, how] of [["école", "École", "Move shared/école.md -> shared/École.md"], ["über/a", "Über/a", "Edited in Obsidian"]]) {
      const h = await vault.history(`shared/${is}.md`, 50, (p) => p.startsWith("shared/"));
      expect(h.map((e) => e.message)).toEqual([how, `Update shared/${was}.md`, `Update shared/${was}.md`]);
      expect(await Promise.all(h.map((e) => vault.readAt(`shared/${is}.md`, e.hash)))).toEqual([`${was} two\n`, `${was} two\n`, `${was} one\n`]);
    }
  });

  it("stay with a note whose new name git was told of before it lost the old one", async () => {
    await vault.write("shared/trip.md", "one\ntwo\nthree\n", me);
    await fs.rename(path.join(dir, "shared/trip.md"), path.join(dir, "shared/journey.md"));
    await vault.write("shared/journey.md", "one\ntwo\nthree\nfour\n", me);
    await vault.syncFromDisk();
    expect((await vault.history("shared/journey.md")).map((e) => e.message)).toEqual(["Update shared/journey.md", "Update shared/trip.md"]);
    // but not when that one is closed to the reader
    expect((await vault.history("shared/journey.md", 50, (p) => p !== "shared/trip.md")).map((e) => e.message)).toEqual(["Update shared/journey.md"]);
  });

  it("leave out those of the notes in a folder that had its name", async () => {
    await vault.write("shared/plans.md/pay.md", "x\n", me);
    await vault.remove("shared/plans.md/pay.md", me);
    await fs.rm(path.join(dir, "shared/plans.md"), { recursive: true, force: true });
    await vault.write("shared/plans.md", "y\n", me);
    expect((await vault.history("shared/plans.md")).map((e) => e.message)).toEqual(["Update shared/plans.md"]);
  });

  it("are found whatever the owner's Git shows them in a log", async () => {
    const git = (args: string[], input?: string) => execFileSync("git", args, { cwd: dir, encoding: "utf8", input }).trim();
    await vault.write("shared/x.md", "one\n", me);
    await vault.move("shared/x.md", "shared/y.md", me);
    // a signed save: with log.showSignature git says what it makes of that, in between the others
    const signature = ["-----BEGIN SSH SIGNATURE-----", "AAAA", "-----END SSH SIGNATURE-----"].join("\n ");
    await vault.write("people/ana/Fire Ben.md", "x\n", me);
    const raw = git(["cat-file", "commit", "HEAD"]).replace(/^committer .*$/m, `$&\ngpgsig ${signature}`);
    git(["update-ref", "HEAD", git(["hash-object", "-t", "commit", "-w", "--stdin"], `${raw}\n`)]);
    await vault.write("shared/y.md", "two\n", me);
    const seen = async () => [await vault.history("shared/y.md"), await vault.changes(4)];
    const plain = await seen();
    expect(plain[1].map((c) => c.message)).toEqual(["Update shared/y.md", "Update people/ana/Fire Ben.md", "Move shared/x.md -> shared/y.md", "Update shared/x.md"]);
    git(["config", "log.showSignature", "true"]);
    git(["config", "log.follow", "true"]);
    expect(await seen()).toEqual(plain);
    expect(await vault.readAt("shared/y.md", plain[0][2].hash)).toBe("one\n");
  });
});

describe("two names that differ in capitals alone", () => {
  it("are two notes or one, whichever the disk says", async () => {
    await vault.write("shared/Ideas.md", "big\n", me);
    const two = !(await fs.stat(path.join(dir, "shared/ideas.md")).then(() => true, () => false));
    const names = () => vault.list().map((n) => n.path).filter((p) => p !== "shared/Welcome.md");
    const text = (p: string) => fs.readFile(path.join(dir, p), "utf8");
    if (two) {
      await vault.write("shared/ideas.md", "small\n", me);
      await expect(vault.move("shared/ideas.md", "shared/Ideas.md", me)).rejects.toMatchObject({ status: 409 });
      await vault.move("shared/ideas.md", "shared/x.md", me);
      expect(names()).toEqual(["shared/Ideas.md", "shared/x.md"]);
      expect([await text("shared/Ideas.md"), await text("shared/x.md")]).toEqual(["big\n", "small\n"]);
    } else {
      await vault.move("shared/Ideas.md", "shared/ideas.md", me);
      expect(names()).toEqual(["shared/ideas.md"]);
    }
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" })).toBe("");
  });

  it("and one name is only given to one of two notes moved to it at the same moment", async () => {
    for (const n of ["a", "b"]) await vault.write(`shared/${n}.md`, `${n}\n`, me);
    const moved = await Promise.allSettled(["a", "b"].map((n) => vault.move(`shared/${n}.md`, "shared/c.md", me)));
    expect(moved.map((m) => m.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await fs.readdir(path.join(dir, "shared"))).filter((n) => /^[abc]\.md$/.test(n))).toHaveLength(2);
  });
});

describe("a note whose accents are written apart on the disk", () => {
  it("has one name after opening the notes again and after an edit outside", async () => {
    const apart = "shared/Café.md".normalize("NFD");
    await fs.mkdir(path.join(dir, "shared"), { recursive: true });
    await fs.writeFile(path.join(dir, apart), "one\n");
    await vault.syncFromDisk();
    const names = () => vault.list().map((n) => n.path).filter((p) => /caf/i.test(p));
    const [name] = names();
    await vault.reindex();
    expect(names()).toEqual([name]);
    await fs.writeFile(path.join(dir, apart), "two\n");
    await vault.syncFromDisk();
    expect(names()).toEqual([name]);
  });
});

describe("a path as the disk spells it", () => {
  it("is found whichever way it's written, and a new one keeps its name", async () => {
    await vault.write("shared/Trip Plan.md", "x", me);
    expect(vault.onDisk("shared/Trip Plan.md")).toBe("shared/Trip Plan.md");
    expect(vault.onDisk("shared/Not There/New.md")).toBe("shared/Not There/New.md");
    expect(vault.onDisk("Else/New.md")).toBe("Else/New.md");
    expect(() => vault.onDisk("../x.md")).toThrow();
    expect(() => vault.onDisk("shared/.git/x.md")).toThrow();
    // longer than a disk takes: refused before anything looks for it
    expect(() => vault.onDisk(`${"a/".repeat(1_000_000)}x.md`)).toThrow("invalid path");
    expect(vault.onDisk(`${"a/".repeat(500)}x.md`)).toBe(`${"a/".repeat(500)}x.md`);
    // two files where capitals count, one where they don't
    const one = await fs.stat(path.join(dir, "SHARED")).then(() => true, () => false);
    expect(vault.onDisk("SHARED/trip plan.md")).toBe(one ? "shared/Trip Plan.md" : "SHARED/trip plan.md");
    expect(vault.onDisk("SHARED/New.md")).toBe(one ? "shared/New.md" : "SHARED/New.md");
  });

  it("goes by the note a link leads to, unless that's outside, and by its own words when the disk is gone", async (t) => {
    if (process.platform === "win32") return t.skip(); // making links there takes extra rights
    await vault.write("shared/Trip Plan.md", "x", me);
    await fs.symlink(path.join(dir, "shared"), path.join(dir, "again"));
    await fs.symlink(os.tmpdir(), path.join(dir, "outside"));
    expect(vault.onDisk("again/Trip Plan.md")).toBe("shared/Trip Plan.md");
    expect(vault.onDisk("outside/x.md")).toBe("outside/x.md");
    await fs.rm(dir, { recursive: true, force: true });
    expect(vault.onDisk("shared/Trip Plan.md")).toBe("shared/Trip Plan.md");
  });
});
