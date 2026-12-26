import { rankTextCandidates } from "@molis-ai/molis-work-storage";
import { givenService } from "./plugin-local-tools-service.js";
import { pluginEvidenceFor } from "./plugin-attention-service.js";
import { installHostUiText, pluginDisplayName } from "./ui-text-provider.js";
import { savedHistoryFor } from "./configured-text-port.js";
import { PROLOGUE_RUNTIME_ID, savedAgentHistoryView, readSavedAgentHistory } from "@molis-ai/molis-work-service-agent-host";
import { pluginInteraction } from "./plugin-agent-service.js";
import { pluginWorkAnswers } from "./plugin-work-answers.js";
import { pluginNotificationsFor } from "./notifications/plugins.js";
import { pluginInstallationsFor } from "./installed-stage-identity.js";
import { pluginProjectsFor } from "./plugin-local-tools-service.js";
import { pluginAgentsFor } from "./plugin-agent-service.js";
import { installedPageRelease, pluginPagesFor } from "./plugin-page-authority.js";
import { pluginPageActions } from "./plugin-actions-client.js";
import { ActionError, type ActionInvokeTransport, type RetainedActionAuthority } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { BlobSource } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { declaresOnly, pluginErrors, type PluginActionClient, type PluginActionDirectory, type PluginAgentClient, type PluginContextLedgerClient, type PluginContinuation, type PluginDatabase, type PluginDefinition, type PluginExecutionControl, type PluginJobControl, type PluginManifest, type PluginModelClient, type PluginOwnerFilesClient, type PluginOwnerFilesReader, type PluginOwnerFilesWriter, type PluginPredecessorClient, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSourcePullClient } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { PluginDirectoryService } from "@molis-ai/molis-work-contracts/platform/plugin-directory";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { createPluginArtifactClient, ownerVersionRegistration } from "@molis-ai/molis-work-module-artifacts";
import { pluginFixedVersionsFor, pluginKeptContentFor } from "./plugin-fixed-versions.js";
import {
  assertPluginActionCurrent,
  createPluginInputsClient,
  createPluginOutputsClient,
  currentPluginInvocation,
  forModelOf,
  workBehind,
  inPluginInstance,
  isFrozenRegisteredManifest,
  type StoppedServiceCalls,
} from "@molis-ai/molis-work-plugin-runtime";
import { createPluginUiClient } from "@molis-ai/molis-work-ui-host";
import { commandFromPluginPage, isRoutedControl, pluginHostActions } from "./plugin-actions-client.js";
import { heldPermissions, issuePluginCaller } from "./plugin-callers.js";
import { isPluginRaised, outsidePluginAction, platformClient, platformRefusal, type PluginHostAnswers, type PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import { openPartitionPluginDatabase, type OpenedPluginDatabase } from "./plugin-home-database-client.js";
import { pluginAttentionFor, pluginContextLedgerFor } from "./plugin-attention-service.js";
import { homePermissionServiceNow, pluginAgentRuntime, pluginCatalogFor } from "./home-side.js";
import { projectWorkspaceContext } from "./mcp-authority.js";
import { pluginPredecessorFor } from "./plugin-predecessor.js";
import { pluginReviewsFor, pluginSourceRunResolver } from "./plugin-reviews-service.js";
import { pluginJudgmentsFor } from "./plugin-attention-service.js";
import type { PluginHostExecutorOptions } from "./plugin-executor.js";
import { registerPluginAgentDefinitions } from "./plugin-instructions.js";
import { pluginModelFor } from "./plugin-model-service.js";
import { startPartitionPeer } from "./partition-plugin-hosts.js";
import { declaredHere, openForReading } from "./unattended-reading.js";
import { activePermissionService } from "./permission-host.js";
import { pluginUnattendedFor } from "./plugin-unattended.js";
import { partitionObjectsChanged, pluginDueFor, pluginPersonSettingsFor } from "./partition-platform-services.js";
import { pluginImageGenerationFor } from "./plugin-image-generation-service.js";
import { pluginPageFiles } from "./plugin-owner-files.js";
import { pluginOwnerFilesFor } from "./plugin-owner-files.js";
import { pluginMaterialsFor } from "./plugin-local-tools-service.js";
import { pluginLocalToolsFor } from "./plugin-local-tools-service.js";
import { pluginConnectionsFor } from "./plugin-local-tools-service.js";
import { pluginSourcePullFor } from "./plugin-source-pull-service.js";
import { hasPluginBackground, pluginBackgroundFor } from "./plugin-agent-service.js";
import { syncActivation, copyActivation } from "./sync-activation.js";
import { directoryForHome, type DirectoryGrantService } from "./plugin-directory-service.js";
import { DIRECTORY_READ_PERMISSION } from "./plugin-callers.js";
import { servicesUntilStopped } from "./plugin-database-client.js";
import { pluginTerminalFor } from "./plugin-terminal-service.js";
import { createVcsWriteClient, pluginVcsFor, pluginVcsInstall } from "./plugin-vcs-service.js";
import type { AgentContinuationStartAnswer } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { registerPluginText } from "@molis-ai/molis-work-ui-host";
import { installedLocalePacks } from "./installed-code-definition.js";

/** What the executor keeps of one started Plugin until it stops. */
export interface HostSession {
  readonly syncLibrary?: import("@molis-ai/molis-work-contracts/platform/plugin-sync").PluginSyncLibrary;
  readonly context: PluginStartContext;
  /** Runs the Plugin's `start()`: until it settles, the activation may keep its jobs outside every action (PG-038). */
  starting<T>(run: () => T): T;
  /** Runs what the platform gives the running plugin as a job of its activation. */
  runJob<T>(job: string, work: (control: PluginJobControl) => Promise<T>): Promise<T>;
  /** The platform's start of a session's next round; called in the job `runJob` runs. */
  goOn(session: PluginContinuation, control: PluginJobControl): Promise<AgentContinuationStartAnswer>;
  /** What the platform answers in this plugin's name (`plugin-work-answers.ts`); none for one that declares nothing of the kind. */
  answers(): PluginHostAnswers | undefined;
  /** The plugin runs: what its Agent sessions left waiting for it goes on. */
  resumeAgents(): void;
  stopProjectJobs(projectId: string): Promise<void>;
  /** Whether work this instance runs in the project would end if the project closed: a background execution or job, or a terminal. */
  hasProjectWork(projectId: string): boolean;
  /** Synchronous count of active background executions and command-kept jobs owned by this instance. */
  activeWorkCount(): number;
  /** Highest domain journal cursor written in this session's own partition library, or `0`. */
  journalCursor(): number;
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
    { invalidate: said => {
      assertPluginActionCurrent(context);
      if (options.record && options.record(context.install_id)?.state !== "running") return;
      if (options.home) {
        const pages = pluginPagesFor(options.home.directory);
        const live = pages.refreshOwner(context.plugin_id, options.project_id);
        const caller = currentPluginInvocation()?.caller;
        const { objects, ...target } = said ?? {};
        if (live) pages.events.invalidate(live.owner, target, commandFromPluginPage(caller ?? {}, context.plugin_id)?.origin_page);
        if (options.project_id && target.subjects?.length && objects !== "same") partitionObjectsChanged(options.home.directory, options.project_id, context.plugin_id, target.subjects, workBehind(caller), { gone: objects === "gone" });
      }
    }, active: () => active });
  let disposeArtifacts = () => {};
  let library: OpenedPluginDatabase | undefined;
  let background: ReturnType<typeof pluginBackgroundFor>, agents: ReturnType<typeof pluginAgentsFor>;
  let withdrawAgentDefinitions: (() => void) | undefined;
  let withdrawCaller: (() => void) | undefined, withdrawPages: (() => void) | undefined;
  let directory: ReturnType<DirectoryGrantService["connect"]> | undefined;
  let terminal: ReturnType<typeof pluginTerminalFor>;
  let vcs: ReturnType<typeof pluginVcsFor>;
  let predecessor: ReturnType<typeof pluginPredecessorFor>;
  // The agent host's review ports for this Home: the reviews service and the executor's `{source_run}` reads share them.
  const reviewPorts = options.reviewPorts ?? (() => options.home ? pluginAgentRuntime(options.home)?.pluginReviews : undefined);
  let withdrawText: (() => void) | undefined;
  const dispose = async () => {
    active = false;
    stopped = true;
    settingsLifetime.abort();
    try {
      terminal?.dispose();
      void vcs?.dispose();
    } finally {
      try {
        withdrawPages?.(); directory?.dispose(); agents?.dispose(); background?.close(); withdrawCaller?.();
        predecessor?.dispose(); disposeArtifacts(); library?.close(); withdrawAgentDefinitions?.(); ui.dispose();
      } finally {
        withdrawText?.();
      }
    }
  };
  const assertActive = () => { if (!active) throw platformRefusal(new ActionError("actions.forbidden", "Plugin instance stopped", { text_key: "common.error.plugin-unavailable" })); };
  try {
    // What a plugin is given follows only from its Manifest and what the person granted, never from where its code runs or where it came from (§7.1).
    const manifest = definition.manifest, readRecord = () => options.record?.(context.install_id);
    withdrawText = pluginTextFor(options, definition, context);
    const pluginCaller = hostPluginCaller(options, definition, context, assertActive, settingsLifetime.signal);
    withdrawCaller = issuePluginCaller(pluginCaller, heldPermissions(manifest, context.grants), permission => {
      try { outsidePluginAction(() => context.requireGrant(permission)); return true; } catch { return false; }
    });
    const providerId = context.provider_id;
    const artifactService = createPluginArtifactClient({ assertInput: assertActionInput, api: options.artifacts, process: options.processItems, manifest, context, actions: options.actions, plugin_caller: pluginCaller,
      project_id: options.project_id, actor_id: options.actor_id, assertCallerCurrent: () => assertPluginActionCurrent(context), forModel: () => forModelOf(currentPluginInvocation()?.caller),
      // A version pinned inside one of this installation's actions is the caller's (an Agent, a workflow, an MCP client, the person).
      author: () => fixedVersionAuthor(context),
      personActs: () => { const scope = currentPluginInvocation(); return inPluginInstance(scope, context) && isDirectHuman(scope!.caller); },
      ...(options.home && options.project_id ? { keptContent: pluginKeptContentFor({ homeDirectory: options.home.directory, partitionId: options.project_id, manifest, context,
        permissions: () => homePermissionServiceNow(options.home!.directory), assertActive, record: () => options.record?.(context.install_id) ?? null }) } : {}) });
    disposeArtifacts = artifactService.dispose;
    library = openDeclaredLibrary(options, definition, context, assertActive);
    const ownerFiles = pluginOwnerFilesFor(options, definition, context, assertActive);
    // A plugin that declares files and is given none does not start without them (RAC-308).
    givenService(definition, manifest.owner_files, ownerFiles, "owner_files");
    predecessor = options.home
      ? pluginPredecessorFor({
          home: options.home.directory,
          partitionId: options.project_id,
          manifest,
          assertActive,
          lifetime: settingsLifetime.signal,
          permissions: homePermissionServiceNow(options.home.directory),
        })
      : undefined;
    withdrawAgentDefinitions = registerPluginAgentDefinitions(options.home, definition, context.install_id, readRecord());
    background = pluginBackgroundFor(definition, context, assertActive, { actor_id: options.actor_id, home: options.home?.directory, project_id: options.project_id,
      ...(options.record ? { record: () => options.record!(context.install_id) } : {}) });
    directory = options.home
      ? directoryForHome(options.home.directory).connect({ plugin_id: manifest.plugin_uuid, install_id: context.install_id, installation_generation: context.installation_generation, name: pluginDisplayName(manifest, null),
        project_id: options.project_id, actor_id: options.actor_id, person_level: manifest.databases?.partition !== undefined,
        assertCurrent: () => { assertActive(); context.requireGrant(DIRECTORY_READ_PERMISSION); } }) : undefined;
    agents = pluginAgentsFor(options.home, manifest, context, pluginCaller, () => options.record?.(context.install_id) ?? null, () => hosted.services?.actions?.directory);
    // The terminal may open in the instance's own declared files.
    terminal = pluginTerminalFor({ home: options.home?.directory, storedAllows: () => options.home?.storedServiceAllows(), allowSpace: options.project_id ?? null, manifest, context, ownerFiles: ownerFiles?.client, assertActive });
    // Version control by declaration and grant (S-git-plugin-command-scope); `{source_run}` reads resolve through the same checks as a
    // review's `source_run` (the reviews service's resolver over the agent host's run places).
    vcs = options.home ? pluginVcsFor({ home: options.home.directory, manifest, context, project_id: options.project_id ?? null,
      assertActive, storedAllows: () => options.home?.storedServiceAllows(), sourceRuns: pluginSourceRunResolver(reviewPorts) }) : undefined;
    const hosted = hostedContext(options, manifest, context, buildSessionParts({
      options, definition, manifest, context, pluginCaller, artifactService, ui, assertActive,
      settingsLifetime: settingsLifetime.signal, isActive: () => active, library, ownerFiles, predecessor,
      agents, background, directory, terminal, vcs, reviewPorts,
    }));
    const record = readRecord();
    // The page's connection card keys this instance's image connections (ASC-70, §13.5): the namespace its own image service binds under.
    const authorizePage = (permission?: string) => { assertActive(); if (permission) pageGrant(context, permission); };
    const images = projectImageGenerationFor(options, definition, context, assertActive);
    withdrawPages = options.home ? pluginPagesFor(options.home.directory).connect({ manifest, provider_id: providerId, install_id: context.install_id, instance: context, project_id: options.project_id, actor_id: options.actor_id,
      ...(images ? { image_generation: images.declaration } : {}),
      release: record && definition.package_digest !== undefined ? installedPageRelease(record) : undefined,
      invoke: pluginPageActions(manifest, context, { client: options.actions.client, actions: hosted.services?.actions, caller: pluginCaller, provider: providerId,
        ...(options.home ? { workspace: projectId => projectWorkspaceContext(pluginCatalogFor(options.home!.directory), options.home!.directory, projectId) } : {}) }),
      // A page whose installation does not hold the permission it uses has lost its authority: the same 403 a Home instance's page answers.
      resolveFiles: ownerFiles && manifest.owner_files ? pluginPageFiles(ownerFiles.base, manifest.owner_files, authorizePage) : undefined,
      assertCurrent: authorizePage }) : undefined;
    const syncLibrary = library?.sync;
    return { syncLibrary, context: servicesUntilStopped(hosted, () => stopped, stoppedCalls), starting: run => background ? background.starting(run) : run(),
      runJob: (job, work) => {
        if (!background) throw new ActionError("actions.plugin_unavailable", "Plugin has no background execution", { text_key: "common.error.plugin-unavailable" });
        return background.runJob(job, work);
      },
      goOn: async (session, control) => {
        const agents = options.home && manifest.agent ? pluginAgentRuntime(options.home) : undefined;
        if (!agents) throw new ActionError("actions.plugin_unavailable", "Plugin has no Agent to go on with", { text_key: "common.error.plugin-unavailable" });
        return agents.goOn(pluginCaller, session, control);
      },
      answers: () => options.home && options.project_id ? pluginWorkAnswers({ homeDirectory: options.home.directory, manifest, caller: pluginCaller,
        actions: () => hosted.services?.actions, agents: () => pluginAgentRuntime(options.home!) }) : undefined,
      resumeAgents: () => {
        if (options.home && manifest.agent && pluginCaller.project_id) pluginAgentRuntime(options.home)?.resumeAgents(pluginCaller);
      },
      stopProjectJobs: async projectId => { await background?.stopProjectJobs(projectId); },
      hasProjectWork: projectId => !!background?.hasProjectWork(projectId) || !!terminal?.live(),
      activeWorkCount: () => background?.activeWorkCount() ?? 0,
      journalCursor: () => active ? (library?.journalCursor?.() ?? 0) : 0,
      revoke: () => {
        active = false;
        settingsLifetime.abort();
        withdrawText?.();
        try {
          terminal?.dispose();
          void vcs?.dispose();
        } finally {
          withdrawPages?.(); predecessor?.dispose(); directory?.dispose(); agents?.dispose(); background?.close(); withdrawCaller?.();
        }
      }, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

function buildSessionParts(input: {
  options: PluginHostExecutorOptions;
  definition: PluginDefinition;
  manifest: PluginManifest;
  context: PluginStartContext;
  pluginCaller: HostPluginCaller;
  artifactService: ArtifactService;
  ui: PluginUi;
  assertActive: () => void;
  settingsLifetime: AbortSignal;
  isActive: () => boolean;
  library: OpenedPluginDatabase | undefined;
  ownerFiles: ReturnType<typeof pluginOwnerFilesFor>;
  predecessor: ReturnType<typeof pluginPredecessorFor>;
  agents: ReturnType<typeof pluginAgentsFor>;
  background: ReturnType<typeof pluginBackgroundFor>;
  directory: ReturnType<DirectoryGrantService["connect"]> | undefined;
  terminal: ReturnType<typeof pluginTerminalFor>;
  vcs: ReturnType<typeof pluginVcsFor>;
  reviewPorts: NonNullable<PluginHostExecutorOptions["reviewPorts"]>;
}): SessionParts {
  const { options, definition, manifest, context, pluginCaller, artifactService, ui, assertActive, settingsLifetime, isActive, library, ownerFiles, predecessor, agents, background, directory, terminal, vcs, reviewPorts } = input;
  const images = projectImageGenerationFor(options, definition, context, assertActive);
  const syncLibrary = library?.sync;
  return {
    pluginCaller, artifactService, ui, assertActive, settingsLifetime, isActive,
    agents: agents?.client, sync: syncLibrary && { retain: syncLibrary.retain },
    database: library?.client, contextLedger: library?.contextLedger,
    fixedVersions: options.home && options.project_id && library?.fixedVersions && library.client ? pluginFixedVersionsFor({ homeDirectory: options.home.directory,
      partitionId: options.project_id, manifest, context, connections: library.fixedVersions, database: library.client,
      permissions: () => homePermissionServiceNow(options.home!.directory), assertActive, record: () => options.record?.(context.install_id) ?? null,
      // The 成果库 indexes the version right away; one it misses it picks up from this library when it next rebuilds.
      registered: (partitionId, _ref, version) => { if (partitionId === options.project_id) options.artifacts.commands.registerVersion(ownerVersionRegistration({ project_id: partitionId,
        owner_plugin_id: manifest.plugin_uuid, owner_binding_signature: manifest.plugin_uuid, version })); } }) : undefined,
    ownerFiles: ownerFiles?.client, predecessor: predecessor?.client, model: pluginModelFor(options.home, definition, context, assertActive),
    imageGeneration: images?.client,
    // This machine's tools, by declaration and grant, in whatever partition the instance runs (spec §4.2③).
    localTools: pluginLocalToolsFor(definition, context, assertActive),
    materials: pluginMaterialsFor(options.home, definition, context, assertActive, options.project_id), connections: pluginConnectionsFor(options.home, definition, context, assertActive),
    sourcePull: pluginSourcePullFor(definition, context, assertActive, options.projectLibrary?.db,
      { partitionId: options.project_id, ...(ownerFiles ? { filesBase: ownerFiles.base } : {}), ...(options.sourcePullFetch ? { fetch: options.sourcePullFetch } : {}), ...(options.sourcePullGit ? { git: options.sourcePullGit } : {}), ...(options.sourcePullIntegrations ? { integrations: options.sourcePullIntegrations } : {}), ...(options.home ? { home: options.home.directory } : {}) }),
    evidence: pluginEvidenceFor(context, options.project_id, options.home?.directory, assertActive),
    background: hasPluginBackground(definition) ? background?.client : undefined, directory: directory?.client, terminal: terminal?.client, vcs: vcs?.client,
    // Person-reviewed operations of the plugin's own declared kinds (batch 109-2, S-50). An approved execution gets the writing executor
    // bound to that one execution (S-git-plugin-command-scope ⑩); the service closes it when it settles.
    reviews: !options.home && !options.reviewPorts ? undefined : pluginReviewsFor({ manifest, context, caller: pluginCaller, project_id: options.project_id,
      home: options.home?.directory, assertActive, ports: reviewPorts, ...(vcs ? { vcs: vcs.client } : {}),
      vcsWriteClientFor: execution => {
        const install = vcs ? pluginVcsInstall(context) : undefined;
        return install ? platformClient(createVcsWriteClient({ install, signal: execution.signal, beforeEffect: () => execution.beforeEffect(), check: () => execution.check(), calling: execution.calling,
          review: { workspace_id: execution.review.workspace_id, paths: execution.review.paths, document: execution.review.document, remove_derived: execution.review.remove_derived, commit_as: execution.review.commit_as } })) : undefined;
      } })?.client,
    projects: pluginProjectsFor(context, options.home?.directory, assertActive, options.projects),
  };
}

/**
 * The definition's words for the text tools while the session is open (specs/font-and-skin-system/a-section-contract.md §8.3): answers how to take them back.
 * A plugin without a code entrypoint does not enter `t`'s index; `say` still finds its words.
 */
/** Ranking texts the plugin holds itself: it reads nothing and sends nothing. */
export const pluginRetrieval = (assertActive: () => void) =>
  platformClient({ rank(query: string, candidates: readonly string[]) { assertActive(); return rankTextCandidates(query, candidates); } });

export function pluginTextFor(options: Pick<PluginHostExecutorOptions, "localePacks">, definition: PluginDefinition, activation: PluginInstance): (() => void) | undefined {
  const reader = options.localePacks?.(definition) ?? installedLocalePacks(definition);
  if (reader === null) return undefined;
  installHostUiText();
  if (reader.owner !== definition.manifest.plugin_uuid) throw new Error("Locale owner does not match the running plugin");
  return registerPluginText(reader, { activation, t: !declaresOnly(definition.manifest) });
}

/**
 * The plugin's library in its partition (`databases.partition`), opened here for the length of the run: every call asks again
 * whether this instance is still the running one and still holds the grants, so a stopped, disabled, uninstalled or revoked
 * plugin writes nothing, its own `stop` hook included.
 */
function openDeclaredLibrary(options: PluginHostExecutorOptions, definition: PluginDefinition, context: PluginStartContext, assertActive: () => void) {
  if (!definition.manifest.databases?.partition) return undefined;
  // Only the per-partition assembly starts such a plugin, one instance per (plugin, partition), each with its own partition's library
  // (§4.2 第 2 条): the partition is the one the assembly's scope names, never a value from the plugin, and a project platform refuses it.
  const scope = options.partitionScope;
  if (!scope || scope.plugin_id !== definition.manifest.plugin_uuid || scope.install_id !== context.install_id || scope.partition_id !== options.project_id) {
    throw pluginErrors.declaration_invalid(`Plugin ${definition.manifest.plugin_uuid} requires per-partition startup`, { key: "common.error.invalid" });
  }
  const authorize = (permission: string) => {
    assertActive();
    context.requireGrant(permission);
  };
  return openPartitionPluginDatabase(scope, options.home?.directory ?? null, definition.manifest, authorize, context, undefined, options.actor_id, options.projectLibrary?.db as import("@molis-ai/molis-work-storage").SqliteDatabase | undefined);
}

/** `services.attention` and `services.contextLedger` (PG-087, S9-0b): the partition's Attention, read from each owner, and the plugin's reference edges. */
function projectServices(options: PluginHostExecutorOptions, manifest: PluginManifest, context: PluginStartContext,
  ownDatabase: PluginDatabase | undefined, ownContextLedger: SessionParts["contextLedger"], assertActive: () => void) {
  const ports = { project_id: options.project_id, actor_id: options.actor_id, connection: options.projectLibrary?.db,
    ...(ownContextLedger ? { contextLedger: ownContextLedger } : {}) };
  const record = () => options.record?.(context.install_id) ?? null;
  const home = options.home?.directory;
  const attention = pluginAttentionFor(manifest, context, ports, home, assertActive, record);
  const contextLedger = pluginContextLedgerFor(manifest, context, ownContextLedger ? ownDatabase : undefined, ports, assertActive, record);
  return { ...(attention ? { attention: platformClient(attention) } : {}), ...(contextLedger ? { contextLedger: vouchContextLedger(contextLedger) } : {}) };
}

/** `services.judgments` (S-89, S-90): the judgments of the plugin's own declared uses and their ledger, in the project the activation runs in. */
function judgmentServices(options: PluginHostExecutorOptions, manifest: PluginManifest, context: PluginStartContext, assertActive: () => void) {
  const record = () => options.record?.(context.install_id) ?? null;
  const judgments = options.home ? pluginJudgmentsFor(manifest, context, { judgments: options.actions.judgments, home_directory: options.home.directory, project_id: options.project_id, assertActive, record }) : undefined;
  return judgments ? { judgments: platformClient(judgments) } : {};
}

function hostPluginCaller(options: PluginHostExecutorOptions, definition: PluginDefinition, context: PluginStartContext, assertActive: () => void, signal: AbortSignal): HostPluginCaller {
  const manifest = definition.manifest;
  return Object.freeze({
    plugin_id: manifest.plugin_uuid, install_id: context.install_id, actor_id: options.actor_id,
    project_id: options.actions.project_id,
    declaration: {
      manifest: isFrozenRegisteredManifest(manifest) ? manifest : structuredClone(manifest),
      ...structuredClone({ prompt_bodies: definition.prompt_bodies, agent_skills: definition.agent_skills }),
    },
    signal,
    assertActive: () => {
      assertActive();
      if (options.record && options.record(context.install_id)?.plugin_id !== manifest.plugin_uuid) throw platformRefusal(new ActionError("actions.forbidden", "Plugin installation identity changed", { text_key: "workbench.plugins.error.installation-changed" }));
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
  readonly contextLedger: OpenedPluginDatabase["contextLedger"];
  /** Versions the plugin keeps itself (`pluginFixedVersionsFor`, batch 111), for a partition instance that produces 成果. */
  readonly fixedVersions: import("@molis-ai/molis-work-contracts/platform/plugin-fixed-versions").PluginFixedVersionsClient | undefined;
  readonly sync: import('@molis-ai/molis-work-contracts/platform/plugin-sync').PluginSyncClient | undefined;
  /** The plugin's declared files, in the directory of the partition its instance runs in (`pluginOwnerFilesFor`, S-64). */
  readonly ownerFiles: import("@molis-ai/molis-work-contracts/platform/plugin").PluginOwnerFilesClient | undefined;
  /** Read-only access to the superseded plugin's partition library and owner files (`pluginPredecessorFor`, S14). */
  readonly predecessor: import("@molis-ai/molis-work-contracts/platform/plugin").PluginPredecessorClient | undefined;
  readonly agents: PluginAgentClient | undefined;
  /** The Host's text model (`pluginModelFor`); every call asks the permission service, and only `model:invoke` sends requests. */
  readonly model: PluginModelClient | undefined;
  /** The instance's image connections, from its Manifest's `image_generation` (`projectImageGenerationFor`). */
  readonly imageGeneration: import("@molis-ai/molis-work-contracts/platform/plugin").PluginImageGenerationClient | undefined;
  /** Looking for command-line tools on this machine, only when the Manifest declares `local_tools` (`pluginLocalToolsFor`, PG-112, S-79). */
  readonly localTools: ReturnType<typeof pluginLocalToolsFor>;
  readonly materials: ReturnType<typeof pluginMaterialsFor>;
  /** Requests through the accounts the person bound to the Manifest's slots, only when it declares `connections:use` (`pluginConnectionsFor`). */
  readonly connections: ReturnType<typeof pluginConnectionsFor>;
  /** Pulling sources and reading evidence bodies under the permissions the Manifest declares (`pluginSourcePullFor`). */
  readonly sourcePull: ReturnType<typeof pluginSourcePullFor>;
  /** This instance's holds in the platform's evidence ledger (`pluginEvidenceFor`, S-98); every call asks the permission service for `evidence:collect`. */
  readonly evidence: import("@molis-ai/molis-work-contracts/platform/plugin-source-pull").PluginEvidenceClient | undefined;
  readonly background: import("@molis-ai/molis-work-contracts/platform/plugin").PluginBackgroundClient | undefined;
  /** The person-authorized directory reader; every read asks the permission service for `directory:read`. */
  readonly directory: PluginDirectoryService | undefined;
  /** Interactive terminals started by the plugin's own user commands, only when the Manifest declares `terminal:run` (`pluginTerminalFor`, S-103). */
  readonly terminal: import("@molis-ai/molis-work-contracts/platform/plugin").PluginTerminalClient | undefined;
  /** The restricted version-control executor for reading, only for the Host's own build with `vcs` and `vcs:run` (`pluginVcsFor`, S-git-plugin-command-scope). */
  readonly vcs: import("@molis-ai/molis-work-contracts/platform/plugin-vcs").PluginVcsClient | undefined;
  /** Whether project ids the plugin holds still exist (`pluginProjectsFor`, S-96); every call asks the permission service for `projects:exist`. */
  readonly projects: import("@molis-ai/molis-work-contracts/platform/plugin").PluginProjectsClient | undefined;
  /** Person-reviewed operations of its own kinds, only when the Manifest declares `reviews.kinds` and the Host runs it itself (`pluginReviewsFor`, S-50). */
  readonly reviews: import("@molis-ai/molis-work-contracts/platform/plugin-reviews").PluginReviewsClient | undefined;
}

/** Vouch a Host-generated `ActionError` (`!isPluginRaised`) while never vouching a delegated plugin's error. */
function vouchHostRefusal<T>(run: () => T): T {
  const vouch = (error: unknown): unknown => error instanceof ActionError && !isPluginRaised(error) ? platformRefusal(error) : error;
  try {
    const result = run();
    return result instanceof Promise ? result.catch((error: unknown) => { throw vouch(error); }) as T : result;
  } catch (error) { throw vouch(error); }
}

function guardCallback<Args extends unknown[], R>(
  noteFailure: (error: unknown) => void,
  fn: (...args: Args) => R,
): (...args: Args) => R {
  return (...args) => {
    try {
      const result = fn(...args);
      if (result && (typeof result === "object" || typeof result === "function") && typeof (result as { readonly then?: unknown }).then === "function") {
        return Promise.resolve(result).catch((error: unknown) => { noteFailure(error); throw error; }) as R;
      }
      return result;
    } catch (error) {
      noteFailure(error);
      throw error;
    }
  };
}

/**
 * Wrap a non-routed plugin-supplied `PluginExecutionControl` so errors thrown by its own callbacks, property getters, or
 * abort reason are tracked and never vouched as Host refusals, while genuine Host refusals remain vouched.
 * Never call on a Host-issued routed control (`isRoutedControl(control)`), which must retain its exact WeakMap identity.
 */
function guardPluginControl(
  control: PluginExecutionControl,
  noteFailure: (error: unknown) => void,
  signals: AbortSignal[],
): PluginExecutionControl {
  const wrap = <Args extends unknown[], R>(fn: (...args: Args) => R): ((...args: Args) => R) => guardCallback(noteFailure, fn);
  // Bridge plugin-supplied signals onto a fresh native AbortSignal so fake signal objects or monkey-patched
  // `throwIfAborted`/`reason` own properties cannot throw forged ActionErrors inside Host code.
  const bridgeSignal = (raw: AbortSignal): AbortSignal => {
    const safe = AbortSignal.any([raw]);
    signals.push(safe);
    return safe;
  };
  /** An authority the plugin's control handed over, and any it reaches from it. */
  const guardRetained = (retained: RetainedActionAuthority): RetainedActionAuthority => {
    if (typeof retained !== "function") return retained;
    const { assertCurrent, signal: retainedSignal, dispose, forTargets } = retained;
    const guardedRetainedSignal = retainedSignal !== undefined ? bridgeSignal(retainedSignal) : undefined;
    return Object.assign(wrap(() => retained()), {
      assertCurrent: typeof assertCurrent === "function" ? wrap(() => assertCurrent.call(retained)) : assertCurrent,
      ...(guardedRetainedSignal !== undefined ? { signal: guardedRetainedSignal } : {}),
      ...(typeof dispose === "function" ? { dispose: wrap(() => dispose.call(retained)) } : dispose !== undefined ? { dispose } : {}),
      ...(typeof forTargets === "function" ? { forTargets: wrap((...asked: Parameters<NonNullable<RetainedActionAuthority["forTargets"]>>) => guardRetained(forTargets.call(retained, ...asked))) } : {}),
    });
  };
  try {
    const {
      signal, beforeEffect, locale, assert_authority_current,
      retainBackgroundAuthority, query_only, assert_memory_sources_current,
      project_id, project_title, work,
    } = control;
    const guardedSignal = signal !== undefined ? bridgeSignal(signal) : undefined;
    return {
      ...(guardedSignal !== undefined ? { signal: guardedSignal } : {}),
      ...(locale !== undefined ? { locale } : {}),
      ...(query_only !== undefined ? { query_only } : {}),
      ...(project_id !== undefined ? { project_id } : {}),
      ...(project_title !== undefined ? { project_title } : {}),
      ...(typeof work === "string" && work ? { work } : {}),
      beforeEffect: typeof beforeEffect === "function" ? wrap(() => beforeEffect.call(control)) : beforeEffect,
      ...(typeof assert_authority_current === "function"
        ? { assert_authority_current: wrap(() => assert_authority_current.call(control)) }
        : assert_authority_current !== undefined ? { assert_authority_current } : {}),
      ...(typeof assert_memory_sources_current === "function"
        ? { assert_memory_sources_current: wrap(sources => assert_memory_sources_current.call(control, sources)) }
        : assert_memory_sources_current !== undefined ? { assert_memory_sources_current } : {}),
      ...(typeof retainBackgroundAuthority === "function"
        ? {
          retainBackgroundAuthority: wrap(() => guardRetained(retainBackgroundAuthority.call(control))),
        }
        : retainBackgroundAuthority !== undefined ? { retainBackgroundAuthority } : {}),
    };
  } catch (error) {
    noteFailure(error);
    throw error;
  }
}

function guardPluginTransport(
  transport: ActionInvokeTransport | undefined,
  noteFailure: (error: unknown) => void,
): ActionInvokeTransport | undefined {
  if (!transport || typeof transport !== "object") return transport;
  try {
    const { on_progress } = transport;
    if (typeof on_progress !== "function") return transport;
    return { on_progress: guardCallback(noteFailure, event => on_progress.call(transport, event)) };
  } catch (error) {
    noteFailure(error);
    throw error;
  }
}

function vouchControlledInvoke<T>(
  control: PluginExecutionControl | undefined,
  transport: ActionInvokeTransport | undefined,
  run: (control: PluginExecutionControl | undefined, transport: ActionInvokeTransport | undefined) => T,
): T {
  const callbackFailures = new WeakSet<object>();
  const signals: AbortSignal[] = [];
  const noteFailure = (error: unknown) => { if (error && typeof error === "object") callbackFailures.add(error); };
  const fromPluginControl = (error: unknown): boolean =>
    Boolean(error && typeof error === "object" && callbackFailures.has(error))
    || signals.some(signal => {
      try { return Boolean(signal.aborted && error === signal.reason); }
      catch { return true; }
    });
  const vouch = (error: unknown): unknown =>
    error instanceof ActionError && !isPluginRaised(error) && !fromPluginControl(error) ? platformRefusal(error) : error;
  try {
    const guardedControl = control !== undefined && control !== null && typeof control === "object" && !isRoutedControl(control)
      ? guardPluginControl(control, noteFailure, signals)
      : control;
    const guardedTransport = guardPluginTransport(transport, noteFailure);
    const result = run(guardedControl, guardedTransport);
    return result instanceof Promise ? result.catch((error: unknown) => { throw vouch(error); }) as T : result;
  } catch (error) {
    throw vouch(error);
  }
}

function vouchActionDirectory(directory: PluginActionDirectory): PluginActionDirectory {
  return Object.freeze<PluginActionDirectory>({
    discover: (of, display) => vouchHostRefusal(() => directory.discover(of, display)),
    discoverOne: reference => vouchHostRefusal(() => directory.discoverOne(reference)),
    check: (reference, input) => vouchHostRefusal(() => directory.check(reference, input)),
    invoke: (reference, input, control) => vouchControlledInvoke(control, undefined, guarded => directory.invoke(reference, input, guarded)),
  });
}

function vouchActionClient(actions: PluginActionClient): PluginActionClient {
  // Never replace Host-issued `routedControls` (WeakMap identity); isolate non-routed plugin controls so plugin callback/abort errors stay unvouched while Host refusals remain vouched.
  return Object.freeze<PluginActionClient>({
    availability: actions.availability,
    discover: () => vouchHostRefusal(() => actions.discover()),
    discoverOne: reference => vouchHostRefusal(() => actions.discoverOne(reference)),
    invokeQuery: (reference, input) => vouchHostRefusal(() => actions.invokeQuery(reference, input)),
    invoke: (definition, input, control, transport) => vouchControlledInvoke(control, transport, (guardedControl, guardedTransport) =>
      actions.invoke(definition, input, guardedControl, guardedTransport)),
    ...(actions.directory ? { directory: vouchActionDirectory(actions.directory) } : {}),
    ...(actions.dependencies ? { dependencies: vouchActionDirectory(actions.dependencies) } : {}),
  });
}

function vouchAgentClient(agents: PluginAgentClient): PluginAgentClient {
  return Object.freeze<PluginAgentClient>({ ...platformClient(agents), start: (input, control) => vouchControlledInvoke(control, undefined, guarded => agents.start(input, guarded)) });
}

function vouchContextLedger(ledger: PluginContextLedgerClient): PluginContextLedgerClient {
  // Vouch Host refusals from `get`/`list`/`history`/`join` and `writer.*`, while never vouching raw errors thrown by the plugin's `write` callback.
  return Object.freeze<PluginContextLedgerClient>({
    get: key => vouchHostRefusal(() => ledger.get(key)),
    list: query => vouchHostRefusal(() => ledger.list(query)),
    history: key => vouchHostRefusal(() => ledger.history(key)),
    join: (transaction, write) => {
      let callbackFailure: { error: unknown } | undefined;
      try {
        return ledger.join(transaction, writer => {
          const vouchedWriter = platformClient(writer);
          try {
            return write(vouchedWriter);
          } catch (error) {
            callbackFailure = { error };
            throw error;
          }
        });
      } catch (error) {
        if (callbackFailure && error === callbackFailure.error) throw error;
        throw error instanceof ActionError && !isPluginRaised(error) ? platformRefusal(error) : error;
      }
    },
  });
}

/** An opened file answers the Host's refusals while it is streamed too, long after `open` returned. */
function vouchedOpen(files: PluginOwnerFilesReader): PluginOwnerFilesReader["open"] {
  return relative => {
    const blob = vouchHostRefusal(() => files.open(relative));
    return blob && Object.freeze<BlobSource>({
      info: blob.info,
      async *stream() {
        const parts = blob.stream()[Symbol.asyncIterator]();
        try {
          for (;;) {
            const part = await vouchHostRefusal(() => parts.next());
            if (part.done) return;
            yield part.value;
          }
        } finally { await parts.return?.(); }
      },
    });
  };
}

function vouchOwnerFiles(ownerFiles: PluginOwnerFilesClient): PluginOwnerFilesClient {
  // Vouch Host refusals from `rootPath`/`stat`/`read`/`list`/`write` and `writer.*`, while never vouching raw errors thrown by the plugin's `run` callback.
  return Object.freeze<PluginOwnerFilesClient>({
    rootPath: () => vouchHostRefusal(() => ownerFiles.rootPath()),
    stat: relative => vouchHostRefusal(() => ownerFiles.stat(relative)),
    read: relative => vouchHostRefusal(() => ownerFiles.read(relative)),
    open: vouchedOpen(ownerFiles),
    list: relative => vouchHostRefusal(() => ownerFiles.list(relative)),
    write: async run => {
      let callbackFailure: { error: unknown } | undefined;
      try {
        return await ownerFiles.write(async writer => {
          const vouchedWriter: PluginOwnerFilesWriter = Object.freeze({ ...platformClient(writer), open: vouchedOpen(writer) });
          try {
            return await run(vouchedWriter);
          } catch (error) {
            callbackFailure = { error };
            throw error;
          }
        });
      } catch (error) {
        if (callbackFailure && error === callbackFailure.error) throw error;
        throw error instanceof ActionError && !isPluginRaised(error) ? platformRefusal(error) : error;
      }
    },
  });
}

function vouchPredecessor(predecessor: PluginPredecessorClient): PluginPredecessorClient {
  return Object.freeze<PluginPredecessorClient>({
    plugin_uuid: predecessor.plugin_uuid,
    database: () => {
      const reader = vouchHostRefusal(() => predecessor.database());
      return reader ? platformClient(reader) : null;
    },
    files: predecessor.files ? Object.freeze({ ...platformClient(predecessor.files), open: vouchedOpen(predecessor.files) }) : null,
  });
}

function vouchSourcePull(sourcePull: PluginSourcePullClient): PluginSourcePullClient {
  // Keep `pull`, `vocabulary`, and `connector` unwrapped so third-party callbacks / source plugins are never vouched as Host refusals.
  return Object.freeze<PluginSourcePullClient>({
    ...sourcePull,
    ...(sourcePull.plan ? { plan: request => vouchHostRefusal(() => sourcePull.plan!(request)) } : {}),
    ...(sourcePull.evidence ? { evidence: platformClient(sourcePull.evidence) } : {}),
  });
}

/** The context the Plugin's `start` receives: its identity plus the services below. */
function hostedContext(options: PluginHostExecutorOptions, manifest: PluginManifest, context: PluginStartContext, parts: SessionParts): PluginStartContext {
  const { pluginCaller, artifactService, ui, assertActive, database } = parts;
  const actions = vouchActionClient(pluginHostActions(context, manifest, { ...options.actions, actor_id: options.actor_id, assertActive, pluginCaller,
    ...(options.partitionScope ? { startPeer: (pluginId: string) => outsidePluginAction(() => startPartitionPeer(options.home?.directory, options.partitionScope!.partition_id, pluginId)) } : {}),
    ...(options.dependencyCheck ? { dependencyCheck: options.dependencyCheck } : {}) }));
  const home = options.home?.directory, projectId = options.project_id;
  const unattended = home && projectId ? pluginUnattendedFor(manifest, context, { home, client: options.actions.client, project_id: projectId, permissions: () => activePermissionService(home), assertActive,
    workspace: () => projectWorkspaceContext(pluginCatalogFor(home), home, projectId),
    ...(options.partitionScope ? { declared: reference => declaredHere(home, options.partitionScope!.partition_id, reference), openForReading: (granted: Parameters<typeof openForReading>[2], offered: Parameters<typeof openForReading>[3]) => openForReading(home, options.partitionScope!.partition_id, granted, offered) } : {}),
    ...(options.partitionScope ? { startPeer: (pluginId: string) => outsidePluginAction(() => startPartitionPeer(home, options.partitionScope!.partition_id, pluginId)) } : {}) }) : undefined;
  const wiring = options.wiring;
  const artifacts = platformClient(artifactService.client);
  const notifications = pluginNotificationsFor(manifest, context, options.home?.directory, options.project_id, assertActive, () => options.record?.(context.install_id) ?? null, options.installations);
  const installations = pluginInstallationsFor(context, options.project_id, options.installations, assertActive);
  return Object.freeze({ ...context,
    ...(options.home?.startedAt ? { host_started_at: options.home.startedAt } : {}),
    project_id: options.project_id,
    actor_id: options.actor_id,
    sync: syncActivation(options.home?.directory, manifest, context, assertActive),
    copy: copyActivation(options.home?.directory, manifest, context, assertActive),
    ...(wiring === undefined ? {} : { input_group: wiring.selectedGroup(manifest.plugin_uuid) }),
    services: Object.freeze({
      ...(actions ? { actions } : {}),
      ...(manifest.agent ? { savedHistory: platformClient({
        view(json: string) { assertActive(); return savedAgentHistoryView(json); },
        validate(json:string) { assertActive(); return {sessionId:readSavedAgentHistory(json).sessionId}; },
        async read(runtimeId:string,id:string) {
          const check=()=>{assertActive();context.requireGrant("storage:private");};check();
          if(runtimeId!==PROLOGUE_RUNTIME_ID)throw new ActionError("actions.unavailable","Runtime does not support portable history", { text_key: "common.error.unavailable" });
          if(!options.home?.directory)throw new ActionError("actions.unavailable","Session history has no Home", { text_key: "common.error.unavailable" });
          const result=await savedHistoryFor(options.home.directory).read(id,{project_id:options.project_id,plugin_id:manifest.plugin_uuid,actor_id:options.actor_id},check);
          check();return result;
        }
      }) } : {}),

      ...(notifications ? { notifications: platformClient(notifications) } : {}),
      ...(installations ? { installations: platformClient(installations) } : {}),
      ...projectServices(options, manifest, context, database, parts.contextLedger, assertActive),
      ...judgmentServices(options, manifest, context, assertActive),
      storage: platformClient(options.privateStorageFor(context, manifest)),
      artifacts,
      ...((manifest.process_items?.produces ?? []).length > 0 ? { processItems: platformClient(artifactService.process) } : {}),
      ...(parts.fixedVersions === undefined ? {} : { fixedVersions: platformClient(parts.fixedVersions) }),
      ui: platformClient(ui.client),
      interaction: pluginInteraction,
      retrieval: pluginRetrieval(assertActive),
      ...(parts.sync === undefined ? {} : { sync: platformClient(parts.sync) }),
      // `database` keeps object identity for `databaseWrites`/`joinPluginTransaction` WeakMaps and executes plugin `transaction` callbacks.
      ...(database === undefined ? {} : { database }),
      ...(parts.ownerFiles === undefined ? {} : { ownerFiles: vouchOwnerFiles(parts.ownerFiles) }),
      ...(parts.predecessor === undefined ? {} : { predecessor: vouchPredecessor(parts.predecessor) }),
      ...(parts.agents === undefined ? {} : { agents: vouchAgentClient(parts.agents) }),
      // `model` vouches its own Host refusals in `plugin-model-service.ts` while leaving plugin `onText` callbacks unvouched.
      ...(parts.model === undefined ? {} : { model: parts.model }),
      ...(parts.imageGeneration === undefined ? {} : { imageGeneration: platformClient(parts.imageGeneration) }),
      ...(parts.localTools === undefined ? {} : { localTools: platformClient(parts.localTools) }),
      ...(parts.materials === undefined ? {} : { materials: platformClient(parts.materials) }),
      ...(parts.connections === undefined ? {} : { connections: platformClient(parts.connections) }),
      ...(parts.sourcePull === undefined ? {} : { sourcePull: vouchSourcePull(parts.sourcePull) }),
      ...(parts.evidence === undefined ? {} : { evidence: platformClient(parts.evidence) }),
      ...(parts.background === undefined ? {} : { background: platformClient(parts.background) }),
      ...(unattended === undefined ? {} : { unattended: platformClient(unattended) }),
      ...(parts.directory === undefined ? {} : { directory: platformClient(parts.directory) }),
      ...(parts.terminal === undefined ? {} : { terminal: platformClient(parts.terminal) }),
      ...(parts.vcs === undefined ? {} : { vcs: platformClient(parts.vcs) }),
      ...(parts.projects === undefined ? {} : { projects: platformClient(parts.projects) }),
      // `reviews` vouches its own Host refusals in `plugin-reviews-service.ts` while leaving plugin `check`/`execute` callbacks unvouched.
      ...(parts.reviews === undefined ? {} : { reviews: parts.reviews }),
      ...partitionServices(options, manifest, context, parts.assertActive, parts.settingsLifetime),
      ...coordinationServices(options, manifest, context, parts),
    }) });
}

/**
 * Image generation for a plugin in a project (user decision 2026-11-28, batch 109): any plugin there may use the person's image connections,
 * which live in the Home and follow the person (§5.1). Every plugin alike binds under the namespace the Host derives from its UUID
 * (`pluginImageNamespace`, RAC-2631), and its code reaches only connections the person already pinned to the address it names (RAC-2632).
 * The grants are the installation's (install means grant), the identity and project the activation's; every model call still goes through agent-host.
 */
function projectImageGenerationFor(options: PluginHostExecutorOptions, definition: PluginDefinition, context: PluginStartContext, assertActive: () => void) {
  if (!options.home) return undefined;
  const declaration = definition.manifest.image_generation;
  const client = pluginImageGenerationFor(options.home, definition, context, declaration, assertActive);
  return client && declaration ? { client, declaration } : undefined;
}

/** The page's check of a permission, the Host's permission service's (batch 113 P3): a refusal is the page's authority gone (`actions.forbidden`), not a bad request. */
function pageGrant(context: PluginStartContext, permission: string): void {
  try { context.requireGrant(permission); } catch (error) {
    throw (error as { code?: unknown }).code === "plugin.grant_denied" ? platformRefusal(new ActionError("actions.forbidden", "Plugin installation changed or lost its grant", { text_key: "workbench.plugins.error.access-lost" })) : error;
  }
}

/** `services.personSettings` when the Manifest declares keys, and `services.due` for a per-partition instance (batch 108). */
function partitionServices(options: PluginHostExecutorOptions, manifest: PluginManifest, context: PluginStartContext, assertActive: () => void, lifetime: AbortSignal) {
  const personSettings = pluginPersonSettingsFor(options.home?.directory, manifest, context, assertActive, lifetime);
  const due = pluginDueFor(options.home?.directory, options.partitionScope, manifest, context, assertActive);
  return { ...(personSettings ? { personSettings: platformClient(personSettings) } : {}), ...(due ? { due: platformClient(due) } : {}) };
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
      ? { events: platformClient(options.events.clientFor({
        project_id: options.project_id,
        plugin_id: manifest.plugin_uuid,
        install_id: context.install_id,
      }, pluginCaller.assertActive)) }
      : {}),
    ...(declaresInputs && wiringInput !== undefined
      ? { inputs: platformClient(createPluginInputsClient(wiringInput)) }
      : {}),
    ...(declaresOutputs && wiringInput !== undefined
      ? { outputs: platformClient(createPluginOutputsClient(wiringInput, pluginCaller.assertActive)) }
      : {}),
  };
}

/** A version pinned inside one of this installation's actions is the caller's (an Agent, a workflow, an MCP client, the person). */
function fixedVersionAuthor(context: PluginStartContext): string | undefined {
  const scope = currentPluginInvocation();
  return inPluginInstance(scope, context) ? (scope!.caller.audit_actor_id ?? scope!.caller.actor_id) : undefined;
}
