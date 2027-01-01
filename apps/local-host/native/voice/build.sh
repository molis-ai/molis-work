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
  <key>NSMicrophoneUsageDescription</key><string>Molis Work uses the microphone only while you dictate and inserts what you say into the active input field.</string>
  <key>NSSpeechRecognitionUsageDescription</key><string>Molis Work converts your dictation into text on this Mac.</string>
</dict>
</plist>
PLIST
words() {
  mkdir -p "$APP/Contents/Resources/$1.lproj"
  printf '"NSMicrophoneUsageDescription" = "%s";\n"NSSpeechRecognitionUsageDescription" = "%s";\n' "$2" "$3" > "$APP/Contents/Resources/$1.lproj/InfoPlist.strings"
}
words en "Molis Work uses the microphone only while you dictate and inserts what you say into the active input field." "Molis Work converts your dictation into text on this Mac."
words zh-Hans "仅在你听写时使用麦克风，将你说的话转为文字并填入当前输入框。" "在这台 Mac 上将你的听写转为文字。"
words ja "音声入力中のみマイクを使用し、話した内容を文字に変換して現在の入力欄に入力します。" "この Mac で音声入力を文字に変換します。"

bash "$HERE/../sign-helper.sh" "$APP" "$BUNDLE_ID" "$HERE/voice.entitlements"
echo "$APP"
