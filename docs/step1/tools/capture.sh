#!/usr/bin/env bash
# Reproducible, isolated before/after screenshots of the Bubble web app.
#   docs/step1/tools/capture.sh <git-ref> <before|after>
# Exports <git-ref> to a temp dir, builds it, runs two throwaway hubs (fresh + seeded) on spare ports with a
# throwaway HOME, drives a separate headless Chrome, writes docs/step1/screens/<label>/{desktop,phone}/*.png + INDEX.md.
# It only ever stops the processes it started. The temp dir is deleted on success and kept (and printed) on failure.
# Isolation: npm ci, the build, curl, node (ports, seed, shoot) and Chrome all run under `env -i` with only
# PATH, LANG and a HOME/TMPDIR/npm cache inside the temp dir. See README.md for the exact contract.
#   --check-env     set the environment up, run the self-check, print variable NAMES, and stop (no build, no hubs)
#   OUT_DIR=<abs>   write <abs>/<label>/ instead of docs/step1/screens/<label>/
set -euo pipefail

CHECK_ONLY=0
if [[ "${1:-}" == "--check-env" ]]; then CHECK_ONLY=1; shift; fi
REF="${1:-}"; LABEL="${2:-}"
if [[ -z "$REF" || ! "$LABEL" =~ ^(before|after|scratch-[a-z0-9-]+)$ ]]; then
  echo "usage: $0 [--check-env] <git-ref> <before|after|scratch-NAME>   (OUT_DIR=/abs/path to write elsewhere)" >&2; exit 2
