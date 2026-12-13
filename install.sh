#!/bin/sh
# Install Bubble AI without questions: curl -fsSL https://raw.githubusercontent.com/eireijie/bubble-ai/main/install.sh | sh
# Join instead: ... | sh -s join [invite-link]
# Legacy: --hub-server, --hub URL --token VALUE, --name NAME, --dir DIR,
# --yes, --no-service, --no-device and --no-open are still accepted.
set -eu

GITHUB_REPO="eireijie/bubble-ai"
BUBBLE_REPO="${BUBBLE_REPO-${WISP_REPO-${WARREN_REPO-https://github.com/$GITHUB_REPO.git}}}"
DIR="${BUBBLE_DIR-${WISP_DIR-${WARREN_DIR-$HOME/bubble-ai}}}"
# Reuse an existing checkout (from before the renames) so an update never installs a second hub.
if [ -z "${BUBBLE_DIR+x}${WISP_DIR+x}${WARREN_DIR+x}" ] && [ ! -e "$DIR" ]; then
  if [ -d "$HOME/wisp/.git" ]; then DIR="$HOME/wisp"; elif [ -d "$HOME/warren/.git" ]; then DIR="$HOME/warren"; fi
fi
MODE=hub HUB= TOKEN= NAME= INVITE= SERVICE=1 DEVICE=1 OPEN=1
fail() { printf '%s\n' "✗ $*" >&2; exit 1; }
value() { [ -n "$2" ] || fail "$1 needs a value."; }
while [ $# -gt 0 ]; do
  case "$1" in
    join) MODE=join; if [ $# -gt 1 ]; then case "$2" in -*) ;; *) INVITE="$2"; shift ;; esac; fi ;;
    --hub-server) MODE=hub ;;
    --hub) [ -n "${2:-}" ] || fail "--hub needs a value, for example: --hub http://my-server:4747"; HUB="$2"; MODE=device; shift ;;
    --token) value "$1" "${2:-}"; TOKEN="$2"; shift ;;
    --name) value "$1" "${2:-}"; NAME="$2"; shift ;;
    --dir) value "$1" "${2:-}"; DIR="$2"; shift ;;
    --yes|-y) : ;;
    --no-service) SERVICE= ;;
    --no-device) DEVICE= ;;
    --no-open) OPEN= ;;
    -h|--help) printf '%s\n' 'Bubble AI' 'Usage: install.sh [join [invite-link]] [--dir DIR] [--no-service] [--no-open]' 'Legacy: --hub-server | --hub URL --token VALUE [--name NAME]'; exit 0 ;;
    *) fail "Unknown option: $1" ;;
  esac
  shift
