import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { canonicalJsonText, compareCodeUnits, isRecord, parsePluginPackageManifest } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginLocaleFilePaths } from "./locale-packs.js";


export function assertPluginPackagePath(value: string): void {
  if (typeof value !== "string" || !value || value.includes("\\") || value.includes("\0")
    || value.startsWith("/") || /^[a-zA-Z]:/u.test(value)
    || value.split("/").some(part => !part || part === "." || part === "..")) {
    throw pluginErrors.package_invalid("包内文件必须使用不含目录跳转的相对路径");
  }
}

export function parsePluginPackage(input: unknown): PluginPackageBundle {
  const bundle = object(input);
  const payload = object(bundle.payload);
  if (!Array.isArray(payload.files)) invalid("Plugin package 缺少文件列表");
  const manifest = parsePluginPackageManifest(payload.manifest);
  const paths = new Set<string>();
  const files = payload.files.map(value => {
    const file = object(value);
    if (typeof file.path !== "string" || typeof file.content_base64 !== "string") invalid("包内文件描述不合法");
    assertPluginPackagePath(file.path);
    if (paths.has(file.path)) invalid("包内文件路径重复");
    paths.add(file.path);
    if (Buffer.from(file.content_base64, "base64").toString("base64") !== file.content_base64) invalid("包内文件不是有效 base64 字节");
    return { path: file.path, content_base64: file.content_base64 };
  }).sort((a, b) => compareCodeUnits(a.path, b.path));
  for (const entry of manifest.entrypoints) {
    const path = entry.entrypoint.replace(/^\.\//u, "");
    assertPluginPackagePath(path);
    if (!paths.has(path)) invalid("包内缺少 Manifest 声明的入口");
  }
  // Only that they are there: this runs on every read of a package, and a language's file is parsed the first time it is used (`locale-packs.ts`).
  for (const path of pluginLocaleFilePaths(manifest)) if (!paths.has(path)) invalid(`包内缺少 Manifest 声明的语言文件 ${path}`);
  const manifestFile = files.find(file => file.path === "manifest.json");
  if (!manifestFile) invalid("包内缺少 manifest.json");
  let fileManifest: unknown;
  try { fileManifest = JSON.parse(Buffer.from(manifestFile.content_base64, "base64").toString("utf8")); }
  catch { invalid("manifest.json 文件无法解析"); }
  if (canonical(fileManifest) !== canonical(manifest)) invalid("声明与包内 manifest.json 不一致");
  return { payload: { manifest, files } };
}

function canonical(value: unknown): string {
  return canonicalJsonText(value, "null");
}

function object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) invalid("Plugin package 必须为对象");
  return value;
}
function invalid(message: string): never { throw pluginErrors.package_invalid(message); }
