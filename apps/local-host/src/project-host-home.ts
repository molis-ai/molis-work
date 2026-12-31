import { logSearchIndexFailure } from "@molis-ai/molis-work-host-base";
import type { ProjectPluginHost } from "./project-plugin-ports.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import type { HostHomeCatalog } from "./project-host-catalog.js";
import type { MolisWorkProjectRuntime } from "./project-host-options.js";
import { withPartitionPluginPorts } from "./project-plugin-ports.js";
import type { LocalHost } from "./local-host.js";
import { type HostPermissions } from "./permission-host.js";
import { declarePartitionPlugins, startPartitionPluginInstance } from "./project-plugins.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { ActionError, readsWithout, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostActionClient } from "./local-host-project-line.js";
import type { AgentHostComposition } from "./agent-host-composition.js";
import { sameAttentionContent } from "@molis-ai/molis-work-service-attention";
import { attentionIn } from "./attention-owners.js";
import { createSearchHost, type SearchHost } from "./search-actions.js";
import { partitionPluginHostFor } from "./partition-plugin-host.js";
import { createPlacementHost, type PlacementHost, type PlacementProjectRecord } from "./placement-actions.js";
import { assertCurrentHomeStorageOwner } from "./home-storage-lifetime.js";
import { isPersonalSpace, spaceName } from "./personal-space.js";
import { visibleProjects } from "./team-project-scope.js";
import { projectDeletedHooksFor } from "./project-deletion-service.js";
import { projectArtifactDeclaration } from "./version-bodies.js";

/** The part of the Host the Home's services act through: its clients, its projects and its permission service. */
export interface HomeServicesHost {
  readonly permissions?: HostPermissions;
  actionClient(reference: LocalHostProjectReference): HostActionClient;
  homeActionClient(): HostActionClient;
  withProject<Result>(reference: LocalHostProjectReference, operation: (runtime: MolisWorkProjectRuntime) => Result | Promise<Result>): Promise<Result>;
}

/** What the Home's search, placement and per-partition services are made of; the Host passes its own parts, read when they run. */
export interface HomeServicesParts {
  readonly home: string;
  readonly host: () => LocalHost<MolisWorkProjectRuntime>;
  readonly local: HomeServicesHost;
  readonly catalog: Pick<HostHomeCatalog, "runner">;
  readonly agents: () => { service: AgentHostComposition } | undefined;
  readonly plugins: () => ProjectPluginHost;
  /** Partitions a due entry woke without starting their project's platform (S-partition-wake-scope). */
  readonly woken: Set<string>;
  readonly ownerContext: (reference: LocalHostProjectReference) => Promise<ActionCallContext>;
}

const placementReference = (project: PlacementProjectRecord) => molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });

