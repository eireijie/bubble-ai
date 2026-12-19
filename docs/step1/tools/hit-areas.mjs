// Measures real phone hit rectangles (390x844) of the shared-computer and grant controls in a throwaway Chrome.
// Usage (after seeding a throwaway hub with seed.mjs, from an env -i shell with a temp HOME):
//   node docs/step1/tools/hit-areas.mjs <tmpDir> <hubBase> <seed ctx.json>
import { CDP, launchChrome, sleep } from "./lib.mjs";
import fs from "node:fs";
const [, , tmp, base, ctxPath] = process.argv;
const ctx = JSON.parse(fs.readFileSync(ctxPath, "utf8"));
const chrome = await launchChrome(tmp, 9441);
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
console.log(JSON.stringify(out, null, 1));
chrome.stop();
process.exit(0);
