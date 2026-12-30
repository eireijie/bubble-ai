#!/usr/bin/env node
// Compiles the Mac app's speech helper (native/listen) for Apple silicon and Intel into one file,
// build/listen/bubble-listen, which after-pack.cjs copies into the app. Windows, Linux and a Mac
// without Swift skip it: the app is built without the helper and calls listen the other ways.
//
//   node apps/desktop/scripts/build-listen.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const desktop = fileURLToPath(new URL("..", import.meta.url));
/** The helper's files: its folder's own. check/ under it is wake-check.mjs's, not part of the helper. */
export const sources = () => {
  const at = path.join(desktop, "native", "listen");
  return fs.readdirSync(at).filter((f) => f.endsWith(".swift")).sort().map((f) => path.join(at, f));
};
const EAR = path.join(desktop, "native", "listen", "ear.h");
export const OUT = path.join(desktop, "build", "listen", "bubble-listen");
/** the oldest macOS Electron runs on; the newer speech engine is picked at run time */
export const ARCHS = ["arm64", "x86_64"];
const MIN_MACOS = "12.0";

const tryRun = (cmd, args, env) => {
  try {
    return execFileSync(cmd, args, { env, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return null;
  }
};

/** The macOS SDK needed for the newer engine (SpeechAnalyzer). */
export const needsNewerSdk = (version) => !(Number.parseInt(version ?? "", 10) >= 26);

/**
 * The environment to compile in: the selected Xcode, or, when its SDK is too old for SpeechAnalyzer
 * (GitHub's macos-15 runners), the newest other Xcode on this Mac that isn't.
 */
export function toolchain({ env = process.env, run = tryRun, list = () => fs.readdirSync("/Applications") } = {}) {
  if (!run("xcrun", ["--find", "swiftc"], env)) return null;
  const sdk = run("xcrun", ["--sdk", "macosx", "--show-sdk-version"], env);
  if (!needsNewerSdk(sdk)) return { env, sdk };
  let apps = [];
  try {
    apps = list().filter((n) => /^Xcode.*\.app$/.test(n)).sort().reverse();
  } catch {}
  for (const app of apps) {
    const other = { ...env, DEVELOPER_DIR: `/Applications/${app}/Contents/Developer` };
    const version = run("xcrun", ["--sdk", "macosx", "--show-sdk-version"], other);
    if (!needsNewerSdk(version)) return { env: other, sdk: version };
  }
  return { env, sdk };
}

/** `ear`: with the second ear (ear.swift), which loads a library: only for trying it from source, never for an app people get. */
export function buildListen({ platform = process.platform, out = OUT, archs = ARCHS, ear = !!process.env.LIVE_LISTEN_FILES, log = console.log } = {}) {
  if (platform !== "darwin") return null;
  const tools = toolchain();
  if (!tools) {
    log("speech helper: Swift isn't installed here, so this build has none (calls will need OpenAI listening)");
    fs.rmSync(out, { force: true });
    return null;
  }
  if (needsNewerSdk(tools.sdk)) log(`speech helper: macOS ${tools.sdk} SDK is older than 26, so this build only has the older recognizer`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const slices = archs.map((arch) => {
    const slice = `${out}-${arch}`;
    execFileSync("xcrun", ["--sdk", "macosx", "swiftc", "-O", "-wmo", "-swift-version", "5", "-target", `${arch}-apple-macos${MIN_MACOS}`, "-import-objc-header", EAR, ...(ear ? ["-D", "SECOND_EAR"] : []), "-o", slice, ...sources()], { env: tools.env, stdio: "inherit" });
    return slice;
  });
  if (slices.length === 1) fs.renameSync(slices[0], out);
  else {
    execFileSync("lipo", ["-create", ...slices, "-output", out], { stdio: "inherit" });
    slices.forEach((s) => fs.rmSync(s));
  }
  log(`speech helper: built ${path.relative(desktop, out)} (${archs.join(" and ")})`);
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) buildListen();
