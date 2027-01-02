import { hostErrors } from "@molis-ai/molis-work-host-base";
import { DraftReferences } from "./contextual/contextual-service.js";
import { assertPassiveProjectAvailable } from "./directory-access.js";
import { homeActionProvider } from "./home-actions.js";
import { surfaceActionProvider } from "./surface-actions.js";
import type { SurfaceHomeCatalogReader } from "./surface-home-directory.js";
import { precompileActionSchemas, runningHandlerWork } from "@molis-ai/molis-work-kernel";
import { currentPluginInvocation, workBehind } from "@molis-ai/molis-work-plugin-runtime";
import { openProjectWorkspaceProvider, type ProjectCatalogOwner } from "./project-workspace-actions.js";
import { artifactActionProvider } from "./artifact-actions.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import type { MolisWorkLocalHostOptions, MolisWorkProjectRuntime } from "./project-host-options.js";
import { charactersActionProvider } from "./characters-host.js";
import { projectGuidanceActionProvider, projectRuntimeSettingProvider } from "./project-guidance-actions.js";
import { SystemFunctionsActions } from "./judgment-rules-actions.js";
import { releaseInstalledPlugins } from "./installed-plugin-host.js";
import { randomUUID } from "node:crypto";
import { LocalSqliteJournal, type StorageOwner } from "@molis-ai/molis-work-storage";
import type { LocalHost, LocalHostOptions } from "./local-host.js";
import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ARTIFACTS_PROVIDER_ID } from "@molis-ai/molis-work-module-artifacts";
import { partitionObjectsChanged } from "./partition-platform-services.js";
import { openProjectVersionStores } from "./project-version-stores.js";
import { LocalProjectDatabase } from "./project-database-schema.js";
import { type WorkspacePathCheck } from "./project-capabilities.js";
import { type HostPermissions } from "./permission-host.js";
import { releaseProjectPlugins, startPartitionPluginInstance } from "./project-plugins.js";
import { projectMaterialsProvider } from "./system-materials-actions.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { type ActionProviderRegistration, type ActionRegistryPort } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostActionClient } from "./local-host-project-line.js";
import type { AgentHostComposition } from "./agent-host-composition.js";
import { partitionPluginHostFor } from "./partition-plugin-host.js";
import { inPluginChangeRound } from "./partition-plugin-scope.js";
import { type PlacementHost } from "./placement-actions.js";
import type { ShelfPart } from "./shelf-part.js";

/** The part of the Host a project's opening reads: the services that index, observe and place what it holds, and the clients it acts through. */
export interface ProjectRuntimeHost {
  readonly observation?: { projectOpened(projectId: string): Promise<void> | void };
  readonly search?: { changed(providerId: string, projectId: string): void };
  readonly placement?: PlacementHost;
  readonly shelf?: Pick<ShelfPart, "records">;
  readonly permissions?: HostPermissions;
  actionClient(reference: LocalHostProjectReference): HostActionClient;
  projectPluginReach(projectId: string): Promise<(pluginId: string) => boolean | undefined>;
}

/** What opening and closing a project's runtime is made of; the Host passes its own parts, read when a project opens. */
export interface ProjectRuntimeParts {
  readonly options: MolisWorkLocalHostOptions;
  readonly homeStorage: { home: string; owner: StorageOwner } | undefined;
  readonly readCatalog: SurfaceHomeCatalogReader;
  readonly catalogOwner: ProjectCatalogOwner;
  readonly host: () => LocalHost<MolisWorkProjectRuntime>;
  readonly local: ProjectRuntimeHost;
  readonly webCatalog: () => { access: { withCatalog: LocalWebCatalogRunner } } | undefined;
  readonly agents: () => { service: AgentHostComposition } | undefined;
  readonly systemFunctions: () => SystemFunctionsActions | undefined;
  readonly draftReferences: DraftReferences;
  readonly checkWorkspacePath: WorkspacePathCheck;
}

/**
 * Opens a project's runtime: its library and version stores, then every provider the Host registers for it (surfaces, settings, workspace,
 * artifacts, materials, guidance, Characters, the Home's own actions), in the order they were built; closes it again, every step attempted.
 */