done
# Invite links work in the older address option too.
case "$HUB" in */join/*) MODE=join; INVITE="$HUB" ;; esac
if [ "$MODE" = device ]; then [ -n "$HUB" ] && [ -n "$TOKEN" ] || fail 'Use join [invite-link], or provide both --hub and --token.'; fi
printf '%s\n' 'Bubble AI'
command -v curl >/dev/null 2>&1 || fail 'Install curl, then run this installer again.'
STATE="$HOME/.bubble-ai"
# An older Wisp or Warren home moves to ~/.bubble-ai with `bubble-ai migrate` below; until then it stays in use.
if [ ! -e "$STATE" ]; then
  if [ -d "$HOME/.wisp" ] && [ ! -L "$HOME/.wisp" ]; then STATE="$HOME/.wisp"
  elif [ -d "$HOME/.warren" ] && [ ! -L "$HOME/.warren" ]; then STATE="$HOME/.warren"; fi
fi
mkdir -p "$STATE/runtime"
LOG="$STATE/install.log"
TEMP=$(mktemp -d "${TMPDIR:-/tmp}/wisp-install.XXXXXX")
trap 'rm -rf "$TEMP"' EXIT HUP INT TERM
quiet() { "$@" >>"$LOG" 2>&1 || fail "Couldn't finish getting ready; check $LOG and run bubble-ai doctor."; }
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
  else fail 'Install a SHA-256 checker, then run this installer again.'; fi
}
node_major() { "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
RUNTIME="$STATE/runtime/node"
if command -v node >/dev/null 2>&1 && [ "$(node_major "$(command -v node)")" -ge 22 ]; then
  NODE=$(command -v node)
elif [ -x "$RUNTIME/bin/node" ] && [ "$(node_major "$RUNTIME/bin/node")" -ge 22 ]; then
  NODE="$RUNTIME/bin/node"
else
  case "$(uname -s)" in Darwin) system=darwin ;; Linux) system=linux ;; *) fail 'Use install.ps1 on Windows.' ;; esac
  case "$(uname -m)" in arm64|aarch64) arch=arm64 ;; x86_64|amd64) arch=x64 ;; armv7l) arch=armv7l ;; *) fail 'This computer needs a supported Node 22 installation.' ;; esac
  printf '%s\n' '◌ Getting Node 22 ready…'
  quiet curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt -o "$TEMP/SHASUMS256.txt"
  archive=$(awk -v suffix="-$system-$arch.tar.gz" '$2 ~ (suffix "$") {print $2; exit}' "$TEMP/SHASUMS256.txt")
  [ -n "$archive" ] || fail 'Node 22 is unavailable for this computer.'
  quiet curl -fsSL "https://nodejs.org/dist/latest-v22.x/$archive" -o "$TEMP/$archive"
  expected=$(awk -v file="$archive" '$2 == file {print $1}' "$TEMP/SHASUMS256.txt")
  if command -v sha256sum >/dev/null 2>&1; then actual=$(sha256sum "$TEMP/$archive" | awk '{print $1}')
  elif command -v shasum >/dev/null 2>&1; then actual=$(shasum -a 256 "$TEMP/$archive" | awk '{print $1}')
  else fail 'Install a SHA-256 checker, then run this installer again.'; fi
  [ "$actual" = "$expected" ] || fail 'The Node 22 download was incomplete; run this installer again.'
  mkdir -p "$TEMP/runtime"
  quiet tar -xzf "$TEMP/$archive" -C "$TEMP/runtime" --strip-components=1
  rm -rf "$RUNTIME"
  mv "$TEMP/runtime" "$RUNTIME"
  NODE="$RUNTIME/bin/node"
  printf '%s\n' '✓ Downloaded Node 22'
fi
export PATH="$(dirname "$NODE"):$PATH"
# Git: a fresh Mac has only Apple's stub /usr/bin/git (it opens a developer-tools dialog and fails), and
# many Linux computers have none. Then Bubble AI brings its own: dugite-native, the portable Git GitHub
# Desktop ships, pinned like the desktop app's copy (apps/desktop/scripts/git-launcher.mjs, DUGITE_BUILDS).
# It's laid out like the app's copy, with the same launcher at bin/git (GIT_LAUNCHER there; a test keeps
# the pins and the launcher in step), and bin/bundled-git.mjs finds it in $STATE/runtime/git for the hub
# and the device later.
git_works() {
  g=$(command -v git 2>/dev/null) || return 1
  if [ "$(uname -s)" = Darwin ] && [ "$g" = /usr/bin/git ]; then
    dev=$(/usr/bin/xcode-select -p 2>/dev/null) || return 1
    [ -x "$dev/usr/bin/git" ] || return 1
  fi
  "$g" --version >/dev/null 2>&1
}
OWN_GIT="$STATE/runtime/git"
if [ -x "$OWN_GIT/bin/git" ] && ! git_works; then export PATH="$OWN_GIT/bin:$PATH"; fi
if ! git_works; then
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) git_name=macOS-arm64 git_sha=a882ec6882416b57d212a22bac845ae27944f96cf73453a864f6a12c17863a79 ;;
    Darwin-x86_64) git_name=macOS-x64 git_sha=3fdb0c2f102fe0273d64b5d5fb77315c19f2b4648a154593723cb9ed98f2bc7d ;;
    Linux-aarch64|Linux-arm64) git_name=ubuntu-arm64 git_sha=8626f036e1235f5b209d8331c368d85a9790988fb21a443e5f61662a178abcb6 ;;
    Linux-x86_64|Linux-amd64) git_name=ubuntu-x64 git_sha=e5bc3e8e80b57a5bcd8da18d59b23f5b39533d19019ac1d50b0bd34f051d111d ;;
    *) fail 'Install Git, then run this installer again.' ;;
  esac
  git_url="https://github.com/desktop/dugite-native/releases/download/v2.56.1/dugite-native-v2.56.1-238326e-$git_name.tar.gz"
  # someone who chooses another copy (a mirror; the tests) gives its address and hash together
  if [ -n "${BUBBLE_GIT_DOWNLOAD:-}" ]; then git_url="$BUBBLE_GIT_DOWNLOAD"; git_sha="${BUBBLE_GIT_SHA256:?BUBBLE_GIT_DOWNLOAD needs BUBBLE_GIT_SHA256}"; fi
  printf '%s\n' '◌ Getting Git ready…'
  quiet curl -fsSL "$git_url" -o "$TEMP/git.tar.gz"
  [ "$(sha256 "$TEMP/git.tar.gz")" = "$git_sha" ] || fail 'The Git download was incomplete; run this installer again.'
  mkdir -p "$TEMP/git"
  quiet tar -xzf "$TEMP/git.tar.gz" -C "$TEMP/git"
  # only git, its git-* helpers and mergetools, as the app keeps (keepGitCore): not Git LFS or its credential manager (.NET)
  for f in "$TEMP/git/libexec/git-core/"*; do
    n=$(basename "$f")
    case "$n" in git-lfs*|git-credential-manager*) rm -rf "$f" ;; git|git-*|mergetools) ;; *) rm -rf "$f" ;; esac
  done
  # bin/git and bin/scalar are copies of what's in git-core; the launcher replaces them
  rm -rf "$TEMP/git/bin" "$TEMP/git/share/bash-completion"
  mkdir -p "$TEMP/git/bin"
  # it can sit in any folder, so the launcher says where its helpers are (as GitHub Desktop does)
  cat >"$TEMP/git/bin/git" <<'SH'
#!/bin/sh
# Bubble AI's own Git (dugite-native v2.56.1): it can sit in any folder, so say where its helpers are.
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
SH
  chmod 755 "$TEMP/git/bin/git"
  rm -rf "$OWN_GIT"
  mv "$TEMP/git" "$OWN_GIT"
  export PATH="$OWN_GIT/bin:$PATH"
  git_works || fail "Bubble AI's Git didn't start; check $LOG and run this installer again."
  printf '%s\n' '✓ Downloaded Git'
fi
# Update only a clean checkout; never discard someone's local changes.
if [ -d "$DIR/.git" ]; then
  origin=$(git -C "$DIR" remote get-url origin)
  case "$origin" in https://github.com/eireijie/warren|https://github.com/eireijie/warren.git|git@github.com:eireijie/warren.git) git -C "$DIR" remote set-url origin "$BUBBLE_REPO" ;; esac
  quiet git -C "$DIR" pull --ff-only
else
  [ ! -e "$DIR" ] || fail "$DIR exists; choose another folder with --dir."
  quiet git clone "$BUBBLE_REPO" "$DIR"
fi
cd "$DIR"
DIR=$(pwd -P)
printf '%s\n' '◌ Getting Bubble AI ready…'
quiet npm ci --no-audit --no-fund --loglevel=error
quiet npm ci --prefix bin --no-audit --no-fund --loglevel=error
if [ "$MODE" = hub ]; then quiet npm run build --silent; fi
printf '%s\n' '✓ Downloaded Bubble AI'
# Move an older Warren home and services to Bubble AI before starting anything under the new name.
quiet "$NODE" "$DIR/bin/bubble-ai.mjs" migrate
if [ "$STATE" != "$HOME/.bubble-ai" ] && [ -d "$HOME/.bubble-ai" ]; then
  case "$NODE" in "$STATE/"*) NODE="$HOME/.bubble-ai/${NODE#"$STATE/"}" ;; esac
  STATE="$HOME/.bubble-ai"
  LOG="$STATE/install.log"
fi
BIN="$HOME/.local/bin"
mkdir -p "$BIN"
# Wrappers keep using the selected runtime in new terminals without a system Node.
"$NODE" --input-type=commonjs - "$BIN" "$DIR" "$NODE" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const [bin, dir, node] = process.argv.slice(2);
const quote = s => "'" + s.replace(/'/g, "'\\''") + "'";
// bubble-ai is the command now; wisp stays as another name for it, since older notes and scripts use it
for (const name of ['bubble-ai', 'bubble-ai-mcp', 'bubble-ai-hub', 'wisp', 'wisp-mcp', 'wisp-hub']) {
  const file = path.join(bin, name);
  try { fs.unlinkSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  fs.writeFileSync(file, '#!/bin/sh\nexec ' + quote(node) + ' ' + quote(path.join(dir, 'bin', name.replace(/^wisp/, 'bubble-ai') + '.mjs')) + ' "$@"\n', { mode: 0o755 });
}
// the old Warren commands, when they belong to this checkout or the old ~/warren one
const ours = [path.join(dir, 'bin'), path.join(process.env.HOME || '', 'warren', 'bin')];
for (const name of ['warren', 'warren-mcp', 'warren-hub']) {
  const file = path.join(bin, name);
  try {
    const target = fs.lstatSync(file).isSymbolicLink() ? fs.readlinkSync(file) : fs.readFileSync(file, 'utf8');
    if (ours.some((d) => target.includes(d + path.sep))) fs.unlinkSync(file);
  } catch {}
}
JS
export PATH="$BIN:$PATH"
case "${SHELL:-}" in */zsh) profile="$HOME/.zshrc" ;; */bash) profile="$HOME/.bashrc" ;; *) profile="$HOME/.profile" ;; esac
if ! grep -Fq 'export PATH="$HOME/.local/bin:$PATH"' "$profile" 2>/dev/null; then printf '\nexport PATH="$HOME/.local/bin:$PATH"\n' >>"$profile"; fi
if [ "$MODE" = join ]; then
  set --
  [ -z "$INVITE" ] || set -- "$INVITE"
  [ -z "$NAME" ] || set -- "$@" --name "$NAME"
  [ -n "$SERVICE" ] || set -- "$@" --no-service
  bubble-ai join "$@"
