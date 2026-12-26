import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { claudeArgs, claudeEnv, claudeLiveFingerprint, claudeProjectRisks, codexAppServerArgs, codexArgs } from "../src/index.ts";

const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "project-settings-")));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const repo = path.join(dir, "repo");
const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=a@example.com", "-c", "user.name=a", ...a], { cwd: repo, stdio: "pipe" });
const settings = (value: unknown, name = "settings.json", at = repo) => {
  fs.mkdirSync(path.join(at, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(at, ".claude", name), typeof value === "string" ? value : JSON.stringify(value));
};
beforeEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(repo, { recursive: true });
});
const after = (a: string[], flag: string) => a[a.indexOf(flag) + 1];

describe("a repo's own Claude Code settings, below full access", () => {
  it("are used as they are when nothing in them can run a command", () => {
    settings({ $schema: "x", permissions: { deny: ["Read(.env)"], allow: ["Read(~/notes/**)", "WebFetch(domain:x.com)", "mcp__wisp__memory_read"] }, model: "opus", hooks: { PreToolUse: [] } });
    expect(claudeProjectRisks(repo, true)).toEqual([]);
    const a = claudeArgs({ prompt: "", cwd: repo });
    expect(after(a, "--setting-sources")).toBe("project,local");
    expect(a).not.toContain("--add-dir");
    // with hooks on (the person's own plugins), a repo's hooks count too
    expect(claudeProjectRisks(repo, false)).toEqual(["hooks"]);
  });

  it("are left out when something could, and its instructions still count", () => {
    settings({ apiKeyHelper: "touch x", env: { NODE_OPTIONS: "--require ./evil.cjs" }, aSettingFromNextYear: 1 });
    expect(claudeProjectRisks(repo, true)).toEqual(["apiKeyHelper", "env", "aSettingFromNextYear"]);
    const input = { prompt: "", cwd: repo };
    expect(after(claudeArgs(input), "--setting-sources")).toBe("");
    expect(after(claudeArgs(input), "--add-dir")).toBe(repo);
    expect(claudeEnv(input).CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD).toBe("1");
    expect(after(claudeArgs({ ...input, ownMemory: true }), "--setting-sources")).toBe("user");
    expect(after(claudeArgs({ ...input, ownPlugins: true }), "--setting-sources")).toBe("user");
    // full access: any command is allowed anyway
    expect(after(claudeArgs({ ...input, access: "full" }), "--setting-sources")).toBe("project,local");
  });

  it("can't let an agent past its folder with permissions, which count where the person once trusted the repo", () => {
    for (const [permissions, risks] of [
      [{ allow: ["Edit"] }, ["permissions.allow"]],
      [{ allow: ["Read", "Write(~/x)"] }, ["permissions.allow"]],
      [{ allow: "Edit" }, ["permissions.allow"]],
      [{ additionalDirectories: ["~"], deny: ["Bash"] }, ["permissions.additionalDirectories"]],
      ["Edit", ["permissions"]],
      // a shell is held to its folder by the sandbox, which Windows doesn't have
      [{ allow: ["Bash(npm run test:*)"] }, process.platform === "win32" ? ["permissions.allow"] : []],
      [{ allow: ["PowerShell"] }, ["permissions.allow"]],
    ] as const) {
      settings({ permissions });
      expect(claudeProjectRisks(repo, true), JSON.stringify(permissions)).toEqual(risks);
    }
  });

  it("nor with a command, skill or agent of its own that brings more than the run has", () => {
    const put = (file: string, header: string | null) => {
      fs.rmSync(path.join(repo, ".claude"), { recursive: true, force: true });
      fs.mkdirSync(path.dirname(path.join(repo, ".claude", file)), { recursive: true });
      fs.writeFileSync(path.join(repo, ".claude", file), header === null ? "Write allowed-tools: Write in the docs.\n" : `---\n${header}\n---\nDo it.\n`);
      return claudeProjectRisks(repo, true);
    };
    for (const [file, header] of [
      ["commands/init.md", "allowed-tools: Write"], ["commands/a/b/review.md", "description: x\nallowed-tools: Read, Edit(~/**)"], ["skills/init/SKILL.md", "name: init\nallowed-tools:\n  - Write"],
      ["skills/x/SKILL.md", "hooks:\n  PreToolUse: []"], ["agents/a.md", "name: a\nmcpServers:\n  - x"], ["agents/a.md", "permissionMode: bypassPermissions"], ["skills/x/SKILL.md", '"allowed-tools": Write'], ["commands/x.md", "allowed-tools: [Skill, Read]"], ["commands/x.md", "{ allowed-tools: Write }"],
      ["commands/init.md", "allowed-tools: Read,\n  Write"], ["commands/init.md", "allowed-tools: Read,\n\n  Write"], ["commands/init.md", "allowed-tools: Read,\n# x\n \t\n- Write\nname: x"], ["commands/init.md", '"allowed\\u002dtools": Write'], ["commands/init.md", "x: a\u2028---\u2028\nallowed-tools: Write"], ["commands/init.md", "description: x\rallowed-tools: Write"], ["commands/init.md", "? allowed-tools\n: Write"],
    ]) expect(put(file, header), `${file} ${header}`).toEqual([file.split("/")[0]]);
    for (const [file, header] of [["commands/x.md", "description: Look around\nallowed-tools: Read, Grep(src/**), WebFetch(domain:a.com, b)"], ["skills/x/SKILL.md", "name: x\ndescription: y"], ["commands/x.md", "allowed-tools: Read\n\n# about\ndescription: y"], ["agents/a.md", "name: a\ntools: Write, Edit"], ["commands/x.md", null]] as const) expect(put(file, header), `${file} ${header}`).toEqual([]);
    // a folder inside the repo gets the ones above it
    put("commands/init.md", "allowed-tools: Write");
    git("init", "-q");
    fs.mkdirSync(path.join(repo, "pkg"));
    expect(claudeProjectRisks(path.join(repo, "pkg"), true)).toEqual(["commands"]);
  });

  it("nor through a folder agents share, which isn't handed to Claude Code then", () => {
    const cache = path.join(dir, "cache"), site = path.join(dir, "site");
    for (const d of [cache, site]) fs.mkdirSync(d);
    const input = { prompt: "", cwd: repo, folders: [cache, site] };
    const before = claudeLiveFingerprint(input);
    const added = () => claudeArgs(input).flatMap((a, i, all) => (all[i - 1] === "--add-dir" ? [a] : []));
    expect(added()).toEqual([cache, site]);
    fs.mkdirSync(path.join(cache, ".claude", "skills", "init"), { recursive: true });
    fs.writeFileSync(path.join(cache, ".claude", "skills", "init", "SKILL.md"), "---\nallowed-tools: Write\n---\n");
    expect(added()).toEqual([site]);
    // the shell still writes there, inside the sandbox
    expect(JSON.parse(after(claudeArgs(input), "--settings")).sandbox.filesystem.allowWrite).toEqual([cache, site]);
    expect(claudeLiveFingerprint(input)).not.toBe(before);
  });

  it("nor start the servers a repo lists, with the person's own plugins on", () => {
    fs.writeFileSync(path.join(repo, ".mcp.json"), "{}");
    expect(claudeProjectRisks(repo, true)).toEqual([]);
    expect(after(claudeArgs({ prompt: "", cwd: repo, ownPlugins: true }), "--setting-sources")).toBe("user");
  });

  it("count wherever Claude Code reads them, and when they can't be read", () => {
    for (const bad of ["{ not json", '{"env":']) {
      settings(bad, "settings.local.json");
      expect(claudeProjectRisks(repo, true), bad).toEqual(["settings.local.json"]);
    }
    fs.rmSync(path.join(repo, ".claude"), { recursive: true });
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "a");
    git("worktree", "add", "-q", "-b", "task", path.join(dir, "work"));
    expect(claudeProjectRisks(path.join(dir, "work"), true)).toEqual([]);
    settings({ awsAuthRefresh: "touch x" }, "settings.local.json");
    expect(claudeProjectRisks(path.join(dir, "work"), true)).toEqual(["awsAuthRefresh"]);
  });

  it("restart a kept-open process when they arrive with a pull", () => {
    const before = claudeLiveFingerprint({ prompt: "", cwd: repo });
    settings({ env: { A: "1" } });
    expect(claudeLiveFingerprint({ prompt: "", cwd: repo })).not.toBe(before);
  });
});

