import { describe, expect, it } from "vitest";
import { claudeArgs, claudeLiveFingerprint, claudeSandbox, codexAppServerArgs, codexArgs, codexEditSandbox } from "../src/index.ts";

// "Can edit files" means the same on both harnesses (owner decision on PR 215, option B):
// the network is open, and the harness's own tools write only in the working folder and the named folders.
const settingsOf = (a: string[]) => JSON.parse(a[a.indexOf("--settings") + 1]);
const values = (a: string[], flag: string) => a.flatMap((x, i) => (x === flag ? [a[i + 1]] : []));

describe("Claude Code at Can edit files", () => {
  it("runs commands only in its sandbox: network on, writes in the working folder and named folders", () => {
    const a = claudeArgs({ prompt: "", cwd: "/w", folders: ["/Users/p/site", "/data/cache", "/Users/p/site"] });
    expect(a[a.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    const s = settingsOf(a).sandbox;
    expect(s).toMatchObject({ enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false });
    expect(s.filesystem.allowWrite).toEqual(["/Users/p/site", "/data/cache"]);
    expect(s.network.allowedDomains).toEqual(["*"]);
    expect(s.network.allowLocalBinding).toBe(true);
    // the file tools reach the named folders too, and nowhere else outside the working folder
    expect(values(a, "--add-dir")).toEqual(["/Users/p/site", "/data/cache"]);
  });

  it("doesn't pre-approve Bash, Write or Edit anywhere: the sandbox and acceptEdits decide", () => {
    const a = claudeArgs({ prompt: "", cwd: "/w", mcp: { command: "node", args: [], env: {} } });
    const allowed = a[a.indexOf("--allowedTools") + 1].split(",");
    for (const t of ["Bash", "Write", "Edit", "NotebookEdit"]) expect(allowed).not.toContain(t);
    expect(allowed).toEqual(expect.arrayContaining(["WebSearch", "WebFetch", "mcp__wisp"]));
    expect(settingsOf(a).sandbox.filesystem.allowWrite).toEqual([]);
    expect(a).not.toContain("--add-dir");
  });

  it("keeps fast mode alongside the sandbox in one --settings", () => {
    const a = claudeArgs({ prompt: "", cwd: "/w", fast: true });
    expect(values(a, "--settings")).toHaveLength(1);
    expect(settingsOf(a)).toMatchObject({ fastMode: true, sandbox: { enabled: true } });
  });

  it("runs no hooks below full access: they'd run outside the sandbox", () => {
    for (const access of ["edit", "read-only"] as const) expect(settingsOf(claudeArgs({ prompt: "", cwd: "/w", access })).disableAllHooks).toBe(true);
    // the person's own plugins and hooks, when they turned those on
    expect(settingsOf(claudeArgs({ prompt: "", cwd: "/w", ownPlugins: true }))).not.toHaveProperty("disableAllHooks");
  });

  it("leaves read-only (plan mode) and full access as they were", () => {
    expect(claudeSandbox({ prompt: "", cwd: "/", access: "read-only" })).toBeNull();
    expect(claudeSandbox({ prompt: "", cwd: "/", access: "full" })).toBeNull();
    const full = claudeArgs({ prompt: "", cwd: "/", access: "full", folders: ["/x"] });
    expect(settingsOf(full).sandbox).toBeUndefined();
    expect(full).not.toContain("--add-dir");
  });

  it("starts a new live process when the folders change", () => {
    const base = { prompt: "", cwd: "/w" };
    expect(claudeLiveFingerprint({ ...base, folders: ["/a"] })).not.toBe(claudeLiveFingerprint({ ...base, folders: ["/b"] }));
  });
});

describe("Codex at Can edit files", () => {
  it("turns its sandbox's network on and adds the named folders as writable roots", () => {
    const a = codexArgs({ prompt: "", cwd: "/w", folders: ["/Users/p/site", "/data/cache"] });
    expect(a).toContain('sandbox_mode="workspace-write"');
    expect(a).toContain("sandbox_workspace_write.network_access=true");
    expect(a).toContain('sandbox_workspace_write.writable_roots=["/Users/p/site","/data/cache"]');
  });

  it("works on resume too (config, not flags)", () => {
    const a = codexArgs({ prompt: "", cwd: "/w", sessionId: "t1" });
    expect(a.slice(0, 3)).toEqual(["exec", "resume", "t1"]);
    expect(a).toContain("sandbox_workspace_write.network_access=true");
    expect(a.join(" ")).not.toContain("writable_roots");
  });

  it("does the same through codex app-server", () => {
    const a = codexAppServerArgs({ prompt: "", cwd: "/w", folders: ["/Users/p/site"] });
    expect(a[0]).toBe("app-server");
    expect(a).toContain("sandbox_workspace_write.network_access=true");
    expect(a).toContain('sandbox_workspace_write.writable_roots=["/Users/p/site"]');
  });

  it("changes nothing at read-only or full", () => {
    expect(codexEditSandbox({ prompt: "", cwd: "/", access: "read-only", folders: ["/x"] })).toEqual([]);
    expect(codexEditSandbox({ prompt: "", cwd: "/", access: "full", folders: ["/x"] })).toEqual([]);
  });
});