elif [ "$MODE" = device ]; then
  set -- --hub "$HUB" --token "$TOKEN"
  [ -z "$NAME" ] || set -- "$@" --name "$NAME"
  if [ -n "$SERVICE" ]; then quiet bubble-ai service install node "$@"; printf '%s\n' '✓ This computer joined'
  else printf '%s\n' '✓ Installed Bubble AI; use the existing connection flags with bubble-ai node start'; fi
elif [ -n "$SERVICE" ]; then
  quiet bubble-ai service install hub
  P=$(bubble-ai service status hub --json 2>/dev/null | "$NODE" -pe 'JSON.parse(require("node:fs").readFileSync(0, "utf8"))[0].port || ""' 2>/dev/null || true)
  [ -n "$P" ] || P="${PORT:-4747}"
  up=
  for _ in $(seq 1 30); do
    if curl -fsS --max-time 2 "http://127.0.0.1:$P/healthz" >/dev/null 2>&1; then up=1; break; fi
    sleep 1
  done
  [ -n "$up" ] || fail 'Bubble AI did not start; run bubble-ai doctor.'
  printf '%s\n' '✓ Started Bubble AI (starts again when you log in)'
  LINK=$(PORT="$P" bubble-ai setup-code 2>/dev/null | grep -v 'already has an owner' || true)
  [ -z "$LINK" ] || printf '%s\n' "$LINK"
  if [ -n "$DEVICE" ]; then
    set -- --local
    [ -z "$NAME" ] || set -- "$@" --name "$NAME"
    if bubble-ai service install node "$@" >>"$LOG" 2>&1; then printf '%s\n' '✓ This computer is ready to join when you finish getting ready'
    else printf '%s\n' '✗ This computer needs a check; run bubble-ai doctor'; exit 1; fi
  fi
  apps=
  for app in claude codex gemini hermes kimi qwen; do
    if command -v "$app" >/dev/null 2>&1; then apps="${apps:+$apps, }$app"; fi
  done
  if [ -n "$apps" ]; then printf '%s\n' "✓ Found agent apps: $apps"; else printf '%s\n' '◌ Agent apps can be added in Bubble AI'; fi
  if command -v tailscale >/dev/null 2>&1 || [ -e /Applications/Tailscale.app ]; then printf '%s\n' '✓ Found Tailscale'; fi
  URL="http://localhost:$P"
  # setup-code prints "Make your account at http://localhost:<port>/#/setup/<code>"
  found=$(printf '%s\n' "$LINK" | sed -n 's|.*\(http://localhost:[0-9][0-9]*/#/setup/[^[:space:]]*\).*|\1|p' | head -n 1)
  [ -n "$found" ] && URL=$found
  printf '%s\n' "Opening Bubble AI in your browser… $URL"
  if [ -n "$OPEN" ] && [ -z "${SSH_CONNECTION:-}" ]; then
    if [ "$(uname -s)" = Darwin ]; then open "$URL" >/dev/null 2>&1 || true
    elif command -v xdg-open >/dev/null 2>&1 && { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; }; then (xdg-open "$URL" >/dev/null 2>&1 &) || true; fi
  fi
else
  printf '%s\n' '✓ Installed Bubble AI; start it with: bubble-ai service install hub'
fi
printf '%s\n' 'Other computers → Install Bubble AI there, then run bubble-ai join' 'Phones → Open Add a device in Bubble AI and scan the code' 'Stuck? → bubble-ai doctor'
