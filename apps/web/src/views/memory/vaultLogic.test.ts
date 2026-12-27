import { describe, expect, it } from "vitest";
import { FILES_TAB, PASSWORDS_TAB, isItemTab, refForTab, tabForRef, GRAPH_TAB, closeTab, handoffParty, linkText, plainSnippet, matchesNote, openInTabs, openLink, outline, parseQuery, retab, suggestNotes, toggleTask, wordCount } from "./vaultLogic.ts";

describe("parseQuery / matchesNote", () => {
  it("reads operators, phrases and words", () => {
    expect(parseQuery('tag:#Launch path:shared/projects file:web "two words" plan OR x')).toEqual({ tags: ["launch"], paths: ["shared/projects"], files: ["web"], phrases: ["two words"], words: ["plan", "x"] });
  });
  const n = { path: "shared/projects/website-launch.md", title: "Website launch", tags: ["launch/2026", "web"] };
  it("matches tags (nested too), paths, loose file names and words", () => {
    expect(matchesNote(n, parseQuery("tag:launch"))).toBe(true);
    expect(matchesNote(n, parseQuery("tag:#web path:projects file:website_launch"))).toBe(true);
    expect(matchesNote(n, parseQuery("website launch"))).toBe(true);
    expect(matchesNote(n, parseQuery("tag:other"))).toBe(false);
    expect(matchesNote(n, parseQuery("path:topics"))).toBe(false);
  });
});

describe("outline", () => {
  it("lists headings outside code and front matter, links as text", () => {
    const c = "---\ntitle: x\n---\n# Top\ntext\n```\n# not this\n```\n## See [[Brand voice|voice]]\n### Deep ##";
    expect(outline(c)).toEqual([
      { level: 1, text: "Top", index: 0 },
      { level: 2, text: "See voice", index: 1 },
      { level: 3, text: "Deep", index: 2 },
    ]);
  });
});

describe("toggleTask", () => {
  it("ticks the nth task, skipping code", () => {
    const c = "- [ ] a\n```\n- [ ] code\n```\n> - [x] quoted\n* [ ] b";
    expect(toggleTask(c, 0)).toBe("- [x] a\n```\n- [ ] code\n```\n> - [x] quoted\n* [ ] b");
    expect(toggleTask(c, 1)).toBe("- [ ] a\n```\n- [ ] code\n```\n> - [ ] quoted\n* [ ] b");
    expect(toggleTask(c, 2)).toBe("- [ ] a\n```\n- [ ] code\n```\n> - [x] quoted\n* [x] b");
    expect(toggleTask(c, 9)).toBe(c);
  });
});

describe("[[ suggestions", () => {
  it("finds the link being typed", () => {
    expect(openLink("see [[Bra", 9)).toEqual({ start: 4, query: "Bra" });
    expect(openLink("see [[Brand]] x", 15)).toBeNull();
    expect(openLink("[[a\nb", 5)).toBeNull();
    expect(openLink("[[Plan#Sec", 10)).toEqual({ start: 0, query: "Plan" });
  });
  const notes = [
    { path: "shared/topics/brand-voice.md", title: "Brand voice", updatedAt: 1 },
    { path: "agents/a/rebrand.md", title: "Rebrand", updatedAt: 5 },
    { path: "shared/x.md", title: "Other", updatedAt: 9 },
  ];
  it("ranks names starting with the text first", () => {
    expect(suggestNotes(notes, "bra").map((n) => n.title)).toEqual(["Brand voice", "Rebrand"]);
    expect(suggestNotes(notes, "").map((n) => n.title)).toEqual(["Other", "Rebrand", "Brand voice"]);
  });
  it("links by file name unless two notes share it", () => {
    expect(linkText("shared/topics/brand-voice.md", notes)).toBe("brand-voice");
    expect(linkText("a/plan.md", [{ path: "a/plan.md" }, { path: "b/Plan.md" }])).toBe("a/plan");
    expect(linkText("shared/topics/brand-voice.md", notes, "Brand voice")).toBe("brand-voice|Brand voice");
    expect(linkText("shared/plan.md", [{ path: "shared/plan.md" }], "Plan")).toBe("plan");
  });
});

describe("tabs", () => {
  it("replaces the current tab, or opens a new one", () => {
    const t = { list: ["a.md", "b.md"], active: 0 };
    expect(openInTabs(t, "c.md")).toEqual({ list: ["c.md", "b.md"], active: 0 });
    expect(openInTabs(t, "c.md", true)).toEqual({ list: ["a.md", "b.md", "c.md"], active: 2 });
    expect(openInTabs(t, "b.md")).toEqual({ list: ["a.md", "b.md"], active: 1 });
    expect(openInTabs({ list: [], active: 0 }, GRAPH_TAB)).toEqual({ list: [GRAPH_TAB], active: 0 });
  });
  it("closes and follows moves", () => {
    expect(closeTab({ list: ["a", "b", "c"], active: 2 }, 2)).toEqual({ list: ["a", "b"], active: 1 });
    expect(closeTab({ list: ["a", "b", "c"], active: 2 }, 0)).toEqual({ list: ["b", "c"], active: 1 });
    expect(closeTab({ list: ["a"], active: 0 }, 0)).toEqual({ list: [], active: 0 });
    expect(retab({ list: ["a", "b"], active: 1 }, "a", "z")).toEqual({ list: ["z", "b"], active: 1 });
    expect(retab({ list: ["a", "b"], active: 1 }, "b", null)).toEqual({ list: ["a"], active: 0 });
  });
});

it("counts words and names handoff parties", () => {
  expect(wordCount("---\na: b\n---\nOne two, three [[x]]")).toBe(4);
  expect(handoffParty(["@nova", "#web", "all agents"])).toBe("nova, web team, All agents");
});

it("turns a note's line into plain words for a search result", () => {
  expect(plainSnippet("Owner: [[Sam]]. ## Tasks - [x] Pick hosting ([[cloudflare-pages|Cloudflare Pages]]) - [ ] Write **copy**")).toBe("Owner: Sam. Tasks Pick hosting (Cloudflare Pages) Write **copy**");
  expect(plainSnippet("> [!note] Handoff see [[Plan#Goals]]")).toBe("Handoff see Plan");
});

describe("vault item tabs", () => {
  it("round-trips refs and tabs", () => {
    for (const ref of ["vault://note/shared/a%20b.md", "vault://file/fil_1", "vault://password/vlt_1"]) expect(refForTab(tabForRef(ref)!)).toBe(ref);
    expect(tabForRef("vault://note/shared/a%20b.md")).toBe("shared/a b.md");
    expect(tabForRef("vault://file/fil_1")).toBe("@file/fil_1");
    expect(tabForRef("vault://password/vlt_1")).toBe("@password/vlt_1");
  });
  it("gives null for garbage and for list tabs", () => {
    for (const bad of ["", "nope", "vault://thing/x", "vault://note/../x.md", "vault://file/a b", "javascript:alert(1)"]) expect(tabForRef(bad)).toBeNull();
    for (const t of [GRAPH_TAB, FILES_TAB, PASSWORDS_TAB, "@file/", "@password/a b", "@other", ""]) expect(refForTab(t)).toBeNull();
  });
  it("knows item tabs", () => {
    expect(isItemTab(FILES_TAB) && isItemTab(PASSWORDS_TAB) && isItemTab("@file/x") && isItemTab("@password/x")).toBe(true);
    expect(isItemTab(GRAPH_TAB) || isItemTab("shared/a.md")).toBe(false);
  });
});
