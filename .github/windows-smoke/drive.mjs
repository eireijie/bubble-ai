// Drives a freshly installed Bubble AI.exe through first-run setup (Self-Host), creates the account
// with test values, then does what a person does on each setup page up to the agent's chat (no model
// key on CI, so its AI is left for later). On the page with the AI apps it installs Claude Code with
// one tap and checks that it says Windows needs an API key. Last, it checks that this computer joined
// the hub as a device, and that an agent there answers (answer.mjs). Screenshot at every step. Used by windows-smoke.yml.
//   node drive.mjs <path to Bubble AI.exe> <screenshot folder>
import { chromium } from "playwright-core";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { promisify } from "node:util";
import { agentAnswers } from "./answer.mjs";

const [exe, shots] = process.argv.slice(2);
fs.mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 9333;

const app = spawn(exe, [`--remote-debugging-port=${PORT}`], { stdio: "inherit" });
let exited = null;
app.on("exit", (code) => {
  exited = code;
  console.log(`Bubble AI.exe exited with ${code}`);
});

let browser;
for (let i = 0; i < 90 && !browser && exited === null; i++) {
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  } catch {
    await sleep(1000);
  }
}
if (!browser) throw new Error("Couldn't attach to Bubble AI.exe's window (it never opened a debugging port)");
console.log("attached to Bubble AI.exe");

const shot = async (page, name) => {
  const file = path.join(shots, `${String(++n).padStart(2, "0")}-${name.replace(/[^\w-]+/g, "_").slice(0, 60)}.png`);
  await page.screenshot({ path: file }).catch(() => {});
};
const visibleText = (page) => page.locator("body").innerText({ timeout: 3000 }).catch(() => "");

const STEPS = ['[data-q="on"][data-v="yes"]', "#pick-create", "#welcome-go", "#create-go", "#ready-go"];
const clicked = new Set();
let n = 0;
const failures = [];
const proven = [];

/** The pages the app says it has, asked past Playwright. */
const listed = () =>
  fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json()).then(
    (all) => JSON.stringify(all.map((t) => `${t.type} ${t.url}`)).slice(0, 600),
    (err) => `nothing (${err.message})`,
  );

