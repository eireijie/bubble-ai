// Stands where the Mac app expects bubble-eyes or bubble-hands, and runs the real one behind it. The app has no other
// way to them, so nothing it asks can be about anything but the throwaway app, and nothing about anything else
// comes back: bubble-eyes is told only that app exists (`only` in its rules, which also makes its pictures of just
// that app's windows), what's asked about anything else is answered here with "nothing there", and an answer or
// event that names anything else is dropped. What it refused and what it dropped is written down for the test.
//   node guard.cjs eyes|hands <the real helper> <the app's log> <its bundle id> <where to write down>
const { spawn } = require("node:child_process");
const fs = require("node:fs");

const [kind, bin, log, bundle, report] = process.argv.slice(2);
const note = (what) => fs.appendFileSync(report, `${JSON.stringify({ kind, at: Date.now(), ...what })}\n`);
const read = () => { try { return fs.readFileSync(log, "utf8").trim().split("\n"); } catch { return []; } };
const value = (key) => read().find((l) => l.startsWith(`${key} `))?.slice(key.length + 1) ?? "";
const pid = () => Number(value("pid") || 0), window = () => Number(value("window") || 0);
const bounds = () => { const [x, y, width, height] = (value("bounds") || "0 0 0 0").split(" ").map(Number); return { x, y, width, height }; };
const inside = (r, x, y) => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;
const within = (r, o) => inside(o, r.x, r.y) && inside(o, r.x + r.width, r.y + r.height);
const isIt = (n) => window() > 0 && n === window();

const helper = spawn(bin, [], { stdio: ["pipe", "pipe", "inherit"] });
const say = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const pass = (r) => helper.stdin.write(`${JSON.stringify(r)}\n`);
/** what each request passed on was, for its answer */
const asked = new Map();
let ruled = false;

/** What bubble-eyes says when there's nothing there; undefined when the request may go on. */
function eyesRefuse(r) {
  if (!ruled) return { ok: false, code: "no-rules", error: "Not in this test." };
  switch (r.op) {
    case "status": case "windows": case "unwatch": case "unrecord": case "person": return undefined;
    case "private": return r.app === bundle && (r.window === undefined || isIt(r.window)) ? undefined : { ok: true, private: true };
    // of a whole screen too: with `only`, that's made of this app's windows and nothing else
    case "picture": case "read": return r.window === undefined || isIt(r.window) ? undefined : { ok: false, code: "gone", error: "Not in this test." };
    case "region": return isIt(r.window) || (r.window === undefined && r.rect && within(r.rect, bounds())) ? undefined : { ok: true, text: "", elements: [], windows: [], readBy: "app" };
    case "at": return inside(bounds(), r.x, r.y) ? undefined : { ok: true, sure: 0, up: 0 };
    case "text": return undefined;
    // teaching a task: the clicks and keys of whoever shows it. With `only` in its rules bubble-eyes hears those of
    // the throwaway app's own process and no other's, so nobody's typing on this Mac can be in it
    case "record": case "watch": return r.surface?.kind === "window" && isIt(Number(r.surface.id)) ? undefined : { ok: false, code: "gone", error: "Not in this test." };
    default: return { ok: false, code: "none", error: "Not in this test." };
  }
}
function handsRefuse(r) {
  if (r.op === "status" || r.op === "ask") return r.op === "ask" ? { ok: true, accessibility: true } : undefined;
  if (r.op === "apps") return { ok: true, apps: pid() ? [{ app: bundle, pid: pid(), name: "Flour Desk", blocked: false, front: false }] : [] };
  return r.app === bundle && Array.isArray(r.allowed) && r.allowed.join() === bundle ? undefined : { ok: false, code: "blocked", error: "Not in this test." };
}

/** What an answer or event names that isn't the throwaway app or its window ("window", say, never which one), or null. */
function foreign(m) {
  const p = m.pid ?? m.front?.pid;
  const w = typeof m.window === "number" ? m.window : m.window?.id;
  const app = typeof m.app === "string" && m.app.includes(".") ? m.app : m.app?.id;
  if (p !== undefined && p !== pid()) return "a process";
  if (w !== undefined && w !== window()) return `a window: ${typeof w === "number" ? w : typeof w}, not ${window()}`;
  if (app !== undefined && app !== bundle) return "an app";
  return kind === "eyes" && (m.windows ?? []).some((x) => (x.pid !== undefined ? x.pid !== pid() : !isIt(x.id ?? x))) ? "a list of windows" : null;
}

const lines = (stream, take) => {
  let buf = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buf += chunk;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.trim()) take(line);
    }
  });
};

lines(process.stdin, (line) => {
  const r = JSON.parse(line);
  if (kind === "eyes" && r.op === "rules") {
    // whatever the app says is private, only the throwaway app is there to see
    ruled = true;
    asked.set(r.id, "rules");
    return pass({ ...r, only: pid() ? [pid()] : [] });
  }
  const no = kind === "eyes" ? eyesRefuse(r) : handsRefuse(r);
  if (no) {
    if (r.op !== "apps" && r.op !== "ask") note({ refused: r.op });
    return say({ id: r.id, ...no });
  }
  asked.set(r.id, `${r.op}${r.display !== undefined ? " display" : ""}`);
  pass(r);
});
lines(helper.stdout, (line) => {
  const m = JSON.parse(line);
  const op = m.id === undefined ? null : asked.get(m.id);
  asked.delete(m.id);
  const other = foreign(m);
  if (other) {
    note({ dropped: `${m.event ?? op ?? "answer"} (${other})` });
    if (m.id !== undefined) say({ id: m.id, ok: false, code: "failed", error: "Not in this test." });
    return;
  }
  // each step the hands really took, and each picture of a whole screen, to be looked at afterwards
  if (kind === "hands" && op && !["status", "look", "about"].includes(op)) note({ done: op, ok: m.ok });
  if (op === "picture display" && m.image) { const file = `${report}.${m.id}.${Date.now()}.jpg`; fs.writeFileSync(file, Buffer.from(m.image, "base64")); note({ picture: file, rect: m.rect, width: m.width, height: m.height }); }
  if (m.event) note({ event: m.event });
  if (kind === "eyes" && m.ok && op && /^(region|read|picture|watch)/.test(op)) note({ saw: op });
  process.stdout.write(`${line}\n`);
});
const end = () => { try { helper.kill(); } catch {} process.exit(0); };
process.stdin.on("end", () => helper.stdin.end());
helper.on("exit", (code) => process.exit(code ?? 0));
for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, end);
