// One bubble-sound (native/sound) as the Mac app talks to it: requests down its stdin, the sound up its stdout,
// what happened and its answers up fd 3. It says only what it's asked and heard; sound.cjs decides.
const childProcess = require("node:child_process");

/** How long it may take to list the windows. */
const ANSWER_MS = 4000;
const MAX_LINE = 1024 * 1024;
const FAULTS = new Set(["permission", "old", "stopped", "failed"]);

const whole = (list) => (Array.isArray(list) ? list.filter(Number.isInteger) : []);

/**
 * Null when it couldn't be started. `onSound(bytes)`: 16 kHz mono 16-bit PCM; `onHearing(on)`: it began or
 * stopped taking sound; `onFault(code)`: it says why it can't go on; `onGone()`: it ended by itself. Nothing is
 * heard after `end()`.
 */
function startHelper({ helper, spawn = childProcess.spawn, log = () => {}, onSound, onHearing, onFault, onGone }) {
  let child;
  try {
    // what macOS itself writes about a stream goes nowhere: it writes a line a second
    child = spawn(helper, [], { stdio: ["pipe", "pipe", "ignore", "pipe"] });
  } catch (e) {
    log(`sound: couldn't run (${e.code ?? "error"})`);
    return null;
  }
  let over = false;
  let ids = 0;
  const waiting = new Map();
  const answer = (id, value) => {
    const w = waiting.get(id);
    if (!w) return;
    waiting.delete(id);
    clearTimeout(w.timer);
    w.resolve(value);
  };
  function finish() {
    over = true;
    for (const id of [...waiting.keys()]) answer(id, null);
  }
  function gone(why) {
    if (over) return;
    finish();
    log(`sound: the helper ${why}`);
    onGone();
  }
  child.on("error", (e) => gone(`couldn't run (${e.code ?? "error"})`));
  // "close", not "exit": what it said last on fd 3 has been read by then
  child.on("close", () => gone("stopped"));
  child.stdin.on("error", () => {});
  child.stdout.on("error", () => {});
  child.stdout.on("data", (data) => { if (!over) onSound(data); });
  let buffered = "";
  child.stdio[3].on("error", () => {});
  child.stdio[3].on("data", (data) => {
    buffered += data;
    for (let end; !over && (end = buffered.indexOf("\n")) >= 0; ) {
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m?.type === "error") onFault(FAULTS.has(m.code) ? m.code : "failed");
      else if (m?.type === "hearing") onHearing(m.on === true);
      else if (Number.isInteger(m?.id)) {
        const windows = (Array.isArray(m.windows) ? m.windows : []).filter((w) => Number.isInteger(w?.id) && Number.isInteger(w?.pid));
        answer(m.id, { windows, browsers: whole(m.browsers) });
      }
    }
    if (buffered.length > MAX_LINE) buffered = "";
  });
  const write = (request) => {
    try { child.stdin.write(`${JSON.stringify(request)}\n`); } catch {}
  };

  return {
    /** Take the sound of these apps and no others; none stops it. */
    apps: (pids) => write({ op: "apps", pids }),
    /** `{ windows: [{id, pid}], browsers: [pid] }` of these apps, or null when it can't say. */
    windows(pids) {
      if (over) return Promise.resolve(null);
      const id = ++ids;
      return new Promise((resolve) => {
        const timer = setTimeout(() => answer(id, null), ANSWER_MS);
        timer.unref?.();
        waiting.set(id, { resolve, timer });
        write({ op: "windows", id, pids });
      });
    },
    /** At once: what it has on its way is never read. */
    end() {
      finish();
      try { child.stdin.end(); } catch {}
      try { child.kill("SIGKILL"); } catch {}
    },
  };
}

module.exports = { startHelper, ANSWER_MS };
