import { describe, expect, it } from "vitest";
import { Recording, TaskPlan, planBody } from "@bubble-ai/core";
import { fillTargets } from "../src/taught-plan.ts";

/** A plan's step is found again by what was used when it was shown, so it must be the right thing. */
const site = "https://sales.harbour.example/reports";
const rec = Recording.parse({
  on: { kind: "mine" },
  durationMs: 9,
  steps: [
    { id: "r1", at: 1, kind: "fill", on: { app: "Chrome", url: site, role: "text box", name: "Email" }, text: "a@b.example" },
    { id: "r2", at: 2, kind: "click", on: { app: "Chrome", url: site, role: "button", name: "Sign in" } },
    { id: "r3", at: 3, kind: "click", on: { app: "Chrome", url: site, role: "link", name: "Inventory" } },
    { id: "r4", at: 4, kind: "say", text: "Oops" },
    { id: "r5", at: 5, kind: "click", on: { app: "Chrome", url: site, role: "link", name: "Reports" } },
    { id: "r6", at: 6, kind: "fill", on: { app: "Mail", window: "New message", role: "text box", name: "To" }, text: "m" },
    { id: "r7", at: 7, kind: "click", on: { app: "Mail", window: "New message", role: "button", name: "Attach" } },
  ],
});
const filled = (say: string, from: string[]) => fillTargets(TaskPlan.parse({ name: "x", steps: [{ id: "a", say, from }] }), rec).steps[0];

describe("what a plan's step was done to", () => {
  it("is the thing its words name, not the first one recorded: a wrong turn isn't where to go", () => {
    expect(filled("Open Reports", ["r3", "r4", "r5"]).on).toMatchObject({ role: "link", name: "Reports" });
    expect(filled("Sign in to Harbour Sales", ["r1", "r2"]).on).toMatchObject({ name: "Sign in" });
  });
  it("is the one thing it came from, whatever it's called", () => {
    expect(filled("Go to last week's numbers", ["r4", "r5"]).on).toMatchObject({ name: "Reports" });
  });
  it("is only the place, when it came from several things and names none", () => {
    const s = filled("Address it to Morgan with the file", ["r6", "r7"]);
    expect(s.on).toEqual({ app: "Mail", window: "New message" });
    expect(planBody(TaskPlan.parse({ name: "x", steps: [s] }))).not.toContain("When it was shown");
    // a name inside another word isn't the thing being named
    expect(filled("Stop there, then attach it", ["r6", "r7"]).on).toMatchObject({ name: "Attach" });
  });
  it("stays as given", () => {
    const own = TaskPlan.parse({ name: "x", steps: [{ id: "a", say: "Open it", from: ["r5"], on: { name: "Mine" } }] });
    expect(fillTargets(own, rec).steps[0].on).toEqual({ name: "Mine" });
  });
});
