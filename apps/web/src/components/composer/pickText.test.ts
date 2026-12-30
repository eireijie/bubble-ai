import { describe, expect, it } from "vitest";
import { MAX_DRAFT_PICKS, addPicks, joinDrafts, joinText, movePick, numberedHtml, numeralsIn, pastedImages, pictureName, removePick, renamePick, rewriteNumerals, screenPick, type DraftPick } from "./pickText.ts";

const pick = (n: number, name = `Thing ${n}`, over: Partial<DraftPick> = {}): DraftPick => ({
  id: `p${n}`,
  n,
  name,
  kind: "element",
  on: { kind: "mine" },
  rect: { x: 0, y: 0, width: 1, height: 1 },
  part: { x: 0, y: 0, width: 1, height: 1 },
  sure: 1,
  at: "2026-12-24T12:00:00Z",
  ...over,
});
const violet = (text: string, numbers = [1, 2, 3]) => numeralsIn(text, new Set(numbers)).map((m) => text.slice(m.at, m.at + m.length));

describe("which numbers in the words mean a pick", () => {
  it.each(["Compare 1 against 2", "1, 2 and 3.", "(1) or [2]?", "See 1: the invoice", "1?", "比较1和2", "2's price", "Why is 1 more than 2!", "Total of 1.", "1\n2", "\"2\" looks wrong"])("shows them in %j", (text) => {
    expect(violet(text).length).toBeGreaterThan(0);
  });

  it.each(["$1", "1.5", "10:1", "1%", "v1", "#1", "1,000", ".5 off", "3D", "1st", "1-2", "1/2", "x[1]", "f(2)", "+1", "-1", "p.1", "GPT-1", "01", "100", "1€", "2x", "page/1", "?p=1", "1_000", "@2", "~1", "1°"])("leaves %j alone", (text) => {
    expect(violet(text, [0, 1, 2, 3, 5, 10])).toEqual([]);
  });

  it("leaves the numbers of a list alone, but not one that ends a sentence", () => {
    expect(violet("Do this:\n1. Call them\n2) Send it\n  3. Done")).toEqual([]);
    expect(violet("The answer is 1.\nAnd 2 too")).toEqual(["1", "2"]);
  });

  it("only means picks there are", () => {
    expect(violet("Compare 1 with 4", [1, 2])).toEqual(["1"]);
    expect(numeralsIn("1 2 3", new Set())).toEqual([]);
  });

  it("finds where each one is", () => {
    expect(numeralsIn("1 and 2", new Set([1, 2]))).toEqual([{ at: 0, length: 1, n: 1 }, { at: 6, length: 1, n: 2 }]);
  });

  it("rewrites them all at once, and nothing that isn't one of them", () => {
    expect(rewriteNumerals("1 beats 2, not $1 or 1.5", new Set([1, 2]), (n) => String(3 - n))).toBe("2 beats 1, not $1 or 1.5");
  });
});

describe("moving and removing picks", () => {
  const three = () => [pick(1, "Invoice"), pick(2, "November"), pick(3, "Change")];
  const words = "Compare 1 against 2 and update 3 with the differences, not $2";

  it("renumbers in order, and the words follow the things they meant", () => {
    const moved = movePick({ text: words, picks: three() }, "p3", 0);
    expect(moved.picks.map((p) => [p.n, p.name])).toEqual([[1, "Change"], [2, "Invoice"], [3, "November"]]);
    expect(moved.text).toBe("Compare 2 against 3 and update 1 with the differences, not $2");
  });

  it("changes nothing when it doesn't move, and stays in range", () => {
    const at = { text: words, picks: three() };
    expect(movePick(at, "p2", 1)).toEqual({ text: words, picks: at.picks });
    expect(movePick(at, "nobody", 0).picks).toBe(at.picks);
    expect(movePick(at, "p1", 99).picks.map((p) => p.name)).toEqual(["November", "Change", "Invoice"]);
    expect(movePick(at, "p3", -5).picks.map((p) => p.name)).toEqual(["Change", "Invoice", "November"]);
  });

  it("puts a removed pick's name where its number was, and renumbers the rest", () => {
    const left = removePick({ text: words, picks: three() }, "p2");
    expect(left.text).toBe("Compare 1 against November and update 2 with the differences, not $2");
    expect(left.picks.map((p) => [p.n, p.name])).toEqual([[1, "Invoice"], [2, "Change"]]);
  });

  it("names it when the pick has no name of its own", () => {
    const left = removePick({ text: "Fix 1", picks: [pick(1, "", { element: { role: "button", name: "Export CSV", path: [], can: [] } })] }, "p1");
    expect(left.text).toBe("Fix Export CSV");
    expect(left.picks).toEqual([]);
  });

  it("renames, but never to nothing", () => {
    expect(renamePick(three(), "p1", "  Delivery   note ")[0].name).toBe("Delivery note");
    expect(renamePick(three(), "p1", "   ")[0].name).toBe("Invoice");
    expect(renamePick(three(), "p1", "x".repeat(200))[0].name).toHaveLength(120);
  });
});

