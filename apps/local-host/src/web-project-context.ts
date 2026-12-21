import { PREINSTALLED_PACKAGES } from "./preinstalled-packages.js";
import { requireSynchronous, type ActionCallContext, type ActionReference, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginPageRequest } from "./plugin-page-authority.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import { type MolisWorkWebView } from "@molis-ai/molis-work-app-workbench";
import { effectivePluginManifests, pluginReachDirectory } from "./effective-plugin-manifests.js";
import { currentProjectPluginState } from "./project-plugin-state.js";
import { partitionUiDirectory, type ProjectPageRoute } from "./page-routes.js";
import { observeReviewSettlements } from "./review-settlement-events.js";
import { agentContinuationStarts } from "./agent-continuation-starts.js";
import { bindLocalWebActions, bindWebEntryActions, localWebActionContext, type LocalWebActionClient, type LocalWebEntry } from "./local-web-actions.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import type { MolisWorkProjectRuntime } from "./project-host-options.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { projectPluginEpoch } from "./project-catalog.js";
import type { ProjectPluginHttpPorts } from "./project-plugin-http.js";
import { memberPermissionRecorder } from "./project-plugin-ports.js";
import type { ContextualHttpPorts } from "./contextual/contextual-http.js";
import { webSurfaceSession } from "@molis-ai/molis-work-host-base";
import type { ResolvedWebBoardOptions } from "./web-types.js";
import type { WebRequestContext } from "./web-route-table.js";
import type { ShelfRouteProjectPlugins } from "./shelf-part-http.js";
import { hostDependencyCheck } from "./plugin-actions-client.js";
import { projectPluginJudge } from "./project-action-availability.js";
import { isHostedPlatformPart } from "./platform-part-routes.js";
import { matchingActions } from "./local-host-types.js";
import type { ReadArtifactDisplay } from "./artifact-display-words.js";
import { hasPackage } from "./installed-release.js";
import { projectFixtureEntries } from "./home-side.js";
import { servicePermission } from "./permission-host.js";
import { projectActionLocaleReaders } from "./web-capabilities.js";

/** A request for one project that exists and has a database, before the project's runtime is opened. */
export interface ProjectRequestContext extends WebRequestContext {
  readonly options: ResolvedWebBoardOptions;
  readonly hostReference: LocalHostProjectReference;
  /**
   * The person's calls for one surface, capped by the permissions it names: a Host-registered provider by what the person holds over
   * it, a Runtime plugin's by what its installation holds in the permission service alone (PG-008, `bindLocalWebActions`); `entry` is the file an import handed in.
   */
  readonly userActions: (permissions: readonly string[], entry?: LocalWebEntry) => LocalWebActionClient;
  /** The plugins this project's page shows: the ones this partition has. */
  readonly shownPlugins: (projectId: string) => Promise<string[]>;
  /**
   * The plugins this project shows, read from the Catalog now: the protected page projection reads this before handing out page words,
   * so the short display reuse above never decides whose words a page may show (S-ui-text-page).
   */
  readonly shownPluginsFresh: (projectId: string) => Promise<string[]>;
  /** The rendered selector keeps the revision of the same membership it displays. */
  readonly shownPluginSelection: (projectId: string, withRevision: boolean) => Promise<{ shown: string[]; revision?: string }>;
}

/** The same request inside the project's open runtime: the stores, and the ports the project's surfaces are given. */
export interface ProjectRuntimeContext extends ProjectRequestContext {
  readonly store: MolisWorkProjectRuntime["store"];
  /** Home shows and runs what any plugin offers the person here: native plugins by their manifests, Runtime plugins by their installed grants. */
  readonly homeActions: ReturnType<typeof bindLocalWebActions>;
  readonly webEntryActions: ReturnType<typeof bindWebEntryActions>;
  readonly pluginServices: ProjectPluginServices;
  readonly pluginPorts: ProjectPluginHttpPorts;
  readonly readPageRoute: () => Promise<ProjectPageRoute | null>;
  readonly readWebView: () => Promise<MolisWorkWebView>;
  readonly readArtifactDisplay: ReadArtifactDisplay;
}

/** Cold links use the same prepared partition as a page reached from the shell. */
export function readProjectUi(context: ProjectRequestContext) {
  return context.localHost.withProject(context.hostReference, runtime => {
    const state = currentProjectPluginState(runtime.store, runtime.project_id) ?? {};
    return { state, directory: partitionUiDirectory(state, context.serverOptions.homeDirectory) };
  }, { activatePlugins: true });
}

/** The services every project plugin surface is given: the unified action client, the Home, its plugins and settled reviews. */
type ProjectPluginServices = Pick<ProjectPluginHttpPorts, "dependencyCheck" | "actions" | "homeDirectory" | "observeReviewSettlements" | "observeContinuations" | "servicePermits" | "recordBuildMemberPermissions">;

