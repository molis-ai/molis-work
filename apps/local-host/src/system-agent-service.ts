import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { hasStorageBusinessFiles } from "@molis-ai/molis-work-storage";
import { prologueModelConfiguration, type AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { createAgentConnectorPorts } from "@molis-ai/molis-work-service-connectors";
import {
  MANAGED_CREDENTIAL_REF, managedAccountLease, managedModelRetryControl, recordManagedRuntimeResponse, savedModelIdleMinutes, configuredRunModel,
  openConfiguredModels, type ModelProviderStore, bindPrologueInference,
} from "@molis-ai/molis-work-service-models";
import { homePrompts } from "./agent-definitions/instructions.js";
import { flushPendingOfferedSkills, withSkillToolAttempt } from "./agent-definitions/skill-catalog-host.js";
import { composeAgentHost, workspaceRefFor, type AgentHostComposition, type AgentHostCompositionOptions } from "./agent-host-composition.js";
import { QUESTION_CARD_TYPES, hostReferenceKinds, referenceKindsPort } from "./agent-question-surfaces.js";
import { hostBoardPermission } from "./board-permission.js";
import { browserSurfacesFor } from "./browser/browser-http.js";
import { projectOrNull } from "./catalog-lookup.js";
import { computerSurfacesFor } from "./computer/computer-http.js";
import { hostErrors } from "@molis-ai/molis-work-host-base";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { assistantMemorySourcePort } from "./assistant/assistant-memory-bridge.js";
import { memoryRuntime, recordMemoryUsage, registerMemoryHost } from "./memory/memory-host.js";
import { preflightMemoryHome, prepareMemoryHome } from "./memory/memory-plugin-scene.js";
import { agentContinuationStarts } from "./agent-continuation-starts.js";
import { recoverPluginSubagents } from "./plugin-subagent-recovery.js";
import { pluginStudioQaBrowserFor } from "./plugin-studio/qa-browser.js";
import { PluginStudioRounds, registerPluginStudioRounds } from "./plugin-studio/rounds.js";
import { pluginStudioSandboxFor } from "./plugin-studio/sandbox.js";
import { resolveConfiguredHome } from "./product-home.js";
import { ProjectDeletedDeferred, projectDeletedRegistrar } from "./project-deleted-hooks.js";
import { AGENT_SESSIONS_OWNER, agentSessionsOwnerWithoutService } from "./project-deletion-service.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { bindSavedHistory } from "./configured-text-port.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

/**
 * A deleted project's AI conversations go from the Agent runtime with what they stored (command receipts, large outputs,
 * reviews), which would otherwise stay on the disk for good. Only the process that runs the runtime
 * clears them (as memory, `memory-project-deletion.ts`); any other leaves the step pending for it.
 */
export function registerAgentSessionsProjectDeletion(ports: {
  homeDirectory: string; agentHost: Pick<AgentHost, "adapter">;
  alive(): boolean; executes(): boolean; ready(): Promise<void>; started?(): Promise<void>;
}): () => void {
  let runtimeHere = false;
  void ports.started?.().then(() => { runtimeHere = true; }).catch(() => undefined);
  const executes = () => ports.executes() || runtimeHere;
  const runtimeExists = () => hasStorageBusinessFiles(agentRuntimeDirectory(ports.homeDirectory));
  const elsewhere = agentSessionsOwnerWithoutService(ports.homeDirectory);
  const whileRuntimeIsOurs = async <T>(work: () => Promise<T>): Promise<T> => {
    try { return await work(); }
    catch (error) {
      if ((error as { code?: unknown }).code === "agent.storage_busy") throw new ProjectDeletedDeferred("Another process holds the agent sessions store and will resume cleanup");
      throw error;
    }
  };
  // The runtime is here and holds conversations: without its lifecycle nothing can clear them, and the step must not pass.
  const lifecycle = async () => {
    await ports.ready();
    const found = ports.agentHost.adapter("prologue").sessionLifecycle;
    if (!found) throw hostErrors.project_conversations_unremovable("Agent runtime cannot delete project sessions", { key: "common.error.project-conversations-unremovable" });
    return found;
  };
  return projectDeletedRegistrar(ports.homeDirectory).register({ ...AGENT_SESSIONS_OWNER, alive: ports.alive,
    check: async () => {
      if (!executes()) return elsewhere.check?.();
      if (runtimeExists()) await whileRuntimeIsOurs(lifecycle);
    },
    clear: async projectId => {
      if (!executes()) return elsewhere.clear(projectId);
      if (!runtimeExists()) return;
      await whileRuntimeIsOurs(async () => (await lifecycle()).removeProject(projectId));
    } });
}

const owners = new WeakMap<object, { withCatalog?: LocalWebCatalogRunner; home: string; release?: () => void }>();
type WorkspacePorts = Pick<AgentHostCompositionOptions, "workspacesFor" | "directoriesFor" | "prepareDirectory"> & Partial<Pick<AgentHostCompositionOptions, "workspaceFor">>;

/** Bind once without opening runtime storage or resolving credentials. Web/MCP may supply their Catalog owner later. */
export function ensureSystemAgentService(localHost: MolisWorkLocalHost, homeDirectory: string, withCatalog?: LocalWebCatalogRunner, workspaces: WorkspacePorts = {}) {
  const storageHome = resolveConfiguredHome(homeDirectory);
  const owner = owners.get(localHost) ?? { home: storageHome, withCatalog };
  if (owner.home !== storageHome) throw new ActionError("actions.home_mismatch", "Agent service belongs to another Home", { text_key: "common.error.forbidden" });
  if (withCatalog) owner.withCatalog = withCatalog;
  const models = async <T>(operation: (store: ModelProviderStore | undefined) => T | Promise<T>): Promise<T> => {
    if (owner.withCatalog) return owner.withCatalog({ homeDirectory: storageHome }, catalog => operation(catalog.models));
    const opened = openConfiguredModels(storageHome);
    try { return await operation(opened?.store); } finally { opened?.storage.close(); }
  };
  return localHost.ensureAgentService(storageHome, storageOwner => {
    prepareMemoryHome(storageHome, storageOwner);
    const connectors = createAgentConnectorPorts(storageHome);
    const projectReference = async (projectId: string) => {
      if (!owner.withCatalog) throw new Error("Project connection catalog not configured");
      return owner.withCatalog({ homeDirectory: storageHome }, catalog => {
        const project = catalog.getProject(projectId);
        return molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
      });
    };
    const service: AgentHostComposition = composeAgentHost({
      localHost, homeDirectory: storageHome,
      projectReference,
      prompts: homePrompts(storageHome),
      workspacesFor: projectId => owner.withCatalog
        ? owner.withCatalog({ homeDirectory: storageHome }, catalog => catalog.listWorkspaceDirectory(projectId))
        : workspaces.workspacesFor?.(projectId) ?? Promise.resolve(workspaces.workspaceFor?.(projectId)).then(row => row ? [row] : []),
      workspaceFor: projectId => owner.withCatalog
        ? owner.withCatalog({ homeDirectory: storageHome }, catalog => workspaceRefFor(catalog, projectId))
        : workspaces.workspaceFor?.(projectId) ?? null,
      directoriesFor: projectId => owner.withCatalog
        ? owner.withCatalog({ homeDirectory: storageHome }, catalog => catalog.projectDirectories(projectId))
        : workspaces.directoriesFor?.(projectId),
      // A default location is made the first time a round, a session or a stdio MCP server starts there (§3 「碰磁盘的调用方」).
      prepareDirectory: (projectId, workspaceId, mode) => owner.withCatalog
        ? owner.withCatalog({ homeDirectory: storageHome }, catalog => catalog.prepareWorkspaceDirectory(projectId, workspaceId, mode))
        : workspaces.prepareDirectory?.(projectId, workspaceId, mode) ?? { exists: true },
      prologue: {
        storageRoot: agentRuntimeDirectory(storageHome),
        memory: memoryRuntime(localHost, storageHome, () => service.agentHost.adapter("prologue"), async projectId => owner.withCatalog
          ? owner.withCatalog({ homeDirectory: storageHome }, catalog => projectOrNull(catalog, projectId)?.database_path) : undefined),
        memoryUsage: receipt => recordMemoryUsage(localHost, receipt),
        // Each round's work records, bound to its session's owner and the call that started it (observation-collection contract-design §4).
        // Every session is owned by a partition; the Assistant's personal work by the personal space.
        observeRun: ({ owner, call_id }) => {
          const recorder = localHost.observation?.sink("agent").bind({ kind: "background", entry: "agent", actor_id: owner.actor_id,
            project_id: owner.project_id,
            install_id: owner.install_id, ...(call_id ? { call_id } : {}) });
          if (!recorder || !call_id) return recorder;
          let flushed = false;
          return {
            record(fact) {
              recorder.record(fact);
              if (!flushed && fact.fact === "agent.run" && fact.stage === "started" && fact.work?.run_id) {
                flushed = true;
                flushPendingOfferedSkills(storageHome, call_id, fact.work.run_id, recorder, fact.subjects);
              }
            },
          };
        },
        // What a round's tool attempt calls is recorded under that attempt (63-1).
        toolAttempt: withSkillToolAttempt,
        storageOwner,
        // The question types every surface that shows a run's questions can draw (specs/ai-interaction-experience D8).
        questionTypes: QUESTION_CARD_TYPES,
        // The kinds a reference question may ask for, so the model names one the person can find (T2, AC-28-1).
        referenceKinds: hostReferenceKinds(),
        // Each round's own: the kinds of the plugins installed and shown in its project, external ones too (BL-152).
        referenceKindsFor: referenceKindsPort(localHost, storageHome),
        // A picked object goes on only while its owner still hands it to the local person, read through search, under its label now (S-26).
        readReferences: async (sessionOwner, picked, kinds) => sessionOwner.actor_id === LOCAL_PERSON_ACTOR_ID && localHost.search
          ? localHost.search.readReferences(sessionOwner.project_id, picked, kinds) : picked.map(() => null),
        // The side panel's browser and the desktop desk, when the server that owns them registered them for this Host
        // (specs/archive/side-panel P5, specs/computer-use).
        surfaces: {
          driverFor: owner => browserSurfacesFor(localHost)?.driverFor(owner) ?? null,
          siteDecisions: () => browserSurfacesFor(localHost)?.siteDecisions() ?? [],
          desktop: () => computerSurfacesFor(localHost)?.desktop() ?? null,
        },
        resolveMcpConnection: connectors.resolveMcpConnection, saveMcpConnection: connectors.saveMcpConnection,
        subscribeMcpConnections: connectors.subscribeMcpConnections,
        modelIdleMinutes: () => savedModelIdleMinutes(storageHome),
        // The person's execution reminder switches, for every Agent's rounds (62-4B-1f).
        executionReminders: () => localHost.assistantStore?.().preferences.executionReminders(LOCAL_PERSON_ACTOR_ID),
        // Managed agent-runtime model calls share managed-models.ts retry control and bounded response metadata capture
        // (the agent runtime does not call service.inference/completeTextResult).
        managedModelRetry: managedModelRetryControl(),
        observeManagedModelResponse: snapshot => recordManagedRuntimeResponse(storageHome, snapshot),
        modelConfiguration: selection => models(store => {
          const chosen = store ? configuredRunModel(storageHome, store, selection) : null;
          return prologueModelConfiguration(chosen, chosen?.managed ? { managedResponseMetadata: true } : {});
        }),
        // Work delegations and board access both ask the Host's one unified permission service (batch 113 P3b / P1-05).
        permissions: (() => {
          const service = localHost.permissions?.service;
          if (!service) throw new ActionError("actions.unavailable", "Permission service required to start Agent service", { text_key: "common.error.unavailable" });
          return service;
        })(),
        boardPermission: hostBoardPermission(localHost.permissions?.service),
        resolveCredential: async (ref, channel, control) => {
          if (channel === "mcp") return connectors.resolveMcpCredential(ref, control);
          if (ref === MANAGED_CREDENTIAL_REF) {
            const lease = managedAccountLease(storageHome);
            if (!lease) return null;
            try {
              lease.assertCurrent();
              return await lease.accessToken();
            } catch {
              return null;
            }
          }
          return models(store => {
            const provider = store?.list().find(entry => entry.credential_ref === ref);
            return provider ? store?.resolveConfiguration({ provider_id: provider.provider_id })?.api_key ?? null : null;
          });
        },
      },
    });
    // Memory lives in this runtime: the platform memory is registered with it (specs/archive/memory-system §5.2).
    // The Web server and the embedded MCP pass the catalog owner: they have taken this service as their own and run the Home's
    // runtime. The lazy binding every Host with a Home gets in its constructor, all a forwarding stdio MCP has, does not.
    const memory = registerMemoryHost({ localHost, homeDirectory: storageHome, storageOwner, agentHost: service.agentHost, ready: () => service.ready, started: () => service.started,
      executes: () => owner.withCatalog !== undefined, projectReference, assistantSources: assistantMemorySourcePort(storageHome),
      projects: async () => owner.withCatalog ? owner.withCatalog({ homeDirectory: storageHome }, catalog => catalog.listPartitions().map(project => project.project_id)) : [],
      projectExists: async projectId => owner.withCatalog ? owner.withCatalog({ homeDirectory: storageHome }, catalog => catalog.listPartitions().some(project => project.project_id === projectId)) : null,
      projectTitle: async projectId => owner.withCatalog ? owner.withCatalog({ homeDirectory: storageHome }, catalog => projectOrNull(catalog, projectId)?.display_name ?? null) : null });
    // A deleted project's conversations go from the runtime with what they stored (the 512 MiB pool keeps nothing of a gone project).
    let disposed = false;
    const unregisterSessions = registerAgentSessionsProjectDeletion({ homeDirectory: storageHome, agentHost: service.agentHost,
      ready: () => service.ready, started: () => service.started, executes: () => owner.withCatalog !== undefined,
      alive: () => !disposed && localHost.lifecycle() === "running" });
    // What the person follows from other tools stands on this runtime's boards; it is looked at again once the runtime runs.
    void service.started.then(() => { if (!disposed) return localHost.sessions?.service.follows.connect(); }).catch(() => undefined);
    // The Studio's builder runs on this same Agent Host (spec §5.5 pillar one); its actions find it here while this service runs.
    // The Studio's sandbox belongs to the process that runs the Home: taking it here removes what an earlier run left (spec §5.5 pillar three).
    const studioSandbox = pluginStudioSandboxFor(storageHome), handedOut = () => localHost.assistantStore!();
    const unregisterStudio = registerPluginStudioRounds(localHost, new PluginStudioRounds({ homeDirectory: storageHome, agentHost: service.agentHost,
      ready: () => service.ready, homeActionClient: () => localHost.homeActionClient(), lifecycle: () => localHost.lifecycle(), continuations: agentContinuationStarts(service.agentHost),
      hands: { slots: () => handedOut().dispatchSlots(LOCAL_PERSON_ACTOR_ID), limits: () => { const { materialsPerSend, followUps } = handedOut().preferences.budgets(LOCAL_PERSON_ACTOR_ID); return { materials: materialsPerSend, followUps }; } },
      recoverHelpers: (caller, authorize) => recoverPluginSubagents(caller, service.agentHost, Promise.resolve(), localHost.assistantStore!, authorize),
      memberOver: async sandbox => { await pluginStudioQaBrowserFor(storageHome).clear(sandbox); await studioSandbox.reset(sandbox); } }));
    const unbind = bindPrologueInference(storageHome, service.inference);
    const unbindHistory = bindSavedHistory(storageHome, service.savedHistory);
    owner.release = () => { unbind(); unbindHistory(); };
    owners.set(localHost, owner);
    const dispose = service.dispose.bind(service);
    let closing: Promise<void> | undefined;
    service.dispose = () => closing ??= (async () => {
      disposed = true;
      localHost.sessions?.service.follows.disconnect();
      unregisterStudio();
      unregisterSessions();
      memory.stopBusiness();
      owner.release?.();
      await dispose();
      memory.close();
      owners.delete(localHost);
    })().catch(error => { closing = undefined; throw error; });
    return service;
  }, preflightMemoryHome);
}

/** Withdraw inference immediately; the Home's storage owner stays held until actual teardown finishes. */
export function releaseSystemAgentService(localHost: MolisWorkLocalHost): void {
  owners.get(localHost)?.release?.();
}
