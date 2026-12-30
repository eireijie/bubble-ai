import { describe, expect, it } from "vitest";
import { commandsNote } from "./commandsNote.ts";

const desk = (platform: string, fullAccess?: boolean) => ({ name: "desk", capabilities: { platform, fullAccess } }) as Parameters<typeof commandsNote>[2];

describe("why an agent can't run commands, on its Permissions", () => {
  it("a mode the computer doesn't allow says so in its own row, not here", () => {
    for (const os of ["win32", "darwin", "linux"]) for (const on of [true, false, undefined]) expect(commandsNote("full", "claude-code", desk(os, on), false)).toBeNull();
  });

  it("on Windows, Claude Code needs Bypass permissions, and says so", () => {
    expect(commandsNote("edit", "claude-code", desk("win32", false), false)).toBe("On Windows, Claude Code runs commands only in Bypass permissions, once desk allows it.");
    expect(commandsNote("edit", "claude-code", desk("win32", true), false)).toBe("On Windows, Claude Code runs commands only in Bypass permissions.");
    expect(commandsNote("edit", "codex", desk("win32", false), false)).toBeNull();
    expect(commandsNote("edit", "claude-code", desk("darwin", false), false)).toBeNull();
  });

  it("says nothing for a read-only agent, one in its own VM, or one without a device", () => {
    expect(commandsNote("read-only", "claude-code", desk("win32", false), false)).toBeNull();
    expect(commandsNote("edit", "claude-code", desk("win32", false), true)).toBeNull();
    expect(commandsNote("edit", "claude-code", undefined, false)).toBeNull();
  });
});