fi
TOOLS="$(cd "$(dirname "$0")" && pwd)"
REPO="$(git -C "$TOOLS" rev-parse --show-toplevel)"
FULL="$(git -C "$REPO" rev-parse --verify "$REF^{commit}")"
OUT="${OUT_DIR:-$REPO/docs/step1/screens}"
if [[ "$OUT" != /* ]]; then echo "OUT_DIR must be an absolute path" >&2; exit 2; fi
TMP="$(mktemp -d "${TMPDIR:-/tmp}/step1-capture.XXXXXX")"
TMP="$(cd "$TMP" && pwd -P)"
SRC="$TMP/src"
mkdir -p "$TMP/home" "$TMP/tmp" "$TMP/npm-cache"
# The one environment every build/browser stage gets. Nothing else from the invoking shell passes through.
CLEAN=(env -i PATH="$PATH" HOME="$TMP/home" TMPDIR="$TMP/tmp" LANG=en_US.UTF-8 npm_config_cache="$TMP/npm-cache")
START=$(date +%s)
PIDS=()
OK=0
say() { printf '[capture] %s\n' "$*"; }

cleanup() {
  local code=$?
  # stop only what this script started: the hubs, and the Chrome whose pid shoot.mjs wrote down
  if [[ -f "$TMP/chrome.pid" ]]; then PIDS+=("$(cat "$TMP/chrome.pid")"); fi
  for pid in ${PIDS[@]+"${PIDS[@]}"}; do
    if kill -0 "$pid" 2>/dev/null; then kill "$pid" 2>/dev/null || true; fi
  done
  for pid in ${PIDS[@]+"${PIDS[@]}"}; do
    for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
    if kill -0 "$pid" 2>/dev/null; then kill -9 "$pid" 2>/dev/null || true; fi
  done
  if [[ $OK -eq 1 ]]; then rm -rf "$TMP"; say "done in $(( $(date +%s) - START ))s; temp dir removed"
  else say "FAILED (exit $code). Temp dir kept for inspection: $TMP"; fi
}
trap cleanup EXIT

say "ref $REF = $FULL, label $LABEL, temp dir $TMP"
envcheck() { "${CLEAN[@]}" node "$TOOLS/lib.mjs" --env-check "$TMP" || { echo "environment self-check failed; aborting" >&2; exit 1; }; }
say "environment self-check (names only)"
envcheck
if [[ $CHECK_ONLY -eq 1 ]]; then OK=1; exit 0; fi

mkdir -p "$SRC"
# the only read from the real world: git's object store, via git archive (no checkout, no working tree)
git -C "$REPO" archive "$FULL" | tar -x -C "$SRC"

say "npm ci + build (logs in $TMP/build.log)"
( cd "$SRC" && "${CLEAN[@]}" sh -c 'npm ci --no-audit --no-fund --prefer-offline && npm run build' ) >"$TMP/build.log" 2>&1 || { tail -30 "$TMP/build.log"; exit 1; }

# four spare ports, starting at 4871 and never 4747 (that is where a real hub usually lives)
PORT_LIST="$("${CLEAN[@]}" node -e '
const net = require("net");
const free = (p) => new Promise((res) => { const s = net.createServer(); s.once("error", () => res(false)); s.listen(p, "127.0.0.1", () => s.close(() => res(true))); });
(async () => { const out = []; for (let p = 4871; out.length < 4 && p < 4999; p++) if (p !== 4747 && await free(p)) out.push(p); console.log(out.join(" ")); })();')"
read -r PORT_A PORT_B PORT_P PORT_CHROME <<<"$PORT_LIST"
say "ports: A(desktop onboarding)=$PORT_A B(seeded)=$PORT_B P(phone onboarding)=$PORT_P chrome=$PORT_CHROME"

start_hub() { # name port
  local name="$1" port="$2"
  mkdir -p "$TMP/hub$name/home" "$TMP/hub$name/data"
  # empty environment on purpose: nothing from the real shell (keys, BUBBLE_*, WISP_*) reaches the hub
  ( cd "$SRC" && exec env -i PATH="$PATH" HOME="$TMP/hub$name/home" TMPDIR="$TMP/tmp" LANG=en_US.UTF-8 BUBBLE_DATA_DIR="$TMP/hub$name/data" \
      BUBBLE_DISCOVER=0 BUBBLE_SIGNIN_RELAY=off PORT="$port" HOST=127.0.0.1 \
      node --import tsx apps/hub/src/main.ts >"$TMP/hub$name.log" 2>&1 ) &
  local pid=$!
  PIDS+=("$pid")
  for _ in $(seq 1 120); do
    "${CLEAN[@]}" curl -fs "http://127.0.0.1:$port/api/setup" >/dev/null 2>&1 && return 0
    kill -0 "$pid" 2>/dev/null || { tail -20 "$TMP/hub$name.log"; echo "hub $name died" >&2; return 1; }
    sleep 0.5
  done
  echo "hub $name never came up" >&2; return 1
}
say "starting hubs"
start_hub A "$PORT_A"; start_hub B "$PORT_B"; start_hub P "$PORT_P"

say "seeding hub B"
envcheck
( cd "$SRC" && env -i PATH="$PATH" HOME="$TMP/hubB/home" TMPDIR="$TMP/tmp" LANG=en_US.UTF-8 node "$TOOLS/seed.mjs" --base "http://127.0.0.1:$PORT_B" --data "$TMP/hubB/data" --src "$SRC" --out "$TMP/seed.json" --tmp "$TMP" )

"${CLEAN[@]}" node -e '
const fs = require("fs"); const [tmp, label, ref, full, out, a, b, p, chrome] = process.argv.slice(1);
const seed = JSON.parse(fs.readFileSync(tmp + "/seed.json", "utf8"));
fs.writeFileSync(tmp + "/ctx.json", JSON.stringify({
  label, ref, refFull: full, outDir: out, tmpDir: tmp, chromeDebugPort: Number(chrome), debugDir: tmp + "/failures",
  A: { base: "http://127.0.0.1:" + a, dataDir: tmp + "/hubA/data" },
  P: { base: "http://127.0.0.1:" + p, dataDir: tmp + "/hubP/data" },
  B: seed,
}, null, 2));' "$TMP" "$LABEL" "$REF" "$FULL" "$OUT" "$PORT_A" "$PORT_B" "$PORT_P" "$PORT_CHROME"

rm -rf "${OUT:?}/$LABEL"
say "shooting"
envcheck
"${CLEAN[@]}" node "$TOOLS/shoot.mjs" --ctx "$TMP/ctx.json" | tee "$TMP/shoot.log"
if grep -q '^FAIL' "$TMP/shoot.log"; then say "some screens failed; see $OUT/$LABEL/INDEX.md"; fi
# the shared-computer, grant and role-picker controls, measured in the same isolated way (refs with Step 1 only)
if [[ -f "$SRC/apps/web/src/views/SharedComputers.tsx" ]]; then
  say "measuring phone hit areas"
  envcheck
  "${CLEAN[@]}" node "$TOOLS/hit-areas.mjs" --ctx "$TMP/ctx.json"
fi
OK=1
