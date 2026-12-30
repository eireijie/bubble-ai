import { describe, expect, it } from "vitest";
import type { AccessRule } from "@bubble-ai/core";
import { renameFolder, renameFolderPlan } from "./logic.ts";

const rule = (id: string, path: string, builtin = false): AccessRule => ({ id, path, subject: { kind: "members" }, level: "none", builtin });
const notes = (...paths: string[]) => paths.map((path) => ({ path }));

describe("renaming a folder", () => {
  it("takes its notes and rules along, and nothing else", () => {
    const plan = renameFolderPlan("shared/plans", "shared/Ideas", notes("shared/plans/a.md", "shared/plans/deep/b.md", "shared/plans.md", "shared/x.md"), [rule("1", "shared/plans"), { ...rule("2", "shared/Plans/deep/b.md"), level: "read" }, rule("3", "shared"), rule("4", "shared/plansB"), rule("5", "shared/plans", true), rule("6", "shared/plans/Deep"), rule("7", "shared/plans/a.md")]);
    expect(plan.moves).toEqual([
      { from: "shared/plans/a.md", to: "shared/Ideas/a.md" },
      { from: "shared/plans/deep/b.md", to: "shared/Ideas/deep/b.md" },
    ]);
    expect(plan.opened).toBe(true);
    expect(plan.rules.map((r) => r.path)).toEqual(["shared/Ideas", "shared/Ideas/Deep"]);
    expect(plan.folders).toEqual(["shared/plans", "shared/plans/deep"]);
    expect(plan.error).toBeUndefined();
  });

  it("finds a rule that writes the folder's name another way", () => {
    // left behind, the folder would be open under its new name
    const plan = renameFolderPlan("shared/Strasse", "shared/Ideas", notes("shared/Strasse/a.md"), [rule("1", "shared/Straße"), { ...rule("2", "shared/Straße/a.md"), level: "read" }]);
    expect([plan.rules.map((r) => r.path), plan.opened]).toEqual([["shared/Ideas"], true]);
    expect(renameFolderPlan("Müller".normalize("NFD"), "Ideas", [], [rule("1", "Müller")]).rules).toHaveLength(1);
  });

  it("leaves notes listed under another spelling of its name where they are", () => {
    const plan = renameFolderPlan("Strasse", "Ideas", notes("Strasse/a.md", "Straße/b.md"), [rule("1", "Strasse")]);
    expect(plan.moves).toEqual([{ from: "Strasse/a.md", to: "Ideas/a.md" }]);
    expect(plan.rules).toEqual([{ path: "Ideas", subject: { kind: "members" }, level: "none", startup: false }]);
  });

  it("takes the rule of a folder that's called like a note along", () => {
    const plan = renameFolderPlan("Repo", "Site", notes("Repo/keys.md/Live.md", "Repo/a.md"), [rule("1", "Repo/keys.md"), rule("2", "Repo/a.md"), rule("3", "Repo/gone.md")]);
    expect(plan.rules.map((r) => r.path)).toEqual(["Site/keys.md"]);
    expect(renameFolderPlan("site.md", "Site", notes("site.md/Keys.md"), [rule("1", "site.md")]).rules.map((r) => r.path)).toEqual(["Site"]);
  });

  const cy = { kind: "user", id: "cy" } as const;
  const rules = [rule("1", "a"), { ...rule("2", "a"), subject: cy, level: "read" }, { ...rule("3", "a/x.md"), subject: cy, level: "edit" }, rule("4", "a/gone.md"), { ...rule("5", "b"), subject: cy, level: "read" }] as AccessRule[];
  let calls: unknown[][] = [];
  /** The server, with some calls that fail: those that hold one of `fails`. `lost`: it did move the notes, but the answer didn't come. */
  const server = (fails: string[] = [], status = 403, set = rules, level = "manage", lost = false) => {
    calls = [];
    let there = ["a/x.md", "a/y.md"];
    return async <T>(method: string, path: string, body?: any): Promise<T> => {
      calls.push([method, path, ...(body ? [body] : [])]);
      const fail = fails.some((f) => JSON.stringify(calls.at(-1)).includes(f));
      if (path === "/api/vault/move" && (!fail || lost)) there = there.map((p) => (p === body.from ? body.to : p));
      if (fail) throw Object.assign(new Error("no"), { status });
      return (path === "/api/vault/notes" ? notes(...there) : path === "/api/access/rules" ? set : { id: `new ${calls.length}`, level }) as T;
    };
  };
  const did = (what: string) => calls.filter(([method, path]) => `${method} ${path}`.startsWith(what));

  it("sets who can see it first, as it is now, and leaves the old name closed and open to nobody", async () => {
    expect(await renameFolder(server(), "a", "b")).toEqual([]);
    expect(calls).toEqual([
      ["GET", "/api/vault/notes"],
      ["GET", "/api/access/rules"],
      ["GET", "/api/access?path=a"],
      ["GET", "/api/access?path=b"],
      // whoever an earlier folder called that was open to
      ["GET", "/api/access/rules"],
      ["DELETE", "/api/access/5"],
      ["PUT", "/api/access", { path: "b", subject: { kind: "members" }, level: "none", startup: false }],
      ["PUT", "/api/access", { path: "b", subject: cy, level: "read", startup: false }],
      ["POST", "/api/vault/move", { from: "a/x.md", to: "b/x.md", folder: true }],
      ["POST", "/api/vault/move", { from: "a/y.md", to: "b/y.md", folder: true }],
      ["GET", "/api/access/rules"],
      ["DELETE", "/api/access/2"],
      ["DELETE", "/api/access/3"],
    ]);
    // other capitals are the same folder: nothing comes off, or opens
    expect(await renameFolder(server(["access?path"], 403, [rules[2]]), "a", "A")).toEqual([]);
    expect(await renameFolder(server(), "a", "A")).toEqual([]);
    expect(did("DELETE")).toEqual([]);
  });

  it("goes on when a note can't move, or somebody it was open to has left or is a guest now", async () => {
    expect(await renameFolder(server(['"from":"a/x.md"']), "a", "b")).toEqual(["a/x.md"]);
    expect(did("DELETE")).toEqual([["DELETE", "/api/access/5"]]);
    // a second try leaves whom the new folder is open to as it is by now, and closes it to whom the old one is
    expect(await renameFolder(server(), "a", "b", true)).toEqual([]);
    expect(did("PUT").map(([, , r]) => r)).toEqual([expect.objectContaining({ path: "b", level: "none" })]);
    expect(await renameFolder(server([`"path":"b","subject":{"kind":"user"`], 404), "a", "b")).toEqual([]);
    expect(did("POST")).toHaveLength(2);
    const could = { ...rules[1], level: "edit" } as AccessRule;
    expect(await renameFolder(server([`"level":"edit"`], 400, [could]), "a", "b")).toEqual([]);
    expect(did("PUT").at(-1)).toEqual(["PUT", "/api/access", { path: "b", subject: cy, level: "read", startup: false }]);
    // it did happen, and only looked as if it hadn't: what closes the folder stays, and the old name is freed
    expect(await renameFolder(server(["/api/vault/move"], 500, rules, "manage", true), "a", "b")).toEqual([]);
    expect(did("DELETE").map(([, path]) => path)).toEqual(["/api/access/5", "/api/access/2", "/api/access/3"]);
    expect(await renameFolder(server(['"from":"a/x.md"'], 500, rules, "manage", true), "a", "b")).toEqual([]);
    // nobody can tell: it may have
    let asked = 0;
    const [all, away] = [server(["/api/vault/move"]), new Error("Failed to fetch")];
    expect(await renameFolder((method, path, body) => (path === "/api/vault/notes" && asked++ ? Promise.reject(away) : all(method, path, body)), "a", "b")).toEqual(["a/x.md", "a/y.md"]);
    expect(did("DELETE /api/access/new")).toEqual([]);
  });

  it("does nothing when it can't be done as a whole", async () => {
    // what was set comes off again: a rule can't be set, or no note moves
    for (const [fails, undone, says] of [[`"level":"none"`, 0, "Nothing moved: no"], [`"level":"read"`, 1, "Nothing moved: no"], ["/api/vault/move", 2, "Not moved: x, y. no"]] as const) {
      await expect(renameFolder(server([fails]), "a", "b"), fails).rejects.toThrow(says);
      expect(did("DELETE /api/access/new"), fails).toHaveLength(undone);
      expect(did("POST"), fails).toHaveLength(undone === 2 ? 2 : 0);
    }
    // a team that's put away isn't gone, and an earlier folder's openings have to come off first
    const team = { ...rules[1], subject: { kind: "team", name: "crew" } } as AccessRule;
    await expect(renameFolder(server([`"kind":"team"`], 404, [team]), "a", "b")).rejects.toThrow("Nothing moved: no");
    await expect(renameFolder(server(["/api/access/5"], 500), "a", "b")).rejects.toThrow("Nothing moved: no");
    expect(did("POST")).toEqual([]);
    expect(await renameFolder(server(["/api/access/5"], 404), "a", "b")).toEqual([]);
    // whoever can't open all of it isn't told what closes it, and whoever can't set who a note is open to would lose that
    await expect(renameFolder(server(["access?path=a"]), "a", "b")).rejects.toThrow("Nothing moved: part of this folder is closed to you.");
    for (const set of [[rules[2]], [rules[4]]]) await expect(renameFolder(server([], 403, set, "edit"), "a", "b")).rejects.toThrow("Nothing moved: you can't change who has access to b");
    expect([...did("PUT"), ...did("POST"), ...did("DELETE")]).toEqual([]);
    expect(await renameFolder(server([], 403, [], "edit"), "a", "b")).toEqual([]);
  });

  it("says so when there's a folder by that name", () => {
    expect(renameFolderPlan("a", "b", notes("a/x.md", "B/y.md"), []).error).toBe("There is already a folder called b");
    expect(renameFolderPlan("a", "A", notes("a/x.md"), []).error).toBeUndefined();
    // or was one, closed to somebody who can open this one: it would be closed to them too, or its old versions open
    const was = [rule("1", "b"), { ...rule("2", "b/x.md"), subject: { kind: "guests" } }] as AccessRule[];
    const error = (mine: AccessRule[], ...paths: string[]) => renameFolderPlan("a", "b", notes(...paths), [...was, ...mine]).error;
    const [folder, note] = [rule("3", "a"), { ...was[1], path: "a/x.md" }];
    for (const mine of [[], [folder], [note], [{ ...folder, level: "edit" }, note]] as AccessRule[][]) expect(error(mine, "a/x.md")).toBe("An earlier folder called b was closed to some people. Pick another name, or close this one to them first.");
    // the same folder can have its name back, and what's gone from it doesn't count
    expect(error([folder, note], "a/x.md")).toBeUndefined();
    expect(error([folder], "a/y.md")).toBeUndefined();
  });
});
