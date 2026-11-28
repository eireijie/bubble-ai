import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// bin/bundled-git.mjs puts Bubble AI's own Git on PATH, and bin/portable-git.mjs makes the Mac and
// Linux copy (the desktop app's, and install.sh's in ~/.bubble-ai/runtime/git).
const bin = (f: string) => fileURLToPath(new URL(`../../../bin/${f}`, import.meta.url));
const load = async (f: string) => {
  const before = process.env.PATH;
  try {
    return await import(pathToFileURL(bin(f)).href);
  } finally {
    process.env.PATH = before;
  }
};
const { withBundledGit } = await load("bundled-git.mjs");
const { GIT_WRAPPER, PORTABLE_GIT, portableGitDownload, prunePortableGit } = await load("portable-git.mjs");
const installSh = fs.readFileSync(fileURLToPath(new URL("../../../install.sh", import.meta.url)), "utf8");

const temporary: string[] = [];
afterEach(() => temporary.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bubble-git-")));
  temporary.push(d);
  return d;
};

describe("where Bubble AI's own Git goes on PATH", () => {
  const own = "/app/wisp/git/cmd";
  const has = (...dirs: string[]) => (f: string) => dirs.some((d) => f === path.posix.join(d, "git"));
  const opts = (exists: (f: string) => boolean, platform = "darwin", developerTools = () => true) => ({ platform, candidates: [own, "/home/me/.bubble-ai/runtime/git/cmd"], exists, developerTools });

  it("fills the gap when this computer has no Git", () => {
    expect(withBundledGit("/usr/bin:/bin", opts(has(own), "linux"))).toBe(`/usr/bin:/bin:${own}`);
  });
  it("comes after a Git the person installed", () => {
    expect(withBundledGit("/opt/homebrew/bin:/usr/bin", opts(has(own, "/opt/homebrew/bin", "/usr/bin"), "darwin", () => false))).toBe(`/opt/homebrew/bin:/usr/bin:${own}`);
  });
  it("comes before Apple's stub /usr/bin/git on a Mac without the developer tools (it would open a dialog and fail)", () => {
    expect(withBundledGit("/usr/bin:/bin", opts(has(own, "/usr/bin"), "darwin", () => false))).toBe(`${own}:/usr/bin:/bin`);
  });
  it("leaves /usr/bin/git first once the developer tools are installed", () => {
    expect(withBundledGit("/usr/bin:/bin", opts(has(own, "/usr/bin"), "darwin", () => true))).toBe(`/usr/bin:/bin:${own}`);
  });
  it("uses the one install.sh downloaded when the app carries none", () => {
    expect(withBundledGit("/usr/bin", opts(has("/home/me/.bubble-ai/runtime/git/cmd"), "linux"))).toBe("/usr/bin:/home/me/.bubble-ai/runtime/git/cmd");
  });
  it("leaves PATH alone when Bubble AI has no Git here (run from source) or it's already there", () => {
    expect(withBundledGit("/usr/bin", opts(() => false, "linux"))).toBe("/usr/bin");
    expect(withBundledGit(`/usr/bin:${own}`, opts(has(own), "linux"))).toBe(`/usr/bin:${own}`);
  });
  it("on Windows, finds git.exe and compares folders without case", () => {
    const win = { platform: "win32", candidates: ["C:\\App\\wisp\\git\\cmd"], exists: (f: string) => f === "C:\\App\\wisp\\git\\cmd\\git.exe", developerTools: () => false };
    expect(withBundledGit("C:\\Windows\\System32", win)).toBe("C:\\Windows\\System32;C:\\App\\wisp\\git\\cmd");
    expect(withBundledGit("c:\\app\\wisp\\git\\cmd;C:\\Windows", win)).toBe("c:\\app\\wisp\\git\\cmd;C:\\Windows");
  });
});

describe.skipIf(process.platform === "win32")("the portable Git for Mac and Linux", () => {
  /** A stand-in for dugite-native's layout: its git prints the variables the wrapper sets. */
  function fakeDownload() {
    const dir = tmp();
    const core = path.join(dir, "libexec", "git-core");
    fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
    fs.mkdirSync(path.join(dir, "share", "git-core", "templates"), { recursive: true });
    fs.mkdirSync(path.join(core, "mergetools"), { recursive: true });
    fs.mkdirSync(path.join(core, "de"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bin", "git"), '#!/bin/sh\nprintf "%s|%s|%s\\n" "$GIT_EXEC_PATH" "$GIT_TEMPLATE_DIR" "$*"\n', { mode: 0o755 });
    for (const f of ["git", "git-remote-http", "git-http-backend", "git-upload-pack", "scalar", "git-credential-manager", "git-credential-manager.dll", "git-lfs", "Avalonia.Base.dll", "libSkiaSharp.dylib", "NOTICE"]) fs.writeFileSync(path.join(core, f), "x");
    fs.symlinkSync("git-remote-http", path.join(core, "git-remote-https"));
    return dir;
  }

  it("is pinned for each Mac and Linux processor, with the same files and hashes as install.sh", () => {
    for (const target of ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"]) {
      const d = portableGitDownload(target)!;
      expect(d.url).toBe(`https://github.com/desktop/dugite-native/releases/download/${PORTABLE_GIT.version}/${d.file}`);
      expect(d.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(installSh).toContain(`git_name=${PORTABLE_GIT.targets[target].name} git_sha=${d.sha256}`);
    }
    expect(installSh).toContain(`https://github.com/desktop/dugite-native/releases/download/${PORTABLE_GIT.version}/dugite-native-${PORTABLE_GIT.version}-${PORTABLE_GIT.build}-$git_name.tar.gz`);
    expect(portableGitDownload("win32-x64")).toBeNull();
  });

  it("keeps only Git (no credential manager or LFS) and writes the wrapper install.sh writes too", () => {
    const dir = fakeDownload();
    prunePortableGit(dir);
    expect(fs.readdirSync(path.join(dir, "libexec", "git-core")).sort()).toEqual(["git", "git-http-backend", "git-remote-http", "git-remote-https", "git-upload-pack", "mergetools", "scalar"]);
    expect(fs.readFileSync(path.join(dir, "cmd", "git"), "utf8")).toBe(GIT_WRAPPER);
    const heredoc = installSh.match(/<<'SH'\n([\s\S]*?)\nSH\n/)![1];
    expect(`${heredoc}\n`).toBe(GIT_WRAPPER);
  });

  it("says when the download isn't what it should be", () => {
    const dir = fakeDownload();
    fs.rmSync(path.join(dir, "libexec", "git-core", "git-http-backend"));
    expect(() => prunePortableGit(dir)).toThrow(/missing libexec\/git-core\/git-http-backend/);
  });

  it("runs from wherever it was put, telling Git where its helpers and templates are", () => {
    const dir = fakeDownload();
    prunePortableGit(dir);
    const moved = path.join(tmp(), "somewhere else");
    fs.renameSync(dir, moved);
    const out = execFileSync(path.join(moved, "cmd", "git"), ["clone", "a b"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } }).trim();
    expect(out).toBe(`${moved}/libexec/git-core|${moved}/share/git-core/templates|clone a b`);
  });
});
