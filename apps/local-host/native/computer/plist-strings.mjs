#!/usr/bin/env node
/**
 * Writes `Info.plist` and localized `{en,zh-Hans,ja}.lproj/InfoPlist.strings` for
 * "Molis Work Computer Helper.app" from the workbench locale SSOT (`apps/workbench/resources/locales/*.json`).
 *
 * Usage: node plist-strings.mjs <app-bundle-path> <bundle-id> <version> [--locales-dir <dir>]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APPLE_EVENTS_KEY = "workbench.native-computer.plist-apple-events-usage";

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

const here = path.dirname(fileURLToPath(import.meta.url));
let localesDir = path.resolve(here, "../../../workbench/resources/locales");
const positional = [];
const rawArgs = process.argv.slice(2);
for (let index = 0; index < rawArgs.length; index++) {
  if (rawArgs[index] === "--locales-dir" && rawArgs[index + 1]) {
    localesDir = path.resolve(rawArgs[++index]);
  } else {
    positional.push(rawArgs[index]);
  }
}

const [appPath, bundleId, version] = positional;
if (!appPath || !bundleId || !version || positional.length !== 3) {
  process.stderr.write("Usage: node plist-strings.mjs <app-bundle-path> <bundle-id> <version> [--locales-dir <dir>]\n");
  process.exit(1);
}

function readUsageString(tag) {
  const file = path.join(localesDir, `${tag}.json`);
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  const value = parsed?.messages?.[APPLE_EVENTS_KEY];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Missing ${APPLE_EVENTS_KEY} in ${file}`);
  }
  return value;
}

const localized = new Map(LOCALE_DIRS.map(entry => [entry.tag, readUsageString(entry.tag)]));
const enUsage = localized.get("en");
const localizationsXml = LOCALE_DIRS
  .map(({ lproj }) => `    <string>${escapeXml(lproj)}</string>`)
  .join("\n");

const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>${escapeXml(bundleId)}</string>
  <key>CFBundleName</key><string>Molis Work Computer Helper</string>
  <key>CFBundleDisplayName</key><string>Molis Work Computer Helper</string>
  <key>CFBundleExecutable</key><string>computer-helper</string>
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
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppleEventsUsageDescription</key><string>${escapeXml(enUsage)}</string>
</dict>
</plist>
`;

fs.mkdirSync(path.join(appPath, "Contents", "Resources"), { recursive: true });
fs.writeFileSync(path.join(appPath, "Contents", "Info.plist"), plist, "utf8");

for (const { tag, lproj } of LOCALE_DIRS) {
  const dir = path.join(appPath, "Contents", "Resources", `${lproj}.lproj`);
  fs.mkdirSync(dir, { recursive: true });
  const body = `"NSAppleEventsUsageDescription" = "${escapeStrings(localized.get(tag))}";\n`;
  fs.writeFileSync(path.join(dir, "InfoPlist.strings"), body, "utf8");
}
