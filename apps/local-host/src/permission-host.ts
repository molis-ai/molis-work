import { projectAccessFor } from "./team-project-scope.js";
import { isPreinstalledRecord } from "./preinstalled-packages.js";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { ActionError, asksNobody, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, pluginsBehind, wasSetOffByItself, type ActionCallContext, type ActionDefinition, type ActionProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { ASSET_MANAGE_PERMISSIONS, capability, isDirectHuman, isHostAgentClient, isAskedEachUse, permissionScopeForProject, permissionScopeKey, permissionSubjectOf, type EffectClass, type PermissionCaller, type PermissionCheckRequest, type PermissionDecision, type PermissionDenyFloor, type PermissionGrantRecord, type PermissionScope, type PermissionSubject, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginErrors, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ClosedPluginPermission } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { isPluginUuid, pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { abortPluginActivationCalls, onPluginActivationRevoked, type PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import { mcpServerEnabled } from "@molis-ai/molis-work-service-connectors";
import { createPermissionService, memoryPermissionDatabase, PERMISSIONS_HOME_TABLES, personalSpacePluginAllowed, THEIR_OWN_SERVICES, THIS_COMPUTER_SERVICES, type LocalPermissionService, type PermissionHost, type PermissionSyncOp, declaredAndHeld } from "@molis-ai/molis-work-service-permissions";
import { onCallEnded, rememberInDirectoryPass } from "@molis-ai/molis-work-kernel";
import { homeKey, resolveHomeDirectory, homeSqlitePath, isPathWithin, onHeldHomeSqliteReleased, registerHomeTables, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { catalogWorkspaceRoots } from "./catalog-lookup.js";
import { bindHomeDirectoryAccess } from "./directory-access.js";
import { createPersonalAccessRequests, type PersonalAccessRequests } from "./personal-space.js";
import { recordedPublishing } from "./publishing-record.js";
import { activeIssuedPluginCallers, heldPermissions } from "./plugin-callers.js";
import { declaredByCaller, DECLARED_SERVICES, HELD_SERVICES, hostServiceEffect, serviceEffectClass } from "./plugin-callers.js";
import { currentProjectPluginPlatforms } from "./project-plugin-state.js";
import { installedPluginDeclarations, type PluginDeclaration } from "./effective-plugin-manifests.js";
import { setOffByPluginPage } from "./plugin-callers.js";
import { createStoredServiceAllows, type StoredServiceAllows } from "./plugin-callers.js";
import { registerHomePermissionServiceReader } from "./home-plugin-store.js";
import { recordGrantChanges } from "./observation-grants.js";
import { invalidateExecutorOffers } from "./executor-offers.js";
import { homeBinding, homeListeners } from "@molis-ai/molis-work-host-base";
import type { LocalProjectDatabase } from "./project-database-schema.js";

/**
 * A supervisor's in-memory set of the plugins it counts as enabled (active, not revoked, not blocked), and for each of them its Manifest and
 * what its installation was granted.
 */
export interface EnabledPlugins {
  /** With `only`, the caller looks for that one plugin: an implementation may leave out every other, and answers for it from the same memory. */
  enabledPluginIds(only?: string): readonly string[];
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
        // Asked about one plugin, the supervisors are asked about that one, not about every plugin with a live caller.
        enabledPluginIds: only => only !== undefined && !unmanaged(only) ? []
          : activeIssuedPluginCallers(partitionId, only === undefined ? unmanaged : id => id === only).map(item => item.plugin_id),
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
  readonly projectAllows?: PermissionHost["projectAllows"];
  /** Synchronous lookup of authorized `workspaces.canonical_path` roots for a partition (or specific workspace id). */
  readonly workspaceRoots?: (partitionId: string, workspaceId?: string) => readonly string[];
  /** Synchronous lookup of whether an external MCP server is enabled in the Home/scope. */
  readonly mcpEnabled?: (serverId: string, scope: PermissionScope) => boolean;
  /** What the personal space records it published to a project (batch 111-1); without it no asset read is given to one. */
  readonly publishing?: PermissionHost["publishing"];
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
 * Read linked workspace roots from `<home>/projects/catalog.db` (C-03). A scoped permission check fails closed on a catalog error.
 * The unscoped Linux sandbox lookup propagates errors so a failed lookup cannot start a worker without the masks.
 */

/** Whether an external MCP server is switched on in this Home, or in the scope's project (`P1-04`). Fails closed when `home.db` is missing or cannot be read. */
export function homeMcpEnabled(home: string): (serverId: string, scope: PermissionScope) => boolean {
  const key = homeKey(home);
  return (serverId, scope) => {
    if (!serverId || !existsSync(homeSqlitePath(key, "home"))) return false;
    try {
      return withHomeDatabase(key, PERMISSIONS_HOME_TABLES, ({ reader }) =>
        mcpServerEnabled(reader, serverId, scope.kind === "partition" ? scope.partitionId : undefined));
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
    set !== undefined && (set.enabledPluginIds(pluginUuid).includes(pluginUuid) || set.grantsOf(pluginUuid) !== undefined));
  const authorizedRoots = options?.workspaceRoots ?? (() => []);
  return {
    ...(options?.projectAllows ? { projectAllows: options.projectAllows } : {}),
    ...(options?.publishing ? { publishing: options.publishing } : {}),
    enabled: (subject: PermissionSubject, scope: PermissionScope) => {
      switch (subject.kind) {
        // The same for every row of a directory pass, so read once in it; outside a pass (a call's gate, a check before an effect) every time.
        case "plugin": return rememberInDirectoryPass(enabled, `${scope.kind === "partition" ? scope.partitionId : ""}\0${subject.pluginUuid}`,
          () => serving(scope, subject.pluginUuid).length > 0);
        case "mcp": return options?.mcpEnabled ? options.mcpEnabled(subject.serverId, scope) : false;
        // The Host's own Agent rounds (`agent:<runtime>`) are the Host's, not an outside client: enabled wherever the round runs. An outside
        // client is enabled only by the person's switch in the space (`client:use`), which the evaluator reads (batch 113 BLIND-14).
        case "mcp_client": return isHostAgentClient(subject.clientId);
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
 * grant of a plugin the person revokes ends the calls that plugin has under way at once, in every project of that Home (C-09); its next calls are checked anew.
 */
export interface HostPermissions {
  readonly service: LocalPermissionService;
  /** The stored service allows on `service` (terminal, local tools): the Host's plugin services are given it through the Home they run in. */
  readonly storedAllows: StoredServiceAllows;
  /** Outside clients waiting for the person to let them into the personal space (`S-mcp-personal-binding`). */
  readonly personalRequests: PersonalAccessRequests;
  /** Stops hearing Home releases; the Host calls it when it closes. */
  close(): void;
}

const activeHomePermissions = homeBinding<LocalPermissionService>("permissions");
// Used where no Host serves the Home (the CLI, an MCP call), so it outlives a Host (user decision 2026-12-21).
const standaloneHomePermissions = homeBinding<{ readonly service: LocalPermissionService; readonly invalidate: () => void }>("standalone-permissions", { lifetime: "process" });
type RevocationListener = Parameters<UnifiedPermissionService["onRevoked"]>[0];
// A subscription leaves with its subscriber, never with a Host: one still listening must hear every revocation (C-09).
const homeRevocationListeners = homeListeners<RevocationListener>("permission-revocation-listeners");

function dispatchHomePermissionRevoked(key: string, ...notice: Parameters<RevocationListener>): void {
  invalidateExecutorOffers(key);
  for (const listener of homeRevocationListeners.of(key)) {
    try { listener(...notice); } catch { /* One revocation subscriber failing never blocks others (C-09). */ }
  }
}

/**
 * Subscribe to ALL committed permission revocations for `home` across active and standalone permission services (not limited to
 * `plugin:` subjects — covers `operate:computer`, `desktop_app:*`, `mcp_client:*`, `browser:*`, `space:*`, `plugin:*`, etc., `C-09`).
 */
export function onHomePermissionRevoked(home: string, listener: RevocationListener): () => void {
  return homeRevocationListeners.add(home, listener);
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

/** The active `UnifiedPermissionService` registered for `home` by its running Host, if any. */
export function activePermissionService(home: string): LocalPermissionService | undefined {
  return activeHomePermissions.get(home);
}
registerHomePermissionServiceReader(homePermissionServiceFor);

/** Whether `home` either has an active Host permission service or an existing `home.db` file on disk. */
export function hasHomePermissionStore(home: string): boolean {
  return activeHomePermissions.get(home) !== undefined || existsSync(homeSqlitePath(homeKey(home), "home"));
}

/**
 * Resolves the Home's `LocalPermissionService` (`permission_grants` in `home.db`): uses the running Host's active service when
 * present, otherwise a shared per-Home standalone service backed by the same `home.db` table (invalidated on Home release/Host bind).
 */
export function homePermissionServiceFor(home: string): LocalPermissionService {
  const key = homeKey(home);
  const live = activeHomePermissions.get(home);
  if (live) return live;
  const cached = standaloneHomePermissions.get(home);
  if (cached) return cached.service;
  registerHomeTables(PERMISSIONS_HOME_TABLES);
  const directory = resolveHomeDirectory(home);
  let markStale: (() => void) | undefined;
  const service = createPermissionService({
    database: work => withHomeDatabase(key, PERMISSIONS_HOME_TABLES, library => work(library.writer)),
    host: hostPermissionAnswers(
      { partition: () => [], home: () => undefined },
      { projectAllows: projectAccessFor(directory), workspaceRoots: catalogWorkspaceRoots(directory), mcpEnabled: homeMcpEnabled(directory) },
    ),
    callEnded: onCallEnded,
    invalidations: (stale: () => void) => {
      markStale = stale;
      return onHeldHomeSqliteReleased(covers => { if (covers(key)) stale(); });
    },
  });
  service.onRevoked((event, waitUntil) => {
    dispatchHomePermissionRevoked(key, event, waitUntil);
  });
  service.onChanged(changes => recordGrantChanges(directory, changes));
  standaloneHomePermissions.bind(home, { service, invalidate: () => markStale?.() });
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
    projectAllows: projectAccessFor(home),
    workspaceRoots: options?.workspaceRoots ?? (home ? catalogWorkspaceRoots(home) : undefined),
    mcpEnabled: options?.mcpEnabled ?? (home ? homeMcpEnabled(home) : undefined),
    publishing: home ? (partitionId, assetUuid) => recordedPublishing(home, partitionId, assetUuid)?.state : undefined,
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
  if (home) service.onChanged(changes => recordGrantChanges(home, changes));
  // The platform services a plugin uses only on a stored allow ask this one service at every call (`StoredServiceAllows`).
  const storedAllows = createStoredServiceAllows(service);
  const stopAborts = service.onRevoked((event, waitUntil) => {
    const localAccess = event.capability === capability.localFiles || event.capability === capability.localNetwork;
    if (key && localAccess) dispatchHomePermissionRevoked(key, event, waitUntil);
    try {
      if (event.subjectKey.startsWith("plugin:")) {
        const plugin = event.subjectKey.slice("plugin:".length);
        // Every call the plugin has open in this Home ends with the grant (C-09); its grant to refresh its pages ends on the broadcast below (X1). Not for
        // what the person is working on: that read is checked again once read (`plugin-context-provider.ts`), and the rest goes on without it.
        // Nor for a lasting command allow: only an AI turn's commands rest on it, and the review queue stops the turns that used it (`holdForRun`).
        // Nor for what is asked for again before each use (the side panel, handing work to another plugin): the next one is refused, and the turn goes on.
        if (!event.capability.startsWith(capability.exec("")) && !isAskedEachUse(event.capability)
          && event.capability !== capability.pluginContext && !event.capability.startsWith(`${capability.pluginContext}:`)) abortPluginActivationCalls(plugin, pluginErrors.grant_denied("Plugin grant revoked", { key: "workbench.mcp-access.access-revoked" }), event, key);
        // A stored service allow turned off or revoked also ends what keeps running on it in that space (a terminal's program, C-09).
        if (event.capability.startsWith("service:")) storedAllows.end(event);
      }
    } finally {
      // Broadcast ALL revocations (desktop/browser/MCP/space/plugin) to Home-level live subscribers (`C-09`), also when ending one thing failed.
      if (key && !localAccess) dispatchHomePermissionRevoked(key, event, waitUntil);
    }
  });
  // A Home's folder switches are read through this service while it is open (D-10); a service with no Home has none.
  const unbindDirectories = home ? bindHomeDirectoryAccess(home, service) : () => {};
  const registered = Boolean(home && options?.register !== false);
  if (registered && key) {
    activeHomePermissions.bind(key, service);
    standaloneHomePermissions.get(key)?.invalidate();
  }
  const personalRequests = createPersonalAccessRequests();
  const close = () => {
    personalRequests.close();
    if (registered && key && activeHomePermissions.get(key) === service) {
      activeHomePermissions.drop(key, service);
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
  return { service, storedAllows, personalRequests, close };
}

/**
 * The Host's answer to "may this plugin use this platform service?" (batch 113 P3), for the Runtime of one space (a partition, or the Home
 * when `projectId` is null): the permission service's `service:<permission>` under the effect the Host's service table gives it, and nothing
 * else. Reading and ordinary writing pass for an enabled plugin of the space; running a command or a local tool, or sending out, passes only
 * on the lasting allow the person's install, enable or add recorded (`recordInstallConsent`). A disabled or revoked plugin is refused (C-09);
 * only `allow` lets it through, and a Host without a permission service refuses.
 */
export function servicePermission(service: () => UnifiedPermissionService | undefined, projectId: string | null): (record: { readonly plugin_id: string; readonly grants: readonly string[] }, permission: string, use?: { readonly read?: true }) => boolean {
  const space = projectId || null;
  return (record, permission, use) => {
    const permissions = service();
    if (!permissions) return false;
    if (DECLARED_SERVICES.has(permission) && !record.grants.includes(permission)) return false;
    const effect = hostServiceEffect(permission);
    if (effect === undefined) {
      // Non-table permissions (e.g. `actions:delegate`, `network:*`, `secret:*`, plugin-owned permissions): only what the installation was
      // installed with (what its Manifest declares; nothing changes it between installs), and then the permission service, so a
      // disabled or revoked plugin (`C-09`) and the person's switch (an explicit deny in this space or the Home) are never bypassed.
      if (!record.grants.includes(permission)) return false;
      const principal = { kind: "plugin", plugin_uuid: record.plugin_id } as const;
      const ask = (scope: PermissionScope) => permissions.check({
        scope,
        subject: { kind: "plugin", pluginUuid: record.plugin_id },
        caller: { principal, project_id: space },
        capability: capability.service(permission),
        effect: "read",
      });
      const decision = ask(permissionScopeForProject(space));
      if (space === null) return decision.verdict === "allow";
      if (decision.verdict === "allow") return !isExplicitDeny(ask({ kind: "home" }));
      return !isExplicitDeny(decision) && ask({ kind: "home" }).verdict === "allow";
    }
    // A pure read of a sending service is asked as a read; the permission service decides that too (`holdsService`'s `use`).
    return holdsService(permissions, record.plugin_id, space, permission, effect, use?.read ? "read" : undefined);
  };
}

type ActionPermissionService = Pick<UnifiedPermissionService, "check"> & Partial<Pick<UnifiedPermissionService, "holdsService">>;

/** The permission service's one answer for a platform service (`UnifiedPermissionService.holdsService`), under the effect the Host's service table gives it. */
const holdsService = (permissions: ActionPermissionService, pluginUuid: string, space: string | null, permission: string, effect: NonNullable<ReturnType<typeof hostServiceEffect>>, use?: "read") =>
  permissions.holdsService?.({ plugin_uuid: pluginUuid, space, permission, effect: serviceEffectClass(effect), ...(use ? { use } : {}) }) === true;

const isExplicitDeny = (decision: ReturnType<UnifiedPermissionService["check"]>): boolean =>
  decision.verdict === "deny" && decision.reasonKey === "permissions.deny.explicit";

/**
 * Whether this plugin is refused the platform service outright: the person turned it off for it (an explicit deny in the space, or in the
 * Home), or the plugin is not enabled there any more, stopped or removed (C-09). What a plugin that only hands on the person's own act in the
 * Host's trusted UI is asked (统筹 12-05 option 1: it spends nothing of its own, so nothing is asked of its holding).
 */
function refusedTo(permissions: ActionPermissionService, pluginUuid: string, space: string | null, permission: string, effect: NonNullable<ReturnType<typeof hostServiceEffect>>): boolean {
  const principal = { kind: "plugin", plugin_uuid: pluginUuid } as const;
  const ask = (scope: { kind: "home" } | { kind: "partition"; partitionId: string }) =>
    permissions.check({ scope, subject: permissionSubjectOf(principal), caller: { principal, project_id: space }, capability: capability.service(permission), effect: serviceEffectClass(effect) });
  const here = ask(permissionScopeForProject(space));
  if (isExplicitDeny(here) || (here.verdict === "deny" && here.floorId === "C-09")) return true;
  return space !== null && isExplicitDeny(ask({ kind: "home" }));
}

const ASSET_MANAGE_PERMISSION_SET = new Set<string>(Object.values(ASSET_MANAGE_PERMISSIONS).filter((permission): permission is string => Boolean(permission)));

/**
 * Whether the person turned `permission` off for this plugin (`service:<permission>` explicit deny in `space` or in the Home).
 * Checks only explicit denies (never `C-09` enablement or held-service allow rows), so non-table asset-management permissions
 * such as `functions:manage` are refused when explicitly denied without blocking unrelated plugin-owned permissions.
 */
function explicitlyDeniedService(permissions: ActionPermissionService, pluginUuid: string, space: string | null, permission: string, effect: EffectClass = "read"): boolean {
  return explicitlyDenied(permissions, pluginUuid, space, capability.service(permission), effect);
}

/** The permission service reads the Home's refusal of a service or an action together with the space's own. */
function explicitlyDenied(permissions: ActionPermissionService, pluginUuid: string, space: string | null, denied: string, effect: EffectClass): boolean {
  const principal = { kind: "plugin", plugin_uuid: pluginUuid } as const;
  return isExplicitDeny(permissions.check({ scope: permissionScopeForProject(space), subject: permissionSubjectOf(principal), caller: { principal, project_id: space }, capability: denied, effect }));
}

/**
 * Whether the person turned `permission` off for this plugin: an explicit deny of `service:<permission>` in the space (a partition, or the
 * Home when `projectId` is null), or in the Home. For a plugin answered while it does not run (a dormant partition member read by passive
 * sync), whose enablement its membership answers instead (C-09); everything running asks `servicePermission`. What reads the person's own is off as well
 * where nobody has agreed to it in this space (`THEIR_OWN_SERVICES`, S-closed-permissions). A Host without a permission service answers yes, so nothing
 * passes on its absence.
 */
export function serviceSwitchedOff(service: () => LocalPermissionService | undefined, pluginUuid: string, projectId: string | null, permission: string): boolean {
  const permissions = service();
  if (!permissions) return true;
  const effect = hostServiceEffect(permission);
  return explicitlyDeniedService(permissions, pluginUuid, projectId || null, permission, effect === undefined ? "read" : serviceEffectClass(effect))
    || THEIR_OWN_SERVICES.includes(permission) && !storedFor(permissions, pluginUuid, projectId || null, { effect: "allow" }).some(row => row.capability === capability.service(permission));
}

/** What is stored for this plugin where it counts in this space: there, and for the whole Home. */
const storedFor = (service: Pick<LocalPermissionService, "listGrantsSync">, pluginUuid: string, projectId: string | null, query: { readonly effect?: "allow" | "deny" } = {}) => {
  const at = [permissionScopeKey({ kind: "home" }), permissionScopeKey(consentScope(projectId))];
  return service.listGrantsSync({ subjectKey: pluginSubjectKey(pluginUuid), ...query }).filter(row => at.includes(permissionScopeKey(row.scope)));
};

/** The same for one action of the platform's (`action:<capability_id>`), of a plugin that may be asleep. */
export function actionSwitchedOff(service: () => UnifiedPermissionService | undefined, pluginUuid: string, projectId: string | null, action: string): boolean {
  const permissions = service();
  return !permissions || explicitlyDenied(permissions, pluginUuid, projectId || null, capability.action(action), "local_write");
}

/** Whether a call can take "ask the person" for an answer (`ActionCallContext.asks_person`): a round of the Host's own Agent, no other. */
export const asksPerson = (caller: ActionCallContext): boolean => caller.asks_person === true && caller.audience === "agent" && isHostAgentClient(caller.actor_id);

/** The permission service's answer, as this call may take it. */
export const passes = (caller: ActionCallContext, decision: PermissionDecision): boolean => decision.verdict === "allow" || decision.verdict === "prompt" && asksPerson(caller);

/** What of an action the question needs: which action, its effect, the space it belongs to, and the permissions it names. */
type ActionAsked = Pick<ActionDefinition, "capability_id"> & { readonly action: Pick<ActionDefinition["action"], "effect" | "deletes" | "space" | "permissions" | "explicit_plugin_permissions"> };

/**
 * The Host's answer for the originating plugin and the ones that delegated the call, used for discovery, dispatch and effects. A plugin's
 * own actions need no second check here: the provider's availability already reads its installation's
 * grants. Any other provider's action is the permission service's `action:<capability_id>` under the action's effect, so an enabled plugin
 * reaches another in its own space by default and a disabled, removed or revoked one does not (C-09). Only `allow` lets it through; a prompt
 * does where the call is a round that asks the person (`asksPerson`); a refusal, or a Host without a permission service, never.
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
 * the target names, AGENTS.md); without that proof the plugins must hold the service themselves. A judgment's own call, or a call a plugin's own page
 * set off (`setOffByPluginPage`: the Host cannot prove the person clicked there) is no such act: the plugins it passes through are asked
 * as for a plugin's own call, each needing a held service's stored allow (统筹 12-05 security review).
 */
export function actionPermission(service: () => ActionPermissionService | undefined): (caller: ActionCallContext, definition: ActionAsked, provider: ActionProvider) => boolean {
  return (caller, definition, provider) => {
    const principal = caller.principal;
    const plugin = principal?.kind === "plugin" ? principal.plugin_uuid : undefined;
    const pagePlugin = setOffByPluginPage(caller);
    // Every plugin behind the call but the one it reaches is asked about what the action names (C-11: only narrows).
    const askedOf = pluginsBehind(caller, pagePlugin).filter(id => id !== provider.plugin_id);
    // This port answers a plugin's own call and a call a plugin handed on (`delegated_by`). Any other call (a person's, an Agent's or a
    // workflow's own, even one that names outer plugins, which the Host never builds) is not one it answers for, so it is refused (PW-7).
    if (plugin === undefined && caller.delegated_by === undefined) return false;
    // A plugin's call of its own action, or one handed back into the delegating plugin's own actions (its page through its directory): there is
    // no other plugin to ask, and the caller's own permissions decide (C-11).
    if (askedOf.length === 0) return true;
    const permissions = service();
    if (!permissions) return false;
    const space = caller.project_id || null;
    // Every platform service the action names is asked of each plugin the call passes through (C-09, C-11; 统筹 12-05 security review).
    // The person's act in a trusted Host entry uses their authority. Any other call needs each intermediary's own live service grants.
    const personsOwnAct = principal?.kind === "human" && pagePlugin === undefined && caller.judgment_use === undefined
      && caller.delegated_from_person === true;
    for (const permission of definition.action.permissions) {
      const effect = hostServiceEffect(permission);
      if (effect === undefined) {
        // Platform asset-management permissions (e.g. `functions:manage`, `ASSET_MANAGE_PERMISSIONS`) still obey explicit `service:<perm>`
        // denies; plugin-owned permission strings stay governed by `action:<capability_id>` scope default (Batch 113 P 0a / PW-6).
        if (ASSET_MANAGE_PERMISSION_SET.has(permission) && askedOf.some(pluginUuid => explicitlyDeniedService(permissions, pluginUuid, space, permission))) return false;
        continue;
      }
      // An original is read by the plugin whose action this is, and that one answers for it: nothing of it is handed to who called.
      if (personsOwnAct || THEIR_OWN_SERVICES.includes(permission) ? askedOf.some(pluginUuid => refusedTo(permissions, pluginUuid, space, permission, effect))
        : askedOf.some(pluginUuid => !holdsService(permissions, pluginUuid, space, permission, effect))) return false;
    }
    // What an action asks every plugin for by name (`explicit_plugin_permissions`: reading Feed) goes by the same rule as such a service.
    const named = definition.action.explicit_plugin_permissions ?? [];
    if (named.length && askedOf.some(pluginUuid => personsOwnAct ? named.some(permission => refusedTo(permissions, pluginUuid, space, permission, "read"))
      : !declaredAndHeld(permissions, pluginUuid, space, named, capability.action(definition.capability_id), caller.call_id))) return false;
    // What is the person's own is given only to a plugin that declares it (decision 127): the plugin calling as itself, and the one whose page
    // set the call off, which nothing proves the person pressed. A call the person or their AI makes through a plugin stays theirs (S-43).
    const declared = declaredByCaller(definition.action.permissions, provider);
    if (declared.length && askedOf.some(one => (one === plugin || one === pagePlugin) && !declaredAndHeld(permissions, one, space, declared, capability.action(definition.capability_id), caller.call_id))) return false;
    // Any other call also needs a live decision on the target's effect under each intermediary's own identity (C-08, C-09, C-11). A plugin's own call (S-43)
    // is a new call of the target: the plugins whose calls it was made inside answer for the services it would spend (above), not for
    // the target, which is judged for the calling plugin and any plugin that handed it on (S-73 PW-4); one that asks every plugin by name, for all.
    if (personsOwnAct) return true;
    const enclosingOnly = new Set((caller.enclosing_plugins ?? []).filter(id => id !== caller.delegated_by && id !== pagePlugin));
    const judged = plugin !== undefined && !named.length ? askedOf.filter(pluginUuid => !enclosingOnly.has(pluginUuid)) : askedOf;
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
    // A deletion that can be got back is an ordinary change only to an AI that the person is there with, also where a plugin does it for that AI. A page
    // that set it off, a plugin of its own accord and an AI nobody is there with delete as for good (S-irreversible-callers).
    const forTheirAi = pagePlugin === undefined && !asksNobody(caller.pieces_of_work) && (agentRound ? asksPerson(caller)
      : caller.delegated_audience === "agent" && caller.judgment_use === undefined && caller.delegated_asks_person === true && !wasSetOffByItself(caller.pieces_of_work));
    const effect = definition.action.deletes && !forTheirAi ? "destructive" : definition.action.effect;
    // A directory asks every row: within one pass the same question is answered once. A check before an effect runs outside any pass and asks afresh.
    return judged.every(pluginUuid => {
      const asPlugin = { kind: "plugin", plugin_uuid: pluginUuid } as const;
      return rememberInDirectoryPass(permissions, `action\0${pluginUuid}\0${space ?? ""}\0${target ?? ""}\0${definition.capability_id}\0${effect}\0${caller.call_id ?? ""}\0${asksPerson(caller)}\0${agentRound}`,
        () => passes(caller, permissions.check({
          scope: permissionScopeForProject(target),
          subject: permissionSubjectOf(asPlugin),
          caller: { principal: asPlugin, project_id: space, call_id: caller.call_id },
          capability: capability.action(definition.capability_id),
          provider_id: provider.provider_id,
          effect,
          // An AI's own act also goes by what the person said for every AI.
          ...(agentRound ? { by_agent: { undoable: true } } : {}),
        })));
    });
  };
}

type ConsentManifest = Pick<PluginManifest, "plugin_uuid" | "permissions" | "local_access" | "supersedes"> & Partial<Pick<PluginManifest, "runtime" | "memory">>;

const consentScope = (partitionId: string | null): PermissionScope => partitionId === null
  ? { kind: "home" } : { kind: "partition", partitionId };

/** An install or enable can fill only missing decisions. Its condition runs inside the write transaction (C-09, C-11). */
function confirmedConsent(manifest: Omit<ConsentManifest, "permissions">,
  grants: readonly string[], scope: PermissionScope, computerScope: PermissionScope, ifAbsent = () => true): PermissionSyncOp[] {
  const items: Array<readonly [PermissionScope, string]> = [];
  if (manifest.local_access?.files) items.push([computerScope, capability.localFiles]);
  if (manifest.local_access?.network) items.push([computerScope, capability.localNetwork]);
  if (manifest.supersedes && isPluginUuid(manifest.supersedes) && manifest.supersedes !== manifest.plugin_uuid) {
    items.push([scope, capability.readPredecessor(manifest.supersedes)]);
  }
  for (const permission of grants) {
    if (HELD_SERVICES.includes(permission)) items.push([THIS_COMPUTER_SERVICES.includes(permission) ? computerScope : scope, capability.service(permission)]);
  }
  // The categories of the person's memories its AI asks to read: the sheet said which and why, and each card can be closed again.
  for (const read of manifest.memory?.reads ?? []) items.push([{ kind: "home" }, capability.memoryCard(`${read.provider_id}/${read.category_id}`)]);
  const subjectKey = pluginSubjectKey(manifest.plugin_uuid);
  return items.map(([target, item]) => ({ kind: "store", ifAbsent,
    input: { scope: target, subjectKey, capability: item, source: "install_consent", origin: "action_as_grant" } }));
}

/** The confirmed install sheet covers the whole manifest. Its machine-wide items are agreed for the Home at install. */
export async function recordInstallConsent(service: LocalPermissionService, manifest: ConsentManifest,
  partitionId: string | null, caller: PermissionCaller): Promise<void> {
  const scope: PermissionScope = manifest.runtime?.scope === "home" ? { kind: "home" } : consentScope(partitionId);
  service.applySync(caller, confirmedConsent(manifest, manifest.permissions.map(item => item.permission), scope, { kind: "home" }));
}

/** What the person turned off among what this plugin declares, as it applies in one project: refusals of the project and of the whole Home. */
export function closedPluginPermissions(service: LocalPermissionService, manifest: ConsentManifest, projectId: string | null): readonly ClosedPluginPermission[] {
  const home = permissionScopeKey({ kind: "home" }), here = projectId === null ? home : permissionScopeKey(consentScope(projectId));
  const denied = service.listGrantsSync({ subjectKey: pluginSubjectKey(manifest.plugin_uuid), effect: "deny" });
  const declared: Array<readonly [string, string]> = manifest.permissions.map(({ permission }) => [permission, capability.service(permission)]);
  if (manifest.local_access?.files) declared.push([capability.localFiles, capability.localFiles]);
  if (manifest.local_access?.network) declared.push([capability.localNetwork, capability.localNetwork]);
  return [...new Map(declared)].flatMap(([permission, name]) => {
    const rows = denied.filter(row => row.capability === name && [home, here].includes(permissionScopeKey(row.scope)));
    return rows.length ? [{ permission, scopes: rows.map(row => row.scope.kind === "home" ? "home" as const : "project" as const).sort(),
      expected: rows.map(row => row.grantId).sort().join(",") }] : [];
  });
}

/** What confirming this Manifest's installation stores an agreement to, by the name it declares it under. What needs none is not among them. */
const agreedPermissions = (manifest: ConsentManifest): ReadonlyMap<string, string> => new Map([
  ...manifest.permissions.flatMap(({ permission }) => HELD_SERVICES.includes(permission) ? [[permission, capability.service(permission)] as const] : []),
  ...(manifest.local_access?.files ? [[capability.localFiles, capability.localFiles] as const] : []), ...(manifest.local_access?.network ? [[capability.localNetwork, capability.localNetwork] as const] : [])]);

/** What of it nothing is decided about in this space, neither here nor, where that counts here, for the whole Home. */
export function unagreedPluginPermissions(service: LocalPermissionService, manifest: ConsentManifest, projectId: string): readonly string[] {
  const decided = new Set(storedFor(service, manifest.plugin_uuid, projectId).map(row => row.capability));
  return [...agreedPermissions(manifest)].flatMap(([permission, name]) => decided.has(name) ? [] : [permission]);
}

/** The person agrees to these in this space, and nowhere else. One that was decided about meanwhile stays as it was decided (C-09). Answers what is held by it. */
export function agreePluginPermissions(service: LocalPermissionService, manifest: ConsentManifest, projectId: string, caller: PermissionCaller, named: readonly string[]): readonly string[] {
  const agreed = unagreedPluginPermissions(service, manifest, projectId).filter(permission => named.includes(permission)), here = consentScope(projectId);
  const local = { files: agreed.includes(capability.localFiles), network: agreed.includes(capability.localNetwork) } as PluginManifest["local_access"];
  service.applySync(caller, confirmedConsent({ plugin_uuid: manifest.plugin_uuid, local_access: local }, agreed, here, here));
  return agreed;
}

/**
 * The confirmed sheet of a version that takes the installed one's place, or that adds the installed one to this space: what nobody agreed to here yet is
 * agreed to in this space, this computer's files and network included, and the plugin's row names it in every other (S-closed-permissions). The rest is
 * as at an install.
 */
export function recordReplacementConsent(service: LocalPermissionService, manifest: ConsentManifest, projectId: string, caller: PermissionCaller): void {
  service.applySync(caller, confirmedConsent({ ...manifest, local_access: undefined }, [], consentScope(projectId), { kind: "home" }));
  agreePluginPermissions(service, manifest, projectId, caller, unagreedPluginPermissions(service, manifest, projectId));
}

/**
 * The person turns these on again: only the refusals they were shown go (`expected`; any other stays, C-09), and only what the Manifest
 * declares is held after it (C-11). Answers what was turned on, so the same press can be taken back.
 */
export function openPluginPermissions(service: LocalPermissionService, manifest: ConsentManifest, projectId: string | null, caller: PermissionCaller,
  shown: readonly Pick<ClosedPluginPermission, "permission" | "expected">[]): readonly ClosedPluginPermission[] {
  const opened = closedPluginPermissions(service, manifest, projectId).filter(row => shown.some(item => item.permission === row.permission && item.expected === row.expected));
  const home: PermissionScope = { kind: "home" }, here = consentScope(projectId), own = manifest.runtime?.scope === "home" ? home : here;
  // Held where it was off: a refusal of this project alone never becomes an agreement for the whole Home.
  service.applySync(caller, opened.flatMap(({ permission, expected, scopes }): PermissionSyncOp[] => [
    ...expected.split(",").map(grantId => ({ kind: "revoke" as const, grantId })),
    ...confirmedConsent({ plugin_uuid: manifest.plugin_uuid, local_access: { files: permission === capability.localFiles, network: permission === capability.localNetwork } as PluginManifest["local_access"] },
      [permission], scopes.includes("home") ? own : here, scopes.includes("home") ? home : here).map(op => op.kind === "store" ? { ...op, input: { ...op.input, source: "ui_toggle" as const } } : op),
  ]));
  return opened;
}

/** The person turns these off again, where they were off before: what a press on 「撤销」 puts back. */
export async function closePluginPermissions(service: LocalPermissionService, manifest: ConsentManifest, projectId: string | null, caller: PermissionCaller,
  rows: readonly Pick<ClosedPluginPermission, "permission" | "scopes">[]): Promise<void> {
  const declared = new Set([...declaredPluginCapabilities(manifest)]);
  await service.apply(caller, rows.flatMap(({ permission, scopes }) => {
    const name = permission === capability.localFiles || permission === capability.localNetwork ? permission : capability.service(permission);
    if (!declared.has(name)) throw new ActionError("actions.input_invalid", `Plugin does not declare ${permission}`, { text_key: "common.error.invalid" });
    return scopes.map((scope): PermissionSyncOp => ({ kind: "store", effect: "deny", input: { scope: scope === "home" ? { kind: "home" } : consentScope(projectId),
      subjectKey: pluginSubjectKey(manifest.plugin_uuid), capability: name, source: "ui_toggle", origin: "explicit_grant" } }));
  }));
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
  if (!service.copyGrantsFrom) {
    throw new ActionError("actions.unavailable", "Permission service lacks atomic grant inheritance", { text_key: "common.error.unavailable" });
  }
  return service.copyGrantsFrom(caller, manifest.supersedes, manifest.plugin_uuid, {
    capabilities: declaredPluginCapabilities(manifest),
  });
}

/** Q3: an explicit enable agrees only in the caller's space, up to the current installation's confirmed permissions. */
export function recordEnabledPluginConsent(service: LocalPermissionService, home: string | undefined, caller: PermissionCaller,
  pluginIds: readonly string[]): void {
  if (!pluginIds.length) return;
  const enabled = new Set(pluginIds), scope = consentScope(caller.project_id);
  for (const { plugin_id, manifest, confirmedGrants } of installedPluginDeclarations(home)) {
    if (manifest && confirmedGrants && enabled.has(plugin_id)) {
      // Which of the person's memories it asked to read is agreed at its install, where the sheet says so, never by enabling it somewhere.
      service.applySync(caller, confirmedConsent({ ...manifest, memory: undefined }, confirmedGrants, scope, scope));
    }
  }
  if (home) invalidateExecutorOffers(home);
}

/** R8 product decision Q3: membership carries the build's declared permissions in this project. Install-sheet choices stay with explicit consent. */
export function recordBuildMemberPermissions(service: LocalPermissionService, projectId: string, pluginIds: readonly string[],
  directory: ReadonlyMap<string, PluginDeclaration>, reachable: (pluginId: string) => boolean): void {
  const scope = consentScope(projectId);
  const ops = pluginIds.flatMap(pluginId => {
    const member = directory.get(pluginId);
    if (!member?.record || !isPreinstalledRecord(member.record) || !member.confirmedGrants) return [];
    const memberScope: PermissionScope = member.manifest?.runtime?.scope === "home" ? { kind: "home" } : scope;
    return confirmedConsent({ plugin_uuid: member.plugin_id }, member.confirmedGrants, memberScope, memberScope, () => reachable(pluginId));
  });
  service.applySync({ principal: { kind: "human", entry: "workbench" }, project_id: projectId }, ops);
}

/** The person's sample project or a trusted setup can enable members before a Host has opened this Home. */
export async function recordProjectEnabledConsentAtHome(home: string, partitionId: string, pluginIds: readonly string[]): Promise<void> {
  recordEnabledPluginConsent(homePermissionServiceFor(home), home,
    { principal: { kind: "human", entry: "workbench" }, project_id: partitionId }, pluginIds);
}

export { catalogWorkspaceRoots };
