#!/usr/bin/env node
/**
 * Writes `apps/desktop/src-tauri/Info.plist` and localized `{en,zh-Hans,ja}.lproj/InfoPlist.strings`
 * for "Molis Work.app" from the workbench locale SSOT (`apps/workbench/resources/locales/*.json`).
 *
 * Usage: node macos-plist.mjs [--locales-dir <dir>] [--out-dir <dir>] [--check]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APPLE_EVENTS_KEY = "workbench.native-app.plist-apple-events-usage";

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
let localesDir = path.resolve(here, "../../workbench/resources/locales");
let outDir = path.resolve(here, "../src-tauri");
let checkOnly = false;

const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--locales-dir" && args[index + 1]) {
    localesDir = path.resolve(args[++index]);
  } else if (args[index] === "--out-dir" && args[index + 1]) {
    outDir = path.resolve(args[++index]);
  } else if (args[index] === "--check") {
    checkOnly = true;
  } else {
    process.stderr.write("Usage: node macos-plist.mjs [--locales-dir <dir>] [--out-dir <dir>] [--check]\n");
    process.exit(1);
  }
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
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleLocalizations</key>
  <array>
${localizationsXml}
  </array>
  <key>NSAppleEventsUsageDescription</key>
  <string>${escapeXml(enUsage)}</string>
</dict>
</plist>
`;

const outputs = [
  { file: path.join(outDir, "Info.plist"), content: plist },
  ...LOCALE_DIRS.map(({ tag, lproj }) => ({
    file: path.join(outDir, "resources", "lproj", `${lproj}.lproj`, "InfoPlist.strings"),
    content: `"NSAppleEventsUsageDescription" = "${escapeStrings(localized.get(tag))}";\n`,
  })),
];

if (checkOnly) {
  const drifted = outputs.filter(({ file, content }) => !fs.existsSync(file) || fs.readFileSync(file, "utf8") !== content);
  if (drifted.length) {
    process.stderr.write(`macOS plist files out of sync with workbench locales:\n${drifted.map(({ file }) => `  - ${file}`).join("\n")}\n`);
    process.exit(1);
  }
} else {
  for (const { file, content } of outputs) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, "utf8");
  }
}
