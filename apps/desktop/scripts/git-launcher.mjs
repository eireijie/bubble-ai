// The Mac and Linux apps' own Git (dugite-native, staged by bundle-bubble-ai.mjs) and how it starts.
// Kept apart from the bundle script so the tests can run the launcher without bundling anything.

/** The pinned dugite-native release: GitHub Desktop's portable Git. */
export const DUGITE = { tag: "v2.56.1", commit: "238326e", git: "2.56.1" };

/** Each system's build, pinned to the SHA-256 dugite-native publishes beside it (<file>.sha256). */
export const DUGITE_BUILDS = {
  "darwin-arm64": { name: "macOS-arm64", sha256: "a882ec6882416b57d212a22bac845ae27944f96cf73453a864f6a12c17863a79" },
  "darwin-x64": { name: "macOS-x64", sha256: "3fdb0c2f102fe0273d64b5d5fb77315c19f2b4648a154593723cb9ed98f2bc7d" },
  "linux-arm64": { name: "ubuntu-arm64", sha256: "8626f036e1235f5b209d8331c368d85a9790988fb21a443e5f61662a178abcb6" },
  "linux-x64": { name: "ubuntu-x64", sha256: "e5bc3e8e80b57a5bcd8da18d59b23f5b39533d19019ac1d50b0bd34f051d111d" },
};

/**
 * What's kept of libexec/git-core: git, its git-* helpers and the scripts git-mergetool reads. Git
 * LFS and Git Credential Manager (.NET, over 100 MB) come in the same folder and aren't used.
 */
export const keepGitCore = (f) => (f === "git" || f.startsWith("git-") || f === "mergetools") && !/^git-(lfs|credential-manager)/.test(f);

/**
 * bin/git: this Git can sit in any folder, so the launcher says where its helpers and templates are.
 * The person's own git never sees these settings: only this launcher sets them, for this Git. Its
 * libcurl is the system's, which knows where the system keeps its certificates; the bundled ones
 * are only for a Linux with none in the usual places.
 */
export const GIT_LAUNCHER = `#!/bin/sh
# Bubble AI's own Git (dugite-native ${DUGITE.tag}): it can sit in any folder, so say where its helpers are.
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P) || exit 127
GIT_EXEC_PATH="$root/libexec/git-core"
GIT_TEMPLATE_DIR="$root/share/git-core/templates"
export GIT_EXEC_PATH GIT_TEMPLATE_DIR
if [ -z "$GIT_SSL_CAINFO" ] && [ -f "$root/ssl/cacert.pem" ]; then
  ca=
  for f in /etc/ssl/certs/ca-certificates.crt /etc/pki/tls/certs/ca-bundle.crt /etc/ssl/ca-bundle.pem /etc/ssl/cert.pem; do
    if [ -f "$f" ]; then ca=$f; break; fi
  done
  if [ -z "$ca" ]; then GIT_SSL_CAINFO="$root/ssl/cacert.pem"; export GIT_SSL_CAINFO; fi
fi
exec "$GIT_EXEC_PATH/git" "$@"
`;

/** The notice beside the bundled Git (it's GPLv2: say what it is and where its source is). */
export const gitNotice = (buildName) =>
  `Git ${DUGITE.git}, unmodified, as built by GitHub's dugite-native ${DUGITE.tag} (${buildName}), with Git LFS and Git Credential Manager left out.\n` +
  `Git is free software under the GNU General Public License, version 2. Source code:\n` +
  `  https://github.com/git/git/tree/v${DUGITE.git}\n  https://github.com/desktop/dugite-native/tree/${DUGITE.tag}\n`;
