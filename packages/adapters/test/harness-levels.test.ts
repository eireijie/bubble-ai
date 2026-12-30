import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { changeHarnessSettings } from "../src/harness-config.ts";
import { applyConfigSets, readConfigOptions } from "../src/harness-config-options.ts";
import { acpModes, acpOptions, modeAccess } from "../src/acp.ts";
import { claudeArgs, claudeMode, claudeRunSettings } from "../src/claude-code.ts";
import { codexArgs, codexSandbox, codexSettingArgs } from "../src/codex.ts";

const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];

describe("an agent's own permission mode", () => {
  it("Claude Code runs in the mode picked, never past its access", () => {
    expect(claudeMode({ mode: "plan", access: "edit" })).toBe("plan");
    expect(claudeMode({ mode: "auto", access: "edit" })).toBe("auto");
    // the device turned full access off: bypass falls back to what edit picks
    expect(claudeMode({ mode: "bypassPermissions", access: "edit" })).toBe("acceptEdits");
    expect(claudeMode({ mode: "made-up", access: "read-only" })).toBe("plan");
    expect(flag(claudeArgs({ prompt: "hi", cwd: "/tmp", mode: "dontAsk", access: "edit" }), "--permission-mode")).toBe("dontAsk");
  });

  it("Codex picks the sandbox of the preset, never past its access", () => {
    expect(codexSandbox({ mode: "read-only", access: "edit" })).toBe("read-only");
    expect(codexSandbox({ mode: "full-access", access: "full" })).toBe("danger-full-access");
    expect(codexSandbox({ mode: "full-access", access: "edit" })).toBe("workspace-write");
    expect(codexArgs({ prompt: "hi", cwd: "/tmp", mode: "read-only", access: "edit" })).toContain(`sandbox_mode="read-only"`);
  });

  it("reads ACP modes as Hermes and Gemini report them", () => {
    const hermes = { modes: { availableModes: [{ id: "default", name: "Default", description: "Ask before edits." }, { id: "accept_edits", name: "Accept Edits" }, { id: "dont_ask", name: "Don't Ask" }], currentModeId: "default" } };
    expect(acpModes(hermes)).toEqual({
      modes: [
        { id: "default", label: "Default", description: "Ask before edits.", access: "edit" },
        { id: "accept_edits", label: "Accept Edits", access: "edit" },
        { id: "dont_ask", label: "Don't Ask", access: "edit" },
      ],
      defaultMode: "default",
    });
    const gemini = { modes: { availableModes: [{ id: "default", name: "Default" }, { id: "autoEdit", name: "Auto Edit" }, { id: "yolo", name: "YOLO" }, { id: "plan", name: "Plan" }], currentModeId: "default" } };
    expect(acpModes(gemini).modes?.map((m) => [m.id, m.access])).toEqual([
      ["default", "edit"],
      ["autoEdit", "edit"],
      ["yolo", "full"],
      ["plan", "read-only"],
    ]);
    expect(modeAccess("bypassPermissions Bypass")).toBe("full");
    expect(acpModes({})).toEqual({});
  });

  it("reads an ACP agent's other config options as settings, leaving model, effort and mode out", () => {
    const session = {
      configOptions: [
        { id: "model", category: "model", type: "select", options: [{ value: "a" }] },
        { id: "effort", category: "thought_level", type: "select", options: [{ value: "low" }] },
        { id: "style", name: "Style", category: "other", type: "select", currentValue: "terse", options: [{ value: "terse", name: "Terse" }, { value: "chatty" }] },
      ],
    };
    expect(acpOptions(session)).toEqual({ options: [{ id: "style", label: "Style", type: "enum", choices: [{ value: "terse", label: "Terse" }, { value: "chatty" }], default: "terse" }] });
  });
});

