/** What an agent starts with and can open, from real rules. */
import { describe, expect, it } from "vitest";
import { accessChecker, builtinRules, specificity, startupRules, type AccessRule, type Viewer } from "@bubble-ai/core";
import { agentReads, canManage, everyoneStarts, startEveryone, startWith, stopStarting, viewerOf } from "./agentStarts.ts";

const notes = ["shared/AGENTS.md", "shared/Opening hours.md", "shared/Staff.md", "people/maya/Alarm.md", "agents/scout/SOUL.md", "agents/scout/MEMORY.md", "agents/scout/skills/memory/SKILL.md", "agents/fern/SOUL.md", "agents/fern/Invoices.md", "teams/web/README.md"];
const defaults = builtinRules({ agents: [{ id: "scout" }, { id: "fern" }], people: [{ id: "maya" }], teams: [{ name: "web", folder: "teams/web", above: [] }] });
/** what GET /api/access/agents/:id sends for Scout, who's on the web team as its reviewer */
const scout: Viewer = { actor: { kind: "agent", id: "scout" }, teams: ["web"], teamRoles: [{ team: "web", role: "Reviewer" }] };
const about = (custom: AccessRule[]) => [...defaults, ...custom].filter((r) => specificity(scout, r.subject) > 0);
const rule = (id: string, path: string, subject: AccessRule["subject"], more: Partial<AccessRule> = {}): AccessRule => ({ id, path, subject, level: "read", startup: true, ...more });
const me = { kind: "agent", id: "scout" } as const;

describe("what an agent can open", () => {
  it("is shared notes, its own, its team's and its people's, not another agent's", () => {
    const { reads } = agentReads("scout", about([]), notes);
    expect([...reads]).toEqual(["shared/AGENTS.md", "shared/Opening hours.md", "shared/Staff.md", "people/maya/Alarm.md", "agents/scout/SOUL.md", "agents/scout/MEMORY.md", "agents/scout/skills/memory/SKILL.md", "teams/web/README.md"]);
  });

  it("follows a rule that says no", () => {
    const { reads } = agentReads("scout", about([rule("r", "shared/Staff.md", me, { level: "none", startup: false })]), notes);
    expect(reads.has("shared/Staff.md")).toBe(false);
  });
});

describe("what it starts every chat with", () => {
  it("is its SOUL.md alone until something is added", () => {
    const { starts, later } = agentReads("scout", about([]), notes);
    expect(starts).toEqual([{ path: "agents/scout/SOUL.md", why: "own", rule: null }]);
    // the rest, without its skills
    expect(later).toBe(6);
  });

  it("puts AGENTS.md first when everyone starts with it, and only lets its own be taken away", () => {
    const own = rule("r1", "shared/Opening hours.md", me);
    const all = about([rule("r2", "shared/AGENTS.md", { kind: "all_agents" }, { level: "edit" }), own, rule("r3", "teams/web", { kind: "role", team: "web", role: "Reviewer" })]);
    const { starts, later } = agentReads("scout", all, notes);
    expect(starts).toEqual([
      { path: "shared/AGENTS.md", why: "everyone", rule: null },
      { path: "agents/scout/SOUL.md", why: "own", rule: null },
      { path: "shared/Opening hours.md", why: "added", rule: own },
      { path: "teams/web/README.md", why: { group: "Reviewer" }, rule: null },
    ]);
    expect(later).toBe(3);
  });

  it("has nothing to take away on a note that comes with a whole folder", () => {
    const { starts } = agentReads("scout", about([rule("r", "shared", me)]), notes);
    expect(starts.filter((s) => s.path.startsWith("shared/")).every((s) => s.why === "added" && s.rule === null)).toBe(true);
  });

  it("agrees with the server's own rule for loading a note", () => {
    const all = about([rule("r1", "shared/Opening hours.md", me), rule("r2", "shared/Staff.md", me, { level: "none" })]);
    const loaded = notes.filter((p) => startupRules(viewerOf("scout", all), all).some((r) => r.path === p) && accessChecker(scout, all)(p).level !== "none");
    expect(agentReads("scout", all, notes).starts.filter((s) => s.why === "added").map((s) => s.path)).toEqual(loaded);
  });
});

describe("adding and taking away", () => {
  it("keeps what the agent may do with the note as it was", () => {
    expect(startWith("scout", about([]), "shared/Staff.md").body).toEqual({ path: "shared/Staff.md", subject: me, level: "edit", startup: true });
    expect(startWith("scout", about([rule("r", "shared/Staff.md", me, { startup: false })]), "shared/Staff.md").body?.level).toBe("read");
  });

  it("takes the whole rule back when it did nothing else", () => {
    const added = rule("r1", "shared/Staff.md", me, { level: "edit" });
    expect(stopStarting("scout", about([added]), added)).toEqual({ method: "DELETE", path: "/api/access/r1" });
  });

  it("only stops the loading when the rule also says what the agent may do", () => {
    // read only here, though shared notes can be edited; and a note it could not open at all without it
    const quiet = rule("r1", "shared/Opening hours.md", me);
    expect(stopStarting("scout", about([quiet]), quiet).body).toEqual({ path: "shared/Opening hours.md", subject: me, level: "read", startup: false });
    const only = rule("r2", "agents/fern/Invoices.md", me);
    expect(stopStarting("scout", about([only]), only).body).toMatchObject({ level: "read", startup: false });
  });
});

describe("AGENTS.md", () => {
  it("is for every agent once a rule loads it for all of them", () => {
    expect(everyoneStarts([])).toBe(false);
    expect(everyoneStarts([rule("r", "shared/AGENTS.md", me)])).toBe(false);
    expect(everyoneStarts([rule("r", "shared/AGENTS.md", { kind: "all_agents" }, { startup: false })])).toBe(false);
    expect(everyoneStarts([rule("r", "shared/agents.md", { kind: "all_agents" })])).toBe(true);
    expect(everyoneStarts([rule("r", "shared", { kind: "all_agents" })])).toBe(true);
  });

  it("turning it on changes only the loading", () => {
    // agents read it; only people write it
    expect(startEveryone().body).toEqual({ path: "shared/AGENTS.md", subject: { kind: "all_agents" }, level: "read", startup: true });
  });
});

describe("who may change it", () => {
  it("is an owner everywhere, a member in their own notes, a guest nowhere", () => {
    const at = (role: "owner" | "member" | "guest") => ["shared/Staff.md", "people/maya/Alarm.md", "agents/scout/MEMORY.md"].map(canManage({ id: "maya", role }, []));
    expect(at("owner")).toEqual([true, true, true]);
    expect(at("member")).toEqual([false, true, false]);
    expect(canManage({ id: "gus", role: "guest" }, [])("shared/Staff.md")).toBe(false);
    // a rule can give a member the say over a folder
    expect(canManage({ id: "maya", role: "member" }, [{ path: "shared", subject: { kind: "user", id: "maya" }, level: "manage" }])("shared/Staff.md")).toBe(true);
  });
});