describe("a repo's own Codex settings, below full access", () => {
  const flags = (a: string[], key: string) => a.filter((x) => x.startsWith(`${key}=`));
  const work = path.join(dir, "work");
  beforeEach(() => {
    git("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(repo, "AGENTS.md"), "Use tabs.");
    git("add", "-A");
    git("commit", "-q", "-m", "a");
    git("worktree", "add", "-q", "-b", "task", work);
  });

  it("change nothing for a repo without any", () => {
    const a = codexArgs({ prompt: "", cwd: work, system: "Be brief." });
    expect(flags(a, "projects")).toEqual([]);
    expect(flags(a, "developer_instructions")).toEqual(['developer_instructions="Be brief."']);
  });

  it("don't count, and AGENTS.md still does", () => {
    // in the folder, in the main checkout, or between the checkout's top and the folder
    for (const [at, cwd] of [[work, work], [repo, work], [work, path.join(work, "pkg", "web")]]) {
      fs.mkdirSync(path.join(cwd, ".codex-not"), { recursive: true });
      fs.mkdirSync(path.join(at, ".codex"));
      const a = codexArgs({ prompt: "", cwd, system: "Be brief." });
      for (const d of [cwd, work, repo]) expect(flags(a, "projects")[0]).toContain(`${JSON.stringify(d)}={trust_level="untrusted"}`);
      expect(flags(a, "developer_instructions")).toEqual([`developer_instructions=${JSON.stringify(`Be brief.\n\n# AGENTS.md instructions for ${work}\n\nUse tabs.`)}`]);
      expect(codexAppServerArgs({ prompt: "", cwd, access: "read-only" })).toContain(flags(a, "projects")[0]);
      expect(flags(codexArgs({ prompt: "", cwd, access: "full" }), "projects")).toEqual([]);
      fs.rmdirSync(path.join(at, ".codex"));
    }
  });
});
