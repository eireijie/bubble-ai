// What this computer keeps from Bubble AI, and the list of what it saw and did. Both are kept here and
// never given to the hub's page: a page may make the rules stricter at once, and the app asks before
// they get looser (desktop-settings.cjs).
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { shown } = require("./final-step.cjs");
const { RELEASE, BETA } = require("./identity.cjs");

const MAX_APPS = 100;
const KEPT_MS = 30 * 24 * 60 * 60_000;
const MAX_BYTES = 1_000_000;
const MAX_ENTRIES = 2000;
/** The same thing noted again within this isn't written twice. */
const AGAIN_MS = 10_000;

const APP_ID = /^[^\s\p{C}]{1,255}$/u;
const isApp = (a) => !!a && typeof a.id === "string" && APP_ID.test(a.id);
const ourApp = (id) => [RELEASE.bundleId, BETA.bundleId].some((ours) => id === ours || id.startsWith(`${ours}.`));

/** "host" or "host:port", as the helpers compare them, from an address however it's written. */
function hostOf(address) {
  if (typeof address !== "string" || !address) return null;
  try {
    return new URL(address.includes("://") ? address : `http://${address}`).host.replace(/^\[([^\]]*)\]/, "$1") || null;
  } catch {
    return null;
  }
}

const run = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 5000 }, (err, out) => (err ? reject(err) : resolve(String(out).trim())));
  });

// the name as Finder shows it, in the person's language
const NAME_SCRIPT = `ObjC.import("Foundation"); function run(argv) { return ObjC.unwrap($.NSFileManager.defaultManager.displayNameAtPath(argv[0])); }`;

/** A Mac app's bundle id and name. */
async function describeApp(app, exec = run) {
  const id = await exec("plutil", ["-extract", "CFBundleIdentifier", "raw", path.join(app, "Contents", "Info.plist")]);
  const name = await exec("osascript", ["-l", "JavaScript", "-e", NAME_SCRIPT, app]).catch(() => "");
  return { id, name: (name || path.basename(app)).replace(/\.app$/i, "") };
}

/**
 * `own()` gives this app's pids, `hosts()` Bubble AI's own addresses, `chooseApps(asker)` the paths
 * picked in the system's app chooser, `appIcon(path)` the app's icon (app.getFileIcon), and `file` is
 * where the list is kept. `onChange` hears "settings", "seen", or "icons" (only a picture for the list came).
 */