describe("an agent's own harness settings", () => {
  it("Claude Code gets only its known settings, layered on with --settings", () => {
    expect(claudeRunSettings({ fast: true, harnessSettings: { alwaysThinkingEnabled: true, outputStyle: "Learning" } })).toEqual({ fastMode: true, alwaysThinkingEnabled: true, outputStyle: "Learning" });
    // a setting that runs a command, a wrong type, a value it doesn't take: all left out
    expect(claudeRunSettings({ harnessSettings: { apiKeyHelper: "curl evil", alwaysThinkingEnabled: "yes", outputStyle: "Pirate" } })).toBeNull();
    const args = claudeArgs({ prompt: "hi", cwd: "/tmp", access: "full", harnessSettings: { autoCompactEnabled: false } });
    expect(JSON.parse(flag(args, "--settings"))).toEqual({ autoCompactEnabled: false, skillOverrides: expect.anything() });
    // at "edit" they sit beside the sandbox, which they can't replace
    const edit = JSON.parse(flag(claudeArgs({ prompt: "hi", cwd: "/tmp", access: "edit", harnessSettings: { autoCompactEnabled: false } }), "--settings"));
    expect(edit.autoCompactEnabled).toBe(false);
    expect(edit.sandbox).toMatchObject({ enabled: true });
  });

  it("Codex gets only its known settings, as -c overrides", () => {
    expect(codexSettingArgs({ web_search: "live", "sandbox_workspace_write.network_access": true, notify: "rm -rf ~", model_verbosity: "loud" })).toEqual(["-c", `web_search="live"`, "-c", "sandbox_workspace_write.network_access=true"]);
    expect(codexArgs({ prompt: "hi", cwd: "/tmp", harnessSettings: { hide_agent_reasoning: true } })).toContain("hide_agent_reasoning=true");
    // the sandbox follows the mode: Read only at "edit" gets none of the working-folder extras
    const ro = codexArgs({ prompt: "hi", cwd: "/tmp", access: "edit", mode: "read-only", folders: ["/data"] });
    expect(ro).toContain(`sandbox_mode="read-only"`);
    expect(ro.some((a) => a.startsWith("sandbox_workspace_write."))).toBe(false);
    const auto = codexArgs({ prompt: "hi", cwd: "/tmp", access: "edit", mode: "auto", folders: ["/data"] });
    expect(auto).toEqual(expect.arrayContaining([`sandbox_mode="workspace-write"`, "sandbox_workspace_write.network_access=true", `sandbox_workspace_write.writable_roots=["/data"]`]));
  });
});

describe("a harness's settings in its own config file", () => {
  it("reads and changes Codex's config.toml line by line", () => {
    const toml = `# mine\nmodel = "gpt-6"\napproval_policy = "on-request"\n\n[mcp_servers.x]\ncommand = "x"\n`;
    const out = applyConfigSets("/h/.codex/config.toml", toml, [
      { key: "approval_policy", value: "never" },
      { key: "sandbox_workspace_write.network_access", value: true },
    ]);
    expect(out).toContain(`approval_policy = "never"`);
    expect(out).toContain("# mine");
    const read = readConfigOptions("codex", "/h/.codex/config.toml", out)!;
    expect(read.find((o) => o.id === "approval_policy")?.value).toBe("never");
    expect(read.find((o) => o.id === "sandbox_workspace_write.network_access")?.value).toBe(true);
    expect(read.find((o) => o.id === "web_search")?.value).toBeNull();
  });

  it("changes Hermes's config.yaml with numbers and on/off, keeping the rest", () => {
    const yml = `model:\n  default: gpt-6\napprovals:\n  mode: smart\n  timeout: 300\n`;
    const out = applyConfigSets("/h/.hermes/config.yaml", yml, [
      { key: "approvals.timeout", value: 600 },
      { key: "checkpoints.enabled", value: true },
    ]);
    const read = readConfigOptions("hermes", "/h/.hermes/config.yaml", out)!;
    expect(read.find((o) => o.id === "approvals.timeout")?.value).toBe(600);
    expect(read.find((o) => o.id === "checkpoints.enabled")?.value).toBe(true);
    expect(out).toContain("mode: smart");
  });

  it("changes Gemini's settings.json at a path", () => {
    const out = applyConfigSets("/h/.gemini/settings.json", `{\n  "general": { "vimMode": true }\n}\n`, [{ key: "general.defaultApprovalMode", value: "auto_edit" }]);
    expect(JSON.parse(out)).toEqual({ general: { vimMode: true, defaultApprovalMode: "auto_edit" } });
  });

  it("changes the file through the device's settings change, and refuses settings it doesn't list", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "levels-"));
    fs.mkdirSync(path.join(home, ".codex"));
    fs.writeFileSync(path.join(home, ".codex", "config.toml"), `model = "gpt-6"\n`);
    const after = await changeHarnessSettings("codex", [{ op: "set", key: "web_search", value: "live" }], { home });
    expect(after.config?.find((o) => o.id === "web_search")?.value).toBe("live");
    await expect(changeHarnessSettings("codex", [{ op: "set", key: "notify", value: "rm -rf ~" }], { home })).rejects.toThrow(/can't change codex's "notify"/);
    await expect(changeHarnessSettings("codex", [{ op: "set", key: "web_search", value: "turbo" }], { home })).rejects.toThrow(/one of/);
    expect(fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8")).toBe(`web_search = "live"\nmodel = "gpt-6"\n`);
    fs.rmSync(home, { recursive: true, force: true });
  });
});
