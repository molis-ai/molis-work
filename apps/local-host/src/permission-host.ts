import { realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionDefinition, type ActionProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionSubjectOf, type PermissionCheckRequest, type PermissionDenyFloor, type PermissionScope, type PermissionSubject, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_PERSONAL_OWNER } from "@molis-ai/molis-work-contracts/services/assistant";
import { createPermissionService, PERMISSIONS_HOME_TABLES, type PermissionHost } from "@molis-ai/molis-work-service-permissions";
import { onHeldHomeSqliteReleased, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { currentProjectPluginPlatforms } from "./project-plugins.js";
import type { LocalProjectDatabase } from "./project-database.js";

/** A supervisor's in-memory set of the plugins it counts as enabled: active, not revoked, not blocked. */
export interface EnabledPlugins { enabledPluginIds(): readonly string[] }

/** Where the Host reads, synchronously and from memory only, which plugins are enabled. */
export interface HostEnabledPlugins {
  /** The supervisors running plugins for this partition now; none when its project is not open or its plugins have not started. */
  partition(partitionId: string): readonly EnabledPlugins[];
  /** The Home-level supervisor; none before the Home plugins start or after they close. */
  home(): EnabledPlugins | undefined;
}

/** The open projects and the Home plugins, as the Host composition holds them. */
export interface HostPluginSources {
  readonly projects: { openRuntimes(): readonly { readonly project_id: string; readonly store: LocalProjectDatabase }[] };
  readonly homePlugins: () => { surfacePlatform(): { readonly supervisor: EnabledPlugins } | undefined } | undefined;
  /**
   * Plugins run in a partition beside its supervisors (`MolisWorkLocalHost.runsPluginsBeside`: the developer entry's trial run), counted
   * as that partition's supervisors count their own.
   */
  readonly beside?: (partitionId: string) => readonly EnabledPlugins[];
}

/** Reads the enabled sets from the supervisors the Host already runs: a project's from its open runtime, the Home's from the Home plugin host. */
export function hostEnabledPlugins(sources: HostPluginSources): HostEnabledPlugins {
  return {
    partition: partitionId => {
      const runtime = sources.projects.openRuntimes().find(open => open.project_id === partitionId);
      const supervisors = runtime ? currentProjectPluginPlatforms(runtime.store, runtime.project_id).map(platform => platform.supervisor) : [];
      return [...supervisors, ...sources.beside?.(partitionId) ?? []];
    },
    home: () => sources.homePlugins()?.surfacePlatform()?.supervisor,
  };
}

/**
 * The Host's answers to the permission service (C-09, C-03). A plugin is enabled only when a running supervisor counts it as enabled for the
 * scope: in a partition, the partition's own supervisors or the Home's (a Home-level plugin serves every partition); in the Home, the Home's.
 * Anything the memory does not hold (project not open, plugins not started, plugin in no set) is not enabled. An outside MCP server or client
 * has no record here yet, so it is not enabled either; the person, the assistant, a task, a workflow, a site and the system have nothing to enable.
 * A process that runs no supervisors (the CLI, a forwarding entry) finds no plugin enabled and refuses every plugin: that is intended, and
 * there is no fallback to another process's state or to stored records.
 */
export function hostPermissionAnswers(enabled: HostEnabledPlugins, departed: (partitionId: string, pluginUuid: string) => boolean = () => false): PermissionHost {
  const holds = (sets: readonly (EnabledPlugins | undefined)[], pluginUuid: string) => sets.some(set => set?.enabledPluginIds().includes(pluginUuid));
  // A Home-level plugin taken out of a partition is still in the Home supervisor's set; the partition no longer counts it.
  const inPartition = (partitionId: string, pluginUuid: string) =>
    holds(enabled.partition(partitionId), pluginUuid) || (!departed(partitionId, pluginUuid) && holds([enabled.home()], pluginUuid));
  return {
    enabled: (subject: PermissionSubject, scope: PermissionScope) => {
      switch (subject.kind) {
        case "plugin": return scope.kind === "partition" ? inPartition(scope.partitionId, subject.pluginUuid) : holds([enabled.home()], subject.pluginUuid);
        case "mcp": case "mcp_client": return false;
        default: return true;
      }
    },
    pathFloor: (request: PermissionCheckRequest): PermissionDenyFloor | undefined =>
      request.resourcePath === undefined || isPlainRealPath(request.resourcePath) ? undefined : "C-03",
  };
}

/**
 * Whether `path` is already the real path it names: absolute, no NUL, no `.` or `..` segment, and no link anywhere along it (the nearest
 * part that exists resolves to itself). A path to a file not yet written is judged by the folder it would be written in.
 */
function isPlainRealPath(path: string): boolean {
  if (!path || path.includes("\0") || !isAbsolute(path) || resolve(path) !== path) return false;
  for (let current = path; ; current = dirname(current)) {
    try {
      return realpathSync.native(current) === current;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if ((code !== "ENOENT" && code !== "ENOTDIR") || dirname(current) === current) return false;
    }
  }
}

/** The Host's one permission service, on `permission_grants` in home.db; the index is read again after a Home restore releases the file. */
export interface HostPermissions {
  readonly service: UnifiedPermissionService;
  /**
   * A Home-level plugin was taken out of this partition (`partition_plugins`) while the Home supervisor still runs it: from now on it is not
   * enabled there, so its next check and the recheck before each effect of a call in flight refuse (C-09). The Host's plugin assembly calls it.
   */
  notePluginLeftPartition(partitionId: string, pluginUuid: string): void;
  /** The same plugin was added to the partition again: the Home supervisor's word counts there again. */
  notePluginJoinedPartition(partitionId: string, pluginUuid: string): void;
  /** Stops hearing Home releases; the Host calls it when it closes. */
  close(): void;
}

/**
 * The Host's one permission service. With a Home its grants live in the Home's `permissions` table. A Host without a Home (the developer
 * door, a standalone review, a Home-less MCP server) holds nothing of the person's, so its grants live in a library of its own in memory
 * and end when the Host closes; every rule, default and floor is the same (batch 113 P 0a: one permission chain, whatever the Host).
 */
export function createHostPermissions(home: string | undefined, enabled: HostEnabledPlugins): HostPermissions {
  let stop: (() => void) | undefined;
  const departures = new Map<string, Set<string>>();
  const memory = home ? undefined : new DatabaseSync(":memory:");
  memory?.exec(PERMISSIONS_HOME_TABLES.schema);
  const service = createPermissionService({
    database: memory ? work => work(memory) : work => withHomeDatabase(home!, PERMISSIONS_HOME_TABLES, library => work(library.writer)),
    host: hostPermissionAnswers(enabled, (partitionId, pluginUuid) => departures.get(partitionId)?.has(pluginUuid) === true),
    ...home ? { invalidations: (stale: () => void) => {
      stop = onHeldHomeSqliteReleased(covers => { if (covers(home)) stale(); });
      return stop;
    } } : {},
  });
  const close = () => {
    stop?.();
    stop = undefined;
    memory?.close();
  };
  const notePluginLeftPartition = (partitionId: string, pluginUuid: string) => {
    departures.set(partitionId, (departures.get(partitionId) ?? new Set<string>()).add(pluginUuid));
  };
  const notePluginJoinedPartition = (partitionId: string, pluginUuid: string) => {
    const left = departures.get(partitionId);
    if (left?.delete(pluginUuid) && left.size === 0) departures.delete(partitionId);
  };
  return { service, notePluginLeftPartition, notePluginJoinedPartition, close };
}

/** The Assistant's personal work is owned by `home`; as a space it is the personal space, so the personal-space switch governs it (C-11). */
export const spaceOf = (projectId: string) => projectId === ASSISTANT_PERSONAL_OWNER ? PERSONAL_SPACE_PROJECT_ID : projectId;

/**
 * The Host's answer to "may this plugin, calling as itself, use this action?" (batch 113 P 0a), asked by the ActionService when the call is
 * admitted and again before each effect. Its own actions need no answer here: the provider's availability already reads its installation's
 * grants. Any other provider's action is the permission service's `action:<capability_id>` under the action's effect, in the space the
 * caller works in (its partition, or the Home when it works in none), so an enabled plugin reaches another in its own space by default and
 * a disabled, removed or revoked one does not (C-09). Only `allow` lets it through; a prompt, a refusal, or a Host without a permission
 * service is a refusal.
 */
/** The two things of an action the question needs: which action, and its effect. */
type ActionAsked = Pick<ActionDefinition, "capability_id"> & { readonly action: Pick<ActionDefinition["action"], "effect"> };

export function actionPermission(service: () => UnifiedPermissionService | undefined): (caller: ActionCallContext, definition: ActionAsked, provider: ActionProvider) => boolean {
  return (caller, definition, provider) => {
    const principal = caller.principal;
    if (principal?.kind !== "plugin") return false;
    if (provider.plugin_id === principal.plugin_uuid) return true;
    const permissions = service();
    if (!permissions) return false;
    const space = caller.project_id ? spaceOf(caller.project_id) : null;
    return permissions.check({
      scope: space ? { kind: "partition", partitionId: space } : { kind: "home" },
      subject: permissionSubjectOf(principal),
      caller: { principal, project_id: space, call_id: caller.call_id },
      capability: capability.action(definition.capability_id),
      effect: definition.action.effect,
    }).verdict === "allow";
  };
}
