import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, isDirectHuman, permissionSubjectOf, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { assertStorageOwner, type StorageOwner } from "@molis-ai/molis-work-storage";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import type { WorkspacePathCheck } from "./project-capabilities.js";
import { catalogWorkspaceRoots, createHostPermissions, hostEnabledPlugins, recordEnabledPluginConsent, type EnabledPlugins, type HostPermissions, type HostPluginSources } from "./permission-host.js";
import { workTakenBack } from "./partition-plugin-host.js";
import { resolveConfiguredHome } from "./product-home.js";
import { BUILDER_PLUGIN_ID, builderManifest } from "@molis-ai/molis-work-plugin-studio";

/** What the Host's authorization reads of the Host it belongs to. */
export interface HostAuthorizationPorts {
  /** The open projects, read when a partition's enabled plugins are asked for. */
  readonly projects: () => HostPluginSources["projects"];
  readonly shelf: HostPluginSources["shelf"];
  /** The Home the Host was made for, if any. */
  readonly homeDirectory: () => string | undefined;
  /** Throws once the Host is closing or closed. */
  assertRunning(): void;
}

/**
 * The Studio comes with the platform and is installed nowhere, so no supervisor counts it: the drafts its Agent works on are the person's
 * own, and it is enabled in their personal space alone (C-09). It is granted nothing by it: each thing it does is still asked for by itself.
 */
const STUDIO_AGENT: EnabledPlugins = {
  enabledPluginIds: () => [BUILDER_PLUGIN_ID],
  manifest: pluginId => pluginId === BUILDER_PLUGIN_ID ? builderManifest : undefined,
  grantsOf: pluginId => pluginId === BUILDER_PLUGIN_ID ? [] : undefined,
};

/**
 * The Host's one permission service and what it reads: a Host with no Home answers from one held in memory until a Home is bound (batch 113
 * P3: no plugin call goes unasked); which plugins are enabled where; the live workspace roots of one synchronous path check (`C-03`); and the
 * person's own presses that count as agreement to the plugins they turned on.
 */
export class HostAuthorization {
  private permissionHome?: { home: string; permissions: HostPermissions };
  private homelessPermissions?: HostPermissions;
  /** Live workspace roots scoped strictly to one synchronous Host UPS path check (`C-03`), never cached across awaits (`C-09`). */
  private activeWorkspaceRoots?: { readonly partitionId: string; readonly workspaceId: string; readonly roots: readonly string[] };
  private readonly besidePartitions = new Map<string, Set<EnabledPlugins>>();

  constructor(private readonly ports: HostAuthorizationPorts) {}

  /** The Home's one permission service, available once a Home is bound to the Host; before that, the one held in memory. */
  get permissions(): HostPermissions | undefined { return this.permissionHome?.permissions ?? this.homelessPermissions; }

  /** A Host made without a Home answers from a permission service held in memory until a Home is bound. */
  startWithoutHome(): void {
    this.homelessPermissions = createHostPermissions(undefined, this.enabledPlugins(), { workspaceRoots: this.workspaceRootsFor(undefined) });
  }

  enabledPlugins() {
    return hostEnabledPlugins({ projects: this.ports.projects(), shelf: this.ports.shelf, beside: partitionId =>
      [...this.besidePartitions.get(partitionId) ?? [], ...(partitionId === PERSONAL_SPACE_PROJECT_ID ? [STUDIO_AGENT] : [])] });
  }

  workspaceRootsFor(home: string | undefined): (partitionId: string, workspaceId?: string) => readonly string[] {
    const catalogRoots = home ? catalogWorkspaceRoots(home) : undefined;
    return (partitionId, workspaceId) => {
      const active = this.activeWorkspaceRoots;
      if (active && active.partitionId === partitionId && (workspaceId === undefined || active.workspaceId === workspaceId)) {
        return active.roots;
      }
      return catalogRoots ? catalogRoots(partitionId, workspaceId) : [];
    };
  }

