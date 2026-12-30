import { describe, expect, it } from "vitest";
import { accessChecker, builtinRules, covers, pathKey, reaches, type AccessRule, type Viewer } from "../src/index.ts";

/** Lead made Helper, Helper made Sub, Sub made Tip. */
describe("an agent made by an agent", () => {
  const agent = (id: string, more: Partial<Viewer> = {}): Viewer => ({ actor: { kind: "agent", id }, ...more });
  const pay = "shared/payroll/pay.md";
  const all: AccessRule = { path: "shared", subject: { kind: "all_agents" }, level: "edit", builtin: true };
  const by = (subject: AccessRule["subject"], level: AccessRule["level"]): AccessRule => ({ path: "shared/payroll", subject, level });
  const finance = { teamRoles: [{ team: "web", role: "finance" }] };
  const levels = (rules: AccessRule[], helper: Partial<Viewer> = {}, sub: Partial<Viewer> = {}) => {
    const lead = agent("lead", { teamRoles: [{ team: "web", role: "reviewer" }] });
    const made = agent("helper", { ...helper, maker: lead });
    const below = agent("sub", { ...sub, maker: made });
    return [lead, made, below, agent("tip", { maker: below })].map((v) => accessChecker(v, [all, ...rules])(pay).level);
  };

  it("is kept out where a maker further up is, whatever role the one between has", () => {
    expect(levels([by({ kind: "agent", id: "lead" }, "none"), by({ kind: "role", team: "web", role: "finance" }, "edit")], finance)).toEqual(["none", "none", "none", "none"]);
    // its own team's folder too
    expect(levels([by({ kind: "agent", id: "lead" }, "none"), by({ kind: "role", team: "web", role: "finance" }, "edit"), by({ kind: "team", name: "crew" }, "edit")], finance, { teams: ["crew"] })).toEqual(["none", "none", "none", "none"]);
  });

  it("gets what a person opened for its maker, by name or by role", () => {
    expect(levels([by({ kind: "agent", id: "lead" }, "none"), by({ kind: "agent", id: "helper" }, "edit")])).toEqual(["none", "edit", "edit", "edit"]);
    expect(levels([by({ kind: "role", team: "web", role: "reviewer" }, "none"), by({ kind: "role", team: "web", role: "finance" }, "edit")], finance)).toEqual(["none", "edit", "edit", "edit"]);
  });

  it("goes no further than its maker gets by its teams", () => {
    expect(levels([by({ kind: "team", name: "crew" }, "read")], { teams: ["crew"] })).toEqual(["edit", "read", "read", "read"]);
  });
});

/** One file answers to several spellings on a Mac or Windows disk; a rule covers the file, so all of them. */
describe("a path spelled another way", () => {
  const ana = "usr_a1ffK";
  const rules: AccessRule[] = [
    ...builtinRules({ agents: [{ id: "agt_s1" }], people: [{ id: ana }] }),
    { path: "shared/Résumé.md", subject: { kind: "members" }, level: "none" },
    { path: "shared/Straße", subject: { kind: "members" }, level: "none" },
  ];
  const ben: Viewer = { actor: { kind: "user", id: "usr_ben" }, role: "member" };
  const level = (p: string) => accessChecker(ben, rules)(p).level;

  it("someone else's folder stays shut, however it is written", () => {
    for (const p of [
      `people/${ana}/Diary.md`,
      `PEOPLE/${ana.toUpperCase()}/diary.md`,
      `people/u\u017fr_a1ffK/Diary.md`, // the long s
      `people/usr_a1\ufb00K/Diary.md`, // ff as one letter
      `people/usr_a1ff\u212a/Diary.md`, // the kelvin sign
      `people/usr_a1\u200dffK\u206a/Diary.md`, // invisible characters, which older Mac drives skip
      `\ufeffpeople/usr_a1ffK/Diary.md`,
    ])
      expect(level(p), p).toBe("none");
  });

  it("a note with accents, or letters that grow, is one note", () => {
    for (const p of ["shared/Résumé.md", "shared/Résumé.md".normalize("NFD"), "\u017fhared/RÉSUMÉ.md", "shared/Straße/a.md", "shared/STRASSE/a.md", "shared/strasse/a.md", "shared/STRA\u1e9eE/a.md"]) expect(level(p), p).toBe("none");
    expect(level("shared/Resume.md")).toBe("edit");
    expect(level("shared/Strase/a.md")).toBe("edit");
  });

  it("an agent's locked personality stays locked", () => {
    const agent: Viewer = { actor: { kind: "agent", id: "agt_s1" }, soulLocked: true };
    const can = accessChecker(agent, rules);
    for (const p of ["agents/agt_s1/SOUL.md", "agent\u017f/agt_\u017f1/\u017foul.md"]) expect(can(p).level, p).toBe("read");
    expect(can("agents/agt_s1/notes.md").level).toBe("edit");
  });

  it("keeps different names apart, and the key of a key is the key", () => {
    expect(pathKey("shared/ısı.md")).not.toBe(pathKey("shared/isi.md"));
    expect(pathKey("shared/日本.md")).not.toBe(pathKey("shared/日木.md"));
    for (const p of ["Shared/ΟΔΟΣ.md", "Straße", "ﬃ", "İstanbul", "ᾳ", "e\u200d\u0301"]) expect(pathKey(pathKey(p))).toBe(pathKey(p));
    expect(covers("shared/ΟΔΟΣ", "shared/οδος/x.md")).toBe(true);
  });
});

