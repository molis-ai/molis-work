import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { capability, type PermissionCheckRequest, type PermissionDenyFloor, type PermissionScope, type PermissionSubject, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ProjectsModule } from "@molis-ai/molis-work-module-projects";
import { abortPluginActivationCalls } from "@molis-ai/molis-work-plugin-runtime";
import { createPermissionService, PERMISSIONS_HOME_TABLES, type PermissionHost } from "@molis-ai/molis-work-service-permissions";
import { isPathInsideRoot, LocalSqliteStorage, onHeldHomeSqliteReleased, withHomeDatabase } from "@molis-ai/molis-work-storage";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { heldPermissions } from "./plugin-callers.js";
import { BUILTIN_PLUGIN_REGISTRY } from "./plugin-registry.js";
import { currentProjectPluginPlatforms } from "./project-plugins.js";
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
export function hostPermissionAnswers(enabled: HostEnabledPlugins, home?: string): PermissionHost {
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
    pathFloor(request: PermissionCheckRequest): PermissionDenyFloor | undefined {
      const path = request.resourcePath;
      if (path === undefined) return;
      const read = request.effect === "read";
      if (!isPlainRealPath(path, read)) return "C-03";
      if (read && !inRegisteredReadDirectory(home, request, path)) return "C-03";
    },
  };
}

/**
 * Whether `path` is already the real path it names: absolute, no NUL, no `.` or `..` segment, and no link anywhere along it (the nearest
 * part that exists resolves to itself). A path to a file not yet written is judged by the folder it would be written in.
 */
function isPlainRealPath(path: string, checkDanglingLinks: boolean): boolean {
  if (!path || path.includes("\0") || !isAbsolute(path) || resolve(path) !== path) return false;
  for (let current = path; ; current = dirname(current)) {
    try {
      // A read through a dangling link must not fall back to the link's parent as though the name were absent.
      if (checkDanglingLinks && lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
      return realpathSync.native(current) === current;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if ((code !== "ENOENT" && code !== "ENOTDIR") || dirname(current) === current) return false;
    }
  }
}

/** C-03: read the target partition's current directory memberships from their owner, including its resolved default output. */
function inRegisteredReadDirectory(home: string | undefined, request: PermissionCheckRequest, path: string): boolean {
  if (!home || request.scope.kind !== "partition") return false;
  const projectsDirectory = join(home, "projects");
  let storage: LocalSqliteStorage | undefined;
  try {
    storage = new LocalSqliteStorage(join(projectsDirectory, "catalog.db"), { readonly: true });
    const projects = new ProjectsModule({ db: storage.db, projects_directory: projectsDirectory,
      outputs_directory: join(realpathSync.native(home), "outputs"), plugins: BUILTIN_PLUGIN_REGISTRY });
    const { directories } = projects.query.projectDirectories(request.scope.partitionId);
    return directories.some(folder => folder.realpath_verified && folder.state !== "missing"
      && (!request.capability.startsWith("dir:") || request.capability === capability.dirRead(folder.workspace_id) || request.capability === capability.dirWrite(folder.workspace_id))
      && isPlainRealPath(folder.canonical_path, true) && isPathInsideRoot(folder.canonical_path, path));
  } catch { return false; }
  finally { storage?.close(); }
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

export function createHostPermissions(home: string, enabled: HostEnabledPlugins): HostPermissions {
  let stop: (() => void) | undefined;
  const service = createPermissionService({
    database: work => withHomeDatabase(home, PERMISSIONS_HOME_TABLES, library => work(library.writer)),
    host: hostPermissionAnswers(enabled, home),
    invalidations: stale => {
      stop = onHeldHomeSqliteReleased(covers => { if (covers(home)) stale(); });
      return stop;
    },
  });
  const stopAborts = service.onRevoked(event => {
    if (event.subjectKey.startsWith("plugin:")) abortPluginActivationCalls(event.subjectKey.slice("plugin:".length), pluginErrors.grant_denied("插件的授权已撤销"));
  });
  const close = () => {
    stopAborts();
    stop?.();
    stop = undefined;
  };
  return { service, close };
}
