import { describe, expect, it } from "vitest";
import { EXAMPLE, madeBy, readPackage, shortText, toolIcons } from "./community.ts";

const pkg = { ...EXAMPLE, id: "priya.timer", name: "Bake timer", publisher: "Priya", code: "() => ({ text: '1' })" };

describe("Community's list", () => {
  it("gives each tool an icon that fits, and never the same one twice while there are others", () => {
    const icons = toolIcons([
      { id: "a", name: "Flour calculator", description: "Bags for a week of bakes" },
      { id: "b", name: "Bake timer", description: "Times each tray" },
      { id: "c", name: "Supplier notes", description: "Finds what you wrote" },
      { id: "d", name: "Zed", description: "" },
      { id: "e", name: "Egg timer", description: "" },
    ]);
    expect([icons.get("a"), icons.get("b"), icons.get("c")]).toEqual(["wheat", "timer", "notes"]);
    expect(new Set(icons.values()).size).toBe(5);
    const many = toolIcons(Array.from({ length: 40 }, (_, i) => ({ id: String(i), name: `Tool ${i}`, description: "" })));
    expect(many.size).toBe(40);
  });
});

describe("a pasted tool", () => {
  it("is read, or says what to do in plain words", () => {
    expect(readPackage(JSON.stringify(pkg))).toEqual({ pkg });
    expect(readPackage("")).toEqual({ problem: "Paste a tool here first." });
    expect(readPackage('{"format":')).toMatchObject({ problem: expect.stringContaining("Copy all of it") });
    expect(readPackage('{"name":"x"}')).toEqual({ problem: "That isn't a Bubble tool." });
    expect(readPackage(JSON.stringify({ ...pkg, version: "one" }))).toMatchObject({ problem: expect.stringContaining("version") });
    // something extra in the file is refused, not dropped
    expect(readPackage(JSON.stringify({ ...pkg, postinstall: "x" }))).toHaveProperty("problem");
  });

  it("says who made it, and that nobody checked it, unless it's our own example unchanged", () => {
    expect(madeBy(pkg)).toEqual({ text: "Made by Priya. Nobody has checked it.", checked: false });
    expect(madeBy(EXAMPLE).checked).toBe(true);
    // a changed copy of the example, or something wearing its id, isn't ours
    expect(madeBy({ ...EXAMPLE, code: "() => ({})" }).checked).toBe(false);
    expect(madeBy({ ...EXAMPLE, id: "other" }).checked).toBe(false);
  });
});

it("puts a short answer beside its button and a long one on lines of its own", () => {
  expect(shortText("6 bags")).toBe(true);
  expect(shortText("one\ntwo")).toBe(false);
  expect(shortText("x".repeat(80))).toBe(false);
});
