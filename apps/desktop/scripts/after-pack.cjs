// electron-builder hook: put the Bubble AI that scripts/bundle-bubble-ai.mjs staged into the app's
// Resources/wisp. Copied here rather than through `extraResources` so npm's workspace links
// (node_modules/@bubble-ai/* → ../../packages/*) stay links.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

/** Speech for calls, hands, eyes and the Mac's own sound (build-<name>.mjs). */
const HELPERS = ["listen", "hands", "eyes", "sound"];
/** electron-builder's number for what a build is for (x64, arm64, universal), as macOS's tools name the processors. */
const PROCESSORS = { 1: ["x86_64"], 3: ["arm64"], 4: ["x86_64", "arm64"] };

/** One of the Mac app's helpers, when this machine could build it: build/<name>/bubble-<name>, to the same place in the app. */
function copyHelper(name, projectDir, platform, resources) {
  const helper = path.join(projectDir, "build", name, `bubble-${name}`);
  if (platform !== "darwin" || !fs.existsSync(helper)) return false;
  const to = path.join(resources, name, `bubble-${name}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(helper, to);
  fs.chmodSync(to, 0o755);
  return true;
}
/** Speech for voice calls (build-listen.mjs), hands (build-hands.mjs), eyes (build-eyes.mjs) and the Mac's own sound (build-sound.mjs). */
exports.copyListenHelper = (...at) => copyHelper("listen", ...at);
exports.copyHandsHelper = (...at) => copyHelper("hands", ...at);
exports.copyEyesHelper = (...at) => copyHelper("eyes", ...at);
exports.copySoundHelper = (...at) => copyHelper("sound", ...at);

const ask = (tool, args) => execFileSync("xcrun", [tool, ...args]).toString();

/**
 * Stops a release that would go out without one of the helpers, or with one that can't run on the Macs it's for:
 * the app opens without them and says nothing. The release workflows ask for this (BUBBLE_NEED_HELPERS); a build
 * from source on a Mac without Xcode still gets an app.
 */
exports.checkHelpers = async function checkHelpers(resources, arch, tool = ask) {
  const { needsNewerSdk } = await import("./build-listen.mjs");
  const wrong = [];
  for (const name of HELPERS) {
    const helper = path.join(resources, name, `bubble-${name}`);
    if (!fs.existsSync(helper)) {
      wrong.push(`bubble-${name} is missing`);
      continue;
    }
    const has = tool("lipo", ["-archs", helper]).trim().split(/\s+/);
    for (const processor of PROCESSORS[arch]) {
      if (!has.includes(processor)) wrong.push(`bubble-${name} isn't built for ${processor}`);
      // an older SDK leaves the newer recognizer out (native/listen/engines.swift)
      else if (name === "listen" && needsNewerSdk(/^\s*sdk (\S+)/m.exec(tool("vtool", ["-arch", processor, "-show-build", helper]))?.[1])) wrong.push(`bubble-listen for ${processor} was built with a macOS SDK older than 26`);
    }
  }
  if (wrong.length) throw new Error(`This Mac app can't be released: ${wrong.join("; ")}`);
};

exports.default = async function afterPack(context) {
  const from = path.join(context.packager.info.projectDir, "build", "wisp-runtime");
  if (!fs.existsSync(path.join(from, "bin", "bubble-ai.mjs"))) throw new Error("Bubble AI isn't staged; run `npm run bundle -w @bubble-ai/desktop` first");
  const resources =
    context.electronPlatformName === "darwin"
      ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources")
      : path.join(context.appOutDir, "resources");
  const to = path.join(resources, "wisp");
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  for (const name of HELPERS) copyHelper(name, context.packager.info.projectDir, context.electronPlatformName, resources);
  if (context.electronPlatformName === "darwin" && process.env.BUBBLE_NEED_HELPERS) await exports.checkHelpers(resources, context.arch);
  // A Mac app signs every binary it carries, and native modules for other systems can't be signed or notarized.
  if (context.electronPlatformName === "darwin") {
    const prebuilds = path.join(to, "node_modules", "better-sqlite3", "prebuilds");
    if (fs.existsSync(prebuilds)) for (const f of fs.readdirSync(prebuilds)) if (!f.startsWith("darwin-")) fs.rmSync(path.join(prebuilds, f), { recursive: true });
  }
};
