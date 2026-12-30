// Calls listen on this Mac: the page sends the microphone's sound, the bubble-listen helper
// (native/listen) turns it into words, and the words go back to the page. One helper per call,
// restarted once if it dies. Nothing here leaves the computer.
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

/** Where the helper is, or null when this build or computer has none (then calls listen other ways). */
function helperPath({ platform = process.platform, resourcesPath = process.resourcesPath, packaged = false, exists = fs.existsSync } = {}) {
  if (platform !== "darwin") return null;
  const file = packaged && resourcesPath ? path.join(resourcesPath, "listen", "bubble-listen") : path.join(__dirname, "..", "build", "listen", "bubble-listen");
  return exists(file) ? file : null;
}

/**
 * The second ear: a better model that hears what was said once more at a pause (native/listen/ear.h), or
 * null without its files. For now only a build run from source has them, from the folder in
 * LIVE_LISTEN_FILES: how they'd reach everyone's Mac isn't decided.
 */
function earFiles({ platform = process.platform, arch = process.arch, packaged = false, env = process.env, exists = fs.existsSync } = {}) {
  // never from the environment in the real app: it's a library that gets loaded and run
  if (platform !== "darwin" || arch !== "arm64" || packaged || !env.LIVE_LISTEN_FILES) return null;
  const lib = path.resolve(env.LIVE_LISTEN_FILES, "libtranscribe.dylib");
  const model = path.resolve(env.LIVE_LISTEN_FILES, "cohere-transcribe-2.0-nano-Q4_K_M.gguf");
  return exists(lib) && exists(model) ? { lib, model } : null;
}

/** 100 ms of 16 kHz PCM is 3200 bytes; anything near this limit is not a microphone. */
const MAX_CHUNK = 64_000;
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
/** The words are settled at a pause this short, so whoever answers can begin on them while it becomes certain. */
const PAUSE = ["--pause-ms", "200", "--control"];
const EVENTS = new Set(["ready", "partial", "pause", "resume", "final", "error", "needs-language"]);
const DIED = "Listening stopped unexpectedly. Call again to carry on.";

/**
 * `pauses`: told at a short pause too, and hears what wasn't sent yet as one (calls). Whoever only collects what was
 * said wants whole turns. `ear`: the second ear's files, for calls.
 * @param {{ helper: string | null, pauses?: boolean, send: (event: object) => void, ear?: () => { lib: string, model: string } | null, spawn?: typeof childProcess.spawn, log?: (line: string) => void }} o
 */
function createListenBridge({ helper, pauses = true, send, ear = () => null, spawn = childProcess.spawn, log = () => {} }) {
  /** @type {{ id: number, language: string, child: any, restarts: number, over: boolean } | null} */
  let call = null;
  let lastId = 0;

  function launch(c) {
    let child;
    // started again because it died: without the second ear, in case that was why
    const second = !pauses || c.restarts ? null : ear();
    const args = [...(c.language ? ["--language", c.language] : []), ...(pauses ? PAUSE : []), ...(second ? ["--ear-lib", second.lib, "--ear-model", second.model] : [])];
    try {
      child = spawn(helper, args, { stdio: ["pipe", "pipe", "pipe", ...(pauses ? ["pipe"] : [])] });
    } catch (e) {
      log(`listen: ${e.message}`);
      return died(c, null);
    }
    c.child = child;
    let buffered = "";
    child.stdout.setEncoding?.("utf8");
    child.stdout.on("data", (data) => {
      buffered += data;
      for (let end; (end = buffered.indexOf("\n")) >= 0; ) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (call !== c || !event || !EVENTS.has(event.type)) continue;
        // it said why it can't go on: it isn't restarted, and nothing more is said after it
        if (event.type === "error" || event.type === "needs-language") c.over = true;
        send({ ...event, id: c.id });
      }
    });
    child.stderr?.on("data", (data) => log(`listen: ${String(data).trim().slice(0, 500)}`));
    // writing to a helper that just exited is reported by its exit, not here
    child.stdin.on("error", () => {});
    child.stdio?.[3]?.on("error", () => {});
    child.on("error", (e) => { log(`listen: ${e.message}`); died(c, child); });
    child.on("exit", (code, signal) => { log(`listen: helper exited (${signal ?? code})`); died(c, child); });
  }

  function died(c, child) {
    // "error" and "exit" can both fire for one helper; a stopped or replaced call ignores both
    if (call !== c || c.child !== child) return;
    c.child = null;
    if (!c.over && c.restarts < 1) {
      c.restarts++;
      return launch(c);
    }
    call = null;
    if (!c.over) send({ type: "error", code: "died", message: DIED, id: c.id });
  }

  function end(c) {
    const child = c.child;
    c.child = null;
    if (!child) return;
    try { child.stdin.end(); } catch {}
    // closing stdin is enough; one that hangs anyway is not left behind
    const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
    timer.unref?.();
    child.once("exit", () => clearTimeout(timer));
  }

  function stop(id) {
    if (!call || (id !== undefined && call.id !== id)) return;
    const c = call;
    call = null;
    end(c);
  }

  return {
    available: () => !!helper,
    /** A new call replaces the one before: a window has one microphone. */
    start(options) {
      if (!helper) return null;
      stop();
      const language = typeof options?.language === "string" && LANGUAGE.test(options.language) ? options.language : "";
      const c = (call = { id: ++lastId, language, child: null, restarts: 0, over: false });
      launch(c);
      return { id: c.id };
    },
    /** Resolves once the helper has taken the sound, so a slow helper slows the sender instead of filling memory. */
    audio(id, bytes) {
      const child = call && call.id === id ? call.child : null;
      const size = bytes?.byteLength;
      if (!child || !size || size > MAX_CHUNK) return Promise.resolve(false);
      const data = ArrayBuffer.isView(bytes) ? Buffer.from(bytes.buffer, bytes.byteOffset, size) : Buffer.from(bytes);
      return new Promise((resolve) => child.stdin.write(data, (error) => resolve(!error)));
    },
    /** What was heard so far has been sent, or was nothing: what comes next is heard on its own. */
    sent(id) {
      if (call && call.id === id) call.child?.stdio?.[3]?.write("\n");
    },
    stop,
    /** The window reloaded, closed or crashed. `why`, when the page is still there to hear it. */
    stopAll(why) {
      if (!call) return;
      const id = call.id;
      stop();
      if (why) send({ type: "error", code: "closed", message: why, id });
    },
  };
}

module.exports = { createListenBridge, helperPath, earFiles, MAX_CHUNK };