/** What somebody at this computer sees when no page comes: every open window with its words (an error box too), and a picture of the screen. */
async function lookAround() {
  const script = `
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
$all = [System.Windows.Automation.Condition]::TrueCondition
foreach ($w in [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Children', $all)) {
  $words = @($w.FindAll('Descendants', $all) | Select-Object -First 12 | ForEach-Object { $_.Current.Name } | Where-Object { $_ }) -join ' / '
  "window: $($w.Current.Name) [$($w.Current.ClassName)] of process $($w.Current.ProcessId): $words"
}
Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '*Bubble AI*' -or $_.Name -eq 'powershell.exe' } | ForEach-Object { "process: $($_.ProcessId) from $($_.ParentProcessId) since $($_.CreationDate.ToString('HH:mm:ss')): $($_.CommandLine)" }
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$p = New-Object System.Drawing.Bitmap $b.Width, $b.Height
[System.Drawing.Graphics]::FromImage($p).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$p.Save('${path.join(path.resolve(shots), "no-window.png")}')
`;
  await promisify(execFile)("powershell.exe", ["-NoProfile", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { timeout: 60_000 }).then(
    (r) => console.log(`${r.stdout}${r.stderr}`.slice(0, 8000)),
    (err) => console.log(`couldn't look around: ${err.message.slice(0, 500)}`),
  );
}

// 1. the desktop app's own setup window, up to the hub's web app
async function hubPage() {
  const until = Date.now() + 5 * 60_000;
  let seen = false;
  let looked = false;
  let look = Date.now() + 30_000;
  while (Date.now() < until) {
    if (exited !== null) throw new Error(`Bubble AI.exe quit during setup (exit ${exited})`);
    const pages = browser.contexts().flatMap((c) => c.pages()).filter((p) => !p.url().startsWith("devtools:"));
    seen ||= pages.length > 0;
    // Playwright can attach just as the window is made and never hear of it: ask the app itself, and attach again
    if (!seen && Date.now() > look) {
      look = Date.now() + 30_000;
      console.log(`${new Date().toISOString()} no page seen yet; the app itself lists ${await listed()}`);
      if (!looked) (looked = true), await lookAround();
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`).catch(() => browser);
    }
    for (const page of pages) {
      const url = page.url();
      try {
        if (/^http:\/\/(localhost|127\.0\.0\.1):4747/.test(url)) {
          if (/Create your account|Make your Bubble AI/i.test(await visibleText(page))) return page;
          continue;
        }
        for (const sel of STEPS) {
          if (clicked.has(sel)) continue;
          const el = page.locator(sel).first();
          if (await el.isVisible().catch(() => false)) {
            await shot(page, `setup-before-${sel}`);
            console.log(`click ${sel} on ${url}`);
            await el.click({ timeout: 5000 });
            clicked.add(sel);
            await sleep(800);
            break;
          }
        }
      } catch (err) {
        console.log(`(${url}) ${err.message.split("\n")[0]}`);
      }
    }
    await sleep(1500);
  }
  await lookAround();
  // with no page listed either, it's the app that never opened its window, not this script that missed it
  throw new Error(`Timed out before the first account page. The app lists ${await listed()}`);
}

const page = await hubPage();
console.log(`PASS: first-run setup reached the account page at ${page.url()}`);
proven.push("desktop setup → the account page");

// 2. the setup pages, each with what a person does there. They're known by the id WelcomeView gives
// them, so a page with new words is fine and a new page stops the run and says so.
const AGENT = "Pip";
const setup = page.getByTestId("setup");
/** the page on show; the one before it is still there for a moment, inert, sliding out */
const at = setup.locator("[data-ob-page]:not([inert])");
const press = (name) => at.getByRole("button", { name, exact: true }).click();
const appears = (locator, ms = 60_000) => locator.first().waitFor({ state: "visible", timeout: ms }).then(() => true, () => false);

const PAGES = {
  // the account, with test values (a throwaway hub on the CI runner)
  you: async () => {
    await at.getByLabel("Your name").fill("Smoke Test");
    await at.getByLabel("Email").fill("smoke@example.test");
    const password = at.locator('input[type="password"]').first();
    await password.fill(`Smoke-${crypto.randomBytes(6).toString("hex")}`);
    await password.press("Enter");
  },
  agent: async () => {
    await at.getByLabel("Name your agent").fill(AGENT);
    await press("Continue");
  },
  // Advanced has the most pages
  start: async () => {
    await at.getByRole("radio", { name: /^Advanced/ }).click();
    await press("Continue");
  },
  where: () => press("Continue"),
  // only when this computer has joined by then
  device: () => press("Allow"),
  ai: aiPage,
  can: () => press("Continue"),
  away: () => press("Not now"),
  goals: async () => {
    await at.getByLabel(`Your answer to ${AGENT}`).fill("I run a small shop and want to answer customers sooner.");
    await press(`Send to ${AGENT}`);
  },
  // it shows the apps the agent suggests, which the hub fills in for one without an AI
  apps: async () => {
    if (await appears(at.getByRole("button", { name: "Done", exact: true }))) return press("Done");
    failures.push("the last setup page never showed the apps to connect");
    await press("Skip");
  },
};

/** Installs Claude Code from the list of AI apps, reads what it says about Windows, and leaves the AI for later. */
async function aiPage() {
  const apps = at.getByRole("list", { name: "Harnesses" });
  const app = (name) => apps.getByRole("button", { name: new RegExp(`^${name}(,|$)`) });
  for (const want of ["Claude Code", "Codex", "Hermes", "Goose"]) if (!(await appears(app(want), 10_000))) failures.push(`the AI page has no "${want}"`);
  // agents' apps go on a computer, so this one has to have been added; it may still be connecting
  await at.getByText("No computer is connected yet.").waitFor({ state: "detached", timeout: 120_000 });
  await app("Claude Code").click();
  // opening it installs it, with the app's own Node.js and npm
  const signIn = at.getByRole("radiogroup", { name: "Sign in with" });
  const again = at.getByRole("button", { name: "Try again", exact: true });
  const words = () => at.innerText({ timeout: 3000 }).then((t) => t.slice(0, 600), () => "");
  await appears(signIn.or(again), 5 * 60_000);
  await shot(page, "ai-claude-installed");
  if (await signIn.isVisible()) {
    proven.push("installed Claude Code with one tap on Windows");
    // its own sign-in runs in a terminal, which Bubble AI can't do on Windows yet
    if (await appears(at.getByText("needs a Mac or Linux device; or connect an API key instead"))) proven.push("Claude Code says that Windows needs an API key");
    else failures.push(`Claude Code doesn't say that Windows needs an API key:\n${await words()}`);
    await shot(page, "ai-claude-windows-note");
    await signIn.getByRole("radio", { name: "API key" }).click();
    if (await appears(at.getByLabel("Claude API key"), 10_000)) proven.push("Claude Code takes an API key");
    else failures.push(`Claude Code has no place for an API key:\n${await words()}`);
  } else failures.push(`installing Claude Code failed:\n${await words()}`);
  await press("Harnesses");
  if (!(await appears(app("Claude Code, installed"), 30_000))) failures.push("the AI page doesn't say that Claude Code is installed");
  await shot(page, "ai-page-after");
  await press("Set up later");
}

const done = [];
let ended = false;
const until = Date.now() + 15 * 60_000;
while (Date.now() < until) {
  if (exited !== null) throw new Error(`Bubble AI.exe quit during onboarding (exit ${exited})`);
  if (!(await setup.isVisible())) {
    // between the account and the rest there's a moment without a page
    ended = !/#\/(?:setup|welcome)\b/.test(page.url());
    if (ended) break;
    await sleep(500);
    continue;
  }
  const id = await at.getAttribute("data-ob-page", { timeout: 5000 }).catch(() => null);
  if (!id || done.at(-1) === id) {
    await sleep(500);
    continue;
  }
  // it slides in
  await sleep(1000);
  const words = await at.innerText({ timeout: 5000 }).catch(() => "");
  console.log(`\n=== page "${id}"\n${words.slice(0, 700)}`);
  await shot(page, `setup-${id}`);
  if (!PAGES[id]) {
    failures.push(`first-run setup has a page this run doesn't know: "${id}". Add what to do there to PAGES in drive.mjs`);
    break;
  }
  done.push(id);
  try {
    await PAGES[id]();
    // each step ends by going on: the next page, or the app
    await setup.locator(`[data-ob-page="${id}"]:not([inert])`).waitFor({ state: "detached", timeout: 90_000 });
    proven.push(`setup page "${id}"`);
  } catch (err) {
    await shot(page, `stuck-${id}`);
    failures.push(`stuck on the setup page "${id}": ${err.message.split("\n")[0]}\n${(await visibleText(page)).slice(0, 700)}`);
    break;
  }
}
if (ended && (await appears(page.getByPlaceholder(`Message ${AGENT}`)))) proven.push(`setup ended in ${AGENT}'s chat`);
else failures.push(`setup didn't end in ${AGENT}'s chat`);
await shot(page, "after-setup");

// 3. this computer joined its hub as a device (the app runs `bubble-ai node start` once signed in)
let joined = null;
for (let i = 0; i < 40 && !joined; i++) {
  joined = await page
    .evaluate(async () => {
      const token = localStorage.getItem("wisp.token");
      const res = await fetch("/api/nodes", { headers: { authorization: `Bearer ${token}` } });
      const nodes = res.ok ? await res.json() : [];
      return nodes.find((d) => d.online) ? nodes.map((d) => ({ name: d.name, online: d.online, os: d.os ?? d.platform })) : null;
    })
    .catch(() => null);
  if (!joined) await sleep(3000);
}
if (joined) {
  console.log(`devices: ${JSON.stringify(joined)}`);
  proven.push("this Windows computer joined its hub as a device (online)");
} else failures.push("no device came online on the hub");

// 4. an agent there answers. No AI is needed: agent.mjs stands in for one
if (joined) {
  const token = await page.evaluate(() => localStorage.getItem("wisp.token"));
  // the app's own command, as somebody at this computer would type it
  const command = path.join(os.homedir(), ".local", "bin", "bubble-ai.cmd");
  const allow = async (handle) => console.log((await promisify(execFile)("cmd.exe", ["/d", "/c", command, "node", "allow", `@${handle}`], { timeout: 60_000 })).stdout.trim());
  await agentAnswers({ url: new URL(page.url()).origin, token, config: path.join(os.homedir(), ".bubble-ai", "node.json"), allow }).then(
    (what) => proven.push(...what),
    (err) => failures.push(`no agent answered: ${err.message}`),
  );
  await shot(page, "after-answers");
}

console.log(`\nPROVEN:\n- ${proven.join("\n- ")}`);
if (failures.length) console.log(`FAILED:\n- ${failures.join("\n- ")}`);
await browser.close().catch(() => {});
app.kill();
process.exit(failures.length ? 1 : 0);
