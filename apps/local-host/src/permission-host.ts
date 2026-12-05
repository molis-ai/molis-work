import { realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { capability, permissionScopeKey, type PermissionCaller, type PermissionCheckRequest, type PermissionDenyFloor, type PermissionScope, type PermissionSubject, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginErrors, PLUGIN_LOCAL_TOOLS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { abortPluginActivationCalls } from "@molis-ai/molis-work-plugin-runtime";
import { createPermissionService, PERMISSIONS_HOME_TABLES, type PermissionHost } from "@molis-ai/molis-work-service-permissions";
import { onHeldHomeSqliteReleased, withHomeDatabase } from "@molis-ai/molis-work-storage";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { heldPermissions } from "./plugin-callers.js";
import { currentProjectPluginPlatforms } from "./project-plugins.js";
import { TERMINAL_RUN_PERMISSION } from "./plugin-service-permissions.js";
import { createStoredServiceAllows, type StoredServiceAllows } from "./plugin-service-allow.js";
import type { LocalProjectDatabase } from "./project-database.js";

/**
 * A supervisor's in-memory set of the plugins it counts as enabled (active, not revoked, not blocked), and for each of them its Manifest and
 * what its installation was granted.
 */
interface EnabledPlugins {
  enabledPluginIds(): readonly string[];
  manifest(pluginId: string): Pick<PluginManifest, "permissions"> | undefined;
  /** What its running installation was granted, from the supervisor's memory; nothing when it is not enabled or not running. */
  grantsOf(pluginId: string): readonly string[] | undefined;
}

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
}

/** Reads the enabled sets from the supervisors the Host already runs: a project's from its open runtime, the Home's from the Home plugin host. */
export function hostEnabledPlugins(sources: HostPluginSources): HostEnabledPlugins {
  return {
    partition: partitionId => {
      const runtime = sources.projects.openRuntimes().find(open => open.project_id === partitionId);
      return runtime ? currentProjectPluginPlatforms(runtime.store, runtime.project_id).map(platform => platform.supervisor) : [];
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
export function hostPermissionAnswers(enabled: HostEnabledPlugins): PermissionHost {
  const sets = (scope: PermissionScope) => scope.kind === "partition" ? [...enabled.partition(scope.partitionId), enabled.home()] : [enabled.home()];
  const serving = (scope: PermissionScope, pluginUuid: string) => sets(scope).filter((set): set is EnabledPlugins => set?.enabledPluginIds().includes(pluginUuid) === true);
  return {
    enabled: (subject: PermissionSubject, scope: PermissionScope) => {
      switch (subject.kind) {
        case "plugin": return serving(scope, subject.pluginUuid).length > 0;
        case "mcp": case "mcp_client": return false;
        default: return true;
      }
    },
    // What a plugin holds is what the supervisor serving it here keeps in memory of its installation's grants, the same answer its callers
    // are issued with (`heldPermissions`); a plugin no supervisor serves here holds nothing. No store is read.
    holdsPermission: (subject: PermissionSubject, scope: PermissionScope, permission: string) => subject.kind === "plugin"
      && serving(scope, subject.pluginUuid).some(set => {
        const manifest = set.manifest(subject.pluginUuid), grants = set.grantsOf(subject.pluginUuid);
        return manifest !== undefined && grants !== undefined && heldPermissions(manifest, grants).includes(permission);
      }),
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

/**
 * The Host's one permission service, on `permission_grants` in home.db; the index is read again after a Home restore releases the file. A
 * grant of a plugin the person revokes ends the calls that plugin has under way at once, in every project (C-09); its next calls are checked anew.
 */
export interface HostPermissions {
  readonly service: UnifiedPermissionService;
  /** The stored service allows on `service` (terminal, local tools): the Host's plugin services are given it through the Home they run in. */
  readonly storedAllows: StoredServiceAllows;
  /** Stops hearing Home releases; the Host calls it when it closes. */
  close(): void;
}

export function createHostPermissions(home: string, enabled: HostEnabledPlugins): HostPermissions {
  let stop: (() => void) | undefined;
  const service = createPermissionService({
    database: work => withHomeDatabase(home, PERMISSIONS_HOME_TABLES, library => work(library.writer)),
    host: hostPermissionAnswers(enabled),
    invalidations: stale => {
      stop = onHeldHomeSqliteReleased(covers => { if (covers(home)) stale(); });
      return stop;
    },
  });
  // The platform services a plugin uses only on a stored allow ask this one service at every call (`StoredServiceAllows`).
  const storedAllows = createStoredServiceAllows(service);
  const stopAborts = service.onRevoked(event => {
    if (!event.subjectKey.startsWith("plugin:")) return;
    abortPluginActivationCalls(event.subjectKey.slice("plugin:".length), pluginErrors.grant_denied("插件的授权已撤销"));
    // A stored service allow turned off or revoked also ends what keeps running on it in that space (a terminal's program, C-09).
    if (event.capability.startsWith("service:")) storedAllows.end(event);
  });
  const close = () => {
    storedAllows.close();
    stopAborts();
    stop?.();
    stop = undefined;
  };
  return { service, storedAllows, close };
}

/**
 * The Manifest permissions whose platform service a plugin uses only on a stored allow (`service:<permission>`): running a command in a work
 * terminal and reading this computer's local tools. Installing is the person's agreement to them, recorded like `local_access`. The Host's
 * service table will name them by their effect (batch 113 P3); until then this is the list.
 */
export const INSTALL_CONSENT_SERVICES: readonly string[] = [TERMINAL_RUN_PERMISSION, PLUGIN_LOCAL_TOOLS_PERMISSION];

/**
 * The install sheet's one agreement, kept as lasting allows under the plugin's UUID (install means grant, user decision 2026-11-28): its own
 * use of this computer's files or network (Manifest `local_access`, spec §3.4) in the Home scope, and each platform service of
 * `needsStoredAllow` its Manifest declares in the space it is installed in. Only an item with no record yet is written: an item the person
 * turned off keeps its deny, and an allow it already has stays as it is, so reinstalling neither asks again nor turns a revocation back on.
 */
export async function recordInstallConsent(service: UnifiedPermissionService, manifest: Pick<PluginManifest, "plugin_uuid" | "local_access" | "permissions">,
  partitionId: string, caller: PermissionCaller, needsStoredAllow: readonly string[] = INSTALL_CONSENT_SERVICES): Promise<void> {
  const home: PermissionScope = { kind: "home" }, space: PermissionScope = { kind: "partition", partitionId };
  const subjectKey = pluginSubjectKey(manifest.plugin_uuid), declared = manifest.local_access;
  const items: Array<readonly [PermissionScope, string]> = [
    ...(declared?.files ? [[home, capability.localFiles] as const] : []),
    ...(declared?.network ? [[home, capability.localNetwork] as const] : []),
    ...manifest.permissions.filter(item => needsStoredAllow.includes(item.permission)).map(item => [space, capability.service(item.permission)] as const),
  ];
  for (const [scope, item] of items) {
    const held = await service.listGrants({ scopeKey: permissionScopeKey(scope), subjectKey, capabilityPrefix: item }, { page_size: 10 });
    if (held.items.some(row => row.capability === item)) continue;
    await service.recordActionGrant(caller, { scope, subjectKey, capability: item, source: "install_consent" });
  }
}
