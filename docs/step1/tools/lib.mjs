// Shared helpers for the screenshot tool: a tiny CDP client over Node's global WebSocket, and Chrome launching.
// No npm dependencies. Everything runs against a separate, throwaway Chrome profile.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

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

/** Launch a separate headless Chrome with its own profile; returns { port, pid, stop }. */
export async function launchChrome(tmpDir, debugPort) {
  const profile = path.join(tmpDir, "chrome");
  fs.mkdirSync(profile, { recursive: true });
  const child = spawn(CHROME, [
    "--headless=new", `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`,
    "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--hide-scrollbars",
    "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
    "--mute-audio", "about:blank",
  ], { stdio: "ignore" });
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
