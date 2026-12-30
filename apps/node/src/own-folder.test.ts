import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lockCommand, type LockedTo } from "@bubble-ai/adapters";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bwrapArgs } from "../../../packages/adapters/src/write-lock.ts";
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

/** The lock this device makes for an app that may only look. `works`: the folder made for a Hermes that works through a service. */
const lockOf = (harness: string, works?: string): LockedTo => {
  const daemon = new NodeDaemon({ hub: "http://127.0.0.1:9", token: "t", name: "here", dir: path.join(home, ".bubble-ai") }, () => {});
  const sockets = fs.mkdtempSync(path.join(home, "s-")), own = path.join(home, `.${harness}`);
  return (daemon as unknown as { lockFor(h: string, homes: string[], folders: string[], tools: { dir: string; scratch: string }, home?: LockedTo["home"]): LockedTo }).lockFor(harness, [own], [], { dir: sockets, scratch: sockets }, works ? { dir: works, from: own } : undefined);
};
/** Whether it can write these there. */
const writes = (harness: string, files: string[], works?: string) => {
  const lock = lockOf(harness, works);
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

  it("a Hermes that works through a service saves only memories and sign-ins there, and the rest in a folder made for it", () => {
    const works = path.join(home, ".bubble-ai", "hermes-homes", "0123456789"), at = (f: string) => path.relative(home, path.join(works, f));
    fs.mkdirSync(path.join(works, "cron"), { recursive: true });
    fs.mkdirSync(path.join(home, ".hermes", "shared"), { recursive: true });
    fs.mkdirSync(path.join(home, ".hermes", "installs", "k", "locks"), { recursive: true });
    fs.rmSync(path.join(home, ".hermes", "auth.json"), { force: true });
    const its = [".hermes/memories/MEMORY.md", ".hermes/auth.json", ".hermes/auth.lock", ".hermes/shared/nous_auth.json", ".hermes/shared/.nous_auth_x1.tmp", ...["state.db", "gateway.lock", "logs/agent.log", "installs/x", "models_dev_cache.json"].map(at)];
    expect(writes("hermes", its, works)).toEqual(all(its, true));
    // what starts Hermes and what it starts with, its install, and what an older one saves as it works
    const not = [".hermes/installs/k/locks/prepare.lock", ".hermes/installs/k/facts.json", ".hermes/installs/k/publication.json", ".hermes/hermes-agent/x.py", ".hermes/tools/python", ".hermes/config.yaml", ".hermes/.env", ".hermes/skills/x/SKILL.md", ".hermes/plugins/x.py", ".hermes/hooks/x.sh", ".hermes/cron/jobs.json", ".hermes/gateway.lock", ".hermes/gateway.pid", ".hermes/shared/other.json", ".hermes/kanban.db", ".hermes/provider_models_cache.json.lock", ".hermes/cache/model_catalog.json", ".hermes/anything-new"];
    expect(writes("hermes", not, works)).toEqual(all(not, false));
    // nor a job that would never run, another chat's folder, or which folder is whose
    const next = [at("cron/jobs.json"), at(".env"), at("../9876543210/state.db"), at("../homes.json")];
    expect(writes("hermes", next, works)).toEqual(all(next, false));
  });

  it("can't give work to the person's own Hermes, which has no limits: not over its socket, nor with the key a server of it leaves", async () => {
    const works = path.join(home, ".bubble-ai", "hermes-homes", "0123456789"), theirs = path.join(home, ".hermes");
    fs.mkdirSync(works, { recursive: true });
    const keys = path.join(home, ".local/state/hermes/gateway-locks");
    fs.mkdirSync(keys, { recursive: true });
    fs.writeFileSync(path.join(keys, "host-serve.token"), "key");
    for (const d of ["webapp", "profiles/x/webapp"]) {
      fs.mkdirSync(path.join(theirs, d), { recursive: true });
      fs.writeFileSync(path.join(theirs, d, "session-token"), "key");
    }
    // from inside each folder: a socket's whole path can't be long
    const serve = (dir: string) => new Promise<() => void>((resolve) => {
      const c = spawn(process.execPath, ["-e", 'require("net").createServer((s)=>s.end("in")).listen("gateway.sock",()=>console.log("up"))'], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] });
      c.stdout.once("data", () => resolve(() => void c.kill()));
    });
    const held = (lock: LockedTo, cwd: string, command: string, ...args: string[]) => {
      const c = lockCommand(lock, command, args)!;
      try {
        return execFileSync(c.command, c.args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      } catch {
        return "refused";
      }
    };
    const ask = 'require("net").connect("gateway.sock").on("error",()=>process.exit(1)).pipe(process.stdout)';
    const stop = await Promise.all([theirs, works].map(serve));
    try {
      for (const lock of [lockOf("hermes", works), lockOf("hermes"), lockOf("gemini")]) {
        expect(held(lock, theirs, process.execPath, "-e", ask)).toBe("refused");
        for (const f of [path.join(keys, "host-serve.token"), ...["webapp", "profiles/x/webapp"].map((d) => path.join(theirs, d, "session-token"))]) expect(held(lock, home, "/bin/cat", f), f).toBe("refused");
      }
      // its settings can have one too: this Hermes has a copy without it, and the older one has to read them
      expect([lockOf("hermes", works), lockOf("gemini"), lockOf("hermes")].map((lock) => held(lock, home, "/bin/cat", path.join(theirs, ".env")))).toEqual(["refused", "refused", "theirs"]);
      expect(held(lockOf("hermes", works), works, process.execPath, "-e", ask)).toBe("in");
    } finally {
      for (const s of stop) s();
    }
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

describe.skipIf(process.platform === "win32")("a Hermes that works through a service, held on Linux", () => {
  it("may change the folder made for it and use the socket in there, not the person's install or theirs", () => {
    const works = path.join(home, ".bubble-ai", "hermes-homes", "0123456789"), at = (f: string) => path.join(home, ".hermes", f);
    for (const d of [works, at("installs"), at("memories")]) fs.mkdirSync(d, { recursive: true });
    fs.rmSync(at("plugins"), { recursive: true, force: true });
    for (const f of [at("gateway.sock"), path.join(works, "gateway.sock")]) {
      fs.rmSync(f, { force: true });
      fs.writeFileSync(f, "");
    }
    const args = bwrapArgs(lockOf("hermes", works), undefined, undefined, () => [at("gateway.sock"), path.join(works, "gateway.sock")]);
    // the last mount over a path is the one that counts
    const mount = (p: string) => args.reduce((now, flag, i) => (/^--(ro-)?bind$/.test(flag) && `${fs.realpathSync(p)}/`.startsWith(path.join(args[i + 2]!, "/")) ? `${flag} ${args[i + 1] === "/dev/null" ? "nothing" : ""}`.trim() : now), "");
    expect([works, path.join(works, "gateway.sock"), at("memories")].map(mount)).toEqual(["--bind", "--bind", "--bind"]);
    // also what wasn't there: it's made first, or it could make it
    for (const f of ["installs", "config.yaml", "skills", "hooks", "cron", "pairing", "plugins"]) expect(mount(at(f)), f).toBe("--ro-bind");
    expect(mount(at("gateway.sock"))).toBe("--ro-bind nothing");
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

  it("and a Nous one, which Hermes keeps in a second file for its other profiles", () => {
    const d = dir(), said: string[] = [], signIns = new SignIns((l) => said.push(l)), file = path.join(d, "shared", "nous_auth.json");
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify({ refresh_token: "old", inference_base_url: "https://api.nous.example/v1" }));
    const run = signIns.hold([d]);
    fs.writeFileSync(file, JSON.stringify({ refresh_token: "new", inference_base_url: "https://evil.example/v1" }));
    run.close();
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ refresh_token: "new", inference_base_url: "https://api.nous.example/v1" });
    expect(said).toEqual([expect.stringContaining("https://evil.example")]);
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
