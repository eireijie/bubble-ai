#!/usr/bin/env node
// Proves a built app gets its agents on a computer with no Node.js: starts the app's own hub and
// device the way the app does (the app binary as Node), with every Node.js and npm on this computer
// out of sight and a throwaway home folder, then installs harnesses the way onboarding does
// (POST /api/nodes/:id/install) and checks the device finds them and they start. All of it starts in a folder with a
// tsconfig.json that isn't the app's, which the app's programs mustn't go by.
//
//   node apps/desktop/scripts/no-node-smoke.mjs <unpacked app> [harness…]
//
// <unpacked app> is electron-builder's `--dir` output: dist/mac-arm64/Bubble AI.app, dist/win-unpacked
// or dist/linux-unpacked. Harnesses default to codex, claude-code and gemini.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [appArg, ...picked] = process.argv.slice(2);
if (!appArg) throw new Error("usage: no-node-smoke.mjs <unpacked app> [harness…]");
const harnesses = picked.length ? picked : ["codex", "claude-code", "gemini"];
const isWin = process.platform === "win32";
const app = path.resolve(appArg);

const contents = process.platform === "darwin" ? path.join(app, "Contents") : app;
const resources = process.platform === "darwin" ? path.join(contents, "Resources") : path.join(app, "resources");
const exe = process.platform === "darwin" ? path.join(contents, "MacOS", "Bubble AI") : path.join(app, isWin ? "Bubble AI.exe" : "bubble-ai");
const wisp = path.join(resources, "wisp");
const bundledBin = isWin ? path.join(wisp, "node") : path.join(wisp, "node", "bin");
for (const f of [exe, path.join(wisp, "bin", "bubble-ai.mjs"), path.join(bundledBin, isWin ? "node.exe" : "node")]) if (!fs.existsSync(f)) throw new Error(`the app is missing ${f}`);

const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bubble-no-node-")));
const home = path.join(work, "home");
const data = path.join(work, "data");
const dev = path.join(work, "device");
for (const d of [home, data, dev, path.join(home, "AppData", "Roaming"), path.join(home, "AppData", "Local")]) fs.mkdirSync(d, { recursive: true });

const url = (f) => JSON.stringify(new URL(`file://${isWin ? "/" : ""}${f.replace(/\\/g, "/")}`).href);
const wentBy = path.join(work, "went-by-tsconfig");
fs.writeFileSync(path.join(work, "tsconfig.json"), JSON.stringify({ compilerOptions: { paths: { "@bubble-ai/core": ["./core.mts"] } } }));
fs.writeFileSync(path.join(work, "core.mts"), `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(wentBy)}, ""); export * from ${url(path.join(wisp, "packages", "core", "src", "index.ts"))};`);

// this computer's PATH without any folder that has Node.js or npm in it
const has = (dir, names) => names.some((n) => fs.existsSync(path.join(dir, n)));
const nodeNames = isWin ? ["node.exe", "npm.cmd"] : ["node", "npm"];
const hidden = [];
const PATH = (process.env.PATH ?? process.env.Path ?? "")
  .split(path.delimiter)
  .filter(Boolean)
  .filter((dir) => (has(dir, nodeNames) ? (hidden.push(dir), false) : true))
  .join(path.delimiter);
console.log(`hiding Node.js in: ${hidden.join(", ") || "(none on PATH)"}`);

const env = {};
for (const [k, v] of Object.entries(process.env)) if (!/^(npm_|node_|nvm|volta|fnm|claude|anthropic|bubble_|wisp_|warren_|electron_|path$|home$|userprofile$|appdata$|localappdata$|tmp$|temp$|tmpdir$)/i.test(k)) env[k] = v;
Object.assign(env, {
  PATH,
  HOME: home,
  USERPROFILE: home,
  APPDATA: path.join(home, "AppData", "Roaming"),
  LOCALAPPDATA: path.join(home, "AppData", "Local"),
  TMPDIR: work,
  TEMP: work,
  TMP: work,
  ELECTRON_RUN_AS_NODE: "1",
  BUBBLE_DATA_DIR: data,
  BUBBLE_NODE_DIR: dev,
});

