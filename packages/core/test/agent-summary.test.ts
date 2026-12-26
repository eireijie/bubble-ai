import { describe, expect, it } from "vitest";
import { agentAiSummary, friendlyModel } from "../src/agent-summary.ts";

const devices = [{ id: "n1", name: "Mac mini", effectiveKind: "compute" }];
describe("agentAiSummary", () => {
  it("reads app, model and place", () => {
    const s = agentAiSummary({ harness: "claude-code", model: "claude-sonnet-5-5", nodeId: "n1" }, { devices });
    expect(s.app).toBe("Claude Code");
    expect(s.model).toBe("Sonnet 5.5");
    expect(s.line).toBe("Claude Code · Sonnet 5.5 · Mac mini");
  });
  it("adds the computer, and falls back when unset", () => {
    expect(agentAiSummary({ harness: "codex", nodeId: "n1", computerId: "c1" }, { devices, computers: [{ id: "c1", name: "Shared" }] }).line).toBe("Codex · Default model · Mac mini · Shared");
    expect(agentAiSummary({ harness: "codex" }).where).toBe("Not placed yet");
  });
  it("prefers the catalog label", () => {
    expect(friendlyModel("x", [{ id: "x", label: "Fancy" }])).toBe("Fancy");
    expect(friendlyModel("gpt-6.1-sol")).toBe("GPT 6.1 Sol");
  });
});
