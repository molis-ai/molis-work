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

# The system's own question to the person names this app and gives these reasons, in the person's language.
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleName</key><string>Molis Work Voice Helper</string>
  <key>CFBundleDisplayName</key><string>Molis Work Voice Helper</string>
  <key>CFBundleExecutable</key><string>voice-helper</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>Molis Work listens only while you dictate, and turns what you say into text in the input you are in.</string>
  <key>NSSpeechRecognitionUsageDescription</key><string>Molis Work turns what you dictate into text on this Mac.</string>
</dict>
</plist>
PLIST
words() {
  mkdir -p "$APP/Contents/Resources/$1.lproj"
  printf '"NSMicrophoneUsageDescription" = "%s";\n"NSSpeechRecognitionUsageDescription" = "%s";\n' "$2" "$3" > "$APP/Contents/Resources/$1.lproj/InfoPlist.strings"
}
words en "Molis Work listens only while you dictate, and turns what you say into text in the input you are in." "Molis Work turns what you dictate into text on this Mac."
words zh-Hans "只在你听写时使用麦克风，把你说的话转成文字，放进你正在用的输入框。" "在这台 Mac 上把你的听写转成文字。"
words ja "音声入力の間だけマイクを使い、話した内容を文字にして入力欄に入れます。" "この Mac で音声入力を文字に変換します。"

bash "$HERE/../sign-helper.sh" "$APP" "$BUNDLE_ID" "$HERE/voice.entitlements"
echo "$APP"