export function projectRequestContext(context: WebRequestContext, options: ResolvedWebBoardOptions): ProjectRequestContext {
  const { localHost, composition, serverOptions } = context;
  const homeDirectory = serverOptions.homeDirectory;
  const hostReference = molisWorkHostProjectReference({ databasePath: options.databasePath, projectId: options.projectId });
  const userActions = (permissions: readonly string[], entry: LocalWebEntry = {}) => bindLocalWebActions(localHost, hostReference, permissions, entry);
  const selection = async (projectId: string, versioned: boolean, fresh = false): Promise<{ shown: string[]; revision?: string }> => {
    const withExternal = (plugins: readonly string[], disabled: readonly string[] = []) => {
      // Shelf is a platform part in every partition, not a plugin a partition enables.
      const external = localHost.shelf ? [localHost.shelf.manifest.plugin_uuid] : [];
      // A Host's test fixture for each partition is outside the build's catalog and enabled wherever it runs (`partitionPluginMembers`).
      const fixtures = projectFixtureEntries(homeDirectory).map(entry => entry.definition.manifest.plugin_uuid);
      if (fixtures.length) {
        const directory = pluginReachDirectory(homeDirectory);
        return [...new Set([...plugins, ...external, ...fixtures.filter(id => {
          const entry = directory.get(id);
          return !disabled.includes(id) && !PREINSTALLED_PACKAGES.has(id) && !hasPackage(entry?.record);
        })])];
      }
      return [...new Set([...plugins, ...external])];
    };
    // An explicitly served single-database fixture has no Catalog record; expose all registered project-scoped plugins.
    if (!options.project) {
      const plugins = effectivePluginManifests(projectId, homeDirectory).filter(manifest => !isHostedPlatformPart(manifest.plugin_uuid));
      return { shown: withExternal(plugins.map(manifest => manifest.plugin_uuid)) };
    }
    // A versioned read needs the revision of exactly the membership it shows, so it reads on its own; the others share one reading (N44).
    if (versioned) return composition.withCatalog({ homeDirectory: serverOptions.homeDirectory }, catalog => {
      const { plugins, revision } = catalog.projectPluginMembershipWithRevision(projectId);
      const disabled = catalog.disabledPartitionPlugins(projectId);
      return { shown: withExternal(plugins.filter(id => !disabled.includes(id)), disabled), revision };
    });
    // The protected page projection asks for the live membership even when a display read was cached inside the short window.
    if (fresh) return composition.withCatalog({ homeDirectory }, catalog => {
      const disabled = catalog.disabledPartitionPlugins(projectId);
      const plugins = catalog.projectPluginMembership(projectId).plugins.filter(id => !disabled.includes(id));
      return { shown: withExternal(plugins, disabled) };
    });
    const { plugins } = await observeProjectPluginMembership(composition, homeDirectory, projectId);
    return { shown: withExternal(plugins) };
  };
  return { ...context, options, hostReference, userActions,
    shownPlugins: async projectId => (await selection(projectId, false)).shown,
    shownPluginsFresh: async projectId => (await selection(projectId, false, true)).shown,
    shownPluginSelection: selection,
  };
}

/** Presentation reads still waiting for the catalog, per running catalog owner and project: one membership reading serves all of them. */
const queuedMembership = new WeakMap<object, Map<string, Promise<ProjectPluginMembership>>>();

/** A successful membership write bumps the Catalog's epoch; a display read inside the same epoch reuses the membership (N44). */
const membershipCache = new WeakMap<object, Map<string, { epoch: number; at: number; membership: ProjectPluginMembership }>>();
const MEMBERSHIP_CACHE_MS = 1_000;

/**
 * The project's plugin membership for a page: the Goals branch and the shown list (N44). Reads that queue before one starts share it; the
 * entry is dropped as that read begins, so a later request reads afresh and nothing finished is kept. Execution and routes read on their own.
 */
function observeProjectPluginMembership(composition: WebRequestContext["composition"], home: string | undefined, projectId: string): Promise<ProjectPluginMembership> {
  let queued = queuedMembership.get(composition);
  if (!queued) queuedMembership.set(composition, queued = new Map());
  const key = JSON.stringify([home ?? null, projectId]);
  const waiting = queued.get(key);
  if (waiting) return waiting;
  let started = false, pending: Promise<ProjectPluginMembership> | undefined;
  const drop = () => { if (pending && queued.get(key) === pending) queued.delete(key); };
  pending = composition.withCatalog({ homeDirectory: home }, catalog => {
    started = true; drop();
    let cache = membershipCache.get(catalog);
    if (!cache) membershipCache.set(catalog, cache = new Map());
    const cached = cache.get(key);
    if (cached && cached.epoch === projectPluginEpoch(catalog) && Date.now() - cached.at < MEMBERSHIP_CACHE_MS) return cached.membership;
    const membership = catalog.projectPluginMembership(projectId);
    cache.set(key, { epoch: projectPluginEpoch(catalog), at: Date.now(), membership });
    while (cache.size > 64) cache.delete(cache.keys().next().value!);
    return membership;
  }).finally(() => drop());
  if (!started) queued.set(key, pending);
  return pending;
}

