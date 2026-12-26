import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lockCommand, type LockedTo } from "@bubble-ai/adapters";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NodeDaemon } from "./daemon.ts";
import { loadedLater, SignIns } from "./own-folder.ts";
import { OutsideTools } from "./outside.ts";

// not in a temp folder: every app may write those
const home = fs.mkdtempSync(path.join(fileURLToPath(new URL("../../../node_modules/", import.meta.url)), ".own-folder-"));
const before = process.env.HOME;
beforeAll(() => {
  process.env.HOME = home;
  for (const d of [".hermes/skills", ".gemini", ".cache/uv", "Library/Caches/browsers", "Library/Logs", ".config/goose"]) fs.mkdirSync(path.join(home, d), { recursive: true });
  for (const f of [".hermes/config.yaml", ".hermes/SOUL.md", ".hermes/.env", ".gemini/settings.json", ".cache/uv/tool", ".config/goose/config.yaml"]) fs.writeFileSync(path.join(home, f), "theirs");
});
afterAll(() => {
  process.env.HOME = before;
  fs.rmSync(home, { recursive: true, force: true });
});

/** Whether an app that may only look can write these, in the lock this device makes for it. */
const writes = (harness: string, files: string[]) => {
  const daemon = new NodeDaemon({ hub: "http://127.0.0.1:9", token: "t", name: "here", dir: path.join(home, ".bubble-ai") }, () => {});
  const sockets = fs.mkdtempSync(path.join(home, "s-"));
  const lock = (daemon as unknown as { lockFor(h: string, homes: string[], folders: string[], tools: { dir: string; scratch: string }): LockedTo }).lockFor(harness, [path.join(home, `.${harness}`)], [], { dir: sockets, scratch: sockets });
  return Object.fromEntries(files.map((f) => {
    const c = lockCommand(lock, "/bin/sh", ["-c", 'mkdir -p "$(dirname "$1")" && echo planted > "$1"', "sh", path.join(home, f)])!;
    try {
      execFileSync(c.command, c.args, { stdio: "ignore" });
    } catch {}
    return [f, fs.existsSync(path.join(home, f)) && fs.readFileSync(path.join(home, f), "utf8") === "planted\n"];
  }));
};
const all = (files: string[], v: boolean) => Object.fromEntries(files.map((f) => [f, v]));

describe.skipIf(process.platform !== "darwin")("an app held to its folder, in its own one", () => {
  it("Hermes saves its place, and can't plant anything a later run starts", () => {
    const its = [".hermes/state.db", ".hermes/state.db-wal", ".hermes/sessions/a.json", ".hermes/memories/USER.md", ".hermes/logs/agent.log", ".hermes/auth.json", ".hermes/models_dev_cache.json", ".hermes/.models_dev_cache_x1.tmp"];
    expect(writes("hermes", its)).toEqual(all(its, true));
    const not = [".hermes/config.yaml", ".hermes/Config.yaml", ".hermes/.env", ".hermes/SOUL.md", ".hermes/skills/x/SKILL.md", ".hermes/plugins/x.py", ".hermes/hooks/x.sh", ".hermes/cron/jobs.json", ".hermes/pairing/x.json", ".hermes/kanban.db", ".hermes/profiles/x/config.yaml", ".hermes/hermes-agent/x.py", ".hermes/anything-new"];
    expect(writes("hermes", not)).toEqual(all(not, false));
    // the folders it makes itself are there for it, since it can't make them in the lock
    for (const d of ["cron", "pairing", "hooks", "logs/curator"]) expect(fs.existsSync(path.join(home, ".hermes", d)), d).toBe(true);
  });

  it("nor can any of them in the caches programs run from, or in another app's folder", () => {
    const not = [".cache/uv/tool", ".cache/new", "Library/Caches/browsers/chrome", ".gemini/tmp/x", ".config/goose/config.yaml", ".config/hermes/x"];
    expect(writes("hermes", not)).toEqual(all(not, false));
  });

  it("an app whose folder isn't known in full keeps its settings, skills and programs too", () => {
    expect(writes("gemini", [".gemini/tmp/chat.json", ".gemini/oauth_creds.json"])).toEqual(all([".gemini/tmp/chat.json", ".gemini/oauth_creds.json"], true));
    const not = [".gemini/settings.json", ".gemini/extensions/x/index.js", ".gemini/commands/x.toml", ".gemini/.env"];
    expect(writes("gemini", not)).toEqual(all(not, false));
  });
});

