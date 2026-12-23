import {bindSavedHistory} from './saved-history-host.js';
import { pluginStudioAgentPort, registerPluginStudioAgent } from "./plugin-studio-agent.js";
import { pluginStudioSandboxFor } from "./plugin-studio-sandbox.js";
import { projectOrNull } from "./catalog-lookup.js";
import { prologueModelConfiguration } from "@molis-ai/molis-work-service-agent-host";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { composeAgentHost, workspaceRefFor, type AgentHostComposition, type AgentHostCompositionOptions } from "./agent-host-composition.js";
import { QUESTION_CARD_TYPES, hostReferenceKinds } from "./agent-question-surfaces.js";
import { referenceKindsPort } from "./agent-reference-kinds.js";
import { createAgentConnectorPorts } from "./agent-connector-ports.js";
import { openConfiguredModels } from "./configured-models.js";
import { MANAGED_CREDENTIAL_REF, MANAGED_PROVIDER_ID, isManagedModelId, managedAccountLease, managedModelRecord, managedModelRetryControl, managedPreferences, managedRetryClient, recordManagedRuntimeResponse } from "./managed-models.js";
import { bindPrologueInference } from "./prologue-inference-host.js";
import { molisWorkHostProjectReference, type MolisWorkLocalHost } from "./project-host.js";
import type { ModelProviderStore } from "./model-provider-store.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { homePrompts } from "./agent-definitions/instructions.js";
import { recordMemoryUsage, registerMemoryHost } from "./memory/memory-host.js";
import { registerAgentSessionsProjectDeletion } from "./agent-sessions-project-deletion.js";
import { memoryRuntime } from "./memory/memory-runtime.js";
import { browserSurfacesFor } from "./browser/browser-surfaces.js";
import { computerSurfacesFor } from "./computer/computer-surfaces.js";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { hostBoardPermission } from "./board-permission.js";
import { preflightMemoryHome, prepareMemoryHome } from "./memory/memory-initialization.js";
import { resolveConfiguredHome } from "./product-home.js";

const owners = new WeakMap<MolisWorkLocalHost, { withCatalog?: LocalWebCatalogRunner; home: string; release?: () => void }>();
type WorkspacePorts = Pick<AgentHostCompositionOptions, "workspacesFor" | "directoriesFor" | "prepareDirectory"> & Partial<Pick<AgentHostCompositionOptions, "workspaceFor">>;

/** Bind once without opening runtime storage or resolving credentials. Web/MCP may supply their Catalog owner later. */
export function ensureSystemAgentService(localHost: MolisWorkLocalHost, homeDirectory: string, withCatalog?: LocalWebCatalogRunner, workspaces: WorkspacePorts = {}) {
  const storageHome = resolveConfiguredHome(homeDirectory);
  const owner = owners.get(localHost) ?? { home: storageHome, withCatalog };
  if (owner.home !== storageHome) throw new ActionError("actions.home_mismatch", "Agent 服务与 Host 必须属于同一个 Home");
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
      if (!owner.withCatalog) throw new Error("项目连接目录尚未装配");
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
        observeRun: ({ owner, call_id }) => localHost.observation?.sink("agent").bind({ kind: "background", entry: "agent", actor_id: owner.actor_id,
          project_id: owner.project_id,
          install_id: owner.install_id, ...(call_id ? { call_id } : {}) }),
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
        modelIdleMinutes: () => localHost.assistantStore?.().preferences.modelIdleMinutes(LOCAL_PERSON_ACTOR_ID),
        // Managed agent-runtime model calls share managed-models.ts retry control and bounded response metadata capture
        // (the agent runtime does not call service.inference/completeTextResult).
        managedModelRetry: managedModelRetryControl(),
        observeManagedModelResponse: snapshot => recordManagedRuntimeResponse(storageHome, snapshot),
        modelConfiguration: selection => models(store => {
          if (!store) return null;
          const preferences = managedPreferences(store);
          const explicitManaged = selection?.provider_id === MANAGED_PROVIDER_ID;
          if (explicitManaged || preferences.active_track === "managed") {
            const modelId = explicitManaged && isManagedModelId(selection?.model_id) ? selection.model_id : preferences.model_id;
            const managed = managedModelRecord(storageHome, modelId);
            // Never silently fall back to BYOK when the managed track is selected or explicitly requested.
            return managed ? prologueModelConfiguration({ provider: managed.provider, model: managed.model, api_key: "" }, { managedResponseMetadata: true }) : null;
          }
          return prologueModelConfiguration(store.resolveConfiguration(selection));
        }),
        // Work delegations and board access both ask the Host's one unified permission service (batch 113 P3b / P1-05).
        permissions: (() => {
          const service = localHost.permissions?.service;
          if (!service) throw new ActionError("actions.unavailable", "权限服务尚未装配，无法启动 Agent 服务");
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
      executes: () => owner.withCatalog !== undefined, projectReference,
      projects: async () => owner.withCatalog ? owner.withCatalog({ homeDirectory: storageHome }, catalog => catalog.listPartitions().map(project => project.project_id)) : [],
      projectExists: async projectId => owner.withCatalog ? owner.withCatalog({ homeDirectory: storageHome }, catalog => catalog.listPartitions().some(project => project.project_id === projectId)) : null,
      projectTitle: async projectId => owner.withCatalog ? owner.withCatalog({ homeDirectory: storageHome }, catalog => projectOrNull(catalog, projectId)?.display_name ?? null) : null });
    // A deleted project's conversations go from the runtime with what they stored (the 512 MiB pool keeps nothing of a gone project).
    let disposed = false;
    const unregisterSessions = registerAgentSessionsProjectDeletion({ homeDirectory: storageHome, agentHost: service.agentHost,
      ready: () => service.ready, started: () => service.started, executes: () => owner.withCatalog !== undefined,
      alive: () => !disposed && localHost.lifecycle() === "running" });
    // The Studio's builder runs on this same Agent Host (spec §5.5 pillar one); its actions find it here while this service runs.
    const unregisterStudio = registerPluginStudioAgent(localHost, pluginStudioAgentPort({ homeDirectory: storageHome, agentHost: service.agentHost,
      ready: () => service.ready, homeActionClient: () => localHost.homeActionClient(), lifecycle: () => localHost.lifecycle() }));
    // The Studio's sandbox belongs to the process that runs the Home: taking it here removes what an earlier run left (spec §5.5 pillar three).
    pluginStudioSandboxFor(storageHome);
    const unbind = bindPrologueInference(storageHome, managedRetryClient(service.inference, { lease: () => managedAccountLease(storageHome) }));
    const unbindHistory = bindSavedHistory(storageHome, service.savedHistory);
    owner.release = () => { unbind(); unbindHistory(); };
    owners.set(localHost, owner);
    const dispose = service.dispose.bind(service);
    let closing: Promise<void> | undefined;
    service.dispose = () => closing ??= (async () => {
      disposed = true;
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
