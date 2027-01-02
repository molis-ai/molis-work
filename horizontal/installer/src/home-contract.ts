import { type Dirent, type Stats, lstatSync, promises as fs, readdirSync, readFileSync } from "node:fs";
import path, { basename, join } from "node:path";
import { hasOnlyStorageOwnerFiles, type StorageOwner } from "@molis-ai/molis-work-storage";
import { lstatOrNull, readTextOrNull } from "@molis-ai/molis-work-host-base";
import { installerErrors, writeAtomic } from "./errors.js";

/** App-owned installation API, release-format types, launchers, owned Home files, and first-run checks. */

export const INSTALLER_ID = "molis-work-home-install-v1";

export function isOwnedInstaller(installer: unknown): boolean {
  return installer === INSTALLER_ID;
}

export const SCHEMA_VERSION = 1;

/** Regular files required in both the install source and every owned release. */
export const REQUIRED_RELEASE_FILES = [
  "dist/cli/main.js", "dist/mcp/server.js", "dist/web/server.js",
  "skills/molis-plugin-dev/SKILL.md",
] as const;

export const NODE_LAUNCHER_HEADER = "#!/usr/bin/env node\n// molis-work-home-launcher-v1";
export const BUNDLED_NODE_LAUNCHER_HEADER = "#!/bin/sh\n# molis-work-home-launcher-v2";

const OWNED_LAUNCHER_HEADERS = [
  NODE_LAUNCHER_HEADER,
  BUNDLED_NODE_LAUNCHER_HEADER,
] as const;

export const LAUNCHER_NAMES = { cli: "molis-work", mcp: "molis-work-mcp", web: "molis-work-web" } as const;
export const CURRENT_LAUNCHER_NAMES: readonly string[] = Object.values(LAUNCHER_NAMES);

export function isOwnedLauncherText(text: string): boolean {
  return OWNED_LAUNCHER_HEADERS.some((header) => text.startsWith(header));
}

export type MolisWorkHomeInstallStatus = "installed" | "upgraded" | "refreshed" | "repaired" | "unchanged";

export type MolisWorkHomeInstallStep =
  | "before_stage_release"
  | "before_activate_release"
  | "after_backup_release"
  | "before_write_install_manifest"
  | "after_write_install_manifest";

export interface MolisWorkHomeInstallOptions {
  homeDirectory?: string;
  sourceDirectory: string;
  version?: string;
  ifInstalled?: string;
  beforeStep?: (step: MolisWorkHomeInstallStep) => void | Promise<void>;
}

export interface MolisWorkHomeInstallResult {
  status: MolisWorkHomeInstallStatus;
  runtime_layout: "self_contained";
  home_directory: string;
  version: string;
  release_directory: string;
  program_directory: string;
  skill_directory: string;
  project_directory: string;
  logs_directory: string;
  launchers: { cli: string; mcp: string; web: string };
  next_steps: {
    message: string;
    web_command: string[];
    service_install_command: string[];
    service_restart_command: string[];
  };
  written_paths: string[];
  preserved_paths: string[];
  removed_paths: string[];
}

export interface ReleaseManifest {
  schema_version: number;
  installer: string;
  version: string;
  dependencies: "embedded";
  node_runtime?: "embedded";
  content_digest: string;
  created_at: string;
}

export interface InstallManifest {
  schema_version: number;
  installer: string;
  version: string;
  release_path: string;
  content_digest: string;
  updated_at: string;
}

/** Kept self-contained so generated Node launchers execute the same owner checks via `.toString()`. */
export function isCurrentInstallManifest(value: unknown): value is InstallManifest {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const keys = ["schema_version", "installer", "version", "release_path", "content_digest", "updated_at"];
  return Object.keys(item).every(key => keys.includes(key))
    && item.schema_version === SCHEMA_VERSION && item.installer === INSTALLER_ID
    && typeof item.version === "string" && /^[0-9A-Za-z][0-9A-Za-z._+-]*$/.test(item.version)
    && typeof item.release_path === "string" && item.release_path.replaceAll("\\", "/") === `releases/molis-work-${item.version}`
    && typeof item.content_digest === "string" && /^[0-9a-f]{64}$/.test(item.content_digest)
    && typeof item.updated_at === "string" && Number.isFinite(Date.parse(item.updated_at));
}

export function isCurrentReleaseManifest(value: unknown): value is ReleaseManifest {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const keys = ["schema_version", "installer", "version", "dependencies", "node_runtime", "content_digest", "created_at"];
  return Object.keys(item).every(key => keys.includes(key))
    && item.schema_version === SCHEMA_VERSION && item.installer === INSTALLER_ID
    && typeof item.version === "string" && /^[0-9A-Za-z][0-9A-Za-z._+-]*$/.test(item.version)
    && item.dependencies === "embedded" && (!("node_runtime" in item) || item.node_runtime === "embedded")
    && typeof item.content_digest === "string" && /^[0-9a-f]{64}$/.test(item.content_digest)
    && typeof item.created_at === "string" && Number.isFinite(Date.parse(item.created_at));
}

