import { lstatOrNull } from "../file-reads.js";
import { installerErrors } from "./errors.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { promises as fs } from "node:fs";
import path from "node:path";

import { vendorReleaseAssetPaths } from "./release-assets.js";

const OPTIONAL_RELEASE_DOCS = ["LICENSE", "README.md"] as const;

/** Molis Work manifests use explicit relative files/directories, not globs. */
function isUnsupportedReleaseFileEntry(entry: string): boolean {
  return path.isAbsolute(entry) || entry.split(/[\\/]/).includes("..") || /[*?\[\]{}]/.test(entry);
}

export async function declaredReleaseFileEntries(
  source: string,
  metadata: { name: string; files?: unknown },
): Promise<string[]> {
  if (!Array.isArray(metadata.files) || metadata.files.length === 0) {
    throw installerErrors["installer.source.invalid"](`Unsupported release files declaration in ${metadata.name}`, { key: "common.error.invalid" });
  }
  const declared: string[] = [];
  for (const entry of metadata.files) {
    if (typeof entry !== "string" || isUnsupportedReleaseFileEntry(entry)) {
      throw installerErrors["installer.source.invalid"](`Unsupported release files entry in ${metadata.name}: ${entry}`, { key: "common.error.invalid" });
    }
    declared.push(entry);
  }
  const entries: string[] = [];
  for (const entry of new Set([...declared, ...OPTIONAL_RELEASE_DOCS])) {
    const from = path.join(source, entry);
    if (!(await lstatOrNull(from))) {
      if (!declared.includes(entry)) continue;
      throw installerErrors["installer.source.asset_missing"](`Missing release asset in ${metadata.name}: ${entry}`, { key: "workbench.installer.error.source-incomplete" });
    }
    if (entry === "vendor") entries.push(...await vendorReleaseAssetPaths(source));
    else entries.push(entry);
  }
  return entries;
}

export async function copyReleaseEntries(
  source: string,
  destination: string,
  entries: readonly string[],
): Promise<void> {
  await fs.mkdir(destination, { recursive: true });
  for (const entry of entries) {
    await fs.cp(path.join(source, entry), path.join(destination, entry), {
      recursive: true,
      dereference: true,
      errorOnExist: true,
      force: false,
    });
  }
}

/** Same relative paths Home/App copy and fingerprint for one runtime dependency. */
export async function runtimeDependencyReleaseEntries(directory: string): Promise<string[]> {
  try {
    const realDirectory = await fs.realpath(directory);
    if (realDirectory.split(path.sep).includes("node_modules")) {
      return (await fs.readdir(directory)).filter((entry) => entry !== "node_modules").sort();
    }
    const metadata = JSON.parse(await fs.readFile(path.join(directory, "package.json"), "utf8")) as {
      name?: unknown;
      files?: unknown;
    };
    const declared = await declaredReleaseFileEntries(directory, {
      name: String(metadata.name ?? path.basename(directory)),
      files: metadata.files,
    });
    return [...new Set(["package.json", ...declared])].sort();
  } catch (error) {
    if ((error instanceof ActionError && ["installer.home.not_directory","installer.source.invalid","installer.source.asset_missing","installer.source.build_stale","installer.version.invalid","installer.home.unknown_file","installer.release.conflict"].includes(error.code))) throw error;
    // A refusal of the declared files already carries its code (above); anything else (an unreadable package.json) is an invalid source.
    throw installerErrors["installer.source.invalid"]("Invalid release file list for runtime dependency", { key: "common.error.invalid" });
  }
}
