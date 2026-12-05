import { realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionDefinition, type ActionProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionSubjectOf, type PermissionCheckRequest, type PermissionDenyFloor, type PermissionScope, type PermissionSubject, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginErrors, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ASSISTANT_PERSONAL_OWNER } from "@molis-ai/molis-work-contracts/services/assistant";
import { abortPluginActivationCalls } from "@molis-ai/molis-work-plugin-runtime";
import { createPermissionService, memoryPermissionDatabase, PERMISSIONS_HOME_TABLES, type PermissionHost } from "@molis-ai/molis-work-service-permissions";
import { rememberInDirectoryPass } from "@molis-ai/molis-work-kernel";
import { onHeldHomeSqliteReleased, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { heldPermissions } from "./plugin-callers.js";
import { hostServiceEffect, isHeldEffect } from "./plugin-service-permissions.js";
import { servingProjectPluginPlatforms } from "./project-plugins.js";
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
      const supervisors = runtime ? servingProjectPluginPlatforms(runtime.store, runtime.project_id).map(platform => platform.supervisor) : [];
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
export function hostPermissionAnswers(enabled: HostEnabledPlugins): PermissionHost {
  // The Home supervisor runs only the platform's own surfaces (plugin studio, shelf), which no partition lists in `partition_plugins`; a
  // partition member taken out stops there and leaves that partition's supervisor's set, so the next question refuses it (C-09).
  const sets = (scope: PermissionScope) => scope.kind === "partition" ? [...enabled.partition(scope.partitionId), enabled.home()] : [enabled.home()];
  // A plugin the supervisor is starting now (switching it on included) is served for its own start: `grantsOf` answers it until the start
  // ends or is revoked (batch 113 P3).
  const serving = (scope: PermissionScope, pluginUuid: string) => sets(scope).filter((set): set is EnabledPlugins =>
    set !== undefined && (set.enabledPluginIds().includes(pluginUuid) || set.grantsOf(pluginUuid) !== undefined));
  return {
    enabled: (subject: PermissionSubject, scope: PermissionScope) => {
      switch (subject.kind) {
        // The same for every row of a directory pass, so read once in it; outside a pass (a call's gate, a check before an effect) every time.
        case "plugin": return rememberInDirectoryPass(enabled, `${scope.kind === "partition" ? scope.partitionId : ""}\0${subject.pluginUuid}`,
          () => serving(scope, subject.pluginUuid).length > 0);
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
  const memory = home ? undefined : memoryPermissionDatabase();
  const service = createPermissionService({
    database: memory ? memory.database : work => withHomeDatabase(home!, PERMISSIONS_HOME_TABLES, library => work(library.writer)),
    host: hostPermissionAnswers(enabled),
    ...home ? { invalidations: (stale: () => void) => {
      stop = onHeldHomeSqliteReleased(covers => { if (covers(home)) stale(); });
      return stop;
    } } : {},
  });
  const stopAborts = service.onRevoked(event => {
    if (event.subjectKey.startsWith("plugin:")) abortPluginActivationCalls(event.subjectKey.slice("plugin:".length), pluginErrors.grant_denied("插件的授权已撤销"));
  });
  const close = () => {
    stopAborts();
    stop?.();
    stop = undefined;
    memory?.close();
  };
  return { service, close };
}

/** The Assistant's personal work is owned by `home`; as a space it is the personal space, so the personal-space switch governs it (C-11). */
export const spaceOf = (projectId: string) => projectId === ASSISTANT_PERSONAL_OWNER ? PERSONAL_SPACE_PROJECT_ID : projectId;

/**
 * The Host's answer to "may this plugin use this platform service?" (batch 113 P3), for the Runtime of one space (a partition, or the Home
 * when `projectId` is null): the permission service's `service:<permission>` under the effect the Host's service table gives it. Reading and
 * ordinary writing pass for an enabled plugin of the space; running a command or a local tool, or sending out, passes only on what the plugin
 * holds (declared in its Manifest and granted at install). A disabled or revoked plugin is refused (C-09); only `allow` lets it through, and a
 * Host without a permission service refuses.
 */
export function servicePermission(service: () => UnifiedPermissionService | undefined, projectId: string | null): (record: { readonly plugin_id: string; readonly grants: readonly string[] }, permission: string) => boolean {
  const space = projectId ? spaceOf(projectId) : null;
  return (record, permission) => {
    const effect = hostServiceEffect(permission);
    // A string the plugin names itself (its own actions' permissions, its slots) is no platform service: its installation's grants answer.
    if (effect === undefined) return record.grants.includes(permission);
    // A held service also needs this installation's own grant: the record the Runtime asks with is what the person consented to, and it only narrows.
    if (isHeldEffect(effect) && !record.grants.includes(permission)) return false;
    const permissions = service();
    return permissions !== undefined && holdsService(permissions, record.plugin_id, space, permission, effect);
  };
}

/** The permission service's `service:<permission>` for one plugin in one space (a partition, or the Home when `space` is null), under the effect the Host's service table gives it. */
function holdsService(permissions: UnifiedPermissionService, pluginUuid: string, space: string | null, permission: string, effect: NonNullable<ReturnType<typeof hostServiceEffect>>): boolean {
  const principal = { kind: "plugin", plugin_uuid: pluginUuid } as const;
  return permissions.check({
    scope: space ? { kind: "partition", partitionId: space } : { kind: "home" },
    subject: permissionSubjectOf(principal),
    caller: { principal, project_id: space },
    capability: capability.service(permission),
    effect,
  }).verdict === "allow";
}

/** What of an action the question needs: which action, its effect, and for a Home action its scope and the permissions it names. */
type ActionAsked = Pick<ActionDefinition, "capability_id"> & { readonly action: Pick<ActionDefinition["action"], "effect" | "scope" | "permissions"> };

/**
 * The Host's answer to "may this plugin, calling as itself, use this action?" (batch 113 P 0a, P3), asked by the ActionService when the call
 * is admitted and again before each effect. Its own actions need no answer here: the provider's availability already reads its installation's
 * grants. Any other provider's action is the permission service's `action:<capability_id>` under the action's effect, in the space the
 * caller works in (its partition, or the Home when it works in none), so an enabled plugin reaches another in its own space by default and
 * a disabled, removed or revoked one does not (C-09). Only `allow` lets it through; a prompt, a refusal, or a Host without a permission
 * service is a refusal.
 *
 * An action that names a held platform service (running a command or a local tool, sending out) would use it, and the account or key behind
 * it, on the calling plugin's behalf: the provider's own holding does not lend it out (P3, rows 22 and 24). So the calling plugin must hold
 * each such service itself, declared and granted at install, as if it used the service directly. A Home action also needs the plugin to hold
 * every permission it names (see below).
 */
export function actionPermission(service: () => UnifiedPermissionService | undefined): (caller: ActionCallContext, definition: ActionAsked, provider: ActionProvider) => boolean {
  return (caller, definition, provider) => {
    const principal = caller.principal;
    if (principal?.kind !== "plugin") return false;
    if (provider.plugin_id === principal.plugin_uuid) return true;
    // A Home action (the person's connected accounts and their settings, web search on the person's key) is reached only while the plugin
    // holds every permission it names, declared in its Manifest and granted at install. The person's Home is not a partition's to share by
    // default, and its actions name permissions the service table does not list, so the held rule below would not cover them.
    if (definition.action.scope === "home" && !definition.action.permissions.every(permission => caller.permissions.includes(permission))) return false;
    const permissions = service();
    if (!permissions) return false;
    const space = caller.project_id ? spaceOf(caller.project_id) : null;
    for (const permission of definition.action.permissions) {
      const effect = hostServiceEffect(permission);
      if (isHeldEffect(effect) && !(caller.permissions.includes(permission) && holdsService(permissions, principal.plugin_uuid, space, permission, effect))) return false;
    }
    // A directory asks every row: within one pass the same question is answered once. A check before an effect runs outside any pass and asks afresh.
    return rememberInDirectoryPass(permissions, `action\0${principal.plugin_uuid}\0${space ?? ""}\0${definition.capability_id}\0${definition.action.effect}\0${caller.call_id ?? ""}`,
      () => permissions.check({
        scope: space ? { kind: "partition", partitionId: space } : { kind: "home" },
        subject: permissionSubjectOf(principal),
        caller: { principal, project_id: space, call_id: caller.call_id },
        capability: capability.action(definition.capability_id),
        effect: definition.action.effect,
      }).verdict === "allow");
  };
}
