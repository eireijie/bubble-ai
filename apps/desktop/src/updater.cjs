const { envVar } = require("./env.cjs");
const { desktopVersion } = require("./version.cjs");
// Keeping the desktop app up to date from GitHub releases, without code signing.
//
// electron-updater's Mac half (Squirrel.Mac) only installs updates signed by the same Apple
// developer as the running app, and Bubble AI's builds are signed ad hoc for now, so the app does it
// itself: find the newest `desktop-v*` release, download this platform's build, check it against
// the digest GitHub publishes, and swap it in when you restart (or quit) Bubble AI. While one waits for
// that, it keeps looking, so the restart goes to the newest.
//
//   Mac      Bubble-AI-mac-<arch>.zip      unzip, replace the .app, open it again
//   Windows  Bubble-AI-win-x64.exe         once Bubble AI and its programs have stopped, run the installer silently
//   Linux    Bubble-AI-linux-x86_64.AppImage  replace the AppImage you ran (download and install a newer .deb manually)
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const { GITHUB_REPO, GITHUB_URL } = require("./repo.cjs");
const { startScript, ps } = require("./win-script.cjs");
const { identity } = require("./identity.cjs");
const NAME = identity.name;
// BUBBLE_UPDATE_FEED points a build at another list of releases (for trying an update locally)
const RELEASES = envVar("UPDATE_FEED", process.env) ?? `https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=30`;
const FIRST_CHECK_MS = 30_000;
const EVERY_MS = 6 * 60 * 60_000;
const INSTALL_SPAWN_MS = 5_000;

/** -1, 0 or 1, like a sort comparator, for x.y.z versions; "0.2.0-beta.3" comes before "0.2.0" and after "0.2.0-beta.2". */
function compareVersions(a, b) {
  const parts = (v) => {
    const [main, pre] = String(v).split("-");
    return [...main.split(".").map((n) => parseInt(n, 10) || 0), 0, 0, 0].slice(0, 3).concat(pre === undefined ? Infinity : parseInt(pre.replace(/^\D+/, ""), 10) || 0);
  };
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < 4; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  return 0;
}

/** The release file this computer installs, or null when this kind of install can't update itself. */
function assetName(platform = process.platform, arch = process.arch, env = process.env, files = identity.files) {
  if (platform === "darwin") return `${files}-mac-${arch === "x64" ? "x64" : "arm64"}.zip`;
  if (platform === "win32") return `${files}-win-x64.exe`;
  if (platform === "linux" && env.APPIMAGE) return `${files}-linux-x86_64.AppImage`;
  return null;
}

/**
 * The newest published release newer than `current` that has a build for this computer. The released app never
 * takes a pre-release or a beta; Bubble Beta only takes betas, which are published as pre-releases.
 */
function pickUpdate(releases, current, name, who = identity) {
  let best = null;
  for (const r of releases || []) {
    if (r.draft || (r.prerelease && !who.beta)) continue;
    const m = who.tag.exec(r.tag_name || "");
    if (!m || compareVersions(m[1], current) <= 0) continue;
    const asset = (r.assets || []).find((a) => a.name === name);
    if (!asset) continue;
    if (!best || compareVersions(m[1], best.version) > 0)
      best = { version: m[1], notes: r.body || "", page: r.html_url, url: asset.browser_download_url, size: asset.size, digest: asset.digest || null };
  }
  return best;
}

/** sha256 of a file, as GitHub writes asset digests ("sha256:<hex>"). */
function fileDigest(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file).on("data", (d) => h.update(d)).on("end", () => resolve(`sha256:${h.digest("hex")}`)).on("error", reject);
  });
}

/**
 * Download a release file to `dest` and check it: exactly `size` bytes, and the sha256 `digest`
 * GitHub publishes. A build without a digest isn't installed, since nothing else vouches for it.
 * Anything wrong (a write error, a short or long file, another digest) throws and removes the file.
 */
async function downloadTo(url, dest, { size, digest }, { fetchImpl = fetch, headers = {}, timeoutMs = 10 * 60_000 } = {}) {
  if (!/^sha256:[0-9a-f]{64}$/.test(String(digest || ""))) throw new Error("the release has no checksum for this build, so it wasn't downloaded");
  const signal = AbortSignal.timeout(timeoutMs);
  const res = await fetchImpl(url, { headers, signal });
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
  let bytes = 0;
  const out = fs.createWriteStream(dest);
  try {
    await pipeline(
      Readable.fromWeb(res.body),
      async function* (source) {
        for await (const chunk of source) {
          bytes += chunk.length;
          if (typeof size === "number" && bytes > size) throw new Error("the download is bigger than the release says");
          yield chunk;
        }
      },
      out,
      { signal },
    );
    if (typeof size === "number" && bytes !== size) throw new Error("the download was cut short");
    if ((await fileDigest(dest)) !== digest) throw new Error("the download didn't match the release, so it was thrown away");
  } catch (e) {
    // the file may still be opening when the download fails; wait for it to close, or it comes back after the delete
    if (!out.closed) await new Promise((done) => { out.once("close", done); out.destroy(); });
    fs.rmSync(dest, { force: true });
    throw signal.aborted ? signal.reason : e;
  }
  return dest;
}

