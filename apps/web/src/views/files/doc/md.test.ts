import { describe, expect, it } from "vitest";
import { blockHtml, readBlocks } from "./dom.ts";
import { fakeDom } from "./fakeDom.ts";
import { assemble, blockMd, joinDoc, parseBlock, parseDoc, splitDoc, writeDoc, type Kept } from "./md.ts";

/** Load a file the way the editor does: a record per block, each with what the screen would write. */
export function open(text: string) {
  const split = splitDoc(text);
  const records = new Map<number, Kept>();
  const html = split.pieces
    .map((p, i) => {
      const html = blockHtml(parseBlock(p.raw, i === 0), i);
      const base = readBlocks(fakeDom(html)).map((s) => blockMd(s.block)).join("\n\n");
      records.set(i, { raw: p.raw, gap: p.gap, base, next: i + 1 < split.pieces.length ? i + 1 : null });
      return html;
    })
    .join("");
  const doc = { lead: split.lead, tail: split.pieces.at(-1)?.gap ?? "\n", eol: split.eol };
  const save = (screen: string) => assemble(doc, records, readBlocks(fakeDom(screen)).map((s) => ({ id: s.id, md: blockMd(s.block) })));
  return { html, save, records };
}

const SAMPLES: Record<string, string> = {
  "the board's doc": "# Supplier list\n\nOrder by 2 PM for next-day delivery. Call before changing a standing order.\n\n| Supplier | Brings | Days |\n| --- | --- | --- |\n| Hollis Mill | Flour, rye, bran | Monday, Thursday |\n| Green Gate Dairy | Butter, milk, cream | Every morning |\n\n## Before the holidays\n\nHollis Mill closes from December 24 to 27.\n",
  "nested lists": "- one\n- two\n  - two a\n  - two b\n    1. deep\n    2. deeper\n- three\n\n1. first\n2. second\n\n* [ ] milk\n* [x] bread\n* [ ] \n",
  "loose list": "- one\n\n- two\n\n\n- three\n",
  "list with paragraphs inside": "1. Step one\n\n   More about step one.\n\n       code in an item\n\n2. Step two\n",
  code: "Text:\n```js\nconst a = `b`;\n\nif (a) {\n  go();\n}\n```\n\n~~~\n```\n~~~\n\n    indented code\n\n    more of it\n",
  "unclosed fence": "Before\n\n```\nnever closed\n\n# not a heading\n",
  html: "<div align=\"center\">\n  <img src=\"x.png\">\n</div>\n\n<!-- a comment\n\nover lines -->\n\nText with <span style=\"color:red\">inline</span> <br> html.\n",
  "front matter": "---\ntitle: Menu\ntags: [a, b]\n\n---\n\n# Menu\n",
  "front matter only": "---\na: 1\n---",
  crlf: "# Title\r\n\r\nLine one\r\nline two\r\n\r\n- a\r\n- b\r\n\r\n| x | y |\r\n|---|---|\r\n| 1 | 2 |\r\n",
  "no trailing newline": "# Title\n\nlast line",
  "extra blank lines": "\n\n# Title\n\n\n\nBody\n\n\n",
  "no blank lines between blocks": "# Title\nText right under.\n- and a list\n> then a quote\n## Again\n",
  "uneven table": "|a|b|c|\n|:--|:-:|--:|\n|1|2\n|`x\\|y`|**b**|a \\| b|\n",
  "table with extra cells": "| a |\n| --- |\n| 1 | 2 |\n",
  quote: "> A quote\n> over two lines\n>\n> - with a list\n\n> [!note] A callout\n> body\n\n> lazy\nquote\n",
  "setext headings": "Title\n=====\n\nSub\n---\n",
  rules: "a\n\n---\n\n***\n\n_ _ _\n",
  inline: "**bold** __also__ *it* _it_ ***both*** ~~gone~~ `code` ``co`de`` snake_case 2 * 3 * 4 \\*not\\* &amp; &copy; [link](https://x.com \"T\") [ref][1] [[Wiki|alias]] note[^1] <https://auto.link> ![pic](Photo%201.png) a\u00a0b\n",
  "hard breaks": "one  \ntwo\\\nthree\nfour\n",
  definitions: "[1]: https://example.com\n[2]: <https://example.org> \"Two\"\n\n[^1]: A footnote.\n",
  "odd things": ": definition?\n\n::: warning\ninside\n:::\n\n$$\nx^2\n$$\n\n{% include %}\n",
  "trailing spaces": "text   \n\n## heading ##   \n",
  "tabs": "-\titem\n\n\tcode\n",
  empty: "",
  "only blank lines": "\n\n",
  emoji: "# Café 🥐\n\nנהדר · 中文\n",
};