  readonly checkWorkspacePath: WorkspacePathCheck = ({ projectId, workspaceId, folders, caller, resourcePath }) => {
    const service = this.permissions?.service;
    if (!service) return undefined;
    const roots = folders
      .filter(item => item.workspace_id === workspaceId && item.realpath_verified)
      .map(item => item.canonical_path);
    const previous = this.activeWorkspaceRoots;
    this.activeWorkspaceRoots = { partitionId: projectId, workspaceId, roots };
    try {
      return service.check({
        scope: { kind: "partition", partitionId: projectId },
        subject: permissionSubjectOf(caller.principal),
        caller,
        capability: capability.dirRead(workspaceId),
        effect: "read",
        resourcePath,
      });
    } finally {
      this.activeWorkspaceRoots = previous;
    }
  };

  /** A service can bind its owned Home after construction. Its actions share the Host's grant index and revocations. */
  ensureHomePermissions(homeDirectory: string, owner: StorageOwner): HostPermissions {
    this.ports.assertRunning();
    const home = resolveConfiguredHome(homeDirectory);
    if (this.permissionHome) {
      if (this.permissionHome.home !== home) throw new ActionError("actions.home_mismatch", "Permission service belongs to another home", { text_key: "common.error.forbidden" });
      return this.permissionHome.permissions;
    }
    assertStorageOwner(agentRuntimeDirectory(home), owner);
    const permissions = createHostPermissions(home, this.enabledPlugins(), { workspaceRoots: this.workspaceRootsFor(home) });
    permissions.service.onChanged(changes => workTakenBack(home, changes));
    this.permissionHome = { home, permissions };
    // The Home bound now answers from here on; what the Host held in memory before it is let go.
    const homeless = this.homelessPermissions;
    this.homelessPermissions = undefined;
    homeless?.close();
    return permissions;
  }

  /**
   * The person's own press that turned plugins on in a project, at an entry only they reach: making or rebuilding the sample project at their
   * settings entry (`/api/settings/demo`, user 12-05 popup 「算作允许」), and adopting an onboarding round at their onboarding page (user 12-05
   * popup 「两条路都算」). The press is their agreement to the plugins it turned on (行为即授权), recorded as if they had enabled each one
   * themselves; lasting and revocable like any other (C-09).
   */
  async recordPersonEnabledConsent(projectId: string, enabled: readonly string[]): Promise<void> {
    this.recordEnabledConsent({ principal: { kind: "human", entry: "workbench" }, project_id: projectId }, enabled);
  }

  /** Membership and installation switches share the original caller and its project (Q3, C-05). */
  recordEnabledConsent(caller: PermissionCaller, enabled: readonly string[]): void {
    const service = this.permissions?.service;
    if (service && isDirectHuman(caller)) recordEnabledPluginConsent(service, this.permissionHome?.home ?? this.ports.homeDirectory(), caller, enabled);
  }

  /**
   * Plugins run in a partition beside its supervisors (the developer entry's trial run), which the permission service counts as enabled
   * there (C-09) exactly as it counts a supervisor's, and under every other rule the same. Returns the release; once released, or once the
   * set no longer lists a plugin, it is not enabled there any more.
   * Only the developer entry calls it (`local-plugin-development.ts`, `bindInstallation`): its trial run is not assembled through the
   * supervisors. Once that entry is assembled through them, this method and `HostPluginSources.beside` are deleted.
   */
  runsPluginsBeside(projectId: string, plugins: EnabledPlugins): () => void {
    const partitionId = projectId;
    const sets = this.besidePartitions.get(partitionId) ?? new Set();
    sets.add(plugins);
    this.besidePartitions.set(partitionId, sets);
    return () => { sets.delete(plugins); if (!sets.size && this.besidePartitions.get(partitionId) === sets) this.besidePartitions.delete(partitionId); };
  }
}
