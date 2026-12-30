#!/usr/bin/env node
// Proves on this Mac that bubble-sound takes the sound of the app it's asked for and of no other. FOR THE NIGHT,
// with its owner's yes: it plays spoken words OUT LOUD and opens two small windows of its own. So it does nothing
// without --night.
//
//   node apps/desktop/scripts/build-sound.mjs && node apps/desktop/scripts/build-listen.mjs
//   node apps/desktop/scripts/sound-check.mjs --night
//
// Two throwaway apps of its own (native/sound/check/player.swift) play files `say` spoke. bubble-sound is asked
// for one of them by its pid and never for anything else; what comes out goes to bubble-listen and the words are
// compared. The other app's words must never be among them. No other app is listed, named or heard: an answer
// that names a process that isn't this check's own stops it. Needs Screen Recording for whatever runs it (the
// terminal); nothing asks for it. Exits 1 when a check fails, 2 when it couldn't run. About a minute.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const notRun = (why) => {
  console.log(`not run: ${why}`);
  process.exit(2);
};
if (!process.argv.includes("--night")) notRun("this plays sound out loud and opens windows. Only once this Mac's owner says it's free: pass --night.");
if (process.platform !== "darwin") notRun("this needs a Mac");

const desktop = fileURLToPath(new URL("..", import.meta.url));
const native = path.join(desktop, "native", "sound");
const takerBin = path.join(desktop, "build", "sound", "bubble-sound");
const listenBin = path.join(desktop, "build", "listen", "bubble-listen");
for (const bin of [takerBin, listenBin]) if (!fs.existsSync(bin)) notRun(`no helper at ${bin} (build it first)`);

const WANTED = "The blue lantern opens the northern gate at seven o'clock.";
const OTHER = "Purple elephants juggle seventeen pineapples every single Tuesday.";
const OTHERS_OWN = ["purple", "elephants", "juggle", "seventeen", "pineapples", "tuesday"];

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sound-check-")));
const started = [];
const cleanup = () => {
  for (const child of started) child.kill("SIGKILL");
  fs.rmSync(dir, { recursive: true, force: true });
};
process.on("exit", cleanup);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(2));

