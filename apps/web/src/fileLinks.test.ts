import { Marked } from "marked";
import { describe, expect, it, vi } from "vitest";

// No DOM in this test environment: what's checked is what marked makes, before cleaning.
vi.mock("dompurify", () => ({ default: { sanitize: (h: string) => h, addHook: () => {} } }));

import { fileAddress, findFile, isAddress, parseFileRef, type Lookup } from "./fileLinks.ts";
import { renderMarkdown, renderMessage } from "./markdown.ts";

const who = { me: "agents/agt_1", person: "people/usr_1" };
const first = (link: string, owners = who) => parseFileRef(link, owners).paths[0];
const hrefs = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1]);
const draw = (src: string) => renderMarkdown(src, { files: who });

describe("what a file link's address means", () => {
  it("leaves web, mail, phone and in-app addresses alone", () => {
    for (const a of ["https://a.example/x", "HTTP://a.example", "ftp://a.example/x", "mailto:a@b.c", "tel:+15551234", "//a.example/x", "\\\\a.example\\x", "/\\a.example", "/\t/a.example", "#/files/shared/x"]) expect(isAddress(a), a).toBe(true);
    for (const a of ["shared/x.pdf", "/shared/x.pdf", "bubble-file://shared/x", "file:///Users/a/x", "javascript:alert(1)", "data:text/html,x", "http:x", "#top", "", "x.pdf"]) expect(isAddress(a), a).toBe(false);
  });

  it("reads the ways agents write a path in Files", () => {
    for (const a of ["shared/x.pdf", "/shared/x.pdf", "./shared/x.pdf", "Shared/x.pdf", "files/shared/x.pdf", "Files/shared/x.pdf", "/files/shared/x.pdf", "bubble-file:shared/x.pdf", "bubble-file://shared/x.pdf", "bubble-file:///shared/x.pdf", "file://shared/x.pdf", "sandbox:/shared/x.pdf", "shared/x.pdf:12", "shared/x.pdf#L12-L20", "  shared//x.pdf "]) expect(first(a), a).toBe("shared/x.pdf");
    expect(first("me/notes/a.md")).toBe("agents/agt_1/notes/a.md");
    expect(first("person/Taxes.pdf")).toBe("people/usr_1/Taxes.pdf");
    expect(first("people/usr_2/a.pdf")).toBe("people/usr_2/a.pdf");
    expect(first("agents/kai/a.pdf")).toBe("agents/kai/a.pdf");
    expect(first("teams/Design%20crew/a.pdf")).toBe("teams/Design crew/a.pdf");
  });

  it("reads names with spaces, accents and marks, encoded or not", () => {
    for (const name of ["3 Scanned letter.pdf", "Résumé.pdf", "Report #2.pdf", "Why? [1] (a).pdf", "100% done.pdf"]) {
      expect(first(`shared/${name}`), name).toBe(`shared/${name}`);
      expect(first(`shared/${encodeURIComponent(name)}`), name).toBe(`shared/${name}`);
    }
    // a % and two digits may be part of a name too: both readings are tried
    expect(parseFileRef("shared/a%20b.pdf", who).paths).toEqual(["shared/a b.pdf", "shared/a%20b.pdf"]);
  });

  it("doesn't guess a folder it can't know, or a path on the agent's computer", () => {
    expect(parseFileRef("person/a.pdf", { me: who.me }).paths).toEqual([]);
    expect(parseFileRef("me/a.pdf", {}).paths).toEqual([]);
    for (const a of ["/Users/x/work/report.pdf", "/Users/x/work/shared/report.pdf", "~/shared/report.pdf", "file:///Users/x/report.pdf", "sandbox:/mnt/data/report.pdf", "C:\\Users\\x\\report.pdf", "report.pdf", "out/report.pdf:3", "shared/../people/usr_2/report.pdf", "shared/%2e%2e/report.pdf"]) {
      const ref = parseFileRef(a, who);
      expect(ref.paths.filter((p) => !p.includes("%")), a).toEqual([]);
      expect(ref.names, a).toContain("report.pdf");
    }
  });

  it("gives a link the app's own address where the path says where it leads", () => {
    expect(fileAddress("shared/3%20Scanned%20letter.pdf", who)).toBe("#/files/shared/3%20Scanned%20letter.pdf");
    expect(fileAddress("shared/Report #2.pdf", who)).toBe("#/files/shared/Report%20%232.pdf");
    for (const a of ["report.pdf", "javascript:alert(1)", "", "shared/\uD800"]) expect(fileAddress(a, who), a).toBe("#/files");
  });
});

