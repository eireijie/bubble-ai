import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { OUTSIDE_AUTHOR, Vault, fillFrontmatter, guessType, linkResolver, parseNote, parseSearch, rewriteLinks } from "../src/index.ts";

const me = { name: "Tester", email: "t@example.com" };
let dir: string;
let vault: Vault;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-vault-"));
  vault = new Vault(dir, new Database(":memory:"));
  await vault.init();
});
// (on Windows a folder can't go while a program that's just ending still uses it)
afterEach(async () => {
  await vault.drain();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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

  it("keeps what's written meanwhile in a note that's moved, and in those that link to it", async () => {
    await vault.write("shared/Middle.md", "# Middle\n\nThis is [[Middle]].\n", me);
    for (const n of ["One", "Two", "Three"]) await vault.write(`shared/${n}.md`, "See [[Middle]].\n", me);
    const mayEdit = new Set(["shared/One.md", "shared/Two.md", "shared/Three.md"]);
    const add = (p: string, text: string) => writeFileSync(path.join(dir, p), `${readFileSync(path.join(dir, p), "utf8")}${text}\n`);
    const real = (vault as any).saving.bind(vault);
    // the look at which notes link to it is over, and it's about to move
    const spy = vi.spyOn(vault as any, "saving").mockImplementationOnce((paths: unknown, act: unknown) => {
      spy.mockRestore();
      add("shared/Middle.md", "A line of its own.");
      add("shared/One.md", "A line for One.");
      // not theirs to change any more, and gone
      writeFileSync(path.join(dir, "shared/Two.md"), "Another note, with [[Middle]] in it.\n");
      mayEdit.delete("shared/Two.md");
      rmSync(path.join(dir, "shared/Three.md"));
      return real(paths, act);
    });
    const { relinked, notRelinked } = await vault.move("shared/Middle.md", "shared/Centre.md", me, { relink: (p) => mayEdit.has(p) });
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

  it("keeps the accents of a moved note that isn't in UTF-8, with the links in it as they were", async () => {
    const old = Buffer.from("# Menu\n\nThe caf\u00e9 is on [[Menu]].\n", "latin1");
    await vault.write("shared/Menu.md", "# Menu\n\nThis is [[Menu]].\n", me);
    await fs.writeFile(path.join(dir, "shared/Menu.md"), old);
    await vault.move("shared/Menu.md", "shared/Card.md", me);
    expect((await fs.readFile(path.join(dir, "shared/Card.md"))).equals(old)).toBe(true);
  });

  it("links two mentions in a note at once", async () => {
    for (const n of ["Alpha", "Beta"]) await vault.write(`shared/${n}.md`, `# ${n}\n`, me);
    await vault.write("shared/Talk.md", "On Alpha and Beta.\n", me);
    await Promise.all(["Alpha", "Beta"].map((n) => vault.linkMention("shared/Talk.md", `shared/${n}.md`, me)));
    expect((await vault.read("shared/Talk.md")).content).toBe("On [[Alpha]] and [[Beta]].\n");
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
    await expect(vault.save("shared/Taken.md", "# Mine\n", me)).rejects.toMatchObject({ status: 409 });
    expect((await vault.read("shared/Taken.md")).content).toBe("# Taken\n");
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

  it("says when a note is about to be made, and not for a save that's refused", async () => {
    const made: string[] = [];
    vault.making = (p) => void made.push(p);
    const { version } = await vault.write("shared/a.md", "one", me);
    await vault.write("shared/a.md", "two", me);
    await vault.remove("shared/a.md", me);
    // somebody still had it open
    await expect(vault.write("shared/a.md", "three", me, undefined, { ifVersion: version })).rejects.toMatchObject({ status: 404 });
    expect(made).toEqual(["shared/a.md"]);
    // two at once: one makes it, the other is told
    const both = await Promise.allSettled(["x", "y"].map((w) => vault.write("shared/b.md", w, me, undefined, { ifVersion: 0 })));
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("can't tell whose a name was while git is kept out", async () => {
    await vault.write("shared/a.md", "one", me);
    await fs.writeFile(path.join(dir, ".git/index.lock"), "");
    await vault.move("shared/a.md", "shared/b.md", me);
    expect(await vault.hadName([], "shared/b.md")).toEqual({ others: true, last: "another" });
    await fs.rm(path.join(dir, ".git/index.lock"));
    await vault.drain();
    expect(await vault.hadName(["shared/a.md"], "shared/b.md")).toEqual({ others: false, last: "itself", elsewhere: false });
  }, 60_000);

  it("has what goes with the renaming done around it, or not at all", async () => {
    await vault.write("shared/a.md", "a", me);
    const there = () => vault.list().map((n) => n.path).filter((p) => p !== "shared/Welcome.md");
    await expect(vault.move("shared/a.md", "shared/b.md", me, { around: () => { throw new Error("no"); } })).rejects.toThrow("no");
    // the database can be full once the note has its new name
    await expect(vault.move("shared/a.md", "shared/b.md", me, { around: (rename) => { rename(); throw new Error("full"); } })).rejects.toThrow("full");
    expect(there()).toEqual(["shared/a.md"]);
    expect(await fs.readFile(path.join(dir, "shared/a.md"), "utf8")).toBe("a");
    expect(gitOut(dir, "status", "--porcelain")).toBe("");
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
    const opened: Vault[] = [];
    try {
      await put(root, ".obsidian/app.json", '{"theme":"mine"}');
      await put(root, ".obsidian/plugins/thing/README.md", "# plugin readme");
      await put(root, ".trash/old.md", "# thrown away");
      await put(root, "Daily/2026-01-01.md", "# New year\nlinks to [[Ideas]]");
      await put(root, "Ideas.md", "# Ideas\nunicornlantern");
      await put(root, "Attachments/pic.png", "not really a png");
      const v = new Vault(root, new Database(":memory:"));
      opened.push(v);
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
      opened.push(new Vault(root, new Database(":memory:")));
      await opened[1].init();
      expect(gitOut(root, "rev-parse", "HEAD")).toBe(head);
    } finally {
      for (const v of opened) await v.drain(); // Windows keeps a folder a git program is in
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("keeps the history of a folder that is already a git repository", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-obsidian-"));
    const opened: Vault[] = [];
    try {
      gitOut(root, "init", "-q");
      await put(root, "note.md", "# Mine");
      await put(root, ".gitignore", "secret/");
      gitOut(root, "add", "-A");
      gitOut(root, "-c", "user.name=Me", "-c", "user.email=me@example.com", "commit", "-q", "-m", "my own commit");
      const v = new Vault(root, new Database(":memory:"));
      opened.push(v);
      await v.init();
      expect(gitOut(root, "log", "--format=%s")).toBe("Keep Obsidian settings and trash out of memory\nmy own commit");
      expect(await fs.readFile(path.join(root, ".gitignore"), "utf8")).toBe("secret/\n.obsidian/\n.trash/\n");
      expect((await v.history("note.md"))[0].author).toBe("Me");
    } finally {
      for (const v of opened) await v.drain();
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

describe("a vault that git lost something of", { timeout: 60_000 }, () => {
  const file = (name: string) => {
    const id = gitOut(dir, "rev-parse", name);
    return path.join(dir, ".git", "objects", id.slice(0, 2), id.slice(2));
  };
  const lose = async (...names: string[]) => {
    for (const f of names.map(file)) await fs.rm(f, { force: true });
  };
  const reopened = async () => {
    vault = new Vault(dir, new Database(":memory:"));
    Object.assign(vault, { patience: 1 });
    await vault.init();
    await vault.drain();
  };
  const head = () => gitOut(dir, "rev-parse", "HEAD");
  const said = () => gitOut(dir, "log", "--format=%an: %s").split("\n");
  /** Nothing in its history is missing, and nothing is left to save. */
  const whole = () => {
    gitOut(dir, "rev-list", "--objects", "--quiet", "HEAD");
    expect(gitOut(dir, "status", "--porcelain")).toBe("");
  };

  it("gets the newest save back exactly as it was, and has what couldn't be saved since", async () => {
    await vault.write("shared/a.md", "one\n", me);
    await vault.write("shared/gone.md", "bye\n", me);
    await vault.move("shared/a.md", "shared/b.md", me);
    const newest = head();
    // what went in the real ones: the newest commit, and the folders and words only it had
    await lose("HEAD:shared/b.md", "HEAD:shared", "HEAD^{tree}", "HEAD");
    // refused, but on the disk by then
    await expect(vault.write("shared/c.md", "new\n", me)).rejects.toThrow();
    await expect(vault.remove("shared/gone.md", me)).rejects.toThrow();
    await put(dir, ".git/index.lock", ""); // from one that broke off

    await reopened();
    whole();
    expect(gitOut(dir, "rev-parse", "HEAD~1")).toBe(newest);
    expect(said().slice(0, 3)).toEqual(["Bubble AI: Save again what was lost from the history", "Tester: Move shared/a.md -> shared/b.md", "Tester: Update shared/gone.md"]);
    expect(vault.list().map((n) => n.path)).toEqual(["shared/b.md", "shared/c.md"]);
    await vault.write("shared/b.md", "two\n", me);
    expect((await vault.history("shared/b.md")).map((h) => h.author)).toEqual(["Tester", "Tester", "Tester"]);
  });

  it("gets a note's words back from the note, and loses none of the saves since", async () => {
    await vault.write("shared/a.md", "one\n", me);
    await vault.write("people/b.md", "two\n", me);
    await vault.write("people/c.md", "three\n", me);
    const newest = head();
    await lose("HEAD:shared/a.md", "HEAD:.gitignore");
    await reopened();
    whole();
    expect(head()).toBe(newest);

    // the note reads differently by now, and a power cut left a folder's record empty
    const folder = file("HEAD:people");
    await lose("HEAD:shared/a.md");
    await fs.rm(folder);
    await fs.writeFile(folder, "");
    await put(dir, "shared/a.md", "five\n");
    await reopened();
    expect(gitOut(dir, "rev-parse", "HEAD~1")).toBe(newest);
    expect(gitOut(dir, "status", "--porcelain")).toBe("");
    await vault.write("people/d.md", "six\n", me);
    expect(gitOut(dir, "ls-tree", "-r", "--name-only", "HEAD~2").split("\n")).toEqual([".gitignore", "people/b.md", "people/c.md", "shared/a.md"]);
  });

  it("takes no words from where a link leads", async (t) => {
    if (process.platform === "win32") return t.skip(); // (making links takes rights there)
    const out = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-out-"));
    try {
      await vault.write("shared/in/a.md", "one\n", me);
      const id = gitOut(dir, "rev-parse", "HEAD:shared/in/a.md");
      await lose("HEAD:shared/in/a.md");
      await fs.rename(path.join(dir, "shared/in"), path.join(out, "in"));
      await fs.symlink(path.join(out, "in"), path.join(dir, "shared/in"));
      await reopened();
      expect(() => gitOut(dir, "cat-file", "-e", id)).toThrow();
      await vault.write("shared/b.md", "two\n", me);
      expect(said()[0]).toBe("Tester: Update shared/b.md");
    } finally {
      await fs.rm(out, { recursive: true, force: true });
    }
  });

  it("gets words back that were noted for a save that never came", async () => {
    await vault.write("shared/a.md", "one\n", me);
    await put(dir, "shared/a.md", "two\n");
    gitOut(dir, "add", "-A");
    const id = gitOut(dir, "rev-parse", ":shared/a.md");
    // (long enough ago that git takes the file for the one it knows)
    await new Promise((r) => setTimeout(r, 1100));
    gitOut(dir, "status");
    await fs.rm(path.join(dir, ".git", "objects", id.slice(0, 2), id.slice(2)));
    await reopened();
    whole();
    expect(said()[0]).toBe("Bubble AI: Save again what was lost from the history");
    expect((await vault.history("shared/a.md")).length).toBe(2);
  });

  it("gets a save from the middle of its history back, while others go on", async () => {
    for (const n of ["one", "two", "three"]) await vault.write(`shared/${n}.md`, `${n}\n`, me);
    const newest = head();
    await lose("HEAD~1^{tree}", "HEAD~1");
    await expect(vault.history("shared/one.md")).rejects.toThrow();
    vault = new Vault(dir, new Database(":memory:"));
    await vault.init();
    await vault.write("shared/four.md", "four\n", me);
    await vault.drain();
    whole();
    expect(gitOut(dir, "rev-parse", "HEAD~1")).toBe(newest);
    expect(await vault.history("shared/one.md")).toHaveLength(1);
  });

  it("gets saves back that were followed by another one to the same note, or by its end", async () => {
    await vault.write("shared/log.md", "one\n", me);
    await vault.append("shared/log.md", "two\n", me);
    await vault.append("shared/log.md", "three\n", me);
    await vault.write("shared/short.md", "four\n", me);
    const newest = head();
    // in the middle the words are still there, and the newest note is deleted while nothing can be saved
    await lose("HEAD~2^{tree}", "HEAD~2", "HEAD:shared", "HEAD^{tree}", "HEAD");
    await expect(vault.remove("shared/short.md", me)).rejects.toThrow();
    await reopened();
    whole();
    expect(gitOut(dir, "rev-parse", "HEAD~1")).toBe(newest);
    expect(await vault.pathsEver()).toContain("shared/short.md");
    expect(await vault.history("shared/log.md")).toHaveLength(3);
    const [, two] = await vault.history("shared/log.md");
    expect(await vault.readAt("shared/log.md", two.hash)).toBe("one\ntwo\n");
  });

  it("makes git's index anew when a power cut damaged it, wherever that was, and what's staged in a good one stays", async () => {
    await vault.write("shared/a.md", "one\n", me);
    const index = path.join(dir, ".git", "index");
    for (const [n, size] of [0, 5, 0.3, 0.5, 0.8, 0.99, 1].entries()) {
      const newest = head();
      const good = await fs.readFile(index);
      // cut off somewhere, or the end of it never written
      await fs.writeFile(index, size === 1 ? Buffer.concat([good.subarray(0, good.length >> 1), Buffer.alloc(good.length >> 1)]) : good.subarray(0, size < 1 ? Math.floor(good.length * size) : size));
      await put(dir, "shared/b.md", `${n}\n`); // from a save that was refused
      await reopened();
      whole();
      expect(gitOut(dir, "rev-parse", "HEAD~1"), `${size}`).toBe(newest);
      await vault.write("shared/a.md", `${n}\n`, me);
      expect(said()[0]).toBe("Tester: Update shared/a.md");
    }
    await put(dir, "shared/c.md", "mine\n");
    gitOut(dir, "add", "shared/c.md");
    await fs.rm(path.join(dir, "shared/c.md"));
    await reopened();
    expect(gitOut(dir, "show", ":shared/c.md")).toBe("mine");
  });

  it("leaves a good index that was written without a checksum as it is", async () => {
    await vault.write("shared/a.md", "one\n", me);
    await put(dir, "shared/c.md", "mine\n");
    // by a git that's set to it: nothing here says so
    execFileSync("git", ["-c", "index.skipHash=true", "add", "shared/c.md"], { cwd: dir });
    const index = path.join(dir, ".git", "index");
    expect((await fs.readFile(index)).subarray(-20).some(Boolean)).toBe(false);
    await fs.rm(path.join(dir, "shared/c.md"));
    await reopened();
    expect(existsSync(`${index}.damaged`)).toBe(false);
    expect(gitOut(dir, "show", ":shared/c.md")).toBe("mine");
  });

  it("makes git's index anew when a part of it that's kept in another file is gone", async () => {
    await vault.write("shared/a.md", "one\n", me);
    gitOut(dir, "config", "core.splitIndex", "true");
    gitOut(dir, "update-index", "--split-index");
    const parts = (await fs.readdir(path.join(dir, ".git"))).filter((f) => f.startsWith("sharedindex."));
    expect(parts.length).toBeGreaterThan(0);
    for (const f of parts) await fs.rm(path.join(dir, ".git", f), { force: true });
    await reopened();
    await vault.write("shared/b.md", "two\n", me);
    whole();
    expect(said()[0]).toBe("Tester: Update shared/b.md");
  });

  it("leaves a good index as it is when git couldn't open it for a moment", async () => {
    await vault.write("shared/a.md", "one\n", me);
    await put(dir, "shared/c.md", "mine\n");
    gitOut(dir, "add", "shared/c.md");
    await fs.rm(path.join(dir, "shared/c.md"));
    const next = new Vault(dir, new Database(":memory:"));
    const { runs } = next as unknown as { runs: (args: string[], opts?: object) => Promise<string> };
    let refused = 0;
    Object.assign(next, { patience: 1, runs: async (args: string[], opts?: object) => {
      if (args.includes("ls-files") && refused++ < 2) throw Object.assign(new Error("index file open failed: Permission denied"), { code: 128 });
      return runs(args, opts);
    } });
    await next.init();
    await next.drain();
    expect(refused).toBeGreaterThan(2);
    expect(existsSync(path.join(dir, ".git", "index.damaged"))).toBe(false);
    expect(gitOut(dir, "show", ":shared/c.md")).toBe("mine");
  });

  it("doesn't look again for what couldn't be found, however long ago that was", async () => {
    await vault.write("shared/a.md", "one\n", me);
    await vault.write("shared/a.md", "two\n", me);
    await lose(gitOut(dir, "rev-list", "--max-parents=0", "HEAD"));
    await reopened();
    const mark = path.join(dir, ".git", "lost-to-bubble");
    const long = new Date(Date.now() - 3600_000);
    await fs.utimes(mark, long, long);
    await reopened();
    expect((await fs.stat(mark)).mtimeMs).toBeCloseTo(long.getTime(), -3);
  });

  it("says a save failed when git's index is damaged, and doesn't wait for that to pass", async () => {
    for (const n of ["a", "b", "c"]) await vault.write(`shared/${n}.md`, `${n}\n`, me);
    const index = path.join(dir, ".git", "index");
    const good = await fs.readFile(index);
    await fs.writeFile(index, good.subarray(0, good.length >> 1));
    await expect(vault.write("shared/d.md", "d\n", me)).rejects.toThrow();
    await reopened();
    whole();
    expect(vault.list().map((n) => n.path)).toContain("shared/d.md");
  });

  // two saves right after each other, and what they do to a note
  const pairs: [string, (() => Promise<unknown>)[]][] = [
    ["edited outside twice", ["two\n", "three\n"].map((text) => async () => (await put(dir, "shared/log.md", text), vault.syncFromDisk()))],
    ["saved twice under a name of its own", ["two\n", "three\n"].map((text) => () => vault.write("shared/log.md", text, me, "Remember: it"))],
    ["renamed, then changed", [() => vault.move("shared/log.md", "shared/new/log.md", me), () => vault.write("shared/new/log.md", "two\n", me)]],
    ["deleted, then made anew", [() => vault.remove("shared/log.md", me), () => vault.write("shared/log.md", "two\n", me)]],
  ];
  it.each(pairs)("gets back the first of two saves: %s", async (_, [first, second]) => {
    await vault.write("shared/a.md", "a\n", me);
    await vault.write("shared/log.md", "one\n", me);
    // in the middle
    await first();
    const middle = head();
    await second();
    const newest = head();
    await lose(...["shared/new", "shared"].filter((d) => gitOut(dir, "ls-tree", "-d", "--name-only", middle, d)).map((d) => `${middle}:${d}`), `${middle}^{tree}`, middle);
    await reopened();
    whole();
    expect(head()).toBe(newest);
  });

  it("knows the names of notes that were there while saves were refused", async () => {
    await vault.write("shared/a.md", "one\n", me);
    await lose("HEAD:shared", "HEAD^{tree}", "HEAD");
    await expect(vault.write("shared/cuts.md", "two\n", me)).rejects.toThrow();
    await expect(vault.remove("shared/cuts.md", me)).rejects.toThrow();
    const db = (vault as unknown as { db: Database.Database }).db;
    vault = new Vault(dir, db);
    Object.assign(vault, { patience: 1 });
    await vault.init();
    await vault.drain();
    whole();
    expect(await vault.pathsEver()).toEqual(expect.arrayContaining(["shared/a.md", "shared/cuts.md"]));
    expect(await vault.hadName(["shared/cuts.md"], "shared/a.md")).toEqual({ others: true, last: "another" });
  });

  it("sees what's gone also where git's own list of commits still names it", async () => {
    await vault.write("shared/a.md", "one\n", me);
    await vault.write("shared/b.md", "two\n", me);
    await vault.write("shared/c.md", "three\n", me);
    const newest = head();
    gitOut(dir, "commit-graph", "write", "--reachable");
    await lose("HEAD");
    await reopened();
    whole();
    expect(head()).toBe(newest);
    await lose("HEAD~1:shared", "HEAD~1^{tree}", "HEAD~1");
    await reopened();
    whole();
    expect(head()).toBe(newest);
    // only which files were in it
    await lose("HEAD~1^{tree}");
    await reopened();
    whole();
  });

  it("never drops a save from the history: one that can't be made again keeps others out, as names in it may be closed", async () => {
    await vault.write("shared/a.md", "one\n", me);
    await vault.write("shared/a.md", "two\n", me, "Two lines\n\nin its name");
    const newest = head();
    const commit = file("HEAD");
    const kept = await fs.readFile(commit);
    await fs.rm(commit);
    await reopened();
    expect(head()).toBe(newest);
    expect((await vault.read("shared/a.md")).content).toBe("two\n");
    await expect(vault.write("shared/b.md", "three\n", me)).rejects.toThrow();
    await expect(vault.pathsEver()).rejects.toThrow();
    // and goes on from there once it's back (it was on another disk, or only locked)
    await fs.writeFile(commit, kept);
    await reopened();
    await vault.syncFromDisk();
    whole();
    expect(gitOut(dir, "merge-base", "--is-ancestor", newest, "HEAD")).toBe("");
    expect(vault.list().map((n) => n.path)).toEqual(["shared/a.md", "shared/b.md"]);
  });

  it("stays as it is when nothing's lost", async () => {
    await vault.write("shared/a.md", "one\n", me);
    await put(dir, "shared/b.md", "outside\n");
    const newest = head();
    await reopened();
    expect(head()).toBe(newest);
    expect(await vault.syncFromDisk()).toBe(1);
    expect(said()[0]).toBe("Edited in Obsidian: Edited in Obsidian");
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

describe("a note renamed outside by its capitals", () => {
  it("keeps its history under the new name, and is one note after opening them again", async () => {
    for (const p of ["shared/soup.md", "shared/plans/a.md"]) await vault.write(p, "one\n", me);
    await fs.rename(path.join(dir, "shared/soup.md"), path.join(dir, "shared/Soup.md"));
    await fs.rename(path.join(dir, "shared/plans"), path.join(dir, "shared/Plans"));
    const names = () => vault.list().map((n) => n.path).filter((p) => /soup|plans/i.test(p));
    for (const open of [() => vault.syncFromDisk(), () => vault.init()]) {
      await open();
      expect(names()).toEqual(["shared/Plans/a.md", "shared/Soup.md"]);
    }
    expect((await vault.history("shared/Soup.md")).map((e) => e.message)).toEqual(["Renamed in Obsidian", "Update shared/soup.md"].map((m) => (m.startsWith("Renamed") ? expect.stringMatching(/in Obsidian$/) : m)));
    await vault.write("shared/Soup.md", "two\n", me);
    await vault.remove("shared/Plans/a.md", me);
    expect(await vault.syncFromDisk()).toBe(0);
    expect(names()).toEqual(["shared/Soup.md"]);
    expect((await vault.history("shared/Soup.md")).length).toBe(3);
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

  it("tell it in between when notes are saved without a pause", async () => {
    const onChange = vi.fn();
    const stop = vault.watch({ debounceMs: 400, intervalMs: 600_000, onChange });
    let on = true;
    const saving = (async () => {
      for (let i = 0; on; i++) await vault.write("shared/busy.md", `# Busy\n\n${i}\n`, me);
    })();
    try {
      await until(() => onChange.mock.calls.length > 1);
    } finally {
      on = false;
      await saving;
      stop();
    }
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
    // put into the folder by hand and moved before git saw it
    await fs.writeFile(path.join(dir, "people/ana/Divorce.md"), "x\n");
    await vault.move("people/ana/Divorce.md", "shared/Recipe.md", me);
    expect((await vault.history("shared/Recipe.md", 50, open)).map((e) => e.message)).toEqual(["Update shared/Recipe.md"]);
    expect((await vault.changes(1))[0].files).toEqual([{ path: "shared/Recipe.md", change: "added" }]);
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

  it("are its own when a folder gets other capitals and two notes in it read the same", async () => {
    await vault.write("shared/cooking/x/README.md", "x first\n", me);
    await vault.write("shared/cooking/x/README.md", "same\n", me);
    await vault.write("shared/cooking/y/README.md", "y first\n", me);
    await vault.write("shared/cooking/y/README.md", "same\n", me);
    if (!(await fs.stat(path.join(dir, "SHARED")).catch(() => null))) return; // two folders here
    await vault.respell({ from: "shared/cooking", to: "shared/Cooking" }, me);
    const texts = async (p: string) => Promise.all((await vault.history(p)).map((h) => vault.readAt(p, h.hash)));
    expect(await texts("shared/Cooking/x/README.md")).toEqual(["same\n", "same\n", "x first\n"]);
    expect(await texts("shared/Cooking/y/README.md")).toEqual(["same\n", "same\n", "y first\n"]);
  });

  it("aren't those of a note it was copied from, once that one is deleted or moved", async () => {
    for (const n of ["old", "older"]) for (const text of ["Ben is let go in May\n", `# Plan ${n}\n\nnothing yet\n`]) await vault.write(`shared/${n}.md`, text, me);
    for (const n of ["old", "older"]) await vault.write(`shared/from ${n}.md`, `# Plan ${n}\n\nnothing yet\n`, me);
    await vault.remove("shared/old.md", me);
    await vault.move("shared/older.md", "people/ana/older.md", me);
    for (const n of ["old", "older"]) expect((await vault.history(`shared/from ${n}.md`)).map((h) => h.message), n).toEqual([`Update shared/from ${n}.md`]);
  });

  it("stay with a note that is given other capitals, also those git can't fold", async () => {
    for (const p of ["école", "über/a"]) for (const text of ["one", "two"]) await vault.write(`shared/${p}.md`, `${p} ${text}\n`, me);
    await vault.move("shared/école.md", "shared/École.md", me);
    await fs.rename(path.join(dir, "shared/über"), path.join(dir, "shared/Über"));
    await vault.syncFromDisk();
    // to a disk that tells capitals apart it's a file gone and another come, like any other name
    const same = await fs.stat(path.join(dir, ".GIT")).then(() => true, () => false);
    for (const [was, is, how] of [["école", "École", "Move shared/école.md -> shared/École.md"], ["über/a", "Über/a", same ? "Renamed in Obsidian" : "Edited in Obsidian"]]) {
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
    expect((await vault.history("shared/journey.md")).map((e) => e.message)).toEqual(["Update shared/journey.md", "Edited in Obsidian", "Update shared/trip.md"]);
    // but not when that one is closed to the reader
    expect((await vault.history("shared/journey.md", 50, (p) => p !== "shared/trip.md")).map((e) => e.message)).toEqual(["Update shared/journey.md", "Edited in Obsidian"]);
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

// (many Git commands each, and a busy machine takes its time for those)
describe("saves and changes outside that meet", { timeout: process.platform === "win32" ? 240_000 : 60_000 }, () => {
  it("are in order after a note was made and deleted at the same moment", async () => {
    for (let i = 0; i < 4; i++) await Promise.all([vault.write(`shared/n${i}.md`, "x\n", me), vault.remove(`shared/n${i}.md`, me).catch((e) => e)]);
    await vault.syncFromDisk();
    const there = (await fs.readdir(path.join(dir, "shared"))).filter((n) => /^n\d/.test(n)).map((n) => `shared/${n}`);
    expect(vault.list().map((n) => n.path).filter((p) => /\/n\d/.test(p))).toEqual(there);
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" })).toBe("");
  });

  const ana = { name: "Ana", email: "ana@example.com" };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const abs = (p: string) => path.join(dir, p);
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=Hand", "-c", "user.email=h@example.com", "-c", "core.quotepath=false", ...a], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const notes = (list: string[]) => list.map((f) => f.normalize("NFC")).filter((f) => f.endsWith(".md")).sort();
  /** Whether names in other capitals are one file on this disk. */
  const folds = () => fs.stat(abs(".GIT")).then(() => true, () => false);
  /** Every note there is once: on the disk, in the list and in git, with nothing left to save. */
  async function agree() {
    await vault.syncFromDisk();
    const disk = notes((await fs.readdir(dir, { recursive: true })).map((f) => f.split(path.sep).join("/")).filter((f) => !f.startsWith(".")));
    expect(notes(vault.list().map((n) => n.path))).toEqual(disk);
    expect(notes(git("ls-tree", "-r", "-z", "--name-only", "HEAD").split("\0"))).toEqual(disk);
    expect(git("status", "--porcelain", "-uall")).toBe("");
    // and no entry in History about nothing
    expect(git("log", "--no-merges", "--name-only", "--format=@%an: %s").split("@").slice(1).filter((c) => c.trim().split("\n").length < 2)).toEqual([]);
  }

  it("a note moved, and moved again or deleted at once, is saved each time, and nothing stays half done", async () => {
    let n = 0;
    for (const second of ["move", "delete"]) for (const ms of [8, 16, 24, 32]) {
      const [a, b, c] = ["a", "b", "c"].map((x) => `shared/${x}${++n}.md`);
      await vault.write(a, `words of ${a}\n`, ana);
      await Promise.all([vault.move(a, b, ana), wait(ms).then(async () => void (second === "move" ? await vault.move(b, c, me) : await vault.remove(b, me)))]);
      const last = (await vault.changes(2)).map((x) => [x.author, x.message]);
      expect(last).toEqual([["Tester", second === "move" ? `Move ${b} -> ${c}` : `Delete ${b}`], ["Ana", `Move ${a} -> ${b}`]]);
      if (second === "move") expect((await vault.history(c)).map((h) => h.message)).toEqual([`Move ${b} -> ${c}`, `Move ${a} -> ${b}`, `Update ${a}`]);
      // what comes from outside still comes in
      await fs.writeFile(abs(`shared/outside${n}.md`), "from Obsidian\n");
      await agree();
    }
  });

  it("a vault an earlier version left stuck gets going again", async () => {
    await vault.write("shared/a.md", "one\n", me);
    await fs.rm(abs("shared/a.md"));
    git("rm", "-q", "--cached", "--", "shared/a.md");
    await fs.writeFile(abs("shared/outside.md"), "from Obsidian\n");
    vault = new Vault(dir, new Database(":memory:"));
    await vault.init();
    await agree();
    expect(vault.list().map((n) => n.path)).toEqual(["shared/outside.md"]);
  });

  it("opens, whatever lies ready in git for a note renamed by its capitals", async () => {
    if (!(await folds())) return;
    await vault.write("shared/soup.md", "one\n", me);
    await fs.writeFile(abs("shared/soup.md"), "two\n");
    git("add", "shared/soup.md");
    await fs.writeFile(abs("shared/soup.md"), "three\n");
    await fs.rename(abs("shared/soup.md"), abs("shared/Soup.md"));
    vault = new Vault(dir, new Database(":memory:"));
    await vault.init();
    await agree();
    expect((await vault.history("shared/Soup.md")).at(-1)?.message).toBe("Update shared/soup.md");
  });

  it("everybody's words stay under their own name", async () => {
    const last = async (n: number) => (await vault.changes(n)).map((c) => [c.author, c.files.map((f) => f.path)]);
    // written outside and staged there, then something else is saved in the app: that stays staged, for them to commit
    await vault.write("shared/soup.md", "one\n", me);
    await fs.writeFile(abs("shared/theirs.md"), "staged outside\n");
    git("add", "shared/theirs.md");
    await vault.write("shared/soup.md", "two\n", ana);
    expect(await last(2)).toEqual([["Ana", ["shared/soup.md"]], [me.name, ["shared/soup.md"]]]);
    expect(git("diff", "--cached", "--name-only").trim()).toBe("shared/theirs.md");
    // staged outside in the very note that's saved: their words first
    await fs.writeFile(abs("shared/soup.md"), "two\nadded outside\n");
    git("add", "shared/soup.md");
    await vault.append("shared/soup.md", "added by Ana", ana);
    expect(await last(2)).toEqual([["Ana", ["shared/soup.md"]], [OUTSIDE_AUTHOR.name, ["shared/soup.md"]]]);
    expect((await vault.blame("shared/soup.md")).map((b) => [b.author, b.lines])).toEqual([["Ana", ["two"]], [OUTSIDE_AUTHOR.name, ["added outside"]], ["Ana", ["added by Ana"]]]);
    await agree();
    expect(await last(1)).toEqual([[OUTSIDE_AUTHOR.name, ["shared/theirs.md"]]]);
    // saved in the app just as a look at the disk takes in what's new there
    await fs.writeFile(abs("shared/soup.md"), "five, outside\n");
    const inside = vault as unknown as { stage(files: string[]): Promise<void> };
    const stage = inside.stage.bind(vault);
    let meeting: Promise<unknown> | undefined;
    inside.stage = (files) => {
      meeting ??= vault.write("shared/soup.md", "six, by Ana\n", ana);
      return stage(files);
    };
    await vault.syncFromDisk();
    await meeting;
    inside.stage = stage;
    await agree();
    expect((await vault.history("shared/soup.md"))[0].author).toBe("Ana");
  });

  it("a save is Ana's, whatever is changed outside right after it", async () => {
    await vault.write("shared/soup.md", "one\n", me);
    const saving = vault.write("shared/soup.md", "three, by Ana\n", ana);
    await fs.writeFile(abs("shared/soup.md"), "four, outside\n");
    await saving;
    await agree();
    const [now, before] = await vault.history("shared/soup.md");
    expect([now.author, before.author]).toEqual([OUTSIDE_AUTHOR.name, "Ana"]);
    expect(await vault.readAt("shared/soup.md", before.hash)).toBe("three, by Ana\n");
    expect(vault.search("outside").map((h) => h.path)).toContain("shared/soup.md");
  });

  it("a folder that gets other capitals in the app takes only names along", async () => {
    if (!(await folds())) return;
    for (const n of ["a", "b", "d"]) await vault.write(`shared/plans/${n}.md`, `${n}\n`, ana);
    await fs.writeFile(abs("shared/plans/a.md"), "changed in Obsidian\n");
    await fs.writeFile(abs("shared/plans/new.md"), "new in Obsidian\n");
    await fs.rm(abs("shared/plans/d.md"));
    await vault.respell({ from: "shared/plans", to: "shared/Plans" }, ana);
    const [mine] = await vault.changes(1);
    expect(mine.files.map((f) => f.path).sort()).toEqual(["shared/Plans/a.md", "shared/Plans/b.md", "shared/Plans/d.md"]);
    await agree();
    expect(vault.list().map((n) => n.path)).toEqual(["shared/Plans/a.md", "shared/Plans/b.md", "shared/Plans/new.md"]);
    expect((await vault.history("shared/Plans/a.md")).map((h) => h.author)).toEqual([OUTSIDE_AUTHOR.name, "Ana", "Ana"]);
  });

  it("names changed outside by their capitals are followed, whatever is in the folder and however many", async () => {
    if (!(await folds())) return;
    await fs.mkdir(abs("shared/plans"), { recursive: true });
    for (let i = 0; i < 230; i++) await fs.writeFile(abs(`shared/plans/n${i}.md`), `note ${i}\n`);
    await fs.writeFile(abs("shared/plans/pic.png"), "png");
    await vault.write("shared/straße.md", "one\n", ana);
    await vault.syncFromDisk();
    await fs.rename(abs("shared/plans"), abs("shared/Plans"));
    // (one name to a Mac, two to Windows)
    const alike = existsSync(abs("shared/STRASSE.md"));
    await fs.rename(abs("shared/straße.md"), abs("shared/STRASSE.md"));
    await agree();
    expect(git("ls-files", "-z").split("\0")).toContain("shared/Plans/pic.png");
    expect((await vault.history("shared/STRASSE.md")).map((h) => h.message)).toEqual([alike ? "Renamed in Obsidian" : "Edited in Obsidian", "Update shared/straße.md"]);
    expect(await vault.history("shared/Plans/n1.md")).toHaveLength(2);
    // the top folder too
    await fs.rename(abs("shared"), abs("Shared"));
    await agree();
  });

  it("a note moved to where .gitignore leaves it out leaves git, and says no name", async () => {
    await fs.appendFile(abs(".gitignore"), "private/\n");
    git("commit", "-q", "-am", "leave private out");
    await vault.write("shared/a.md", "one\n", me);
    await vault.move("shared/a.md", "private/secret.md", me);
    await vault.syncFromDisk();
    expect(git("ls-files")).toBe(".gitignore\n");
    expect((await vault.changes(1))[0].message).toBe("Delete shared/a.md");
    expect(vault.list().map((n) => n.path)).toEqual(["private/secret.md"]);
    await vault.write("private/secret.md", "two\n", me);
    // gone outside, where git doesn't look
    await fs.rm(abs("private/secret.md"));
    await vault.syncFromDisk();
    expect(vault.list()).toEqual([]);
  });

  it("says where a note went, however often it moved and whoever moved it", async () => {
    await vault.write("shared/a.md", "one\ntwo\nthree\n", me);
    expect(await vault.movedTo("shared/a.md")).toBeNull();
    await vault.move("shared/a.md", "shared/b.md", ana);
    // asked while the next move is still being recorded
    const moving = vault.move("shared/b.md", "people/usr_1/c.md", ana);
    while (existsSync(abs("shared/b.md"))) await wait(1);
    expect(await vault.movedTo("shared/a.md")).toBe("people/usr_1/c.md");
    await moving;
    await fs.mkdir(abs("shared/plans"), { recursive: true });
    await fs.rename(abs("people/usr_1/c.md"), abs("shared/plans/d.md"));
    for (const p of ["shared/a.md", "shared/b.md", "people/usr_1/c.md"]) expect(await vault.movedTo(p), p).toBe("shared/plans/d.md");
    // not past a name somebody may not know about
    expect(await vault.movedTo("shared/a.md", (p) => !p.startsWith("people/"))).toBeNull();
    // one line, and that one changes with its name
    await vault.write("shared/me.md", "[[me]]\n", me);
    await vault.move("shared/me.md", "shared/myself.md", me);
    expect(await vault.movedTo("shared/me.md")).toBe("shared/myself.md");
    // a name that's in use again is that note's, and one that was deleted leads nowhere
    await vault.write("shared/a.md", "another one\n", me);
    expect(await vault.movedTo("shared/a.md")).toBeNull();
    await vault.remove("shared/plans/d.md", me);
    expect(await vault.movedTo("shared/b.md")).toBeNull();
    expect(await vault.movedTo("shared/never.md")).toBeNull();
    // one deleted and another made from the same template in one go aren't one note
    const template = "# Meeting\n\n## Who\n\n- Sam\n- Ana\n\n## Agenda\n\n- \n\n## Decisions\n\n- \n";
    await vault.write("shared/20 Dec.md", `${template}\nbring cake\n`, me);
    await fs.rename(abs("shared/20 Dec.md"), abs("shared/27 Dec.md"));
    await fs.writeFile(abs("shared/27 Dec.md"), template);
    expect(await vault.movedTo("shared/20 Dec.md")).toBeNull();
  });

  it("two notes moved to one free name: one is refused, and no words are lost", async () => {
    await vault.write("shared/a.md", "AAA\n", ana);
    await vault.write("shared/b.md", "BBB\n", me);
    const both = await Promise.allSettled([vault.move("shared/a.md", "shared/c.md", ana), vault.move("shared/b.md", "shared/c.md", me)]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await Promise.all(vault.list().map((n) => vault.read(n.path)))).map((n) => n.content).sort()).toEqual(["AAA\n", "BBB\n"]);
    await agree();
  });

  it("moving a note keeps what's saved meanwhile in it and in the notes that link to it", async () => {
    await fs.mkdir(abs("shared"), { recursive: true });
    for (let i = 0; i < 40; i++) await fs.writeFile(abs(`shared/l${i}.md`), "see [[name 0]]\n");
    await fs.writeFile(abs("shared/name 0.md"), "this is [[name 0]]\n");
    await vault.syncFromDisk();
    let n = 0;
    // (the move looks at all of them, which takes it some milliseconds)
    for (const ms of [0, 1, 2, 4, 7]) for (const at of ["l0", ""]) {
      const words = `Ana's words ${n}`;
      const was = `name ${n}`;
      const moving = vault.move(`shared/${was}.md`, `shared/name ${++n}.md`, me);
      await Promise.all([moving, wait(ms).then(() => vault.write(`shared/${at || was}.md`, `${words}, see [[${was}]]\n`, ana))]);
      // where the note is now, or under its old name when that was free again
      const now = await Promise.all((at ? [at] : [was, `name ${n}`]).map((f) => fs.readFile(abs(`shared/${f}.md`), "utf8").catch(() => "")));
      expect(now.join(""), `${at || "the note itself"}, ${ms} ms`).toContain(words);
      expect(await fs.readFile(abs("shared/l9.md"), "utf8")).toBe(`see [[name ${n}]]\n`);
    }
    await agree();
  });

  it("words typed outside a moment ago stay in History, whatever the app does with their note", async () => {
    const outside = [OUTSIDE_AUTHOR.name, "typed in Obsidian\n"];
    /** Who wrote what in a file, by any name it had, newest first. */
    const told = async (...names: string[]) => {
      const out: string[][] = [];
      for (const h of git("log", "--format=%H %an", "--", ...names).trim().split("\n")) {
        const [hash, ...author] = h.split(" ");
        for (const p of names) try { out.push([author.join(" "), git("show", `${hash}:${p}`)]); } catch {}
      }
      return out;
    };
    for (const n of ["over", "gone", "from", "linking"]) await vault.write(`shared/${n}.md`, "one\n", me);
    for (const n of ["over", "gone", "from", "new", "new gone"]) await fs.writeFile(abs(`shared/${n}.md`), "typed in Obsidian\n");
    await fs.writeFile(abs("shared/linking.md"), "typed in Obsidian, see [[from]]\n");
    await vault.write("shared/over.md", "by Ana\n", ana);
    expect(await told("shared/over.md")).toEqual([["Ana", "by Ana\n"], outside, [me.name, "one\n"]]);
    await vault.write("shared/new.md", "by Ana\n", ana);
    expect(await told("shared/new.md")).toEqual([["Ana", "by Ana\n"], outside]);
    for (const n of ["gone", "new gone"]) await vault.remove(`shared/${n}.md`, ana);
    expect(await told("shared/gone.md")).toEqual([outside, [me.name, "one\n"]]);
    expect(await told("shared/new gone.md")).toEqual([outside]);
    expect((await vault.changes(1))[0]).toMatchObject({ author: "Ana", message: "Delete shared/new gone.md" });
    // also when somebody stages everything in between: then git has the deletion already
    await vault.write("shared/gone too.md", "one\n", me);
    await fs.writeFile(abs("shared/gone too.md"), "typed in Obsidian\n");
    const removing = vault.remove("shared/gone too.md", ana);
    git("add", "-A");
    await removing;
    expect(await told("shared/gone too.md")).toEqual([outside, [me.name, "one\n"]]);
    // (looked at first, so the move knows of the link)
    await vault.syncFromDisk();
    await fs.writeFile(abs("shared/from.md"), "typed again in Obsidian\n");
    await fs.appendFile(abs("shared/linking.md"), "and more\n");
    await vault.move("shared/from.md", "shared/to.md", ana);
    expect(await told("shared/from.md", "shared/to.md")).toEqual([["Ana", "typed again in Obsidian\n"], [OUTSIDE_AUTHOR.name, "typed again in Obsidian\n"], outside, [me.name, "one\n"]]);
    expect((await told("shared/linking.md")).map(([who]) => who)).toEqual(["Ana", OUTSIDE_AUTHOR.name, OUTSIDE_AUTHOR.name, me.name]);
    expect((await vault.history("shared/to.md")).map((h) => h.author)).toEqual(["Ana", OUTSIDE_AUTHOR.name, OUTSIDE_AUTHOR.name, me.name]);
    // quick saves in the app are nobody else's words
    await Promise.all(["a", "b", "c"].map((w) => vault.write("shared/quick.md", `${w}\n`, ana)));
    expect((await vault.history("shared/quick.md")).map((h) => h.author)).toEqual(["Ana", "Ana", "Ana"]);
    await agree();
  });

  it("opens after a forced stop or a power cut, with what's there", async () => {
    await vault.write("shared/a.md", "one\n", me);
    await fs.writeFile(abs("shared/outside.md"), "from Obsidian\n");
    // left by a start that was cut off, and an index that never got to the disk
    await fs.writeFile(abs(".git/config.lock"), "");
    await fs.writeFile(abs(".git/index"), "");
    vault = new Vault(dir, new Database(":memory:"));
    await vault.init();
    await agree();
    expect((await vault.append("shared/a.md", "two", ana)).path).toBe("shared/a.md");
    expect((await vault.history("shared/a.md")).map((h) => h.author)).toEqual(["Ana", me.name]);
    // no other repository is taken for it: this one is inside another
    await fs.mkdir(abs("inner/.git"), { recursive: true });
    await fs.writeFile(abs("inner/.git/config.lock"), "");
    await expect(new Vault(abs("inner"), new Database(":memory:")).init()).rejects.toThrow();
    await fs.rm(abs("inner"), { recursive: true });
    await agree();
  });

  it("a save is only itself, at whatever moment somebody else stages everything", async () => {
    const inside = vault as unknown as { runGit(args: string[], opts: object): Promise<unknown> };
    const run = inside.runGit.bind(vault);
    for (const what of ["write", "move"]) for (let at = 1, more = true; more; at++) {
      const [note, next, theirs] = ["note", "next", "theirs"].map((n) => `shared/${what} ${n} ${at}.md`);
      for (const p of [note, theirs]) await vault.write(p, `${p}\n`, me);
      await fs.appendFile(abs(theirs), "from Obsidian\n");
      // as Obsidian's Git plugin does, right before one of the commands this save is made with
      let n = 0;
      inside.runGit = (args, opts) => {
        if (++n === at) git("add", "-A");
        return run(args, opts);
      };
      if (what === "write") await vault.write(note, "by Ana\n", ana);
      else await vault.move(note, next, ana);
      inside.runGit = run;
      more = n >= at;
      const last = (await vault.changes(3)).find((c) => c.author === "Ana");
      expect(last?.files.map((f) => f.path), `${what}, before command ${at} of ${n}`).toEqual([what === "write" ? note : next]);
      await agree();
      expect((await vault.history(theirs)).map((h) => h.author), `${what}, before command ${at} of ${n}`).toEqual([OUTSIDE_AUTHOR.name, me.name]);
      expect((await vault.history(what === "write" ? note : next)).map((h) => h.author), `${what}, before command ${at} of ${n}`).toEqual(["Ana", me.name]);
    }
  });

  it("takes back nothing that somebody commits by hand in the same moment", async () => {
    const inside = vault as unknown as { runGit(args: string[], opts: object): Promise<unknown> };
    const run = inside.runGit.bind(vault);
    for (const what of ["write", "move", "remove"]) for (let at = 1, more = true; more; at++) {
      const [note, next, theirs] = ["note", "next", "theirs"].map((n) => `shared/${what} ${n} ${at}.md`);
      for (const p of [note, theirs]) await vault.write(p, `${p}\n`, me);
      let n = 0;
      inside.runGit = async (args, opts) => {
        if (++n === at) {
          await fs.writeFile(abs(theirs), "by hand\n");
          // (git lets nobody in while the save writes its index: then again, as one does)
          for (let tries = 0; ; tries++) {
            const refused = await promisify(execFile)("git", ["-c", "user.name=Hand", "-c", "user.email=h@example.com", "commit", "-q", "-m", "by hand", "--", theirs], { cwd: dir }).then(() => null, (e) => e);
            if (!refused) break;
            if (tries === 50) throw refused;
            await wait(10);
          }
        }
        return run(args, opts);
      };
      if (what === "write") await vault.write(note, "by Ana\n", ana);
      else if (what === "move") await vault.move(note, next, ana);
      else await vault.remove(note, ana);
      inside.runGit = run;
      more = n >= at;
      const where = `${what}, before command ${at} of ${n}`;
      const hers = (await vault.changes(4)).filter((c) => c.author === "Ana" && c.files.some((f) => f.path.includes(`${what} `) && f.path.endsWith(` ${at}.md`)));
      expect(hers.map((c) => c.files.map((f) => f.path)), where).toEqual([[what === "move" ? next : note]]);
      if (more) expect(git("show", `HEAD:${theirs}`), where).toBe("by hand\n");
      expect((await vault.history(theirs)).map((h) => h.author), where).toEqual([...(more ? ["Hand"] : []), me.name]);
      await agree();
    }
  });

  it("while somebody keeps git to themselves, saves are done, and get their place in History afterwards", async () => {
    await vault.write("shared/a.md", "one\n", me);
    // as a commit by hand does while its editor is open
    await fs.writeFile(abs(".git/index.lock"), "");
    await vault.write("shared/a.md", "two\n", ana);
    await vault.move("shared/a.md", "shared/b.md", me);
    await vault.write("shared/b.md", "three\n", ana);
    await expect(vault.syncFromDisk()).rejects.toThrow();
    expect((await vault.read("shared/b.md")).content).toBe("three\n");
    await fs.rm(abs(".git/index.lock"));
    await agree();
    expect((await vault.history("shared/b.md")).map((h) => [h.author, h.message])).toEqual([["Ana", "Update shared/b.md"], [me.name, "Move shared/a.md -> shared/b.md"], ["Ana", "Update shared/a.md"], [me.name, "Update shared/a.md"]]);
  });

  it("leaves somebody's unfinished merge to them", async () => {
    await vault.write("shared/x.md", "first\n", me);
    git("checkout", "-q", "-b", "phone");
    await fs.writeFile(abs("shared/x.md"), "phone\n");
    git("commit", "-qam", "phone");
    git("checkout", "-q", "-");
    await fs.writeFile(abs("shared/x.md"), "desk\n");
    git("commit", "-qam", "desk");
    expect(() => git("merge", "-q", "phone")).toThrow();
    // settled with their own words, and not committed yet
    await fs.writeFile(abs("shared/x.md"), "desk\n");
    git("add", "shared/x.md");
    await vault.write("shared/y.md", "by Ana\n", ana);
    expect(git("log", "-1", "--format=%an %p").trim().split(" ")).toHaveLength(2);
    git("commit", "-q", "-m", "merged");
    expect(git("log", "-1", "--format=%p").trim().split(" ")).toHaveLength(2);
    await agree();
  });

  it("a conflict in a note stays open until its marks are gone", async () => {
    for (const how of ["merge", "stash"]) {
      await vault.write("shared/plan.md", "first\n", me);
      await vault.write("shared/other.md", "first\n", me);
      await fs.writeFile(abs("shared/pic.png"), `first\0${how}`);
      await vault.syncFromDisk();
      const theirs = async () => {
        await fs.writeFile(abs("shared/plan.md"), "phone\n");
        await fs.writeFile(abs("shared/other.md"), "phone\n");
        await fs.writeFile(abs("shared/pic.png"), `phone\0${how}`);
      };
      const here = async () => {
        await fs.writeFile(abs("shared/plan.md"), "desk\n");
        await fs.writeFile(abs("shared/pic.png"), `desk\0${how}`);
        git("commit", "-qam", "desk");
      };
      if (how === "merge") {
        git("checkout", "-q", "-b", "phone");
        await theirs();
        git("commit", "-qam", "phone");
        git("checkout", "-q", "-");
        await here();
        expect(() => git("merge", "-q", "phone")).toThrow();
      } else {
        await theirs();
        git("stash", "-q");
        await here();
        expect(() => git("stash", "pop")).toThrow();
      }
      const at = git("rev-parse", "HEAD");
      await vault.syncFromDisk();
      expect(git("rev-parse", "HEAD")).toBe(at);
      expect(git("status", "--porcelain").trim().split("\n").map((l) => l.trim()).sort()).toEqual(["M  shared/other.md", "UU shared/pic.png", "UU shared/plan.md"]);
      // what has nothing to do with it goes on
      await fs.writeFile(abs("shared/outside.md"), `from Obsidian ${how}\n`);
      await vault.syncFromDisk();
      expect((await vault.changes(1))[0]).toMatchObject({ author: OUTSIDE_AUTHOR.name, files: [{ path: "shared/outside.md" }] });
      // settled in the note, the picture by hand
      await fs.writeFile(abs("shared/plan.md"), "desk and phone\n");
      git("add", "shared/pic.png");
      await vault.syncFromDisk();
      await agree();
      expect(git("log", "-1", "--format=%p").trim().split(" ")).toHaveLength(how === "merge" ? 2 : 1);
      expect(git("show", "HEAD:shared/plan.md")).toBe("desk and phone\n");
      expect(git("log", "-p", "--all")).not.toContain("+<<<<<<<");
    }
  });

  it("a conflict is settled by whoever settles it, and by nothing else", async () => {
    const conflict = async (p: string, desk: string | Buffer | null, phone: string | Buffer | null) => {
      await vault.write(p, "first\n", me);
      const side = async (words: string | Buffer | null) => {
        if (words === null) await fs.rm(abs(p));
        else await fs.writeFile(abs(p), words);
        git("commit", "-qam", "side");
      };
      git("checkout", "-q", "-B", "phone");
      await side(phone);
      git("checkout", "-q", "-");
      await side(desk);
      expect(() => git("merge", "-q", "phone")).toThrow();
      expect(git("status", "--porcelain")).toMatch(/^(UU|DU|UD) /);
      await vault.syncFromDisk();
    };
    const over = () => expect(() => git("rev-parse", "-q", "--verify", "MERGE_HEAD")).toThrow();
    // an agent's line goes into the note, and the conflict stays
    await conflict("shared/log.md", "desk\n", "phone\n");
    await vault.append("shared/log.md", "a line by Ana", ana);
    await vault.syncFromDisk();
    expect(git("status", "--porcelain")).toBe("UU shared/log.md\n");
    expect((await vault.read("shared/log.md")).content).toContain("a line by Ana");
    await vault.write("shared/log.md", "both\n", ana);
    await agree();
    over();
    // one side deleted it: the changed one stays, as git has it, and holds up nobody
    for (const [desk, phone] of [[null, "phone\n"], ["desk\n", null]]) {
      await conflict("shared/plan.md", desk, phone);
      await agree();
      over();
      expect((await vault.read("shared/plan.md")).content).toBe(desk ?? phone);
    }
    // or it's deleted before anybody looks
    await vault.write("shared/gone.md", "first\n", me);
    git("checkout", "-q", "-B", "phone");
    await fs.writeFile(abs("shared/gone.md"), "phone\n");
    git("commit", "-qam", "phone");
    git("checkout", "-q", "-");
    git("rm", "-q", "shared/gone.md");
    git("commit", "-qm", "desk");
    expect(() => git("merge", "-q", "phone")).toThrow();
    await fs.rm(abs("shared/gone.md"));
    await agree();
    over();
    // git can't put marks into this one
    await conflict("shared/old.md", Buffer.from("desk", "utf16le"), Buffer.from("phone", "utf16le"));
    git("add", "shared/old.md");
    await agree();
    over();
  });

  const howto = "Git writes:\n\n<<<<<<< HEAD\nmine\n=======\nyours\n>>>>>>> phone\n";
  it("a note in conflict that's renamed is still in conflict", async () => {
    for (const how of ["in the app", "in Obsidian", "in the app, by its capitals"]) {
      const [was, now] = [`shared/${how}.md`, how.endsWith("capitals") ? `shared/${how.toUpperCase()}.md` : `shared/${how}, on Friday.md`];
      await vault.write(was, "first\n", me);
      await vault.write("shared/links.md", `[[${how}]]\n`, me);
      git("checkout", "-q", "-B", "phone");
      await fs.writeFile(abs(was), "phone\n");
      git("commit", "-qam", "phone");
      git("checkout", "-q", "-");
      await fs.writeFile(abs(was), "desk\n");
      git("commit", "-qam", "desk");
      expect(() => git("merge", "-q", "phone")).toThrow();
      await vault.syncFromDisk();
      if (how.startsWith("in the app")) await vault.move(was, now, ana);
      else await fs.rename(abs(was), abs(now));
      for (let i = 0; i < 2; i++) await vault.syncFromDisk();
      // it's there by its new name for everybody, and a line more in it changes nothing
      await vault.append(now, "a line by Ana", ana);
      await vault.syncFromDisk();
      expect((await vault.read(now)).content).toContain("a line by Ana");
      expect(git("ls-files", "-u"), how).toContain(now);
      // a new note by the old name, and one about git's marks, are notes like any other
      const anew = !how.endsWith("capitals");
      if (anew) await vault.write(was, "made anew\n", ana);
      await vault.write(`shared/howto ${how}.md`, howto, ana);
      await vault.syncFromDisk();
      expect((await vault.history(`shared/howto ${how}.md`))[0].author, how).toBe("Ana");
      expect(git("log", "--all", "--format=", "--name-only", "-S<<<<<<< ").trim().split("\n").filter((p) => !p.includes("howto")), how).toEqual([]);
      expect(git("rev-parse", "-q", "--verify", "MERGE_HEAD"), how).toMatch(/\w/);
      // settled under the new name, the merge is finished
      await vault.write(now, "both\n", ana);
      await agree();
      expect(() => git("rev-parse", "-q", "--verify", "MERGE_HEAD"), how).toThrow();
      expect(git("ls-files", "shared").includes(`${was}\n`), how).toBe(anew);
      expect((await vault.history(now))[0].author, how).toBe("Ana");
    }
  });

  it("two notes in conflict that have the same words are told apart when one is renamed", async () => {
    const text = (line: string) => `# Plan\n\none\ntwo\nthree\n${line}\nfour\nfive\nsix\n`;
    await vault.write("shared/plan.md", text("first"), me);
    git("checkout", "-q", "-b", "phone");
    git("mv", "shared/plan.md", "shared/phone.md");
    await fs.writeFile(abs("shared/phone.md"), text("phone"));
    git("commit", "-qam", "phone");
    git("checkout", "-q", "-");
    git("mv", "shared/plan.md", "shared/desk.md");
    await fs.writeFile(abs("shared/desk.md"), text("desk"));
    git("commit", "-qam", "desk");
    expect(() => git("merge", "-q", "phone")).toThrow();
    // both have what met there. One gets another name outside, and the other is deleted before anybody looks
    await fs.rename(abs("shared/phone.md"), abs("shared/later.md"));
    await vault.remove("shared/desk.md", ana);
    await vault.move("shared/later.md", "shared/last.md", ana);
    await vault.syncFromDisk();
    expect(git("log", "--format=", "-p", "-S<<<<<<<")).toBe("");
    expect(git("ls-files", "-u")).toContain("shared/last.md");
    await vault.write("shared/last.md", text("both"), ana);
    await agree();
    expect(() => git("rev-parse", "-q", "--verify", "MERGE_HEAD")).toThrow();
  });

  it("a note about git's marks that one side deleted holds up nobody", async () => {
    await vault.write("shared/howto.md", howto, me);
    git("checkout", "-q", "-b", "phone");
    git("rm", "-q", "shared/howto.md");
    git("commit", "-qm", "phone");
    git("checkout", "-q", "-");
    await fs.appendFile(abs("shared/howto.md"), "desk\n");
    git("commit", "-qam", "desk");
    expect(() => git("merge", "-q", "phone")).toThrow();
    await agree();
    expect(() => git("rev-parse", "-q", "--verify", "MERGE_HEAD")).toThrow();
    expect(git("show", "HEAD:shared/howto.md")).toBe(`${howto}desk\n`);
  });

  it("a note about git's marks can be in conflict itself, and be settled", async () => {
    for (const how of ["in the app", "in Obsidian"]) {
      await vault.write("shared/howto.md", `first\n\n${howto}`, me);
      git("checkout", "-q", "-B", "phone");
      await fs.writeFile(abs("shared/howto.md"), `phone\n\n${howto}`);
      git("commit", "-qam", "phone");
      git("checkout", "-q", "-");
      await fs.writeFile(abs("shared/howto.md"), `desk\n\n${howto}`);
      git("commit", "-qam", "desk");
      expect(() => git("merge", "-q", "phone")).toThrow();
      await vault.syncFromDisk();
      expect(git("status", "--porcelain")).toBe("UU shared/howto.md\n");
      if (how === "in the app") await vault.write("shared/howto.md", `both\n\n${howto}`, ana);
      else await fs.writeFile(abs("shared/howto.md"), `both\n\n${howto}`);
      await agree();
      expect(() => git("rev-parse", "-q", "--verify", "MERGE_HEAD"), how).toThrow();
      expect(git("show", "HEAD:shared/howto.md")).toBe(`both\n\n${howto}`);
    }
  });

  it("a note about git's marks isn't taken for the one in conflict", async () => {
    await vault.write("shared/plan.md", "first\n", me);
    git("checkout", "-q", "-b", "phone");
    await fs.writeFile(abs("shared/plan.md"), "phone\n");
    git("commit", "-qam", "phone");
    git("checkout", "-q", "-");
    await fs.writeFile(abs("shared/plan.md"), "desk\n");
    git("commit", "-qam", "desk");
    expect(() => git("merge", "-q", "phone")).toThrow();
    // one goes and the other comes before anybody looks
    await fs.rm(abs("shared/plan.md"));
    await fs.writeFile(abs("shared/howto.md"), howto);
    await agree();
    expect(() => git("rev-parse", "-q", "--verify", "MERGE_HEAD")).toThrow();
    expect(git("show", "HEAD:shared/howto.md")).toBe(howto);
  });

  it("notes and folders that both sides renamed go on, and no marks get into git", async () => {
    const text = (line: string) => `# Plan\n\none\ntwo\nthree\n${line}\nfour\nfive\nsix\n`;
    await vault.write("shared/plan.md", text("first"), me);
    await vault.write("shared/trip/a.md", text("a"), me);
    await vault.write("shared/trip/b.md", text("b"), me);
    git("checkout", "-q", "-b", "phone");
    git("mv", "shared/plan.md", "shared/phone.md");
    git("mv", "shared/trip", "shared/holiday");
    await fs.writeFile(abs("shared/phone.md"), text("phone"));
    git("commit", "-qam", "phone");
    git("checkout", "-q", "-");
    git("mv", "shared/plan.md", "shared/desk.md");
    await fs.writeFile(abs("shared/desk.md"), text("desk"));
    await fs.writeFile(abs("shared/trip/new.md"), "made here meanwhile\n");
    git("add", "shared");
    git("commit", "-qm", "desk");
    expect(() => git("merge", "-q", "phone")).toThrow();
    expect(await fs.readFile(abs("shared/desk.md"), "utf8")).toMatch(/^<{8} /m);
    await vault.syncFromDisk();
    await vault.append("shared/desk.md", "a line by Ana", ana);
    await vault.syncFromDisk();
    expect(git("log", "--format=", "-p", "-S<<<<<<<")).toBe("");
    for (const p of ["shared/desk.md", "shared/phone.md"]) await fs.writeFile(abs(p), text("both"));
    await agree();
    expect(() => git("rev-parse", "-q", "--verify", "MERGE_HEAD")).toThrow();
    expect(vault.list().map((n) => n.path).filter((p) => p.endsWith("new.md"))).toHaveLength(1);
  });

  it("a merge takes the hidden files along that came with it, and one that's held open stays open", async () => {
    await fs.writeFile(abs(".gitignore"), `${await fs.readFile(abs(".gitignore"), "utf8")}one.tmp\n`);
    git("commit", "-qam", "ignore");
    await vault.write("shared/plan.md", "first\n", me);
    git("checkout", "-q", "-b", "phone");
    await fs.appendFile(abs(".gitignore"), "two.tmp\n");
    await fs.writeFile(abs("shared/plan.md"), "phone\n");
    git("commit", "-qam", "phone");
    git("checkout", "-q", "-");
    await fs.writeFile(abs("shared/plan.md"), "desk\n");
    git("commit", "-qam", "desk");
    expect(() => git("merge", "-q", "phone")).toThrow();
    await vault.syncFromDisk();
    await vault.write("shared/plan.md", "desk\n", ana);
    await agree();
    expect(() => git("rev-parse", "-q", "--verify", "MERGE_HEAD")).toThrow();
    expect(git("show", "HEAD:.gitignore")).toContain("two.tmp");
    // somebody looks at a merge before they commit it
    git("checkout", "-q", "-b", "tablet", "HEAD~1");
    await fs.writeFile(abs("shared/tablet.md"), "tablet\n");
    git("add", "shared/tablet.md");
    git("commit", "-qm", "tablet");
    git("checkout", "-q", "-");
    git("merge", "-q", "--no-commit", "-s", "ours", "tablet");
    await vault.syncFromDisk();
    await vault.write("shared/other.md", "other\n", ana);
    await vault.syncFromDisk();
    expect(git("rev-parse", "-q", "--verify", "MERGE_HEAD")).toMatch(/\w/);
    expect((await vault.history("shared/other.md"))[0].author).toBe("Ana");
  });

  it("never writes into a repository around it", async () => {
    const outer = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-outer-"));
    const inner = path.join(outer, "notes");
    const at = (where: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=O", "-c", "user.email=o@x", ...args], { cwd: where, encoding: "utf8" });
    try {
      at(outer, "init", "-q");
      at(outer, "commit", "-q", "--allow-empty", "-m", "theirs");
      const first = new Vault(inner, new Database(":memory:"));
      await first.init();
      await first.write("shared/a.md", "one\n", me);
      // a power cut left this file empty, and git no longer takes the folder for a repository
      await fs.writeFile(path.join(inner, ".git", "HEAD"), "");
      const again = new Vault(inner, new Database(":memory:"));
      await again.init().then(() => again.write("shared/a.md", "two\n", me)).catch(() => {});
      expect(at(outer, "log", "--format=%s", "--all")).toBe("theirs\n");
    } finally {
      await fs.rm(outer, { recursive: true, force: true });
    }
  });

  it("a merge whose last conflict is settled in the app is finished", async () => {
    await vault.write("shared/plan.md", "first\n", me);
    git("checkout", "-q", "-b", "phone");
    await fs.writeFile(abs("shared/plan.md"), "phone\n");
    git("commit", "-qam", "phone");
    git("checkout", "-q", "-");
    await fs.writeFile(abs("shared/plan.md"), "desk\n");
    git("commit", "-qam", "desk");
    expect(() => git("merge", "-q", "phone")).toThrow();
    await vault.syncFromDisk();
    await vault.write("shared/plan.md", "desk\n", ana);
    await agree();
    expect(() => git("rev-parse", "-q", "--verify", "MERGE_HEAD")).toThrow();
    expect(git("merge", "phone")).toContain("up to date");
  });

  it("goes on when another history is put in place of this one", async () => {
    await vault.write("shared/a.md", "one\n", me);
    const backup = path.join(dir, "..", `backup-${path.basename(dir)}`);
    await fs.cp(abs(".git"), backup, { recursive: true });
    await vault.write("shared/a.md", "two\n", me);
    for (const how of ["a backup", "a new start"]) {
      await fs.rm(abs(".git"), { recursive: true });
      if (how === "a backup") await fs.rename(backup, abs(".git"));
      else git("init", "-q");
      await vault.write("shared/a.md", `after ${how}\n`, ana);
      expect((await vault.history("shared/a.md"))[0].author, how).toBe("Ana");
      // (Bubble AI's own file, which goes in at the next start)
      if (how === "a new start") git("add", ".gitignore"), git("commit", "-q", "-m", "start", "--", ".gitignore");
      await fs.writeFile(abs("shared/outside.md"), `from Obsidian, after ${how}\n`);
      await agree();
    }
  });

  it("a save that doesn't fit on the disk leaves the note as it was", async () => {
    if (process.platform === "win32") return;
    await vault.write("shared/a.md", "one\n", me);
    // (a limit on the size of files stands for the full disk)
    const code = `import { Vault } from ${JSON.stringify(path.resolve(import.meta.dirname, "../src/index.ts"))}; import Database from "better-sqlite3"; process.on("SIGXFSZ", () => {}); const v = new Vault(process.argv[1], new Database(":memory:")); await v.init(); await v.write("shared/a.md", "x".repeat(300_000), { name: "Ana", email: "a@x" }).then(() => console.log("saved"), (e) => console.log(e.code));`;
    const out = execFileSync("sh", ["-c", 'ulimit -f 200; exec "$0" "$@"', process.execPath, "--import", "tsx", "--input-type=module", "-e", code, dir], { cwd: path.resolve(import.meta.dirname, "../../.."), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    expect(out.trim()).toBe("EFBIG");
    expect(await fs.readFile(abs("shared/a.md"), "utf8")).toBe("one\n");
    await agree();
  });

  it("a link in the folder is only itself, and nobody else's words", async () => {
    if (process.platform === "win32") return; // making links there takes extra rights
    const secret = path.join(dir, "..", `secret-${path.basename(dir)}.md`);
    await fs.writeFile(secret, "not a note\n");
    try {
      await vault.write("shared/real.md", "one\n", me);
      await fs.symlink(secret, abs("shared/out.md"));
      await vault.remove("shared/out.md", ana);
      await fs.symlink(abs("shared/real.md"), abs("shared/in.md"));
      await vault.syncFromDisk();
      await vault.remove("shared/in.md", ana);
      expect(git("log", "-p", "--all")).not.toContain("not a note");
      expect((await vault.changes(1))[0].files.map((f) => f.path)).toEqual(["shared/in.md"]);
      expect((await vault.read("shared/real.md")).content).toBe("one\n");
      expect(await fs.readFile(secret, "utf8")).toBe("not a note\n");
      await agree();
    } finally {
      await fs.rm(secret);
    }
  });

  it("notes from before UTF-8 keep every letter", async () => {
    const old = (words: string) => Buffer.from(words, "latin1");
    await vault.write("shared/soup.md", "one\n", me);
    await fs.writeFile(abs("shared/linking.md"), old("Café crème, see [[soup]]\n"));
    await fs.writeFile(abs("shared/alone.md"), old("naïve\n"));
    await vault.syncFromDisk();
    expect(await vault.move("shared/soup.md", "shared/stew.md", ana)).toMatchObject({ relinked: [], notRelinked: ["shared/linking.md"] });
    await vault.move("shared/alone.md", "shared/moved.md", ana);
    expect(await fs.readFile(abs("shared/linking.md"))).toEqual(old("Café crème, see [[soup]]\n"));
    expect(execFileSync("git", ["show", "HEAD:shared/moved.md"], { cwd: dir })).toEqual(old("naïve\n"));
    await agree();
  });

  it("opens a folder whatever is in it, and stays in it", async () => {
    const other = path.join(dir, "other");
    await fs.mkdir(path.join(other, "in"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: other });
    // started from a hook of another repository, with no place for scratch files
    vi.stubEnv("GIT_DIR", path.join(other, ".git"));
    vi.stubEnv("TMPDIR", path.join(dir, "gone"));
    try {
      dir = path.join(dir, "own");
      await fs.mkdir(abs("project"), { recursive: true });
      execFileSync("git", ["init", "-q", abs("project")], { env: { PATH: process.env.PATH } });
      await fs.writeFile(abs("mine.md"), "mine\n");
      await fs.writeFile(abs("locked.md"), "nobody reads this\n", { mode: 0 });
      vault = new Vault(dir, new Database(":memory:"));
      await vault.init();
      await vault.write("shared/a.md", "one\n", ana);
    } finally {
      vi.unstubAllEnvs();
    }
    expect((await vault.history("shared/a.md")).map((h) => h.author)).toEqual(["Ana"]);
    expect(vault.list().map((n) => n.path)).toContain("mine.md");
    expect(() => execFileSync("git", ["log"], { cwd: other, stdio: "pipe" })).toThrow();
    await fs.chmod(abs("locked.md"), 0o644);
  });

  it("a save that went in isn't called failed when its scratch folder can't go", async () => {
    await vault.write("shared/a.md", "one\n", me);
    await fs.writeFile(abs("shared/theirs.md"), "staged outside\n");
    git("add", "shared/theirs.md");
    const rm = vi.spyOn(fs, "rm").mockRejectedValueOnce(new Error("a virus scanner has it open"));
    await vault.write("shared/a.md", "two\n", ana);
    expect(rm).toHaveBeenCalledOnce();
    rm.mockRestore();
    expect((await vault.history("shared/a.md"))[0].author).toBe("Ana");
  });

  it("the list puts itself right at the next look at the disk", async () => {
    const db = new Database(":memory:");
    vault = new Vault(dir, db);
    await vault.init();
    await vault.write("shared/a.md", "one\n", me);
    await vault.write("shared/b.md", "two\n", me);
    db.prepare("INSERT INTO vault_notes (path, title, tags, updated_at) VALUES ('shared/ghost.md', 'Ghost', '[]', 0)").run();
    db.prepare("DELETE FROM vault_notes WHERE path = 'shared/b.md'").run();
    expect(await vault.syncFromDisk()).toBe(2);
    expect(await vault.syncFromDisk()).toBe(0);
    expect(vault.list().map((n) => n.path)).toEqual(["shared/a.md", "shared/b.md"]);
  });

  it("somebody else's git is waited for, and a lock left by one that crashed goes", async () => {
    // (a folder's own name can have a quote in it, as git's message has around the lock's)
    dir = path.join(dir, "Ana's notes");
    vault = new Vault(dir, new Database(":memory:"));
    await vault.init();
    const saving: Promise<unknown>[] = [vault.write("shared/a.md", "one\n", me)];
    const branch = git("branch", "--show-current").trim();
    for (const name of ["index.lock", "HEAD.lock", `refs/heads/${branch}.lock`]) {
      const lock = abs(`.git/${name}`);
      await Promise.all(saving);
      await fs.writeFile(lock, "");
      saving.push(vault.append("shared/a.md", `waited for ${name}`, me));
      await wait(200);
      await fs.rm(lock);
      await Promise.all(saving);
      await fs.writeFile(lock, "");
      const old = Date.now() / 1000 - 3600;
      await fs.utimes(lock, old, old);
      await vault.append("shared/a.md", `left behind: ${name}`, me);
    }
    expect(await vault.history("shared/a.md")).toHaveLength(7);
    await agree();
  });

  it("somebody's own repository opens as it is, and only what's saved goes in", async () => {
    dir = path.join(dir, "own");
    await fs.mkdir(abs("shared"), { recursive: true });
    git("init", "-q");
    await fs.writeFile(abs("shared/windows.md"), "one\r\ntwo\r\nthree\r\n");
    await fs.writeFile(abs("shared/mine.md"), "for all\n");
    git("add", ".");
    git("commit", "-qm", "theirs");
    // no .gitignore yet, and something staged
    await fs.writeFile(abs("todo.txt"), "staged\n");
    git("add", "todo.txt");
    vault = new Vault(dir, new Database(":memory:"));
    await vault.init();
    expect(git("show", "--name-only", "--format=%an", "HEAD").trim().split(/\n+/)).toEqual(["Bubble AI", ".gitignore"]);
    await agree();
    // git changes line ends by itself here, but not in a note that has Windows ones already
    await fs.writeFile(abs(".gitattributes"), "* text=auto\n");
    git("add", ".");
    git("commit", "-qm", "attributes");
    await vault.write("shared/windows.md", "one\r\n2\r\nthree\r\n", ana);
    expect((await vault.blame("shared/windows.md")).map((b) => b.author)).toEqual(["Hand", "Ana", "Hand"]);
    // a note git is told to leave alone
    for (const [on, off] of [["--assume-unchanged", "--no-assume-unchanged"], ["--skip-worktree", "--no-skip-worktree"]]) {
      git("update-index", on, "shared/mine.md");
      await vault.write("shared/mine.md", "for me only\n", ana);
      await vault.syncFromDisk();
      expect(git("show", "HEAD:shared/mine.md")).toBe("for all\n");
      git("update-index", off, "shared/mine.md");
      await fs.writeFile(abs("shared/mine.md"), "for all\n");
    }
    // a folder taken out of git by hand, before they commit that
    await vault.write("local/diary.md", "dear diary\n", ana);
    await fs.appendFile(abs(".gitignore"), "local/\n");
    git("rm", "-r", "-q", "--cached", "local");
    await vault.syncFromDisk();
    await vault.write("local/diary.md", "dear diary, again\n", ana);
    expect(git("ls-files", "local")).toBe("");
    expect(vault.list().map((n) => n.path)).toContain("local/diary.md");
  });

  it("on Windows, the same words in many notes go in one after the other, and a busy file is tried again", async () => {
    await vault.write("shared/name.md", "one\n", me);
    for (let i = 0; i < 12; i++) await vault.write(`shared/l${i}.md`, `see [[name]]${i % 3 ? "" : " too"}\n`, me);
    // there, nobody can write a file that somebody else is writing at that moment
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const inside = vault as unknown as { runGit(args: string[], opts: { input?: unknown }): Promise<unknown> };
    const run = inside.runGit.bind(vault);
    const writing = new Set<string>();
    let met = 0;
    let busy = 0;
    inside.runGit = async (args, opts) => {
      if (args[0] !== "hash-object" && args[0] !== "write-tree" && args[0] !== "commit-tree") return run(args, opts);
      const words = `${args[0]} ${opts.input}`;
      if (writing.has(words)) met++;
      if (writing.has(words) || busy++ % 4 === 0) throw Object.assign(new Error("Command failed"), { stderr: "error: unable to write file .git/objects/52/fbda76: Permission denied\nfatal: Unable to add it to database\n" });
      writing.add(words);
      await wait(5);
      return run(args, opts).finally(() => writing.delete(words));
    };
    try {
      await vault.move("shared/name.md", "shared/other.md", ana);
      await vault.write("shared/other.md", "two\n", ana);
    } finally {
      platform.mockRestore();
      inside.runGit = run;
    }
    expect([met, busy > 8]).toEqual([0, true]);
    expect((await vault.changes(2)).map((c) => [c.author, c.files.length])).toEqual([["Ana", 1], ["Ana", 13]]);
    await agree();
  });

  it("asks git nothing twice, and still sees whatever others do to its index", async () => {
    await vault.write("shared/a.md", "one\n", me);
    await vault.write("shared/b.md", "one\n", me);
    for (let i = 0; i < 2; i++) await vault.syncFromDisk();
    await vault.write("shared/a.md", "once\n", me);
    const inside = vault as unknown as { runGit(args: string[], opts: unknown): Promise<unknown> };
    const run = inside.runGit.bind(vault);
    let asked: string[] = [];
    inside.runGit = (args, opts) => (asked.push(args[0]), run(args, opts));
    for (const words of ["two\n", "three\n"]) {
      await vault.syncFromDisk(); // (as after every save: the watcher saw it)
      asked = [];
      await vault.write("shared/a.md", words, ana);
      expect(asked.sort(), words).toEqual(["commit-tree", "hash-object", "update-index", "update-index", "update-ref", "write-tree"]);
    }
    // staged by hand between two saves: it's theirs, and it stays where it is
    await fs.writeFile(abs("shared/b.md"), "by hand\n");
    git("add", "shared/b.md");
    await vault.write("shared/a.md", "four\n", ana);
    expect(git("show", "--name-only", "--format=%an", "HEAD")).toBe("Ana\n\nshared/a.md\n");
    expect(git("diff", "--cached", "--name-only")).toBe("shared/b.md\n");
    // committed by hand
    git("commit", "-qm", "by hand");
    await vault.write("shared/a.md", "five\n", ana);
    expect(git("show", "HEAD:shared/b.md")).toBe("by hand\n");
    inside.runGit = run;
    await agree();
  });

  it("on Windows, somebody's own repository keeps its line ends, and a vault made here gets plain ones", async () => {
    const settings = path.join(dir, "gitconfig");
    await fs.writeFile(settings, "[core]\n\tautocrlf = true\n");
    vi.stubEnv("GIT_CONFIG_GLOBAL", settings);
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    try {
      const made = path.join(dir, "made");
      await new Vault(made, new Database(":memory:")).init();
      expect(execFileSync("git", ["config", "--local", "core.autocrlf"], { cwd: made, encoding: "utf8" })).toBe("false\n");
      dir = path.join(dir, "own");
      await fs.mkdir(abs("shared"), { recursive: true });
      git("init", "-q");
      await fs.writeFile(abs("shared/a.md"), "one\r\ntwo\r\nthree\r\n");
      git("add", ".");
      git("commit", "-qm", "theirs");
      vault = new Vault(dir, new Database(":memory:"));
      await vault.init();
      expect(await vault.syncFromDisk()).toBe(0);
      await vault.write("shared/a.md", "one\r\n2\r\nthree\r\n", ana);
      expect((await vault.blame("shared/a.md")).map((b) => b.author)).toEqual(["Hand", "Ana", "Hand"]);
      await agree();
    } finally {
      platform.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("an open conflict keeps nothing else out, and stays theirs to settle", async () => {
    dir = path.join(dir, "own");
    await fs.mkdir(abs(".obsidian"), { recursive: true });
    git("init", "-q");
    await fs.writeFile(abs(".gitignore"), ".trash/\n");
    const both = async (words: string) => {
      for (const f of [".obsidian/workspace.json", "a.md", "b.md"]) await fs.writeFile(abs(f), `${words}\n`);
    };
    await both("first");
    git("add", ".");
    git("commit", "-qm", "theirs");
    vault = new Vault(dir, new Database(":memory:"));
    await vault.init();
    await both("put aside");
    git("stash");
    await both("then");
    git("commit", "-qam", "then");
    expect(() => git("stash", "pop")).toThrow();
    // a save elsewhere, one that settles a note, and deleting the other one
    await vault.write("shared/c.md", "one\n", ana);
    await vault.write("a.md", "settled by Ana\n", ana);
    await vault.remove("b.md", ana);
    await fs.writeFile(abs("shared/outside.md"), "from Obsidian\n");
    expect(await vault.syncFromDisk()).toBeGreaterThan(0);
    expect((await vault.changes(4)).map((c) => [c.author, c.files.map((f) => `${f.change} ${f.path}`)])).toEqual([
      [OUTSIDE_AUTHOR.name, ["added shared/outside.md"]],
      ["Ana", ["deleted b.md"]],
      ["Ana", ["modified a.md"]],
      ["Ana", ["added shared/c.md"]],
    ]);
    expect(git("status", "--porcelain").trim()).toBe("UU .obsidian/workspace.json");
    expect(notes(git("ls-tree", "-r", "-z", "--name-only", "HEAD").split("\0"))).toEqual(notes(vault.list().map((n) => n.path)));
  });

  it("a folder that gets other capitals while a change in it is taken in", async () => {
    if (!(await folds())) return;
    await vault.write("shared/plans/n.md", "oldword\n", me);
    await fs.writeFile(abs("shared/plans/n.md"), "newword\n");
    const inside = vault as unknown as { catchUp(): Promise<number> };
    const catchUp = inside.catchUp.bind(vault);
    let meeting: Promise<unknown> | undefined;
    inside.catchUp = () => {
      meeting ??= vault.respell({ from: "shared/plans", to: "shared/Plans" }, ana);
      return catchUp();
    };
    await vault.syncFromDisk();
    await meeting;
    inside.catchUp = catchUp;
    await agree();
    expect([vault.search("newword"), vault.search("oldword")].map((l) => l.map((h) => h.path))).toEqual([["shared/Plans/n.md"], []]);
  });

  it("when git can store nothing at all, it says so soon, and takes it in later", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    for (let i = 0; i < 400; i++) await fs.writeFile(abs(`shared/n${i}.md`), `note ${i}\n`);
    const store = abs(".git/objects");
    const kept = await fs.readdir(store);
    for (const f of [store, ...kept.map((k) => path.join(store, k))]) await fs.chmod(f, 0o555);
    try {
      await expect(vault.syncFromDisk()).rejects.toThrow();
    } finally {
      for (const f of [store, ...kept.map((k) => path.join(store, k))]) await fs.chmod(f, 0o755);
    }
    await agree();
  });

  it("a file or folder that can't be read keeps the others from nothing", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    // however many there are, and whatever comes after them
    await fs.mkdir(abs("shared/Archive"), { recursive: true });
    for (let i = 0; i < 25; i++) await fs.writeFile(abs(`shared/Archive/scan ${i}.pdf`), "scan", { mode: 0 });
    await fs.writeFile(abs("shared/new.md"), "from Obsidian\n");
    await vault.syncFromDisk();
    expect((await vault.history("shared/new.md")).map((h) => h.author)).toEqual([OUTSIDE_AUTHOR.name]);
    await vault.remove("shared/new.md", me);
    await fs.rm(abs("shared/Archive"), { recursive: true });
    // a note that links to a moved one, and can't be changed: the mover is told
    await vault.write("shared/old.md", "one\n", me);
    await vault.write("shared/fixed.md", "see [[old]]\n", me);
    await fs.chmod(abs("shared/fixed.md"), 0o444);
    expect(await vault.move("shared/old.md", "shared/moved.md", me)).toMatchObject({ relinked: [], notRelinked: ["shared/fixed.md"] });
    for (const n of ["fixed", "moved"]) await vault.remove(`shared/${n}.md`, me);
    await vault.write("shared/closed/in.md", "in\n", me);
    await fs.writeFile(abs("shared/locked.md"), "nobody reads this\n");
    await fs.writeFile(abs("shared/outside.md"), "from Obsidian\n");
    await fs.chmod(abs("shared/locked.md"), 0);
    await fs.chmod(abs("shared/closed"), 0);
    try {
      await vault.syncFromDisk();
      expect(vault.list().map((n) => n.path)).toEqual(["shared/closed/in.md", "shared/outside.md"]);
      await vault.write("shared/a.md", "one\n", me);
      expect(await vault.history("shared/a.md")).toHaveLength(1);
    } finally {
      await fs.chmod(abs("shared/closed"), 0o755);
      await fs.chmod(abs("shared/locked.md"), 0o644);
    }
    await agree();
  });
});

describe("renaming a folder by its capitals", () => {
  it("is told from any other move, and left alone where Bubble AI picked the name", async () => {
    for (const p of ["shared/plans/a.md", "projects/x/a.md", "people/usr_1/a.md", "shared/😀 plans/deep/a.md"]) await vault.write(p, "x\n", me);
    const one = await fs.stat(path.join(dir, "SHARED")).then(() => true, () => false);
    const rename = (from: string, to: string) => vault.respelling(from, to);
    expect(rename("shared/plans/a.md", "shared/Plans/a.md")).toEqual(one ? { from: "shared/plans", to: "shared/Plans" } : null);
    expect(rename("projects/x/a.md", "Projects/x/a.md")).toEqual(one ? { from: "projects", to: "Projects" } : null);
    for (const [from, to] of [["shared/plans/a.md", "Shared/plans/a.md"], ["people/usr_1/a.md", "people/USR_1/a.md"], ["shared/plans/a.md", "shared/plans/A.md"], ["shared/plans/a.md", "shared/Plans/b.md"], ["shared/plans/a.md", "shared/plans/a.md"], ["projects/x/a.md", "Projects/X/a.md"], ["shared/plans/a.md", "projects/x/b.md"]]) expect(rename(from, to), to).toBeNull();
    if (!one) return;
    await vault.respell({ from: "shared/😀 plans", to: "shared/😀 Plans" }, me);
    expect(vault.list().map((n) => n.path)).toContain("shared/😀 Plans/deep/a.md");
    expect((await vault.history("shared/😀 Plans/deep/a.md")).map((e) => e.message)).toEqual(["Rename shared/😀 plans -> shared/😀 Plans", "Update shared/😀 plans/deep/a.md"]);
    expect(await vault.syncFromDisk()).toBe(0);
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
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    expect(vault.onDisk("shared/Trip Plan.md")).toBe("shared/Trip Plan.md");
  });
});
