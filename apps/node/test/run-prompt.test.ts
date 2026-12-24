import { describe, expect, it } from "vitest";
import { byOwnName, runPrompt } from "../src/daemon.ts";

const run = { system: "RULES", context: "EARLIER", prompt: "NEW" };

describe("what an app is sent for a run", () => {
  it("gives one with system instructions the rules there, and the conversation once", () => {
    expect(runPrompt(run, null, true)).toEqual({ prompt: "EARLIER\n\nNEW", system: "RULES" });
    expect(runPrompt(run, "s1", true)).toEqual({ prompt: "NEW", system: "RULES" });
  });

  it("tells one without them the rules once, not with every message", () => {
    expect(runPrompt(run, null, false)).toEqual({ prompt: "RULES\n\nEARLIER\n\nNEW" });
    expect(runPrompt(run, "s1", false).prompt).toBe("RULES\n\nNEW");
    expect(runPrompt(run, "s1", false, "RULES").prompt).toBe("NEW");
    // a session that turns out to be gone starts over with everything
    expect(runPrompt(run, "s1", false, "RULES").fromStart).toBe("RULES\n\nEARLIER\n\nNEW");
    // what was told says nothing about a session that's only starting
    expect(runPrompt(run, null, false, "RULES").prompt).toContain("RULES");
  });

  it("tells it only the part that changed", () => {
    const told = "You are @scout.\n\n## Your job\nBake.\n\n## Your skills\n- Bread\n\n## Your storage\nDrive";
    const now = "You are @scout.\n\n## Your job\nBake.\n\n## Your skills\n- Bread\n- Cakes";
    const { prompt } = runPrompt({ system: now, prompt: "NEW" }, "s1", false, told);
    expect(prompt).toContain("Your instructions changed.");
    expect(prompt).toContain("## Your skills\n- Bread\n- Cakes");
    expect(prompt).toContain("No longer part of your instructions: Your storage.");
    expect(prompt).not.toContain("Bake");
    expect(prompt).not.toContain("@scout");
    expect(prompt.endsWith("NEW")).toBe(true);
  });
});

describe("a shelved tool's own name", () => {
  it("shows the tool that was used, in the call and its result", () => {
    const open: string[] = [];
    expect(byOwnName({ type: "tool_call", name: "wisp.use_tool", input: { name: "team_run", arguments: { team: "web" } } }, open)).toEqual({ type: "tool_call", name: "wisp.team_run", input: { team: "web" } });
    expect(byOwnName({ type: "tool_call", name: "mcp__wisp__use_tool", input: { name: "mcp__wisp__watch_start" } }, open)).toEqual({ type: "tool_call", name: "mcp__wisp__watch_start", input: {} });
    expect(byOwnName({ type: "tool_result", name: "wisp.use_tool", output: "ok" }, open)).toEqual({ type: "tool_result", name: "wisp.team_run", output: "ok" });
    expect(byOwnName({ type: "tool_result", name: "mcp__wisp__use_tool", output: "ok" }, open)).toEqual({ type: "tool_result", name: "mcp__wisp__watch_start", output: "ok" });
  });

  it("leaves everything else alone, and a call that doesn't say which tool", () => {
    const open: string[] = [];
    const other = { type: "tool_call", name: "shell", input: { command: "ls" } };
    expect(byOwnName(other, open)).toBe(other);
    expect(byOwnName({ type: "text", text: "use_tool" }, open)).toEqual({ type: "text", text: "use_tool" });
    expect(byOwnName({ type: "tool_call", name: "wisp.use_tool", input: "?" }, open)).toEqual({ type: "tool_call", name: "wisp.use_tool", input: "?" });
    expect(byOwnName({ type: "tool_result", name: "wisp.use_tool", output: 1 }, open)).toEqual({ type: "tool_result", name: "wisp.use_tool", output: 1 });
  });
});