describe("opening and saving an untouched doc", () => {
  for (const [name, text] of Object.entries(SAMPLES)) {
    it(`${name}: the same bytes`, () => {
      expect(joinDoc(splitDoc(text))).toBe(text);
      const doc = open(text);
      // the editor writes nothing for blank files; it never saves an untouched one
      expect(doc.save(doc.html)).toBe(splitDoc(text).pieces.length ? text : "");
    });
  }
  it("holds for random glue between samples, in both line endings", () => {
    const all = Object.values(SAMPLES).filter((s) => !s.startsWith("---") && !s.includes("\r"));
    for (let seed = 1; seed < 60; seed++) {
      let n = seed;
      const pick = () => all[(n = (n * 48271) % 2147483647) % all.length];
      for (const text of [pick() + "\n" + pick() + pick(), (pick() + "\n\n" + pick()).replace(/\n/g, "\r\n")]) {
        expect(joinDoc(splitDoc(text))).toBe(text);
        const doc = open(text);
        expect(doc.save(doc.html)).toBe(text);
      }
    }
  });
});

describe("writing a block again keeps what it means", () => {
  for (const [name, text] of Object.entries(SAMPLES)) {
    it(`${name}: the model survives being written and read`, () => {
      const once = writeDoc(parseDoc(text));
      expect(writeDoc(parseDoc(once))).toBe(once);
      // and through the screen
      const screen = parseDoc(text).map((b) => blockHtml(b)).join("");
      expect(writeDoc(readBlocks(fakeDom(screen)).map((s) => s.block))).toBe(once);
    });
  }
  it("loses no words or addresses from any sample", () => {
    for (const [name, text] of Object.entries(SAMPLES)) {
      const once = writeDoc(parseDoc(text));
      for (const word of text.match(/[\p{L}\p{N}]{2,}/gu) ?? []) expect(once, `${name}: ${word}`).toContain(word);
    }
  });
});

describe("editing one block leaves the others alone", () => {
  const text = "---\ntitle: x\n---\n\n# Menu\n\n<div>kept</div>\n\n*  bread\n*  rolls\n\nThe   end.\n";
  it("rewrites only what changed", () => {
    const doc = open(text);
    const edited = doc.html.replace(">Menu</h1>", ">Menu today</h1>");
    expect(doc.save(edited)).toBe(text.replace("# Menu", "# Menu today"));
  });
  it("keeps CRLF in the block it rewrites", () => {
    const crlf = "One\r\ntwo\r\n\r\nThree\r\n";
    const doc = open(crlf);
    expect(doc.save(doc.html.replace("Three", "Four"))).toBe("One\r\ntwo\r\n\r\nFour\r\n");
    expect(doc.save(doc.html.replace("two", "2"))).toBe("One\r\n2\r\n\r\nThree\r\n");
  });
  it("adds a new paragraph with a blank line and keeps the file's ending", () => {
    const doc = open("# T\nBody");
    expect(doc.save(`${doc.html}<p>More</p>`)).toBe("# T\nBody\n\nMore");
    expect(doc.save(doc.html.replace("</h1>", "</h1><p>Mid</p>"))).toBe("# T\n\nMid\n\nBody");
  });
  it("drops a removed block and the space it took", () => {
    const doc = open("a\n\nb\n\nc\n");
    expect(doc.save(doc.html.replace(/<p data-id="1">b<\/p>/, ""))).toBe("a\n\nc\n");
  });
});

describe("what is typed", () => {
  const write = (html: string) => writeDoc(readBlocks(fakeDom(html)).map((s) => s.block));
  it("stays as typed unless that would change what's shown", () => {
    expect(write("<p>2 * 3 = 6, see a_b and [x]</p>")).toBe("2 * 3 = 6, see a_b and [x]");
    expect(write("<p>*stars* stay stars</p>")).toBe("\\*stars\\* stay stars");
    expect(write("<p># not a heading</p>")).toBe("\\# not a heading");
    expect(write("<p>1. not a list</p>")).toBe("1\\. not a list");
    expect(write("<p>- nor this</p>")).toBe("\\- nor this");
    expect(write("<p>&lt;b&gt;not html&lt;/b&gt;</p>")).toBe("\\<b>not html\\</b>");
  });
  it("turns the browser's formatting into Markdown, spaces outside", () => {
    expect(write("<p><b>bold </b>and<i> slanted</i></p>")).toBe("**bold** and *slanted*");
    expect(write('<p><span style="font-weight: bold">b</span><b>c</b></p>')).toBe("**bc**");
    expect(write("<p>a&nbsp;&nbsp;b<br></p>")).toBe("a  b");
  });
  it("escapes pipes in table cells and keeps line breaks in them", () => {
    expect(write("<table><tr><th>a|b</th></tr><tr><td>x<br>y</td></tr></table>")).toBe("| a\\|b |\n| --- |\n| x<br>y |");
  });
  it("never writes a script, a style or a javascript address from pasted HTML", () => {
    const pasted = '<div><script>steal()</script><style>p{}</style><p onclick="x()">ok <a href="javascript:steal()">link</a> <a href="https://a.b">good</a></p><img src="javascript:x" alt="no"><iframe src="https://evil"></iframe></div>';
    expect(write(pasted)).toBe("ok link [good](https://a.b)");
    expect(blockHtml(parseBlock("[x](javascript:alert(1)) <img src=x onerror=alert(1)>"))).not.toMatch(/ href="javascript|<img src/);
  });
});
