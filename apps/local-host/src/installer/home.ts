import { cliText } from "@molis-ai/molis-work-app-cli";
import { readWorkbenchText } from "../ui-error-words.js";
import { lstatOrNull } from "../file-reads.js";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { acquireStorageOwner, homeSqlitePath, type StorageOwner } from "@molis-ai/molis-work-storage";
import { MEMORY_LEDGER_STORE } from "@molis-ai/molis-work-service-memory";
import { SCHEMA_VERSION, INSTALLER_ID, LAUNCHER_NAMES, type InspectedSource } from "./home-contract.js";
import { installerErrors } from "./errors.js";
import type { MolisWorkHomeInstallOptions, MolisWorkHomeInstallResult, MolisWorkHomeInstallStatus, MolisWorkHomeInstallStep, TextMutation, PromotedRelease, InstallManifest } from "./home-contract.js";
import { inspectSource, safeReleaseName } from "./home-source.js";
import { inspectRelease, createRelease, promoteRelease, rollbackPromotedRelease } from "./home-release.js";
import { ensureDirectory, writeOwnedText, readInstalledRelease, readOwnedJson, replaceOwnedJson, rollbackTextMutations } from "./home-files.js";
import { launcherSource } from "./home-launcher.js";
import { resolveConfiguredHome } from "../product-home.js";
import { installerDirectory, isUninitializedInstall } from "./first-run.js";
import { prepareMemoryForInstall } from "../memory/memory-initialization.js";
import { beginRefresh, recoverRefresh } from "./home-refresh.js";

/** One writer for the program, independent of the running Host's data owner.
 * The OS releases the storage lock on process exit. A pending receipt alone never proves an exit. */
async function withInstallWriter<T>(home: string, operation: (writer: StorageOwner) => Promise<T>): Promise<T> {
  await ensureDirectory(home);
  const run = path.join(home, "run");
  // Refuse an unknown receipt before creating any runtime directory (IMETA-02).
  if (!await lstatOrNull(run)) await readOwnedJson(path.join(home, "config", "installation.json"));
  await ensureDirectory(run);
  let writer: StorageOwner;
  try { writer = acquireStorageOwner(installerDirectory(home)); }
  catch (error) {
    if (!(error instanceof ActionError) || error.code !== "storage.owner.busy") throw error;
    throw installerErrors["installer.home.busy"]("Another installation owns this Home", undefined, { key: "workbench.cli.install-busy" });
  }
  try { return await operation(writer); }
  finally { writer.release(); }
}

function prepareFirstRun(home: string, writer: StorageOwner, previous: Awaited<ReturnType<typeof readInstalledRelease>>) {
  const embedded = previous?.release.node_runtime === "embedded" ? previous.installation : null;
  return prepareMemoryForInstall(home, entries => isUninitializedInstall(home, embedded, writer, entries));
}

/** Build selection cannot determine whether the first Home was initialized.
 * Existing storage, including invalid storage, goes straight to the ordinary Host preflight. */
export async function prepareDesktopHome(home: string): Promise<void> {
  if (await lstatOrNull(homeSqlitePath(home, MEMORY_LEDGER_STORE))) return;
  await withInstallWriter(home, async writer => {
    prepareFirstRun(home, writer, await readInstalledRelease(home));
  });
}

/** Installs App-owned files and initializes a new Home's memory prefs; external Runtime configuration is separate. */

export async function installMolisWorkHome(
  options: MolisWorkHomeInstallOptions,
): Promise<MolisWorkHomeInstallResult> {
  const homeDirectory = resolveConfiguredHome(options.homeDirectory);
  const sourceDirectory = path.resolve(options.sourceDirectory);
  const source = await inspectSource(sourceDirectory, options.version);
  return withInstallWriter(homeDirectory, writer => installProgram(homeDirectory, writer, source, options));
}

