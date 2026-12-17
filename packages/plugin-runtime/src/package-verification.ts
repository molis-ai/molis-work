import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { canonicalJsonText, compareCodeUnits, isRecord, parsePluginPackageManifest } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginLocaleFilePaths } from "./locale-packs.js";


export function assertPluginPackagePath(value: string): void {
  if (typeof value !== "string" || !value || value.includes("\\") || value.includes("\0")
    || value.startsWith("/") || /^[a-zA-Z]:/u.test(value)
    || value.split("/").some(part => !part || part === "." || part === "..")) {
    throw pluginErrors.package_invalid("Package file paths must be relative without traversal", { key: "common.error.invalid" });
  }
}

export function parsePluginPackage(input: unknown): PluginPackageBundle {
  const bundle = object(input);
  const payload = object(bundle.payload);
  if (!Array.isArray(payload.files)) invalid("Plugin package lacks a file list");
  const manifest = parsePluginPackageManifest(payload.manifest);
  const paths = new Set<string>();
  const files = payload.files.map(value => {
    const file = object(value);
    if (typeof file.path !== "string" || typeof file.content_base64 !== "string") invalid("Invalid package file descriptor");
    assertPluginPackagePath(file.path);
    if (paths.has(file.path)) invalid("Duplicate file path in package");
    paths.add(file.path);
    if (Buffer.from(file.content_base64, "base64").toString("base64") !== file.content_base64) invalid("Invalid base64 file data in package");
    return { path: file.path, content_base64: file.content_base64 };
  }).sort((a, b) => compareCodeUnits(a.path, b.path));
  for (const entry of manifest.entrypoints) {
    const path = entry.entrypoint.replace(/^\.\//u, "");
    assertPluginPackagePath(path);
    if (!paths.has(path)) invalid("Declared entrypoint missing from package");
  }
  // Only that they are there: this runs on every read of a package, and a language's file is parsed the first time it is used (`locale-packs.ts`).
  for (const path of pluginLocaleFilePaths(manifest)) if (!paths.has(path)) invalid("Declared locale file missing from package");
  const manifestFile = files.find(file => file.path === "manifest.json");
  if (!manifestFile) invalid("Package lacks manifest.json");
  let fileManifest: unknown;
  try { fileManifest = JSON.parse(Buffer.from(manifestFile.content_base64, "base64").toString("utf8")); }
  catch { invalid("Invalid manifest.json in package"); }
  if (canonical(fileManifest) !== canonical(manifest)) invalid("Package manifest does not match manifest.json");
  return { payload: { manifest, files } };
}

function canonical(value: unknown): string {
  return canonicalJsonText(value, "null");
}

function object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) invalid("Plugin package must be an object");
  return value;
}
function invalid(message: string): never { throw pluginErrors.package_invalid(message, { key: "common.error.invalid" }); }
