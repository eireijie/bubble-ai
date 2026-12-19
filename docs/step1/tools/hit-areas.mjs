// Measures real phone hit rectangles (390x844) of the shared-computer and grant controls, and the role picker's
// options, in a throwaway Chrome. capture.sh runs it after shoot.mjs, under the same isolated environment:
//   node docs/step1/tools/hit-areas.mjs --ctx <ctx.json>
// It adds its results to <outDir>/<label>/HIT-AREAS.json (shoot.mjs writes the per-shot measurements there first).
import { CDP, assertIsolatedEnv, launchChrome, sleep } from "./lib.mjs";
import fs from "node:fs";
import path from "node:path";
const full = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf("--ctx") + 1], "utf8"));
assertIsolatedEnv(process.env, full.tmpDir, "hit-areas.mjs");
const ctx = full.B;
const base = ctx.base;
const chrome = await launchChrome(full.tmpDir, full.chromeDebugPort);
fs.writeFileSync(path.join(full.tmpDir, "chrome.pid"), String(chrome.pid));
const c = await CDP.open(chrome.port);
await c.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await c.send("Emulation.setTouchEmulationEnabled", { enabled: true });
const ev = async (expr) => (await c.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })).result.value;
await c.send("Page.navigate", { url: base + "/" });
await sleep(1500);
await ev(`localStorage.setItem("wisp.token", ${JSON.stringify(ctx.token)}); localStorage.setItem("wisp.onboarding.dismissed", "1"); true`);
const go = async (hash) => { await c.send("Page.navigate", { url: base + "/" + hash }); await sleep(800); await c.send("Page.reload", {}); await sleep(3500) };
const rect = (sel) => ev(`(() => [...document.querySelectorAll(${JSON.stringify(sel)})].map(e => { const r = e.getBoundingClientRect(); return { label: e.getAttribute("aria-label") || e.textContent.trim().slice(0,30), w: Math.round(r.width), h: Math.round(r.height) }; }))()`);
await go("#/computers");
const out = { computers: { newBtn: await rect('[aria-label="New shared computer"]'), more: await rect('[aria-label^="More for "]') } };
await ev(`document.querySelector('[aria-label="New shared computer"]')?.click(); true`);
await sleep(800);
out.computers.deviceSelect = await rect('select[aria-label="Device"]');
out.computers.deviceOptions = await ev(`[...document.querySelectorAll('select[aria-label="Device"] option')].map(o => ({ text: o.textContent, disabled: o.disabled }))`);
await go(`#/agents/${ctx.agents.scout}/access`);
out.grants = { access: await rect('select[aria-label^="What Scout can do"]'), remove: await rect('[aria-label^="Remove Scout from"]') };
// the role picker on a member's own device, as the workspace owner: which options are offered, and why not
if (ctx.nodes.memberDevice) {
  await go(`#/computers/d/${ctx.nodes.memberDevice}`);
  await ev(`[...document.querySelectorAll("button, a")].find((e) => e.textContent.trim().startsWith("Role"))?.click(); true`);
  await sleep(1200);
  out.rolePicker = await ev(`[...document.querySelectorAll("select")].filter((s) => [...s.options].some((o) => /Server/.test(o.textContent))).flatMap((s) => [...s.options].map((o) => ({ text: o.textContent, disabled: o.disabled, title: o.title || null })))`);
}
const file = path.join(full.outDir, full.label, "HIT-AREAS.json");
const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { ref: (full.refFull ?? full.ref).slice(0, 8), viewport: "390x844 phone" };
fs.writeFileSync(file, JSON.stringify({ ...prev, ...out }, null, 1) + "\n");
console.log(`hit areas written to ${path.relative(full.outDir, file)}`);
chrome.stop();
process.exit(0);
