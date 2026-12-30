#!/usr/bin/env node
// Proves on this Mac that "Ask Bubble" can come to bubble-eyes from other apps' menus: that macOS gives a service to a
// helper when the entry is in its app's Info.plist (package.json's NSServices), opens the app for it when it isn't
// running, and hands over words and files. A small app of its own stands in for Bubble AI, laid out as it is, and asks
// for the service as another app's menu does. No window opens, nothing on the screen is read, and Bubble AI itself is
// left alone. But it changes this Mac while it runs: it puts that app in ~/Applications and has macOS add its entry to
// the Services menus, then takes both away again. So it's for when its owner has lent this Mac, and says --tonight.
// About half a minute. What only a person can see is in docs/everywhere.md, "Ask Bubble".
//
//   node apps/desktop/scripts/build-eyes.mjs
//   node apps/desktop/scripts/ask-bubble-check.mjs --build      only compiles it: nothing on this Mac changes
//   node apps/desktop/scripts/ask-bubble-check.mjs --tonight
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OUT } from "./build-eyes.mjs";

const PBS = "/System/Library/CoreServices/pbs";
const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const ID = "test.bubble.ask-check", NAME = "Bubble Ask Check", ENTRY = "Ask Bubble (check)", PORT = "BubbleAskCheckAsk";

const run = process.argv.includes("--tonight");
if (!run && !process.argv.includes("--build")) {
  console.log("This adds an entry to this Mac's Services menus while it runs. Say --tonight when its owner has lent the Mac, or --build to only compile.");
  process.exit(2);
}
if (!fs.existsSync(OUT)) { console.log("Build bubble-eyes first: node apps/desktop/scripts/build-eyes.mjs"); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (what, ok, extra) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || extra === undefined ? "" : `: ${JSON.stringify(extra)?.slice(0, 400)}`}`);
  if (!ok) failed++;
  return !!ok;
};

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ask-check-")));
const log = path.join(dir, "log.jsonl"), applications = path.join(os.homedir(), "Applications");
const madeApplications = run && !fs.existsSync(applications);
const bundle = path.join(run ? applications : dir, `${NAME}.app`), program = path.join(bundle, "Contents/MacOS/Asker");
const lines = () => fs.readFileSync(log, "utf8").split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });

/** The product's own entry, under this check's names, so what's proved is what the app has. */
function plist() {
  const { build } = createRequire(import.meta.url)("../package.json");
  const [service] = build.mac.extendInfo.NSServices;
  const info = {
    CFBundleIdentifier: ID, CFBundleExecutable: "Asker", CFBundleName: NAME, CFBundlePackageType: "APPL", CFBundleShortVersionString: "1.0", CFBundleVersion: "1", LSUIElement: true,
    CheckLog: log, CheckEntry: ENTRY, CheckPort: PORT,
    NSServices: [{ ...service, NSMenuItem: { default: ENTRY }, NSPortName: PORT }],
  };
  const file = path.join(bundle, "Contents/Info.plist");
  fs.writeFileSync(file, JSON.stringify(info));
  execFileSync("plutil", ["-convert", "xml1", file]);
}
function build() {
  fs.mkdirSync(path.join(bundle, "Contents/MacOS"), { recursive: true });
  fs.mkdirSync(path.join(bundle, "Contents/Resources/eyes"), { recursive: true });
  execFileSync("xcrun", ["swiftc", "-O", "-swift-version", "5", fileURLToPath(new URL("../native/eyes/check/asker.swift", import.meta.url)), "-o", program], { stdio: ["ignore", "ignore", "inherit"] });
  fs.copyFileSync(OUT, path.join(bundle, "Contents/Resources/eyes/bubble-eyes"));
  fs.chmodSync(path.join(bundle, "Contents/Resources/eyes/bubble-eyes"), 0o755);
  plist();
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle], { stdio: "ignore" });
  fs.writeFileSync(log, "");
}
/** Ends the check's own app and helper, by the numbers they gave, once each is seen to still be one of them. */
function endOurs() {
  for (const l of lines()) for (const pid of [l.app, l.eyes]) {
    if (!Number.isInteger(pid) || pid < 2) continue;
    try { if (execFileSync("ps", ["-o", "command=", "-p", String(pid)]).toString().includes(bundle)) process.kill(pid); } catch {}
  }
}
function cleanup() {
  endOurs();
  if (run) {
    try { execFileSync(LSREGISTER, ["-u", bundle], { stdio: "ignore" }); } catch {}
    fs.rmSync(bundle, { recursive: true, force: true });
    if (madeApplications) try { fs.rmdirSync(applications); } catch {}
    try { execFileSync(PBS, ["-update"], { stdio: "ignore", timeout: 20_000 }); } catch {}
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
process.on("SIGINT", () => { cleanup(); process.exit(1); });

const until = async (test, ms = 15_000) => { for (const end = Date.now() + ms; ; await sleep(100)) { const found = test(); if (found || Date.now() > end) return found; } };
const ask = (kind, what) => JSON.parse(execFileSync(program, [kind, what], { encoding: "utf8", timeout: 60_000 }));

try {
  if (run && fs.existsSync(bundle)) throw new Error(`${bundle} is already there. Look at it, and remove it if it's from an earlier run of this check.`);
  build();
  check("compiles, with the Mac app's own entry in its Info.plist", execFileSync("plutil", ["-lint", path.join(bundle, "Contents/Info.plist")]).toString().includes("OK"));
  if (run) {
    execFileSync(LSREGISTER, ["-f", bundle], { stdio: "ignore" });
    execFileSync(PBS, ["-update"], { stdio: "ignore", timeout: 20_000 });
    await sleep(2000);
    const asked = () => lines().filter((l) => l.event === "asked");
    const words = `Total due, check ${process.pid}`, file = path.join(dir, "a file.txt");
    fs.writeFileSync(file, "nothing in it\n");

    // not running yet: macOS has to open it, and wait for its helper to take the service
    const cold = ask("text", words);
    await until(() => asked().length);
    check("macOS has the entry, and opens the app for it", cold.took && !!lines().find((l) => l.app), [cold, lines()]);
    check("  its helper takes the service", lines().some((l) => l.id === 2 && l.ok === true), lines());
    check("  the words come to the helper", asked()[0]?.text === words, asked());
    check("  not as someone's own choice, since a program asked, and with no app named", asked()[0]?.chosen === false && !asked()[0]?.app && !asked()[0]?.window, asked());
    check("  and nothing came to the front", cold.stayed, cold);
    await sleep(1200);
    const warm = ask("text", `${words} again`);
    await until(() => asked().length > 1, 5000);
    check("again while it runs", warm.took && warm.stayed && asked()[1]?.text === `${words} again`, [warm, asked()]);
    await sleep(1200);
    const given = ask("file", file);
    await until(() => asked().length > 2, 5000);
    check("a file comes as where it is, not as words", given.took && asked()[2]?.files?.length === 1 && fs.realpathSync(asked()[2].files[0]) === file && !("text" in asked()[2]), [given, asked()]);
  }
} catch (e) {
  failed++;
  console.log(`FAIL ${e.message}`);
} finally {
  cleanup();
}
console.log(failed ? `${failed} failed` : run ? "All good." : "It compiles. Nothing was added to this Mac.");
process.exit(failed ? 1 : 0);
