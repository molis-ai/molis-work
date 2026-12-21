import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectDirectories, ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PtySpawnRequest, PtySpawnResult } from "@molis-ai/molis-work-contracts/services/runtime-host";
import type { FunctionsHostOptions } from "./judgment-rules-host.js";
import type { HostCompleteText } from "./host-complete-text.js";
import type { HostSessionsOptions } from "./sessions-ports.js";
import type { LocalHost, LocalHostOptions } from "./local-host.js";
import type { LocalProjectDatabase } from "./project-database-schema.js";
import type { PluginFixture } from "./home-side.js";
import type { PrepareProjectDirectory } from "./project-capabilities.js";
import type { ProjectVersionStores } from "./project-version-stores.js";

/** One open project: its library, and the library's one 成果库 and process items (D3). */
export interface MolisWorkProjectRuntime extends ProjectVersionStores {
  store: LocalProjectDatabase;
  /** Which project this runtime serves. Capabilities scope their answers to it. */
  project_id: string;
}

export interface MolisWorkLocalHostOptions {
  clock?: () => Date;
  /** Authenticated space policy. An embedding with narrower project or AI access supplies its live judgment here. */
  overviewProjectAccess?(caller: ActionCallContext, partitionId: string): boolean;
  instanceId?: string;
  homeDirectory?: string;
  functions?: FunctionsHostOptions;
  sessions?: HostSessionsOptions;
  /** Shared text provider injection; null explicitly disables model completion. */
  completeText?: HostCompleteText | null;
  /**
   * Plugins that exist only for a test or a probe: the Host runs them in process, beside the shipped ones, in every project's
   * partition's group instance (batch 109-3). Never `host` trust (they register under their installation id), and never sandboxed; one may be given a
   * library in the Home, as a start-list entry gives one to a shipped plugin. Production composition passes none. They are registered per
   * Home and read when a project's platform starts (`home-side.ts`). `installed`: definitions the test installs into the Host's
   * Runtimes itself (`runtime.install`, `platform.start`) rather than starting from a list; a set it fills before it does, so the
   * Runtime admits exactly those objects to the process (S-75 ⑥). No production code passes `pluginFixtures` (RAC-995).
   */
  pluginFixtures?: { project?: readonly PluginFixture[]; installed?: ReadonlySet<PluginDefinition> };
  /**
   * The folder of the packages the release ships uninstalled. Left out, the release's own (`bundledPackagesDirectory`, beside the Host's
   * code); only a test gives another, and no production code passes one (S-bundled-packages).
   */
  bundledPluginsDirectory?: string;
  /** Tests only: the folder of Skill packs that come with the system, in place of the build output's. */
  systemSkillsDirectory?: string;
  /**
   * Whether the Home mounts the evaluation (`system.evaluation`, the `evaluation.*` actions; BLIND-26): it is for development and CI, so a
   * person's Home leaves it out and makes nothing for it at startup. Left out, `MOLIS_WORK_ENABLE_EVALUATION=1` turns it on; the evaluation
   * scripts pass `true`. Without it a deleted project's evaluation rows still go with the Home's observation block.
   */
  evaluation?: boolean;
  /** An evaluation room's alone: the platform actions whose answers a question holds (`LocalHostOptions.recordedAnswer`). */
  recordedAnswer?: LocalHostOptions<MolisWorkProjectRuntime>["recordedAnswer"];
  /**
   * While this Host never binds a catalog, every plugin the app ships counts as a member of its partitions. Only for a Host whose Home
   * never has a catalog, so nothing there was ever switched off and C-09 is not at stake: a test's, the one that seeds a demo project in a
   * fresh temporary Home, and the plugin-development door's on its own development Home. Left out, a partition whose membership cannot
   * be read (no catalog bound yet, the Home side already released while closing, or a bound catalog that does not list the project)
   * starts no plugin the app ships or installed package and stops none (C-09); a bound catalog always wins over it. In production only `demo-seed.ts` and `local-plugin-development.ts` pass it; no Host that serves
   * a person's Home (web, MCP, CLI, desktop) does (RAC-995, `tests/plugin-in-process-call-sites.test.ts`).
   */
  membersWithoutCatalog?: "every shipped plugin";
  sceneAvailability?: LocalHostOptions<MolisWorkProjectRuntime>["sceneAvailability"];
  actionAvailability?: LocalHostOptions<MolisWorkProjectRuntime>["actionAvailability"];
  onRuntimeOpen?: (reference: LocalHostProjectReference) => void;
  onRuntimeClose?: (reference: LocalHostProjectReference) => void;
  /** Web composition supplies an empty prefix for its explicit standalone project; catalog projects use /projects/<id>. */
  projectRoutePrefix?(projectId: string): string;
  /**
   * Resolves the workspace a project is bound to. The catalog lives at the Home
   * level, above a single project's database, so the composition supplies it.
   *
   * Left out, the workspace Capability is **not registered at all**: a Plugin
   * then sees it as unavailable, which is true, instead of an answer of "no
   * workspace", which would not be.
   */
  workspacesFor?: (projectId: string) => readonly ProjectWorkspaceRef[] | Promise<readonly ProjectWorkspaceRef[]>;
  /** The project's output directory: where what names no folder reads, writes and runs (SSC-17). */
  workspaceFor?: (projectId: string) => ProjectWorkspaceRef | null | Promise<ProjectWorkspaceRef | null>;
  /** The project's folders with their roles (`projects.directories.get@1`): only the output is written or run in (SSC-15, user 2026-11-08). */
  directoriesFor?: (projectId: string) => ProjectDirectories | Promise<ProjectDirectories>;
  /**
   * Before a folder of the project is touched on disk (specs/shared-sources-and-surfaces §3 「碰磁盘的调用方」): `write` for what writes or
   * starts a process there, `read` for what only reads. It checks a default location and, for `write`, makes it.
   */
  prepareDirectory?: PrepareProjectDirectory;
  /** The native terminal a Character launch starts in; the web entry owns it and supplies it once it is up. */
  characterSpawn?: (request: PtySpawnRequest) => PtySpawnResult;
}

/** Synchronization observes only already-open project instances and never starts or activates a stopped one. */
export function projectSyncAccess(host: LocalHost<MolisWorkProjectRuntime>) {
  return Object.freeze({
    directoryGeneration: () => host.capabilities.generation(),
    withExistingProject<Result>(reference: LocalHostProjectReference, operation: (runtime: MolisWorkProjectRuntime) => Result | Promise<Result>): Promise<Result | null> {
      return host.withExistingRuntime(reference, operation);
    },
    isProjectBusy(storageKey: string): boolean { return host.isProjectBusy(storageKey); },
  });
}
