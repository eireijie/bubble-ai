import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const updater = createRequire(import.meta.url)("../src/updater.cjs");
const { GITHUB_URL } = createRequire(import.meta.url)("../src/repo.cjs");

const release = (tag: string, assets: string[], extra: Record<string, unknown> = {}) => ({
  tag_name: tag,
  html_url: `${GITHUB_URL}/releases/tag/${tag}`,
  body: `notes for ${tag}`,
  assets: assets.map((name) => ({ name, browser_download_url: `https://example.com/${tag}/${name}`, size: 100, digest: `sha256:${tag}` })),
  ...extra,
});

describe("desktop updates", () => {
  it("compares versions by number, not text", () => {
    expect(updater.compareVersions("0.0.10", "0.0.9")).toBe(1);
    expect(updater.compareVersions("1.2.0", "1.2.0")).toBe(0);
    expect(updater.compareVersions("0.9.9", "1.0.0")).toBe(-1);
  });

  it("downloads the build for this computer", () => {
    expect(updater.assetName("darwin", "arm64", {})).toBe("Bubble-AI-mac-arm64.zip");
    expect(updater.assetName("darwin", "x64", {})).toBe("Bubble-AI-mac-x64.zip");
    expect(updater.assetName("win32", "x64", {})).toBe("Bubble-AI-win-x64.exe");
    expect(updater.assetName("linux", "x64", { APPIMAGE: "/home/me/Bubble AI.AppImage" })).toBe("Bubble-AI-linux-x86_64.AppImage");
    // a .deb install updates through the package manager
    expect(updater.assetName("linux", "x64", {})).toBeNull();
  });

  it("keeps publishing the Wisp-* names that Wisp apps from before the rename look for", () => {
    const workflow = fs.readFileSync(fileURLToPath(new URL("../../../.github/workflows/desktop-release.yml", import.meta.url)), "utf8");
    // every Bubble-AI-* build is also uploaded as Wisp-*, so Wisp-mac-arm64.zip etc. stay on each release
    expect(workflow).toContain(`cp "$f" "Wisp-\${f#Bubble-AI-}"`);
    // on a tag push VERSION is the tag and PUBLISH is true, so both names go up to that release (a dry run keeps them as artifacts)
    expect(workflow).toContain("VERSION: ${{ github.event_name == 'push' && github.ref_name ||");
    expect(workflow).toContain("PUBLISH: ${{ github.event_name == 'push' }}");
    expect(workflow).toContain("gh release upload \"$VERSION\" Bubble-AI-* Wisp-* --clobber");
    for (const [platform, arch, env] of [["darwin", "arm64", {}], ["darwin", "x64", {}], ["win32", "x64", {}], ["linux", "x64", { APPIMAGE: "/a" }]] as const)
      expect(updater.assetName(platform, arch, env)).toMatch(/^Bubble-AI-/);
  });

  it("picks the newest desktop release that has this computer's build, skipping hub tags, drafts and pre-releases", () => {
    const releases = [
      release("v0.9.0", ["Bubble-AI-mac-arm64.zip"]),
      release("desktop-v0.3.0", ["Bubble-AI-mac-arm64.zip"], { prerelease: true }),
      release("desktop-v0.2.5", ["Bubble-AI-mac-arm64.zip"], { draft: true }),
      release("desktop-v0.2.0", ["Bubble-AI-win-x64.exe"]),
      release("desktop-v0.1.2", ["Bubble-AI-mac-arm64.zip", "Bubble-AI-win-x64.exe"]),
      release("desktop-v0.1.10", ["Bubble-AI-mac-arm64.zip"]),
    ];
    expect(updater.pickUpdate(releases, "0.0.1", "Bubble-AI-mac-arm64.zip")).toMatchObject({
      version: "0.1.10",
      url: "https://example.com/desktop-v0.1.10/Bubble-AI-mac-arm64.zip",
      digest: "sha256:desktop-v0.1.10",
    });
    expect(updater.pickUpdate(releases, "0.0.1", "Bubble-AI-win-x64.exe")?.version).toBe("0.2.0");
    expect(updater.pickUpdate(releases, "0.1.10", "Bubble-AI-mac-arm64.zip")).toBeNull();
  });

  // Mac paths, which only a Mac asks about
  it.skipIf(process.platform === "win32")("only replaces a Mac app it can write to", () => {
    expect(updater.macBundle("/Applications/Bubble AI.app/Contents/MacOS/Bubble AI")).toBe("/Applications/Bubble AI.app");
    expect(updater.canReplace("/Volumes/Bubble AI/Bubble AI.app")).toBe(false);
    expect(updater.canReplace("/private/var/folders/x/AppTranslocation/ABC/d/Bubble AI.app")).toBe(false);
  });
});

