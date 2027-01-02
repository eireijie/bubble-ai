import { describe, expect, it } from "vitest";
import { splitPatch } from "../src/code/patch.ts";

const chunk = (head: string, ...lines: string[]) => [`diff --git ${head}`, "index 1..2 100644", "--- a/x", "+++ b/x", "@@ -1 +1 @@", ...lines].join("\n");

describe("a branch's patch, split by file", () => {
  it("names each file, however odd its name", () => {
    const patch = [
      chunk("a/café.txt b/café.txt", "+1"),
      chunk("a/two words.txt b/two words.txt", "+2"),
      chunk("a/x b/y.txt b/x b/y.txt", "+3"),
      chunk('"a/say \\"hi\\".txt" "b/say \\"hi\\".txt"', "+4"),
      chunk('"a/line\\nbreak.txt" "b/line\\nbreak.txt"', "+5"),
      // an older device quotes anything beyond ASCII, byte by byte
      chunk('"a/caf\\303\\251.md" "b/caf\\303\\251.md"', "+6"),
    ].join("\n");
    const out = splitPatch(patch);
    expect([...out.keys()]).toEqual(["café.txt", "two words.txt", "x b/y.txt", 'say "hi".txt', "line\nbreak.txt", "café.md"]);
    expect(out.get("two words.txt")).toEqual(["@@ -1 +1 @@", "+2"]);
  });

  it("goes by a rename's new name", () => {
    const out = splitPatch('diff --git a/old b/name.txt "b/new\\tname.txt"\nsimilarity index 100%\nrename from old b/name.txt\nrename to "new\\tname.txt"');
    expect([...out.keys()]).toEqual(["new\tname.txt"]);
  });

  it("keeps removed and added lines that look like headers", () => {
    const out = splitPatch(chunk("a/q.sql b/q.sql", "--- old comment", "+++ plus"));
    expect(out.get("q.sql")).toEqual(["@@ -1 +1 @@", "--- old comment", "+++ plus"]);
  });
});
