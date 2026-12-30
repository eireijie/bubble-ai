#!/usr/bin/env node
// Proves the Mac app's eyes on this Mac. First what needs no screen: the pure parts (native/eyes/check/logic.swift),
// the listener (listening.swift) and the helper's rules of speech. Then small throwaway windows (native/eyes/check/app.swift) open near the
// bottom right of the screen, never key or active, and bubble-eyes looks at them and only them. Every helper is
// told `only` their processes before anything, and one answer or event naming another process or app stops the
// whole check. The app sends its own clicks and keys to itself, so the pointer never moves. The screen part needs
// Accessibility, Screen Recording and Input Monitoring for whatever runs this (the terminal), and an unlocked
// Mac: on a locked one it stops after the first part and exits with 2. About a minute, plus compiling.
//
// With --no-screen it ends after the first part: nothing opens, and nothing on the screen is looked at. "Ask Bubble"
// in other apps' menus has a check of its own (ask-bubble-check.mjs).
//
//   node apps/desktop/scripts/eyes-check.mjs [--bin path/to/bubble-eyes] [--no-screen]
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { sources } from "./build-hands.mjs";

const { createEyes } = createRequire(import.meta.url)("../src/eyes.cjs");
const native = fileURLToPath(new URL("../native/eyes", import.meta.url));
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "eyes-check-")));
// the helper's caches (the better text reader's model) go here, not into this person's Library
const home = path.join(os.tmpdir(), "eyes-check-home");
fs.mkdirSync(home, { recursive: true });
const env = { ...process.env, HOME: home, CFFIXED_USER_HOME: home };
const swift = (files, out, flags = ["-O"]) => execFileSync("xcrun", ["swiftc", ...flags, "-swift-version", "5", ...files, "-o", out], { stdio: ["ignore", "ignore", "inherit"] });
const given = process.argv.indexOf("--bin");
const bin = given > 0 ? path.resolve(process.argv[given + 1]) : path.join(dir, "bubble-eyes");
const table = fileURLToPath(new URL("../../../packages/core/src/private-boxes.json", import.meta.url));

/** As `know` tells one, for asking about where there's nothing. */
const KNOWN = { role: "text", name: "Total due", path: [], before: ["a"], after: ["b"], frame: { x: -100_000, y: -100_000, width: 10, height: 10 } };
const MAIN = "test.bubble.eyes-check", BANNER = "test.bubble.eyes-check.banner";
/** The check app under a bundle id of its own, so a rule can name it. */
function bundle(id, name) {
  const contents = path.join(dir, `${name}.app/Contents`), program = path.join(contents, "MacOS/Check");
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.writeFileSync(path.join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleExecutable</key><string>Check</string><key>CFBundleName</key><string>${name}</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/><key>NSHighResolutionCapable</key><true/></dict></plist>`);
  fs.copyFileSync(path.join(dir, "Check"), program);
  fs.chmodSync(program, 0o755);
  return program;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Waits for something to be so, not for a time: this Mac may be busy. */
const until = async (test, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (test()) return true; return false; };
const mid = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const near = (a, b, by = 2) => !!a && !!b && ["x", "y", "width", "height"].every((k) => Math.abs(a[k] - b[k]) <= by);
const median = (all) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)];
const timed = async (f) => { const began = performance.now(); const answer = await f(); return [answer, performance.now() - began]; };

// ---- what's ours, and nothing else ----

const started = [];
const pids = new Set();
const OURS = { apps: new Set([MAIN, BANNER, "Eyes check", "Eyes banner"]), titles: new Set(["", "Eyes check", "Eyes check (renamed)", "Cover", "Orders - Google Chrome (Incognito)"]) };
/** Where in an answer or event something that isn't this test's own is named, or null. */
function foreign(v, at = "") {
  if (!v || typeof v !== "object") return null;
  for (const [k, x] of Object.entries(v)) {
    const here = `${at}.${k}`;
    if (k === "pid" && !pids.has(x)) return here;
    if (k === "app" && typeof x === "string" && x && !OURS.apps.has(x)) return here;
    if (k === "app" && x && typeof x === "object" && ((x.id && !OURS.apps.has(x.id)) || (x.name && !OURS.apps.has(x.name)))) return here;
    if (k === "title" && typeof x === "string" && !OURS.titles.has(x)) return here;
    if (k === "url" && typeof x === "string" && !x.startsWith("https://shop.test/")) return here;
    // an app's path (with or without /private in front, which is the same folder)
    if (k === "path" && typeof x === "string" && !x.includes(path.basename(dir))) return here;
    const deeper = foreign(x, here);
    if (deeper) return deeper;
  }
  return null;
}
/** Every line any helper printed: the fake secrets are looked for in all of it at the end. */
const raw = [];
/** Set once the screen part begins: a locked Mac then ends it. */
let lockStops = false;
function tee(child, on) {
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  child.stdout.on("data", (d) => {
    buffer += decoder.write(d);
    for (let i; (i = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(i + 1)) {
      const line = buffer.slice(0, i);
      raw.push(line);
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      const where = foreign(m);
      // only the place is said, never what was there
      if (where) { console.log(`STOPPED: the helper told of something that isn't this check's own (at ${where}).`); cleanup(); process.exit(1); }
      if (lockStops && m.code === "locked") { console.log("This Mac was locked while the check ran. Unlock it and run this again."); cleanup(); process.exit(2); }
      on?.(m);
    }
  });
  child.stderr?.on("data", (d) => raw.push(String(d)));
}

// ---- the throwaway app ----

function startApp(program, args) {
  const child = spawn(program, args, { stdio: ["pipe", "pipe", "inherit"], env });
  started.push(child);
  pids.add(child.pid);
  const lines = [];
  let buffer = "";
  child.stdout.setEncoding("utf8").on("data", (d) => {
    buffer += d;
    for (let i; (i = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(i + 1)) {
      const m = JSON.parse(buffer.slice(0, i));
      // it starts as a program that can't be activated; should it come to the front anyway, nothing more is done to this Mac
      if (m.app === "active" || m.app === "key") { console.log("FAIL the check app CAME TO THE FRONT."); cleanup(); process.exit(1); }
      lines.push(m);
    }
  });
  const next = async (test, from = 0, ms = 6000) => {
    for (const end = Date.now() + ms; ; await sleep(20)) {
      const found = lines.slice(from).find(test);
      if (found || Date.now() > end) return found;
    }
  };
  /** A command, answered with where everything now is. */
  const tell = async (command) => {
    const from = lines.length;
    child.stdin.write(`${JSON.stringify(command)}\n`);
    const report = await next((l) => l.did === command.do, from);
    if (!report) throw new Error(`the check app didn't answer "${command.do}"`);
    // someone is using this Mac and went to another desktop or a full screen app: nothing from here on means anything
    if (report.here === false) { console.log("The check's window left the screen: someone switched desktops. Run this again."); cleanup(); process.exit(2); }
    return report;
  };
  return { child, pid: child.pid, lines, next, tell };
}

