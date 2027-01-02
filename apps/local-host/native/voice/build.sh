#!/bin/bash
# Builds "Molis Work Voice Helper.app" (120-2) for this Mac's architecture. The recognizer needs macOS 26 and is used only there; the
# rest runs on macOS 14 or later.
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "The voice helper is macOS only." >&2
  exit 1
fi

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${1:-$HERE/dist}"
APP="$OUT_DIR/Molis Work Voice Helper.app"
BUNDLE_ID="com.molis.work.voice-helper"
VERSION="$(node -p "require('$HERE/../../../../package.json').version" 2>/dev/null || echo 0.0.0)"
ARCH="$(uname -m)"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
swiftc -O -swift-version 5 -target "$ARCH-apple-macos14.0" \
  -framework AppKit -framework AVFoundation -framework Speech \
  "$HERE"/Sources/*.swift -o "$APP/Contents/MacOS/voice-helper"

# The system's own question to the person names this app and gives these reasons, in the person's language,
# generated directly from the workbench locale SSOT (`apps/workbench/resources/locales/*.json`).
node "$HERE/plist-strings.mjs" "$APP" "$BUNDLE_ID" "$VERSION"

bash "$HERE/../sign-helper.sh" "$APP" "$BUNDLE_ID" "$HERE/voice.entitlements"
echo "$APP"