describe("downloading an update", () => {
  const body = Buffer.from("a new Bubble AI build");
  const digest = `sha256:${crypto.createHash("sha256").update(body).digest("hex")}`;
  const serve = (bytes: Buffer) => async () => new Response(bytes);
  const dest = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "wisp-update-")), "Bubble AI.zip");

  it("keeps a build that matches the release's size and checksum", async () => {
    const file = dest();
    await updater.downloadTo("https://x/Bubble AI.zip", file, { size: body.length, digest }, { fetchImpl: serve(body) });
    expect(fs.readFileSync(file)).toEqual(body);
  });

  it("won't download a build the release has no checksum for", async () => {
    let fetched = false;
    const err = await updater.downloadTo("https://x/Bubble AI.zip", dest(), { size: body.length, digest: null }, { fetchImpl: async () => ((fetched = true), new Response(body)) }).catch((e: Error) => e);
    expect(err.message).toMatch(/no checksum/);
    expect(fetched).toBe(false);
  });

  it("throws away a build of the wrong size or checksum", async () => {
    for (const [got, size, sum] of [[body.subarray(0, 5), body.length, digest], [Buffer.concat([body, body]), body.length, digest], [body, body.length, `sha256:${"0".repeat(64)}`]] as const) {
      const file = dest();
      await expect(updater.downloadTo("https://x/Bubble AI.zip", file, { size, digest: sum }, { fetchImpl: serve(got) })).rejects.toThrow();
      expect(fs.existsSync(file)).toBe(false);
    }
  });

  it("fails cleanly when the file can't be written", async () => {
    const file = path.join(os.tmpdir(), "wisp-no-such-dir", String(Date.now()), "Bubble AI.zip");
    await expect(updater.downloadTo("https://x/Bubble AI.zip", file, { size: body.length, digest }, { fetchImpl: serve(body) })).rejects.toThrow(/ENOENT/);
  });
});