async function installProgram(
  homeDirectory: string, writer: StorageOwner, source: InspectedSource, options: MolisWorkHomeInstallOptions,
): Promise<MolisWorkHomeInstallResult> {
  const releaseName = safeReleaseName(source.version);
  const releasesDirectory = path.join(homeDirectory, "releases");
  const releaseDirectory = path.join(releasesDirectory, releaseName);
  const configDirectory = path.join(homeDirectory, "config");
  const binDirectory = path.join(homeDirectory, "bin");
  const projectDirectory = path.join(homeDirectory, "projects");
  const logsDirectory = path.join(homeDirectory, "logs");
  const installManifestPath = path.join(configDirectory, "installation.json");
  await recoverRefresh(homeDirectory);
  const previous = await readInstalledRelease(homeDirectory);
  const previousInstall = previous?.installation ?? null;
  if (options.ifInstalled !== undefined) {
    const current = previousInstall ? `${previousInstall.version}@${previousInstall.content_digest}` : "absent";
    if (current !== options.ifInstalled) {
      throw installerErrors["installer.release.conflict"]("Installed program changed since selection", undefined, { key: "workbench.cli.install-changed" });
    }
  }
  const existingRelease = await inspectRelease(releaseDirectory, source.version, source.contentDigest, source.bundledNodePath != null, source.runtimeDependencies);
  const writtenPaths: string[] = [];
  const preservedPaths: string[] = [];
  const removedPaths: string[] = [];
  const mutations: TextMutation[] = [];
  let promoted: PromotedRelease | null = null;
  let refreshing = false;
  let initializedMemory = false;

  try {
    initializedMemory = prepareFirstRun(homeDirectory, writer, previous);
    await Promise.all([releasesDirectory, configDirectory, binDirectory, projectDirectory, logsDirectory].map(ensureDirectory));
    if (initializedMemory) writtenPaths.push(homeSqlitePath(homeDirectory, MEMORY_LEDGER_STORE));

    let releaseChanged = false;
    if (existingRelease === "valid") {
      preservedPaths.push(releaseDirectory);
    } else {
      await runStep(options, "before_stage_release");
      const id = randomUUID();
      const stagingDirectory = path.join(releasesDirectory, `.staging-${releaseName}-${id}`);
      try {
        await createRelease(stagingDirectory, source, source.version);
        await runStep(options, "before_activate_release");
        const backup = previousInstall?.version === source.version
          ? await beginRefresh(homeDirectory, previousInstall, source.contentDigest, id) : undefined;
        refreshing = backup !== undefined;
        promoted = await promoteRelease(stagingDirectory, releaseDirectory, existingRelease !== "missing",
          backup ? { backup, afterBackup: () => runStep(options, "after_backup_release") } : undefined);
        releaseChanged = true;
        writtenPaths.push(releaseDirectory);
      } catch (error) {
        await fs.rm(stagingDirectory, { recursive: true, force: true });
        throw error;
      }
    }

    const launchers = {
      cli: path.join(binDirectory, LAUNCHER_NAMES.cli),
      mcp: path.join(binDirectory, LAUNCHER_NAMES.mcp),
      web: path.join(binDirectory, LAUNCHER_NAMES.web),
    };
    for (const [name, launcherPath] of Object.entries(launchers)) {
      const sourceText = launcherSource(
        name as keyof typeof launchers,
        releaseDirectory,
        source.bundledNodePath != null,
      );
      const changed = await writeOwnedText(launcherPath, sourceText, mutations);
      if (changed) writtenPaths.push(launcherPath);
      else preservedPaths.push(launcherPath);
    }

    const releasePath = path.relative(homeDirectory, releaseDirectory);
    const installChanged =
      !previousInstall ||
      previousInstall.version !== source.version ||
      previousInstall.release_path !== releasePath ||
      previousInstall.content_digest !== source.contentDigest;
    if (installChanged) {
      await runStep(options, "before_write_install_manifest");
      await replaceOwnedJson(
        installManifestPath,
        {
          schema_version: SCHEMA_VERSION,
          installer: INSTALLER_ID,
          version: source.version,
          release_path: releasePath,
          content_digest: source.contentDigest,
          updated_at: new Date().toISOString(),
        } satisfies InstallManifest,
        mutations,
      );
      writtenPaths.push(installManifestPath);
      await runStep(options, "after_write_install_manifest");
    } else {
      preservedPaths.push(installManifestPath);
    }

    if (refreshing) {
      // Commit is durable. A cleanup failure must never roll back the receipt
      // after the old directory has already been retired.
      mutations.length = 0;
      promoted = null;
      await recoverRefresh(homeDirectory);
    } else if (promoted?.backupDirectory) {
      await fs.rm(promoted.backupDirectory, { recursive: true, force: true });
    }

    const obsoletePostInstallSelections = path.join(configDirectory, "postinstall-project-selections");
    const obsoleteState = await lstatOrNull(obsoletePostInstallSelections);
    if (obsoleteState?.isDirectory()) {
      try {
        await fs.rm(obsoletePostInstallSelections, { recursive: true, force: true });
        removedPaths.push(obsoletePostInstallSelections);
      } catch {
        preservedPaths.push(obsoletePostInstallSelections);
      }
    } else if (obsoleteState) {
      preservedPaths.push(obsoletePostInstallSelections);
    }

    const status: MolisWorkHomeInstallStatus = releaseChanged
      ? existingRelease === "refreshable"
        ? "refreshed"
        : refreshing || promoted?.backupDirectory
          ? "repaired"
        : previousInstall
          ? "upgraded"
          : "installed"
      : writtenPaths.length > 0
        ? "repaired"
        : "unchanged";

    return {
      status,
      runtime_layout: "self_contained",
      home_directory: homeDirectory,
      version: source.version,
      release_directory: releaseDirectory,
      program_directory: path.join(releaseDirectory, "dist"),
      skill_directory: path.join(releaseDirectory, "skills"),
      project_directory: projectDirectory,
      logs_directory: logsDirectory,
      launchers,
      next_steps: {
        message: [
          installText("workbench.cli.install-next"),
          ...(initializedMemory ? [installText("workbench.cli.install-next-memory")] : []),
          ...(status === "unchanged" ? [] : [installText("workbench.cli.install-next-service")]),
        ].join("\n"),
        web_command: [launchers.web, "--home", homeDirectory],
        service_install_command: [launchers.cli, "service", "install", "--home", homeDirectory, "--confirm"],
        service_restart_command: [launchers.cli, "service", "restart", "--home", homeDirectory],
      },
      written_paths: writtenPaths,
      preserved_paths: preservedPaths,
      removed_paths: removedPaths,
    };
  } catch (error) {
    await rollbackTextMutations(mutations);
    if (promoted) await rollbackPromotedRelease(promoted);
    if (refreshing) await recoverRefresh(homeDirectory);
    throw error;
  }
}

/** A direct Host invocation has no CLI reader installed. */
function installText(key: string): string {
  const text = cliText(key);
  return text === key ? readWorkbenchText(key) : text;
}

async function runStep(options: MolisWorkHomeInstallOptions, step: MolisWorkHomeInstallStep): Promise<void> {
  await options.beforeStep?.(step);
}