/**
 * The script that swaps a new Mac build in once Bubble AI (`pid`) has quit. If the new app can't be
 * moved into place, the old one goes back where it was, so Bubble AI is never left missing.
 *
 * The new app takes its own name when that's free: a Wisp.app from before the rename (which the Wisp
 * updater filled with Bubble AI) becomes Bubble AI.app on the next update. Otherwise it keeps the old path.
 */
function macScript({ pid, file, unpacked, bundle, dir, relaunch }) {
  const b = q(bundle);
  const old = q(`${bundle}.old`);
  const open = relaunch ? `/usr/bin/open ${b}` : ":";
  const openDest = relaunch ? `/usr/bin/open "$DEST"` : ":";
  return [
    "#!/bin/sh",
    `while kill -0 ${pid} 2>/dev/null; do sleep 0.3; done`,
    `rm -rf ${q(unpacked)} && mkdir -p ${q(unpacked)} || { ${open}; exit 1; }`,
    `/usr/bin/ditto -x -k ${q(file)} ${q(unpacked)} || { ${open}; exit 1; }`,
    `NEW=$(/usr/bin/find ${q(unpacked)} -maxdepth 1 -name '*.app' | head -n 1)`,
    `[ -n "$NEW" ] || { ${open}; exit 1; }`,
    `/usr/bin/xattr -dr com.apple.quarantine "$NEW" 2>/dev/null`,
    `DEST=${b}`,
    `NAME=$(/usr/bin/basename "$NEW")`,
    `if [ "$NAME" != ${q(path.basename(bundle))} ] && [ ! -e ${q(path.dirname(bundle))}/"$NAME" ]; then DEST=${q(path.dirname(bundle))}/"$NAME"; fi`,
    `rm -rf ${old}`,
    `mv ${b} ${old} || { ${open}; exit 1; }`,
    `if ! mv "$NEW" "$DEST"; then rm -rf "$DEST"; mv ${old} ${b}; ${open}; exit 1; fi`,
    `rm -rf ${old} ${q(dir)}`,
    openDest,
    "",
  ].join("\n");
}

/** The same for an AppImage: copy next to it first, so the swap itself is one rename. */
function linuxScript({ pid, file, target, relaunch }) {
  const next = q(`${target}.new`);
  return [
    "#!/bin/sh",
    `while kill -0 ${pid} 2>/dev/null; do sleep 0.3; done`,
    `if cp -f ${q(file)} ${next} && chmod 755 ${next} && mv -f ${next} ${q(target)}; then rm -f ${q(file)}; else rm -f ${next}; fi`,
    relaunch ? `nohup ${q(target)} >/dev/null 2>&1 &` : "",
    "",
  ].join("\n");
}

/** The .app bundle this process runs from (…/Bubble AI.app/Contents/MacOS/bubble-ai). */
/**
 * The PowerShell script that runs the Windows installer once Bubble AI (`pid`) has quit.
 *
 * The installer removes the old version before it copies the new one in, so it must never run while
 * Bubble AI's own programs (its hub, its device, the Node.js it carries) still hold files in the
 * install folder: wait for them, stop any that linger, and only then install. Afterwards, if
 * Bubble AI is missing, open the installer where the person can see it instead of leaving no app
 * and no shortcut behind.
 */
function winScript({ pid, file, exe, log, relaunch }) {
  const dir = path.win32.dirname(exe);
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `function Say($m) { Add-Content -LiteralPath ${ps(log)} -Value ((Get-Date).ToUniversalTime().ToString('o') + ' ' + $m) }`,
    `Wait-Process -Id ${Number(pid)} -Timeout 60`,
    `$mine = { Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith(${ps(dir + "\\")}, [StringComparison]::OrdinalIgnoreCase) } }`,
    "$until = (Get-Date).AddSeconds(15)",
    "while ((& $mine) -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 500 }",
    "& $mine | Stop-Process -Force",
    "Start-Sleep -Milliseconds 500",
    `$p = Start-Process -FilePath ${ps(file)} -ArgumentList '--updated','/S' -Wait -PassThru`,
    "Say \"update installer finished ($(if ($p) { $p.ExitCode } else { 'did not start' }))\"",
    `if (-not (Test-Path -LiteralPath ${ps(exe)})) {`,
    `  Say '${NAME} was missing after the update; opening the installer'`,
    `  Start-Process -FilePath ${ps(file)}`,
    "  exit 1",
    "}",
    relaunch ? `Start-Process -FilePath ${ps(exe)}` : "",
    "",
  ].join("\r\n");
}

