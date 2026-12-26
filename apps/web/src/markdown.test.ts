import { describe, expect, it, vi } from "vitest";

// No DOM in this test environment; the remote-image rewrite happens before sanitizing, so pass-through is enough.
vi.mock("dompurify", () => ({ default: { sanitize: (h: string) => h, addHook: () => {} } }));

import { isRemoteImage, leadsNowhere, renderMarkdown } from "./markdown.ts";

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

  it("knows a picture address that leads nowhere in a chat", () => {
    for (const s of ["x", "pic.png", " ../a.jpg", "javascript:alert(1)", "data:text/html,x"]) expect(leadsNowhere(s), s).toBe(true);
    for (const s of ["/api/files/abc", "https://a.example/x.png", "//a.example/x.png", "data:image/png;base64,AAAA", "blob:http://localhost/1"]) expect(leadsNowhere(s), s).toBe(false);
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