describe("installing an update on a Mac", () => {
  /** Run the swap script against a pretend Bubble AI.app; `zip` is the downloaded build. */
  const run = (zip: (dir: string) => string, appName = "Bubble AI.app", existing: string[] = []) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-swap-"));
    const bundle = path.join(root, "Applications", appName);
    for (const other of existing) fs.mkdirSync(path.join(root, "Applications", other, "keep"), { recursive: true });
    fs.mkdirSync(bundle, { recursive: true });
    fs.writeFileSync(path.join(bundle, "version"), "old");
    const dir = path.join(root, "updates");
    fs.mkdirSync(dir);
    const script = updater.macScript({ pid: 999999, file: zip(dir), unpacked: path.join(dir, "unpacked"), bundle, dir, relaunch: false });
    const sh = path.join(root, "swap.sh");
    fs.writeFileSync(sh, script);
    let ok = true;
    try {
      execFileSync("/bin/sh", [sh], { stdio: "ignore" });
    } catch {
      ok = false;
    }
    const apps = path.dirname(bundle);
    const installed = fs.existsSync(path.join(apps, "Bubble AI.app", "version")) ? path.join(apps, "Bubble AI.app") : bundle;
    return { ok, version: fs.readFileSync(path.join(installed, "version"), "utf8"), leftovers: fs.readdirSync(apps).sort() };
  };
  const build = (dir: string) => {
    const src = path.join(dir, "src", "Bubble AI.app");
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, "version"), "new");
    const zip = path.join(dir, "Bubble AI.zip");
    execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", src, zip]);
    fs.rmSync(path.join(dir, "src"), { recursive: true });
    return zip;
  };

  it.runIf(process.platform === "darwin")("renames a Wisp.app from before the rename to Bubble AI.app", () => {
    expect(run(build, "Wisp.app")).toEqual({ ok: true, version: "new", leftovers: ["Bubble AI.app"] });
  });

  it.runIf(process.platform === "darwin")("keeps the old path when a Bubble AI.app is already there", () => {
    const r = run(build, "Wisp.app", ["Bubble AI.app"]);
    expect(r.ok).toBe(true);
    // the running app was replaced in place; the other Bubble AI.app wasn't touched
    expect(r).toEqual({ ok: true, version: "new", leftovers: ["Bubble AI.app", "Wisp.app"] });
  });

  it.runIf(process.platform === "darwin")("replaces the app with the new one", () => {
    const r = run((dir) => {
      const src = path.join(dir, "src", "Bubble AI.app");
      fs.mkdirSync(src, { recursive: true });
      fs.writeFileSync(path.join(src, "version"), "new");
      const zip = path.join(dir, "Bubble AI.zip");
      execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", src, zip]);
      fs.rmSync(path.join(dir, "src"), { recursive: true });
      return zip;
    });
    expect(r).toEqual({ ok: true, version: "new", leftovers: ["Bubble AI.app"] });
  });

  it.runIf(process.platform === "darwin")("leaves the old app in place when the download isn't a good build", () => {
    const r = run((dir) => {
      const zip = path.join(dir, "Bubble AI.zip");
      fs.writeFileSync(zip, "not a zip");
      return zip;
    });
    expect(r).toEqual({ ok: false, version: "old", leftovers: ["Bubble AI.app"] });
  });

  it("puts the old app back if the new one can't be moved in", () => {
    const script = updater.macScript({ pid: 1, file: "/u/W.zip", unpacked: "/u/unpacked", bundle: "/Applications/Bubble AI.app", dir: "/u", relaunch: true });
    expect(script).toContain(`if ! mv "$NEW" "$DEST"; then rm -rf "$DEST"; mv '/Applications/Bubble AI.app.old' '/Applications/Bubble AI.app'; /usr/bin/open '/Applications/Bubble AI.app'; exit 1; fi`);
  });
});

describe("installing an update on Windows", () => {
  const exe = "C:\\Users\\o'neil\\AppData\\Local\\Programs\\Bubble AI\\Bubble AI.exe";
  const file = "C:\\Users\\o'neil\\AppData\\Roaming\\Bubble AI\\updates\\Bubble-AI-win-x64.exe";
  const script = (relaunch: boolean) => updater.winScript({ pid: 42, file, exe, log: "C:\\logs\\updates.log", relaunch });

  it("waits for Bubble AI and stops its own programs before the installer removes the old version", () => {
    const s = script(true);
    const wait = s.indexOf("Wait-Process -Id 42");
    const stop = s.indexOf("& $mine | Stop-Process -Force");
    const install = s.indexOf("-ArgumentList '--updated','/S' -Wait -PassThru");
    expect(wait).toBeGreaterThan(-1);
    expect(stop).toBeGreaterThan(wait);
    expect(install).toBeGreaterThan(stop);
    // only programs inside Bubble AI's install folder, with quotes in the path escaped
    expect(s).toContain("$_.Path.StartsWith('C:\\Users\\o''neil\\AppData\\Local\\Programs\\Bubble AI\\', [StringComparison]::OrdinalIgnoreCase)");
  });

  it("opens the installer where the person can see it if Bubble AI is missing afterwards", () => {
    const s = script(false);
    expect(s).toContain("if (-not (Test-Path -LiteralPath 'C:\\Users\\o''neil\\AppData\\Local\\Programs\\Bubble AI\\Bubble AI.exe')) {");
    expect(s).toContain("  Start-Process -FilePath 'C:\\Users\\o''neil\\AppData\\Roaming\\Bubble AI\\updates\\Bubble-AI-win-x64.exe'\r\n  exit 1");
    expect(s).not.toContain("Start-Process -FilePath 'C:\\Users\\o''neil\\AppData\\Local\\Programs\\Bubble AI\\Bubble AI.exe'");
  });

  it("reopens Bubble AI itself on Restart to Update, even if the installer gave up", () => {
    expect(script(true).trimEnd().split("\r\n").at(-1)).toBe("Start-Process -FilePath 'C:\\Users\\o''neil\\AppData\\Local\\Programs\\Bubble AI\\Bubble AI.exe'");
  });
});

