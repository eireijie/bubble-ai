import { describe, expect, it } from "vitest";
import { Recording, TaskPlan } from "@bubble-ai/core";
import { checkPlan } from "../../../hub/src/taught-plan.ts";
import { problemFrom, unfilled } from "./problems.ts";

/** The hub's own sentences, as the page says them and beside what. */
const recording = Recording.parse({
  on: { kind: "mine" },
  durationMs: 1,
  steps: [{ id: "s1", at: 1, kind: "fill", on: { app: "Safari", name: "Till PIN" }, secret: true }],
});
const problem = (inputs: object[], steps: object[]) => {
  const plan = TaskPlan.parse({ name: "x", inputs, steps });
  try {
    checkPlan(plan, recording, (s) => s);
  } catch (e) {
    return problemFrom((e as Error).message, plan);
  }
  throw new Error("it was fine");
};

describe("what the hub won't keep, on the page", () => {
  it("says a private box can't change each time, beside the pill or the step", () => {
    const pill = problem([{ key: "till_pin", label: "Till PIN" }], [{ id: "p1", say: "Type {{till_pin}}" }]);
    expect(pill).toMatchObject({ inputKey: "till_pin", text: expect.stringMatching(/^Till PIN is something that went into a private box/) });
    const step = problem([{ key: "access", label: "Access" }], [{ id: "p1", say: "Open the till" }, { id: "p2", say: "Type {{access}}", from: ["s1"] }]);
    expect(step).toMatchObject({ stepId: "p2", text: expect.stringMatching(/^Step 2 uses \(Access\) where something went into a private box/) });
    for (const p of [pill, step]) expect(p.text).not.toMatch(/\{\{|till_pin/);
  });
  it("names a blank nothing fills by its words, beside its step", () => {
    const plan = TaskPlan.parse({ name: "x", steps: [{ id: "p1", say: "Choose {{month_end}}" }] });
    expect(problem([], [{ id: "p1", say: "Choose {{month_end}}" }])).toEqual(unfilled(["month_end"], plan));
    expect(unfilled(["month_end"], plan)).toEqual({ stepId: "p1", text: "Nothing says what (Month end) is. Add it above, or take it out." });
  });
});