/** System search over the Home's plugins and projects. */
export function homeSearchHost(parts: HomeServicesParts): SearchHost {
  const { home, ownerContext } = parts;
  return createSearchHost({ homeDirectory: home, registry: parts.host().actionRegistry(),
    refusedActions: (caller, project, select) => parts.host().refusedActionViews(caller, project, select),
    sessionLifecycle: runtimeId => parts.agents()?.service.agentHost.adapter(runtimeId).sessionLifecycle,
    project: projectId => parts.host().projects().find(row => row.project_id === projectId && row.state !== "closing"),
    backgroundProject: projectId => parts.woken.has(projectId)
      ? undefined
      : parts.host().projects().find(row => row.project_id === projectId && row.state !== "closing"),
    projectClient: reference => parts.local.actionClient(reference), homeClient: () => parts.local.homeActionClient(),
    ownerContext,
    sameContent: projectId => {
      const open = parts.host().openRuntimes().find(runtime => runtime.project_id === projectId);
      return open && sameAttentionContent(attentionIn(open.store.db, home, projectId));
    },
    goesWithout: (caller, projectId, version_uuid) => {
      const open = parts.host().openRuntimes().find(runtime => runtime.project_id === projectId);
      // Nobody can say here what it tells of: not given.
      if (!open) return true;
      // One that was only just kept is not on the library's list yet: that is brought up to date for such a one alone.
      const { query } = open.artifacts, version = query.peekArtifactVersion?.(projectId, { version_uuid }) ?? query.getArtifactVersion(projectId, { version_uuid }), preview = version && projectArtifactDeclaration(open.store.db, version)?.preview;
      return version !== null && (!preview || readsWithout(caller, preview.action));
    },
    // A project is gone only when the catalog no longer has it and no runtime of it is open (deletion closes it first).
    knownProjects: async () => parts.catalog.runner
      ? [...await parts.catalog.runner({ homeDirectory: home }, catalog => catalog.listPartitions().map(project => project.project_id)),
        ...parts.host().projects().map(project => project.project_id)] : null,
    catalogProjects: async () => parts.catalog.runner
      ? parts.catalog.runner({ homeDirectory: home }, catalog => visibleProjects(catalog.homeDirectory, catalog.listPartitions()).map(project => ({ project_id: project.project_id, title: spaceName(project) }))) : [],
    openPersonalSpace: async () => {
      const space = parts.catalog.runner ? await parts.catalog.runner({ homeDirectory: home }, catalog => catalog.listPartitions().find(project => isPersonalSpace(project))) : undefined;
      if (!space) return undefined;
      const value = molisWorkHostProjectReference({ databasePath: space.database_path, projectId: space.project_id });
      await parts.local.withProject(value, () => undefined);
      return value;
    },
    onError: logSearchIndexFailure });
}

/** Where things the person publishes are placed, across the Home's projects. */
export function homePlacementHost(parts: HomeServicesParts): PlacementHost {
  const { home, ownerContext } = parts;
  const reference = placementReference;
  return createPlacementHost({ homeDirectory: home, registry: parts.host().actionRegistry(),
    projects: async () => parts.catalog.runner ? parts.catalog.runner({ homeDirectory: home }, catalog => visibleProjects(catalog.homeDirectory, catalog.listPartitions())) : null,
    open: async project => { const value = reference(project); await parts.local.withProject(value, () => undefined); return value; },
    projectClient: value => parts.local.actionClient(value),
    ownerContext, permissions: () => parts.local.permissions?.service });
}

/** Starts the per-partition plugin services that run while the Host does. */
export function startPartitionServices(parts: HomeServicesParts): void {
  const { home } = parts;
  const reference = placementReference;
  // The per-partition assembly runs while the Host does (batch 107): its due timer and idle sweep start now; a partition a due entry wakes
  // is opened from the catalog, without starting the project's platform.
  declarePartitionPlugins(home, parts.host().actionRegistry());
  // Preinstallation may change the set of cleanup owners. Resolve it now, before a read-only deletion preflight.
  projectDeletedHooksFor(home).owners();
  partitionPluginHostFor(home, startPartitionPluginInstance).startServices(async (partitionId, work) => {
    const record = parts.catalog.runner ? await parts.catalog.runner({ homeDirectory: home }, catalog => catalog.listPartitions().find(project => project.project_id === partitionId)) : undefined;
    if (!record) throw new ActionError("actions.plugin_unavailable", "Plugin partition no longer exists", { text_key: "workbench.index.project-not-found" });
    const key = partitionId.trim();
    const alreadyOpen = parts.host().projects().some(row => row.project_id === key && row.state !== "closing");
    if (!alreadyOpen) parts.woken.add(key);
    try {
      return await withPartitionPluginPorts(parts.plugins(), reference(record), work);
    } catch (error) {
      if (!alreadyOpen && !parts.host().projects().some(row => row.project_id === key && row.state !== "closing")) {
        parts.woken.delete(key);
      }
      throw error;
    }
  }, () => { assertCurrentHomeStorageOwner(parts.local, home); });
}
