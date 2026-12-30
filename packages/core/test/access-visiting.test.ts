import { describe, expect, it } from "vitest";
import { accessChecker, builtinRules, type AccessRule } from "../src/access.ts";

describe("a visiting agent (cross-workspace grant)", () => {
  const rules: AccessRule[] = [...builtinRules({ agents: [{ id: "agt_home" }], people: [{ id: "usr_1" }] }), { path: "shared/closed", subject: { kind: "all_agents" }, level: "none" }];
  const visitor = (visiting: "read" | "edit") => accessChecker({ actor: { kind: "agent", id: "agt_visitor" }, visiting }, rules);

  it("reaches only shared/, capped at its grant", () => {
    expect(visitor("read")("shared/a.md").level).toBe("read");
    expect(visitor("edit")("shared/a.md").level).toBe("edit");
    // everyone's agents may edit people's folders; a visitor may not even read them
    expect(accessChecker({ actor: { kind: "agent", id: "agt_home" } }, rules)("people/usr_1/x.md").level).toBe("edit");
    expect(visitor("edit")("people/usr_1/x.md").level).toBe("none");
    expect(visitor("edit")("agents/agt_home/notes.md").level).toBe("none");
    expect(visitor("edit")("projects/x.md").level).toBe("none");
  });

  it("still respects a closed folder inside shared/", () => {
    expect(visitor("edit")("shared/closed/x.md").level).toBe("none");
  });

  it("names its own folder no differently: a rule naming it can't widen past shared/ or its grant", () => {
    const named = [...rules, { path: "", subject: { kind: "agent" as const, id: "agt_visitor" }, level: "manage" as const }];
    const v = accessChecker({ actor: { kind: "agent", id: "agt_visitor" }, visiting: "read" }, named);
    expect(v("shared/a.md").level).toBe("read");
    expect(v("projects/x.md").level).toBe("none");
  });

  describe("what's closed to members in shared/", () => {
    const members = { kind: "members" as const };
    const agents = { kind: "all_agents" as const };
    const home = { actor: { kind: "agent" as const, id: "agt_home" } };
    const both = (...more: AccessRule[]) => [home, { actor: { kind: "agent" as const, id: "agt_visitor" }, visiting: "edit" as const }].map((v) => (p: string) => accessChecker(v, [...rules, ...more])(p).level);

    it("is closed to a visitor too, though this workspace's own agents may open it", () => {
      const [own, visitor] = both({ path: "shared/Pay.md", subject: members, level: "none" }, { path: "shared/Pay.md", subject: agents, level: "read" });
      expect([own("shared/Pay.md"), visitor("shared/Pay.md")]).toEqual(["read", "none"]);
      expect(visitor("Shared/PAY.md")).toBe("none");
      expect(visitor("shared/Pay day.md")).toBe("edit");
    });

    it("stays closed to it in a closed folder, also a note there that's open to agents", () => {
      const [own, visitor] = both({ path: "shared/board", subject: members, level: "none" }, { path: "shared/board/Plan.md", subject: agents, level: "edit" });
      expect([own("shared/board/Plan.md"), visitor("shared/board/Plan.md")]).toEqual(["edit", "none"]);
    });

    it("opens to it once it's open to members", () => {
      const [, visitor] = both({ path: "shared/board", subject: members, level: "none" }, { path: "shared/board/News.md", subject: members, level: "read" });
      expect([visitor("shared/board/News.md"), visitor("shared/board/Plan.md")]).toEqual(["edit", "none"]);
    });

    it("isn't decided by one person it's closed to, or open to", () => {
      const [, visitor] = both({ path: "shared/a.md", subject: { kind: "user", id: "usr_1" }, level: "none" }, { path: "shared/b.md", subject: members, level: "none" }, { path: "shared/b.md", subject: { kind: "user", id: "usr_1" }, level: "edit" });
      expect([visitor("shared/a.md"), visitor("shared/b.md")]).toEqual(["edit", "none"]);
    });
  });
});
