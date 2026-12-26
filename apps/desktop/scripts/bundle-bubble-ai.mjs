#!/usr/bin/env node
// Builds the Bubble AI the desktop app carries inside it, so a downloaded app can run a hub and be a
// device without Node.js or a clone of the repo: the hub, the device, wisp-mcp and the web app,
// with their production dependencies. The app runs it
// with its own binary as Node (ELECTRON_RUN_AS_NODE), the same `bin/bubble-ai.mjs` a terminal runs.
//
//   node apps/desktop/scripts/bundle-bubble-ai.mjs   → apps/desktop/build/wisp-runtime
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import env from "../src/env.cjs";
import { DUGITE, DUGITE_BUILDS, GIT_LAUNCHER, gitNotice, keepGitCore } from "./git-launcher.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = fileURLToPath(new URL("..", import.meta.url));
const repo = path.resolve(desktop, "../..");
const out = path.join(desktop, "build", "wisp-runtime");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const run = (cmd, args, cwd, env = {}) => execFileSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32", env: { ...process.env, ...env } });
// BUBBLE_BUNDLE_ARCH=x64 bundles for Intel on an Apple silicon Mac: native modules come prebuilt for that processor
// (the release workflow sets it to "" for builds on their own processor: that means "this one")
const arch = env.envVar("BUNDLE_ARCH") || undefined;

console.log("building the web app");
run(npm, ["run", "build"], repo);

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const skip = (src) => !/[\\/](node_modules|test|\.DS_Store)([\\/]|$)/.test(path.relative(repo, src));
const copy = (rel) => fs.cpSync(path.join(repo, rel), path.join(out, rel), { recursive: true, filter: skip });

for (const rel of ["bin", "apps/hub", "apps/node", "apps/web/dist", "docker/computer", "docker/cloud-init.yaml", "install.sh", "install.ps1", "LICENSE"]) copy(rel);
// Bubble Remote is its own app
for (const pkg of fs.readdirSync(path.join(repo, "packages"))) if (pkg !== "remote") copy(`packages/${pkg}`);

// a better-sqlite3 with Node-API prebuilds, which load in any Node or Electron on every platform
// (11.x is built per Node version and doesn't compile against this Electron's V8)
const SQLITE = "^13.0.3";
/** What this copy was built from, since it has no .git: @bubble-ai/update's version() reads it back. */
function built() {
  const git = (args) => {
    try {
      return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
    } catch {
      return null;
    }
  };
  const [commit, date] = (git(["log", "-1", "--format=%h%n%cI"]) ?? "").split("\n");
  return { commit: commit || null, date: date || null, app: desktopPackage.version };
}
const desktopPackage = JSON.parse(fs.readFileSync(path.join(desktop, "package.json"), "utf8"));
const root = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
fs.writeFileSync(
  path.join(out, "package.json"),
  JSON.stringify({ name: "wisp-runtime", private: true, version: root.version, build: built(), type: "module", license: root.license, workspaces: ["apps/hub", "apps/node", "packages/*"], dependencies: { ...root.dependencies, ...desktopPackage.dependencies, "better-sqlite3": SQLITE }, overrides: { "better-sqlite3": SQLITE } }, null, 2),
);

console.log("installing production dependencies");
run(npm, ["install", "--omit=dev", "--no-audit", "--no-fund", ...(arch ? [`--cpu=${arch}`] : [])], out, arch ? { npm_config_arch: arch, npm_config_target_arch: arch } : {});

fs.rmSync(path.join(out, "package-lock.json"), { force: true });
// pdfjs brings a drawing engine (about 30 MB) for turning pages into pictures; the hub only reads their words
fs.rmSync(path.join(out, "node_modules", "@napi-rs"), { recursive: true, force: true });

