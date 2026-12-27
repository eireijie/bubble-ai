import { describe, expect, it, vi } from "vitest";

// No DOM in this test environment; the remote-image rewrite happens before sanitizing, so pass-through is enough.
vi.mock("dompurify", () => ({ default: { sanitize: (h: string) => h, addHook: () => {} } }));

import { isRemoteImage, renderMarkdown } from "./markdown.ts";

describe("markdown remote images", () => {
  it("renders a remote image as a link that opens safely in a new tab", () => {
    const html = renderMarkdown("![a cat](https://tracker.example.com/pixel.png?u=1)");
    expect(html).not.toContain("<img");
    expect(html).toContain('href="https://tracker.example.com/pixel.png?u=1"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain("Image: a cat");
  });

  it("falls back to the host when there is no alt text, including protocol-relative urls", () => {
    expect(renderMarkdown("![](http://evil.test/x.gif)")).toContain("Image: evil.test");
    expect(renderMarkdown("![](//evil.test/x.gif)")).not.toContain("<img");
  });

  it("keeps same-origin, data and blob images inline", () => {
    expect(renderMarkdown("![x](/api/files/abc)")).toContain("<img");
    expect(renderMarkdown("![x](data:image/png;base64,AAAA)")).toContain("<img");
    expect(renderMarkdown("![x](blob:http://localhost/1234)")).toContain("<img");
  });

  it("classifies addresses", () => {
    expect(isRemoteImage("https://a.example/x.png")).toBe(true);
    expect(isRemoteImage("HTTP://a.example/x.png")).toBe(true);
    expect(isRemoteImage("/x.png")).toBe(false);
    expect(isRemoteImage("data:image/gif;base64,R0lG")).toBe(false);
  });
});

describe("memory notes", () => {
  it("draws callouts, ticking tasks and embeds; chats stay as before", async () => {
    const { renderMarkdown } = await import("./markdown.ts");
    const src = "> [!warning] Careful\n> body **bold**\n\n- [ ] one\n- [x] two\n\n![[Brand voice]]\n\n```\n> [!note] code\n```";
    const html = renderMarkdown(src, { note: true, known: () => true });
    expect(html).toContain('class="callout" data-callout="warning"');
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('data-task="0"');
    expect(html).toContain('data-task="1"');
    expect(html).not.toMatch(/disabled/);
    expect(html).toContain('data-embed="Brand voice"');
    expect((html.match(/class="callout"/g) ?? []).length).toBe(1);
    const chat = renderMarkdown(src);
    expect(chat).not.toContain("callout");
    expect(chat).not.toContain("data-embed");
  });
});

describe("vault links", () => {
  const link = (ref: string, label: string) => `<a class="vaultlink" data-vaultref="${ref}">${label}</a>`;
  it("renders [label](vault://…), autolinks and bare refs as followable chips", () => {
    expect(renderMarkdown("[Bank](vault://password/vlt_1)")).toContain(link("vault://password/vlt_1", "Bank"));
    expect(renderMarkdown("<vault://file/fil_1>")).toContain(link("vault://file/fil_1", "File fil_1"));
    expect(renderMarkdown("see vault://note/shared/a%20b.md now")).toContain(link("vault://note/shared/a%20b.md", "a b"));
  });
  it("never produces a vault: href", () => {
    for (const src of ["[Bank](vault://password/vlt_1)", "<vault://file/fil_1>", "vault://note/a.md"]) expect(renderMarkdown(src)).not.toMatch(/href="vault:/i);
  });
  it("leaves invalid refs and hostile ones inert", () => {
    const bad = renderMarkdown('[x](vault://password/"><img onerror=alert(1)>)');
    // (stripping the stray <img onerror> is DOMPurify's job, which this file mocks out)
    expect(bad).not.toMatch(/<a /);
    expect(bad).not.toContain("data-vaultref");
    expect(bad).not.toMatch(/href="vault:/i);
    const js = renderMarkdown("[x](javascript:alert(1))");
    expect(js).not.toContain("data-vaultref");
    expect(renderMarkdown("[x](vault://note/../etc.md)")).not.toContain("data-vaultref");
  });
  it("reads [[vault://…|label]] as a vault link, not a note name, and keeps #tags out of it", () => {
    const html = renderMarkdown("[[vault://password/vlt_1|Bank]] and [[vault://note/shared/a%23b.md]]", { known: () => false, note: true });
    expect(html).toContain(link("vault://password/vlt_1", "Bank"));
    expect(html).toContain('data-vaultref="vault://note/shared/a%23b.md"');
    expect(html).not.toContain("data-wikilink");
    expect(html).not.toContain('class="tag"');
    expect(renderMarkdown("[[vault://password/not ok|x]]")).not.toContain("data-vaultref");
  });
  it("works in notes and keeps links inside code as text", () => {
    expect(renderMarkdown("- [Bank](vault://password/vlt_1)", { note: true })).toContain('data-vaultref="vault://password/vlt_1"');
    expect(renderMarkdown("`vault://file/fil_1`")).not.toContain("data-vaultref");
  });
});
