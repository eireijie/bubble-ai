#!/bin/bash
# The app's rules that need no screen (picks, pointing, recording, a taught task's plan), tested on the
# Mac itself in seconds: no simulator, no window. The same tests run in the app's own test target too.
#   apps/ios/scripts/logic-tests.sh [TestClass[/testName]]
# A file listed here must not import UIKit or SwiftUI.
set -euo pipefail
ios="$(cd "$(dirname "$0")/.." && pwd)"
pkg="${LOGIC_TESTS_DIR:-${TMPDIR:-/tmp}/bubble-ios-logic-$(printf %s "$ios" | shasum | cut -c1-8)}"
sources="ControlKeeper ScreenPicks PickText PickIdeas PointingGeometry Pointing PrivateWords TeachRecorder TeachRun TaughtModels TaughtFromRecorder TaughtPlanEdit TaughtWords TaughtStatus TaughtSchedule TaughtKeeper TaughtSending Schedule PlusRows"
tests="ControlKeeperTests PickTextTests PointingTests PrivateWordsTests TeachRecorderTests TeachRunTests TaughtModelsTests TaughtPlanTests TaughtStatusTests TaughtKeeperTests TaughtSendingTests PlusRowsTests"
rm -rf "$pkg"
bundle="$pkg/WispTests.xctest/Contents"
mkdir -p "$bundle/MacOS" "$bundle/Resources"
src=() ; test=()
for f in $sources; do [ -f "$ios/Wisp/$f.swift" ] && src+=("$ios/Wisp/$f.swift"); done
for f in $tests; do [ -f "$ios/WispTests/$f.swift" ] && test+=("$ios/WispTests/$f.swift"); done
for f in "$ios"/WispTests/*-table.json; do [ -f "$f" ] && cp "$f" "$bundle/Resources/"; done
# what they use of the app's own small helpers
printf 'import Foundation\nextension String { var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) } }\n' > "$pkg/Helpers.swift"
/usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string ai.bubbleai.logic" -c "Add :CFBundleExecutable string WispTests" -c "Add :CFBundlePackageType string BNDL" "$bundle/Info.plist" >/dev/null
platform="$(xcrun --sdk macosx --show-sdk-platform-path)/Developer"
flags=(-swift-version 6 -target "$(uname -m)-apple-macos15.0" -Onone -enable-testing -suppress-warnings)
xcrun swiftc "${flags[@]}" -emit-library -static -emit-module -module-name Wisp -o "$pkg/libWisp.a" -emit-module-path "$pkg/Wisp.swiftmodule" "${src[@]}" "$pkg/Helpers.swift"
xcrun swiftc "${flags[@]}" -emit-library -Xlinker -bundle -module-name WispTests -I "$pkg" -F "$platform/Library/Frameworks" -I "$platform/usr/lib" -L "$platform/usr/lib" \
  -framework XCTest -lXCTestSwiftSupport -Xlinker -rpath -Xlinker "$platform/Library/Frameworks" -Xlinker -rpath -Xlinker "$platform/usr/lib" "${test[@]}" "$pkg/libWisp.a" -o "$bundle/MacOS/WispTests"
exec xcrun xctest -XCTest "${1:-All}" "$pkg/WispTests.xctest"