const macBundle = (execPath = process.execPath) => path.resolve(execPath, "..", "..", "..");

/**
 * @param {{ app: Electron.App, shell: Electron.Shell, notify: (title: string, body: string) => void, refresh: () => void, log: (line: string) => void, enabled: () => boolean, stayed?: () => void }} o
 *   `stayed`: an update couldn't go in, so a quit that waited for it is called off
 *   `byHand`: it has to be installed by hand (Windows): tells the person, with the page to get it from
 */
function createUpdater(o) {
  const { app } = o;
  const dir = path.join(app.getPath("userData"), "updates");
  /** idle | checking | current | downloading | ready | unsupported | error | timed-out */
  const unsupported = !app.isPackaged
    ? "Updates only work in the built app. From source, use git pull."
    : !assetName() ? "This install updates through your package manager. On Linux, only the AppImage can update itself; .deb installs do not update themselves." : "";
  let state = unsupported ? "unsupported" : "idle";
  let detail = unsupported;
  let found = null; // the release being downloaded or ready
  let file = null; // the downloaded build
  let timer = null;
  let replacing = false; // one is ready, and a newer one is being looked for or downloaded
  let installing = false;
  let installed = false;

  const set = (s, d = "") => {
    state = s;
    detail = d;
    o.refresh();
  };

  async function check({ manual = false, quiet = false } = {}) {
    const say = (title, body) => manual && !quiet && o.notify(title, body);
    if (unsupported) {
      set("unsupported", unsupported);
      say("Updates", unsupported);
      return;
    }
    if (state === "checking" || state === "downloading" || replacing || installing) return;
    if (state === "ready") {
      await replaceReady();
      say(`${NAME} ${found.version} is ready`, `Restart ${NAME} to finish updating.`);
      return;
    }
    const name = assetName();
    const stuck = process.platform === "darwin" && !canReplace(macBundle());
    if (stuck) {
      set("error", `move ${NAME} to Applications to get updates`);
      say(`Move ${NAME} to Applications`, `${NAME} can only update itself from your Applications folder.`);
      return;
    }
    set("checking");
    try {
      const update = await newest(desktopVersion(app), name);
      if (!update) {
        set("current");
        say(`${NAME} is up to date`, `You have the newest version, ${desktopVersion(app)}.`);
        return;
      }
      found = update;
      await download(update, name);
    } catch (e) {
      o.log(`update check failed: ${e.message}`);
      const timedOut = e.name === "TimeoutError" || e.name === "AbortError";
      const message = timedOut ? "The update request timed out. Try checking again." : e.message;
      set(timedOut ? "timed-out" : "error", message);
      say("Couldn't check for updates", message);
    }
  }

  /** The newest release after `version` with a build for this computer, or null. */
  async function newest(version, name) {
    const res = await fetch(RELEASES, { signal: AbortSignal.timeout(30_000), headers: { accept: "application/vnd.github+json", "user-agent": `Bubble-AI/${desktopVersion(app)}` } });
    if (!res.ok) throw new Error(res.status === 404 ? "the release page isn't public yet" : `GitHub said ${res.status}`);
    return pickUpdate(await res.json(), version, name);
  }

  /** Download a release's build into `to` and check it. */
  function build(update, name, to) {
    fs.mkdirSync(to, { recursive: true });
    return downloadTo(update.url, path.join(to, name), update, { headers: { "user-agent": `Bubble-AI/${desktopVersion(app)}` } });
  }

  /**
   * An update can wait for days until someone restarts, and by then a newer one may be out: get that instead, so
   * one restart goes to the newest. The one that's waiting stays ready, and still goes in on quit, until the newer
   * one is here and checked. Quiet: they were already told there's an update to restart for.
   */
  async function replaceReady() {
    replacing = true;
    try {
      const name = assetName();
      const update = await newest(found.version, name);
      if (!update) return;
      const to = path.join(dir, update.version);
      const next = await build(update, name, to);
      // the one that was waiting is going in right now
      if (installing || installed) return fs.rmSync(to, { recursive: true, force: true });
      const old = file;
      found = update;
      file = next;
      set("ready", update.version);
      o.log(`update ${update.version} downloaded to ${next}, instead of the one that was waiting`);
      fs.rm(old, { force: true }, () => {});
    } catch (e) {
      o.log(`looking for an update after ${found.version} failed: ${e.message}`);
    } finally {
      replacing = false;
    }
  }

  async function download(update, name) {
    set("downloading", update.version);
    fs.rmSync(dir, { recursive: true, force: true });
    const dest = await build(update, name, dir);
    file = dest;
    set("ready", update.version);
    o.log(`update ${update.version} downloaded to ${dest}`);
    o.notify(`${NAME} ${update.version} is ready`, `It installs when you restart or quit ${NAME}.`);
  }

  /** Swap the new build in after this process exits; `relaunch` opens Bubble AI again afterwards. */
  async function install(relaunch) {
    if ((state !== "ready" && state !== "error") || !file || installing) return false;
    installing = true;
    const pid = process.pid;
    try {
      if (process.platform === "darwin") {
        await runDetached("/bin/sh", [writeScript(macScript({ pid, file, unpacked: path.join(dir, "unpacked"), bundle: macBundle(), dir, relaunch }))]);
      } else if (process.platform === "win32") {
        await startScript(scriptFile("ps1"), winScript({ pid, file, exe: process.execPath, log: path.join(app.getPath("logs"), "updates.log"), relaunch }), { spawn });
      } else {
        await runDetached("/bin/sh", [writeScript(linuxScript({ pid, file, target: process.env.APPIMAGE, relaunch }))]);
      }
      installed = true;
      return true;
    } catch (e) {
      installing = false;
      o.log(`update install failed: ${e.message}`);
      const page = found.page || `${GITHUB_URL}/releases`;
      const message = process.platform === "win32" ? `${NAME} couldn't install ${found.version} by itself (${e.message}). Download it from ${page} and open it.` : `couldn't install the update (${e.message})`;
      set("error", message);
      if (process.platform === "win32" && o.byHand) o.byHand({ version: found.version, page });
      else o.notify("Couldn't install the update", message);
      o.stayed?.();
      return false;
    }
  }

  const scriptFile = (ext) => path.join(os.tmpdir(), `wisp-update-${process.pid}.${ext}`);
  function writeScript(script) {
    const sh = scriptFile("sh");
    fs.writeFileSync(sh, script, { mode: 0o755 });
    return sh;
  }

  /** Start the installer on its own; if it can't start, say so instead of crashing Bubble AI. */
  function runDetached(cmd, args) {
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
      const started = () => {
        clearTimeout(timeout);
        child.unref();
        resolve();
      };
      const timeout = setTimeout(() => {
        child.removeListener("spawn", started);
        reject(new Error("the update installer took too long to start. Try again."));
        child.kill();
      }, INSTALL_SPAWN_MS);
      child.once("spawn", started);
      child.once("error", (e) => {
        clearTimeout(timeout);
        child.removeListener("spawn", started);
        reject(e);
      });
    });
  }

  async function restart() {
    if (await install(true)) app.quit();
  }

  /** Defer quitting until the installer starts; leave Bubble AI running if it fails. */
  let gaveUp = false; // an install-on-quit that failed: the next quit goes ahead without the update
  function installOnQuit(event) {
    if (installed || gaveUp || !file || (state !== "ready" && state !== "error")) return false;
    event.preventDefault();
    if (!installing) void install(false).then((ok) => { if (!ok) gaveUp = true; if (ok) app.quit(); });
    return true;
  }

  const status = () => ({ state, detail, version: found?.version ?? null, current: desktopVersion(app) });

  return {
    start() {
      if (!app.isPackaged) return;
      const tick = () => o.enabled() && check();
      setTimeout(tick, FIRST_CHECK_MS);
      timer = setInterval(tick, EVERY_MS);
    },
    stop: () => timer && clearInterval(timer),
    check: () => check({ manual: true }),
    /** a check asked for from Bubble AI's own Updates page, which shows the result itself */
    checkQuietly: async () => {
      await check({ manual: true, quiet: true });
      return status();
    },
    /** restart into the new version now */
    restart,
    /** called while quitting: a downloaded update goes in quietly, without reopening Bubble AI */
    installOnQuit,
    status,
    /** the tray's update item(s) */
    menu() {
      if (state === "ready" || (state === "error" && file)) return [{ label: `Restart to Update to ${found.version}`, click: restart }];
      if (state === "downloading") return [{ label: `Downloading ${NAME} ${detail}…`, enabled: false }];
      return [{ label: state === "checking" ? "Checking for Updates…" : "Check for Updates…", enabled: state !== "checking", click: () => check({ manual: true }) }];
    },
  };
}

/** A Mac app can only replace itself where it may write (not on the disk image, not translocated). */
function canReplace(bundle) {
  if (bundle.startsWith("/Volumes/") || bundle.includes("/AppTranslocation/")) return false;
  try {
    fs.accessSync(path.dirname(bundle), fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Quote a path for /bin/sh. */
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

module.exports = { createUpdater, compareVersions, assetName, pickUpdate, macBundle, canReplace, downloadTo, macScript, linuxScript, winScript };