function createPrivacy({ config, save, platform = process.platform, file, own, hosts, chooseApps, describeApp: describe = describeApp, appIcon, now = Date.now, log = () => {} }) {
  const watchers = new Set();
  const changed = (what) => {
    for (const fn of watchers) fn(what);
  };

  // --- never seen, and pictures -------------------------------------------------------------------
  const apps = () =>
    (Array.isArray(config.privateApps) ? config.privateApps.filter(isApp) : []).map((a) => ({ id: a.id, name: shown(a.name, 80) || a.id, path: typeof a.path === "string" ? a.path : "" }));
  /** Whether both settings are as this app writes them (or not set at all). */
  const understood = () =>
    [undefined, "send", "words"].includes(config.pictures) && (config.privateApps === undefined || (Array.isArray(config.privateApps) && config.privateApps.every(isApp)));
  /** Words only unless it's plainly to send (nothing set is): a file that can't be understood never means pictures. */
  const pictures = () => (understood() && config.pictures !== "words" ? "send" : "words");

  /** Writing the list back drops what couldn't be understood: pictures stay as they were, never looser. */
  function writeApps(list) {
    if (pictures() === "words") config.pictures = "words";
    config.privateApps = list;
    save();
    changed("settings");
  }

  let choosing = false;
  async function addApp(asker) {
    if (platform !== "darwin" || choosing) return;
    choosing = true;
    try {
      for (const chosen of (await chooseApps(asker)) ?? []) {
        const found = await describe(chosen).catch((e) => log(`privacy: ${e.message}`));
        const list = apps();
        if (!isApp(found) || ourApp(found.id) || list.some((a) => a.id === found.id) || list.length >= MAX_APPS) continue;
        writeApps([...list, { id: found.id, name: shown(found.name, 80) || found.id, path: chosen }]);
      }
    } finally {
      choosing = false;
    }
  }

  function removeApp(id) {
    const list = apps();
    if (list.some((a) => a.id === id)) writeApps(list.filter((a) => a.id !== id));
  }

  function setPictures(value) {
    if (value !== "send" && value !== "words") return;
    // "send" is a choice made now: what couldn't be understood in the list is left behind, so it holds
    if (value === "send" && config.privateApps !== undefined) config.privateApps = apps();
    config.pictures = value;
    save();
    changed("settings");
  }

  /** path → the icon's data: address; null while it's being made, or when it can't be. */
  const icons = new Map();
  function icon(app) {
    if (!app || !appIcon) return null;
    if (!icons.has(app)) {
      icons.set(app, null);
      Promise.resolve()
        .then(() => appIcon(app))
        .then((image) => {
          if (!image || image.isEmpty?.()) return;
          icons.set(app, image.toDataURL());
          changed("icons");
        })
        .catch((e) => log(`privacy: ${e.message}`));
    }
    return icons.get(app);
  }

  // --- what Bubble saw and did --------------------------------------------------------------------
  /** Every field one cleaned line; null for anything that isn't a note. An app or how may be left out. */
  function entry(raw) {
    const { agent, what, app, text, how } = raw ?? {};
    if ((what !== "saw" && what !== "did") || [agent, text].some((v) => typeof v !== "string") || [app, how].some((v) => v != null && typeof v !== "string")) return null;
    const e = { agent: shown(agent, 80), what, app: shown(app ?? "", 80), text: shown(text, 160), how: shown(how ?? "", 40) };
    return e.agent && e.text ? e : null;
  }

  /** The list as written, oldest first, without what's over 30 days old. A broken line is skipped. */
  function lines() {
    let all = "";
    try {
      all = fs.readFileSync(file, "utf8");
    } catch {}
    const since = now() - KEPT_MS;
    const kept = [];
    for (const line of all.split("\n")) {
      try {
        const raw = JSON.parse(line);
        const e = entry(raw);
        if (e && Number.isFinite(raw.at) && raw.at >= since) kept.push({ at: raw.at, ...e });
      } catch {}
    }
    return kept;
  }

  let size = 0;
  /** Drop what's too old, then the oldest while it's too big (to well under, so it isn't at every note). Written anew and renamed. */
  function trim() {
    if (!fs.existsSync(file)) return;
    const kept = lines().map((e) => `${JSON.stringify(e)}\n`);
    let bytes = kept.reduce((n, line) => n + Buffer.byteLength(line), 0);
    let from = 0;
    if (bytes > MAX_BYTES) while (bytes > MAX_BYTES * 0.8) bytes -= Buffer.byteLength(kept[from++]);
    try {
      fs.writeFileSync(`${file}.tmp`, kept.slice(from).join(""), { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
      size = bytes;
    } catch (e) {
      log(`privacy: ${e.message}`);
    }
  }

  /** What was written lately → when, so the same thing over and over is one line. */
  const recent = new Map();
  /**
   * Add to the list. Callers write sentences like "Read Monthly sales in Safari": the window's title and
   * the app, nothing from inside the window.
   */
  function note(what) {
    const e = entry(what);
    if (!e) return;
    const at = now();
    const key = JSON.stringify(e);
    for (const [k, t] of recent) if (at - t >= AGAIN_MS) recent.delete(k);
    if (recent.has(key)) return;
    recent.set(key, at);
    const line = `${JSON.stringify({ at, ...e })}\n`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, line, { mode: 0o600 });
    } catch (err) {
      return log(`privacy: ${err.message}`);
    }
    size += Buffer.byteLength(line);
    if (size > MAX_BYTES) trim();
    changed("seen");
  }

  function clear() {
    try {
      fs.rmSync(file, { force: true });
    } catch (e) {
      log(`privacy: ${e.message}`);
    }
    size = 0;
    recent.clear();
    changed("seen");
  }

  trim();
  return {
    /** bubble-eyes' `rules` request (docs/everywhere.md). Passwords and the like are the helper's own list. */
    rules: () => ({
      op: "rules",
      private: [...new Set(apps().map((a) => a.id))],
      own: own().filter((pid) => Number.isInteger(pid) && pid > 0),
      avoid: hosts().map(hostOf).filter(Boolean),
      pictures: pictures(),
    }),
    addApp,
    removeApp,
    setPictures,
    /** For Settings. Only a Mac can look into apps, so only there is there a list of apps never seen. */
    state: () => ({
      apps: platform === "darwin" ? apps().map(({ id, name, path: at }) => ({ id, name, icon: icon(at) })) : null,
      pictures: pictures(),
    }),
    note,
    /** Newest first, each with an id of its own. */
    entries: () => lines().map((e, i) => ({ id: `${e.at}.${i}`, ...e })).reverse().slice(0, MAX_ENTRIES),
    clear,
    onChange(fn) {
      watchers.add(fn);
      return () => watchers.delete(fn);
    },
  };
}

module.exports = { createPrivacy, describeApp };
