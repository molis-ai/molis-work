import { projectFixtureEntries } from "./home-side.js";
import type { PluginTrustLevel } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { givenService } from "./plugin-declared-services.js";
import { realpathSync } from "node:fs";
import { openSandboxPartitionLibrary } from "./plugin-sandbox-partition-library.js";
import { partitionPluginScope } from "./partition-plugin-assembly.js";
import { pluginOverviewFor } from "./plugin-overview-service.js";
import { pluginEvidenceFor } from "./plugin-evidence-service.js";
import { mainOverviewLibrary, runningPartitionPlatformServices } from "./partition-platform-services.js";
import { installHostUiText } from "./ui-text-provider.js";
import { combinePluginSyncLibraries } from './plugin-sync-library.js';
import { savedHistoryFor } from "./saved-history-host.js";
import { PROLOGUE_RUNTIME_ID, savedAgentHistoryView, readSavedAgentHistory } from "@molis-ai/molis-work-service-agent-host";
import { pluginInteraction } from "./plugin-interaction.js";
import { pluginNotificationsFor } from "./plugin-notification-service.js";
import { pluginInstallationsFor } from "./plugin-installation-directory.js";
import { pluginProjectsFor } from "./plugin-projects-service.js";
import { pluginAgentsFor } from "./plugin-agent-service.js";
import { pluginSchedulerFor } from "./plugin-scheduler-service.js";
import { installedPageRelease, pluginPagesFor } from "./plugin-page-authority.js";
import { installedComponentSubmit } from "./installed-action-registration.js";
import { pluginPageActions } from "./plugin-page-actions.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { pluginErrors, type PluginDatabase, type PluginDefinition, type PluginManifest, type PluginModelClient, type PluginProjectDatabase, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginDirectoryService } from "@molis-ai/molis-work-contracts/platform/plugin-directory";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { createPluginArtifactClient } from "@molis-ai/molis-work-module-artifacts";
import {
  assertPluginActionCurrent,
  createPluginInputsClient,
  createPluginOutputsClient,
  currentPluginInvocation,
  inPluginInstance,
  type StoppedServiceCalls,
} from "@molis-ai/molis-work-plugin-runtime";
import { createPluginUiClient } from "@molis-ai/molis-work-ui-host";
import { pluginHostActions } from "./plugin-actions-client.js";
import { heldPermissions, issuePluginCaller } from "./plugin-callers.js";
import { outsidePluginAction, pluginActivationOpen, type PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import { openPartitionPluginDatabase, openPluginDatabase } from "./plugin-home-database-client.js";
import { homeLibraryFor } from "./plugin-database-entries.js";
import { openInstalledPluginLibrary } from "./installed-plugin-libraries.js";
import { openPluginProjectLibrary } from "./plugin-project-library.js";
import { pluginAttentionFor, pluginContextLedgerFor } from "./plugin-attention-service.js";
import { withArtifactJoin } from "./plugin-artifact-join.js";
import { artifactRootStore } from "./plugin-artifact-row-library.js";
import { withArtifactRootStore } from "./plugin-artifact-row-transaction.js";
import { pluginAgentRuntime, pluginCatalogFor } from "./home-side.js";
import { pluginReviewsFor, pluginSourceRunResolver } from "./plugin-reviews-service.js";
import { pluginScenesFor } from "./plugin-scene-service.js";
import { pluginJudgmentsFor } from "./plugin-judgments-service.js";
import type { PluginHostExecutorOptions } from "./plugin-executor.js";
import { registerPluginAgentDefinitions } from "./plugin-instructions.js";
import { pluginModelFor } from "./plugin-model-service.js";
import { withSandboxModelSettings } from "./sandbox-model-settings.js";
import { pluginDueFor, pluginPersonSettingsFor } from "./plugin-partition-services.js";
import { pluginImageGenerationFor } from "./plugin-image-generation-service.js";
import { sandboxImageDeclaration, sandboxImageGenerationFor } from "./sandbox-image-generation.js";
import { partitionOwnerFilesFor, sandboxOwnerFilesFor } from "./plugin-sandbox-owner-files.js";
import { pluginMaterialsFor } from "./plugin-materials-service.js";
import { pluginLocalToolsFor } from "./plugin-local-tools-service.js";
import { pluginConnectionsFor } from "./plugin-connections-service.js";
import { HomeConsentLedger } from "./home-plugin-store.js";
import { publisherStanding } from "./installed-publisher-standing.js";
import { pluginSourcePullFor } from "./plugin-source-pull-service.js";
import { pluginBackgroundFor } from "./plugin-background-service.js";
import { syncActivation, copyActivation } from "./sync-activation.js";
import { DIRECTORY_READ_PERMISSION, directoryForHome, type DirectoryGrantService } from "./plugin-directory-service.js";
import { servicesUntilStopped } from "./plugin-stopped-services.js";
import { refuseUngivenSandboxServices } from "./plugin-sandbox-start.js";
import { pluginTerminalFor } from "./plugin-terminal-service.js";
import { createVcsWriteClient, pluginVcsFor, pluginVcsInstall } from "./plugin-vcs-service.js";
import { disposeWorkTerminalsForOwner, hasLiveWorkTerminals, registerWorkTerminalOwner } from "./work-terminal-service.js";
import { pluginTextReader, registerPluginText } from "@molis-ai/molis-work-ui-host";
import type { PluginContribution } from "@molis-ai/molis-work-contracts/platform/plugin";
import { runWithPluginText } from "./web-locale.js";
import { installedLocalePacks } from "./installed-action-registration.js";

/** What the executor keeps of one started Plugin until it stops. */
export interface HostSession {
  readonly context: PluginStartContext;
  /** Runs the Plugin's `start()`: until it settles, the activation may keep its jobs outside every action (PG-038). */
  starting<T>(run: () => T): T;
  stopProjectJobs(projectId: string): Promise<void>;
  /** Whether work this instance runs in the project would end if the project closed: a background execution or job, or a terminal. */
  hasProjectWork(projectId: string): boolean;
  /** Synchronous count of active background executions and command-kept jobs owned by this instance. */
  activeWorkCount(): number;
  revoke(): void;
  dispose(): Promise<void>;
}

type ArtifactService = ReturnType<typeof createPluginArtifactClient>;
type PluginUi = ReturnType<typeof createPluginUiClient>;

/**
 * Everything the Host hands one Plugin when it starts: the identity it runs under and the services its Manifest declared.
 * The executor passes its options as they are at that moment (`attach` may have added the coordination services), and
 * keeps the session for the Plugin's `stop`. Once the session is disposed, what the Plugin's code left running calls on those
 * services does nothing and is counted in `stoppedCalls` (BL-411, `servicesUntilStopped`).
 */
export async function openHostSession(options: PluginHostExecutorOptions, definition: PluginDefinition, context: PluginStartContext,
  stoppedCalls: StoppedServiceCalls): Promise<HostSession> {
  const settingsLifetime = new AbortController();
  let active = true, stopped = false;
  const ui = createPluginUiClient(options.ui, context, definition.manifest,
    { invalidate: () => options.invalidateView?.(context.plugin_id), active: () => active, draw: draw => runWithPluginText(context, draw) });
  let disposeArtifacts = () => {};
  let library: ReturnType<typeof openPluginDatabase> | undefined;
  let projectLibrary: ReturnType<typeof openPluginProjectLibrary> | undefined;
  let partitionStatements: Awaited<ReturnType<typeof openSandboxPartitionLibrary>> | undefined;
  let background: ReturnType<typeof pluginBackgroundFor>, scheduler: ReturnType<typeof pluginSchedulerFor>, agents: ReturnType<typeof pluginAgentsFor>;
  let withdrawAgentDefinitions: (() => void) | undefined;
  let withdrawCaller: (() => void) | undefined, withdrawPages: (() => void) | undefined;
  let directory: ReturnType<DirectoryGrantService["connect"]> | undefined;
  let terminal: ReturnType<typeof pluginTerminalFor>;
  let vcs: ReturnType<typeof pluginVcsFor>;
  // The agent host's review ports for this Home: the reviews service and the executor's `{source_run}` reads share them.
  const reviewPorts = options.reviewPorts ?? (() => options.home ? pluginAgentRuntime(options.home)?.pluginReviews : undefined);
  let withdrawText: (() => void) | undefined;
  const dispose = async () => {
    active = false;
    stopped = true;
    settingsLifetime.abort();
    let sqlClosed: Promise<void> | undefined;
    try {
      terminal?.dispose();
      void vcs?.dispose();
      if (options.home) disposeWorkTerminalsForOwner({ home: options.home.directory, install_id: context.install_id, project_id: options.project_id });
    } finally {
      try {
        withdrawPages?.(); directory?.dispose(); scheduler?.dispose(); agents?.dispose(); background?.close(); withdrawCaller?.();
        disposeArtifacts(); library?.close(); sqlClosed = projectLibrary?.close(); withdrawAgentDefinitions?.(); ui.dispose();
      } finally {
        try {
          withdrawText?.();
          partitionStatements?.close();
        } finally {
          await (sqlClosed ?? projectLibrary?.close());
          await partitionStatements?.exited();
        }
      }
    }
  };
  const assertActive = () => { if (!active) throw new ActionError("actions.forbidden", "此插件实例已停止，请重新打开"); };
  try {
    // Running in a sandbox is an install trust; what the package asks for that the sandbox is not given stops its start with a code (S-60).
    refuseUngivenSandboxServices(definition);
    const manifest = definition.manifest, readRecord = () => options.record?.(context.install_id);
    withdrawText = pluginTextFor(options, definition, context);
    const pluginCaller = hostPluginCaller(options, definition, context, assertActive);
    withdrawCaller = issuePluginCaller(pluginCaller, heldPermissions(manifest, context.grants), permission => {
      try { outsidePluginAction(() => context.requireGrant(permission)); return true; } catch { return false; }
    });
    const providerId = context.provider_id;
    const artifactService = createPluginArtifactClient({ assertInput: assertActionInput, api: options.artifacts, process: options.processItems, manifest, context, actions: options.actions, plugin_caller: pluginCaller,
      project_id: options.project_id, actor_id: options.actor_id, assertCallerCurrent: () => assertPluginActionCurrent(context),
      // A version pinned inside one of this installation's actions is the caller's (an Agent, a workflow, an MCP client, the person).
      author: () => { const scope = currentPluginInvocation(); return inPluginInstance(scope, context) ? scope!.caller.actor_id : undefined; } });
    disposeArtifacts = artifactService.dispose;
    library = openDeclaredLibrary(options, definition, context, assertActive);
    partitionStatements = await openSandboxPartitionStatements(options, definition, context, assertActive);
    projectLibrary = openProjectTables(options, definition, context, assertActive);
    const ownerFiles = sandboxOwnerFilesFor(options, definition, context, assertActive) ?? partitionOwnerFilesFor(options, definition, context, assertActive);
    // Files are a sandboxed package's or a per-partition instance's: one that declares them and is given none does not start without them (RAC-308).
    givenService(definition, manifest.owner_files, ownerFiles, "主人文件");
    withdrawAgentDefinitions = registerPluginAgentDefinitions(options.home, definition, context.install_id, readRecord());
    background = pluginBackgroundFor(definition, context, assertActive, { actor_id: options.actor_id, home: options.home?.directory, project_id: options.project_id,
      ...(options.record ? { record: () => options.record!(context.install_id) } : {}) });
    directory = options.home && manifest.permissions.some(item => item.permission === DIRECTORY_READ_PERMISSION)
      ? directoryForHome(options.home.directory).connect({ plugin_id: manifest.plugin_uuid, install_id: context.install_id, installation_generation: context.installation_generation, name: manifest.name,
        project_id: options.project_id, actor_id: options.actor_id, person_level: manifest.databases?.partition !== undefined,
        assertCurrent: () => { assertActive(); context.requireGrant(DIRECTORY_READ_PERMISSION); } }) : undefined;
    scheduler = pluginSchedulerFor(manifest, context, projectLibrary?.client, options.scheduler, assertActive, {
      client: options.actions.client, plugin_caller: pluginCaller, provider_id: providerId, record: () => options.record?.(context.install_id) ?? null });
    agents = pluginAgentsFor(options.home, manifest, context, pluginCaller, () => options.record?.(context.install_id) ?? null);
    // A per-partition instance's owner files are its own (batch 109-3: no Home instance runs an ordinary plugin), so its terminal may open in
    // them; a sandboxed package's are not reached this way, since the sandbox is refused the terminal at start.
    terminal = options.home ? pluginTerminalFor({ home: options.home.directory, manifest, context, ownerFiles: definition.execution === "sandbox" ? undefined : ownerFiles?.client, assertActive }) : undefined;
    // Version control only for the Host's own build (S-git-plugin-command-scope); `{source_run}` reads resolve through the same checks as a
    // review's `source_run` (the reviews service's resolver over the agent host's run places).
    vcs = options.home ? pluginVcsFor({ home: options.home.directory, manifest, context, project_id: options.project_id ?? null, trust: readRecord()?.publisher_trust,
      sandboxed: definition.execution === "sandbox", assertActive, sourceRuns: pluginSourceRunResolver(reviewPorts) }) : undefined;
    const images = projectImageGenerationFor(options, definition, context, assertActive, readRecord()?.publisher_trust);
    const imageGeneration = images?.client;
    const hosted = hostedContext(options, manifest, context, { pluginCaller, artifactService, ui, assertActive, settingsLifetime: settingsLifetime.signal, isActive: () => active,
      scheduler: scheduler?.client, agents: agents?.client, sync: combinePluginSyncLibraries(manifest, library?.sync, projectLibrary?.sync),
      database: library?.client, artifactRows: library?.artifactRows, ownerFiles: ownerFiles?.client, project_database: projectLibrary?.client, project_statements: definition.execution === "sandbox" ? projectLibrary?.statements : undefined, database_statements: partitionStatements?.statements, model: withSandboxModelSettings(pluginModelFor(options.home, definition, context, assertActive), options.home, definition, context, assertActive),
      imageGeneration,
      // This machine's tools, for the Host's own build only (refused at install otherwise, S-79), in whatever partition it runs (spec §4.2③).
      localTools: pluginLocalToolsFor(definition, context, assertActive),
      materials: pluginMaterialsFor(options.home, definition, context, assertActive, options.project_id), connections: pluginConnectionsFor(options.home, definition, context, assertActive),
      sourcePull: pluginSourcePullFor(definition, context, assertActive, options.projectLibrary?.db,
        { ...(options.sourcePullFetch ? { fetch: options.sourcePullFetch } : {}), ...(options.sourcePullGit ? { git: options.sourcePullGit } : {}), ...(options.sourcePullIntegrations ? { integrations: options.sourcePullIntegrations } : {}), ...(options.home ? { home: options.home.directory } : {}) }),
      // The sandbox is refused `evidence:collect` at start (`refuseUngivenSandboxServices`), so only a plugin the Host runs itself has it.
      evidence: definition.execution === "sandbox" ? undefined : pluginEvidenceFor(manifest, context, options.project_id, options.home?.directory, assertActive),
      background: background?.client, directory: directory?.client, terminal: terminal?.client, vcs: vcs?.client,
      // Person-reviewed operations of the plugin's own declared kinds, only for a plugin the Host runs itself (batch 109-2, S-50). An approved
      // execution gets the writing executor bound to that one execution (S-git-plugin-command-scope ⑩); the service closes it when it settles.
      reviews: definition.execution === "sandbox" || !options.home && !options.reviewPorts ? undefined : pluginReviewsFor({ manifest, context, caller: pluginCaller, project_id: options.project_id,
        home: options.home?.directory, assertActive, ports: reviewPorts,
        vcsWriteClientFor: execution => {
          const install = vcs ? pluginVcsInstall(context) : undefined;
          return install ? createVcsWriteClient({ install, signal: execution.signal, beforeEffect: () => execution.beforeEffect(), check: () => execution.check(), calling: execution.calling,
            review: { workspace_id: execution.review.workspace_id, paths: execution.review.paths, document: execution.review.document } }) : undefined;
        } })?.client,
      projects: pluginProjectsFor(definition, context, options.home?.directory, assertActive, options.projects) });
    const submit = installedComponentSubmit(definition, options.actions, readRecord);
    const record = submit && readRecord();
    // The page's connection card keys this instance's image connections (ASC-70, §13.5): the namespace its own image service binds under.
    withdrawPages = options.home ? pluginPagesFor(options.home.directory).connect({ manifest, install_id: context.install_id, instance: context, project_id: options.project_id, actor_id: options.actor_id,
      ...(images ? { image_generation: images.declaration } : {}),
      release: record ? installedPageRelease(record) : undefined, componentForm: submit?.form,
      invoke: pluginPageActions(manifest, context, { client: options.actions.client, actions: hosted.services?.actions, caller: pluginCaller, provider: providerId, submit }),
      // A page whose installation does not hold the permission it uses has lost its authority: the same 403 a Home instance's page answers.
      assertCurrent: permission => { assertActive(); if (permission) pageGrant(context, permission); } }) : undefined;
    if (options.home) {
      const currentRecord = readRecord();
      const standing = currentRecord?.publisher_trust === "pinned" ? publisherStanding(new HomeConsentLedger(options.home.directory)) : undefined;
      registerWorkTerminalOwner({
        home: options.home.directory, install_id: context.install_id, project_id: options.project_id,
        installation_generation: context.installation_generation, plugin_id: manifest.plugin_uuid,
        publisher_key_id: currentRecord?.publisher_trust === "pinned" ? currentRecord.publisher_signature : null,
        assertActive: () => {
          assertActive();
          if (!pluginActivationOpen(context)) throw new ActionError("actions.forbidden", "此插件实例已停止，请重新打开");
          if (standing && currentRecord && !standing.trusted(currentRecord)) throw new ActionError("actions.forbidden", "此插件发布者已被撤销信任");
        },
        requireGrant: permission => { assertActive(); context.requireGrant(permission); },
      });
    }
    return { context: servicesUntilStopped(hosted, () => stopped, stoppedCalls), starting: run => background ? background.starting(run) : run(),
      stopProjectJobs: async projectId => { await background?.stopProjectJobs(projectId); },
      hasProjectWork: projectId => !!background?.hasProjectWork(projectId) || !!terminal?.live()
        || (!!options.home && hasLiveWorkTerminals({ home: options.home.directory, install_id: context.install_id, project_id: projectId })),
      activeWorkCount: () => background?.activeWorkCount() ?? 0,
      revoke: () => {
        active = false;
        settingsLifetime.abort();
        withdrawText?.();
        try {
          terminal?.dispose();
          void vcs?.dispose();
          if (options.home) disposeWorkTerminalsForOwner({ home: options.home.directory, install_id: context.install_id, project_id: options.project_id });
        } finally {
          withdrawPages?.();
          directory?.dispose();
          scheduler?.dispose();
          agents?.dispose();
          background?.close();
          withdrawCaller?.();
        }
      }, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

/**
 * The definition's words for the text tools while the session is open (specs/font-and-skin-system/a-section-contract.md §8.3): answers how to take them back.
 * Only a plugin whose code runs in this process enters `t`'s index; a sandboxed one's `t` runs in its own process, and `say` still finds its words.
 */
export function pluginTextFor(options: Pick<PluginHostExecutorOptions, "localePacks">, definition: PluginDefinition, activation: PluginInstance): (() => void) | undefined {
  const reader = options.localePacks?.(definition) ?? installedLocalePacks(definition);
  if (reader === null) return undefined;
  installHostUiText();
  if (reader.owner !== definition.manifest.plugin_uuid) throw new Error("语言文件的主人与运行的插件声明不符");
  return registerPluginText(reader, { activation, t: definition.execution !== "sandbox" && definition.manifest.kind !== "content" });
}

const producingView = new WeakMap<import("@molis-ai/molis-work-contracts/platform/ui").UiContribution, PluginInstance>();

/** A platform page drawing one of these views uses the very same activation as render. */
export function pluginViewText(view: import("@molis-ai/molis-work-contracts/platform/ui").UiContribution) {
  const activation = producingView.get(view);
  return activation && pluginActivationOpen(activation) ? pluginTextReader(activation) : null;
}

/** Views returned by start() have the same activation boundary as those registered through services.ui. */
export function pluginTextViews(contribution: PluginContribution, activation: PluginInstance): PluginContribution {
  if (contribution.kind !== "app" || !contribution.views?.length) return contribution;
  return { ...contribution, views: contribution.views.map(view => {
    const bound = { ...view, render(request: Parameters<typeof view.render>[0]) {
      if (!pluginActivationOpen(activation)) throw new ActionError("actions.forbidden", "此插件实例已停止，请重新打开");
      return runWithPluginText(activation, () => view.render(request));
    } };
    producingView.set(bound, activation);
    return bound;
  }) };
}

/**
 * The plugin's library in the Home, when its Manifest declares one and the Host's start list holds the definition. It is the one service the
 * Home-level instances have (`openPluginDatabase`), opened here for the length of the run: every call asks again whether this
 * instance is still the running one and still holds the grants, so a stopped, disabled, uninstalled or revoked plugin writes
 * nothing, its own `stop` hook included.
 */
function openDeclaredLibrary(options: PluginHostExecutorOptions, definition: PluginDefinition, context: PluginStartContext, assertActive: () => void) {
  // A sandboxed package's statements run in a process of their own (`openSandboxPartitionStatements`); the Host opens no connection for it here.
  if (definition.execution === "sandbox" && definition.manifest.databases?.partition) return undefined;
  if (definition.manifest.databases?.partition) {
    // Only the per-partition assembly starts such a plugin, one instance per (plugin, partition), each with its own partition's library
    // (§4.2 第 2 条): the partition is the one the assembly's scope names, never a value from the plugin, and a project platform refuses it.
    const scope = options.partitionScope;
    if (!scope || !options.home || scope.plugin_id !== definition.manifest.plugin_uuid || scope.install_id !== context.install_id || scope.partition_id !== options.project_id) {
      throw pluginErrors.declaration_invalid(`插件 ${definition.manifest.plugin_uuid} 在每个分区有自己的库，只能由分区装配按分区启动`);
    }
    const authorize = (permission: string) => {
      assertActive();
      context.requireGrant(permission);
    };
    return openPartitionPluginDatabase(scope, options.home.directory, definition.manifest, authorize, context);
  }
  // A sandboxed package's library in the Home is the Home Runtime's (`openSandboxHomeLibrary`): a project's platform has no process to run its statements in.
  if (definition.execution === "sandbox" && definition.manifest.databases?.home) {
    throw pluginErrors.declaration_invalid(`沙箱插件 ${definition.manifest.plugin_uuid} 声明了 Home 库 ${definition.manifest.databases.home.store_name}，项目里运行的沙箱插件没有 Home 库，只有 Home Runtime 里的有`);
  }
  const library = homeLibraryFor(definition, options.databaseFor?.(definition), options.record?.(context.install_id) ?? null);
  if (library === undefined) return undefined;
  if (!options.home) throw new Error(`插件 ${definition.manifest.plugin_uuid} 声明了 Home 库，但这个插件平台没有 Home`);
  const { directory, stores } = options.home;
  const open = () => openPluginDatabase(directory, library.declaration, permission => { assertActive(); context.requireGrant(permission); }, context, definition.manifest);
  return library.installed ? openInstalledPluginLibrary(directory, library.installed, library.declaration, stores, open) : open();
}

/**
 * A signed sandboxed package's own library in the partition this platform runs in (`databases.partition`, batch 109-3), as statements run in a
 * process the Host can kill (`openSandboxPartitionLibrary`). The partition is the platform's own (`options.project_id`, from the trusted entry),
 * never a value from the package: the scope the assembly gave when it started the package as its own instance, else the same scope derived here
 * for the package running among the partition's main-library group (its library name comes from its plugin id, so it never meets another's).
 */
async function openSandboxPartitionStatements(options: PluginHostExecutorOptions, definition: PluginDefinition, context: PluginStartContext, assertActive: () => void) {
  const declaration = definition.manifest.databases?.partition;
  if (definition.execution !== "sandbox" || !declaration) return undefined;
  if (!options.home || !options.project_id) throw pluginErrors.declaration_invalid(`沙箱插件 ${definition.manifest.plugin_uuid} 的分区独立库只在一个分区里打开`);
  const given = options.partitionScope;
  if (given && (given.plugin_id !== definition.manifest.plugin_uuid || given.install_id !== context.install_id || given.partition_id !== options.project_id)) {
    throw pluginErrors.declaration_invalid(`沙箱插件 ${definition.manifest.plugin_uuid} 的分区作用域与它的安装不一致`);
  }
  const scope = given ?? partitionPluginScope(options.home.directory, options.project_id, definition.manifest.plugin_uuid, context.install_id);
  return openSandboxPartitionLibrary(scope, options.home.directory, declaration, permission => {
    assertActive();
    context.requireGrant(permission);
  }, context);
}

/**
 * The plugin's own tables in the project's library, when its Manifest declares them (`databases.project`). Unlike a library in
 * the Home, the declaration is the plugin's own: the platform makes the tables and checks them against the ledger when the
 * plugin starts, and checks every statement against them after. Every call follows the same rules as a library in the Home.
 */
function openProjectTables(options: PluginHostExecutorOptions, definition: PluginDefinition, context: PluginStartContext, assertActive: () => void) {
  if (!definition.manifest.databases?.project) return undefined;
  if (!options.projectLibrary) throw new Error(`插件 ${definition.manifest.plugin_uuid} 声明了项目库，但这个插件平台没有项目库`);
  return openPluginProjectLibrary(options.projectLibrary, definition.manifest, permission => { assertActive(); context.requireGrant(permission); }, context, {}, options.home?.directory);
}

/** `services.attention` and `services.contextLedger` (PG-087, S9-0b): the project's Inbox entries and reference edges, joined to the plugin's own transaction. */
function projectServices(options: PluginHostExecutorOptions, manifest: PluginManifest, context: PluginStartContext,
  database: PluginProjectDatabase | undefined, assertActive: () => void) {
  const ports = { project_id: options.project_id, actor_id: options.actor_id, connection: options.projectLibrary?.db, journal: options.projectLibrary?.journal?.writer };
  const record = () => options.record?.(context.install_id) ?? null;
  const attention = pluginAttentionFor(manifest, context, database, ports, assertActive, record);
  const contextLedger = pluginContextLedgerFor(manifest, context, database, ports, assertActive, record);
  const home = options.home?.directory;
  const overview = pluginOverviewFor(manifest, context, database, ports.connection, assertActive, record, installId => {
    if (home) runningPartitionPlatformServices(home)?.partitionChanged(options.project_id, installId, [mainOverviewLibrary(home, options.project_id, installId, manifest)]);
  });
  return { ...(attention ? { attention } : {}), ...(contextLedger ? { contextLedger } : {}), ...(overview ? { overview } : {}) };
}

/** `services.scenes` (PG-032 P1, S-89) and `services.judgments` (P2, S-90): the plugin's own consumption scenes and their judgment ledger, in the project the activation runs in. */
function sceneServices(options: PluginHostExecutorOptions, manifest: PluginManifest, context: PluginStartContext, assertActive: () => void) {
  const record = () => options.record?.(context.install_id) ?? null;
  const scenes = pluginScenesFor(manifest, context, { scenes: options.actions.scenes, project_id: options.project_id, assertActive, record });
  const judgments = options.home ? pluginJudgmentsFor(manifest, context, { home_directory: options.home.directory, project_id: options.project_id, assertActive, record }) : undefined;
  return { ...(scenes ? { scenes } : {}), ...(judgments ? { judgments } : {}) };
}

function hostPluginCaller(options: PluginHostExecutorOptions, definition: PluginDefinition, context: PluginStartContext, assertActive: () => void): HostPluginCaller {
  const manifest = definition.manifest;
  return Object.freeze({
    plugin_id: manifest.plugin_uuid, install_id: context.install_id, actor_id: options.actor_id,
    project_id: options.actions.project_id,
    declaration: structuredClone({ manifest, agent_prompts: definition.agent_prompts, agent_skills: definition.agent_skills }),
    assertActive: () => {
      assertActive();
      if (options.record && options.record(context.install_id)?.plugin_id !== manifest.plugin_uuid) throw new ActionError("actions.forbidden", "插件安装身份已变化");
    },
  });
}

interface SessionParts {
  readonly settingsLifetime: AbortSignal;
  readonly pluginCaller: HostPluginCaller;
  readonly artifactService: ArtifactService;
  readonly ui: PluginUi;
  readonly assertActive: () => void;
  readonly isActive: () => boolean;
  /** The library the Host's start list declared for this plugin, if any (`openDeclaredLibrary`). */
  readonly database: PluginDatabase | undefined;
  readonly artifactRows: NonNullable<ReturnType<typeof openPluginDatabase>>["artifactRows"];
  readonly sync: import('@molis-ai/molis-work-contracts/platform/plugin-sync').PluginSyncClient | undefined;
  /** A sandboxed plugin's declared files, or a per-partition instance's, in the partition's directory (`sandboxOwnerFilesFor`, `partitionOwnerFilesFor`, S-64). */
  readonly ownerFiles: import("@molis-ai/molis-work-contracts/platform/plugin").PluginOwnerFilesClient | undefined;
  /** The plugin's own tables in the project's library, if its Manifest declares them (`openProjectTables`). */
  readonly project_database: import("@molis-ai/molis-work-contracts/platform/plugin").PluginProjectDatabase | undefined;
  /** The same tables for a plugin the Host runs outside its own process: its statements run in a process the Host can kill (`openProjectTables`). It gets this in place of `project_database`. */
  readonly project_statements: import("@molis-ai/molis-work-contracts/platform/plugin").PluginProjectStatements | undefined;
  /** A sandboxed package's own library in the partition, as statements run in a process the Host can kill (`openSandboxPartitionStatements`). */
  readonly database_statements: import("@molis-ai/molis-work-contracts/platform/plugin").PluginProjectStatements | undefined;
  readonly agents: import("@molis-ai/molis-work-contracts/platform/plugin").PluginAgentClient | undefined;
  readonly scheduler: import("@molis-ai/molis-work-contracts/platform/plugin").PluginScheduleClient | undefined;
  /** The Host's text model, when the Manifest declares `model:read` or `model:invoke` (`pluginModelFor`); only `model:invoke` sends requests. A signed package's also carries its own model settings (`withSandboxModelSettings`, batch 109). */
  readonly model: PluginModelClient | undefined;
  /** The instance's image connections: its Manifest's `image_generation`, or a signed package's derived from `effects.imageGeneration` (`projectImageGenerationFor`). */
  readonly imageGeneration: import("@molis-ai/molis-work-contracts/platform/plugin").PluginImageGenerationClient | undefined;
  /** Looking for command-line tools on this machine, only when the Manifest declares `local_tools` (`pluginLocalToolsFor`, PG-112, S-79). */
  readonly localTools: ReturnType<typeof pluginLocalToolsFor>;
  readonly materials: ReturnType<typeof pluginMaterialsFor>;
  /** Requests through the accounts the person bound to the Manifest's slots, only when it declares `connections:use` (`pluginConnectionsFor`). */
  readonly connections: ReturnType<typeof pluginConnectionsFor>;
  /** Pulling public sources and reading evidence bodies and research libraries, only when the Manifest declares `sources:pull_public_feed`, `sources:pull_query`, `evidence:read` or `sources:read_repository` (`pluginSourcePullFor`). */
  readonly sourcePull: ReturnType<typeof pluginSourcePullFor>;
  /** This instance's holds in the platform's evidence ledger, only when the Manifest declares `evidence:collect` (`pluginEvidenceFor`, S-98). */
  readonly evidence: import("@molis-ai/molis-work-contracts/platform/plugin-source-pull").PluginEvidenceClient | undefined;
  readonly background: import("@molis-ai/molis-work-contracts/platform/plugin").PluginBackgroundClient | undefined;
  /** The person-authorized directory reader, only when the Manifest declares `directory:read`. */
  readonly directory: PluginDirectoryService | undefined;
  /** Interactive terminals started by the plugin's own user commands, only when the Manifest declares `terminal:run` (`pluginTerminalFor`, S-103). */
  readonly terminal: import("@molis-ai/molis-work-contracts/platform/plugin").PluginTerminalClient | undefined;
  /** The restricted version-control executor for reading, only for the Host's own build with `vcs` and `vcs:run` (`pluginVcsFor`, S-git-plugin-command-scope). */
  readonly vcs: import("@molis-ai/molis-work-contracts/platform/plugin-vcs").PluginVcsClient | undefined;
  /** Whether project ids the plugin holds still exist, only when the Manifest declares `projects:exist` (`pluginProjectsFor`, S-96). */
  readonly projects: import("@molis-ai/molis-work-contracts/platform/plugin").PluginProjectsClient | undefined;
  /** Person-reviewed operations of its own kinds, only when the Manifest declares `reviews.kinds` and the Host runs it itself (`pluginReviewsFor`, S-50). */
  readonly reviews: import("@molis-ai/molis-work-contracts/platform/plugin-reviews").PluginReviewsClient | undefined;
}

function artifactDatabaseServices(options: PluginHostExecutorOptions, context: PluginStartContext, parts: SessionParts) {
  const { artifactService, assertActive, database, artifactRows } = parts, { project_id: projectId, projectLibrary, home } = options;
  const record = () => options.record?.(context.install_id) ?? null;
  const artifacts = withArtifactJoin(artifactService.client, artifactService.writer, parts.project_database, context, projectId, assertActive, record);
  if (!database || !artifactRows || !projectLibrary || !home?.assertStorageOwner) return { database, artifacts };
  const store = artifactRootStore(projectLibrary, artifactRows, projectId), catalog = pluginCatalogFor(home.directory);
  if (!store || !catalog) return { database, artifacts };
  return withArtifactRootStore(database, artifacts, artifactService.writer, store, {
    context, projectId, assertActive, record, assertOwner: home.assertStorageOwner,
    assertProject: () => catalog({ homeDirectory: home.directory }, owner => {
      const project = owner.getProject(projectId);
      if (owner.recycle.isRecycled(projectId) || realpathSync(project.database_path) !== realpathSync(projectLibrary.path)) {
        throw new ActionError("actions.forbidden", "当前项目库已移动或不再属于这个 Home");
      }
    }),
  });
}

/** The context the Plugin's `start` receives: its identity plus the services below. */
function hostedContext(options: PluginHostExecutorOptions, manifest: PluginManifest, context: PluginStartContext, parts: SessionParts): PluginStartContext {
  const { pluginCaller, artifactService, ui, assertActive } = parts;
  const actions = pluginHostActions(context, manifest, { ...options.actions, actor_id: options.actor_id, assertActive, pluginCaller,
    ...(options.dependencyCheck ? { dependencyCheck: options.dependencyCheck } : {}) });
  const wiring = options.wiring;
  const { database, artifacts } = artifactDatabaseServices(options, context, parts);
  return Object.freeze({ ...context,
    ...(options.home?.startedAt ? { host_started_at: options.home.startedAt } : {}),
    project_id: options.project_id,
    actor_id: options.actor_id,
    sync: syncActivation(options.home?.directory, manifest, context, assertActive),
    copy: copyActivation(options.home?.directory, manifest, context, assertActive),
    ...(wiring === undefined ? {} : { input_group: wiring.selectedGroup(manifest.plugin_uuid) }),
    services: Object.freeze({
      ...(actions ? { actions } : {}),
      ...(manifest.agent ? { savedHistory: {
        view(json: string) { assertActive(); return savedAgentHistoryView(json); },
        validate(json:string) { assertActive(); return {sessionId:readSavedAgentHistory(json).sessionId}; },
        async read(runtimeId:string,id:string) {
          const check=()=>{assertActive();context.requireGrant("storage:private");};check();
          if(runtimeId!==PROLOGUE_RUNTIME_ID)throw new ActionError("actions.unavailable","当前 Runtime 不支持可携带历史");
          if(!options.home?.directory)throw new ActionError("actions.unavailable","会话历史 Home 未装配");
          const result=await savedHistoryFor(options.home.directory).read(id,{project_id:options.project_id,plugin_id:manifest.plugin_uuid,actor_id:options.actor_id},check);
          check();return result;
        }
      } } : {}),

      notifications: pluginNotificationsFor(manifest, context, parts.project_database, options.projectLibrary?.db, options.project_id, assertActive, () => options.record?.(context.install_id) ?? null, options.installations),
      installations: pluginInstallationsFor(manifest, context, options.project_id, options.installations, assertActive),
      ...projectServices(options, manifest, context, parts.project_database, assertActive),
      ...sceneServices(options, manifest, context, assertActive),
      storage: manifest.permissions.some(item => item.permission === "storage:private")
        ? options.privateStorageFor(context, manifest) : undefined,
      artifacts,
      ...((manifest.process_items?.produces ?? []).length > 0 ? { processItems: artifactService.process } : {}),
      ui: ui.client,
      interaction: pluginInteraction,
      ...(parts.sync === undefined ? {} : {sync: parts.sync}),
      ...(database === undefined ? {} : { database }),
      ...(parts.ownerFiles === undefined ? {} : { ownerFiles: parts.ownerFiles }),
      ...(parts.project_statements !== undefined ? { project_statements: parts.project_statements } : parts.project_database === undefined ? {} : { project_database: parts.project_database }),
      ...(parts.database_statements === undefined ? {} : { database_statements: parts.database_statements }),
      ...(parts.scheduler === undefined ? {} : { scheduler: parts.scheduler }),
      ...(parts.agents === undefined ? {} : { agents: parts.agents }),
      ...(parts.model === undefined ? {} : { model: parts.model }),
      ...(parts.imageGeneration === undefined ? {} : { imageGeneration: parts.imageGeneration }),
      ...(parts.localTools === undefined ? {} : { localTools: parts.localTools }),
      ...(parts.materials === undefined ? {} : { materials: parts.materials }),
      ...(parts.connections === undefined ? {} : { connections: parts.connections }),
      ...(parts.sourcePull === undefined ? {} : { sourcePull: parts.sourcePull }),
      ...(parts.evidence === undefined ? {} : { evidence: parts.evidence }),
      ...(parts.background === undefined ? {} : { background: parts.background }),
      ...(parts.directory === undefined ? {} : { directory: parts.directory }),
      ...(parts.terminal === undefined ? {} : { terminal: parts.terminal }),
      ...(parts.vcs === undefined ? {} : { vcs: parts.vcs }),
      ...(parts.projects === undefined ? {} : { projects: parts.projects }),
      ...(parts.reviews === undefined ? {} : { reviews: parts.reviews }),
      ...partitionServices(options, manifest, context, parts.assertActive, parts.settingsLifetime),
      ...coordinationServices(options, manifest, context, parts),
    }) });
}

/**
 * Image generation for a plugin in a project (user decision 2026-11-28, batch 109): any plugin there may use the person's image connections,
 * which live in the Home and follow the person (§5.1). The Host's own code binds under the namespace its Manifest declares (`image_generation`);
 * a signed package under the one the Host derives from its installation (S-91), only through connections already pinned to the address it names.
 * The grants are the installation's (install means grant), the identity and project the activation's; every model call still goes through agent-host.
 */
function projectImageGenerationFor(options: PluginHostExecutorOptions, definition: PluginDefinition, context: PluginStartContext, assertActive: () => void,
  trust: PluginTrustLevel | undefined) {
  if (!options.home) return undefined;
  if (definition.execution === "sandbox") {
    const client = sandboxImageGenerationFor(options.home, definition, context, assertActive);
    return client ? { client, declaration: sandboxImageDeclaration(context.install_id) } : undefined;
  }
  const declaration = definition.manifest.image_generation;
  // Only what the Host starts itself (its build, or a test Host's listed fixtures) names its namespace itself; an object run in process beside
  // that list could name another plugin's and reach its connections, so it is refused to start with its own code, not given the service (RAC-313).
  const listed = trust === undefined || trust === "host" || projectFixtureEntries(options.home.directory).some(entry => entry.definition.manifest.plugin_uuid === definition.manifest.plugin_uuid);
  if (declaration !== undefined && !listed) givenService(definition, declaration, undefined, "图片生成");
  const client = pluginImageGenerationFor(options.home, definition, context, declaration, assertActive);
  return client && declaration ? { client, declaration } : undefined;
}

/** The page's check of a permission: a grant its installation does not hold is the page's authority gone (`actions.forbidden`), not a bad request. */
function pageGrant(context: PluginStartContext, permission: string): void {
  if (!context.grants.includes(permission)) throw new ActionError("actions.forbidden", "插件安装已变化或授权已撤销");
  context.requireGrant(permission);
}

/** `services.personSettings` when the Manifest declares keys, and `services.due` for a per-partition instance (batch 108). */
function partitionServices(options: PluginHostExecutorOptions, manifest: PluginManifest, context: PluginStartContext, assertActive: () => void, lifetime: AbortSignal) {
  const personSettings = pluginPersonSettingsFor(options.home?.directory, manifest, context, assertActive, lifetime);
  const due = pluginDueFor(options.home?.directory, options.partitionScope, manifest, context, assertActive);
  return { ...(personSettings ? { personSettings } : {}), ...(due ? { due } : {}) };
}

// Each coordination service appears only when the Manifest declared it, so the Manifest stays a complete account of what
// this Plugin can reach.
function coordinationServices(options: PluginHostExecutorOptions, manifest: PluginManifest, context: PluginStartContext, parts: SessionParts) {
  const { pluginCaller, artifactService } = parts;
  const wiring = options.wiring;
  const declaresInputs = (manifest.ports?.inputs ?? []).length > 0;
  const declaresOutputs = (manifest.ports?.outputs ?? []).length > 0;
  const declaresEvents = (manifest.events?.publishes ?? []).length > 0;
  const wiringInput = wiring === undefined
    ? undefined
    : { manifest, install_id: context.install_id, installation_generation: context.installation_generation, graph: wiring, artifacts: artifactService.client, processItems: artifactService.process, scopeKey: options.scopeKey ?? null,
        requireGrant: (permission: string) => context.requireGrant(permission),
        latestVersion: (artifactId: string) => options.processItems.query.latestArtifactVersion(options.project_id, artifactId)?.version ?? 0 };
  return {
    ...(declaresEvents && options.events !== undefined
      ? { events: options.events.clientFor({
        project_id: options.project_id,
        plugin_id: manifest.plugin_uuid,
        install_id: context.install_id,
      }, pluginCaller.assertActive) }
      : {}),
    ...(declaresInputs && wiringInput !== undefined
      ? { inputs: createPluginInputsClient(wiringInput) }
      : {}),
    ...(declaresOutputs && wiringInput !== undefined
      ? { outputs: createPluginOutputsClient(wiringInput, pluginCaller.assertActive) }
      : {}),
  };
}