export function installationMatchesRelease(installation: InstallManifest, release: ReleaseManifest): boolean {
  return installation.version === release.version && installation.content_digest === release.content_digest;
}

export interface PromotedRelease {
  releaseDirectory: string;
  created: boolean;
  backupDirectory: string | null;
}

export interface RuntimeDependencyPackage {
  name: string;
  version: string;
  directory: string;
  nests?: RuntimeDependencyPackage[];
}

export interface InspectedSource {
  directory: string;
  version: string;
  license?: string;
  runtimeDependencies: RuntimeDependencyPackage[];
  removedDependencies: string[];
  bundledNodePath: string | null;
  contentDigest: string;
}

export interface TextMutation {
  filePath: string;
  previous: string | null;
  mode?: number;
}

// ── Launcher generation (S-78, S-account-environment-isolation) ──────────────

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function launcherSource(entry: "cli" | "mcp" | "web", releaseDirectory: string, useBundledNode: boolean): string {
  const target = entry === "cli" ? "dist/cli/main.js" : entry === "mcp" ? "dist/mcp/server.js" : "dist/web/server.js";
  if (useBundledNode) {
    const nodePath = path.join(releaseDirectory, "runtime", "node");
    const entryPath = path.join(releaseDirectory, target);
    const homeDirectory = path.resolve(releaseDirectory, "..", "..");
    const envVars = [
      ...(entry === "web" ? ["MOLIS_WORK_WEB_SERVICE_PROCESS_ID=$$"] : []),
      `MOLIS_WORK_HOME=${shellQuote(homeDirectory)}`,
    ];
    return `${BUNDLED_NODE_LAUNCHER_HEADER}\nexec /usr/bin/env ${envVars.join(" ")} ${shellQuote(nodePath)} ${shellQuote(entryPath)} "$@"\n`;
  }
  const childEnvironment = entry === "web"
    ? `{\n    ...process.env,\n    MOLIS_WORK_WEB_SERVICE_PROCESS_ID: String(process.pid),\n  }`
    : entry === "mcp" ? `{\n    ...process.env,\n    PWD: process.cwd(),\n  }` : "process.env";
  return `${NODE_LAUNCHER_HEADER}
import { spawn } from "node:child_process";
import { ${entry === "web" ? "closeSync, " : ""}readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const homeDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INSTALLER_ID = ${JSON.stringify(INSTALLER_ID)};
const SCHEMA_VERSION = ${SCHEMA_VERSION};
const isCurrentInstallManifest = ${isCurrentInstallManifest.toString()};
const isCurrentReleaseManifest = ${isCurrentReleaseManifest.toString()};
const installationMatchesRelease = ${installationMatchesRelease.toString()};
const invalidMetadata = () => Object.assign(new Error("Unsupported installation metadata"), {
  code: "installer.release.conflict", text_key: "common.error.invalid",
});
const installation = JSON.parse(readFileSync(path.join(homeDirectory, "config", "installation.json"), "utf8"));
if (!isCurrentInstallManifest(installation)) throw invalidMetadata();
const release = JSON.parse(readFileSync(path.resolve(homeDirectory, installation.release_path, "release.json"), "utf8"));
if (!isCurrentReleaseManifest(release) || !installationMatchesRelease(installation, release)) throw invalidMetadata();
const entry = path.resolve(homeDirectory, installation.release_path, "${target}");
${entry === "web" ? 'const mcpStartup = process.env.MOLIS_WORK_MCP_WEB_STARTUP === "1";\n' : ""}\
const child = spawn(process.execPath, [entry, ...process.argv.slice(2)], {
  cwd: ${entry === "mcp" ? "process.cwd()" : "path.dirname(entry)"},
  env: ${childEnvironment},
  stdio: ${entry === "web" ? 'mcpStartup ? [0, 1, 2, 3] : "inherit"' : '"inherit"'},
});
${entry === "web" ? `if (mcpStartup) child.once("spawn", () => {
  delete process.env.MOLIS_WORK_MCP_WEB_STARTUP;
  try { closeSync(3); }
  catch { /* The child now owns the private diagnostic channel. */ }
});
` : ""}\
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}
child.once("exit", (code, signal) => {
  if (signal) {
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  }
  else process.exitCode = code ?? 1;
});
`;
}

// ── First-run Home footprint verification ────────────────────────────────────

export const installerDirectory = (home: string) => join(home, "run", "installer");

