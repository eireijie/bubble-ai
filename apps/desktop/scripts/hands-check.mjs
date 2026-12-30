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
import { sources } from "./build-hands.mjs";

const native = fileURLToPath(new URL("../native/hands", import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hands-check-"));
const swift = (files, out) => execFileSync("xcrun", ["swiftc", "-O", "-swift-version", "5", ...files, "-o", out], { stdio: ["ignore", "ignore", "inherit"] });
const at = process.argv.indexOf("--bin");
const bin = at > 0 ? process.argv[at + 1] : path.join(dir, "bubble-hands");
const BUNDLE = "test.bubble.hands-check";
const contents = path.join(dir, "Check.app/Contents");
fs.mkdirSync(path.join(contents, "MacOS"), { recursive: true });
fs.writeFileSync(path.join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${BUNDLE}</string><key>CFBundleExecutable</key><string>Check</string><key>CFBundleName</key><string>Bubble check</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>`);
swift([path.join(native, "check-app.swift")], path.join(contents, "MacOS/Check"));
if (at < 0) swift(sources("hands"), bin);

const log = path.join(dir, "log.txt");
const read = () => { try { return fs.readFileSync(log, "utf8").trim().split("\n"); } catch { return []; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hands = spawn(bin, [], { stdio: ["pipe", "pipe", "inherit"] });
let id = 0, buffer = "", all = "";
const waiting = new Map();
hands.stdout.setEncoding("utf8").on("data", (d) => {
  buffer += d; all += d;
  for (let i; (i = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(i + 1)) { const m = JSON.parse(buffer.slice(0, i)); waiting.get(m.id)?.(m); }
});
const ask = (op, more = {}) => new Promise((resolve) => { waiting.set(++id, resolve); hands.stdin.write(`${JSON.stringify({ id, op, app: BUNDLE, allowed: [BUNDLE], ...more })}\n`); });
let failed = 0;
const check = (what, ok, extra) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || extra === undefined ? "" : `: ${JSON.stringify(extra).slice(0, 300)}`}`); if (!ok) failed++; };

try {
  const status = await ask("status");
  if (!status.accessibility) throw new Error("Turn on Accessibility for this terminal in System Settings, Privacy & Security, then run it again.");
  execFileSync("open", ["-g", "-n", path.join(dir, "Check.app"), "--args", log]);
  for (let i = 0; i < 60 && !read().includes("ready"); i++) await sleep(100);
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
  check("  and whether it's filled in, no more", card?.filled === true && !("value" in pw) && !("value" in card), { pw, card });
  check("  and won't fill one", (await ask("fill", { look: seen.look, n: pw.n, text: "x" })).code === "secret" && (await ask("type", { look: seen.look, n: card.n, text: "x" })).code === "secret");
  // not password boxes, and private all the same: by their name, by the name the page's maker gave them, or by a card's number in them
  const code = find("Verification code"), cardNumber = find("Card number"), reference = find("Reference"), web2 = seen.elements.filter((e) => e.role === "password box");
  check("a code, a card and a card's number anywhere are private too", [code, cardNumber, reference].every((e) => e?.role === "password box" && !("value" in e) && !e.edit) && web2.length === 7, seen.elements.filter((e) => /box/.test(e.role)));
  for (const [what, e] of [["a code box", code], ["a card box", cardNumber], ["a box with a card's number in it", reference]]) {
    const at = { look: seen.look, n: e?.n }, about = await ask("about", at);
    check(`  ${what}: says nothing of what's in it, and won't be filled or typed in`, about.role === "password box" && !("value" in about) && !("at" in about) && (await ask("fill", { ...at, text: "x" })).code === "secret" && (await ask("type", { ...at, text: "x" })).code === "secret", about);
  }
  const hiddenWords = find("Door words"); await ask("press", on("Show it")); await sleep(300); await look();
  const shownWords = find("Door words"), aboutShown = await ask("about", { look: seen.look, n: shownWords?.n });
  check("a password someone chose to show is still one", hiddenWords?.role === "password box" && read().includes("shown") && shownWords?.role === "password box" && !("value" in shownWords) && aboutShown.role === "password box" && !("value" in aboutShown), { hiddenWords, shownWords, aboutShown });
  check("  and won't be filled or typed in", (await ask("fill", { look: seen.look, n: shownWords?.n, text: "x" })).code === "secret" && (await ask("type", { look: seen.look, n: shownWords?.n, text: "x" })).code === "secret");
  check("says what's greyed out", find("Not yet")?.off === true && (await ask("press", on("Not yet"))).code === "refused");
  check("won't act on an old look", (await ask("press", { look: seen.look - 1, n: 1 })).code === "stale");
  check("won't touch an app nobody allowed", (await ask("look", { allowed: [] })).code === "not-allowed");
  check("won't touch System Settings even when allowed", (await ask("look", { app: "com.apple.systempreferences", allowed: ["com.apple.systempreferences"] })).code === "blocked");
  check("won't touch Bubble AI itself", (await ask("look", { app: "ai.bubbleai.desktop", allowed: ["ai.bubbleai.desktop"] })).code === "blocked");
  const pid = Number(read().find((l) => l.startsWith("pid ")).slice(4));
  check("works in that very process, not another with its name", (await ask("look", { pid })).ok && (await ask("look", { pid: process.pid })).code === "not-open");
  await look();
  const button = await ask("about", { look: seen.look, n: find("Add row").n });
  const pressed = await ask("press", on("Add row"));
  check("says where it is before it's pressed, as it does after", button.at?.width > 0 && ["x", "y", "width", "height"].every((k) => button.at[k] === pressed.at?.[k]), { button, pressed });
  check("  but not for a password box", !("at" in await ask("about", { look: seen.look, n: find("Password").n })));
  check("takes no pictures", !("image" in await ask("look", { picture: true })));
  await look();
  check("says what a button really is before it's pressed", button.role === "button" && button.name === "Add row" && button.dialog === false, button);
  check("  and won't press it once it says something else", (await ask("press", { ...on("Add row"), expect: "Add a row" })).code === "stale");
  check("keeps off the app's own menu", !(await ask("menu", { path: ["Check", "Settings"] })).ok && !read().includes("menu Settings"));
  const enter = await ask("key", { keys: "Enter" }); check("types Enter and keys without the keyboard", enter.ok && !(await ask("key", { keys: "banana" })).ok, enter);
  await ask("fill", { look: seen.look, n: find("Supplier", "text box").n, text: "Mill" });
  const box = await ask("about", { look: seen.look, n: find("Supplier", "text box").n }), again = await ask("about", { look: seen.look, n: find("Supplier", "text box").n });
  check("the same thing keeps its token, another gets its own", box.token > 0 && box.token === again.token && (await ask("about", { look: seen.look, n: find("Add row").n })).token !== box.token, { box, again });
  const focus = await ask("about"); check("  and a key goes only where it was asked about", (await ask("key", { keys: "right", token: focus.token })).ok && (await ask("key", { keys: "right", token: focus.token + 1 })).code === "stale", focus);
  check("won't type a hidden Enter, or read a shortcut backwards", (await ask("type", { ...on("Supplier"), text: "x\u0003" })).code === "bad" && (await ask("fill", { ...on("Supplier"), text: "x\uf728" })).code === "bad" && (await ask("key", { keys: "enter+cmd" })).code === "bad");
  // a tab takes the typing from the text box into the password box
  const moved = await ask("type", { ...on("Supplier"), text: "Mill\tletmein" });
  await sleep(150);
  check("stops typing when it moves into a password box", !moved.ok && /Stopped after/.test(moved.error), moved);
 
  await ask("menu", { path: ["File", "Ask"] }); await sleep(500); await look();
  const go = await ask("about", { look: seen.look, n: find("Go", "button")?.n ?? 1 });
  check("knows a dialog, and its main button", go.name === "Go" && go.dialog === true && go.isDefault === true, { go, seen: seen.elements?.slice(0, 4) });
  const around = await ask("about"); check("  and what Return would press there", around.main === "Go", around);
  check("  and won't press another thing than the one asked about", (await ask("press", { ...on("Cancel"), token: go.token })).code === "stale");
  await ask("press", on("Cancel")); await sleep(400);
  await ask("menu", { path: ["File", "Choose a file"] });
  let picker; for (let i = 0; i < 15 && picker?.code !== "file-picker"; i++) { await sleep(200); picker = await ask("look", { picture: false }); }
  check("won't read a window for choosing files", picker.code === "file-picker" && !picker.elements, picker);
  const down = await ask("key", { keys: "Down" }), escape = await ask("key", { keys: "Escape" });
  check("  nor type in it, but Escape closes it", down.code === "file-picker" && escape.ok, { down, escape });
  for (let i = 0; i < 15 && !read().includes("picker closed"); i++) await sleep(100);
  await ask("menu", { path: ["File", "Other desktop"] }); await sleep(200);
  const away = await ask("look", { browser: true }), awayKey = await ask("key", { keys: "Down", browser: true }), other = await ask("look");
  check("a browser whose window isn't on the desktop in front isn't read or worked in; another app is as before", read().includes("elsewhere true") && away.code === "no-window" && !away.elements && awayKey.code === "no-window" && other.ok, [away, awayKey, other.code]);
  await ask("menu", { path: ["File", "Other desktop"] }); await sleep(200);
  check("  and is once it's back", (await ask("look", { browser: true })).ok);
  await ask("menu", { path: ["File", "Being shared"] }); await sleep(300);
  await look(); const inIt = await ask("press", on("Add row"));
  check("macOS's little sign on a shared window isn't taken for the window", read().includes("shared true") && seen.window?.title === "Check sheet" && inIt.ok, [seen.window, seen.elements?.length, inIt]);
  await ask("menu", { path: ["File", "Being shared"] }); await sleep(200);
  await ask("menu", { path: ["File", "Go to Bubble AI"] }); await sleep(600);
  const own = await ask("look", { picture: false });
  check("won't read Bubble AI open in a browser", own.code === "blocked" && !own.elements, own);
  await ask("menu", { path: ["File", "Go to its address"] }); await sleep(600);
  await look(); const page = await ask("about"); check("a page with no box in use isn't something to type in", !page.editable && (await ask("type", { text: "#" })).code === "bad", page);
  check("  or at its address, whatever the page is called", (await ask("look", { picture: false, avoid: ["bubble.test:4747"] })).code === "blocked" && (await ask("look", { picture: false })).ok);
  const secrets = ["hunter2", "4242", "918273", "5555 5555", "open-sesame-fake", "555777"];
  check("nothing private in anything it ever said", !secrets.some((x) => all.includes(x)), secrets.filter((x) => all.includes(x)));
  check("stayed behind the whole time", !read().some((l) => l.startsWith("CAME TO THE FRONT")), read());
} finally {
  hands.stdin.end();
  const app = Number(read().find((l) => l.startsWith("pid "))?.slice(4));
  try { if (app) process.kill(app); } catch {}
  await sleep(300);
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : "All good.");
process.exit(failed ? 1 : 0);