describe("a person's private folder", () => {
  const gone = "people/usr_l3ft-A_9";
  const shape = { agents: [{ id: "agt_1" }], people: [{ id: "usr_here" }] };
  const level = (v: Viewer, p: string, rules: AccessRule[] = []) => accessChecker(v, [...builtinRules(shape), ...rules])(p).level;
  const ben: Viewer = { actor: { kind: "user", id: "usr_ben" }, role: "member" };
  const guest: Viewer = { actor: { kind: "user", id: "usr_g" }, role: "guest" };
  const agent: Viewer = { actor: { kind: "agent", id: "agt_1" }, teams: ["web"] };

  it("is opened only by a rule on it or in it, also once they left", () => {
    const above: AccessRule[] = [
      { path: "", subject: { kind: "guests" }, level: "read" },
      { path: "people", subject: { kind: "members" }, level: "edit" },
      { path: "People", subject: { kind: "user", id: "usr_ben" }, level: "manage" },
      { path: "people", subject: { kind: "all_agents" }, level: "edit" },
    ];
    for (const v of [ben, guest, agent]) for (const p of [gone, `${gone}/Diary.md`, `People/USR_L3FT-a_9/deep/x.md`]) expect(level(v, p, above), p).toBe("none");
    for (const v of [ben, guest]) expect(level(v, "people/usr_here/Diary.md", above)).toBe("none");
    expect(level(agent, "people/usr_here/Diary.md", above)).toBe("edit");
    expect(level({ actor: { kind: "user", id: "usr_o" }, role: "owner" }, `${gone}/Diary.md`)).toBe("manage");
    expect(level(ben, `${gone}/Trip.md`, [{ path: `${gone}/Trip.md`, subject: { kind: "user", id: "usr_ben" }, level: "read" }])).toBe("read");
    expect(level(ben, `${gone}/Trip.md`, [{ path: gone, subject: { kind: "members" }, level: "edit" }])).toBe("edit");
    expect([reaches("people", gone), reaches("", `${gone}/x.md`), reaches(gone, `${gone}/x.md`), reaches("people", "people/x.md")]).toEqual([false, false, true, true]);
  });

  it("isn't any other note or folder in people/", () => {
    for (const p of ["people", "people/Jane.md", "people/clients/Jane.md", "people/usr_guide.md", "shared/people/usr_x/a.md"]) expect(level(ben, p), p).toBe("edit");
  });

  it("isn't opened by a team that keeps its memory there", () => {
    const teams = (folder: string) => builtinRules({ ...shape, teams: [{ name: "web", folder, above: ["agt_1"] }] });
    const closed: AccessRule = { path: "people/usr_here", subject: { kind: "all_agents" }, level: "none" };
    for (const folder of ["people/usr_here", "People/usr_here/team", gone]) expect(accessChecker(agent, [...teams(folder), closed])(`${folder}/x.md`).level, folder).toBe("none");
    expect(accessChecker(agent, teams("teams/web"))("teams/web/x.md").level).toBe("edit");
  });
});
