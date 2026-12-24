"""Turns a scratch copy of apps/ios into the test build: the same app without its widgets, whose id and App Group
Apple doesn't know yet. The app copes without them (WidgetShared/WidgetStore.swift)."""
import re, sys
ios = sys.argv[1]

def cut(path, pattern, flags=0):
    text = open(path).read()
    new, n = re.subn(pattern, "", text, flags=flags)
    if n != 1: sys.exit(f"{path} has changed: expected one match of {pattern!r}, found {n}")
    open(path, "w").write(new)

cut(f"{ios}/project.yml", r"    dependencies:\n      - target: WispWidgets\n")
cut(f"{ios}/project.yml", r"        WispWidgets: all\n")
cut(f"{ios}/Wisp/Wisp.entitlements", r"\s*<key>com\.apple\.security\.application-groups</key>\s*<array>.*?</array>", re.S)