describe("file links in a chat", () => {
  it("never leaves an address that would load a page over the app", () => {
    for (const a of ["shared/3%20Scanned%20letter.pdf", "bubble-file://shared/x.pdf", "/Users/x/report.pdf", "x.pdf", "#top", "?a=1", "javascript:alert(1)", "data:text/html,x", "vbscript:x", "http:evil", "/api/drive", ""]) {
      const html = draw(`[open](${a})`);
      expect(hrefs(html), a).toHaveLength(1);
      expect(hrefs(html)[0], a).toMatch(/^#\/files(\/|$)/);
      expect(html, a).toContain("data-file=");
      expect(html, a).not.toContain('target="_blank"');
    }
  });

  it("takes an address with spaces or a tag or mention in it as a path", () => {
    const opts = { files: who, handles: new Set(["bot"]) };
    for (const [src, to] of [
      ["[3 Scanned letter.pdf](shared/3 Scanned letter.pdf)", "#/files/shared/3%20Scanned%20letter.pdf"],
      ["[a](shared/Report #final (2).pdf)", "#/files/shared/Report%20%23final%20(2).pdf"],
      ["[a](<shared/Report #final.pdf>)", "#/files/shared/Report%20%23final.pdf"],
      ["[a](shared/@bot/notes.md)", "#/files/shared/%40bot/notes.md"],
      ["**[a [1]](person/My plan.md)**", "#/files/people/usr_1/My%20plan.md"],
      ["see [a](me/x.md).\n\n[b][r]\n\n[r]: shared/x.md", "#/files/agents/agt_1/x.md"],
    ] as const) {
      const html = renderMarkdown(src, opts);
      expect(hrefs(html)[0], src).toBe(to);
      expect(html, src).not.toMatch(/bbl-|class="(tag|mention)/);
    }
    // words in brackets before something that isn't a file stay words
    expect(draw("[a](see the thing.)")).not.toContain("<a");
    expect(draw("`[a](shared/a b.pdf)`")).toContain("<code>[a](shared/a b.pdf)</code>");
    expect(draw("[[Page]](draft)")).toContain('data-wikilink="Page"');
  });

  it("never takes words that aren't a path out of a message", () => {
    for (const src of [
      "Call f[x](t - 0.5) then stop",
      "[Note](ask Sam about the bill from example.com) thanks",
      "[Update](fixed the typo in README.md)",
      "f[x](/ 2 + 1.5)",
      "[x](/ then see notes.txt)",
      "[or](me/you split the bill 50.50)",
    ]) expect(draw(src), src).toBe(`<p>${src}</p>\n`);
    // a bare name with spaces is a file when that file is on the message, or when the words say that name
    expect(hrefs(renderMarkdown("[the report](Weekly report.md)", { files: { ...who, attached: ["Weekly report.md"] } }))).toEqual(["#/files"]);
    expect(draw("[the report](Weekly report.md)")).toBe("<p>[the report](Weekly report.md)</p>\n");
    expect(hrefs(draw("[My Report.pdf](out/My Report.pdf)"))).toEqual(["#/files"]);
    expect(hrefs(draw("[a](/Users/x/My Report.pdf)"))).toEqual(["#/files"]);
    expect(hrefs(draw("[a](shared/My Plan.md#Goals)"))).toEqual(["#/files/shared/My%20Plan.md"]);
  });

  it("writes a web or in-app address the way it was judged, so none loads over the app", () => {
    for (const [a, to] of [
      ["< //evil.example/a>", "//evil.example/a"],
      ["\\\\\\\\evil.example/a", "//evil.example/a"],
      ["/\\\\\\\\evil.example/a", "//evil.example/a"],
      ["< #/settings/security>", "#/settings/security"],
      ["< https://a.example/x>", "https://a.example/x"],
      ["/#/vault", "#/vault"],
    ] as const) expect(hrefs(draw(`[b](${a})`)), a).toEqual([to]);
  });

  it("keeps web links as they were, and a disguised one still says where it goes", () => {
    expect(draw("[x](https://a.example/y)")).toBe(renderMarkdown("[x](https://a.example/y)"));
    expect(draw("[x](mailto:a@b.co) <tel:123> [y](#/files/shared/a)")).not.toContain("data-file");
    expect(draw("[x](www.a.example/y)")).toContain('href="https://www.a.example/y"');
    expect(draw('[x](shared/a.pdf"onmouseover=1)')).not.toMatch(/<a[^>]* onmouseover/);
  });

  it("changes nothing outside a chat, and doesn't reuse one sender's links for another", () => {
    expect(renderMarkdown("[x](shared/a.pdf)")).toBe('<p><a href="shared/a.pdf">x</a></p>\n');
    expect(renderMessage("[x](me/a.pdf)", { files: { me: "agents/a" } })).toContain("#/files/agents/a/a.pdf");
    expect(renderMessage("[x](me/a.pdf)", { files: { me: "agents/b" } })).toContain("#/files/agents/b/a.pdf");
  });

  it("isn't held up by a message made to be slow", () => {
    // each took from 14 seconds to many minutes: marked read the rest of the message again for every one of them
    for (const s of ["[", "](", "[a](", "[a](<", "![a](", "[a](b\"", "[a](b c ", "[a](( ", "*a ", "**a ", "_a ", "[[", "[[a", "[[a]](b:", "[[a]](b:(", "]](b:"])
      for (const end of ["", " x)"]) {
        const began = performance.now();
        draw(s.repeat(Math.floor(39_000 / s.length)) + end);
        expect(performance.now() - began, s + end).toBeLessThan(6_000);
      }
  }, 60_000);

  it("reads every link Markdown has as before", () => {
    const plain = new Marked({ gfm: true, breaks: true });
    const nbsp = "\u00a0";
    for (const s of ["[a](b)", "[a]( b )", "[a](b 'c')", '[a](b "c d")', "[a](b (c d))", '[a](b\n"c")', "[a](<b c>)", '[a](<b c> "d")', "[a](<b> )", "[a](b\n)", "[a](\n b)", "[a]()", "[a](<>)", "[a](b(c)d)", "[a](b(c)", "[a](b\\)c)", `[a](b${nbsp}c)`, "[a [b] c](d)", "[a](b [c](d)", "[a [b](c d](e)", "[![x](y)](z)", "![a](b \"c\")", "[`](` ](a)", "[a](b", "[a](b c", "[a](b\nc)", "[a] (b)", "[a][b]", "see [a](https://x.example/y?z=1&w=(2)), and [b](c)."])
      expect(renderMarkdown(s, { note: false }), s).toBe(plain.parse(s));
    for (const s of ["*a*", "**a** _b_ ***c***", "*a **b** c*", "a*b*c", "a_b_c", "* a", `**${"word ".repeat(380)}end**`, `*${"word ".repeat(900)}end*`]) expect(renderMarkdown(s), s).toBe(plain.parse(s));
  });

  it("reads sources and code in double brackets as written, not as a note's name", () => {
    const html = draw("Paris is the capital[[1]](https://en.wikipedia.org/wiki/Paris_(city)#Top), see [[2]](https://b.example/@bot).");
    expect(html.replace(/<[^>]*>/g, "")).toBe("Paris is the capital[1], see [2].\n");
    expect(hrefs(html)).toEqual(["https://en.wikipedia.org/wiki/Paris_(city)#Top", "https://b.example/@bot"]);
    for (const code of ["Run if [[ -z $x ]]; then", "df[[name]]", "grid = [[0]]", "m = [[1, 2.5]]", 'a = [["x","y"]]', "[[$x]]"]) expect(draw(code), code).not.toContain("wikilink");
    for (const name of ["2026-12-26", "Plan 2", "me/ideas"]) expect(draw(`([[${name}]])`), name).toContain(`data-wikilink="${name}"`);
    // a note keeps Obsidian's way
    expect(renderMarkdown("grid [[0]]")).toContain('data-wikilink="0"');
  });

  it("keeps a source, a note's name and what's between them apart", () => {
    const names = (html: string) => [...html.matchAll(/data-wikilink="([^"]*)"/g)].map((m) => m[1]);
    for (const src of [
      "Costs went up [[1]](https://a.example/x).\n\nNext steps are below.\n\nSee [[Plan]] for details.",
      "Costs went up [[1]](https://a.example/x), see [[Plan]].",
      "- up [[1]](https://a.example/x)\n- down\n- see [[Plan]]",
      "see [[Plan]] and [[1]](https://a.example/x)",
      // words with a bracket of their own, and brackets nothing closes
      "[[see [1]]](https://a.example/x) and [[Plan]]",
      "[[see [1]](https://a.example/x) and [[Plan]]",
      "[1](https://a.example/x) [[ and\n[[Plan]]",
    ]) {
      const html = draw(src);
      expect(names(html), src).toEqual(["Plan"]);
      expect(hrefs(html).filter((a) => a !== "#/vault"), src).toEqual(["https://a.example/x"]);
      for (const words of src.match(/Costs went up|Next steps are below\.|down|for details/g) ?? []) expect(html.replace(/<a [\s\S]*?<\/a>/g, ""), src).toContain(words);
    }
    // the same words as a source's and as a name
    expect(names(draw("[[House rules]](https://a.example/x), then [[House rules]]"))).toEqual(["House rules"]);
  });

  it("a picture that is a path links to it, spaces or not", () => {
    for (const [src, words, to] of [
      ["![chart](shared/My Chart.png)", "chart", "#/files/shared/My%20Chart.png"],
      ["![chart](shared/chart.png)", "chart", "#/files/shared/chart.png"],
      ["![](shared/chart.png)", "Image", "#/files/shared/chart.png"],
    ] as const) {
      const html = draw(src);
      expect(html.replace(/<[^>]*>/g, "").trim(), src).toBe(words);
      expect(hrefs(html), src).toEqual([to]);
      expect(html).toContain("data-file=");
    }
    expect(draw("![x](https://a.example/x.png)")).toContain("remote-image");
    expect(renderMarkdown("![x](shared/x.png)")).toContain('<img src="shared/x.png"');
  });

  it("a note's name in double brackets is a link in a chat, with an address of the app's own", () => {
    expect(draw("see [[House rules]] and [[me/ideas|my ideas]]")).toBe('<p>see <a class="wikilink" href="#/vault" data-wikilink="House rules">House rules</a> and <a class="wikilink" href="#/vault" data-wikilink="me/ideas">my ideas</a></p>\n');
    expect(renderMarkdown("[[House rules]]")).toBe('<p><a class="wikilink" data-wikilink="House rules">House rules</a></p>\n');
  });
});

describe("opening a file link", () => {
  const no = (status: number) => Object.assign(new Error("no"), { status });
  const look = (files: string[], notes: string[] = []): Lookup => ({
    info: async (path) => {
      const found = files.find((f) => f.toLowerCase() === path.toLowerCase());
      if (!found) throw no(404);
      return { path: found };
    },
    notes: async () => notes.map((path) => ({ path })),
    agents: [{ id: "agt_2", handle: "kai" }],
  });
  const attached = [{ fileId: "f1", name: "Report.pdf" }, { fileId: "f2", name: "Résumé.pdf" }];

  it("takes the message's own attachment first", async () => {
    for (const a of ["report.pdf", "shared/Report.pdf", "/Users/x/out/report.pdf", "bubble-file://shared/report.pdf", "/api/files/f1"]) expect(await findFile(a, who, attached, look(["shared/Report.pdf"])), a).toEqual({ file: attached[0] });
    expect(await findFile("out/Re%CC%81sume%CC%81.pdf", who, attached, look([]))).toEqual({ file: attached[1] });
  });

  it("doesn't pick between attachments of one name", async () => {
    const two = [{ fileId: "f_old", name: "notes.txt" }, { fileId: "f_new", name: "notes.txt" }];
    expect(await findFile("/Users/k/v2/notes.txt", who, two, look([]))).toEqual({ several: true });
    expect(await findFile("/api/files/f_new", who, two, look([]))).toEqual({ file: two[1] });
    // a path in Files still says which one
    expect(await findFile("shared/notes.txt", who, two, look(["shared/notes.txt"]))).toEqual({ route: { view: "files", path: "shared/notes.txt" } });
  });

  it("opens the file a link to one of its headings is in", async () => {
    expect(first("shared/Plan.md#Goals")).toBe("shared/Plan.md");
    expect(await findFile("shared/Plan.md#Goals", who, [], look(["shared/Plan.md"]))).toEqual({ route: { view: "files", path: "shared/Plan.md" } });
    expect(await findFile("Report.pdf#page=2", who, attached, look([]))).toEqual({ file: attached[0] });
    // a # that's part of a name stays in it
    expect(first("shared/Report #2.pdf")).toBe("shared/Report #2.pdf");
    expect(first("shared/v1.b#2.pdf")).toBe("shared/v1.b#2.pdf");
  });

  it("then a file in Files, then a note in the Vault", async () => {
    expect(await findFile("shared/a.md", who, [], look(["shared/A.md"], ["shared/a.md"]))).toEqual({ route: { view: "files", path: "shared/A.md" } });
    expect(await findFile("me/plan.md", who, [], look([], ["agents/agt_1/plan.md"]))).toEqual({ route: { view: "vault", path: "agents/agt_1/plan.md" } });
    expect(await findFile("agents/kai/plan", who, [], look([], ["agents/agt_2/plan.md"]))).toEqual({ route: { view: "vault", path: "agents/agt_2/plan.md" } });
    expect(await findFile("shared/", who, [], look([]))).toEqual({ route: { view: "files", path: "shared" } });
  });

  it("says nothing is there for what's missing or closed to the reader", async () => {
    expect(await findFile("shared/no.pdf", who, attached, look([]))).toBeNull();
    expect(await findFile("/Users/x/no.pdf", who, attached, look(["shared/no.pdf"]))).toBeNull();
    expect(await findFile("people/usr_2/a.pdf", who, [], { ...look([]), info: async () => { throw no(403); } })).toBeNull();
    await expect(findFile("shared/a.pdf", who, [], { ...look([]), info: async () => { throw no(500); } })).rejects.toThrow();
  });
});