async function fixture(platform = "darwin", byHand?: ReturnType<typeof vi.fn>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-installer-"));
  const children: (EventEmitter & { unref: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn> })[] = [];
  const spawn = vi.fn((_cmd: string, _args: string[], _options: object) => {
    const child = Object.assign(new EventEmitter(), { unref: vi.fn(), kill: vi.fn() });
    children.push(child);
    return child;
  });
  const name = updater.assetName(platform, process.arch, { APPIMAGE: "/Bubble AI.AppImage" });
  const releases: ReturnType<typeof release>[] = [];
  /** Put a build out; `served` is what its download gives, when that isn't what the release says. */
  const served = new Map<string, () => Promise<Response>>();
  const publish = (version: string, serve?: () => Promise<Response>) => {
    const body = Buffer.from(`Bubble AI ${version}`);
    const r = release(`desktop-v${version}`, [name]);
    Object.assign(r.assets[0], { size: body.length, digest: `sha256:${crypto.createHash("sha256").update(body).digest("hex")}` });
    served.set(r.assets[0].browser_download_url, serve ?? (async () => new Response(body)));
    releases.unshift(r);
  };
  publish("0.0.2");
  const fetch = vi.fn(async (url: string) => url.includes("api.github.com") ? new Response(JSON.stringify(releases)) : served.get(url)!());
  const app = { isPackaged: true, getPath: () => root, getVersion: () => "0.0.1", quit: vi.fn() };
  const log = vi.fn();
  const notify = vi.fn();
  const stayed = vi.fn();
  const filename = fileURLToPath(new URL("../src/updater.cjs", import.meta.url));
  const require = createRequire(filename);
  const module = { exports: {} as typeof updater };
  runInNewContext(fs.readFileSync(filename, "utf8"), {
    module, fetch, AbortSignal,
    process: { ...process, platform, execPath: path.join(root, "Bubble AI.app", "Contents", "MacOS", "Bubble AI"), env: { APPIMAGE: "/Bubble AI.AppImage" } },
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (timer: NodeJS.Timeout) => clearTimeout(timer),
    require: (name: string) => name === "node:child_process" ? { spawn } : name === "node:os" ? { tmpdir: () => root } : require(name),
  });
  const u = module.exports.createUpdater({ app, refresh: vi.fn(), log, notify, stayed, byHand });
  try {
    await u.check();
    expect(u.status().state).toBe("ready");
  } catch (e) {
    fs.rmSync(root, { recursive: true, force: true });
    throw e;
  }
  const file = path.join(root, "updates", name);
  /** What starts the installer is on its way: a script on Windows, which says so itself; elsewhere its shell. */
  const under = async (n = 0) => {
    if (platform === "win32") {
      const go = path.join(root, `wisp-update-${process.pid}.ps1.go`);
      await vi.waitFor(() => expect(children.length).toBeGreaterThan(n));
      fs.renameSync(go, go.replace(/go$/, "runs"));
    } else children[n].emit("spawn");
  };
  return { under, byHand, u, app, log, notify, stayed, children, spawn, file, fetch, publish, root, name, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

describe("starting the update installer", () => {

  it.each(["win32", "darwin", "linux"])("waits until it's under way before quitting on %s", async (platform) => {
    const f = await fixture(platform);
    try {
      const restart = f.u.restart();
      // on Windows a detached PowerShell never runs a line (win-script.cjs)
      expect(!!(f.spawn.mock.calls[0][2] as any).detached).toBe(platform !== "win32");
      expect(f.app.quit).not.toHaveBeenCalled();
      // Repeated restart/quit requests must not launch another installer or quit early.
      await f.u.restart();
      const event = { preventDefault: vi.fn() };
      expect(f.u.installOnQuit(event)).toBe(true);
      expect(event.preventDefault).toHaveBeenCalledOnce();
      expect(f.spawn).toHaveBeenCalledOnce();
      if (platform === "win32") {
        // that its starter started says nothing yet
        f.children[0].emit("spawn");
        f.children[0].emit("exit", 0);
        await new Promise((r) => setTimeout(r, 250));
        expect(f.app.quit).not.toHaveBeenCalled();
      }
      await f.under();
      await restart;
      expect(f.children[0].unref).toHaveBeenCalledOnce();
      expect(f.app.quit).toHaveBeenCalledOnce();
      expect(f.u.installOnQuit({ preventDefault: vi.fn() })).toBe(false);
    } finally { f.cleanup(); }
  });

  it("runs the Windows installer through a hidden script, not directly", async () => {
    const f = await fixture("win32");
    try {
      const restart = f.u.restart();
      const [cmd, args, options] = f.spawn.mock.calls[0];
      expect(cmd).toMatch(/\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
      expect(options).toEqual({ stdio: "ignore", windowsHide: true });
      const ps1 = path.join(f.root, `wisp-update-${process.pid}.ps1`);
      expect(args.at(-1)).toContain("-WindowStyle Hidden -ArgumentList '");
      expect(args.at(-1)).toContain(`-File "${ps1}"'`);
      const s = fs.readFileSync(ps1, "utf8");
      expect(s).toContain(`Start-Process -FilePath '${f.file}' -ArgumentList '--updated','/S' -Wait -PassThru`);
      await f.under();
      await restart;
      expect(f.app.quit).toHaveBeenCalledOnce();
    } finally { f.cleanup(); }
  });

  it.each(["ENOENT", "EACCES"])("keeps the download and reports an asynchronous %s failure so restart can be retried", async (code) => {
    const f = await fixture();
    try {
      const restart = f.u.restart();
      f.children[0].emit("error", new Error(code));
      await restart;
      expect(f.app.quit).not.toHaveBeenCalled();
      expect(f.u.status()).toMatchObject({ state: "error", detail: expect.stringContaining(code), version: "0.0.2" });
      expect(f.log).toHaveBeenLastCalledWith(expect.stringContaining(code));
      expect(f.notify).toHaveBeenLastCalledWith("Couldn't install the update", expect.stringContaining(code));
      expect(fs.existsSync(f.file)).toBe(true);
      const retry = f.u.menu()[0].click();
      f.children[1].emit("spawn");
      await retry;
      expect(f.app.quit).toHaveBeenCalledOnce();
    } finally { f.cleanup(); }
  });

  it("keeps Bubble AI open and the download retryable when the spawn deadline expires", async () => {
    const f = await fixture();
    vi.useFakeTimers();
    try {
      const restart = f.u.restart();
      await vi.advanceTimersByTimeAsync(5_000);
      await restart;
      expect(f.app.quit).not.toHaveBeenCalled();
      expect(f.u.status()).toMatchObject({ state: "error", detail: expect.stringContaining("too long to start") });
      expect(f.notify).toHaveBeenLastCalledWith("Couldn't install the update", expect.stringContaining("Try again"));
      expect(fs.existsSync(f.file)).toBe(true);
      expect(f.children[0].kill).toHaveBeenCalledOnce();
      f.children[0].emit("spawn");
      f.children[0].emit("error", new Error("late error"));
      expect(f.app.quit).not.toHaveBeenCalled();
      const retry = f.u.restart();
      f.children[1].emit("spawn");
      await retry;
      expect(f.app.quit).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); f.cleanup(); }
  });

  it.each(["spawn", "error"])("defers normal quitting until the installer emits %s", async (eventName) => {
    const f = await fixture();
    try {
      const event = { preventDefault: vi.fn() };
      expect(f.u.installOnQuit(event)).toBe(true);
      expect(event.preventDefault).toHaveBeenCalledOnce();
      expect(f.app.quit).not.toHaveBeenCalled();
      f.children[0].emit(eventName, new Error("EACCES"));
      // Let the install and quit continuations finish.
      await Promise.resolve();
      await Promise.resolve();
      if (eventName === "spawn") {
        expect(f.app.quit).toHaveBeenCalledOnce();
        expect(f.u.installOnQuit({ preventDefault: vi.fn() })).toBe(false);
        expect(f.stayed).not.toHaveBeenCalled();
      } else {
        // the app hears that it stays after all: what it had ended for the quit may wait again
        expect(f.stayed).toHaveBeenCalledOnce();
        expect(f.app.quit).not.toHaveBeenCalled();
        expect(f.u.status()).toMatchObject({ state: "error", detail: expect.stringContaining("EACCES") });
        // the next quit must go ahead without the update, not trap the person in the app
        expect(f.u.installOnQuit({ preventDefault: vi.fn() })).toBe(false);
      }
    } finally { f.cleanup(); }
  });
});


describe("an update Windows doesn't start", () => {
  it("doesn't quit: it says to install it by hand, with the page to get it from, and can be tried again", async () => {
    const byHand = vi.fn();
    const f = await fixture("win32", byHand);
    try {
      const restart = f.u.restart();
      f.children[0].emit("exit", 1);
      await restart;
      expect(f.app.quit).not.toHaveBeenCalled();
      expect(byHand).toHaveBeenCalledWith({ version: "0.0.2", page: expect.stringMatching(/^https:/) });
      expect(f.stayed).toHaveBeenCalledOnce();
      expect(f.u.status()).toMatchObject({ state: "error", detail: expect.stringMatching(/Download it from https:.* and open it\.$/) });
      expect(fs.existsSync(f.file)).toBe(true);
      const retry = f.u.restart();
      await f.under(1);
      await retry;
      expect(f.app.quit).toHaveBeenCalledOnce();
    } finally { f.cleanup(); }
  });
});

describe("a newer release while an update waits for a restart", () => {
  /** The build a restart or a quit would put in, from the script it starts. */
  const goesIn = (f: Awaited<ReturnType<typeof fixture>>) => {
    const script = fs.readFileSync(f.spawn.mock.calls.at(-1)![1].at(-1)!, "utf8");
    return fs.readFileSync(script.match(/ditto -x -k '([^']+)'/)![1], "utf8");
  };

  it("gets the newest instead, without another notification, so one restart is enough", async () => {
    const f = await fixture("darwin");
    try {
      expect(f.notify).toHaveBeenCalledOnce();
      f.publish("0.0.3");
      f.publish("0.0.4");
      await f.u.checkQuietly();
      expect(f.u.status()).toMatchObject({ state: "ready", version: "0.0.4", detail: "0.0.4" });
      expect(f.u.menu()[0].label).toBe("Restart to Update to 0.0.4");
      expect(f.notify).toHaveBeenCalledOnce();
      // and again for the one after that
      f.publish("0.0.5");
      await f.u.checkQuietly();
      const restart = f.u.restart();
      expect(goesIn(f)).toBe("Bubble AI 0.0.5");
      f.children[0].emit("spawn");
      await restart;
      // the ones that were waiting don't pile up
      await vi.waitFor(() => expect(fs.readdirSync(path.join(f.root, "updates"), { recursive: true }).filter((n) => String(n).endsWith(f.name))).toEqual([path.join("0.0.5", f.name)]));
    } finally { f.cleanup(); }
  });

  it("keeps the one that's waiting when nothing newer is out, or the newer one can't be had", async () => {
    const f = await fixture("darwin");
    try {
      await f.u.checkQuietly();
      expect(f.fetch.mock.calls.filter(([url]) => !url.includes("api.github.com"))).toHaveLength(1);
      for (const [version, serve] of [["0.0.3", async () => new Response("not that build")], ["0.0.4", async () => { throw new Error("offline"); }], ["0.0.5", async () => new Response("gone", { status: 404 })]] as const) {
        f.publish(version, serve);
        await f.u.checkQuietly();
        expect(f.u.status()).toMatchObject({ state: "ready", version: "0.0.2" });
      }
      expect(f.log).toHaveBeenCalledWith(expect.stringContaining("looking for an update after 0.0.2 failed"));
      void f.u.restart();
      expect(goesIn(f)).toBe("Bubble AI 0.0.2");
    } finally { f.cleanup(); }
  });

  it("still puts the waiting one in when they quit before the newer one is down, and leaves it alone after", async () => {
    const f = await fixture("darwin");
    try {
      let arrive!: () => void;
      f.publish("0.0.3", () => new Promise((resolve) => { arrive = () => resolve(new Response("Bubble AI 0.0.3")); }));
      const looking = f.u.checkQuietly();
      await vi.waitFor(() => expect(arrive).toBeTypeOf("function"));
      expect(f.u.status()).toMatchObject({ state: "ready", version: "0.0.2" });
      // asked again meanwhile: one download, not two
      await f.u.checkQuietly();
      expect(f.fetch.mock.calls.filter(([url]) => url.includes("v0.0.3"))).toHaveLength(1);
      expect(f.u.installOnQuit({ preventDefault: vi.fn() })).toBe(true);
      arrive();
      await looking;
      expect(goesIn(f)).toBe("Bubble AI 0.0.2");
      expect(f.u.status().version).toBe("0.0.2");
    } finally { f.cleanup(); }
  });
});

describe("update request deadlines", () => {
  it("aborts and removes a download whose body stalls", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-update-timeout-"));
    const file = path.join(root, "Bubble AI.zip");
    try {
      await expect(updater.downloadTo("https://hub/build", file, { digest: `sha256:${"0".repeat(64)}` }, {
        timeoutMs: 10, fetchImpl: async (_url: string, init: RequestInit) => {
          expect(init.signal).toBeInstanceOf(AbortSignal);
          return new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1])); } }));
        },
      })).rejects.toMatchObject({ name: "TimeoutError" });
      expect(fs.existsSync(file)).toBe(false);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it("reports a check from the Updates page without a notification", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-updater-"));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => [] })));
    vi.stubEnv("APPIMAGE", "/Bubble AI.AppImage");
    vi.stubGlobal("process", { ...process, platform: "linux" });
    try {
      const notify = vi.fn();
      const app = { isPackaged: true, getPath: () => root, getVersion: () => "0.0.1" };
      const u = updater.createUpdater({ app, refresh: vi.fn(), log: vi.fn(), notify });
      expect(await u.checkQuietly()).toEqual({ state: "current", detail: "", version: null, current: "0.0.1" });
      expect(notify).not.toHaveBeenCalled();
      const dev = updater.createUpdater({ app: { ...app, isPackaged: false, getVersion: () => "44.7.2" }, refresh: vi.fn(), log: vi.fn(), notify });
      expect(dev.status().current).toBe(createRequire(import.meta.url)("../package.json").version);
      expect(await dev.checkQuietly()).toMatchObject({ state: "unsupported", detail: expect.stringContaining("git pull") });
      expect(notify).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves update checks retryable after a deadline", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-updater-"));
    const fetch = vi.fn(async (_url, init) => {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      throw Object.assign(new Error("deadline"), { name: "TimeoutError" });
    });
    vi.stubGlobal("fetch", fetch);
    // on Linux the updater only runs for AppImage builds, so CI needs to look like one
    vi.stubEnv("APPIMAGE", "/Bubble AI.AppImage");
    vi.stubGlobal("process", { ...process, platform: "linux" });
    try {
      const app = { isPackaged: true, getPath: () => root, getVersion: () => "0.0.1" };
      const u = updater.createUpdater({ app, refresh: vi.fn(), log: vi.fn(), notify: vi.fn() });
      await u.check();
      expect(u.status()).toMatchObject({ state: "timed-out", detail: expect.stringContaining("Try checking again") });
      expect(u.menu()[0].enabled).toBe(true);
      await u.check();
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); }
  });
});


describe("Linux package-managed updates", () => {
  it("reports unsupported before and after a check without making a release request", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubEnv("APPIMAGE", "");
    vi.stubGlobal("process", { ...process, platform: "linux" });
    try {
      const notify = vi.fn();
      const u = updater.createUpdater({ app: { isPackaged: true, getPath: () => os.tmpdir(), getVersion: () => "0.2.0-beta.7" }, refresh: vi.fn(), log: vi.fn(), notify });
      const initial = u.status();
      expect(initial.state).toBe("unsupported");
      expect(initial.detail).toContain("package manager");
      expect(initial.detail).toContain("only the AppImage can update itself");
      expect(initial.detail).toContain(".deb installs do not update themselves");
      expect(await u.checkQuietly()).toEqual(initial);
      expect(fetch).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });
});