export function projectRuntimeFactory(parts: ProjectRuntimeParts): LocalHostOptions<MolisWorkProjectRuntime>["runtimeFactory"] {
  const { options, homeStorage, readCatalog, catalogOwner } = parts;
  return {
    open: async (reference) => {
      if (options.homeDirectory) assertPassiveProjectAvailable(options.homeDirectory, reference.project_id);
      const web = parts.webCatalog();
      if (web) await web.access.withCatalog({homeDirectory:options.homeDirectory}, catalog => { if (catalog.recycle.isRecycled(reference.project_id)) throw hostErrors.project_closing("Cannot open a recycled project", { key: "workbench.project.error.recycled" }); });
      options.onRuntimeOpen?.(reference); await parts.local.observation?.projectOpened(reference.project_id);
      const store = new LocalProjectDatabase(reference.storage_key, { homeStorage });
      const clock = options.clock ?? (() => new Date());
      const versions = openProjectVersionStores(store, clock, (projectId, change) => {
        parts.local.search?.changed(ARTIFACTS_PROVIDER_ID, projectId);
        if (!options.homeDirectory || !change) return;
        const { version_uuid, ...became } = change;
        partitionObjectsChanged(options.homeDirectory, projectId, ARTIFACTS_PROVIDER_ID, [{ kind: ARTIFACT_SUBJECT_KIND, id: version_uuid }],
          workBehind(runningHandlerWork() ?? currentPluginInvocation()?.caller), became);
      }, options.homeDirectory);
      const runtime: MolisWorkProjectRuntime = { store, ...versions, project_id: reference.project_id };
      try {
        // The per-partition plugins' installation records are the Home install table's, for every reader of this partition (batch 107).
        if (options.homeDirectory) partitionPluginHostFor(options.homeDirectory, startPartitionPluginInstance).noteStore(store, reference.project_id);
        const providers: ActionProviderRegistration[] = [], add = (provider: ActionProviderRegistration) => { providers.push(provider); };
        add(surfaceActionProvider({ store, reference, homeDirectory: options.homeDirectory, readCatalog,
          client: parts.host().actionClient(reference),
          placement: () => parts.local.placement, now: clock }));
        add(projectRuntimeSettingProvider(reference.project_id, store.db,
          () => parts.agents()?.service.agentHost.descriptors() ?? [], () => parts.agents()?.service.ready));
        add(openProjectWorkspaceProvider(runtime, catalogOwner, parts.local.actionClient(reference), clock, options.directoriesFor, parts.checkWorkspacePath));
        add(artifactActionProvider(runtime, { ...options, checkWorkspacePath: parts.checkWorkspacePath }, parts.local.actionClient(reference)));
        add(projectMaterialsProvider(runtime, parts.local.actionClient(reference), { ...options, checkWorkspacePath: parts.checkWorkspacePath }));
        add(projectGuidanceActionProvider(reference.project_id, store.db, clock));
        if (options.homeDirectory) add(charactersActionProvider(runtime, { ...options, homeDirectory: options.homeDirectory }, () => parts.agents()?.service.charactersCatalog(runtime), () => parts.local.shelf?.records() ?? [], parts.local.permissions?.service));
        if (options.homeDirectory) add(homeActionProvider(options.homeDirectory, reference.project_id,
          { actions: parts.local.actionClient(reference), asking: parts.host().actionClient(reference, true), functions: options.functions, readFunctions: parts.systemFunctions()?.read, pageDrafts: parts.draftReferences,
            projectPlugins: projectId => parts.local.projectPluginReach(projectId) }, (judgment, caller) => {
            new LocalSqliteJournal(store.db).appendEvent({ eventId: `event-${randomUUID()}`, projectId: reference.project_id, actorId: caller.actor_id,
              objectType: "judgment", objectId: judgment.judgment_id, type: "judgment_completed", reason: judgment.outcome,
              payload: { judgment_id: judgment.judgment_id }, at: judgment.created_at });
          }));
        await registerProviders(parts.host().actionRegistry(reference), providers);
        parts.systemFunctions()?.openProject(reference.project_id, parts.host().actionRegistry(reference));
        return runtime;
      } catch (error) {
        parts.systemFunctions()?.closeProject(reference.project_id);
        store.close();
        throw error;
      }
    },
    close: (runtime, reference) => {
      parts.systemFunctions()?.closeProject(reference.project_id);
      const release = () => closeProjectRuntime(runtime, () => options.onRuntimeClose?.(reference));
      // Each plugin stopped tells several times that the Home's plugins changed, and whoever hears it reads what every open project
      // runs: told once for the whole project, or closing costs more with every other project that is open.
      return options.homeDirectory ? inPluginChangeRound(options.homeDirectory, release) : release();
    },
  };
}

/**
 * Registers a project's providers in the order they were built. Their contracts are compiled first, a little at a time,
 * so that opening a project never holds the Host for the whole of it.
 */
async function registerProviders(registry: ActionRegistryPort, providers: readonly ActionProviderRegistration[]): Promise<void> {
  await precompileActionSchemas(providers.flatMap(provider => provider.definitions));
  for (const provider of providers) registry.registerProvider(provider);
}

/**
 * Releases a project's owners (authoring and preview, installed plugins, the project's other plugins) and closes its
 * database. Every step runs even when an earlier one fails: the Host forgets the project afterwards, so a skipped step
 * would leave its instances and the SQLite handle alive for good. The failures are reported once everything ran. The Home
 * instances' jobs kept in the project stop with it (PG-038); the project's own instances stop with their whole activation.
 */
async function closeProjectRuntime(runtime: MolisWorkProjectRuntime, closed: () => void): Promise<void> {
  const failures: unknown[] = [];
  const attempt = async (step: () => unknown) => { try { await step(); } catch (error) { failures.push(error); } };
  for (const release of [releaseInstalledPlugins, releaseProjectPlugins]) await attempt(() => release(runtime.store, runtime.project_id));
  await attempt(() => runtime.store.close());
  await attempt(closed);
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Multiple project shutdown steps failed");
}
