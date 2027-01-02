#!/usr/bin/env node
/**
 * Writes `Info.plist` and localized `{en,zh-Hans,ja}.lproj/InfoPlist.strings` for
 * "Molis Work Voice Helper.app" from the workbench locale SSOT (`apps/workbench/resources/locales/*.json`).
 *
 * Usage: node plist-strings.mjs <app-bundle-path> <bundle-id> <version>
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MICROPHONE_KEY = "workbench.native-voice.plist-microphone-usage";
const SPEECH_KEY = "workbench.native-voice.plist-speech-recognition-usage";

const LOCALE_DIRS = [
  { tag: "en", lproj: "en" },
  { tag: "zh", lproj: "zh-Hans" },
  { tag: "ja", lproj: "ja" },
];

const escapeXml = value => String(value)
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll("\"", "&quot;")
  .replaceAll("'", "&apos;");

const escapeStrings = value => String(value)
  .replaceAll("\\", "\\\\")
  .replaceAll("\"", "\\\"")
  .replaceAll("\n", "\\n");

const [appPath, bundleId, version] = process.argv.slice(2);
if (!appPath || !bundleId || !version) {
  process.stderr.write("Usage: node plist-strings.mjs <app-bundle-path> <bundle-id> <version>\n");
  process.exit(1);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const localesDir = path.resolve(here, "../../../workbench/resources/locales");

function readUsageStrings(tag) {
  const file = path.join(localesDir, `${tag}.json`);
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  const messages = parsed?.messages ?? {};
  const mic = messages[MICROPHONE_KEY];
  const speech = messages[SPEECH_KEY];
  if (typeof mic !== "string" || !mic.trim() || typeof speech !== "string" || !speech.trim()) {
    throw new Error(`Missing ${MICROPHONE_KEY} or ${SPEECH_KEY} in ${file}`);
  }
  return { mic, speech };
}

const localized = new Map(LOCALE_DIRS.map(entry => [entry.tag, readUsageStrings(entry.tag)]));
const en = localized.get("en");
const localizationsXml = LOCALE_DIRS
  .map(({ lproj }) => `    <string>${escapeXml(lproj)}</string>`)
  .join("\n");

const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>${escapeXml(bundleId)}</string>
  <key>CFBundleName</key><string>Molis Work Voice Helper</string>
  <key>CFBundleDisplayName</key><string>Molis Work Voice Helper</string>
  <key>CFBundleExecutable</key><string>voice-helper</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${escapeXml(version)}</string>
  <key>CFBundleVersion</key><string>${escapeXml(version)}</string>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleLocalizations</key>
  <array>
${localizationsXml}
  </array>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>${escapeXml(en.mic)}</string>
  <key>NSSpeechRecognitionUsageDescription</key><string>${escapeXml(en.speech)}</string>
</dict>
</plist>
`;

fs.mkdirSync(path.join(appPath, "Contents", "Resources"), { recursive: true });
fs.writeFileSync(path.join(appPath, "Contents", "Info.plist"), plist, "utf8");

for (const { tag, lproj } of LOCALE_DIRS) {
  const { mic, speech } = localized.get(tag);
  const dir = path.join(appPath, "Contents", "Resources", `${lproj}.lproj`);
  fs.mkdirSync(dir, { recursive: true });
  const body = `"NSMicrophoneUsageDescription" = "${escapeStrings(mic)}";\n"NSSpeechRecognitionUsageDescription" = "${escapeStrings(speech)}";\n`;
  fs.writeFileSync(path.join(dir, "InfoPlist.strings"), body, "utf8");
}