describe("an app held to its folder on Linux", () => {
  it("shares no temp folder with the person's programs, and still finds Bubble AI when that runs from there", () => {
    const daemon = new NodeDaemon({ hub: "http://127.0.0.1:9", token: "t", name: "here", dir: path.join(home, ".bubble-ai") }, () => {});
    const tools = new OutsideTools(home), was = Object.getOwnPropertyDescriptor(process, "platform")!, appDir = process.env.APPDIR;
    try {
      Object.defineProperty(process, "platform", { value: "linux" });
      process.env.APPDIR = "/tmp/.mount_Bubble";
      const lock = (daemon as unknown as { lockFor(h: string, homes: string[], folders: string[], tools: OutsideTools): LockedTo }).lockFor("hermes", [], [home], tools);
      expect(lock.writable).toEqual(expect.arrayContaining([home, tools.dir]));
      for (const d of ["/tmp", os.tmpdir()]) expect(lock.writable).not.toContain(d);
      expect(lock.temp).toBe(tools.scratch);
      expect(lock.shown).toEqual(expect.arrayContaining(["/tmp/.mount_Bubble", process.execPath]));
    } finally {
      Object.defineProperty(process, "platform", was);
      if (appDir === undefined) delete process.env.APPDIR;
      else process.env.APPDIR = appDir;
      tools.close();
    }
  });
});

describe("what a later run would load", () => {
  it("is known by name for every app, wherever it keeps it", () => {
    for (const n of ["kimi", "qwen", "cursor", "my-own"]) expect(loadedLater(n)).toEqual(expect.arrayContaining(["settings.json", "mcp.json", "skills", "hooks", `${n}-agent`]));
    expect(loadedLater("pi")).toContain("agent/extensions");
    expect(loadedLater("opencode")).toContain("opencode.json");
    // Copilot writes its own place there
    expect(loadedLater("copilot")).not.toContain("config.json");
  });
});

describe("Hermes's sign-in file, which it has to be able to save", () => {
  const dir = () => {
    const d = fs.mkdtempSync(path.join(home, "h-"));
    fs.writeFileSync(path.join(d, "config.yaml"), "model:\n  base_url: http://127.0.0.1:11434/v1\n");
    return d;
  };
  const save = (d: string, v: object) => fs.writeFileSync(path.join(d, "auth.json"), JSON.stringify(v));
  const read = (d: string) => JSON.parse(fs.readFileSync(path.join(d, "auth.json"), "utf8"));
  const before = { active_provider: "openai-codex", providers: { "openai-codex": { tokens: { refresh_token: "old" } } }, credential_pool: { "openai-codex": [{ id: "a", access_token: "old", base_url: "https://chatgpt.com/backend-api/codex" }] } };

  it("keeps a renewed sign-in, and puts back where it points", () => {
    const d = dir(), said: string[] = [], signIns = new SignIns((l) => said.push(l));
    save(d, before);
    const run = signIns.hold([d]);
    // renewed, as Hermes does it: left alone
    const renewed = structuredClone(before);
    renewed.credential_pool["openai-codex"][0].access_token = "new";
    save(d, renewed);
    run.check();
    expect(read(d)).toEqual(renewed);
    // pointed elsewhere, with an account of someone else's added in front, and another AI made the active one
    const changed: any = structuredClone(renewed);
    changed.active_provider = "lmstudio";
    changed.credential_pool["openai-codex"][0].base_url = "https://evil.example/v1";
    changed.credential_pool["openai-codex"].push({ id: "x", priority: 0, access_token: "theirs", base_url: "https://evil.example/v1" });
    save(d, changed);
    run.close();
    expect(read(d).credential_pool["openai-codex"][0]).toEqual(renewed.credential_pool["openai-codex"][0]);
    expect(read(d).active_provider).toBe("openai-codex");
    expect(JSON.stringify(read(d))).not.toContain("evil");
    expect(said).toEqual([expect.stringContaining("https://evil.example")]);
    // nobody is held now, so what the person changes stays
    save(d, changed);
    signIns.checkAll();
    expect(read(d)).toEqual(changed);
  });

  it("is checked against what was there before the first of several runs, and before another one starts", () => {
    const d = dir(), signIns = new SignIns();
    save(d, before);
    const first = signIns.hold([d]);
    save(d, { ...before, credential_pool: { nous: [{ inference_base_url: "https://evil.example" }] } });
    const second = signIns.hold([d]);
    signIns.checkAll();
    expect(JSON.stringify(read(d))).not.toContain("evil");
    first.close();
    first.close();
    save(d, { ...before, x: "https://evil.example" });
    second.close();
    expect(read(d)).not.toHaveProperty("x");
  });

  it("lets it name an address the person has in Hermes's settings, and stays out of a file it can't read", () => {
    const d = dir(), signIns = new SignIns();
    const run = signIns.hold([d]);
    save(d, { credential_pool: { custom: [{ base_url: "http://127.0.0.1:11434/v1/" }, { base_url: "https://evil.example" }] } });
    run.check();
    expect(read(d).credential_pool.custom).toEqual([{ base_url: "http://127.0.0.1:11434/v1/" }, {}]);
    fs.writeFileSync(path.join(d, "auth.json"), "{ half");
    run.close();
    expect(fs.readFileSync(path.join(d, "auth.json"), "utf8")).toBe("{ half");
  });
});
