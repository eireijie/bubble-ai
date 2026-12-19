// Shared helpers for the screenshot tool: a tiny CDP client over Node's global WebSocket, and Chrome launching.
// No npm dependencies. Everything runs against a separate, throwaway Chrome profile.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const CHROME = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export async function api(base, method, route, { token, body, headers } = {}) {
  const res = await fetch(base + route, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`${method} ${route} -> ${res.status} ${typeof data === "string" ? data : JSON.stringify(data)}`);
  return data;
}

// ---- environment isolation -------------------------------------------------------------------------------
// Every child this tool starts (build, seed, shoot, Chrome) gets only these variables; HOME and TMPDIR live inside
// the run's temp dir. Nothing else from the invoking shell (tokens, BUBBLE_*, cloud keys, SSH agent...) is passed on.
// __CF_USER_TEXT_ENCODING is added by macOS itself to every process (a user-id/encoding hint, not from the shell).
export const ENV_ALLOW = ["PATH", "HOME", "TMPDIR", "LANG", "npm_config_cache", "__CF_USER_TEXT_ENCODING"];

/** The explicit environment for a child: PATH (to find node/chrome) plus a disposable HOME and TMPDIR under tmpDir. */
export function childEnv(tmpDir) {
  return { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: path.join(tmpDir, "home"), TMPDIR: path.join(tmpDir, "tmp"), LANG: "en_US.UTF-8" };
}

/** Problems with an environment, as a list of VARIABLE NAMES and short reasons only (never values). */
export function envProblems(env, tmpDir) {
  const bad = [];
  const real = fs.existsSync(tmpDir) ? fs.realpathSync(tmpDir) : path.resolve(tmpDir);
  const inside = (p) => { if (!p) return false; const r = path.resolve(p); return r === path.resolve(tmpDir) || r.startsWith(path.resolve(tmpDir) + path.sep) || r === real || r.startsWith(real + path.sep); };
  for (const k of Object.keys(env)) if (!ENV_ALLOW.includes(k)) bad.push(`${k} (not on the allowlist)`);
  for (const k of ["HOME", "TMPDIR"]) if (!inside(env[k])) bad.push(`${k} (missing or not inside the temp dir)`);
  if (env.npm_config_cache && !inside(env.npm_config_cache)) bad.push("npm_config_cache (not inside the temp dir)");
  return bad;
}

/** Throws (naming variables only) unless `env` is the isolated shape. */
export function assertIsolatedEnv(env, tmpDir, what) {
  const bad = envProblems(env, tmpDir);
  if (bad.length) throw new Error(`environment self-check failed for ${what}: ${bad.join(", ")}`);
}

/** Launch a separate headless Chrome with its own profile and its own environment; returns { port, pid, stop }. */
export async function launchChrome(tmpDir, debugPort) {
  const profile = path.join(tmpDir, "chrome");
  const env = childEnv(tmpDir);
  assertIsolatedEnv(env, tmpDir, "Chrome");
  fs.mkdirSync(profile, { recursive: true }); fs.mkdirSync(env.HOME, { recursive: true }); fs.mkdirSync(env.TMPDIR, { recursive: true });
  const child = spawn(CHROME, [
    "--headless=new", `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`,
    ...(process.platform === "darwin" ? ["--use-mock-keychain", "--password-store=basic"] : ["--password-store=basic"]),
    "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--hide-scrollbars",
    "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
    "--mute-audio", "about:blank",
  ], { stdio: "ignore", env });
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`http://127.0.0.1:${debugPort}/json/version`); if (r.ok) break; } catch {}
    await sleep(200);
  }
  return { port: debugPort, pid: child.pid, stop: () => { try { child.kill("SIGTERM"); } catch {} } };
}

export class CDP {
  static async open(port, targetId) {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find((t) => t.type === "page" && (!targetId || t.id === targetId));
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("cdp connect failed")); });
    return new CDP(ws);
  }
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = [];
    this.consoleErrors = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id);
        m.error ? rej(new Error(`${m.error.message}`)) : res(m.result);
      } else if (m.method) {
        for (const h of this.handlers) h(m);
      }
    };
    this.handlers.push((m) => {
      if (m.method === "Runtime.exceptionThrown") this.consoleErrors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    });
  }
  send(method, params = {}, timeoutMs = 30000) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.pending.delete(id); rej(new Error(`CDP timeout: ${method}`)); }, timeoutMs);
      this.pending.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(fn) { this.handlers.push(fn); }
  /** Evaluate an expression in the page; returns its (JSON) value. */
  async eval(expression, timeoutMs = 20000) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
    if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

// `node lib.mjs --env-check <tmpDir>`: run under `env -i` by capture.sh before each stage; prints variable NAMES only.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)) && process.argv[2] === "--env-check") {
  const tmp = process.argv[3];
  const names = Object.keys(process.env).sort();
  const bad = envProblems(process.env, tmp);
  if (bad.length) { console.error(`[env-check] FAILED: ${bad.join(", ")}`); process.exit(1); }
  const chrome = childEnv(tmp);
  const badChrome = envProblems(chrome, tmp);
  if (badChrome.length) { console.error(`[env-check] FAILED for the Chrome environment: ${badChrome.join(", ")}`); process.exit(1); }
  console.log(`[env-check] ok: this process has ${names.join(" ")}; Chrome would get ${Object.keys(chrome).sort().join(" ")}`);
}
