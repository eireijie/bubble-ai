#!/usr/bin/env node
// Proves a built Mac or Linux app keeps its notes on a computer with no working Git: starts the app's
// own hub the way the app does (the app binary as Node) with a short PATH, a throwaway home and data
// folder, and no git it could use. On a Mac that's Apple's stand-in /usr/bin/git with no command line
// tools behind it (DEVELOPER_DIR points at an empty folder, as xcode-select sees a Mac without them);
// on Linux no folder on PATH may have git (hide it first, e.g. `sudo mv /usr/bin/git /usr/bin/git.hidden`).
// Then it writes a note, reads back who saved it from git history, and clones over HTTPS with the
// app's Git (what the Hermes installer does).
//
//   node apps/desktop/scripts/no-git-smoke.mjs <unpacked app>
//
// <unpacked app> is electron-builder's `--dir` output: dist/mac-arm64/Bubble AI.app or dist/linux-unpacked.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [appArg] = process.argv.slice(2);
if (!appArg) throw new Error("usage: no-git-smoke.mjs <unpacked app>");
const mac = process.platform === "darwin";
if (!mac && process.platform !== "linux") throw new Error("this smoke is for the Mac and Linux apps");
const app = path.resolve(appArg);
const resources = mac ? path.join(app, "Contents", "Resources") : path.join(app, "resources");
const exe = mac ? path.join(app, "Contents", "MacOS", "Bubble AI") : path.join(app, "bubble-ai");
const wisp = path.join(resources, "wisp");
const bundledGit = path.join(wisp, "git", "bin", "git");
for (const f of [exe, path.join(wisp, "bin", "bubble-ai-hub.mjs"), bundledGit]) if (!fs.existsSync(f)) throw new Error(`the app is missing ${f}`);

const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bubble-no-git-")));
const home = path.join(work, "home");
const data = path.join(work, "data");
const noTools = path.join(work, "no-developer-tools");
for (const d of [home, data, noTools]) fs.mkdirSync(d, { recursive: true });

const PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const env = {};
for (const [k, v] of Object.entries(process.env)) if (!/^(npm_|node_|git_|claude|anthropic|bubble_|wisp_|warren_|electron_|developer_dir$|path$|home$|tmpdir$)/i.test(k)) env[k] = v;
Object.assign(env, { PATH, HOME: home, TMPDIR: work, ELECTRON_RUN_AS_NODE: "1", BUBBLE_DATA_DIR: data, ...(mac ? { DEVELOPER_DIR: noTools } : {}) });

// no git on this PATH could keep notes: on a Mac only the stand-in, with no tools behind it
const gits = PATH.split(":").filter((d) => fs.existsSync(path.join(d, "git")));
if (mac) {
  if (gits.join() !== "/usr/bin") throw new Error(`expected only Apple's stand-in on PATH, found git in ${gits.join(", ")}`);
  const dev = execFileSync("/usr/bin/xcode-select", ["-p"], { env, encoding: "utf8" }).trim();
  if (fs.existsSync(path.join(dev, "usr", "bin", "git"))) throw new Error(`xcode-select still finds developer tools at ${dev}`);
  console.log(`only git on PATH: /usr/bin/git, Apple's stand-in, with no developer tools (xcode-select -p → ${dev})`);
} else {
  if (gits.length) throw new Error(`git is on PATH in ${gits.join(", ")}; hide it first`);
  console.log("no git on PATH");
}

const port = 40000 + Math.floor(Math.random() * 20000);
const hubUrl = `http://127.0.0.1:${port}`;
let hub;
let hubLog = "";

async function api(method, url, body, token) {
  const r = await fetch(`${hubUrl}${url}`, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
async function until(what, fn, ms) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

let failed = false;
try {
  // 1. which git the app's own Bubble AI runs, with this PATH
  const probe = path.join(work, "probe.mjs");
  fs.writeFileSync(probe, `await import(${JSON.stringify(new URL(`file://${path.join(wisp, "bin", "bundled-git.mjs")}`).href)});\nconst fs = await import("node:fs");\nconst path = await import("node:path");\nconst d = process.env.PATH.split(path.delimiter).find((d) => fs.existsSync(path.join(d, "git")));\nprocess.stdout.write(path.join(d, "git"));\n`);
  const used = execFileSync(exe, [probe], { cwd: work, env, encoding: "utf8" });
  console.log(`git the hub runs: ${used}`);
  if (used !== bundledGit) throw new Error(`expected the app's own Git (${bundledGit}), got ${used}`);
  console.log(execFileSync(bundledGit, ["--version"], { cwd: work, env, encoding: "utf8" }).trim());

  // 2. the app's hub, as the app runs it
  hub = spawn(exe, [path.join(wisp, "bin", "bubble-ai-hub.mjs")], { cwd: work, env: { ...env, PORT: String(port), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"] });
  const add = (d) => (hubLog = (hubLog + d).slice(-20000));
  hub.stdout.on("data", add);
  hub.stderr.on("data", add);
  await until("the hub", () => api("GET", "/api/setup"), 120_000);
  const code = await until("the setup code", () => fs.readFileSync(path.join(data, "setup-code"), "utf8").trim(), 30_000);
  const { token } = await api("POST", "/api/setup", { email: "smoke@example.com", name: "Smoke", password: `smoke-${Math.random().toString(36).slice(2)}-pw`, setupCode: code });
  console.log("hub started");

  // 3. a note, kept in git
  const note = "shared/no-git-smoke.md";
  await api("PUT", "/api/vault/note", { path: note, content: "# No Git\n\nKept by the app's own Git.\n", message: "No-Git smoke" }, token);
  const read = await api("GET", `/api/vault/note?path=${encodeURIComponent(note)}`, undefined, token);
  if (!read.content?.includes("Kept by the app's own Git")) throw new Error(`the note didn't come back: ${JSON.stringify(read).slice(0, 300)}`);
  if (!read.editedBy) throw new Error("the note has no history: git log found no commit for it");
  const vault = path.join(data, "vault");
  const log = execFileSync(bundledGit, ["-C", vault, "log", "--format=%an: %s"], { env, encoding: "utf8" }).trim();
  console.log(`note saved, edited by ${read.editedBy} at ${read.editedAt}; vault history:\n  ${log.split("\n").join("\n  ")}`);
  if (!log.includes("No-Git smoke")) throw new Error("the note's commit isn't in the vault's history");

  // 4. what the Hermes installer's repository stage needs: a clone over HTTPS
  const t = Date.now();
  execFileSync(bundledGit, ["clone", "-q", "--depth", "1", "https://github.com/octocat/Hello-World.git", path.join(work, "clone")], { cwd: work, env: { ...env, GIT_TERMINAL_PROMPT: "0" }, stdio: "inherit", timeout: 120_000 });
  if (!fs.existsSync(path.join(work, "clone", "README"))) throw new Error("the HTTPS clone has no files");
  console.log(`cloned over HTTPS in ${Date.now() - t}ms`);
  console.log("PASS: the hub keeps notes with no working Git on this computer");
} catch (err) {
  failed = true;
  console.error(`FAIL: ${err.message}`);
  console.error(`--- hub log ---\n${hubLog}`);
} finally {
  hub?.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 1500));
  fs.rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
