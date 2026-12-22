#!/usr/bin/env node
// Proves the Mac app's hands on this Mac: a throwaway app opens outside the visible screen, and
// bubble-hands reads, fills, presses, ticks, scrolls and uses a menu in it, while this watches that
// the app in front stays in front and the pointer is never moved to it. Needs Accessibility for
// whatever runs this (the terminal). Takes about 20 seconds.
//
//   node apps/desktop/scripts/hands-check.mjs [--bin path]
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const native = fileURLToPath(new URL("../native/hands", import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hands-check-"));
const swift = (src, out) => execFileSync("xcrun", ["swiftc", "-O", "-swift-version", "5", path.join(native, src), "-o", out], { stdio: ["ignore", "ignore", "inherit"] });
const at = process.argv.indexOf("--bin");
const bin = at > 0 ? process.argv[at + 1] : path.join(dir, "bubble-hands");
const BUNDLE = "test.bubble.hands-check";
const contents = path.join(dir, "Check.app/Contents");
fs.mkdirSync(path.join(contents, "MacOS"), { recursive: true });
fs.writeFileSync(path.join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${BUNDLE}</string><key>CFBundleExecutable</key><string>Check</string><key>CFBundleName</key><string>Bubble check</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>`);
swift("check-app.swift", path.join(contents, "MacOS/Check"));
if (at < 0) swift("main.swift", bin);

const log = path.join(dir, "log.txt");
const read = () => { try { return fs.readFileSync(log, "utf8").trim().split("\n"); } catch { return []; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hands = spawn(bin, [], { stdio: ["pipe", "pipe", "inherit"] });
let id = 0, buffer = "";
const waiting = new Map();
hands.stdout.setEncoding("utf8").on("data", (d) => {
  buffer += d;
  for (let i; (i = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(i + 1)) { const m = JSON.parse(buffer.slice(0, i)); waiting.get(m.id)?.(m); }
});
const ask = (op, more = {}) => new Promise((resolve) => { waiting.set(++id, resolve); hands.stdin.write(`${JSON.stringify({ id, op, app: BUNDLE, allowed: [BUNDLE], ...more })}\n`); });
let failed = 0;
const check = (what, ok, extra) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || extra === undefined ? "" : `: ${JSON.stringify(extra).slice(0, 300)}`}`); if (!ok) failed++; };
const front = async () => (await ask("apps")).apps.find((a) => a.front)?.app;

try {
  const status = await ask("status");
  if (!status.accessibility) throw new Error("Turn on Accessibility for this terminal in System Settings, Privacy & Security, then run it again.");
  execFileSync("open", ["-g", "-n", path.join(dir, "Check.app"), "--args", log]);
  for (let i = 0; i < 60 && !read().includes("ready"); i++) await sleep(100);
  const before = await front();
  let seen;
  const look = async () => (seen = await ask("look", { picture: false }));
  const find = (name, role) => seen.elements?.find((e) => e.name === name && (!role || e.role === role));
  for (let i = 0; i < 20; i++) { await look(); if (find("Place order")) break; await sleep(200); }
  const started = Date.now(); await look(); const lookMs = Date.now() - started;
  check(`reads the window (${seen.elements?.length} things, ${lookMs} ms)`, seen.ok && !!find("Add row", "button") && !!find("Supplier", "text box") && !!find("Place order", "button"), seen);
  const on = (name, role) => ({ look: seen.look, n: find(name, role)?.n });

  check("fills a text box", (await ask("fill", { ...on("Supplier"), text: "Hollis Mill" })).value === "Hollis Mill");
  check("presses a button", (await ask("press", on("Add row"))).ok);
  await sleep(150); check("  and the app saw both", read().includes("add Hollis Mill"), read());
  check("ticks a box", (await ask("press", on("Repeat weekly"))).ok); await sleep(100); check("  and it's on", read().includes("weekly true"), read());
  const web = await ask("fill", { ...on("Bags"), text: "6" });
  await sleep(150); check("types in a web page, and the page notices", web.value === "6" && read().includes("bags 6"), { web, log: read() });
  check("presses a web button", (await ask("press", on("Place order"))).ok); await sleep(150); check("  as a real click", read().includes("order true"), read());
  check("uses a menu", (await ask("menu", { path: ["File", "Export as PDF..."] })).ok); await sleep(100); check("  and it ran", read().includes("menu Export as PDF…"), read());
  const wrong = await ask("menu", { path: ["File", "Print"] }); check("names what's there when a command isn't", !wrong.ok && /Export as PDF/.test(wrong.error), wrong);

  check("shows only the rows in view of a long list", seen.elements.some((e) => /Item 1$/.test(e.name)) && !seen.elements.some((e) => /Item 199/.test(e.name)));
  const row = seen.elements.find((e) => /Item 3$/.test(e.name));
  const s = await ask("scroll", { look: seen.look, n: row?.n, direction: "down", pages: 3 }); await look();
  check("scrolls", s.ok && !seen.elements.some((e) => /Item 1$/.test(e.name)) && seen.elements.some((e) => /Item 1\d$|Item 2\d$/.test(e.name)), { s, some: seen.elements.filter((e) => /Item/.test(e.name)).slice(0, 4) });

  check("never reads a password", !JSON.stringify(seen).includes("hunter2") && !JSON.stringify(seen).includes("4242"));
  const pw = find("Password"), card = find("Card code");
  check("  says it's one", pw?.role === "password box" && card?.role === "password box", { pw, card });
  check("  and won't fill one", (await ask("fill", { look: seen.look, n: pw.n, text: "x" })).code === "secret" && (await ask("type", { look: seen.look, n: card.n, text: "x" })).code === "secret");
  check("says what's greyed out", find("Not yet")?.off === true && (await ask("press", on("Not yet"))).code === "refused");
  check("won't act on an old look", (await ask("press", { look: seen.look - 1, n: 1 })).code === "stale");
  check("won't touch an app nobody allowed", (await ask("look", { allowed: [] })).code === "not-allowed");
  check("won't touch System Settings even when allowed", (await ask("look", { app: "com.apple.systempreferences", allowed: ["com.apple.systempreferences"] })).code === "blocked");
  check("won't touch Bubble AI itself", (await ask("look", { app: "ai.bubbleai.desktop", allowed: ["ai.bubbleai.desktop"] })).code === "blocked");
  check("types Enter and keys without the keyboard", (await ask("key", { keys: "Enter" })).ok && !(await ask("key", { keys: "banana" })).ok);
  check("stayed behind the whole time", !read().includes("CAME TO THE FRONT"), read());
  console.log(`     in front before: ${before}, after: ${await front()}`);
} finally {
  hands.stdin.end();
  const pid = Number(read().find((l) => l.startsWith("pid "))?.slice(4));
  try { if (pid) process.kill(pid); } catch {}
  await sleep(300);
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : "All good.");
process.exit(failed ? 1 : 0);