let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (test, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (test()) return true; return !!test(); };
/** JSON lines of a stream, one at a time. */
function lines(stream, on) {
  let buffer = "";
  stream.on("data", (d) => {
    buffer += d;
    for (let i; (i = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(i + 1)) on(JSON.parse(buffer.slice(0, i)));
  });
}

// ---- the parts that need no app and no device ----
const swift = (files, out) => execFileSync("xcrun", ["swiftc", "-O", "-swift-version", "5", ...files, "-o", out], { stdio: ["ignore", "ignore", "inherit"] });
const plain = path.join(dir, "plain");
swift([path.join(native, "plain.swift"), path.join(native, "check", "main.swift")], plain);
execFileSync(plain, { stdio: "inherit" });

// ---- two apps of our own ----
const player = path.join(dir, "Player");
swift([path.join(native, "check", "player.swift")], player);

function speech(name, text) {
  const aiff = path.join(dir, `${name}.aiff`), wav = path.join(dir, `${name}.wav`);
  execFileSync("say", ["-v", "Samantha", "-o", aiff, text]);
  execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@44100", "-c", "1", aiff, wav]);
  return wav;
}

/** The player under a bundle id of its own: macOS takes sound by app. */
async function playing(letter, text) {
  const name = `Sound check ${letter}`;
  const contents = path.join(dir, `${name}.app/Contents`), program = path.join(contents, "MacOS/Player");
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.writeFileSync(path.join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>test.bubble.sound-check.${letter.toLowerCase()}</string><key>CFBundleExecutable</key><string>Player</string><key>CFBundleName</key><string>${name}</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>`);
  fs.copyFileSync(player, program);
  fs.chmodSync(program, 0o755);
  const child = spawn(program, [speech(letter, text), name], { stdio: ["pipe", "pipe", "inherit"] });
  started.push(child);
  const said = [];
  lines(child.stdout, (m) => said.push(m));
  if (!(await until(() => said.some((m) => m.ready)))) notRun(`${name} didn't open`);
  /** Resolves once it has played to the end. */
  const play = async () => {
    const from = said.length;
    child.stdin.write("play\n");
    if (!(await until(() => said.slice(from).some((m) => m.done), 20_000))) notRun(`${name} didn't finish playing`);
  };
  return { pid: child.pid, play };
}

// ---- bubble-sound ----
const taker = spawn(takerBin, [], { stdio: ["pipe", "pipe", "pipe", "pipe"] });
started.push(taker);
taker.stderr.resume();
const events = [];
lines(taker.stdio[3], (m) => events.push(m));
let heard = [];
taker.stdout.on("data", (d) => heard.push(d));
const tell = (request) => taker.stdin.write(`${JSON.stringify(request)}\n`);
await until(() => events.length);
const stop = events.find((e) => e.type === "error");
if (stop) notRun(stop.code === "permission" ? "Screen Recording isn't allowed for what runs this (nothing asked for it)" : stop.message);
if (!events.some((e) => e.type === "ready")) notRun("bubble-sound didn't start");

const a = await playing("A", WANTED);
const b = await playing("B", OTHER);
const ours = new Set([a.pid, b.pid]);
await sleep(1000);

/** What bubble-listen makes of this sound. */
async function words(pcm) {
  const child = spawn(listenBin, ["--language", "en-US", "--no-prompt"], { stdio: ["pipe", "pipe", "pipe"] });
  started.push(child);
  child.stderr.resume();
  const got = [];
  let over = false;
  lines(child.stdout, (m) => got.push(m));
  child.on("close", () => (over = true));
  if (!(await until(() => got.length, 30_000))) notRun("bubble-listen didn't start");
  const no = got.find((e) => e.type === "needs-language" || e.type === "error");
  if (no) notRun(no.type === "needs-language" ? `this Mac lacks Apple's speech files for ${no.language} (nothing was downloaded)` : no.message);
  child.stdin.end(pcm);
  if (!(await until(() => over, 60_000))) notRun("bubble-listen didn't finish");
  return got.filter((e) => e.type === "final").map((e) => e.text).join(" ");
}
const plainWords = (s) => s.toLowerCase().replace(/[^a-z0-9\s']/g, " ").split(/\s+/).filter(Boolean);
/** How many of the words said were heard, 0 to 1. */
const found = (said, got) => {
  const all = new Set(plainWords(got));
  const wanted = plainWords(said);
  return wanted.filter((w) => all.has(w)).length / wanted.length;
};

/** Plays these together and answers the sound that came, waiting out the second of silence after it. */
async function taken(...apps) {
  heard = [];
  await Promise.all(apps.map((app) => app.play()));
  await sleep(2500);
  return Buffer.concat(heard);
}

tell({ op: "windows", id: 1, pids: [a.pid] });
await until(() => events.some((e) => e.id === 1));
const answer = events.find((e) => e.id === 1);
if (answer?.windows.some((w) => !ours.has(w.pid)) || answer?.browsers.some((p) => !ours.has(p))) notRun("it named a process that isn't this check's own");
check(answer?.windows.length === 1 && answer.windows[0].pid === a.pid && !answer.browsers.length, "its windows: the one of the app asked about, and no browser");

tell({ op: "apps", pids: [a.pid] });
check(await until(() => events.some((e) => e.type === "hearing" && e.on)), "it says it's hearing");

heard = [];
await sleep(2000);
check(Buffer.concat(heard).length === 0, `nothing is sent while nothing plays (${Buffer.concat(heard).length} bytes)`);

const alone = await taken(a);
const aloneWords = await words(alone);
console.log(`     heard: ${aloneWords || "(nothing)"}`);
check(found(WANTED, aloneWords) >= 0.8, `the app asked for is heard (${Math.round(found(WANTED, aloneWords) * 100)}% of its words)`);
check(alone.length < 32_000 * 8, `and sending stops after it (${(alone.length / 32_000).toFixed(1)} s of sound)`);

const both = await words(await taken(a, b));
console.log(`     heard with both playing: ${both || "(nothing)"}`);
check(found(WANTED, both) >= 0.8, "with another app playing at the same time, the one asked for is still heard");
check(!plainWords(both).some((w) => OTHERS_OWN.includes(w)), "and none of the other's words");

const others = await taken(b);
check(others.length === 0, `the other app on its own sends nothing at all (${others.length} bytes)`);

tell({ op: "apps", pids: [] });
check(await until(() => events.some((e) => e.type === "hearing" && !e.on)), "an empty list stops it");
check((await taken(a)).length === 0, "and then nothing is sent");

let gone = false;
taker.on("close", () => (gone = true));
taker.stdin.end();
check(await until(() => gone, 3000), "it ends when its input closes");

console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exitCode = failed ? 1 : 0;