// The hub can't start without Git (its vault is a git repository) and the Hermes installer clones
// with it, but Windows doesn't come with Git, a bare Linux desktop often doesn't either, and a Mac
// without Xcode's command line tools only has Apple's stand-in, which pops an install dialog instead
// of running. So every app carries Git, and bin/bundled-git.mjs puts it on PATH.
// The Windows app carries Git for Windows' portable MinGit, plus git-http-backend from the full
// build: MinGit leaves that out, and Obsidian sync serves the vault with it. Both downloads are
// pinned to the hashes Git for Windows publishes for the release.
const GIT_RELEASE = "https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.1";
const MINGIT = { file: "MinGit-2.56.1-64-bit.zip", sha256: "4a92850b6e917da4fd010669b614b55dccf5b0ec333a534cc4be4700dfefdafd" };
const FULL_GIT = { file: "Git-2.56.1-64-bit.tar.bz2", sha256: "d7d89e69855f00e73d957b513c49538a420c465c84b9d212cf1add400eecdf54" };
const HTTP_BACKEND = "ucrt64/libexec/git-core/git-http-backend.exe";

/** A pinned download, kept in build/<cache> so a second bundle doesn't fetch it again. */
async function pinnedDownload({ url, file, sha256, cache, from }) {
  const dir = path.join(desktop, "build", cache);
  const to = path.join(dir, file);
  const hash = (f) => createHash("sha256").update(fs.readFileSync(f)).digest("hex");
  if (fs.existsSync(to) && hash(to) === sha256) return to;
  console.log(`downloading ${file}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`couldn't download ${file} (${res.status})`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(to, Buffer.from(await res.arrayBuffer()));
  const got = hash(to);
  if (got !== sha256) {
    fs.rmSync(to, { force: true });
    throw new Error(`${file} isn't the file ${from} published (sha256 ${got})`);
  }
  return to;
}

const gitDownload = ({ file, sha256 }) => pinnedDownload({ url: `${GIT_RELEASE}/${file}`, file, sha256, cache: "git-download", from: "Git for Windows" });

if (process.platform === "win32") {
  // Windows' own tar (bsdtar) unpacks zip and bzip2
  const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  const git = path.join(out, "git");
  fs.mkdirSync(git, { recursive: true });
  execFileSync(tar, ["-xf", await gitDownload(MINGIT), "-C", git], { stdio: "inherit" });
  execFileSync(tar, ["-xjf", await gitDownload(FULL_GIT), "-C", git, HTTP_BACKEND], { stdio: "inherit" });
  for (const f of ["cmd/git.exe", HTTP_BACKEND]) if (!fs.existsSync(path.join(git, f))) throw new Error(`the bundled Git is missing ${f}`);
  console.log(`bundled ${execFileSync(path.join(git, "cmd", "git.exe"), ["--version"], { encoding: "utf8" }).trim()}`);
}

// The Mac and Linux apps carry the portable Git that GitHub Desktop ships (desktop/dugite-native):
// Git built from source to run from any folder, linking only the system's own libraries (libz,
// libiconv, libcurl), pinned to the hashes dugite-native publishes for the release. It also brings Git
// LFS and Git Credential Manager (.NET, over 100 MB), which Bubble AI doesn't use, so only git and its
// own helpers are kept. bin/git is a small launcher that tells this Git where its helpers are
// (scripts/git-launcher.mjs, with the pins).
if (process.platform !== "win32") {
  const target = `${process.platform}-${arch ?? process.arch}`;
  const build = DUGITE_BUILDS[target];
  if (!build) throw new Error(`no Git build pinned for ${target}`);
  const file = `dugite-native-${DUGITE.tag}-${DUGITE.commit}-${build.name}.tar.gz`;
  const archive = await pinnedDownload({ url: `https://github.com/desktop/dugite-native/releases/download/${DUGITE.tag}/${file}`, file, sha256: build.sha256, cache: "git-download", from: "dugite-native" });
  const git = path.join(out, "git");
  fs.mkdirSync(git, { recursive: true });
  execFileSync("tar", ["-xzf", archive, "-C", git], { stdio: "inherit" });
  const core = path.join(git, "libexec", "git-core");
  for (const f of fs.readdirSync(core)) if (!keepGitCore(f)) fs.rmSync(path.join(core, f), { recursive: true, force: true });
  // bin/git and bin/scalar are copies of what's in git-core; the launcher replaces them
  for (const rel of ["bin", "share/bash-completion"]) fs.rmSync(path.join(git, rel), { recursive: true, force: true });
  fs.mkdirSync(path.join(git, "bin"));
  fs.writeFileSync(path.join(git, "bin", "git"), GIT_LAUNCHER, { mode: 0o755 });
  fs.writeFileSync(path.join(git, "NOTICE"), gitNotice(build.name));
  for (const rel of ["libexec/git-core/git", "libexec/git-core/git-remote-https", "libexec/git-core/git-http-backend", "share/git-core/templates"]) if (!fs.existsSync(path.join(git, rel))) throw new Error(`the bundled Git is missing ${rel}`);
  // a build for another processor (Intel on Apple silicon) may not run here
  if (!arch || arch === process.arch) console.log(`bundled ${execFileSync(path.join(git, "bin", "git"), ["--version"], { encoding: "utf8" }).trim()}`);
  else console.log(`bundled Git ${DUGITE.git} for ${target}`);
}

// The app runs Bubble AI with itself as Node, which has no npm, and most harnesses (Claude Code,
// Codex, Gemini CLI, Kimi…) install with npm and run on Node. So every app carries the official
// Node.js with npm, and a computer with no Node.js (or an old one) still gets its agents.
// bin/bundled-node.mjs puts it on PATH. Pinned to the hashes nodejs.org publishes (SHASUMS256.txt).
const NODE_VERSION = "v24.22.3";
const NODE_BUILDS = {
  "darwin-arm64": { ext: "tar.gz", sha256: "ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd" },
  "darwin-x64": { ext: "tar.gz", sha256: "977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7" },
  "linux-arm64": { ext: "tar.gz", sha256: "261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8" },
  "linux-x64": { ext: "tar.gz", sha256: "061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2" },
  "win-arm64": { ext: "zip", sha256: "b3cc74a295b39d4f273271e96f58c06dd2b35757ca12abec64c7d0598b434f14" },
  "win-x64": { ext: "zip", sha256: "e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f" },
};

{
  const target = `${process.platform === "win32" ? "win" : process.platform}-${arch ?? process.arch}`;
  const build = NODE_BUILDS[target];
  if (!build) throw new Error(`no Node.js build pinned for ${target}`);
  const file = `node-${NODE_VERSION}-${target}.${build.ext}`;
  const archive = await pinnedDownload({ url: `https://nodejs.org/dist/${NODE_VERSION}/${file}`, file, sha256: build.sha256, cache: "node-download", from: "nodejs.org" });
  const node = path.join(out, "node");
  fs.mkdirSync(node, { recursive: true });
  // Windows' own tar (bsdtar) unpacks zip too
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
  execFileSync(tar, ["-xf", archive, "-C", node, "--strip-components=1"], { stdio: "inherit" });
  // only node and npm: headers, docs and corepack aren't needed to install or run a harness
  const unix = process.platform !== "win32";
  const lib = unix ? path.join(node, "lib", "node_modules") : path.join(node, "node_modules");
  for (const rel of ["include", "share", "CHANGELOG.md", "README.md", "install_tools.bat", "nodevars.bat"]) fs.rmSync(path.join(node, rel), { recursive: true, force: true });
  fs.rmSync(path.join(lib, "corepack"), { recursive: true, force: true });
  for (const f of unix ? ["bin/corepack"] : ["corepack", "corepack.cmd"]) fs.rmSync(path.join(node, f), { force: true });
  const bin = unix ? path.join(node, "bin", "node") : path.join(node, "node.exe");
  const npmCli = path.join(lib, "npm", "bin", "npm-cli.js");
  for (const f of [bin, npmCli]) if (!fs.existsSync(f)) throw new Error(`the bundled Node.js is missing ${path.relative(out, f)}`);
  // a build for another processor (Intel on Apple silicon) may not run here
  if (!arch || arch === process.arch) console.log(`bundled Node.js ${execFileSync(bin, ["-v"], { encoding: "utf8" }).trim()} with npm ${execFileSync(bin, [npmCli, "-v"], { encoding: "utf8" }).trim()}`);
  else console.log(`bundled Node.js ${NODE_VERSION} for ${target}`);
}

console.log(`Bubble AI runtime ready in ${path.relative(repo, out)}`);
