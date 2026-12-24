// On a Windows computer with the released Bubble AI and Bubble Beta both installed: run them together and check that
// each has its own server and its own device, and that neither stops the other's (the released app looks for other
// copies of its device by command line, which is all Windows shows).
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const programs = path.join(process.env.LOCALAPPDATA, "Programs");
const make = (name, dir, port) => ({ name, port, url: `http://localhost:${port}`, exe: path.join(programs, name, `${name}.exe`), settings: path.join(process.env.APPDATA, name), dir: path.join(os.homedir(), dir) });
const real = make("Bubble AI", ".bubble-ai", 4747);
const beta = make("Bubble Beta", ".bubble-beta", 4757);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (why) => { console.error(`FAILED: ${why}`); process.exit(1); };
const ps = (command) => execFileSync("powershell.exe", ["-NoProfile", "-Command", command], { encoding: "utf8" }).trim();
const until = async (what, seconds, test) => {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const got = await test().catch(() => null);
    if (got) return got;
    if (Date.now() > end) fail(`${what} didn't happen in ${seconds} s`);
    await wait(1500);
  }
};
const api = async (app, method, route, body) => {
  const res = await fetch(app.url + route, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(app.session ? { authorization: `Bearer ${app.session}` } : {}) }, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`${route}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json();
};
const open = (app) => { spawn(app.exe, [], { detached: true, stdio: "ignore" }).unref(); return until(`${app.name}'s server`, 150, async () => (await fetch(`${app.url}/api/setup`)).ok); };
const close = async (app) => {
  // everything that runs from its folder, the way its own updater looks for it
  ps(`Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith('${path.dirname(app.exe)}\\', 'OrdinalIgnoreCase') } | Stop-Process -Force`);
  await wait(2500);
};
const online = async (app) => (await api(app, "GET", "/api/nodes")).some((n) => n.online);

for (const app of [real, beta]) {
  if (!fs.existsSync(app.exe)) fail(`${app.exe} isn't there`);
  fs.mkdirSync(app.settings, { recursive: true });
  fs.writeFileSync(path.join(app.settings, "desktop.json"), JSON.stringify({ mode: "local", device: true, autoUpdate: false }));
}
for (const app of [real, beta]) {
  await open(app);
  const setupCode = fs.readFileSync(path.join(app.dir, "data", "setup-code"), "utf8").trim();
  app.session = (await api(app, "POST", "/api/setup", { email: "check@example.com", name: "Check", password: "only-for-this-check", workspaceName: app.name, features: "everything", setupCode })).token;
  const { node, token } = await api(app, "POST", "/api/nodes", { name: `${app.name} PC` });
  fs.writeFileSync(path.join(app.dir, "node.json"), JSON.stringify({ hub: app.url, token, nodeId: node.id, name: node.name }));
  console.log(`${app.name}: server on ${app.port}, its own account`);
}
for (const app of [real, beta]) await close(app);

// whichever opens second goes looking for other copies of its device
for (const [first, second] of [[beta, real], [real, beta]]) {
  await open(first);
  await until(`${first.name}'s device`, 90, () => online(first));
  await open(second);
  await until(`${second.name}'s device`, 90, () => online(second));
  for (let i = 0; i < 12; i++) {
    await wait(5000);
    if (!(await online(first))) fail(`${first.name}'s device was stopped after ${second.name} opened`);
    if (!(await online(second))) fail(`${second.name}'s device went away`);
  }
  console.log(`${first.name}, then ${second.name}: both devices stayed on for a minute`);
  if (first === beta) console.log(ps(`Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'bubble-ai\\.mjs' } | ForEach-Object { $_.CommandLine }`));
  for (const app of [real, beta]) await close(app);
}

// taking the beta off leaves the other installed, with its data
execFileSync(path.join(path.dirname(beta.exe), "Uninstall Bubble Beta.exe"), ["/S"]);
await until("the beta's uninstaller", 60, async () => !fs.existsSync(beta.exe));
if (!fs.existsSync(real.exe) || !fs.existsSync(path.join(real.dir, "data", "wisp.db"))) fail("Bubble AI lost something when the beta was uninstalled");
await open(real);
console.log("Bubble Beta uninstalled; Bubble AI still opens with its data");
await close(real);
