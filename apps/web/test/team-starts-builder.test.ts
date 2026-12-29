import { describe, expect, it } from "vitest";
import { startSteps, stepsProblem, watchStartLabel, workSteps } from "@bubble-ai/core";
import { addChoices, addStart, addStep, emptyTeam, menuAgents, numberOf, removingStep, stepById, stepProblems } from "../src/team/flow.ts";

const agents = [
  { id: "opus", harness: "claude-code" },
  { id: "sol", harness: "codex" },
  { id: "kimi", harness: "kimi" },
];

describe("the + menu", () => {
  it("offers agents first, then fewer shapes on an empty chart and in front of the first steps", () => {
    expect(addChoices(true, {})).toEqual({ you: false, shapes: ["handOut", "custom"] });
    expect(addChoices(false, { between: { from: [], to: ["a"] } }).shapes).not.toContain("review");
    expect(addChoices(false, { after: "a" })).toEqual({ you: true, shapes: ["beside", "review", "handOut", "branch", "handoff", "custom"] });
  });

  it("leads with the team's agents, else everyone", () => {
    expect(menuAgents(emptyTeam(), agents).map((a) => a.id)).toEqual(["opus", "sol", "kimi"]);
    const t = addStep(emptyTeam(), "agent", {}, agents, "sol").team;
    expect(menuAgents(t, agents).map((a) => a.id)).toEqual(["sol"]);
  });

  it("an agent picked by its bubble gets a step of its own, waiting to be told what it does", () => {
    const { team, id } = addStep(emptyTeam(), "agent", {}, agents, "kimi");
    expect(stepById(team, id)).toMatchObject({ kind: "do", agentId: "kimi", action: "" });
    expect(stepProblems(team).lines).toEqual([]);
  });
});

describe("ways to start", () => {
  it("adds a start that leads to the first steps, and leaves the step numbers alone", () => {
    let t = addStep(emptyTeam(), "agent", {}, agents, "opus").team;
    const first = t.steps![0].id;
    const app = addStart(t, "watch", { watchService: "github", watchKinds: ["review_requested"] });
    t = app.team;
    expect(stepById(t, app.id)).toMatchObject({ kind: "watch", nexts: [first] });
    expect(startSteps(t.steps!).map((s) => s.id)).toEqual([first]);
    expect(workSteps(t.steps!).map((s) => s.id)).toEqual([first]);
    expect(numberOf(t, first)).toBe(1);
    expect(watchStartLabel(stepById(t, app.id)!)).toBe("A review is asked of you");
    expect(stepsProblem(t.steps!)).toBeNull();
  });

  it("a step put in front of the first one comes after every start", () => {
    let t = addStep(emptyTeam(), "agent", {}, agents, "opus").team;
    const first = t.steps![0].id;
    const link = addStart(t, "hook");
    const sched = addStart(link.team, "schedule");
    t = sched.team;
    const before = addStep(t, "agent", { between: { from: [], to: [first] } }, agents, "sol");
    t = before.team;
    expect(stepById(t, link.id)!.nexts).toEqual([before.id]);
    expect(stepById(t, sched.id)!.nexts).toEqual([before.id]);
    expect(stepById(t, before.id)!.nexts).toEqual([first]);
    expect(numberOf(t, before.id)).toBe(1);
    expect(stepsProblem(t.steps!)).toBeNull();
  });

  it("a start with nothing after it says so, and the first new step picks it up", () => {
    let t = addStart(emptyTeam(), "hook").team;
    expect(stepProblems(t).lines).toContain("Point the web link at the steps it starts.");
    const step = addStep(t, "agent", {}, agents, "opus");
    t = step.team;
    expect(t.steps!.find((s) => s.kind === "hook")!.nexts).toEqual([step.id]);
    expect(stepsProblem(t.steps!)).toBeNull();
  });

  it("removing a start leaves the steps as they were", () => {
    let t = addStep(emptyTeam(), "agent", {}, agents, "opus").team;
    const first = t.steps![0].id;
    const app = addStart(t, "watch");
    t = removingStep(app.team, app.id);
    expect(t.steps!.map((s) => s.id)).toEqual([first]);
    expect(stepById(t, first)!.inputs ?? []).toEqual([]);
  });

  it("a web link added where one was removed asks for an address of its own, though it gets the same id", () => {
    const one = addStart(addStep(emptyTeam(), "agent", {}, agents, "opus").team, "hook");
    // as it comes back from the hub: with its secret, or without one when it ended
    for (const hookToken of ["secret", undefined]) {
      const saved = { ...one.team, steps: one.team.steps!.map((s) => (s.id === one.id ? { ...s, hookToken } : s)) };
      const again = addStart(removingStep(saved, one.id), "hook");
      expect([again.id, stepById(again.team, again.id)!.hookToken]).toEqual([one.id, ""]);
    }
  });
});
