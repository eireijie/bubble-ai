#!/bin/bash
# Bubble Test: the newest code on this Mac, beside the real Bubble AI and apart from it.
#   bubble-test.sh update            copy this code, build the pages and the Android app, restart the server
#   bubble-test.sh iphone            put the test version of the one iPhone app on the paired iPhone, over Wi-Fi
#   bubble-test.sh start|stop|status|link
#   bubble-test.sh erase             forget the test server's accounts, chats and agents (asks first)
# Everything lives in ~/bubble-test. Nothing here reads or changes ~/.bubble-ai, port 4747 or Tailscale.
# ~/bubble-test/settings may set IPHONE (a device id) and, the first time a phone is added, ASC_KEY_ID,
# ASC_ISSUER_ID and ASC_KEY_PATH (an Admin App Store Connect key).
set -euo pipefail
T="${BUBBLE_TEST_DIR:-$HOME/bubble-test}"; PORT="${BUBBLE_TEST_PORT:-4800}"
SRC="$(cd "$(dirname "$0")/../.." && pwd -P)"; APP="$T/app"; LOGS="$T/logs"
case "$T" in "$HOME"|"$HOME/.bubble-ai"*|/) echo "Not there: $T"; exit 1;; esac
mkdir -p "$T" "$LOGS" "$T/home" "$T/keys"; chmod 700 "$T" "$T/keys"
[ -f "$T/settings" ] && . "$T/settings"

alive() { [ -f "$T/$1.pid" ] && kill -0 "$(cat "$T/$1.pid")" 2>/dev/null; }
ip() { ipconfig getifaddr "$(route -n get default 2>/dev/null | awk '/interface:/{print $2}')" 2>/dev/null || echo localhost; }

