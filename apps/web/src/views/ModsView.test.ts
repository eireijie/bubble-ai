import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("../theme.ts", () => ({ motionReduced: () => false, THEMES: [], useAppearance: () => ({}) }));
const { canLine, readMod } = await import("./ModsView.tsx");

const example = fs.readFileSync(new URL("../../../../docs/examples/note-search.bubble-mod.json", import.meta.url), "utf8");

describe("community mods in plain words", () => {
  it("says what a mod can do without its technical names", () => {
    expect(canLine(["memory.search", "memory.write"])).toBe("Search notes, write and change notes");
    expect(canLine([])).toBe("Use only what it saves itself");
  });

  it("reads a mod's file, and keeps the technical reason for whoever wrote it", () => {
    const read = readMod(example);
    expect("mod" in read && read.mod.name).toBe("Shared memory finder");
    const wrong = readMod(JSON.stringify({ ...JSON.parse(example), version: "one" }));
    expect(wrong).toMatchObject({ problem: "This isn't a mod Bubble AI can use." });
    expect("details" in wrong && wrong.details).toMatch(/^version: /);
    expect(readMod("hello")).toMatchObject({ problem: "This isn't a mod Bubble AI can use." });
  });
});
