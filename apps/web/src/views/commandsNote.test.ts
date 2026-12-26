import { describe, expect, it } from "vitest";
import { commandsNote } from "./commandsNote.ts";

const desk = (platform: string, fullAccess?: boolean) => ({ name: "desk", capabilities: { platform, fullAccess } }) as Parameters<typeof commandsNote>[2];

describe("why an agent can't run commands, on its Permissions", () => {
  it("full access waits for a yes at the computer, on any system", () => {
    for (const os of ["win32", "darwin", "linux"]) expect(commandsNote("full", "claude-code", desk(os, false), false)).toMatch(/^desk doesn't allow this yet\. There, .*Allow Full Access on This Computer\.$/);
    expect(commandsNote("full", "claude-code", desk("win32", true), false)).toBeNull();
  });

  it("on Windows, Claude Code needs Bypass permissions, and says so", () => {
    expect(commandsNote("edit", "claude-code", desk("win32", false), false)).toBe("On Windows, Claude Code runs commands only in Bypass permissions, once desk allows it.");
    expect(commandsNote("edit", "claude-code", desk("win32", true), false)).toBe("On Windows, Claude Code runs commands only in Bypass permissions.");
    expect(commandsNote("edit", "codex", desk("win32", false), false)).toBeNull();
    expect(commandsNote("edit", "claude-code", desk("darwin", false), false)).toBeNull();
  });

  it("says nothing for a read-only agent, one in its own VM, or one without a device", () => {
    expect(commandsNote("read-only", "claude-code", desk("win32", false), false)).toBeNull();
    expect(commandsNote("full", "claude-code", desk("win32", false), true)).toBeNull();
    expect(commandsNote("full", "claude-code", undefined, false)).toBeNull();
    // an older device doesn't report it
    expect(commandsNote("full", "claude-code", desk("win32"), false)).toBeNull();
  });
});