# keeps one part running in the background: started again if it ends by itself
keep() { # keep <name> <home> <file>
  BUBBLE_TEST_DIR="$T" PORT="$PORT" python3 - "$1" "$2" "$3" "$APP" "$T" <<'PY'
import os, subprocess, sys
name, home, file, app, root = sys.argv[1:]
env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "ANTHROPIC", "WISP_", "WARREN_", "BUBBLE_", "npm_"))}
env |= {"HOME": home, "BUBBLE_TEST_DIR": root, "PORT": os.environ["PORT"], "BUBBLE_TAILSCALE": "/nonexistent"}
loop = 'while :; do "$0" "$1" & c=$!; trap "kill $c; wait $c; exit 0" TERM INT; wait $c; sleep 3; done'
log = open(f"{root}/logs/{name}.log", "ab")
p = subprocess.Popen(["caffeinate", "-i", "/bin/bash", "-c", loop, f"{app}/node_modules/.bin/tsx", f"{app}/scripts/bubble-test/{file}"] if name == "server" else ["/bin/bash", "-c", loop, f"{app}/node_modules/.bin/tsx", f"{app}/scripts/bubble-test/{file}"], cwd=app, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
open(f"{root}/{name}.pid", "w").write(str(p.pid))
PY
}
start() {
  [ -d "$APP" ] || { echo "Nothing to start yet: run update first."; exit 1; }
  alive server || { lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null && { echo "Something else already uses port $PORT."; exit 1; }; keep server "$T/home" server.mts; }
  for _ in $(seq 60); do curl -sf -o /dev/null "http://127.0.0.1:$PORT/healthz" && break; sleep 1; done
  curl -sf -o /dev/null "http://127.0.0.1:$PORT/healthz" || { echo "The test server didn't start. See $LOGS/server.log"; exit 1; }
  # the agents' side uses the AI apps signed in on this Mac, so it keeps the real home folder
  alive device || keep device "$HOME" device.mts
}
stop() { for n in device server; do if alive "$n"; then kill -TERM -- "-$(cat "$T/$n.pid")" 2>/dev/null || true; for _ in $(seq 20); do alive "$n" || break; sleep 0.5; done; fi; rm -f "$T/$n.pid"; done; }
link() {
  local code=""; [ -f "$T/data/setup-code" ] && code="$(tr -d '[:space:]' < "$T/data/setup-code")"
  echo "On this Mac:      http://localhost:$PORT/${code:+#/setup/$code}"
  echo "On the same Wi-Fi: http://$(ip):$PORT/"
  [ -f "$APP/apps/web/dist/get/bubble-test.apk" ] && echo "Android app:      http://$(ip):$PORT/get/bubble-test.apk"
  return 0
}
android() { # android <copy of the code> <where the app goes>
  local key="$T/keys/android.jks" pass="$T/keys/android.pass" jdk
  jdk="${JAVA_HOME:-$(ls -d /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home 2>/dev/null || true)}"
  [ -n "$jdk" ] && [ -d "$HOME/Library/Android/sdk" ] || { echo "Android app skipped: it needs Java 21 and the Android SDK."; return 0; }
  # one key for every build, so a new one installs over the last
  if [ ! -f "$key" ]; then
    (umask 077; openssl rand -hex 24 > "$pass")
    "$jdk/bin/keytool" -genkeypair -keystore "$key" -alias test -keyalg RSA -keysize 2048 -validity 9000 -dname "CN=Bubble Test" -storepass:file "$pass" -keypass:file "$pass" >/dev/null 2>&1
  fi
  echo "sdk.dir=$HOME/Library/Android/sdk" > "$1/apps/android/local.properties"
  (cd "$1/apps/android" && JAVA_HOME="$jdk" ANDROID_KEYSTORE_PATH="$key" ANDROID_KEYSTORE_PASSWORD="$(cat "$pass")" ANDROID_KEY_ALIAS=test \
    ./gradlew --no-daemon --max-workers=2 -q assembleRelease -PtestApp -PversionCode="$(( $(date +%s) / 60 ))" -PversionName="test $(date +%m-%d)" > "$LOGS/android.log" 2>&1) || { echo "The Android app didn't build. See $LOGS/android.log"; return 1; }
  mkdir -p "$2"; cp "$1/apps/android/app/build/outputs/apk/release/app-release.apk" "$2/bubble-test.apk"
}
update() {
  local new="$T/app.new"; rm -rf "$new"
  cp -cR "$SRC" "$new" 2>/dev/null || cp -R "$SRC" "$new"
  # not a checkout: git run in there would act on the real one
  rm -rf "$new/.git" "$new/.claude" "$new/data"
  (cd "$new" && npx vite build apps/web > "$LOGS/web.log" 2>&1) || { echo "The pages didn't build. See $LOGS/web.log"; exit 1; }
  android "$new" "$new/apps/web/dist/get"
  stop; rm -rf "$T/app.old"; [ -d "$APP" ] && mv "$APP" "$T/app.old"; mv "$new" "$APP"
  start; rm -rf "$T/app.old"; echo "Updated to $(git -C "$SRC" log -1 --format='%h %s' 2>/dev/null | cut -c1-90)"; link
}
iphone() {
  local id="${IPHONE:-}" work="$T/iphone" auth=() out
  [ -n "$id" ] || id="$(xcrun devicectl list devices --json-output - 2>/dev/null | python3 -c 'import json,sys
t=sys.stdin.read(); d=json.loads(t[t.index("{"):])["result"]["devices"]
print(next((x["hardwareProperties"]["udid"] for x in d if x["hardwareProperties"].get("reality")=="physical" and x["hardwareProperties"].get("deviceType")=="iPhone" and x["connectionProperties"].get("pairingState")=="paired"),""))' || true)"
  [ -n "$id" ] || { echo "No iPhone is paired with this Mac."; exit 1; }
  mkdir -p "$work"; rsync -a --delete --exclude Wisp.xcodeproj --exclude build "$SRC/apps/ios/" "$work/ios/"
  python3 "$SRC/scripts/bubble-test/iphone-project.py" "$work/ios"
  (cd "$work/ios" && xcodegen generate >/dev/null)
  [ -n "${ASC_KEY_ID:-}" ] && auth=(-allowProvisioningUpdates -allowProvisioningDeviceRegistration -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID" -authenticationKeyPath "$ASC_KEY_PATH")
  caffeinate -i xcodebuild -project "$work/ios/Wisp.xcodeproj" -scheme Wisp -configuration Release -destination "id=$id" -derivedDataPath "$work/build" CURRENT_PROJECT_VERSION="$(date +%Y%m%d%H%M)" ${auth[@]+"${auth[@]}"} build > "$LOGS/iphone.log" 2>&1 || { grep -E "error:" "$LOGS/iphone.log" | sort -u | head -5; echo "The iPhone app didn't build. See $LOGS/iphone.log"; exit 1; }
  out="$work/build/Build/Products/Release-iphoneos/Wisp.app"
  xcrun devicectl device install app --device "$id" "$out" > "$LOGS/iphone-install.log" 2>&1 || { tail -5 "$LOGS/iphone-install.log"; echo "It built, but didn't install. Is the iPhone unlocked and on this Wi-Fi?"; exit 1; }
  echo "The test version is on the iPhone."
}
case "${1:-status}" in
  update) update ;;
  iphone) iphone ;;
  start) start; link ;;
  stop) stop; echo "Stopped." ;;
  link) link ;;
  status) for n in server device; do alive "$n" && echo "$n: running" || echo "$n: stopped"; done; link ;;
  erase) read -r -p "Erase every test account, chat, agent and file? Type erase: " a; [ "$a" = erase ] || { echo "Kept."; exit 0; }; stop; rm -rf "$T/data" "$T/device" "$T/home"; echo "Erased." ;;
  *) sed -n 2,7p "$0"; exit 1 ;;
esac
