#!/bin/bash
# Builds "Molis Work Computer Helper.app" (specs/computer-use) for this Mac's architecture.
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "The computer helper is macOS only." >&2
  exit 1
fi

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${1:-$HERE/bin}"
APP="$OUT_DIR/Molis Work Computer Helper.app"
BUNDLE_ID="com.molis.work.computer-helper"
VERSION="$(node -p "require('$HERE/../../../../package.json').version" 2>/dev/null || echo 0.0.0)"
ARCH="$(uname -m)"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
swiftc -O -swift-version 5 -target "$ARCH-apple-macos14.0" \
  -framework Cocoa -framework ApplicationServices -framework ScreenCaptureKit -framework Carbon -framework Vision \
  "$HERE"/Sources/*.swift -o "$APP/Contents/MacOS/computer-helper"

# The system's own Automation prompt names this helper and gives the reason in the person's language,
# generated directly from the workbench locale SSOT (`apps/workbench/resources/locales/*.json`).
node "$HERE/plist-strings.mjs" "$APP" "$BUNDLE_ID" "$VERSION"

bash "$HERE/../sign-helper.sh" "$APP" "$BUNDLE_ID"
echo "$APP"
