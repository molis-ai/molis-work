import { lstatOrNull, readTextOrNull } from "../file-reads.js";
import { installerErrors } from "./errors.js";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { isCurrentInstallManifest, isCurrentReleaseManifest, installationMatchesRelease, isOwnedLauncherText } from "./home-contract.js";
import type { TextMutation, InstallManifest } from "./home-contract.js";

export async function ensureDirectory(directory: string): Promise<void> {
  const state = await lstatOrNull(directory);
  if (state?.isDirectory()) return;
  if (state) {
    throw installerErrors["installer.home.not_directory"]("Installation path is not a directory", { key: "workbench.installer.error.directory-required", args: { path: directory } });
  }
  await fs.mkdir(directory, { recursive: true });
}

export async function writeOwnedText(filePath: string, content: string, mutations: TextMutation[]): Promise<boolean> {
  const state = await lstatOrNull(filePath);
  if (state && (!state.isFile() || state.nlink !== 1)) {
    throw installerErrors["installer.home.unknown_file"]("Refusing to overwrite an unowned file", { key: "workbench.installer.error.file-not-owned", args: { path: filePath } });
  }
  const previous = await readTextOrNull(filePath);
  if (previous === content) {
    if (state?.isFile() && (process.platform === "win32" || (state.mode & 0o111) === 0o111)) return false;
  }
  if (
    previous != null
    && !isOwnedLauncherText(previous)
  ) {
    throw installerErrors["installer.home.unknown_file"]("Refusing to overwrite an unowned file", { key: "workbench.installer.error.file-not-owned", args: { path: filePath } });
  }
  const previousMode = state?.mode;
  mutations.push({ filePath, previous, ...(previousMode == null ? {} : { mode: previousMode & 0o777 }) });
  await writeAtomic(filePath, content, 0o755);
  return true;
}

export async function replaceOwnedJson(
  filePath: string,
  value: InstallManifest,
  mutations: TextMutation[],
): Promise<void> {
  const previous = await readTextOrNull(filePath);
  if (previous != null) {
    const parsed = parseJson(previous);
    if (!isCurrentInstallManifest(parsed)) {
      throw installerErrors["installer.home.unknown_file"]("Refusing to overwrite an unowned file", { key: "workbench.installer.error.file-not-owned", args: { path: filePath } });
    }
  }
  const previousMode = previous == null ? undefined : (await lstatOrNull(filePath))?.mode;
  mutations.push({ filePath, previous, ...(previousMode == null ? {} : { mode: previousMode & 0o777 }) });
  await writeAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

export async function readOwnedJson(filePath: string): Promise<InstallManifest | null> {
  const text = await readTextOrNull(filePath);
  if (text == null) return null;
  const parsed = parseJson(text);
  if (!isCurrentInstallManifest(parsed)) {
    throw installerErrors["installer.home.unknown_file"]("Refusing to use an unowned installation file", { key: "workbench.installer.error.file-not-owned", args: { path: filePath } });
  }
  return parsed;
}

/** Metadata only: validating a current installation does not require its program files to be intact. */
export async function readInstalledRelease(homeDirectory: string) {
  const installation = await readOwnedJson(path.join(homeDirectory, "config", "installation.json"));
  if (!installation) return null;
  const releasePath = path.join(homeDirectory, installation.release_path, "release.json");
  const release = await readJsonIfPresent<unknown>(releasePath);
  if (!isCurrentReleaseManifest(release) || !installationMatchesRelease(installation, release)) {
    throw installerErrors["installer.release.conflict"]("Release metadata does not match the installation", { key: "common.error.invalid" });
  }
  return { installation, release };
}

export async function rollbackTextMutations(mutations: TextMutation[]): Promise<void> {
  for (const mutation of [...mutations].reverse()) {
    try {
      if (mutation.previous == null) await fs.rm(mutation.filePath, { force: true });
      else await writeAtomic(mutation.filePath, mutation.previous, mutation.mode);
    } catch {
      // Preserve the original error. The next explicit install can repair owned files.
    }
  }
}

export async function readText(filePath: string, code: "installer.source.asset_missing"): Promise<string> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    throw installerErrors[code]("Installation source file is missing", { key: "workbench.installer.error.source-incomplete" });
  }
}

export async function readJsonIfPresent<T>(filePath: string): Promise<T | null> {
  const text = await readTextOrNull(filePath);
  return text == null ? null : (parseJson(text) as T);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw installerErrors["installer.release.conflict"]("Cannot parse installation metadata", { key: "common.error.invalid" });
  }
}

export async function writeAtomic(filePath: string, content: string, mode?: number): Promise<void> {
  const temporaryPath = `${filePath}.tmp-${randomUUID()}`;
  const permissions = mode == null ? undefined : mode & 0o777;
  await fs.writeFile(temporaryPath, content, permissions == null ? undefined : { mode: permissions });
  try {
    if (permissions != null) await fs.chmod(temporaryPath, permissions);
    await fs.rename(temporaryPath, filePath);
  } catch (error) {
    await fs.rm(temporaryPath, { force: true });
    throw error;
  }
}