// ---- the helper ----

function helper() {
  const child = spawn(bin, [], { stdio: ["pipe", "pipe", "pipe"], env });
  started.push(child);
  let id = 0;
  const waiting = new Map(), events = [];
  tee(child, (m) => {
    if (m.id === undefined) return events.push({ ...m, t: performance.now() });
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  });
  const ask = (op, more = {}, ms = 10_000) => new Promise((resolve) => {
    const n = ++id;
    const t = setTimeout(() => resolve({ ok: false, code: "no-answer" }), ms);
    waiting.set(n, (m) => { clearTimeout(t); resolve(m); });
    child.stdin.write(`${JSON.stringify({ id: n, op, ...more })}\n`);
  });
  const rules = (more = {}) => ask("rules", { secret: [], private: [], own: [], avoid: [], pictures: "send", only: [...pids], ...more });
  return { child, ask, rules, events };
}

/** The second copy the helper starts to get the better text reader ready would outlive it. */
function endChildren(pid) {
  let under = "";
  try { under = execFileSync("pgrep", ["-P", String(pid)]).toString(); } catch {}
  for (const p of under.split("\n").map(Number).filter(Boolean)) try { process.kill(p); } catch {}
}
function cleanup() {
  for (const child of started) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    endChildren(child.pid);
    try { process.kill(child.pid, "SIGCONT"); } catch {}
    try { child.stdin.end(); child.kill(); } catch {}
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
process.on("SIGINT", () => { cleanup(); process.exit(1); });

let failed = 0;
const check = (what, ok, extra) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || extra === undefined ? "" : `: ${JSON.stringify(extra)?.slice(0, 400)}`}`);
  if (!ok) failed++;
  return !!ok;
};

// ---- pictures ----

/** A picture's pixels, by way of sips and a plain BMP. */
function pixels(base64) {
  const jpg = path.join(dir, "picture.jpg"), bmp = path.join(dir, "picture.bmp");
  fs.writeFileSync(jpg, Buffer.from(base64, "base64"));
  execFileSync("sips", ["-s", "format", "bmp", jpg, "--out", bmp], { stdio: "ignore" });
  const b = fs.readFileSync(bmp);
  const from = b.readUInt32LE(10), width = b.readInt32LE(18), height = b.readInt32LE(22), bytes = b.readUInt16LE(28) / 8;
  const row = Math.floor((bytes * 8 * width + 31) / 32) * 4;
  const masks = b.readUInt32LE(30) === 3 ? [b.readUInt32LE(54), b.readUInt32LE(58), b.readUInt32LE(62)] : [0xff0000, 0xff00, 0xff];
  return (x, y) => {
    const o = from + (height > 0 ? height - 1 - y : y) * row + x * bytes;
    const v = (bytes === 4 ? b.readUInt32LE(o) : b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) >>> 0;
    return masks.map((m) => ((v & m) >>> (31 - Math.clz32((m & -m) >>> 0))) & 0xff);
  };
}
/** The colours of a picture at places given in screen points: the middle of each box, and near its sides. */
function colours(picture, box) {
  const at = pixels(picture.image), { rect, scale } = picture;
  return [0.08, 0.5, 0.92].map((f) => at(Math.round((box.x + box.width * f - rect.x) * scale), Math.round((box.y + box.height / 2 - rect.y) * scale)));
}
const grey = (c) => c.every((v) => Math.abs(v - 0x8a) <= 10);
const magenta = ([r, g, b]) => r > 200 && g < 80 && b > 200;

// ---- the check ----

const SECRETS = ["hunter2-fake", "4242 4242", "4242424242424242", "correct-horse-fake", "web-secret-fake", "918273", "typed-secret-fake", "typed-card-fake", "typed-shown-fake", "BANNER-SECRET"];
/** The Mac app's bridge to the helper, as the app uses it. */
const bridge = (rules, log) => createEyes({
  helper: bin,
  rules,
  spawn: (file, args, options) => { const child = spawn(file, args, { ...options, env }); started.push(child); tee(child); return child; },
  log,
});

/** What needs no screen: the pure parts, and how the helper answers before it may see anything. Says whether this Mac is locked. */
async function withoutScreen() {
  /** A program of its own that says "ok …" or "FAIL …" a line at a time. */
  const program = (what, files, ...args) => {
    const bin = path.join(dir, path.basename(files.at(-1), ".swift"));
    try {
      swift(files, bin, []);
      const out = execFileSync(bin, args, { encoding: "utf8" }).trim();
      console.log(out);
      failed += out.split("\n").filter((l) => l.startsWith("FAIL")).length;
    } catch (e) {
      // the compiler says its own errors; a program that stopped halfway has its lines so far
      if (e.stdout) console.log(String(e.stdout).trim());
      check(`${what} compile and run`, false);
    }
  };
  program("the pure parts", [...sources("eyes").filter((f) => !f.endsWith("/main.swift")), path.join(native, "check/logic.swift")], table);
  program("the listener's parts", [path.join(native, "tap.swift"), path.join(native, "check/listening.swift")]);

  const p = helper();
  // nothing that reads answers before the rules; these ask about places and windows that aren't there
  const far = { x: -100_000, y: -100_000, width: 10, height: 10 }, nowhere = 4_000_000_000, window = { kind: "window", id: nowhere };
  const early = await Promise.all([p.ask("at", { x: far.x, y: far.y }), p.ask("region", { rect: far }), p.ask("picture", { window: nowhere }), p.ask("read", { window: nowhere }), p.ask("watch", { surface: window }), p.ask("record", { surface: window }), p.ask("private", { app: MAIN }), p.ask("text", { app: MAIN }), p.ask("know", { window: nowhere, rect: far }), p.ask("find", { window: nowhere, things: [KNOWN] }), p.ask("follow", { windows: [nowhere] }), p.ask("asks", { name: "EyesCheckAsk" })]);
  check("answers nothing that reads until it's told what's private", early.every((e) => e.code === "no-rules"), early.map((e) => e.code));
  const status = await p.ask("status");
  check("but says what macOS allows", status.ok && typeof status.accessibility === "boolean", status);
  // `only` names no process yet: there is nothing on this Mac for it
  check("takes the rules", (await p.rules()).ok);
  p.child.stdin.write('garbage\n{\n[1,2]\n"x"\n{"op":"at"}\n\n');
  const list = await p.ask("windows"), locked = list.code === "locked";
  // on a locked Mac that it's locked is the answer to everything, before what it's asked is even looked at
  const unknown = await p.ask("nope");
  check(`junk doesn't kill it, and it ${locked ? "says this Mac is locked" : "says what it doesn't know"}`, unknown.code === (locked ? "locked" : "bad") && (await p.ask("status")).ok, unknown);
  if (!locked) {
    const code = async (op, more) => (await p.ask(op, more)).code;
    const wrong = [["text", { window: "3" }], ["text", { app: "" }], ["know", {}], ["know", { window: nowhere }], ["know", { window: nowhere, x: 1e9, y: 0 }], ["find", { window: nowhere }], ["find", { window: nowhere, things: [] }], ["find", { window: nowhere, things: [KNOWN, KNOWN, KNOWN] }], ["find", { window: nowhere, things: [KNOWN, { ...KNOWN, frame: null }] }], ["follow", {}], ["follow", { windows: ["3"] }], ["asks", {}], ["asks", { name: "" }]];
    const answers = [];
    for (const [op, more] of wrong) answers.push(await code(op, more));
    check("  and refuses what isn't a window, a place or a thing to find", answers.every((c) => c === "bad"), answers);
    const none = [await code("text", { app: MAIN }), await code("text", { window: nowhere }), await code("know", { window: nowhere, rect: far }), await code("find", { window: nowhere, things: [KNOWN] })];
    check("  nothing is selected, known or found in a window that isn't there", none.join() === "none,none,gone,gone", none);
    // it isn't there, so the wheel isn't heard at all, whatever macOS allows
    check("  and no wheel is heard for one", (await p.ask("follow", { windows: [nowhere] })).ok && (await p.ask("follow", { windows: [] })).ok);
  }
  if (!locked) check("with `only` naming nothing, there is nothing", list.ok && list.windows.length === 0, list);
  endChildren(p.child.pid);
  const gone = new Promise((r) => p.child.once("exit", () => r(true)));
  p.child.stdin.end();
  check("ends when stdin closes", await Promise.race([gone, sleep(3000).then(() => false)]));

  const quiet = bridge(() => ({ only: [], pictures: "words" }));
  const [vault, mine, unseen, picture] = await Promise.all([quiet.isPrivate({ app: "com.1password.1password" }), quiet.isPrivate({ app: MAIN }), quiet.isPrivate({ app: "com.apple.Safari" }), quiet.picture({ window: nowhere })]);
  check("through the Mac app's bridge: a password manager is private, this check's app isn't, a browser that can't be seen is", vault === true && mine === false && unseen === true, [vault, mine, unseen]);
  check("  and under Words only no picture is even asked for", picture.code === "words-only", picture);
  quiet.stop();
  return locked;
}

