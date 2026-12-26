// electron-builder hook: put the Bubble AI that scripts/bundle-bubble-ai.mjs staged into the app's
// Resources/wisp. Copied here rather than through `extraResources` so npm's workspace links
// (node_modules/@bubble-ai/* → ../../packages/*) stay links.
const fs = require("node:fs");
const path = require("node:path");

/** The Mac app's speech helper for voice calls (build-listen.mjs), when this machine could build it. */
function copyListenHelper(projectDir, platform, resources) {
  const helper = path.join(projectDir, "build", "listen", "bubble-listen");
  if (platform !== "darwin" || !fs.existsSync(helper)) return false;
  const to = path.join(resources, "listen", "bubble-listen");
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(helper, to);
  fs.chmodSync(to, 0o755);
  return true;
}
exports.copyListenHelper = copyListenHelper;

/** The Mac app's hands (build-hands.mjs), when this machine could build them. */
function copyHandsHelper(projectDir, platform, resources) {
  const helper = path.join(projectDir, "build", "hands", "bubble-hands");
  if (platform !== "darwin" || !fs.existsSync(helper)) return false;
  const to = path.join(resources, "hands", "bubble-hands");
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(helper, to);
  fs.chmodSync(to, 0o755);
  return true;
}
exports.copyHandsHelper = copyHandsHelper;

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
  copyListenHelper(context.packager.info.projectDir, context.electronPlatformName, resources);
  copyHandsHelper(context.packager.info.projectDir, context.electronPlatformName, resources);
  // A Mac app signs every binary it carries, and native modules for other systems can't be signed or notarized.
  if (context.electronPlatformName === "darwin") {
    const prebuilds = path.join(to, "node_modules", "better-sqlite3", "prebuilds");
    if (fs.existsSync(prebuilds)) for (const f of fs.readdirSync(prebuilds)) if (!f.startsWith("darwin-")) fs.rmSync(path.join(prebuilds, f), { recursive: true });
  }
};
