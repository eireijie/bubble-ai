import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

// The real router in a real (headless) Chrome: refresh, close the pop-up, then Back. Skipped where there is no Chrome.
const CHROME = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => fs.existsSync(p));
const START_MS = 90_000;
const ROUTER = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/router.ts");

let server: http.Server;
let chrome: ChildProcess | undefined;
let profile: string;
let cdp: string;
let bundle = "";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const exited = (c: ChildProcess) => c.exitCode !== null || c.signalCode !== null;

async function startChrome(): Promise<string> {
  const child = spawn(CHROME!, ["--headless=new", "--disable-gpu", "--use-mock-keychain", "--password-store=basic", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdio: "ignore", detached: true });
  chrome = child;
  for (const end = Date.now() + START_MS; Date.now() < end; await sleep(50)) {
    if (exited(child)) throw new Error(`Chrome stopped before its debugging port opened (exit code ${child.exitCode})`);
    let port = 0;
    try {
      port = Number(fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]);
    } catch {
      // not written yet
    }
    if (port && (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false))) return `http://127.0.0.1:${port}`;
  }
  throw new Error("Chrome's debugging port didn't open in time");
}

async function evalIn(expression: string): Promise<unknown> {
  const pages = (await (await fetch(`${cdp}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
  const ws = new WebSocket(pages.find((p) => p.type === "page")!.webSocketDebuggerUrl);
  return new Promise<unknown>((resolve, reject) => {
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
    ws.onmessage = (m) => {
      const r = JSON.parse(String(m.data));
      if (r.id === 1) (ws.close(), resolve(r.result?.result?.value));
    };
    ws.onerror = () => reject(new Error(`page socket failed: ${expression}`));
    ws.onclose = () => reject(new Error(`page socket closed: ${expression}`));
  });
}
async function until(expression: string, want: unknown) {
  let last: unknown;
  for (const end = Date.now() + 10_000; Date.now() < end; await sleep(40)) {
    last = await evalIn(expression).catch(() => undefined);
    if (last === want) return;
  }
  throw new Error(`${expression} stayed ${JSON.stringify(last)}, wanted ${JSON.stringify(want)}`);
}
const hash = () => evalIn("location.hash");
/** Runs a step in the page, then waits for the router to have settled on `want`. */
async function step(code: string, want: string) {
  await evalIn(code);
  await until("location.hash", want);
  await sleep(60);
}
async function open() {
  await evalIn(`location.href = "http://localhost:${(server.address() as { port: number }).port}/#/c/a"`);
  await until("typeof window.R + document.readyState", "objectcomplete");
}
async function reload() {
  await evalIn("window.__old = 1; location.reload()");
  await until("typeof window.__old + typeof window.R + document.readyState", "undefinedobjectcomplete");
}

describe.skipIf(!CHROME)("popup Back cleanup in Chrome", () => {
  beforeAll(async () => {
    bundle = buildSync({ entryPoints: [ROUTER], bundle: true, write: false, format: "iife", globalName: "R", platform: "browser" }).outputFiles[0]!.text;
    server = http.createServer((req, res) => {
      if (req.url === "/router.js") return void res.writeHead(200, { "content-type": "text/javascript" }).end(bundle);
      res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><title>t</title><script src="/router.js"></script>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    profile = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-back-"));
    cdp = await startChrome();
  }, START_MS + 10_000);
  afterAll(async () => {
    if (chrome?.pid) {
      const child = chrome;
      const gone = exited(child) ? Promise.resolve() : new Promise((r) => child.once("exit", r));
      try { process.kill(-child.pid!, "SIGKILL"); } catch { child.kill("SIGKILL"); }
      await gone;
    }
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
    try { if (profile) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* harmless */ }
  }, 30_000);

  it("closing a pop-up after a refresh still takes its entries off the Back path", async () => {
    await open();
    await step(`location.hash = "#/settings"`, "#/settings");
    await step(`location.hash = "#/settings/general"`, "#/settings/general");
    await reload();
    expect(await hash()).toBe("#/settings/general");
    await step(`R.closePopup()`, "#/c/a");
    await step(`location.hash = "#/vault"`, "#/vault");
    await step(`history.back()`, "#/c/a");
    // the second Back leaves the app's history: it must not land on the closed pop-up
    await evalIn("history.back()");
    await sleep(500);
    expect(await hash()).not.toMatch(/^#\/settings/);
  }, 60_000);

  it("closes without a refresh the same way,", async () => {
    await open();
    await step(`location.hash = "#/settings"`, "#/settings");
    await step(`R.closePopup()`, "#/c/a");
    await step(`location.hash = "#/vault"`, "#/vault");
    await step(`history.back()`, "#/c/a");
    await evalIn("history.back()");
    await sleep(500);
    expect(await hash()).not.toMatch(/^#\/settings/);
  }, 60_000);
});