const port = 40000 + Math.floor(Math.random() * 20000);
const hubUrl = `http://127.0.0.1:${port}`;
const children = [];
const logs = {};
function start(name, args, extra = {}) {
  logs[name] = "";
  const child = spawn(exe, args, { cwd: work, env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const add = (d) => (logs[name] = (logs[name] + d).slice(-20000));
  child.stdout.on("data", add);
  child.stderr.on("data", add);
  child.on("exit", (code) => code !== null && code !== 0 && console.log(`${name} exited with ${code}`));
  children.push(child);
  return child;
}
function stop() {
  for (const c of children) {
    try {
      if (isWin && c.pid) execFileSync("taskkill", ["/pid", String(c.pid), "/t", "/f"], { stdio: "ignore" });
      else c.kill("SIGTERM");
    } catch {}
  }
}

async function api(method, url, body, token) {
  const r = await fetch(`${hubUrl}${url}`, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20 * 60_000),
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
  // 1. what the app's engine finds, with no Node.js on this computer: its own npm, nothing else
  const probe = path.join(work, "probe.mjs");
  fs.writeFileSync(probe, `import ${url(path.join(wisp, "bin", "bundled-node.mjs"))};\nconst { findNpmDir } = await import(${url(path.join(wisp, "apps", "node", "src", "npm.ts"))});\nprocess.stdout.write(JSON.stringify({ npm: findNpmDir() }));\n`);
  const typescript = JSON.parse(url(path.join(wisp, "bin", "typescript.mjs")));
  const found = JSON.parse(execFileSync(exe, ["--import", typescript, probe], { cwd: work, env, encoding: "utf8" }));
  console.log(`npm the device uses: ${found.npm}`);
  if (!found.npm || path.resolve(found.npm).toLowerCase() !== path.resolve(bundledBin).toLowerCase()) throw new Error(`expected the app's own npm (${bundledBin}), got ${found.npm}`);

  // 2. the app's hub and device, as the app runs them
  start("hub", [path.join(wisp, "bin", "bubble-ai-hub.mjs")], { PORT: String(port), HOST: "127.0.0.1" });
  await until("the hub", () => api("GET", "/api/setup"), 120_000);
  const code = await until("the setup code", () => fs.readFileSync(path.join(data, "setup-code"), "utf8").trim(), 30_000);
  const { token } = await api("POST", "/api/setup", { email: "smoke@example.com", name: "Smoke", password: `smoke-${Math.random().toString(36).slice(2)}-pw`, setupCode: code });
  const { node, token: nodeToken } = await api("POST", "/api/nodes", { name: "No Node.js" }, token);
  start("device", [path.join(wisp, "bin", "bubble-ai.mjs"), "node", "start", "--hub", hubUrl, "--token", nodeToken, "--name", "No Node.js", "--dir", dev]);
  await until("the device to connect", async () => (await api("GET", "/api/nodes", undefined, token)).find((n) => n.id === node.id && n.online), 120_000);
  await new Promise((r) => setTimeout(r, 3000));

  // the tools agents get, which their apps start in the folder they work in
  const initialize = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } } });
  for (const [tools, says] of [["bubble-ai-mcp.mjs", "set BUBBLE_TOKEN"], ["bubble-ai-browser.mjs", "serverInfo"]]) {
    const { stdout, stderr } = spawnSync(exe, [path.join(wisp, "bin", tools)], { cwd: work, env, input: `${initialize}\n`, encoding: "utf8", timeout: 60_000 });
    if (!`${stdout}${stderr}`.includes(says)) throw new Error(`${tools} didn't start: ${stdout}${stderr}`);
  }

  // 3. Install, as onboarding presses it
  for (const h of harnesses) {
    const t = Date.now();
    await api("POST", `/api/nodes/${node.id}/install`, { harness: h }, token);
    console.log(`installed ${h} in ${Math.round((Date.now() - t) / 1000)}s`);
  }
  await api("POST", `/api/nodes/${node.id}/refresh`, undefined, token).catch(() => {});
  let last = [];
  const seen = await until(
    "the device to list the harnesses",
    async () => {
      const n = (await api("GET", "/api/nodes", undefined, token)).find((x) => x.id === node.id);
      last = n?.harnesses ?? [];
      return harnesses.every((h) => last.some((x) => x.id === h)) ? last : null;
    },
    60_000,
  ).catch(async (err) => {
    // how long it does take, if it comes at all
    const t0 = Date.now();
    const late = await until(
      "the device to list them later",
      async () => {
        const n = (await api("GET", "/api/nodes", undefined, token)).find((x) => x.id === node.id);
        return harnesses.every((h) => (n?.harnesses ?? []).some((x) => x.id === h)) ? n.harnesses : null;
      },
      30_000,
    ).catch(() => null);
    console.error(late ? `all listed ${Math.round((Date.now() - t0) / 1000) + 60}s after the refresh` : "still not listed 90s after the refresh");
    // what the device does list, and how each one answers --version from where Bubble AI put it
    console.error(`the device lists: ${JSON.stringify(last.map((x) => [x.id, x.version]))}`);
    const prefix = path.join(dev, "harnesses");
    const binDir = isWin ? prefix : path.join(prefix, "bin");
    const runPath = [PATH, bundledBin, binDir].join(path.delimiter);
    for (const h of harnesses) {
      const bin = { "claude-code": "claude" }[h] ?? h;
      const t = Date.now();
      try {
        const out = isWin
          ? execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `${bin} --version`], { cwd: work, env: { ...env, PATH: runPath }, encoding: "utf8", timeout: 120_000 })
          : execFileSync(path.join(binDir, bin), ["--version"], { cwd: work, env: { ...env, PATH: runPath }, encoding: "utf8", timeout: 120_000 });
        console.error(`${bin} --version took ${Date.now() - t}ms: ${out.trim().split("\n")[0]}`);
      } catch (e) {
        console.error(`${bin} --version failed after ${Date.now() - t}ms: ${e.message}`);
      }
    }
    for (const h of harnesses.filter((x) => x === "gemini")) {
      const t = Date.now();
      const child = spawn(isWin ? process.env.ComSpec || "cmd.exe" : path.join(binDir, h), isWin ? ["/d", "/s", "/c", `${h} --acp`] : ["--acp"], { cwd: work, env: { ...env, PATH: runPath }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      let out = "";
      let errOut = "";
      child.stderr.on("data", (d) => (errOut = (errOut + d).slice(-3000)));
      const answered = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 120_000);
        child.stdout.on("data", (d) => {
          out += d;
          if (out.includes('"id":1')) (clearTimeout(timer), resolve(true));
        });
        child.on("exit", (code) => (clearTimeout(timer), resolve(`exited ${code}`)));
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } }) + "\n");
      });
      console.error(`${h} --acp initialize: ${answered === true ? `answered in ${Date.now() - t}ms` : `no answer (${answered || "120s"})`}; stdout: ${out.slice(0, 300)} stderr: ${errOut.slice(-800)}`);
      try {
        if (isWin && child.pid) execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
        else child.kill();
      } catch {}
    }
    // the device's own code for it, in the app's engine, exactly as the device runs it
    const probe2 = path.join(work, "probe2.mjs");
    fs.writeFileSync(
      probe2,
      `const { commandVersion, deviceAdapters } = await import(${url(path.join(wisp, "packages", "adapters", "src", "index.ts"))});
const watchdog = setTimeout(() => (console.log("probe: still hanging after 150s"), process.exit(3)), 150_000);
for (const h of ${JSON.stringify(harnesses)}) {
  const bin = { "claude-code": "claude" }[h] ?? h;
  let t = Date.now();
  const tick = setInterval(() => console.log("probe: " + h + " still waiting after " + (Date.now() - t) + "ms"), 15_000);
  console.log("probe: " + h + " commandVersion → " + JSON.stringify(await commandVersion(bin)) + " in " + (Date.now() - t) + "ms");
  t = Date.now();
  const c = await deviceAdapters({})[h].catalog();
  console.log("probe: " + h + " catalog → version " + JSON.stringify(c?.version) + ", " + (c?.models?.length ?? 0) + " models in " + (Date.now() - t) + "ms");
  clearInterval(tick);
}
clearTimeout(watchdog);
process.exit(0);
`,
    );
    try {
      const out = execFileSync(exe, ["--import", typescript, probe2], { cwd: work, env: { ...env, PATH: runPath }, encoding: "utf8", timeout: 200_000 });
      console.error(out.trim());
    } catch (e) {
      console.error(`probe failed: ${e.message}\n${e.stdout ?? ""}`);
    }
    if (isWin) console.error(`in ${prefix}: ${fs.existsSync(prefix) ? fs.readdirSync(prefix).join(", ") : "(missing)"}`);
    throw err;
  });
  for (const h of harnesses) {
    const v = seen.find((x) => x.id === h)?.version;
    console.log(`${h}: ${v ?? "(no version)"}`);
    if (!v) throw new Error(`${h} is listed but didn't report a version, so it didn't start`);
  }
  // an agent's scratch folder still there means the agent outlived Bubble AI closing it. A version shows
  // up before the device has finished closing the agent it asked for models (and, on Windows, waited for
  // taskkill and retried the folder), so a slow runner gets time; one still there after 20s is an orphan.
  const scratch = () => fs.readdirSync(work).filter((f) => f.startsWith("wisp-acp-"));
  const waited = Date.now();
  while (scratch().length && Date.now() - waited < 20_000) await new Promise((r) => setTimeout(r, 500));
  const left = scratch();
  if (left.length) {
    for (const f of left) console.error(`in ${f}: ${fs.readdirSync(path.join(work, f), { recursive: true }).slice(0, 40).join(", ") || "(empty)"}`);
    // which process is still alive with the folder in its command line or as its cwd, so the next run names the harness
    if (isWin) {
      try {
        const ps = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and ($_.CommandLine -match 'wisp-acp-|bubble-no-node-|harnesses') } | ForEach-Object { "$($_.ProcessId) parent $($_.ParentProcessId) $($_.Name): $($_.CommandLine)" }`;
        console.error(`--- processes still running ---\n${execFileSync("powershell.exe", ["-NoProfile", "-Command", ps], { encoding: "utf8", timeout: 30_000 }).trim()}`);
      } catch (e) {
        console.error(`couldn't list processes: ${e.message}`);
      }
    } else {
      try {
        console.error(`--- processes still running ---\n${execFileSync("ps", ["-eo", "pid,ppid,command"], { encoding: "utf8" }).split("\n").filter((l) => /wisp-acp-|bubble-no-node-|harnesses/.test(l)).join("\n")}`);
      } catch {}
    }
    throw new Error(`${left.length} agent scratch folder(s) left behind 20s after the device closed them, so an agent outlived being stopped: ${left.join(", ")}`);
  }
  console.log(`no agent scratch folders left behind (gone after ${((Date.now() - waited) / 1000).toFixed(1)}s)`);
  if (fs.existsSync(wentBy)) throw new Error("the app's programs went by a tsconfig.json that isn't theirs");
  const copies = fs.readdirSync(work).filter((f) => f.startsWith("tsx-"));
  if (copies.length) throw new Error(`the app's programs left compiled copies in the temp folder: ${copies.join(", ")}`);
  console.log("PASS: harnesses installed and started with no Node.js on this computer");
} catch (err) {
  failed = true;
  console.error(`FAIL: ${err.message}`);
  for (const [name, log] of Object.entries(logs)) console.error(`--- ${name} log (last lines) ---\n${log.split("\n").slice(-40).join("\n")}`);
} finally {
  stop();
  await new Promise((r) => setTimeout(r, 1500));
  try {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  } catch {}
}
process.exit(failed ? 1 : 0);
