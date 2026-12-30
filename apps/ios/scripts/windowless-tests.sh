#!/bin/bash
# The app's own tests without a simulator, a window or an app on the screen: the app is built for the Mac
# (Mac Catalyst) as a library, and its tests load it. For what needs the Store or SwiftUI but no phone;
# also makes pictures of screens (ScreenPictures*, with PICTURES_DIR set). `logic-tests.sh` is faster for
# what needs neither. Not everything passes here: a test about the simulator's own window or keychain
# belongs in the app's test target, on a simulator.
#   apps/ios/scripts/windowless-tests.sh build | TestClass[/testName]...
set -euo pipefail
ios="$(cd "$(dirname "$0")/.." && pwd)"
out="${WINDOWLESS_DIR:-${TMPDIR:-/tmp}/bubble-ios-windowless-$(printf %s "$ios" | shasum | cut -c1-8)}"
mkdir -p "$out/src"
for d in Wisp WidgetShared WidgetViews WispTests; do rsync -a --checksum --delete --exclude Info.plist --exclude '*.entitlements' "$ios/$d" "$out/src/"; done
# Two frameworks a Mac lacks, by stand-ins that do nothing: the code scanner and the Live Activity.
/usr/bin/python3 - "$out/src" <<'PY'
import re, sys, pathlib
src = pathlib.Path(sys.argv[1])
def put(path, text):
    if not path.exists() or path.read_text() != text: path.write_text(text)
f = src / "Wisp/PairView.swift"; t = f.read_text()
put(f, t.replace("import VisionKit\n", "").replace("DataScanner", "NoScanner").replace("RecognizedItem", "NoScannedItem"))
for p in ("Wisp/WidgetSync.swift", "WidgetShared/AgentJobAttributes.swift"):
    f = src / p; t = f.read_text(); t = t.replace("import ActivityKit\n", "")
    t = re.sub(r"\bActivityAttributes\b", "NoActivityAttributes", t); t = re.sub(r"\bActivity<", "NoActivity<", t)
    put(f, t)
put(src / "Wisp/ZZMacStandIns.swift", '''import UIKit
import Vision
protocol NoActivityAttributes: Codable { associatedtype ContentState: Codable, Hashable }
final class NoActivity<A: NoActivityAttributes> {
  enum Dismissal { case immediate }
  static var activities: [NoActivity<A>] { [] }
  static var pushToStartTokenUpdates: AsyncStream<Data> { AsyncStream { $0.finish() } }
  static var activityUpdates: AsyncStream<NoActivity<A>> { AsyncStream { $0.finish() } }
  let attributes: A
  init(_ a: A) { attributes = a }
  var pushTokenUpdates: AsyncStream<Data> { AsyncStream { $0.finish() } }
  func end(_ content: String?, dismissalPolicy: Dismissal) async {}
}
enum NoScannedItem { struct Code { var payloadStringValue: String? }; case barcode(Code) }
protocol NoScannerViewControllerDelegate: AnyObject {}
final class NoScannerViewController: UIViewController {
  enum ScanningUnavailable: Error { case unsupported }
  enum Kind { case barcode(symbologies: [VNBarcodeSymbology]) }
  enum Quality { case balanced }
  static var isSupported: Bool { false }
  static var isAvailable: Bool { false }
  weak var delegate: NoScannerViewControllerDelegate?
  init(recognizedDataTypes: [Kind], qualityLevel: Quality, isHighlightingEnabled: Bool) { super.init(nibName: nil, bundle: nil) }
  required init?(coder: NSCoder) { nil }
  func startScanning() throws { throw ScanningUnavailable.unsupported }
  func stopScanning() {}
}
''')
PY
cat > "$out/project.yml.new" <<'YML'
name: Windowless
options: {deploymentTarget: {iOS: "18.0"}}
settings:
  base:
    SWIFT_VERSION: "6.0"
    SWIFT_STRICT_CONCURRENCY: minimal
    SUPPORTS_MACCATALYST: YES
    MACOSX_DEPLOYMENT_TARGET: "15.0"
    CODE_SIGNING_ALLOWED: NO
    ENABLE_USER_SCRIPT_SANDBOXING: NO
    GENERATE_INFOPLIST_FILE: YES
targets:
  Wisp:
    type: framework
    platform: iOS
    sources: [src/Wisp, src/WidgetShared, src/WidgetViews]
    settings: {base: {PRODUCT_BUNDLE_IDENTIFIER: ai.bubbleai.windowless, ENABLE_TESTABILITY: YES, OTHER_SWIFT_FLAGS: "-Xfrontend -entry-point-function-name -Xfrontend wisp_main"}}
  WispTests:
    type: bundle.unit-test
    platform: iOS
    sources: [src/WispTests]
    dependencies: [{target: Wisp}]
    settings: {base: {PRODUCT_BUNDLE_IDENTIFIER: ai.bubbleai.windowlesstests, TEST_HOST: ""}}
schemes:
  Windowless:
    build: {targets: {Wisp: all, WispTests: [test]}}
    test:
      targets: [WispTests]
      environmentVariables: {PICTURES_DIR: $(PICTURES_DIR)}
YML
cd "$out"
files="$(find src -type f | sort | shasum)"
if [ ! -d Windowless.xcodeproj ] || ! cmp -s project.yml.new project.yml || [ "$files" != "$(cat files 2>/dev/null)" ]; then
  mv project.yml.new project.yml; printf %s "$files" > files; xcodegen generate --quiet
fi
only=(); [ "${1:-build}" = build ] || for t in "$@"; do only+=("-only-testing:WispTests/$t"); done
action=build-for-testing; [ "${1:-build}" = build ] || action=test
xcodebuild "$action" -project Windowless.xcodeproj -scheme Windowless -destination 'platform=macOS,variant=Mac Catalyst' -derivedDataPath dd ${only[@]+"${only[@]}"} \
  -parallel-testing-enabled NO PICTURES_DIR="${PICTURES_DIR:-}" > log.txt 2>&1 && ok=0 || ok=$?
grep -E "^[^|]*[ :]error:|^Test Case.*(failed|skipped)|Executed [0-9]+ tests|^\*\* " log.txt | sort -u | head -60 || true
exit $ok
