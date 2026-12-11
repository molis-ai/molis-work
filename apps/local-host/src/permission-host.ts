import { existsSync, lstatSync, realpathSync } from "node:fs";
import { createPersonalAccessRequests, type PersonalAccessRequests } from "./personal-access-requests.js";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isIrreversible, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionDefinition, type ActionProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { capability, isDirectHuman, permissionScopeKey, permissionSubjectOf, type PermissionCaller, type PermissionCheckRequest, type PermissionDenyFloor, type PermissionGrantRecord, type PermissionRevokedEvent, type PermissionScope, type PermissionSubject, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { pluginErrors, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginUuid, pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { abortPluginActivationCalls, onPluginActivationRevoked, type PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import { createPermissionService, memoryPermissionDatabase, PERMISSIONS_HOME_TABLES, personalSpacePluginAllowed, THIS_COMPUTER_SERVICES, type LocalPermissionService, type PermissionHost } from "@molis-ai/molis-work-service-permissions";
import { onCallEnded, rememberInDirectoryPass } from "@molis-ai/molis-work-kernel";
import { listCatalogWorkspaceRoots } from "@molis-ai/molis-work-module-projects";
import { homeSqlitePath, isPathWithin, onHeldHomeSqliteReleased, readSqliteStore, registerHomeTables, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { syncIntegrationRegistry } from "./integration-registry.js";
import { bindHomeDirectoryAccess } from "./directory-access.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { activeIssuedPluginCallers, heldPermissions } from "./plugin-callers.js";
import { HELD_SERVICES, hostServiceEffect, serviceEffectClass } from "./plugin-service-permissions.js";
import { currentProjectPluginPlatforms } from "./project-plugins.js";
import { builtinPluginByManifestId, builtinPluginByProjectKey } from "./plugin-registry.js";
import { spaceOf } from "./personal-space.js";
import { setOffByPluginPage } from "./plugin-page-commands.js";
import { createStoredServiceAllows, type StoredServiceAllows } from "./plugin-service-allow.js";
import type { LocalProjectDatabase } from "./project-database.js";

/**
 * A supervisor's in-memory set of the plugins it counts as enabled (active, not revoked, not blocked), and for each of them its Manifest and
 * what its installation was granted.
 */
export interface EnabledPlugins {
  enabledPluginIds(): readonly string[];
  manifest(pluginId: string): Pick<PluginManifest, "permissions"> | undefined;
  /**
   * What its running installation was granted, or the installation the supervisor is starting now, from the supervisor's memory; nothing
   * when it is neither enabled and running nor being started.
   */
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
  readonly shelf: () => { readonly lifecycle: EnabledPlugins } | undefined;
  /**
   * Plugins run in a partition beside its supervisors (`MolisWorkLocalHost.runsPluginsBeside`: the developer entry's trial run), counted
   * as that partition's supervisors count their own.
   */
  readonly beside?: (partitionId: string) => readonly EnabledPlugins[];
}

/** Reads the enabled sets from the supervisors the Host already runs: a project's from its open runtime, and Shelf in the Home. */
export function hostEnabledPlugins(sources: HostPluginSources): HostEnabledPlugins {
  return {
    partition: partitionId => {
      const runtime = sources.projects.openRuntimes().find(open => open.project_id === partitionId);
      const supervisors = runtime ? currentProjectPluginPlatforms(runtime.store, runtime.project_id).map(platform => platform.supervisor) : [];
      // Direct `PluginRuntime.start()` sessions (never registered with a supervisor, e.g. hand-installed replacements in tests)
      // are answered from live in-memory `HostPluginCaller` registrations while active; any plugin known to a supervisor stays
      // exclusively governed by that supervisor (so `supervisor.revoke` disables it immediately, `C-09`).
      const unmanaged = (pluginId: string) => !supervisors.some(supervisor => supervisor.state(pluginId) != null);
      const direct: EnabledPlugins = {
        // Only an unmanaged plugin's callers are asked whether they are still active: the supervisors' plugins are theirs to answer.
        enabledPluginIds: () => activeIssuedPluginCallers(partitionId, unmanaged).map(item => item.plugin_id),
        manifest: pluginId => unmanaged(pluginId) ? activeIssuedPluginCallers(partitionId, id => id === pluginId)[0]?.manifest : undefined,
        grantsOf: pluginId => unmanaged(pluginId) ? activeIssuedPluginCallers(partitionId, id => id === pluginId)[0]?.grants : undefined,
      };
      return [...supervisors, direct, ...sources.beside?.(partitionId) ?? []];
    },
    home: () => sources.shelf()?.lifecycle,
  };
}

/**
 * The Host's answers to the permission service (C-09, C-03). A plugin is enabled only when a running supervisor counts it as enabled for the
 * scope: in a partition, the partition's own supervisors or the Home's (a Home-level plugin serves every partition); in the Home, the Home's.
 * Anything the memory does not hold (project not open, plugins not started, plugin in no set) is not enabled. An outside MCP server has no
 * record here yet, so it is not enabled either; an outside MCP client is enabled only by the person's switch in the space (`client:use`, read by
 * the evaluator), and the Host's own Agent rounds (`agent:*`) always are. The person, the assistant, a task, a workflow, a site and the system
 * have nothing to enable.
 * A process that runs no supervisors (the CLI, a forwarding entry) finds no plugin enabled and refuses every plugin: that is intended, and
 * there is no fallback to another process's state or to stored records.
 */
export interface HostPermissionAnswersOptions {
  readonly bundledAccountEnabled?: (pluginId: string) => boolean;
  /** Synchronous lookup of authorized `workspaces.canonical_path` roots for a partition (or specific workspace id). */
  readonly workspaceRoots?: (partitionId: string, workspaceId?: string) => readonly string[];
  /** Synchronous lookup of whether an external MCP server is enabled in the Home/scope. */
  readonly mcpEnabled?: (serverId: string, scope: PermissionScope) => boolean;
}

const DIR_READ_PREFIX = capability.dirRead("");
const DIR_WRITE_PREFIX = capability.dirWrite("");
const PLUGIN_DIR_PREFIX = capability.pluginDir("");

function directoryIdOf(cap: string): string | undefined {
  if (cap.startsWith(DIR_WRITE_PREFIX)) return cap.slice(DIR_WRITE_PREFIX.length);
  if (cap.startsWith(DIR_READ_PREFIX)) return cap.slice(DIR_READ_PREFIX.length);
  return undefined;
}

/**
 * Synchronous read-only lookup of a partition's authorized `workspaces.canonical_path` rows in `<home>/projects/catalog.db` (`C-03`).
 * Returns `[]` when the catalog does not exist or cannot be queried (fail-closed).
 */
export function catalogWorkspaceRoots(home: string): (partitionId: string, workspaceId?: string) => readonly string[] {
  const catalogPath = join(home, "projects", "catalog.db");
  const outputsDirectory = join(homeKey(home), "outputs");
  return (partitionId, workspaceId) => {
    if (!existsSync(catalogPath)) return [];
    try {
      return readSqliteStore(catalogPath, db => listCatalogWorkspaceRoots(db, outputsDirectory, partitionId, workspaceId));
    } catch {
      return [];
    }
  };
}

/**
 * Synchronous lookup of whether an external MCP server is currently enabled in `home/home.db` (`P1-04`):
 * - Home connector MCP connections (`connector_connections`: `auth_method = 'mcp'`, `enabled = 1`, `removed_at IS NULL`, `disconnected_at IS NULL`)
 * - Partition-scoped external MCP servers (`outbound_mcp_state`: `kind = 'external_seen'`, `project_id = scope.partitionId`)
 * Fails closed (`false`) if `home.db` does not exist or cannot be queried.
 */
export function homeMcpEnabled(home: string): (serverId: string, scope: PermissionScope) => boolean {
  const key = homeKey(home);
  return (serverId, scope) => {
    if (!serverId || !existsSync(homeSqlitePath(key, "home"))) return false;
    try {
      return withHomeDatabase(key, PERMISSIONS_HOME_TABLES, ({ reader }) => {
        const hasConnectors = Boolean(reader.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'connector_connections'").get());
        if (hasConnectors) {
          const activeConnector = reader.prepare(
            "SELECT 1 FROM connector_connections WHERE connection_id = ? AND auth_method = 'mcp' AND enabled = 1 AND removed_at IS NULL AND disconnected_at IS NULL",
          ).get(serverId);
          if (activeConnector) return true;
        }
        if (scope.kind === "partition") {
          const hasOutbound = Boolean(reader.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'outbound_mcp_state'").get());
          if (hasOutbound) {
            const rows = reader.prepare(
              "SELECT payload_json FROM outbound_mcp_state WHERE kind = 'external_seen' AND project_id = ?",
            ).all(scope.partitionId) as Array<{ payload_json?: unknown }>;
            for (const row of rows) {
              if (typeof row.payload_json !== "string") continue;
              try {
                const parsed = JSON.parse(row.payload_json) as { tools?: Array<{ server?: unknown }> };
                if (Array.isArray(parsed.tools) && parsed.tools.some(tool => tool?.server === serverId)) return true;
              } catch { /* ignore malformed row */ }
            }
          }
        }
        return false;
      });
    } catch {
      return false;
    }
  };
}

export function hostPermissionAnswers(enabled: HostEnabledPlugins, options?: HostPermissionAnswersOptions): PermissionHost {
  // The Home supervisor runs only the platform's own surfaces (plugin studio, shelf), which no partition lists in `partition_plugins`; a
  // partition member taken out stops there and leaves that partition's supervisor's set, so the next question refuses it (C-09).
  const sets = (scope: PermissionScope) => scope.kind === "partition" ? [...enabled.partition(scope.partitionId), enabled.home()] : [enabled.home()];
  // A plugin the supervisor is starting now (switching it on included) is served for its own start: `grantsOf` answers it until the start
  // ends or is revoked (batch 113 P3).
  const serving = (scope: PermissionScope, pluginUuid: string) => sets(scope).filter((set): set is EnabledPlugins =>
    set !== undefined && (set.enabledPluginIds().includes(pluginUuid) || set.grantsOf(pluginUuid) !== undefined));
  const authorizedRoots = options?.workspaceRoots ?? (() => []);
  return {
    enabled: (subject: PermissionSubject, scope: PermissionScope, asked?: string) => {
      switch (subject.kind) {
        // The same for every row of a directory pass, so read once in it; outside a pass (a call's gate, a check before an effect) every time.
        case "plugin": return rememberInDirectoryPass(enabled, `${scope.kind === "partition" ? scope.partitionId : ""}\0${subject.pluginUuid}`,
          () => serving(scope, subject.pluginUuid).length > 0)
          // A Home integration worker has only its account port. Its lifecycle vouches for that service alone.
          || (asked === capability.service(PLUGIN_CONNECTIONS_PERMISSION) && options?.bundledAccountEnabled?.(subject.pluginUuid) === true);
        case "mcp": return options?.mcpEnabled ? options.mcpEnabled(subject.serverId, scope) : false;
        // The Host's own Agent rounds (`agent:<runtime>`) are the Host's, not an outside client: enabled wherever the round runs. An outside
        // client is enabled only by the person's switch in the space (`client:use`), which the evaluator reads (batch 113 BLIND-14).
        case "mcp_client": return subject.clientId.startsWith("agent:");
        default: return true;
      }
    },
    // A kind's manage permission (user decision 103): what the supervisor serving it here keeps in memory of its installation's grants, the
    // same answer its callers are issued with (`heldPermissions`); a plugin no supervisor serves here holds nothing. No store is read. A
    // platform service is not answered here: the permission service holds it as a stored grant (batch 113 P3).
    holdsPermission: (subject: PermissionSubject, scope: PermissionScope, permission: string) => subject.kind === "plugin"
      && serving(scope, subject.pluginUuid).some(set => {
        const manifest = set.manifest(subject.pluginUuid), grants = set.grantsOf(subject.pluginUuid);
        return manifest !== undefined && grants !== undefined && heldPermissions(manifest, grants).includes(permission);
      }),
    pathFloor: (request: PermissionCheckRequest): PermissionDenyFloor | undefined => {
      const resourcePath = request.resourcePath;
      if (resourcePath === undefined) return undefined;
      if (!isPlainRealPath(resourcePath)) return "C-03";
      if (!isDirectHuman(request.caller) && isCredentialPath(resourcePath)) return "C-03";
      if (request.capability.startsWith(PLUGIN_DIR_PREFIX)) {
        const root = request.capability.slice(PLUGIN_DIR_PREFIX.length);
        return isPlainRealPath(root) && isPathWithin(root, resourcePath) ? undefined : "C-03";
      }
      const dirId = directoryIdOf(request.capability);
      if (dirId !== undefined) {
        if (request.scope.kind !== "partition") return "C-03";
        const roots = authorizedRoots(request.scope.partitionId, dirId);
        return roots.some(root => isPlainRealPath(root) && isPathWithin(root, resourcePath)) ? undefined : "C-03";
      }
      if (request.scope.kind === "partition") {
        const roots = authorizedRoots(request.scope.partitionId);
        return roots.some(root => isPlainRealPath(root) && isPathWithin(root, resourcePath)) ? undefined : "C-03";
      }
      return undefined;
    },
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
      // A dangling link is not a missing name whose parent can authorize a future file.
      if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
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
  /** Outside clients waiting for the person to let them into the personal space (`S-mcp-personal-binding`). */
  readonly personalRequests: PersonalAccessRequests;
  /** Stops hearing Home releases; the Host calls it when it closes. */
  close(): void;
}

const activeHomePermissions = new Map<string, LocalPermissionService>();
const standaloneHomePermissions = new Map<string, { readonly service: LocalPermissionService; readonly invalidate: () => void }>();
const homeRevocationListeners = new Map<string, Set<(event: PermissionRevokedEvent) => void>>();

function dispatchHomePermissionRevoked(key: string, event: PermissionRevokedEvent): void {
  const listeners = homeRevocationListeners.get(key);
  if (!listeners || listeners.size === 0) return;
  for (const listener of [...listeners]) {
    try { listener(event); } catch { /* One revocation subscriber failing never blocks others (C-09). */ }
  }
}

/**
 * Subscribe to ALL committed permission revocations for `home` across active and standalone permission services (not limited to
 * `plugin:` subjects — covers `operate:computer`, `desktop_app:*`, `mcp_client:*`, `browser:*`, `space:*`, `plugin:*`, etc., `C-09`).
 */
export function onHomePermissionRevoked(home: string, listener: (event: PermissionRevokedEvent) => void): () => void {
  const key = homeKey(home);
  let set = homeRevocationListeners.get(key);
  if (!set) homeRevocationListeners.set(key, set = new Set());
  set.add(listener);
  return () => {
    const current = homeRevocationListeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) homeRevocationListeners.delete(key);
  };
}

/**
 * What a plugin's long-running platform service (a background execution, an Agent run, an image generation) re-checks its authority on:
 * every committed revocation in `home` and the end of the plugin's `activation` (stopped, disabled, uninstalled, its Home or project
 * closing). Event-driven, no timer (C-09); the returned function stops both subscriptions.
 */
export function onPluginAuthorityChanged(home: string, activation: PluginInstance | undefined, changed: () => void): () => void {
  const stopRevocations = onHomePermissionRevoked(home, () => changed()), stopActivation = onPluginActivationRevoked(activation, changed);
  return () => { stopRevocations(); stopActivation(); };
}

export function homeKey(home: string): string {
  const resolved = resolve(home);
  if (!existsSync(resolved)) return resolved;
  try { return realpathSync(resolved); } catch { return resolved; }
}

/** The active `UnifiedPermissionService` registered for `home` by its running Host, if any. */
export function activePermissionService(home: string): LocalPermissionService | undefined {
  return activeHomePermissions.get(homeKey(home));
}

/** Whether `home` either has an active Host permission service or an existing `home.db` file on disk. */
export function hasHomePermissionStore(home: string): boolean {
  const key = homeKey(home);
  return activeHomePermissions.has(key) || existsSync(homeSqlitePath(key, "home"));
}

/**
 * Resolves the Home's `LocalPermissionService` (`permission_grants` in `home.db`): uses the running Host's active service when
 * present, otherwise a shared per-Home standalone service backed by the same `home.db` table (invalidated on Home release/Host bind).
 */
export function homePermissionServiceFor(home: string): LocalPermissionService {
  const key = homeKey(home);
  const live = activeHomePermissions.get(key);
  if (live) return live;
  const cached = standaloneHomePermissions.get(key);
  if (cached) return cached.service;
  registerHomeTables(PERMISSIONS_HOME_TABLES);
  let markStale: (() => void) | undefined;
  const service = createPermissionService({
    database: work => withHomeDatabase(key, PERMISSIONS_HOME_TABLES, library => work(library.writer)),
    host: hostPermissionAnswers(
      { partition: () => [], home: () => undefined },
      { workspaceRoots: catalogWorkspaceRoots(key), mcpEnabled: homeMcpEnabled(key), bundledAccountEnabled: id => syncIntegrationRegistry(key)?.bundledAccountEnabled(id) === true },
    ),
    callEnded: onCallEnded,
    invalidations: (stale: () => void) => {
      markStale = stale;
      return onHeldHomeSqliteReleased(covers => { if (covers(key)) stale(); });
    },
  });
  service.onRevoked(event => {
    if (!event.capability.startsWith("delegation:")) dispatchHomePermissionRevoked(key, event);
  });
  standaloneHomePermissions.set(key, { service, invalidate: () => markStale?.() });
  return service;
}

/**
 * The Host's one permission service. With a Home its grants live in the Home's `permissions` table. A Host without a Home (the developer
 * door, a standalone review, a Home-less MCP server) holds nothing of the person's, so its grants live in a library of its own in memory
 * and end when the Host closes; every rule, default and floor is the same (batch 113 P 0a: one permission chain, whatever the Host).
 */
export function createHostPermissions(home: string | undefined, enabled: HostEnabledPlugins, options?: { readonly register?: boolean } & HostPermissionAnswersOptions): HostPermissions {
  let stop: (() => void) | undefined;
  let stopCallEnded: (() => void) | undefined;
  const memory = home ? undefined : memoryPermissionDatabase();
  const hostOptions: HostPermissionAnswersOptions = {
    bundledAccountEnabled: home ? id => syncIntegrationRegistry(home)?.bundledAccountEnabled(id) === true : undefined,
    workspaceRoots: options?.workspaceRoots ?? (home ? catalogWorkspaceRoots(home) : undefined),
    mcpEnabled: options?.mcpEnabled ?? (home ? homeMcpEnabled(home) : undefined),
  };
  const service = createPermissionService({
    database: memory ? memory.database : work => withHomeDatabase(home!, PERMISSIONS_HOME_TABLES, library => work(library.writer)),
    host: hostPermissionAnswers(enabled, hostOptions),
    callEnded: ended => {
      stopCallEnded = onCallEnded(ended);
      return stopCallEnded;
    },
    ...home ? { invalidations: (stale: () => void) => {
      stop = onHeldHomeSqliteReleased(covers => { if (covers(home)) stale(); });
      return stop;
    } } : {},
  });
  const key = home ? homeKey(home) : undefined;
  // The platform services a plugin uses only on a stored allow ask this one service at every call (`StoredServiceAllows`).
  const storedAllows = createStoredServiceAllows(service);
  const stopAborts = service.onRevoked(event => {
    // Per-session `delegation:*` transitions belong to `WorkDelegationStore`'s own `onRevoked` listener, not Host-wide aborts.
    if (event.capability.startsWith("delegation:")) return;
    if (event.subjectKey.startsWith("plugin:")) {
      const plugin = event.subjectKey.slice("plugin:".length);
      // The plugin's grant to refresh its pages in that scope ends with it (X1), and so does every call it has open (C-09).
      if (home) pluginPagesFor(home).revokeRefresh(plugin, event.scopeKey === "home" ? null : event.scopeKey.slice("partition:".length));
      abortPluginActivationCalls(plugin, pluginErrors.grant_denied("插件的授权已撤销"), event);
      // A stored service allow turned off or revoked also ends what keeps running on it in that space (a terminal's program, C-09).
      if (event.capability.startsWith("service:")) storedAllows.end(event);
    }
    // Broadcast ALL revocations (desktop/browser/MCP/space/plugin) to Home-level live subscribers (`C-09`).
    if (key) dispatchHomePermissionRevoked(key, event);
  });
  // A Home's folder switches are read through this service while it is open (D-10); a service with no Home has none.
  const unbindDirectories = home ? bindHomeDirectoryAccess(home, service) : () => {};
  const registered = Boolean(home && options?.register !== false);
  if (registered && key) {
    activeHomePermissions.set(key, service);
    standaloneHomePermissions.get(key)?.invalidate();
  }
  const close = () => {
    if (registered && key && activeHomePermissions.get(key) === service) {
      activeHomePermissions.delete(key);
      standaloneHomePermissions.get(key)?.invalidate();
    }
    storedAllows.close();
    unbindDirectories();
    stopAborts();
    stopCallEnded?.();
    stopCallEnded = undefined;
    stop?.();
    stop = undefined;
    memory?.close();
  };
  return { service, storedAllows, personalRequests: createPersonalAccessRequests(), close };
}

/**
 * The Host's answer to "may this plugin use this platform service?" (batch 113 P3), for the Runtime of one space (a partition, or the Home
 * when `projectId` is null): the permission service's `service:<permission>` under the effect the Host's service table gives it, and nothing
 * else. Reading and ordinary writing pass for an enabled plugin of the space; running a command or a local tool, or sending out, passes only
 * on the lasting allow the person's install, enable or add recorded (`recordInstallConsent`). A disabled or revoked plugin is refused (C-09);
 * only `allow` lets it through, and a Host without a permission service refuses.
 */
export function servicePermission(service: () => UnifiedPermissionService | undefined, projectId: string | null): (record: { readonly plugin_id: string; readonly grants: readonly string[] }, permission: string, use?: { readonly read?: true }) => boolean {
  const space = projectId ? spaceOf(projectId) : null;
  return (record, permission, use) => {
    const permissions = service();
    if (!permissions) return false;
    const effect = hostServiceEffect(permission);
    if (effect === undefined) {
      // Non-table permissions (e.g. `actions:delegate`, `network:*`, `secret:*`, plugin-owned permissions): only what the installation was
      // installed with (what its Manifest declares; nothing changes it between installs), and then the permission service, so a
      // disabled or revoked plugin (`C-09`) and the person's switch (an explicit deny) are never bypassed.
      if (!record.grants.includes(permission)) return false;
      const principal = { kind: "plugin", plugin_uuid: record.plugin_id } as const;
      const ask = (scope: PermissionScope) => permissions.check({
        scope,
        subject: { kind: "plugin", pluginUuid: record.plugin_id },
        caller: { principal, project_id: space },
        capability: capability.service(permission),
        effect: "read",
      });
      const decision = ask(space ? { kind: "partition", partitionId: space } : { kind: "home" });
      if (decision.verdict === "allow" || space === null) return decision.verdict === "allow";
      return !(decision.verdict === "deny" && decision.reasonKey === "permissions.deny.explicit") && ask({ kind: "home" }).verdict === "allow";
    }
    // A pure read of a sending service is asked as a read; the permission service decides that too (`holdsService`'s `use`).
    return holdsService(permissions, record.plugin_id, space, permission, effect, use?.read ? "read" : undefined);
  };
}

type ActionPermissionService = Pick<UnifiedPermissionService, "check"> & Partial<Pick<UnifiedPermissionService, "holdsService">>;

/** The permission service's one answer for a platform service (`UnifiedPermissionService.holdsService`), under the effect the Host's service table gives it. */
const holdsService = (permissions: ActionPermissionService, pluginUuid: string, space: string | null, permission: string, effect: NonNullable<ReturnType<typeof hostServiceEffect>>, use?: "read") =>
  permissions.holdsService?.({ plugin_uuid: pluginUuid, space, permission, effect: serviceEffectClass(effect), ...(use ? { use } : {}) }) === true;

/**
 * Whether this plugin is refused the platform service outright: the person turned it off for it (an explicit deny in the space, or in the
 * Home), or the plugin is not enabled there any more, stopped or removed (C-09). What a plugin that only hands on the person's own act in the
 * Host's trusted UI is asked (统筹 12-05 option 1: it spends nothing of its own, so nothing is asked of its holding).
 */
function refusedTo(permissions: ActionPermissionService, pluginUuid: string, space: string | null, permission: string, effect: NonNullable<ReturnType<typeof hostServiceEffect>>): boolean {
  const principal = { kind: "plugin", plugin_uuid: pluginUuid } as const;
  const ask = (scope: { kind: "home" } | { kind: "partition"; partitionId: string }) =>
    permissions.check({ scope, subject: permissionSubjectOf(principal), caller: { principal, project_id: space }, capability: capability.service(permission), effect: serviceEffectClass(effect) });
  const explicit = (decision: ReturnType<UnifiedPermissionService["check"]>) => decision.verdict === "deny" && decision.reasonKey === "permissions.deny.explicit";
  const here = ask(space ? { kind: "partition", partitionId: space } : { kind: "home" });
  if (explicit(here) || (here.verdict === "deny" && here.floorId === "C-09")) return true;
  return space !== null && explicit(ask({ kind: "home" }));
}

/**
 * Whether the person turned `permission` off for this plugin: an explicit deny of `service:<permission>` in the space (a partition, or the
 * Home when `projectId` is null), or in the Home. For a plugin answered while it does not run (a dormant partition member read by passive
 * sync), whose enablement its membership answers instead (C-09); everything running asks `servicePermission`. A Host without a permission
 * service answers yes, so nothing passes on its absence.
 */
export function serviceSwitchedOff(service: () => UnifiedPermissionService | undefined, pluginUuid: string, projectId: string | null, permission: string): boolean {
  const permissions = service();
  if (!permissions) return true;
  const space = projectId ? spaceOf(projectId) : null, principal = { kind: "plugin", plugin_uuid: pluginUuid } as const;
  const effect = hostServiceEffect(permission);
  const ask = (scope: PermissionScope) => permissions.check({ scope, subject: permissionSubjectOf(principal), caller: { principal, project_id: space },
    capability: capability.service(permission), effect: effect === undefined ? "read" : serviceEffectClass(effect) });
  const explicit = (decision: ReturnType<UnifiedPermissionService["check"]>) => decision.verdict === "deny" && decision.reasonKey === "permissions.deny.explicit";
  return explicit(ask(space ? { kind: "partition", partitionId: space } : { kind: "home" })) || (space !== null && explicit(ask({ kind: "home" })));
}

/** What of an action the question needs: which action, its effect, the space it belongs to, and the permissions it names. */
type ActionAsked = Pick<ActionDefinition, "capability_id"> & { readonly action: Pick<ActionDefinition["action"], "effect" | "space" | "permissions" | "explicit_plugin_permissions"> };

/**
 * The Host's answer for the originating plugin and the ones that delegated the call, used for discovery, dispatch and effects. A plugin's
 * own actions need no second check here: the provider's availability already reads its installation's
 * grants. Any other provider's action is the permission service's `action:<capability_id>` under the action's effect, so an enabled plugin
 * reaches another in its own space by default and a disabled, removed or revoked one does not (C-09). Only `allow` lets it through; a prompt,
 * a refusal, or a Host without a permission service is a refusal.
 *
 * It is asked in the space the action belongs to: the Home (`space: "home"`: the person's connected accounts and their settings, web search
 * with them, the Shelf, placement, the Assistant's delegations), where only a Home-level plugin is enabled; the person's own (`space: "personal"`: their Assistant's rules and timed rounds, their
 * judgment rules, their plugin drafts) in the personal space, where only a plugin enabled there is served and a plugin of any other space is
 * refused, ticked or not (C-11, C-09); any other action in the space the caller works in (its partition, or the Home when it works in none).
 *
 * An action that names a held platform service (running a command or a local tool, sending out, using the person's connected account or key)
 * would use it on the calling plugin's behalf: the provider's own holding does not lend it out (P3, rows 22 and 24). So a plugin calling as
 * itself must hold each such service, as the stored allow its install, enable or add recorded, as if it used the service directly, and so must
 * every plugin whose call it is made inside (the whole outer chain). A person's act in the Host's trusted UI that a plugin only hands on (its
 * action directory), proven by the Host as a direct entry (`delegated_from_person`), is the person's own: each plugin it passed through is
 * refused only if the person turned the service off for it or it is not enabled any more (统筹 12-05 option 1: no plugin re-declares what
 * the target names, AGENTS.md); without that proof the plugins must hold the service themselves. A scene's run, or a call a plugin's own page
 * set off (`setOffByPluginPage`: the Host cannot prove the person clicked there) is no such act: the plugins it passes through are asked
 * as for a plugin's own call, each needing a held service's stored allow (统筹 12-05 security review).
 */
export function actionPermission(service: () => ActionPermissionService | undefined): (caller: ActionCallContext, definition: ActionAsked, provider: ActionProvider) => boolean {
  return (caller, definition, provider) => {
    const principal = caller.principal;
    const plugin = principal?.kind === "plugin" ? principal.plugin_uuid : undefined;
    const pagePlugin = setOffByPluginPage(caller);
    // The plugins this call passes through besides its principal: the one whose action directory handed it on (`delegated_by`), the
    // plugin page that set it off (`setOffByPluginPage`), and the ones whose running actions it is made inside (`enclosing_plugins`).
    // Each is asked about what the action names (C-11: only narrows).
    const through = [...new Set([caller.delegated_by, ...(caller.enclosing_plugins ?? [])])]
      .filter((id): id is string => id !== undefined && id !== plugin && id !== provider.plugin_id);
    const pageOutsideProvider = pagePlugin !== undefined && pagePlugin !== plugin && pagePlugin !== provider.plugin_id ? pagePlugin : undefined;
    if (plugin === undefined) {
      // This port answers a plugin's own call and a call a plugin handed on (`delegated_by`). Any other call (a person's, an Agent's or a
      // workflow's own, even one that names outer plugins, which the Host never builds) is not one it answers for, so it is refused (PW-7).
      if (caller.delegated_by === undefined) return false;
      // Handed on: the original caller's to hold, asked here only of the plugins it passes through. Handed back into the delegating plugin's
      // own actions (its scene, its page through its directory) there is no other plugin to ask: the caller's own permissions decide (C-11).
      if (through.length === 0 && pageOutsideProvider === undefined) return true;
    }
    const own = plugin !== undefined && provider.plugin_id === plugin;
    if (own && through.length === 0 && pageOutsideProvider === undefined) return true;
    const permissions = service();
    if (!permissions) return false;
    const space = caller.project_id ? spaceOf(caller.project_id) : null;
    // Every platform service the action names is asked of each plugin the call passes through (C-09, C-11; 统筹 12-05 security review).
    // The person's act in a trusted Host entry uses their authority. Any other call needs each intermediary's own live service grants.
    const askedOf = [...new Set([...(plugin !== undefined && !own ? [plugin] : []), ...(pageOutsideProvider ? [pageOutsideProvider] : []), ...through])];
    const personsOwnAct = principal?.kind === "human" && pagePlugin === undefined && caller.scene_binding === undefined
      && caller.delegated_from_person === true;
    for (const permission of definition.action.permissions) {
      const effect = hostServiceEffect(permission);
      if (effect === undefined) continue;
      if (personsOwnAct ? askedOf.some(pluginUuid => refusedTo(permissions, pluginUuid, space, permission, effect))
        : askedOf.some(pluginUuid => !holdsService(permissions, pluginUuid, space, permission, effect))) return false;
    }
    // Explicit plugin permissions (Decision 87 A2 / U-01) apply even when the person initiated the call. Every other delegation also
    // needs a live decision on the target's effect under each intermediary's own identity (C-08, C-09, C-11). A plugin's own call (S-43)
    // is a new call of the target: the plugins whose calls it was made inside answer for the services it would spend (above), not for
    // the target, which is judged for the calling plugin and any plugin that handed it on (S-73 PW-4).
    const requiredPermissions = definition.action.explicit_plugin_permissions?.length ? definition.action.explicit_plugin_permissions : undefined;
    if (personsOwnAct && !requiredPermissions) return true;
    const enclosingOnly = new Set((caller.enclosing_plugins ?? []).filter(id => id !== caller.delegated_by && id !== pageOutsideProvider));
    const judged = plugin !== undefined && !requiredPermissions ? askedOf.filter(pluginUuid => !enclosingOnly.has(pluginUuid)) : askedOf;
    if (judged.length === 0) return true;
    // Decision 88 D4 (user 2026-12-08): personal-space assets exempt person and AI (assistant, workflow, MCP) and gate only plugins,
    // delegated to the single authoritative UPS policy (`personalSpacePluginAllowed`, mode `"own_space_only"`).
    if (definition.action.space === "personal"
      && !judged.every(pluginUuid => personalSpacePluginAllowed(permissions, { pluginUuid, projectId: space, callId: caller.call_id }, definition.capability_id, "own_space_only"))) {
      return false;
    }
    // The person's Home-wide things (`space: "home"`) are asked in the Home scope, where only a Home-level plugin is enabled (C-09). An Agent
    // round a plugin started reaches them on the Agent's own grant; the originating plugin narrows it by its live decision in the space it
    // runs in (enabled there, not turned off for it, holding what the action requires), never by a Home membership it cannot have (S-37, S-15).
    const agentRound = plugin !== undefined && caller.audience === "agent";
    const target = definition.action.space === "personal" ? PERSONAL_SPACE_PROJECT_ID : definition.action.space === "home" && !agentRound ? null : space;
    // A directory asks every row: within one pass the same question is answered once. A check before an effect runs outside any pass and asks afresh.
    const requiredKey = requiredPermissions ? requiredPermissions.join(",") : "";
    const checkedEffect = personsOwnAct && isIrreversible(definition.action.effect) ? "read" : definition.action.effect;
    return judged.every(pluginUuid => {
      const asPlugin = { kind: "plugin", plugin_uuid: pluginUuid } as const;
      return rememberInDirectoryPass(permissions, `action\0${pluginUuid}\0${space ?? ""}\0${target ?? ""}\0${definition.capability_id}\0${checkedEffect}\0${requiredKey}\0${caller.call_id ?? ""}`,
        () => permissions.check({
          scope: target ? { kind: "partition", partitionId: target } : { kind: "home" },
          subject: permissionSubjectOf(asPlugin),
          caller: { principal: asPlugin, project_id: space, call_id: caller.call_id },
          capability: capability.action(definition.capability_id),
          effect: checkedEffect,
          ...(requiredPermissions ? { requiredPermissions } : {}),
        }).verdict === "allow");
    });
  };
}

/**
 * The person's agreement when they install, enable or add a plugin in a space (install means grant, user decision 2026-11-28), kept as lasting
 * allows under the plugin's UUID: its own use of this computer's files or network (Manifest `local_access`, spec §3.4) in the Home scope, and
 * each platform service of `needsStoredAllow` its Manifest declares, the ones that run a command or a local tool or send out (batch 113 P3).
 * A service that reaches this computer itself is kept in the Home scope, any other in the space; for a Home-level plugin (`partitionId` null:
 * it runs in the Home and serves every space) every item is kept in the Home scope, where its Runtime asks. Only an item with no record yet is
 * written: an item the person turned off keeps its deny, and an allow it already has stays as it is, so enabling again neither asks again nor
 * turns a revocation back on.
 */
export async function recordInstallConsent(service: UnifiedPermissionService, manifest: Pick<PluginManifest, "plugin_uuid" | "permissions"> & Partial<Pick<PluginManifest, "local_access" | "supersedes">>,
  partitionId: string | null, caller: PermissionCaller, needsStoredAllow: readonly string[] = HELD_SERVICES): Promise<void> {
  const home: PermissionScope = { kind: "home" }, space: PermissionScope = partitionId === null ? home : { kind: "partition", partitionId: spaceOf(partitionId) };
  const subjectKey = pluginSubjectKey(manifest.plugin_uuid), declared = manifest.local_access;
  const items: Array<readonly [PermissionScope, string]> = [
    ...(declared?.files ? [[home, capability.localFiles] as const] : []),
    ...(declared?.network ? [[home, capability.localNetwork] as const] : []),
    ...(manifest.supersedes && isPluginUuid(manifest.supersedes) && manifest.supersedes !== manifest.plugin_uuid
      ? [[space, capability.readPredecessor(manifest.supersedes)] as const] : []),
    ...[...new Set(manifest.permissions.map(entry => entry.permission))].filter(permission => needsStoredAllow.includes(permission))
      .map(permission => [THIS_COMPUTER_SERVICES.includes(permission) ? home : space, capability.service(permission)] as const),
  ];
  // The ledger is read as the person whose agreement this records: only the person reads the permission list (C-11).
  const reader: ActionCallContext = { ...caller, actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", permissions: [] };
  for (const [scope, item] of items) {
    const held = await service.listGrants(reader, { scopeKey: permissionScopeKey(scope), subjectKey, capabilityPrefix: item }, { page_size: 10 });
    if (held.items.some(row => row.capability === item)) continue;
    await service.recordActionGrant(caller, { scope, subjectKey, capability: item, source: "install_consent" });
  }
}

const PREDECESSOR_CAPABILITY_PREFIX = "plugin:read-predecessor:";

/**
 * Lasting permission capabilities a successor plugin's Manifest declares, used as the C-11 intersection ceiling when copying grants from a
 * predecessor (`supersedes`, S14). Never includes `plugin:read-predecessor:*` (C-10).
 */
export function declaredPluginCapabilities(manifest: Pick<PluginManifest, "permissions"> & Partial<Pick<PluginManifest, "local_access">>): readonly string[] {
  const declared = new Set<string>();
  if (manifest.local_access?.files) declared.add(capability.localFiles);
  if (manifest.local_access?.network) declared.add(capability.localNetwork);
  for (const entry of manifest.permissions) declared.add(capability.service(entry.permission));
  return [...declared];
}

async function listAllSubjectGrants(service: UnifiedPermissionService, reader: ActionCallContext, subjectKey: string): Promise<PermissionGrantRecord[]> {
  const rows: PermissionGrantRecord[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await service.listGrants(reader, { subjectKey }, { page_size: 200, ...(cursor ? { cursor } : {}) });
    rows.push(...page.items);
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  return rows;
}

/** Whether the predecessor holds at least one lasting allow that intersects the successor's declared capabilities (S14 preview). */
export async function hasInheritablePredecessorGrants(service: UnifiedPermissionService,
  manifest: Pick<PluginManifest, "plugin_uuid" | "permissions"> & Partial<Pick<PluginManifest, "local_access" | "supersedes">>,
  caller: PermissionCaller): Promise<boolean> {
  if (!manifest.supersedes || !isPluginUuid(manifest.supersedes) || manifest.supersedes === manifest.plugin_uuid) return false;
  const allowed = new Set(declaredPluginCapabilities(manifest));
  if (allowed.size === 0) return false;
  const reader: ActionCallContext = { ...caller, actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", permissions: [] };
  const rows = await listAllSubjectGrants(service, reader, pluginSubjectKey(manifest.supersedes));
  return rows.some(row => row.effect === "allow" && !row.capability.startsWith(PREDECESSOR_CAPABILITY_PREFIX) && allowed.has(row.capability));
}

/**
 * Copies a predecessor plugin's lasting grants to its successor when the person opts in at install (`supersedes`, S14):
 * - C-05: Only a human caller may copy grants (enforced by `recordGrant` / `listGrants`).
 * - C-11: Copied `allow`s are strictly intersected with `declaredPluginCapabilities(manifest)`; never widens beyond the new Manifest.
 * - C-10: Never copies `plugin:read-predecessor:*` grants across generations.
 * - C-09: Carries over predecessor `deny`s and never lifts a `deny` the successor already holds.
 */
export async function inheritPredecessorGrants(service: UnifiedPermissionService,
  manifest: Pick<PluginManifest, "plugin_uuid" | "permissions"> & Partial<Pick<PluginManifest, "local_access" | "supersedes">>,
  caller: PermissionCaller): Promise<number> {
  if (!manifest.supersedes || !isPluginUuid(manifest.supersedes) || manifest.supersedes === manifest.plugin_uuid) return 0;
  const declared = new Set(declaredPluginCapabilities(manifest));
  const reader: ActionCallContext = { ...caller, actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", permissions: [] };
  const sourceRows = await listAllSubjectGrants(service, reader, pluginSubjectKey(manifest.supersedes));
  if (sourceRows.length === 0) return 0;
  const targetSubject = pluginSubjectKey(manifest.plugin_uuid);
  const existingTarget = await listAllSubjectGrants(service, reader, targetSubject);
  const targetDenies = new Set(existingTarget.filter(row => row.effect === "deny").map(row => `${permissionScopeKey(row.scope)}\0${row.capability}`));
  const targetAllows = new Set(existingTarget.filter(row => row.effect === "allow").map(row => `${permissionScopeKey(row.scope)}\0${row.capability}`));
  let copied = 0;
  // Copy denies first so no copied allow can precede or lift a deny.
  for (const row of sourceRows) {
    if (row.capability.startsWith(PREDECESSOR_CAPABILITY_PREFIX)) continue;
    const key = `${permissionScopeKey(row.scope)}\0${row.capability}`;
    if (row.effect === "deny") {
      if (targetDenies.has(key)) continue;
      await service.recordGrant(caller, {
        scope: row.scope, subjectKey: targetSubject, capability: row.capability,
        origin: row.origin, effect: "deny",
        ...(row.source ? { source: row.source } : {}),
        ...(row.subjectLabel ? { subjectLabel: row.subjectLabel } : {}),
        ...(row.coverage ? { coverage: row.coverage } : {}),
      });
      targetDenies.add(key);
      copied += 1;
    }
  }
  for (const row of sourceRows) {
    if (row.effect !== "allow" || row.capability.startsWith(PREDECESSOR_CAPABILITY_PREFIX)) continue;
    if (!declared.has(row.capability)) continue;
    const key = `${permissionScopeKey(row.scope)}\0${row.capability}`;
    if (targetDenies.has(key) || targetAllows.has(key)) continue;
    await service.recordGrant(caller, {
      scope: row.scope, subjectKey: targetSubject, capability: row.capability,
      origin: row.origin, effect: "allow",
      ...(row.source ? { source: row.source } : {}),
      ...(row.subjectLabel ? { subjectLabel: row.subjectLabel } : {}),
      ...(row.coverage ? { coverage: row.coverage } : {}),
    });
    targetAllows.add(key);
    copied += 1;
  }
  return copied;
}

/**
 * The person's agreement to the shipped plugins a step only they or trusted setup reach turned on in a space (决定 70 行为即授权, batch 113
 * P3, 统筹 12-05 ruling, not the user's words): each by its registered Manifest, through `recordInstallConsent`, so only what has no record yet
 * is written and an allow or refusal already there stays (C-09). A key that names no shipped plugin records nothing.
 */
export async function recordShippedEnabledConsent(service: UnifiedPermissionService, partitionId: string, pluginKeys: readonly string[]): Promise<void> {
  const caller: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: partitionId };
  for (const key of pluginKeys) {
    const manifest = (builtinPluginByProjectKey(key) ?? builtinPluginByManifestId(key))?.manifest;
    if (manifest) await recordInstallConsent(service, manifest, partitionId, caller);
  }
}

/**
 * The Home's enable step for its Home-level plugins (口径（二十四）: what a plugin agreed to at install is recorded by one general step; a shipped
 * plugin's is recorded by the step that turns it on): a Home plugin the Home starts for the first time, a shipped one included, is the person's
 * agreement to what its Manifest declares that runs a command or sends out, kept in the Home scope through `recordInstallConsent`. Every
 * Home-level plugin is recorded the same way, by its own Manifest; only items with no record yet are written, so one the person turned off stays
 * off (C-09). Only the Host's own Home start calls this: no action, page or MCP tool reaches it.
 */
export async function recordHomeEnabledConsent(service: UnifiedPermissionService, manifests: readonly PluginManifest[]): Promise<void> {
  const caller: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: null };
  for (const manifest of manifests) await recordInstallConsent(service, manifest, null, caller);
}

/**
 * The same, for an entry that runs with no Host of this Home in its process: the command line making or rebuilding the sample project when no
 * Molis Work is running (`molis-work demo … --confirm`, whose running-Host path goes through the settings entry instead). The Home's permission
 * library is opened for this write and let go; the next Host reads it when it starts.
 */
export async function recordShippedEnabledConsentAtHome(home: string, partitionId: string, pluginKeys: readonly string[]): Promise<void> {
  const live = activePermissionService(home);
  if (live) {
    await recordShippedEnabledConsent(live, partitionId, pluginKeys);
    return;
  }
  const permissions = createHostPermissions(home, hostEnabledPlugins({ projects: { openRuntimes: () => [] }, shelf: () => undefined }), { register: false });
  try { await recordShippedEnabledConsent(permissions.service, partitionId, pluginKeys); } finally { permissions.close(); }
}