/** Only installation may recognize its own pre-start files. Never follow links while classifying technical entries. */
export function isUninitializedInstall(home: string, embedded: InstallManifest | null, writer: StorageOwner, root: readonly Dirent[]): boolean {
  if (!root.every(entry => entry.isDirectory()) || !root.some(entry => entry.name === "run")) return false;
  const run = join(home, "run");
  const directory = installerDirectory(home);
  if (!hasOnlyStorageOwnerFiles(directory, writer)) return false;
  const files = readdirSync(run, { withFileTypes: true }).filter(entry => entry.name !== basename(directory));
  if (!files.length) return root.length === 1;
  if (!files.some(entry => entry.name === "desktop.lock")) return false;
  for (const entry of files) {
    if (entry.name === "desktop.sock" && entry.isSocket()) continue;
    if (entry.name !== "desktop.lock" && entry.name !== "desktop-install.lock") return false;
    const lock = lstatSync(join(run, entry.name));
    if (!lock.isFile() || lock.nlink !== 1 || lock.size !== 0) return false;
  }
  if (root.length === 1) return true;

  const config = root.some(entry => entry.name === "config")
    ? readdirSync(join(home, "config"), { withFileTypes: true }) : [];
  const settings = config.filter(entry => entry.name === "desktop.json");
  if (settings.length && (!settings[0]!.isFile() || lstatSync(join(home, "config", "desktop.json")).nlink !== 1)) return false;
  if (root.some(entry => entry.name === "logs") && readdirSync(join(home, "logs"), { withFileTypes: true }).some(entry =>
    !entry.isFile() || !["desktop-host.log", "desktop-host.log.1"].includes(entry.name))) return false;
  if (!embedded) return root.every(entry => ["run", "config", "logs"].includes(entry.name)) && config.length === settings.length;

  const directories = ["run", "bin", "config", "logs", "projects", "releases"];
  if (root.length !== directories.length || !root.every(entry => directories.includes(entry.name))) return false;
  if (readdirSync(join(home, "projects")).length) return false;
  if (config.length !== settings.length + 1 || !config.some(entry => entry.name === "installation.json" && entry.isFile())) return false;
  const releases = readdirSync(join(home, "releases"), { withFileTypes: true });
  const program = join(home, embedded.release_path);
  if (releases.length !== 1 || releases[0]!.name !== basename(program) || !releases[0]!.isDirectory()) return false;
  if (!lstatSync(join(program, "release.json")).isFile()) return false;
  const bin = join(home, "bin");
  const launchers = readdirSync(bin, { withFileTypes: true });
  const kinds = Object.keys(LAUNCHER_NAMES) as (keyof typeof LAUNCHER_NAMES)[];
  return launchers.length === kinds.length && kinds.every(kind => {
    const name = LAUNCHER_NAMES[kind];
    return launchers.some(entry => entry.name === name && entry.isFile())
      && readFileSync(join(bin, name), "utf8") === launcherSource(kind, program, true);
  });
}

// ── Owned Home file & manifest operations ────────────────────────────────────

/** Walks every segment of `relativePath` under `root` with `lstat` (rejecting any symlink) and verifies realpath containment. */
export async function lstatContained(root: string, relativePath: string): Promise<Stats | null> {
  const segments = relativePath.split(/[\\/]+/u).filter(Boolean);
  if (!segments.length || segments.some(part => part === "." || part === "..")) return null;
  let current = root;
  let state: Stats | null = null;
  for (let i = 0; i < segments.length; i += 1) {
    current = path.join(current, segments[i]!);
    state = await lstatOrNull(current);
    if (!state || state.isSymbolicLink()) return null;
    if (i < segments.length - 1 && !state.isDirectory()) return null;
  }
  try {
    const [canonicalRoot, canonicalTarget] = await Promise.all([fs.realpath(root), fs.realpath(current)]);
    const relative = path.relative(canonicalRoot, canonicalTarget);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  } catch {
    return null;
  }
  return state;
}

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
  if (previous === content && state?.isFile() && (process.platform === "win32" || (state.mode & 0o111) === 0o111)) return false;
  if (previous != null && !isOwnedLauncherText(previous)) {
    throw installerErrors["installer.home.unknown_file"]("Refusing to overwrite an unowned file", { key: "workbench.installer.error.file-not-owned", args: { path: filePath } });
  }
  const previousMode = state?.mode;
  mutations.push({ filePath, previous, ...(previousMode == null ? {} : { mode: previousMode & 0o777 }) });
  await writeAtomic(filePath, content, 0o755);
  return true;
}

export async function replaceOwnedJson(filePath: string, value: InstallManifest, mutations: TextMutation[]): Promise<void> {
  const previous = await readTextOrNull(filePath);
  if (previous != null && !isCurrentInstallManifest(parseJson(previous))) {
    throw installerErrors["installer.home.unknown_file"]("Refusing to overwrite an unowned file", { key: "workbench.installer.error.file-not-owned", args: { path: filePath } });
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
  try { return await fs.readFile(filePath, "utf8"); }
  catch { throw installerErrors[code]("Installation source file is missing", { key: "workbench.installer.error.source-incomplete" }); }
}

export async function readJsonIfPresent<T>(filePath: string): Promise<T | null> {
  const text = await readTextOrNull(filePath);
  return text == null ? null : (parseJson(text) as T);
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text); }
  catch { throw installerErrors["installer.release.conflict"]("Cannot parse installation metadata", { key: "common.error.invalid" }); }
}