describe("new picks", () => {
  it("go after the others, numbered in order, nine at most", () => {
    const have = Array.from({ length: 8 }, (_, i) => pick(i + 1));
    const next = addPicks(have, [pick(1, "Again", { id: "p1" }), pick(9, "A", { id: "a" }), pick(10, "B", { id: "b" }), pick(11, "C", { id: "c" })]);
    expect(next.picks).toHaveLength(MAX_DRAFT_PICKS);
    expect(next.picks.map((p) => p.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(next.added.map((p) => p.id)).toEqual(["a"]);
    // the one already there isn't added twice, and doesn't count as left out
    expect(next.dropped.map((p) => p.id)).toEqual(["b", "c"]);
  });

  it("are called by what they are when they arrive without a name", () => {
    const nameless = pick(1, "  ", { id: "a", element: { role: "button", name: "Export CSV", path: [], can: [] } });
    expect(addPicks([], [nameless]).picks[0].name).toBe("Export CSV");
  });

  it("take each id once, and get their numbers from where they sit", () => {
    expect(addPicks([], [pick(5, "A", { id: "a" }), pick(5, "A", { id: "a" }), pick(7, "B", { id: "b" })]).picks.map((p) => [p.id, p.n])).toEqual([["a", 1], ["b", 2]]);
  });
});

describe("what is sent", () => {
  it("leaves out what only this window holds", () => {
    const sent = screenPick(pick(1, "A", { image: new Uint8Array([1]), around: new Uint8Array([2]), url: "blob:x", fileId: "f" }));
    expect(sent).toMatchObject({ id: "p1", fileId: "f" });
    for (const local of ["image", "around", "url"]) expect(sent).not.toHaveProperty(local);
  });
});

describe("one box's words and picks after another's", () => {
  it("number the newcomers after, and change their numbers in their own words only", () => {
    const joined = joinDrafts({ text: "Compare 1", picks: [pick(1, "A")] }, { text: "with 1 now", picks: [pick(1, "B", { id: "b" })] });
    expect(joined.text).toBe("Compare 1 with 2 now");
    expect(joined.picks.map((p) => [p.n, p.id])).toEqual([[1, "p1"], [2, "b"]]);
    // past nine a newcomer is named where the words meant it
    const full = joinDrafts({ text: "", picks: Array.from({ length: 9 }, (_, i) => pick(i + 1)) }, { text: "and 1?", picks: [pick(1, "Ten", { id: "t" })] });
    expect([full.text, full.dropped.map((p) => p.id)]).toEqual(["and Ten?", ["t"]]);
  });

  it("put a space between words, unless there is one or the next are punctuation", () => {
    expect(joinText("Compare", "1 and 2")).toBe("Compare 1 and 2");
    expect(joinText("Compare ", "1")).toBe("Compare 1");
    expect(joinText("Why", "?")).toBe("Why?");
    expect(joinText("", "x")).toBe("x");
    expect(joinText("x", "")).toBe("x");
  });
});

describe("a sent message's numbers", () => {
  const n = (html: string) => numberedHtml(html, new Set([1, 2]));

  it("are numerals where they mean a pick, never in code, links, attributes or entities", () => {
    expect(n("<p>Is 1 or 2 right? 3 isn't.</p>")).toBe('<p>Is <span class="msg-num">1</span> or <span class="msg-num">2</span> right? 3 isn\'t.</p>');
    expect(n('<p><code>x = 1</code> <a href="/c/1" title="a>1 b">see 2</a></p>')).toBe('<p><code>x = 1</code> <a href="/c/1" title="a>1 b">see 2</a></p>');
    expect(n("<pre><code>1 2</code></pre><p>&#39;1&#39; costs $2.50</p>")).toBe("<pre><code>1 2</code></pre><p>&#39;<span class=\"msg-num\">1</span>&#39; costs $2.50</p>");
  });
});

describe("names for pictures", () => {
  it("drop what a file name can't hold", () => {
    expect(pictureName('a/b\\c:d*?"<>|e')).toBe("a b c d e.jpg");
    expect(pictureName("  ..hidden  ")).toBe("hidden.jpg");
    expect(pictureName("", " (around)")).toBe("Picture (around).jpg");
  });

  it("keep it short without cutting a character in half", () => {
    const name = pictureName("👩‍💻".repeat(40));
    expect(() => encodeURIComponent(name)).not.toThrow();
    expect(Array.from(name.replace(/\.jpg$/, "")).length).toBeLessThanOrEqual(60);
    // a half already in the name goes too
    expect(() => encodeURIComponent(pictureName("ab\uD800cd"))).not.toThrow();
  });
});

describe("a paste", () => {
  const data = (types: { type: string }[], text = "") => ({ files: types as unknown as FileList, getData: () => text });

  it("gives its pictures", () => {
    expect(pastedImages(data([{ type: "image/png" }, { type: "application/pdf" }]))).toHaveLength(1);
  });

  it("gives none when it also holds words (a spreadsheet cell is both, and the words win)", () => {
    expect(pastedImages(data([{ type: "image/png" }], "4,250"))).toEqual([]);
    expect(pastedImages(data([], "words"))).toEqual([]);
    expect(pastedImages(null)).toEqual([]);
  });
});