try {
  if (given < 0) swift(sources("eyes"), bin);
  const locked = await withoutScreen();
  if (process.argv.includes("--no-screen")) {
    console.log(failed ? `${failed} failed` : "All good, without the screen.");
    cleanup();
    process.exit(failed ? 1 : 0);
  }
  if (locked) {
    if (failed) console.log(`${failed} failed`);
    console.log("This Mac is locked. Unlock it and run this again.");
    cleanup();
    process.exit(2);
  }
  lockStops = true;
  swift([path.join(native, "check/app.swift")], path.join(dir, "Check"));
  const programs = { main: bundle(MAIN, "Eyes check"), banner: bundle(BANNER, "Eyes banner") };

  const app = startApp(programs.main, ["--seconds", "90"]);
  let view = await app.next((l) => l.ready, 0, 15_000);
  if (!view) throw new Error("the check app didn't start");
  const t = () => view.things;
  const click = async (name) => (view = await app.tell({ do: "click", ...mid(t()[name]) }));
  const surface = () => ({ kind: "window", id: view.windowId, app: MAIN });

  const a = helper();
  await a.rules();
  const events = (from, kind) => a.events.slice(from).filter((e) => e.event === kind);
  const status = await a.ask("status");
  check(`may read, picture and hear keys (${status.reading} reading)`, status.accessibility && status.screen && status.keys, status);
  if (!status.accessibility || !status.screen) throw new Error("Turn on Accessibility and Screen Recording for this terminal in System Settings, then run it again.");

  const list = await a.ask("windows");
  const ours = list.windows?.find((w) => w.id === view.windowId);
  check("lists the windows, front to back, with their app's path", !!ours && ours.app === MAIN && ours.title === "Eyes check" && !ours.private && ours.path.endsWith("Eyes check.app") && near(ours.frame, view.window), list);
  const person = await a.ask("person");
  check("says how long they've been idle, and nothing of an app that isn't ours", person.ok && typeof person.idle === "number" && (!person.front || person.front.pid === app.pid), person);

  // ---- at ----
  const at = (name, more = {}) => a.ask("at", { ...mid(t()[name]), ...more });
  // nobody asked this page anything yet, so it's still waking: a private box in it is one all the same
  const waking = await at("web.pw");
  check("a password box in a page that only just opened is private from the first question", waking.element?.secret === true && waking.element.role === "password box" && !("value" in waking.element), waking);
  await at("web.heading");
  await sleep(1200);
  const save = await at("save");
  check("a label inside a button gives the button", save.element?.role === "button" && save.element.name === "Save draft", save);
  const add = await at("add");
  check("a button, sure and pressable", add.element?.name === "Add row" && add.element.can.includes("press") && add.sure >= 0.9 && near(add.element.frame, t().add), add);
  const box = await at("supplier");
  check("a text box by the label beside it, with what it says", box.element?.role === "text box" && box.element.name === "Supplier" && box.element.value === "Hollis Mill", box);
  for (const [name, role] of [["secret", "password box"], ["card", "text box"], ["password", "password box"], ["web.pw", "password box"], ["web.otp", "text box"]]) {
    const s = await at(name);
    check(`  ${name}: private, never what's in it`, s.element?.secret === true && s.element.role === role && !("value" in s.element), s);
  }
  const cell = await at("cell.price.1");
  check("a cell, with its row and column", cell.element?.path.includes("row Rye flour") && cell.element.path.includes("column Price") && [cell.element.name, cell.element.value].includes("$5.10"), cell);
  const wider = await at("cell.price.1", { up: 1 });
  check("  and up gives what holds it", wider.up === 1 && wider.element?.frame.width > cell.element?.frame.width, wider);
  const line = await at("line.1");
  check("the line under the pointer in a long text", line.text?.includes("Error 0x80070057") && !line.text.includes("Total due"), line);
  const drawn = await at("drawn");
  check("low sure where only a picture says anything", drawn.ok && drawn.sure < 0.5, drawn);
  const web = await at("web.heading");
  check("a page's address without its query or fragment", web.url === "https://shop.test/orders" && web.element?.name === "Orders", web);
  const link = await at("web.link");
  check("  a link in it", link.element?.role === "link" && link.element.can.includes("open"), link);
  const tick = await at("repeat"), slider = await at("slider"), often = await at("often");
  check("a tick box, a slider and a pop-up menu by name and value", tick.element?.value === "off" && slider.element?.name === "Quantity" && often.element?.name === "How often" && often.element.value === "Weekly", [tick.element, slider.element, often.element]);

  const times = [];
  for (let i = 0; i < 30; i++) {
    const [, ms] = await timed(() => a.ask("at", { x: view.window.x + 20 + (i % 6) * 95, y: view.window.y + 50 + Math.floor(i / 6) * 78 }));
    times.push(ms);
  }

  // ---- region, selection ----
  const whole = await a.ask("region", { rect: view.window });
  const order = ["Order 1042", "Error 0x80070057", "Total due"].map((s) => whole.text?.indexOf(s) ?? -1);
  check("a region's words in reading order", order[0] >= 0 && order[0] < order[1] && order[1] < order[2] && whole.text.includes("Add row"), whole);
  const picturedWords = await a.ask("region", { rect: t().drawn });
  check("  and words only a picture has, read from it", /DRAWN/i.test(picturedWords.text ?? "") && picturedWords.readBy === "picture", picturedWords);
  view = await app.tell({ do: "select", text: "Check the path" });
  const selected = await a.ask("text");
  check("the selected text, where it is", selected.text === "Check the path" && selected.window?.id === view.windowId && !!selected.frame, selected);
  const [byWindow, byApp, elsewhere] = [await a.ask("text", { window: view.windowId, app: MAIN }), await a.ask("text", { window: 4_000_000_000, app: MAIN }), await a.ask("text", { window: view.windowId, app: BANNER })];
  check("  asked by its window, or by its app once that window is gone, though it isn't in front", [byWindow, byApp].every((s) => s.text === "Check the path" && s.window?.id === view.windowId), [byWindow, byApp]);
  check("  and nothing of a window that's another app's now", elsewhere.code === "none", elsewhere);

  // ---- finding it again ----
  const scrollTo = async (y) => { view = await app.tell({ do: "scrollTo", y }); };
  const find = (things) => a.ask("find", { window: view.windowId, things });
  const [salt] = (await a.ask("know", { window: view.windowId, ...mid(t()["cell.item.2"]) })).things ?? [];
  const still = await find([salt]);
  check("knows a cell, and finds it where it was", salt?.name === "Sea salt" && near(still.found?.[0]?.frame, salt.frame), [salt, still]);
  check("  what's beside it is kept unreadably", salt?.before.length > 0 && !/flour|\$/i.test(JSON.stringify([salt.before, salt.after])), salt);
  await scrollTo(20);
  const [slid, findMs] = await timed(() => find([salt]));
  check(`  after its table scrolled, where it is now (${Math.round(findMs)} ms)`, near(slid.found?.[0]?.frame, { ...salt.frame, y: salt.frame.y - 20 }), [salt.frame, slid]);
  await scrollTo(300);
  const past = await find([salt]);
  check("  scrolled away: not in view", past.found?.[0]?.why === "unseen", past);
  await scrollTo(0);
  check("  and back", near((await find([salt])).found?.[0]?.frame, salt.frame));
  view = await app.tell({ do: "rename" });
  const [rye] = (await a.ask("know", { window: view.windowId, ...mid(t()["cell.item.1"]) })).things ?? [];
  const twins = await find([rye]);
  check("  of two of one name, the one that has its neighbours, or neither", twins.found?.[0]?.why === "unsure" || near(twins.found?.[0]?.frame, rye?.frame), [rye, twins]);
  const wide = (await a.ask("know", { window: view.windowId, rect: t().web })).things ?? [];
  const [webFrom, webTo] = [wide[0]?.frame, wide[1]?.frame];
  check("knows a part of a page by two things in it, apart", wide.length === 2 && webFrom.y !== webTo.y && (await find(wide)).found?.every((f, i) => near(f.frame, wide[i].frame)), wide);
  const box2 = await a.ask("know", { window: view.windowId, ...mid(t().secret) });
  check("  and never a secret box", box2.ok && !box2.things.length, box2);

  // ---- the wheel ----
  const heardFrom = a.events.length;
  await app.tell({ do: "scroll", ...mid(t().table), times: 1 });
  await sleep(500);
  const unfollowed = events(heardFrom, "scrolled").length;
  const following = await a.ask("follow", { windows: [view.windowId] });
  const wheelFrom = a.events.length;
  await app.tell({ do: "scroll", ...mid(t().table), times: 5 });
  await until(() => events(wheelFrom, "scrolled").length > 1, 3000);
  const wheel = events(wheelFrom, "scrolled");
  check("the wheel over a followed window is told: at its first turn and after its last, nothing else", following.ok && !unfollowed && wheel.length >= 2 && wheel.length <= 4 && wheel.every((e) => e.window === view.windowId && Object.keys(e).sort().join() === "event,t,window"), [following, unfollowed, wheel]);
  await a.ask("follow", { windows: [] });
  const endFrom = a.events.length;
  await app.tell({ do: "scroll", ...mid(t().table), times: 1 });
  await sleep(500);
  check("  and nothing once none is followed", !events(endFrom, "scrolled").length, events(endFrom, "scrolled"));
  await scrollTo(0);

  view = await app.tell({ do: "cover" });
  const under = await a.ask("region", { rect: t().text, window: view.windowId });
  check("a window's region while it's covered: its own words, and says so", under.covered === true && under.text.includes("Error 0x80070057") && !under.text.includes("COVER"), under);

  // ---- pictures, while covered, and once the password is shown ----
  view = await app.tell({ do: "showPassword" });
  const shown = await at("password");
  check("a password shown in plain words is still private", shown.element?.secret === true && !("value" in shown.element), shown);
  const shot = await a.ask("picture", { window: view.windowId });
  check("a window's picture, alone", shot.ok && near(shot.rect, view.window) && shot.width === Math.round(view.window.width * shot.scale), { ...shot, image: undefined });
  if (shot.ok) {
    const blanks = Object.fromEntries(["secret", "card", "password", "web.pw", "web.otp"].map((n) => [n, colours(shot, t()[n]).every(grey)]));
    check(`  with every private box painted over (${shot.blanked} things)`, Object.values(blanks).every(Boolean) && shot.blanked >= 5, blanks);
    check("  and the rest as it is", !colours(shot, t().add).every(grey));
    const over = { x: view.cover.x + 30, y: view.cover.y + 30, width: 60, height: 10 };
    check("  and nothing of the window covering it", !colours(shot, over).some(magenta), colours(shot, over));
  }
  const quarter = await a.ask("picture", { window: view.windowId, part: { x: 0, y: 0, width: 0.5, height: 0.5 } });
  check("part of a window", quarter.ok && Math.abs(quarter.rect.width - view.window.width / 2) <= 2 && Math.abs(quarter.rect.height - view.window.height / 2) <= 2, { ...quarter, image: undefined });
  view = await app.tell({ do: "uncover" });
  const read = await a.ask("read", { window: view.windowId });
  check("reads the words in the picture", read.ok && /Add row/i.test(read.text) && /DRAWN/i.test(read.text) && read.lines.length > 5, read.text ?? read);

  const spans = { region: [], picture: [], read: [] };
  for (let i = 0; i < 3; i++) {
    spans.region.push((await timed(() => a.ask("region", { rect: view.window })))[1]);
    spans.picture.push((await timed(() => a.ask("picture", { window: view.windowId })))[1]);
    spans.read.push((await timed(() => a.ask("read", { window: view.windowId })))[1]);
  }

  await a.rules({ pictures: "words" });
  const refused = await a.ask("picture", { window: view.windowId }), words = await a.ask("read", { window: view.windowId });
  check("Words only: no picture, but the words still", refused.code === "words-only" && words.ok && /Add row/i.test(words.text), [refused.code, words.ok]);

  // ---- never read ----
  const banner = startApp(programs.banner, ["--seconds", "60", "--banner", String(view.window.x + 8), String(t().add.y - 8), "260", "44"]);
  const up = await banner.next((l) => l.ready, 0, 10_000);
  await a.rules({ banners: [BANNER] });
  await sleep(300);
  const around = await a.ask("picture", { rect: view.window });
  check("a notification banner is painted over in a picture of the screen", around.ok && !!up && colours(around, up.frame).every(grey), { ...around, image: undefined });
  const listed = (await a.ask("windows")).windows?.find((w) => w.pid === banner.pid);
  check("  listed as private, and nothing in it read", listed?.private === true && listed.title === "" && (await a.ask("region", { rect: up.frame })).private === true, listed);
  banner.child.stdin.end();
  banner.child.kill();

  // as if Accessibility were off: nothing private can be told apart, so a browser is private and no picture is read
  await a.rules({ browsers: [MAIN], blind: true });
  const off = await a.ask("status"), offList = (await a.ask("windows")).windows?.find((w) => w.id === view.windowId), offPicture = await a.ask("picture", { window: view.windowId });
  check("without Accessibility a browser's window is private", off.accessibility === false && (await a.ask("private", { app: MAIN })).private === true && offList?.private === true && offList.title === "" && offPicture.code === "private", [off, offList, offPicture.code]);
  await a.rules({ blind: true });
  const offRegion = await a.ask("region", { rect: view.window }), offRead = await a.ask("read", { window: view.windowId });
  check("  and of any other nothing is read from its picture, which says it's unsure", offRegion.ok && offRegion.text === "" && offRegion.cut === true && offRead.unsure === true && offRead.text === "" && !offRead.lines.length, [offRegion.text.length, offRegion.cut, offRead.unsure, offRead.lines?.length]);

  await a.rules({ private: [MAIN] });
  const hidden = await at("add"), region = await a.ask("region", { rect: view.window }), picture = await a.ask("picture", { window: view.windowId });
  check("a private app: only which app and where", hidden.private === true && !hidden.element && !hidden.window?.title && region.private === true && !region.elements?.length && picture.code === "private", [hidden, { ...region, windows: undefined }, picture.code]);
  check("  and it says so before anyone is asked about it", (await a.ask("private", { app: MAIN, window: view.windowId })).private === true);
  await a.rules({ avoid: ["shop.test"] });
  const avoided = await at("web.heading"), beside = await at("add");
  check("a page of an avoided address isn't read, the rest of the window is", avoided.private === true && !avoided.element && beside.element?.name === "Add row", [avoided, beside]);
  await a.rules();
  check("  and otherwise nothing here is private", (await a.ask("private", { app: MAIN })).private === false);

  // taken for a browser, this app's window can be a private one: by its title, or a badge in its toolbar
  await a.rules({ browsers: [MAIN] });
  const looked = async () => {
    const [asked, hit, words, shot] = [await a.ask("private", { app: MAIN, window: view.windowId }), await at("add"), await a.ask("region", { rect: view.window }), await a.ask("picture", { window: view.windowId })];
    return { private: asked.private, at: { private: hit.private, name: hit.element?.name, title: hit.window?.title }, region: { private: words.private, elements: words.elements?.length, text: words.text?.slice(0, 40) }, picture: shot.code ?? "taken" };
  };
  const nothing = (l) => l.private === true && l.at.private === true && !l.at.name && !l.at.title && l.region.private === true && !l.region.elements && !l.region.text && l.picture === "private";
  view = await app.tell({ do: "title", title: "Orders - Google Chrome (Incognito)" });
  await sleep(300);
  const titled = await looked();
  check("a private browser window by its title: nothing of it is read or pictured", nothing(titled), titled);
  view = await app.tell({ do: "title", title: "Eyes check" });
  view = await app.tell({ do: "incognito", on: true });
  // what a window showed is kept for 2 s
  await sleep(2300);
  const badged = await looked();
  check("  or by a badge in its toolbar", nothing(badged), badged);
  view = await app.tell({ do: "incognito", on: false });
  await sleep(2300);
  const plain = await looked();
  check("  and it's read again once both are gone", plain.private === false && plain.at.name === "Add row" && plain.region.elements > 0 && plain.picture === "taken", plain);
  await a.rules();

  // ---- watch ----
  const watching = await a.ask("watch", { surface: surface() });
  let used = null, busy = null;
  if (check("watches a window", watching.ok, watching)) {
    await sleep(1200);
    let from = a.events.length;
    view = await app.tell({ do: "change" });
    await until(() => events(from, "changed").length);
    await sleep(1500);
    // silence only counts once it's known to speak up
    const speaks = check("says once that something changed", events(from, "changed").length === 1, events(from, "changed"));
    view = await app.tell({ do: "blink", on: true });
    await sleep(1500);
    from = a.events.length;
    await sleep(5000);
    check("says nothing changed while only a caret blinks and a dot ticks", speaks && !events(from, "changed").length, events(from, "changed"));
    view = await app.tell({ do: "blink", on: false });
    await sleep(1200);
    const cpu = () => execFileSync("ps", ["-o", "cputime=", "-p", String(a.child.pid)]).toString().trim().split(":").reduce((all, v) => all * 60 + Number(v), 0);
    const before = cpu();
    from = a.events.length;
    await sleep(10_000);
    used = cpu() - before;
    check(`  nor when nothing changes (${used.toFixed(2)} s of CPU in 10 s)`, speaks && !events(from, "changed").length, events(from, "changed"));
    // something that never stops moving: told at most once a second, and after five seconds only every five
    view = await app.tell({ do: "spin", on: true });
    const spun = performance.now(), busyBefore = cpu();
    from = a.events.length;
    await sleep(6000);
    busy = cpu() - busyBefore;
    await sleep(7000);
    const told = events(from, "changed").map((e) => Math.round(e.t - spun));
    view = await app.tell({ do: "spin", on: false });
    check(`  while something keeps moving, at most once a second (${busy.toFixed(2)} s of CPU in 6 s)`, told.length >= 3 && told.every((at, i) => i === 0 || at - told[i - 1] >= 900), told);
    check("  and less often the longer it goes on", told.filter((at) => at <= 6000).length >= 3 && told.filter((at) => at > 6000).length <= 2, told);
    await sleep(1500);
    from = a.events.length;
    view = await app.tell({ do: "move", dx: -30, dy: -16 });
    await until(() => near(events(from, "moved").at(-1)?.frame, view.window));
    const moved = events(from, "moved");
    check("follows the window as it moves", moved.length >= 1 && moved.length <= 30 && moved.at(-1).window === view.windowId && near(moved.at(-1).frame, view.window), moved);
    from = a.events.length;
    view = await app.tell({ do: "title", title: "Eyes check (renamed)" });
    await until(() => events(from, "window").length);
    check("says when the window's title changes", events(from, "window").some((e) => e.window?.title === "Eyes check (renamed)"), events(from, "window"));
    view = await app.tell({ do: "title", title: "Eyes check" });
    await sleep(600);
    from = a.events.length;
    await click("add");
    await until(() => events(from, "pressed").length);
    const pressed = events(from, "pressed");
    const hears = check("says what was clicked, never a value", pressed.length === 1 && pressed[0].on.name === "Add row" && !("value" in pressed[0].on), pressed);
    from = a.events.length;
    // the click after it is told: by then the one on the password box would have been
    await click("secret");
    await click("add");
    await until(() => events(from, "pressed").length);
    check("  and nothing for a password box", hears && events(from, "pressed").length === 1 && events(from, "pressed")[0].on.name === "Add row", events(from, "pressed"));
    // two windows of one app: the other one is somewhere else, a sheet of the shared one isn't
    const fronts = (from) => events(from, "front").map((e) => e.shared), inFront = async () => (await a.ask("person")).front?.window;
    const goes = async (command, is) => { const at = a.events.length; view = await app.tell(command); await until(() => fronts(at).length, 5000); await sleep(1000); return fronts(at).join() === String(is); };
    const away = await goes({ do: "cover" }, false), other = await inFront();
    check("another window of the same app isn't the shared one, even in front of it", away && other === view.coverId, [away, other]);
    check("  told each time they go there and come back", (await goes({ do: "raise" }, true)) && (await goes({ do: "raise", cover: true }, false)));
    await a.ask("watch", { surface: surface() });
    await sleep(800);
    check("  and when watching began with the other one in front", await goes({ do: "raise" }, true));
    await goes({ do: "raise", cover: true }, false);
    check("  or it's closed", await goes({ do: "uncover" }, true));
    from = a.events.length;
    view = await app.tell({ do: "sheet" });
    await sleep(1500);
    const sheet = await inFront();
    view = await app.tell({ do: "unsheet" });
    await sleep(1000);
    check("  a sheet on the shared window is still that window", sheet === view.windowId && !fronts(from).length, [sheet, view.windowId, fronts(from)]);
    // a popover is a window of its own as well: its app lists no window there, and its main one stays the one under it
    from = a.events.length;
    view = await app.tell({ do: "popover" });
    await sleep(1500);
    const popover = await inFront(), popped = (await a.ask("windows")).windows?.find((w) => w.id === view.popoverId);
    view = await app.tell({ do: "unpopover" });
    await sleep(1000);
    // it has to be an ordinary window of its own there, or this proves nothing
    check("  and so is a popover on it", popped?.layer === 0 && popover === view.windowId && !fronts(from).length, [popped, popover, view.windowId, fronts(from)]);
    view = await app.tell({ do: "cover" });
    await a.ask("watch", { surface: { kind: "window", id: view.coverId, app: MAIN } });
    await sleep(500);
    from = a.events.length;
    const cover = view.coverId;
    view = await app.tell({ do: "uncover" });
    await until(() => events(from, "gone").length);
    check("says when what's shared is closed", events(from, "gone").some((e) => e.window === cover), events(from, "gone"));
    check("stops watching", (await a.ask("unwatch")).ok);
  }

  // ---- record ----
  // a browser's pages are followed while recording, so this app is taken for one
  await a.rules({ browsers: [MAIN] });
  const stepsSince = (from) => events(from, "step").map((e) => e.step);
  const shape = (steps) => JSON.stringify(steps.map((s) => [s.kind, s.on?.name]));
  // a few things, done once while only recording and again while watched too
  const few = async (words) => {
    await sleep(400);
    await click("add");
    await sleep(300);
    await click("supplier");
    await sleep(300);
    view = await app.tell({ do: "type", text: words });
    await sleep(300);
    await click("stock");
    await sleep(400);
    await click("repeat");
    await sleep(900);
  };
  const recording = await a.ask("record", { surface: surface() });
  check("records, keys and all", recording.ok && recording.keys === true, recording);
  let from = a.events.length;
  await few(" z");
  await a.ask("unrecord");
  const alone = stepsSince(from);

  const alongside = await a.ask("watch", { surface: surface() });
  check("watches and records the same window at once", alongside.ok, alongside);
  await a.ask("record", { surface: surface() });
  from = a.events.length;
  await few(" & Co");
  // a password box, a card number by its name and a password shown in plain words
  const boxes = [["secret", "Secret word", "typed-secret-fake"], ["card", "Card number", "typed-card-fake"], ["password", "Password", "typed-shown-fake"]];
  const took = {};
  for (const [box, , words] of boxes) {
    await click(box);
    await sleep(300);
    view = await app.tell({ do: "type", text: words });
    took[box] = view.took === true;
    await sleep(300);
    await click("stock");
    await sleep(500);
  }
  await click("command");
  await sleep(400);
  view = await app.tell({ do: "scroll", ...mid(t().table), times: 3 });
  await sleep(1200);
  view = await app.tell({ do: "key", keys: "cmd+s" });
  await sleep(400);
  view = await app.tell({ do: "page" });
  // the page is looked at a few times a second, and what a window showed is kept a moment
  await sleep(2600);
  const done = await a.ask("unrecord");
  const steps = stepsSince(from);
  const step = (test) => steps.find(test);
  const added = step((s) => s.kind === "click" && s.on?.name === "Add row");
  check("a button click", !!added, steps);
  // where it was, as fractions of the window that's recorded, which is what the pictures show
  const place = { x: (t().add.x - view.window.x) / view.window.width, y: (t().add.y - view.window.y) / view.window.height, width: t().add.width / view.window.width, height: t().add.height / view.window.height };
  check("  and where it was in its window", !!added?.on.part && Object.keys(place).every((k) => Math.abs(added.on.part[k] - place[k]) <= 0.01), [added?.on.part, place]);
  check("typing, as what the box said at the end", !!step((s) => s.kind === "fill" && s.on?.name === "Supplier" && s.text === "Hollis Mill z & Co"), steps.filter((s) => s.kind === "fill"));
  for (const [box, name] of boxes) {
    // without this, "only that it was filled in" would pass with nothing typed at all
    check(`  ${name}: the typing arrived there`, took[box]);
    const fills = steps.filter((s) => s.kind === "fill" && s.on?.name === name);
    check(`  ${name}: one fill that says only that, and where`, took[box] && fills.length === 1 && fills[0].secret === true && !!fills[0].on.part && ["text", "keys", "before", "after"].every((k) => !(k in fills[0])), fills);
  }
  check("a tick box", !!step((s) => s.on?.name === "Repeat weekly"), steps);
  check("a menu command (a stand-in: a real menu would take this Mac's input)", !!step((s) => s.on?.name === "Export as PDF…" && s.on.role === "menu item"), steps);
  const scrolls = steps.filter((s) => s.kind === "scroll");
  check("scrolling as one step", scrolls.length === 1 && scrolls[0].direction === "down", scrolls);
  check("a shortcut", !!step((s) => s.kind === "key" && s.keys === "cmd+s"), steps.filter((s) => s.kind === "key"));
  const opened = step((s) => s.kind === "open");
  check("a page opened, without its query", !!opened && JSON.stringify(opened).includes("https://shop.test/receipts") && !JSON.stringify(opened).includes("zzz"), opened ?? steps);
  check("in order, and ends", done.ok && steps.every((s, i) => i === 0 || s.at >= steps[i - 1].at), [done, steps.map((s) => s.at)]);
  check("while watched: changed and pressed still come", alongside.ok && events(from, "changed").length > 0 && events(from, "pressed").length > 0, [events(from, "changed").length, events(from, "pressed").length]);
  check("  and the steps are the same as without", alongside.ok && shape(steps.slice(0, alone.length)) === shape(alone), [shape(alone), shape(steps.slice(0, alone.length))]);

  // ending one leaves the other going: first the watch alone, then a recording alone
  from = a.events.length;
  view = await app.tell({ do: "change" });
  await sleep(2500);
  check("  ending the recording leaves the watch going", alongside.ok && events(from, "changed").length > 0 && !events(from, "step").length, events(from, "changed"));
  await a.ask("record", { surface: surface() });
  await a.ask("unwatch");
  from = a.events.length;
  await sleep(400);
  await click("add");
  await sleep(300);
  // answers once the last step was told: a click is held a moment in case a second makes it a double click
  await a.ask("unrecord");
  check("  and ending the watch leaves the recording going", alongside.ok && stepsSince(from).some((s) => s.on?.name === "Add row") && !events(from, "pressed").length, stepsSince(from));

  // a click that makes its own window another size (a zoom button, a sidebar's): where it was is where it was clicked,
  // in the window as it was then, though the window has another size by the time the button is let go
  await a.ask("record", { surface: surface() });
  from = a.events.length;
  await sleep(400);
  const clicked = mid(t().add), size = { width: view.window.width, height: view.window.height };
  const then = { x: (t().add.x - view.window.x) / size.width, y: (t().add.y - view.window.y) / size.height, width: t().add.width / size.width, height: t().add.height / size.height };
  await app.tell({ do: "down", ...clicked });
  view = await app.tell({ do: "resize", width: size.width - 170, height: size.height });
  const smaller = view.window.width < size.width - 100;
  await sleep(300);
  await app.tell({ do: "up", ...clicked });
  await sleep(300);
  await a.ask("unrecord");
  const own = stepsSince(from).find((s) => s.kind === "click");
  check("  a click that changes its window's size is where it was clicked", smaller && !!own?.on.part && Object.keys(then).every((k) => Math.abs(own.on.part[k] - then[k]) <= 0.01), [smaller, own?.on.part, then]);
  view = await app.tell({ do: "resize", ...size });
  await a.rules();

  // ---- an app that hangs ----
  // woken again by a second process too, should this one die meanwhile
  spawn("sh", ["-c", `sleep 12; kill -CONT ${app.pid}`], { detached: true, stdio: "ignore" }).unref();
  process.kill(app.pid, "SIGSTOP");
  const [stuck, hangAt] = await timed(() => at("add"));
  const [stuckRegion, hangRegion] = await timed(() => a.ask("region", { rect: view.window }));
  process.kill(app.pid, "SIGCONT");
  check(`a hung app: bounded and busy (${Math.round(hangAt)} and ${Math.round(hangRegion)} ms)`, hangAt < 3000 && hangRegion < 4000 && (stuck.busy === true || stuck.code === "busy") && stuckRegion.code !== "no-answer", [stuck, stuckRegion]);
  await sleep(2500);
  const back = await a.ask("at", mid(t().add));
  check("  and answers again once the app does", back.element?.name === "Add row", back);

  // two helpers at once can't both take pictures, so this one ends before the bridge's begins
  endChildren(a.child.pid);
  const ended = new Promise((r) => a.child.once("exit", r));
  a.child.stdin.end();
  await Promise.race([ended, sleep(3000)]);

  // ---- through the Mac app's bridge ----
  const eyes = bridge(() => ({ secret: [], private: [], own: [], avoid: [], only: [...pids] }));
  // one after another: each has a time limit of its own, and this Mac may be busy
  const through = [await eyes.status(), await eyes.windows(), await eyes.at(mid(t().save)), await eyes.region(view.window), await eyes.picture({ window: view.windowId, max: 800 }), await eyes.text(), await eyes.isPrivate({ app: MAIN })];
  const [s, w, hit, words2, small, sel, secretive] = through;
  check("the bridge gets all of it", s.screen && w.windows?.some((x) => x.id === view.windowId) && hit.element?.name === "Save draft" && words2.text.includes("Order 1042") && small.ok && sel.ok && secretive === false, [s, w.ok, hit, words2.ok, small.ok, sel, secretive]);
  const bridged = [...raw];
  for (const c of started) if (c.spawnfile === bin) endChildren(c.pid);
  eyes.stop();

  // ---- nothing secret, and an end ----
  const said = bridged.join("\n");
  check("no private words in anything a helper ever printed", !SECRETS.some((x) => said.includes(x)), SECRETS.filter((x) => said.includes(x)));
  const ms = (x) => `${Math.round(median(x))} ms`;
  console.log(`medians: at ${ms(times)} (30 points), region ${ms(spans.region)}, picture ${ms(spans.picture)}, read ${ms(spans.read)}${used === null ? "" : `; watching: ${used.toFixed(2)} s of CPU in 10 s with nothing changing, ${busy.toFixed(2)} s in 6 s while something moves`}`);
} catch (e) {
  failed++;
  console.log(`FAIL ${e.message}`);
} finally {
  cleanup();
}
console.log(failed ? `${failed} failed` : "All good.");
process.exit(failed ? 1 : 0);
