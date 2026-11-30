import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DUGITE, DUGITE_BUILDS, GIT_LAUNCHER, keepGitCore } from "../scripts/git-launcher.mjs";

// The Mac and Linux apps start their own Git through a small launcher (bin/git) that says where its
// helpers are. Each test builds a throwaway copy of that layout with a stand-in git that reports
// what it was started with.
const temporary: string[] = [];
afterEach(() => temporary.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function fakeBundledGit(opts: { cacert?: boolean } = {}) {
  // a space in the path, like "/Applications/Bubble AI.app"
  const root = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bubble-git-launcher-"))), "Bubble AI.app", "wisp", "git");
  temporary.push(path.dirname(path.dirname(path.dirname(root))));
  const core = path.join(root, "libexec", "git-core");
  fs.mkdirSync(core, { recursive: true });
  fs.mkdirSync(path.join(root, "share", "git-core", "templates"), { recursive: true });
  fs.writeFileSync(path.join(core, "git"), '#!/bin/sh\nprintf "%s\\n" "exec=$GIT_EXEC_PATH" "templates=$GIT_TEMPLATE_DIR" "ca=$GIT_SSL_CAINFO" "args=$*"\n', { mode: 0o755 });
  if (opts.cacert) {
    fs.mkdirSync(path.join(root, "ssl"));
    fs.writeFileSync(path.join(root, "ssl", "cacert.pem"), "");
  }
  fs.mkdirSync(path.join(root, "bin"));
  fs.writeFileSync(path.join(root, "bin", "git"), GIT_LAUNCHER, { mode: 0o755 });
  return root;
}

/** Run `git` the way the hub does: found on PATH by name. */
function run(root: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const out = execFileSync("git", args, { encoding: "utf8", env: { PATH: `${path.join(root, "bin")}:/usr/bin:/bin`, ...env } });
  return Object.fromEntries(out.trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
}

const systemCa = ["/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt", "/etc/ssl/ca-bundle.pem", "/etc/ssl/cert.pem"].some((f) => fs.existsSync(f));

describe.skipIf(process.platform === "win32")("the bundled Git's launcher", () => {
  it("starts the real git with its helpers and templates, from a folder with a space in it", () => {
    const root = fakeBundledGit();
    const got = run(root, ["commit", "-m", "two words"]);
    expect(got.exec).toBe(path.join(root, "libexec", "git-core"));
    expect(got.templates).toBe(path.join(root, "share", "git-core", "templates"));
    expect(got.args).toBe("commit -m two words");
  });

  it("uses the system's certificates when it has them, its own only when it has none", () => {
    const root = fakeBundledGit({ cacert: true });
    expect(run(root, ["--version"]).ca).toBe(systemCa ? "" : path.join(root, "ssl", "cacert.pem"));
  });

  it("keeps a certificate bundle the person chose", () => {
    const root = fakeBundledGit({ cacert: true });
    expect(run(root, ["--version"], { GIT_SSL_CAINFO: "/mine.pem" }).ca).toBe("/mine.pem");
  });

  it("sets no certificates when it carries none (the Mac builds use the keychain)", () => {
    const root = fakeBundledGit();
    expect(run(root, ["--version"]).ca).toBe("");
  });
});

describe("what's kept of the downloaded Git", () => {
  it("keeps git and its helpers", () => {
    for (const f of ["git", "git-remote-https", "git-http-backend", "git-upload-pack", "git-sh-setup", "mergetools"]) expect(keepGitCore(f)).toBe(true);
  });
  it("leaves out Git LFS, Git Credential Manager and its .NET runtime", () => {
    for (const f of ["git-lfs", "git-credential-manager", "git-credential-manager.dll", "libcoreclr.dylib", "System.Private.CoreLib.dll", "createdump", "scalar", "de"]) expect(keepGitCore(f)).toBe(false);
  });
  it("is pinned for every Mac and Linux the app is built for", () => {
    expect(Object.keys(DUGITE_BUILDS).sort()).toEqual(["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"]);
    for (const b of Object.values(DUGITE_BUILDS)) expect(b.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

// install.sh downloads the same Git for a computer that has none (a device installed from the
// terminal), so its pins and its launcher have to move with the app's.
describe("install.sh's Git", () => {
  const installSh = fs.readFileSync(new URL("../../../install.sh", import.meta.url), "utf8");
  it("downloads the release the app is pinned to, checked against the same hashes", () => {
    expect(installSh).toContain(`/download/${DUGITE.tag}/dugite-native-${DUGITE.tag}-${DUGITE.commit}-`);
    for (const b of Object.values(DUGITE_BUILDS)) expect(installSh).toContain(b.sha256);
  });
  it("writes the app's launcher, word for word", () => {
    const heredoc = /<<'SH'\n([\s\S]*?\n)SH\n/.exec(installSh)?.[1];
    expect(heredoc).toBe(GIT_LAUNCHER);
  });
});
