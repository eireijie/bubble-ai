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
});