/**
 * What a Home plugin's route under `/projects/<id>/…` checks: whether that project reaches the plugin, by the one judgement actions and
 * routes share (PG-013), or null when there is no such project.
 */
export function homeRouteProjectPlugins({ composition, serverOptions }: WebRequestContext): ShelfRouteProjectPlugins {
  const home = serverOptions.homeDirectory;
  return projectId => composition.withCatalog({ homeDirectory: home }, catalog => {
    let databasePath: string, displayName: string;
    try { const project = catalog.getProject(projectId); databasePath = project.database_path; displayName = project.display_name; } catch { return null; /* No such project: the route refuses, saying so. */ }
    const judge = projectPluginJudge(catalog, projectId, home);
    return { database_path: databasePath, display_name: displayName, reaches: (pluginId: string) => {
      if (isHostedPlatformPart(pluginId)) return true;
      return judge(pluginId) === true;
    } };
  });
}

/** `/projects/<id>` for a project page; empty for the board a fixture serves at the root. */
export const projectRoutePrefix = (options: ResolvedWebBoardOptions) => options.project ? `/projects/${encodeURIComponent(options.project.project_id)}` : "";

export function projectPluginServices({ localHost, hostReference, options, agentHost, serverOptions }: ProjectRequestContext): ProjectPluginServices {
  return {
    // These ports are used while the project Runtime starts. Re-entering its public preparation would wait on that same start.
    actions: { registry: localHost.actionRegistry(hostReference), client: { ...localHost.actionClient(hostReference, false), ...localHost.syncActionClient(hostReference) }, scenes: localHost.sceneClient(hostReference), project_id: hostReference.project_id, inspect: caller => localHost.inspectRegisteredActions(caller, hostReference) },
    observeReviewSettlements: listener => observeReviewSettlements(agentHost.reviews, options.projectId, listener),
    observeContinuations: listener => agentContinuationStarts(agentHost).observeProject(options.projectId, listener),
    homeDirectory: serverOptions.homeDirectory,
    dependencyCheck: hostDependencyCheck(localHost.client(hostReference)),
    servicePermits: servicePermission(() => localHost.permissions?.service, options.projectId),
    recordBuildMemberPermissions: memberPermissionRecorder(localHost, serverOptions.homeDirectory, options.projectId),
  };
}

/** The context row's ports for one project: the local person's own authority there, and H3's owner check for 「放进左边」. */
export function contextualPorts({ localHost, hostReference, serverOptions, composition, request }: ProjectRequestContext): ContextualHttpPorts {
  const homeDirectory = serverOptions.homeDirectory;
  const page = pluginPageRequest(request);
  // One request's prepared authority, shared by the discovery and the calls its route makes (N42). It never outlives the request;
  // each call still re-checks the person's grants. A call brings its own signal when the page stops waiting for it, and gets the
  // context prepared with that signal, so the cancellation reaches the call rather than being dropped by the sharing.
  const contexts = new Map<AbortSignal | null, Promise<ActionCallContext>>();
  const context = (signal?: AbortSignal) => {
    const key = signal ?? null;
    let pending = contexts.get(key);
    if (!pending) {
      pending = localWebActionContext(localHost, hostReference, LOCAL_OWNER_PERMISSIONS,
        signal && page ? AbortSignal.any([signal, page.signal]) : signal ?? page?.signal).then(caller => ({ ...caller,
        validate_authority: async (reference: ActionReference) => {
          page?.assertCurrent(); await caller.validate_authority?.(reference); page?.assertCurrent();
        }, assert_authority_current: (reference?: ActionReference, permissions?: readonly string[]) => {
          page?.assertCurrent(); requireSynchronous(caller.assert_authority_current?.(reference, permissions));
        } }));
      contexts.set(key, pending);
      pending.catch(() => { if (contexts.get(key) === pending) contexts.delete(key); });
    }
    return pending;
  };
  return {
    ...(homeDirectory ? { homeDirectory } : {}), scope: hostReference.project_id, actor_id: LOCAL_PERSON_ACTOR_ID,
    undoLifetime: webSurfaceSession() ?? composition.contextualUndoLifetime.signal,
    textReaders: () => projectActionLocaleReaders(localHost, hostReference),
    actions: () => {
      const client = localHost.actionClient(hostReference);
      return { discover: async select => select ? matchingActions(client, await context(), select) : client.discover(await context()),
        invoke: async (reference, input, signal) => client.invoke(await context(signal), reference, input) };
    },
    confirmReferences: async (picked, kinds) => localHost.search ? localHost.search.confirmReferences(hostReference.project_id, picked, kinds) : picked.map(() => false),
  };
}
