import { describe, expect, it } from "vitest";
import type { AccessRule } from "@bubble-ai/core";
import { renameFolderPlan } from "./logic.ts";

const rule = (id: string, path: string, builtin = false): AccessRule => ({ id, path, subject: { kind: "members" }, level: "none", builtin });
const notes = (...paths: string[]) => paths.map((path) => ({ path }));

describe("renaming a folder", () => {
  it("takes its notes and rules along, and nothing else", () => {
    const plan = renameFolderPlan("shared/plans", "shared/Ideas", notes("shared/plans/a.md", "shared/plans/deep/b.md", "shared/plans.md", "shared/x.md"), [rule("1", "shared/plans"), rule("2", "shared/Plans/deep/b.md"), rule("3", "shared"), rule("4", "shared/plansB"), rule("5", "shared/plans", true)]);
    expect(plan.moves).toEqual([
      { from: "shared/plans/a.md", to: "shared/Ideas/a.md" },
      { from: "shared/plans/deep/b.md", to: "shared/Ideas/deep/b.md" },
    ]);
    expect(plan.rules.map((r) => [r.id, r.path])).toEqual([["1", "shared/Ideas"], ["2", "shared/Ideas/deep/b.md"]]);
    expect(plan.error).toBeUndefined();
  });

  it("finds a rule that writes the folder's name another way", () => {
    // left behind, the folder would be open under its new name
    const plan = renameFolderPlan("shared/Strasse", "shared/Ideas", notes("shared/Strasse/a.md"), [rule("1", "shared/Straße"), rule("2", "shared/Straße/a.md")]);
    expect(plan.rules.map((r) => [r.id, r.path])).toEqual([["1", "shared/Ideas"], ["2", "shared/Ideas/a.md"]]);
    expect(renameFolderPlan("Müller".normalize("NFD"), "Ideas", [], [rule("1", "Müller")]).rules).toHaveLength(1);
  });

  it("leaves the old rules while they cover notes that stay", () => {
    const plan = renameFolderPlan("Strasse", "Ideas", notes("Strasse/a.md", "Straße/b.md"), [rule("1", "Strasse")]);
    expect(plan.moves).toEqual([{ from: "Strasse/a.md", to: "Ideas/a.md" }]);
    expect(plan.rules).toEqual([{ id: undefined, path: "Ideas", subject: { kind: "members" }, level: "none", startup: false }]);
  });

  it("says so when there's a folder by that name", () => {
    expect(renameFolderPlan("a", "b", notes("a/x.md", "B/y.md"), []).error).toBe("There is already a folder called b");
    expect(renameFolderPlan("a", "A", notes("a/x.md"), []).error).toBeUndefined();
  });
});
