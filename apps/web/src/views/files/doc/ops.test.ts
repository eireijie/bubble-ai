import { describe, expect, it } from "vitest";
import { CARET, parseDoc, writeDoc, type Block } from "./md.ts";
import * as ops from "./ops.ts";

/** "|" is where the caret is. */
const at = (md: string) => parseDoc(md.replace("|", CARET))[0] as Block;
const show = (blocks: Block[] | null) => (blocks === null ? null : writeDoc(blocks).replaceAll(CARET, "|"));
const list = (md: string) => at(md) as Extract<Block, { t: "list" }>;
/** tables are drawn with "|", so here "^" is the caret */
const table = (md: string) => parseDoc(md.replace("^", CARET))[0] as Extract<Block, { t: "table" }>;

describe("Enter", () => {
  it.each([
    ["Hello| world", "Hello\n\n| world"],
    ["## Title|", "## Title\n\n|"],
    ["- one|\n- two", "- one\n- |\n- two"],
    ["- [x] done|", "- [x] done\n- [ ] |"],
    ["1. first|", "1. first\n2. |"],
  ])("%s", (before, after) => expect(show(ops.enter(at(before)))).toBe(after));

  it("on an empty item leaves the list", () => {
    const empty: Block = { t: "list", ordered: false, start: 1, marker: "-", loose: false, items: [{ task: null, c: [{ t: "text", v: "one" }], sub: [] }, { task: null, c: [{ t: "text", v: CARET }], sub: [] }] };
    expect(show(ops.enter(empty))).toBe("- one\n\n|");
  });

  it("leaves a code block after a blank last line, and otherwise stays in it", () => {
    expect(ops.enter(at("```\na|\n```"))).toBeNull();
    expect(show(ops.enter({ t: "code", fence: "```", info: "", v: `a\n${CARET}` }))).toBe("```\na\n```\n\n|");
  });
});

describe("Backspace at the start of a line", () => {
  it("turns a heading back into text, and a list item into a line", () => {
    expect(show(ops.backspace(null, at("## |Title"))!.blocks)).toBe("|Title");
    expect(show(ops.backspace(null, at("- |one\n- two"))!.blocks)).toBe("|one\n\n- two");
  });
  it("joins a paragraph onto the line above, or the last item of a list", () => {
    expect(show(ops.backspace(at("One."), at("|Two."))!.blocks)).toBe("One.|Two.");
    expect(show(ops.backspace(at("- a\n  - b"), at("|c"))!.blocks)).toBe("- a\n  - b|c");
  });
  it("leaves the middle of a line to the browser", () => {
    expect(ops.backspace(at("x"), at("te|xt"))).toBeNull();
    expect(ops.backspace(at("```\ncode\n```"), at("|words"))).toBeNull();
  });
});

describe("Tab", () => {
  it("indents and outdents list items", () => {
    expect(show(ops.indent(list("- a\n- b|")))).toBe("- a\n  - b|");
    expect(show(ops.outdent(list("- a\n  - b|")))).toBe("- a\n- b|");
  });
  it("moves between cells and adds a row past the last one", () => {
    const rows = (b: Block[] | null) => {
      const t = b![0] as Extract<Block, { t: "table" }>;
      return [t.head, ...t.rows].map((r) => r.map((c) => c.map((n) => (n.t === "text" ? n.v : "")).join("").replace(CARET, "|")));
    };
    expect(rows(ops.tableTab(table("| A | B |\n| --- | --- |\n| 1^ | 2 |"), false))).toEqual([["A", "B"], ["1", "2|"]]);
    expect(rows(ops.tableTab(table("| A | B |\n| --- | --- |\n| 1 | 2^ |"), false))).toEqual([["A", "B"], ["1", "2"], ["|", ""]]);
    expect(rows(ops.tableTab(table("| A^ | B |\n| --- | --- |\n| 1 | 2 |"), true))).toEqual([["A|", "B"], ["1", "2"]]);
  });
});

describe("the toolbar", () => {
  it("cycles a line through text and headings", () => {
    const one = ops.cycleHeading(at("Words|"))!;
    const two = ops.cycleHeading(one[0])!;
    expect(show(one)).toBe("## Words|");
    expect(show(two)).toBe("### Words|");
    expect(show(ops.cycleHeading(two[0]))).toBe("Words|");
  });
  it("makes lists and checklists, switches between them and takes them away", () => {
    expect(show(ops.toggleList(at("Milk|"), false))).toBe("- Milk|");
    expect(show(ops.toggleList(at("Milk|"), true))).toBe("- [ ] Milk|");
    expect(show(ops.toggleList(at("- Milk|"), true))).toBe("- [ ] Milk|");
    expect(show(ops.toggleList(at("- [ ] Milk|"), true))).toBe("Milk|");
  });
  it("starts a three-column table", () => {
    expect(writeDoc([ops.newTable()]).split("\n")).toHaveLength(4);
  });
});
