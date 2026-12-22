import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessAccounts, harnessDir, harnessConfigPath } from "../src/index.ts";

let home: string;
const variables = { "claude-code": "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME", hermes: "HERMES_HOME" };
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-profile-restart-"));
  for (const name of Object.values(variables)) vi.stubEnv(name, undefined);
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });

function profiles() {
  const dirs: Record<string, string> = {};
  for (const [id, variable] of Object.entries(variables)) {
    const dir = path.join(home, "selected", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, id === "claude-code" ? ".credentials.json" : id === "codex" ? "auth.json" : ".env"), id === "hermes" ? "OPENAI_API_KEY=synthetic-qa-only\n" : "{}");
    vi.stubEnv(variable, dir); dirs[id] = dir;
  }
  return dirs;
}

describe("harness profile durability", () => {
  it("retains Claude, Codex and Hermes profiles after GUI/service environment loss", () => {
    const dirs = profiles(), state = path.join(home, "node");
    const first = new HarnessAccounts(state);
    for (const id of Object.keys(variables)) expect(first.list(id)[0].signedIn).toBe(true);
    for (const name of Object.values(variables)) vi.stubEnv(name, undefined);
    const restarted = new HarnessAccounts(state);
    for (const [id, variable] of Object.entries(variables)) {
      expect(restarted.dir(id, "default")).toBe(dirs[id]);
      expect(restarted.env(id, "default")).toEqual({ [variable]: dirs[id] });
      expect(restarted.env(id, undefined)).toEqual({ [variable]: dirs[id] });
      expect(restarted.list(id)[0].signedIn).toBe(true);
      expect(harnessConfigPath(id, restarted.homes())!.startsWith(dirs[id] + path.sep)).toBe(true);
    }
    expect(fs.readFileSync(path.join(dirs.codex, "auth.json"), "utf8")).toBe("{}");
    expect(fs.readdirSync(state)).toEqual(["harness-default-profiles.json"]);
    if (process.platform !== "win32") expect(fs.statSync(path.join(state, "harness-default-profiles.json")).mode & 0o777).toBe(0o600);
  });

  it("survives a real new process without the original profile variables", () => {
    const dirs = profiles(), state = path.join(home, "node"); new HarnessAccounts(state);
    const module = new URL("../src/harness-accounts.ts", import.meta.url).href;
    const code = `import {HarnessAccounts} from ${JSON.stringify(module)}; const a=new HarnessAccounts(${JSON.stringify(state)}); console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(Object.keys(variables))}.map(id=>[id,{dir:a.dir(id,'default'),env:a.env(id,'default'),signedIn:a.list(id)[0].signedIn}]))));`;
    const result = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { cwd: process.cwd(), env: { PATH: process.env.PATH, HOME: home }, encoding: "utf8" }));
    for (const [id, variable] of Object.entries(variables)) expect(result[id]).toEqual({ dir: dirs[id], env: { [variable]: dirs[id] }, signedIn: true });
  });

  it("passes the selected default to sign-in probes after restart", async () => {
    const dir = path.join(home, "claude-profile"), state = path.join(home, "node");
    vi.stubEnv("CLAUDE_CONFIG_DIR", dir); new HarnessAccounts(state); vi.stubEnv("CLAUDE_CONFIG_DIR", undefined);
    const probe = vi.fn(async () => true);
    await new HarnessAccounts(state).listChecked("claude-code", "synthetic-cli", probe);
    expect(probe).toHaveBeenCalledWith("claude-code", "synthetic-cli", { CLAUDE_CONFIG_DIR: dir });
  });

  it("keeps normal implicit defaults implicit, preserving Claude's normal keychain scope", () => {
    const state = path.join(home, "node"), a = new HarnessAccounts(state);
    for (const id of Object.keys(variables)) expect(a.env(id, "default")).toEqual({});
    expect(fs.existsSync(path.join(state, "harness-default-profiles.json"))).toBe(false);
  });

  it("honors explicit directory overrides consistently and allows a deliberate profile change", () => {
    const state = path.join(home, "node"), dir = path.join(home, "chosen");
    for (const [id, h] of [["claude-code", { claudeDir: dir }], ["codex", { codexHome: dir }], ["hermes", { hermesHome: dir }], ["codex", { dirs: { codex: dir } }]] as const) {
      expect(harnessDir(id, h)).toBe(dir);
      expect(new HarnessAccounts(state, h).dir(id, "default")).toBe(dir);
    }
    const next = path.join(home, "deliberate-new-profile"); vi.stubEnv("CODEX_HOME", next);
    expect(new HarnessAccounts(state).env("codex", "default")).toEqual({ CODEX_HOME: next });
    vi.stubEnv("CODEX_HOME", undefined);
    expect(new HarnessAccounts(state).dir("codex", "default")).toBe(next);
  });

  it("does not overwrite corrupt profile metadata or any credential file", () => {
    const state = path.join(home, "node"); fs.mkdirSync(state); const file = path.join(state, "harness-default-profiles.json"); fs.writeFileSync(file, "broken metadata");
    vi.stubEnv("CODEX_HOME", path.join(home, "new"));
    expect(() => new HarnessAccounts(state)).toThrow(/Couldn't read harness profile locations/);
    expect(fs.readFileSync(file, "utf8")).toBe("broken metadata");
  });
});
