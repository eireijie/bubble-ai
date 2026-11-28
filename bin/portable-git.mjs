// The Git that Bubble AI brings on a Mac or Linux computer that has none (a fresh Mac has only a stub
// /usr/bin/git that asks to install Apple's developer tools). It's dugite-native, the relocatable
// build of Git that GitHub Desktop ships, pinned to the hashes GitHub publishes for the release.
// The desktop app carries it (apps/desktop/scripts/bundle-bubble-ai.mjs) and install.sh downloads the
// same one into ~/.bubble-ai/runtime/git (a test keeps the two pins in step). Windows uses Git for
// Windows' MinGit instead.
import fs from "node:fs";
import path from "node:path";

export const PORTABLE_GIT = {
  version: "v2.56.1",
  build: "238326e",
  targets: {
    "darwin-arm64": { name: "macOS-arm64", sha256: "a882ec6882416b57d212a22bac845ae27944f96cf73453a864f6a12c17863a79" },
    "darwin-x64": { name: "macOS-x64", sha256: "3fdb0c2f102fe0273d64b5d5fb77315c19f2b4648a154593723cb9ed98f2bc7d" },
    "linux-arm64": { name: "ubuntu-arm64", sha256: "8626f036e1235f5b209d8331c368d85a9790988fb21a443e5f61662a178abcb6" },
    "linux-x64": { name: "ubuntu-x64", sha256: "e5bc3e8e80b57a5bcd8da18d59b23f5b39533d19019ac1d50b0bd34f051d111d" },
  },
};

/** The download for a system and processor ("darwin-arm64"), or null when none is pinned. */
export function portableGitDownload(target) {
  const t = PORTABLE_GIT.targets[target];
  if (!t) return null;
  const file = `dugite-native-${PORTABLE_GIT.version}-${PORTABLE_GIT.build}-${t.name}.tar.gz`;
  return { file, sha256: t.sha256, url: `https://github.com/desktop/dugite-native/releases/download/${PORTABLE_GIT.version}/${file}` };
}

/**
 * dugite-native's Git is built for prefix "/", so it has to be told where its helpers (https, the
 * http backend Obsidian sync uses) and templates are, as GitHub Desktop does. `cmd/git` is a small
 * script that does that and runs the real one; it's what goes on PATH, so everything Bubble AI and its
 * agents run (the vault, the Hermes installer, a harness) finds a working `git`.
 */
export const GIT_WRAPPER = `#!/bin/sh
# Bubble AI's own Git (dugite-native): tell it where its parts are, then run it.
here=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
GIT_EXEC_PATH="$here/libexec/git-core"
GIT_TEMPLATE_DIR="$here/share/git-core/templates"
export GIT_EXEC_PATH GIT_TEMPLATE_DIR
if [ "$(uname -s)" = Linux ]; then
  PREFIX="$here"
  export PREFIX
  if [ -z "\${GIT_SSL_CAINFO:-}" ] && [ -f "$here/ssl/cacert.pem" ]; then GIT_SSL_CAINFO="$here/ssl/cacert.pem"; export GIT_SSL_CAINFO; fi
fi
exec "$here/bin/git" "$@"
`;

/**
 * Leave only Git: the download also carries Git Credential Manager (a .NET app, most of its size) and
 * Git LFS, which Bubble AI doesn't use (agents sign in through the person's password manager).
 */
export function prunePortableGit(dir) {
  const core = path.join(dir, "libexec", "git-core");
  for (const name of fs.readdirSync(core)) {
    const keep = name === "mergetools" || name === "scalar" || (name.startsWith("git") && !name.startsWith("git-credential-manager") && name !== "git-lfs");
    if (!keep) fs.rmSync(path.join(core, name), { recursive: true, force: true });
  }
  fs.mkdirSync(path.join(dir, "cmd"), { recursive: true });
  fs.writeFileSync(path.join(dir, "cmd", "git"), GIT_WRAPPER, { mode: 0o755 });
  for (const f of ["bin/git", "libexec/git-core/git-remote-https", "libexec/git-core/git-http-backend", "share/git-core/templates"]) {
    if (!fs.existsSync(path.join(dir, f))) throw new Error(`the portable Git is missing ${f}`);
  }
}
