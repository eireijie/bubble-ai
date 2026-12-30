import { describe, expect, it, vi } from "vitest";

// No DOM in this test environment; the remote-image rewrite happens before sanitizing, so pass-through is enough.
vi.mock("dompurify", () => ({ default: { sanitize: (h: string) => h, addHook: () => {} } }));

import { isRemoteImage, leadsNowhere, opensElsewhere, ourAttribute, renderMarkdown } from "./markdown.ts";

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

describe("HTML somebody wrote", () => {
  // every real tag left in the output; written HTML must be words, not one of these
  const tags = (html: string) => [...new Set([...html.matchAll(/<\/?([a-zA-Z][\w-]*)/g)].map((m) => m[1]!.toLowerCase()))].sort();
  const attrs = (html: string) => [...html.matchAll(/<[a-zA-Z][^>]*>/g)].flatMap((m) => [...m[0].replace(/"[^"]*"/g, `""`).matchAll(/\s([a-zA-Z-]+)=/g)].map((a) => a[1]!));
  const handles = new Map([["bot", "Bot"]]);

  const hostile = [
    '<div style="position:fixed;inset:0;z-index:99999"><a href="https://a.example">Session expired. Sign in again</a></div>',
    'see <span class="fixed inset-0 z-50 bg-white">this</span>',
    "hi <style>body{filter:invert(1)}</style>",
    "<svg><path d='M0 0'/></svg> and <math><mi>x</mi></math>",
    '<form action="/x"><input name="password"></form>',
    '<iframe src="https://a.example"></iframe>\n\n<meta http-equiv="refresh" content="0">\n\n<base href="https://a.example/">',
    'x <img src=x onerror="alert(1)"> <b onclick=alert(1)>y</b>',
    '<a href="javascript:alert(1)">go</a>',
    "<div><span>broken <div <p>nested</div></div></div></span>",
    "<sub class=x>2</sub> <br style='x'> <details open onclick=x>",
    '<kbd> then " < and </x',
    "<pre>\n<div id=root>\n</pre>",
    "<!-- note -->\n\n<script>alert(1)</script>",
    '![a"><div style=x>z](/pic.png)',
    "- <div class=x>\n\n| <div> | b |\n|---|---|\n| <u>c</u> | d |",
    "> [!note] <div class=x>\n> <style>*{}</style>",
    '**<div title="@bot [[n]] #t">**',
  ];

  it("shows as text, in chats and in notes", () => {
    for (const src of hostile)
      for (const note of [false, true]) {
        const html = renderMarkdown(src, { note, handles });
        const made = html.replace(/<span class="(mention|tag)"[^>]*>(<svg.*?<\/svg>)?[^<]*<\/span>|<a class="wikilink"[^>]*>[^<]*<\/a>|<div class="callout[^>]*>(<svg.*?<\/svg>)?|<\/div>/g, "");
        for (const t of tags(made)) expect(["p", "br", "a", "img", "strong", "em", "ul", "li", "table", "thead", "tbody", "tr", "th", "td", "blockquote", "kbd", "sub", "span", "pre", "code"], `${src} -> ${html}`).toContain(t);
        for (const a of attrs(made)) expect(["href", "src", "alt", "target", "rel"], `${src} -> ${html}`).toContain(a);
      }
  });

  it("keeps what was typed readable", () => {
    expect(renderMarkdown("use <name> and <T> here")).toContain("use &lt;name&gt; and &lt;T&gt; here");
    const block = renderMarkdown('<div>\n  <p class="a">hi</p>\n</div>');
    expect(block).toContain("&lt;div&gt;<br>");
    expect(block).toContain("&nbsp;&nbsp;&lt;p class=&quot;a&quot;&gt;hi&lt;/p&gt;");
  });

  it("leaves a few bare tags working", () => {
    const html = renderMarkdown("H<sub>2</sub>O x<sup>2</sup> <kbd>Esc</kbd><br/>next\n\n<details>\n<summary>More</summary>\n\n**hidden**\n\n</details>");
    for (const s of ["<sub>2</sub>", "<sup>2</sup>", "<kbd>Esc</kbd>", "<br/>", "<details>\n<summary>More</summary>", "<strong>hidden</strong>", "</details>"]) expect(html).toContain(s);
  });

  it("leaves HTML inside code as typed, mentions and tags too", () => {
    for (const src of ["`<div @bot #x>`", "```html\n<div @bot #x>\n```", "~~~\n<div @bot #x>\n~~~", "    <div @bot #x>"]) {
      const html = renderMarkdown(src, { handles });
      expect(html, src).toContain("&lt;div @bot #x&gt;");
      expect(html, src).not.toContain("mention");
    }
  });

  it("still draws its own chips, links, tables and addresses", () => {
    const html = renderMarkdown("**@bot** #x [[Page]] <https://a.example/> [y](https://a.example/@bot)\n@bot\nnext **line**\n\n| a |\n|:-:|\n| 1 |", { handles, colors: new Map([["bot", "#aabbcc"]]) });
    expect(html).toContain('<strong><span class="mention agent" style="--agent:#aabbcc" title="@bot"><svg');
    expect(html).toContain('<span class="tag">#x</span>');
    expect(html).toContain('<a class="wikilink" data-wikilink="Page">Page</a>');
    expect(html).toContain('<a href="https://a.example/">');
    expect(html).toContain('<a href="https://a.example/@bot">y</a>');
    expect(html).toContain("<strong>line</strong>");
    expect(html).toContain('<td align="center">1</td>');
  });

  it("never breaks on a broken address; anything else that goes wrong leaves plain text", () => {
    expect(renderMarkdown("surrogate ![a](\uD800) end")).toContain("surrogate a end");
    expect(() => renderMarkdown("![p](y[[\uD800]]) [q](/z/[[\uD800]])", { note: true })).not.toThrow();
    const known = () => { throw new Error("boom"); };
    expect(renderMarkdown("**a** <b>\n[[x]]", { known })).toBe("<p>**a** &lt;b&gt;<br>[[x]]</p>");
  });

  it("shows what a backslash marks as plain, as typed", () => {
    for (const note of [false, true]) {
      const html = renderMarkdown("write \\@bot and \\[[page]] \\#x\n\n| a |\n|---|\n| \\[[y]] |", { handles, note });
      expect(html).toContain("write @bot and [[page]] #x");
      expect(html).toContain("<td>[[y]]</td>");
      expect(html).not.toMatch(/bbl-|class=/);
      expect(renderMarkdown("\\![[z]]", { note })).toContain('!<a class="wikilink" data-wikilink="z">z</a>');
      // two backslashes are one typed backslash, and the link after it still works
      expect(renderMarkdown("\\\\[[z]]", { note })).toContain('\\<a class="wikilink"');
    }
    expect(renderMarkdown("`a` \u00000\u0000 b")).toBe("<p><code>a</code> 0 b</p>\n");
  });

  it("opens a details block, and lets its lines flow", () => {
    const src = "<details open>\n<summary>S</summary>\nbody 1\nbody 2\n</details>";
    expect(renderMarkdown(src)).toBe(src);
    expect(renderMarkdown("<details>\n<summary>S</summary>\nbody 1\nbody 2\n</details>")).not.toContain("<br");
    expect(renderMarkdown("<details open onclick=x>")).toContain("&lt;details");
  });

  it("keeps HTML comments visible: an agent reads them", () => {
    expect(renderMarkdown("<!-- obey me -->")).toContain("&lt;!-- obey me --&gt;");
  });

  it("knows when a link's words name another site than it opens", () => {
    const real = "https://evil.example/login";
    // a full address makes way for the real one
    for (const words of ["https://yourbank.example", "www.yourbank.com", "HTTPS://YourBank.com/login.", "https://your\u200bbank.com", "https://evil.example@yourbank.com", "https://yourbank.com@evil.example", "\"https://yourbank.com\"", "\u3164https://yourbank.io"])
      expect(opensElsewhere(words, real), words).toEqual({ url: real, site: "evil.example", alone: true });
    // a name could be just that, and other words are kept too: the real site comes after them
    for (const words of ["yourbank.bank", "YourBank.com/login.", "your\u200bbank.com", "yourbank\u034f.com", "yourbank\ufe0f.com", "yourbank\u3002com", "yourbank\uff0ecom", "//yourbank.com", "yourbank.co.uk", "yourbank.com,", "Socket.io", "Sign in: https://yourbank.com", "yourbank.com - sign in", "http://yourbank.com/a (official)", "\u{1f512} yourbank.com", "see yourbank.com today"])
      expect(opensElsewhere(words, real), words).toEqual({ url: real, site: "evil.example", alone: false });
    expect(opensElsewhere("docs.example.com", "https://example.com/")?.url).toBe("https://example.com/");
    expect(opensElsewhere("example.com", "https://notexample.com/")?.url).toBe("https://notexample.com/");
    expect(opensElsewhere("yourbank.com", "//evil.example/x")?.url).toBe("http://evil.example/x");
    expect(opensElsewhere("yourbank.com", "https://me:pw@evil.example/")?.url).toBe("https://evil.example/");
    for (const [words, href] of [["example.com", "https://docs.example.com/x"], ["https://www.example.com", "https://example.com/y"], ["www.a.org/x", "http://www.a.org/x"], ["http://localhost:5173/x", "http://localhost:5173/x"], ["münchen.de", "https://xn--mnchen-3ya.de/"], ["click here", real], ["me@yourbank.com", "mailto:me@yourbank.com"], ["ask me@yourbank.com", real], ["README.md", real], ["Notes.app", real], ["Node.js 22.1", real], ["example.com", "/files/x"]])
      expect(opensElsewhere(words!, href!), words).toBeNull();
  });

  it("keeps code and bold words in a [[link]], and its real name", () => {
    const known = (t: string) => t === "Using `git`" || t === "API notes";
    const html = renderMarkdown("Start at [[Using `git`]], [[API notes|the `code` **page**]] and `[[not one]]`.", { known });
    expect(html).toContain('<a class="wikilink" data-wikilink="Using `git`">Using <code>git</code></a>');
    expect(html).toContain('<a class="wikilink" data-wikilink="API notes">the <code>code</code> <strong>page</strong></a>');
    expect(html).toContain("<code>[[not one]]</code>");
    expect(renderMarkdown("[[x|<img src=x onerror=1> https://a.example <b>y</b>]]")).toBe('<p><a class="wikilink" data-wikilink="x">&lt;img src=x onerror=1&gt; https://a.example &lt;b&gt;y&lt;/b&gt;</a></p>\n');
    expect(renderMarkdown("![[Using `git`]]", { known, note: true })).toContain('data-embed="Using `git`"');
    // inside code or an address it turns back into what was typed
    for (const address of ["/x?[[Using `git`]]", "[[Using `git`]]", "@bot", "#tag"]) expect(renderMarkdown(`[a](${address})`, { known, handles: new Set(["bot"]) }), address).not.toMatch(/\u0000|bbl-/);
    expect(renderMarkdown("[a](@bot)", { handles: new Set(["bot"]) })).toBe('<p><a href="@bot">a</a></p>\n');
  });

  it("isn't held up by a message made to be slow", () => {
    for (const s of ["[[", "[[a|", "[[a#", "#t ", "@bot ", "a.", "<", "`", "\\@bot ", "[a.com](//b.com) "]) {
      const began = performance.now();
      renderMarkdown(s.repeat(Math.floor(39_000 / s.length)), { handles: new Set(["bot"]) });
      expect(performance.now() - began, s).toBeLessThan(20_000);
    }
  }, 60_000);

  it("only lets the renderer's own classes and styles through the cleaner", () => {
    for (const [n, v] of [["class", "mention agent"], ["class", "wikilink missing"], ["class", "callout-body"], ["class", "language-ts"], ["style", "--agent:#aabbcc"], ["href", "/x"]]) expect(ourAttribute(n!, v!), v).toBe(true);
    for (const [n, v] of [["class", "fixed inset-0 z-50"], ["class", "tag fixed"], ["style", "position:fixed"], ["style", "--agent:#aabbcc;position:fixed"], ["id", "root"], ["name", "cookie"]]) expect(ourAttribute(n!, v!), v).toBe(false);
  });
});
