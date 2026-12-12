import { cliText } from "@molis-ai/molis-work-app-cli";
import { readWorkbenchText } from "../ui-error-words.js";
import { lstatOrNull } from "../file-reads.js";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { MEMORY_LEDGER_STORE } from "@molis-ai/molis-work-service-memory";
import { SCHEMA_VERSION, INSTALLER_ID } from "./home-contract.js";
import type { MolisWorkHomeInstallOptions, MolisWorkHomeInstallResult, MolisWorkHomeInstallStatus, MolisWorkHomeInstallStep, TextMutation, PromotedRelease, InstallManifest, InspectedSource } from "./home-contract.js";
import { inspectSource, safeReleaseName } from "./home-source.js";
import { inspectRelease, createRelease, promoteRelease, rollbackPromotedRelease } from "./home-release.js";
import { ensureDirectory, writeOwnedText, readInstalledRelease, replaceOwnedJson, rollbackTextMutations } from "./home-files.js";
import { launcherSource } from "./home-launcher.js";
import { resolveConfiguredHome } from "../product-home.js";
import { prepareMemoryHome } from "../memory/memory-initialization.js";

/** Installs App-owned files and initializes a new Home's memory prefs; external Runtime configuration is separate. */

export async function installMolisWorkHome(
  options: MolisWorkHomeInstallOptions,
): Promise<MolisWorkHomeInstallResult> {
  const homeDirectory = resolveConfiguredHome(options.homeDirectory);
  const sourceDirectory = path.resolve(options.sourceDirectory);
  const source = await inspectSource(sourceDirectory, options.version);
  const releaseName = safeReleaseName(source.version);
  const releasesDirectory = path.join(homeDirectory, "releases");
  const releaseDirectory = path.join(releasesDirectory, releaseName);
  const configDirectory = path.join(homeDirectory, "config");
  const binDirectory = path.join(homeDirectory, "bin");
  const projectDirectory = path.join(homeDirectory, "projects");
  const logsDirectory = path.join(homeDirectory, "logs");
  const installManifestPath = path.join(configDirectory, "installation.json");
  const { previousInstall, existingRelease } = await inspectExistingHomeInstall(homeDirectory, releaseDirectory, source);
  const writtenPaths: string[] = [];
  const preservedPaths: string[] = [];
  const removedPaths: string[] = [];
  const mutations: TextMutation[] = [];
  let promoted: PromotedRelease | null = null;
  let initializedMemory = false;

  try {
    initializedMemory = await prepareInstallHome(homeDirectory, [releasesDirectory, configDirectory, binDirectory, projectDirectory, logsDirectory]);
    if (initializedMemory) writtenPaths.push(homeSqlitePath(homeDirectory, MEMORY_LEDGER_STORE));

    let releaseChanged = false;
    if (existingRelease === "valid") {
      preservedPaths.push(releaseDirectory);
    } else {
      await runStep(options, "before_stage_release");
      const stagingDirectory = path.join(releasesDirectory, `.staging-${releaseName}-${randomUUID()}`);
      try {
        await createRelease(stagingDirectory, source, source.version);
        await runStep(options, "before_activate_release");
        promoted = await promoteRelease(stagingDirectory, releaseDirectory, existingRelease !== "missing");
        releaseChanged = true;
        writtenPaths.push(releaseDirectory);
      } catch (error) {
        await fs.rm(stagingDirectory, { recursive: true, force: true });
        throw error;
      }
    }

    const launchers = {
      cli: path.join(binDirectory, "molis-work"),
      mcp: path.join(binDirectory, "molis-work-mcp"),
      web: path.join(binDirectory, "molis-work-web"),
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
    } else {
      preservedPaths.push(installManifestPath);
    }

    if (promoted?.backupDirectory) {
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
        : promoted?.backupDirectory
          ? "repaired"
        : previousInstall
          ? "upgraded"
          : "installed"
      : installChanged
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
    throw error;
  }
}

/** A direct Host invocation has no CLI reader installed. */
function installText(key: string): string {
  const text = cliText(key);
  return text === key ? readWorkbenchText(key) : text;
}

async function inspectExistingHomeInstall(homeDirectory: string, releaseDirectory: string, source: InspectedSource) {
  const previous = await readInstalledRelease(homeDirectory);
  const existingRelease = await inspectRelease(releaseDirectory, source.version, source.contentDigest, source.bundledNodePath != null, source.runtimeDependencies);
  return { previousInstall: previous?.installation ?? null, existingRelease };
}

/** A failed installation keeps complete Home prefs; only the program files belong to release rollback. */
async function prepareInstallHome(homeDirectory: string, directories: readonly string[]): Promise<boolean> {
  await ensureDirectory(homeDirectory);
  const initializedMemory = (await fs.readdir(homeDirectory)).length === 0 && prepareMemoryHome(homeDirectory);
  await Promise.all(directories.map(ensureDirectory));
  return initializedMemory;
}

async function runStep(options: MolisWorkHomeInstallOptions, step: MolisWorkHomeInstallStep): Promise<void> {
  await options.beforeStep?.(step);
}

