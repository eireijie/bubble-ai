import { describe, expect, it } from "vitest";
import { changedPieces, changedRange, merge } from "./merge.ts";

const base = "# List\n\nOne.\n\nTwo.\n\nThree.\n";
const ok = (mine: string, theirs: string, from = base) => {
  const m = merge(from, mine, theirs);
  expect(m.ok).toBe(true);
  return m.ok ? m.text : "";
};

describe("putting two people's changes together", () => {
  it("keeps changes to different paragraphs, neighbours included", () => {
    expect(ok(base.replace("One.", "One mine."), base.replace("Three.", "Three theirs."))).toBe("# List\n\nOne mine.\n\nTwo.\n\nThree theirs.\n");
    expect(ok(base.replace("One.", "One mine."), base.replace("Two.", "Two theirs."))).toBe("# List\n\nOne mine.\n\nTwo theirs.\n\nThree.\n");
  });

  it("keeps what each added, and what one removed", () => {
    expect(ok(base.replace("One.", "Zero.\n\nOne."), `${base}\nFour.\n`)).toBe("# List\n\nZero.\n\nOne.\n\nTwo.\n\nThree.\n\nFour.\n");
    expect(ok(base.replace("Two.\n\n", ""), base.replace("Three.", "3."))).toBe("# List\n\nOne.\n\n3.\n");
  });

  it("takes the same change once", () => {
    const same = base.replace("Two.", "2.");
    expect(ok(same, same)).toBe(same);
  });

  it("doesn't choose between two versions of one paragraph", () => {
    expect(merge(base, base.replace("Two.", "Mine."), base.replace("Two.", "Theirs."))).toEqual({ ok: false });
    expect(merge(base, base.replace("Two.\n\n", ""), base.replace("Two.", "Theirs."))).toEqual({ ok: false });
  });

  it("with both, keeps theirs and then mine", () => {
    const m = merge(base, base.replace("Two.", "Mine."), base.replace("Two.", "Theirs."), true);
    expect(m).toEqual({ ok: true, text: "# List\n\nOne.\n\nTheirs.\n\nMine.\n\nThree.\n" });
  });

  it("keeps line endings, front matter and a missing last newline", () => {
    const crlf = "---\r\na: 1\r\n---\r\n\r\nOne.\r\n\r\nTwo.";
    expect(ok(crlf.replace("One.", "1."), crlf.replace("Two.", "2."), crlf)).toBe("---\r\na: 1\r\n---\r\n\r\n1.\r\n\r\n2.");
  });
});

describe("what changed", () => {
  it("finds the stretch that's new, in whole words", () => {
    const before = "Flour comes on Friday.";
    const after = "Flour comes on Tuesday. Order more.";
    const r = changedRange(before, after)!;
    expect(after.slice(r.from, r.to)).toBe("Tuesday. Order more");
    expect(changedRange("same", "same")).toBeNull();
    expect(changedRange("one two", "one")).toBeNull();
  });

  it("names the paragraphs that are new or different", () => {
    expect(changedPieces(base, base.replace("Two.", "2."))).toEqual([{ index: 2, was: "Two." }]);
    expect(changedPieces(base, `${base}\nFour.\n`)).toEqual([{ index: 4, was: null }]);
  });
});
