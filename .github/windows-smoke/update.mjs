// The installed app updates itself: it finds a newer build, downloads it, and on "Restart to Update" quits, is
// replaced and comes back open. The releases it reads are made up here (BUBBLE_UPDATE_FEED); all the rest is its own.
//   node update.mjs <Bubble AI.exe> <installer of the newer build> <its version>
import { chromium } from "playwright-core";
import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { promisify } from "node:util";

const [exe, installer, version] = process.argv.slice(2);
const NAME = "Bubble-AI-win-x64.exe";
const PORT = 9334;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quoted = (s) => `'${s.replaceAll("'", "''")}'`;
const powershell = async (script) => (await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", script], { timeout: 60_000 })).stdout.trim();
const inApp = `Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith(${quoted(path.dirname(exe) + "\\")}, [StringComparison]::OrdinalIgnoreCase) }`;
/** The app's own windows: whose they are, and what they say. */
const windows = async () => JSON.parse((await powershell(`ConvertTo-Json -Compress @(${inApp} | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { @{ id = $_.Id; title = $_.MainWindowTitle } })`)) || "[]");
/** The version the app's file has. Windows writes four numbers: 0.1.25.0 */
const installed = async () => (await powershell(`(Get-Item -LiteralPath ${quoted(exe)} -ErrorAction SilentlyContinue).VersionInfo.ProductVersion`)).split(".").slice(0, 3).join(".");
const log = path.join(process.env.APPDATA, "Bubble AI", "logs", "updates.log");
const said = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "");
async function until(what, seconds, ask) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(1000)) {
    const got = await ask().catch(() => null);
    if (got) return got;
  }
  throw new Error(`waited ${seconds} s for ${what}`);
}

const digest = await new Promise((resolve, reject) => {
  const h = crypto.createHash("sha256");
  fs.createReadStream(installer).on("data", (d) => h.update(d)).on("end", () => resolve(`sha256:${h.digest("hex")}`)).on("error", reject);
});
const feed = http.createServer((req, res) => {
  console.log(`the app asks for ${req.url}`);
  if (req.url === `/${NAME}`) return void fs.createReadStream(installer).pipe(res);
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify([{ tag_name: `desktop-v${version}`, html_url: "https://example.test/", body: "", assets: [{ name: NAME, size: fs.statSync(installer).size, digest, browser_download_url: `http://127.0.0.1:${feed.address().port}/${NAME}` }] }]));
});
await new Promise((r) => feed.listen(0, "127.0.0.1", r));

let code = 0;
try {
  await powershell(`${inApp} | Stop-Process -Force; Start-Sleep -Seconds 2`);
  const before = await installed();
  if (before === version) throw new Error(`${version} is installed already`);
  const app = spawn(exe, [`--remote-debugging-port=${PORT}`], { stdio: "ignore", env: { ...process.env, BUBBLE_UPDATE_FEED: `http://127.0.0.1:${feed.address().port}/releases` } });
  let quit = false;
  app.once("exit", () => { quit = true; });

  // Settings > Updates, as its page asks for it
  const page = await until("the app's own page", 180, async () => {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    for (const p of browser.contexts().flatMap((c) => c.pages())) if (/^http:\/\/localhost:4747/.test(p.url()) && (await p.evaluate(() => !!window.wispDesktop?.updates))) return p;
    await browser.close();
  });
  const ready = await until("the update to be downloaded", 180, async () => {
    const now = await page.evaluate(() => window.wispDesktop.updates.check());
    console.log(JSON.stringify(now));
    return now?.state === "ready" && now;
  });
  if (ready.version !== version || ready.current !== before) throw new Error(`it's ready for something else: ${JSON.stringify(ready)}`);
  console.log(`${before} is installed, ${version} is ready: restarting to update`);
  // (the answer may never come: it quits)
  const answer = page.evaluate(() => window.wispDesktop.updates.restart()).catch(() => "gone");

  await until("the app to quit", 90, async () => quit).catch(async (err) => {
    throw new Error(`${err.message}; it said ${JSON.stringify(await Promise.race([answer, sleep(1000)]))}, ${JSON.stringify(await page.evaluate(() => window.wispDesktop.updates.status()).catch(() => null))}`);
  });
  console.log("it quit");
  // (not looking at its files while they're replaced)
  await until("the installer to finish", 300, async () => said().includes("update installer finished"));
  await until(`${version} to be installed`, 30, async () => (await installed()) === version).catch(async (err) => {
    throw new Error(`${err.message}; ${(await installed()) || "nothing"} is installed`);
  });
  console.log(`PASS: the installed app replaced itself, ${before} with ${version}`);
  const [open] = await until("the new version's window", 180, async () => { const all = await windows(); return all.length && all; });
  if (open.id === app.pid) throw new Error("that's the window from before");
  const setup = await until("its server", 120, async () => (await fetch("http://localhost:4747/api/setup")).json());
  if (setup.needsSetup !== false) throw new Error("it forgot the account made before the update");
  console.log(`PASS: it came back open ("${open.title}"), with the account from before`);
} catch (err) {
  console.log(`FAILED: ${err.message}`);
  code = 1;
}
console.log(`== updates.log\n${said().slice(-3000)}`);
await powershell(`${inApp} | Stop-Process -Force`).catch(() => {});
process.exit(code);
