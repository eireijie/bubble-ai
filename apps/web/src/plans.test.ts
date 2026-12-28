import { describe, expect, it, vi } from "vitest";
import type { PlanUse } from "@bubble-ai/core";

vi.mock("./api.ts", () => ({ api: vi.fn(() => new Promise(() => {})), getToken: () => null, setToken: vi.fn(), observeEvents: () => () => {} }));
vi.mock("./theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
const { leftOf, planNote, resetsText, tightestPlan } = await import("./plans.ts");
const { windowName } = await import("./models.ts");

const plan = (name: string, windows: [string, number][], more: Partial<PlanUse> = {}): PlanUse => ({ id: name, kind: "plan", provider: "anthropic", harness: null, name, detail: null, windows: windows.map(([window, usedFraction]) => ({ window, usedFraction, resetsAt: null })), reports: true, capturedAt: null, tokens: 0, agents: [], ...more });

describe("what's left of a plan", () => {
  it("is between nothing and all of it", () => {
    expect([0.74, 0, 1, 1.4].map((usedFraction) => leftOf({ usedFraction }))).toEqual([26, 100, 0, 0]);
  });

  it("names the plan closest to running out", () => {
    expect(tightestPlan([plan("Claude", [["5-hour", 0.74], ["weekly", 0.38]]), plan("ChatGPT", [["weekly", 0.19]])])).toBe("Claude 26% left");
    expect(tightestPlan([plan("Grok", [])])).toBeUndefined();
    expect(tightestPlan(null)).toBeUndefined();
  });

  it("says why there are no numbers", () => {
    expect(planNote(plan("Claude", []))).toBe("Shows after its next message");
    expect(planNote(plan("Grok", [], { reports: false }))).toBe("Grok doesn't say how much is left");
    expect(planNote(plan("OpenRouter", [], { kind: "key", reports: false }))).toBe("Paid by use");
    expect(planNote(plan("Ollama", [], { kind: "local", reports: false }))).toBe("Free, no limit");
  });

  it("says when a window fills up again: the time today, the day after that", () => {
    const now = new Date(2026, 11, 26, 8, 0);
    expect(resetsText(new Date(2026, 11, 26, 13, 40).toISOString(), now)).toMatch(/^Resets at 1:40/);
    expect(resetsText(new Date(2026, 11, 28, 9, 0).toISOString(), now)).toMatch(/^Resets Mon 9:00/);
  });

  it("names each window apart", () => {
    expect(["5-hour", "weekly", "weekly Opus", "extra usage", "1-day", "30-day"].map(windowName)).toEqual(["5-hour window", "This week", "This week, Opus", "Extra usage", "Today", "30-day window"]);
  });
});
