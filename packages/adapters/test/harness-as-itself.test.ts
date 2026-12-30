import { describe, expect, it } from "vitest";
import { claudeArgs, claudeCode } from "../src/claude-code.ts";
import { codexArgs, codex } from "../src/codex.ts";
import { runPrompt } from "../../../apps/node/src/daemon.ts";

const allowed = (a: string[]) => a[a.indexOf("--allowedTools") + 1]?.split(",") ?? [];

describe("Claude Code runs with its own tools", () => {
  it("at edit access it may run commands (in its sandbox) and read the web, with nobody there to say yes", () => {
    const a = claudeArgs({ prompt: "", cwd: "/", access: "edit" });
    expect(allowed(a)).toEqual(expect.arrayContaining(["WebSearch", "WebFetch"]));
    expect(JSON.parse(a[a.indexOf("--settings") + 1]).sandbox).toMatchObject({ enabled: true, autoAllowBashIfSandboxed: true });
    expect(a[a.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
  });

  it("read-only stays in plan mode with no commands", () => {
    const a = claudeArgs({ prompt: "", cwd: "/", access: "read-only" });
    expect(a[a.indexOf("--permission-mode") + 1]).toBe("plan");
    expect(allowed(a)).not.toContain("Bash");
  });
});

describe("Bubble AI's instructions are the harness's own system instructions", () => {
  it("Claude Code gets them from a private file, rebuilt every resumed turn", () => {
    const a = claudeArgs({ prompt: "hi", cwd: "/", system: "You are @larry.", sessionId: "s1" }, { systemFile: "/tmp/system.md" });
    expect(a[a.indexOf("--append-system-prompt-file") + 1]).toBe("/tmp/system.md");
    expect(a[a.indexOf("--system-prompt-snapshot") + 1]).toBe("off");
    expect(a.join(" ")).not.toContain("You are @larry.");
  });

  it("no instructions, no system flags", () => {
    const a = claudeArgs({ prompt: "hi", cwd: "/" });
    expect(a).not.toContain("--append-system-prompt-file");
    expect(a).not.toContain("--system-prompt-snapshot");
  });

  it("Codex gets them as developer instructions, on new and resumed sessions", () => {
    for (const sessionId of [null, "abc"]) {
      const a = codexArgs({ prompt: "hi", cwd: "/", system: 'You are "Larry".\nBe brief.', sessionId });
      expect(a).toContain(`developer_instructions=${JSON.stringify('You are "Larry".\nBe brief.')}`);
    }
  });

  it("both adapters say they take them", () => {
    expect(claudeCode.systemPrompt).toBe(true);
    expect(codex.systemPrompt).toBe(true);
  });
});

describe("what the device sends a harness", () => {
  const run = { prompt: "New message from Rudra:\nrun the backtest", system: "You are @larry.", context: "Recent conversation:\nRudra: hi" };

  it("a continued session gets only what's new", () => {
    expect(runPrompt(run, "sess", true)).toEqual({ prompt: run.prompt, system: run.system });
  });

  it("a new session also gets the conversation so far", () => {
    expect(runPrompt(run, null, true)).toEqual({ prompt: `${run.context}\n\n${run.prompt}`, system: run.system });
  });

  it("a harness without system instructions gets them at the top, without the history it already has", () => {
    // with all of it beside, in case that session is gone
    expect(runPrompt(run, "sess", false)).toEqual({ prompt: `${run.system}\n\n${run.prompt}`, fromStart: `${run.system}\n\n${run.context}\n\n${run.prompt}` });
  });

  it("a hub that sent one joined prompt works as before", () => {
    expect(runPrompt({ prompt: "everything" }, "sess", true)).toEqual({ prompt: "everything" });
  });
});
