import type { HostAuthorizationAccess, HostPluginReach, HostProjects } from "./project-host-ports.js";
import path from "node:path";
import { assertCurrentHomeStorageOwner } from "./home-storage-lifetime.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors, type PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { StorageOwner } from "@molis-ai/molis-work-storage";
import type { PrologueSavedHistoryPort } from "@molis-ai/molis-work-service-agent-host";
import type { HostCompleteText } from "@molis-ai/molis-work-service-models";
import { homeConsentLedger } from "./home-plugin-store.js";
import type { InProcessAdmission, PluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginOwnerFilesEntry } from "./plugin-owner-files.js";
import type { PartitionPluginEntry, PluginPlatformEntry } from "./plugin-platform.js";
import type { StoredServiceAllows } from "./plugin-callers.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { MolisWorkLocalHostOptions } from "./project-host-options.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import type { AgentHostComposition } from "./agent-host-composition.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { homeBinding } from "@molis-ai/molis-work-host-base";

/**
 * What a plugin platform is given of the Home it runs in. A platform that reaches no Home in this process is given `null`
 * instead (a generated plugin's platform, a test that has no Home): a platform cannot be built without saying which.
 */
export interface PluginPlatformHome {
  readonly directory: string;
  /** When the Home's Host process started (`BL-540`); invariant across project close/reopen and plugin restarts. */
  readonly startedAt?: string;
  /**
   * The Host's model injection, read when a call needs it and never kept: a function stands in for the model (tests), `null`
   * says there is none, `undefined` says the Host was given nothing to inject. A project's platform can be started from the
   * Host or from the web path, whichever comes first, and both read the same injection here.
   */
  completeText(): HostCompleteText | null | undefined;
  /** What a person agreed to for the plugins of this Home: one answer for every project. */
  readonly consents: PluginConsentLedger;
  assertStorageOwner(): StorageOwner;
  /** The person's stored service allows on the Host's one permission service, read on each call; none refuses every ask (S-103, C-09). */
  storedServiceAllows(): StoredServiceAllows | undefined;
}

type HomeSideOptions = Pick<MolisWorkLocalHostOptions, "completeText" | "pluginFixtures" | "bundledPluginsDirectory" | "membersWithoutCatalog">;

/**
 * What each Home's Host was built with, by resolved path. A Home has one open Host at a time (its Agent service binds the
 * Home's inference once), so there is one entry per Home, and it leaves with its Host.
 */
const sides = homeBinding<{ host: HostAuthorizationAccess & HostPluginReach & HostProjects; options: HomeSideOptions; agents: () => AgentHostComposition; startedAt: string; platformHome?: PluginPlatformHome; catalog?: LocalWebCatalogRunner }>("home-side");
const unbinds = new WeakMap<object, () => void>();

/** An unscoped service call belongs to the personal partition, even before any project page opens. */
export async function openPersonalPlugins(home: string): Promise<void> {
  const side = sides.get(home);
  if (!side?.catalog || existingPartitionPluginHost(home)?.isPartitionOpen(PERSONAL_SPACE_PROJECT_ID)) return;
  const space = await side.catalog({ homeDirectory: home }, catalog => catalog.ensurePersonalSpace());
  const reference = molisWorkHostProjectReference({ projectId: space.project_id, databasePath: space.database_path });
  await side.host.withProject(reference, () => {}, { activatePlugins: true });
}

/** Project activations read the same catalog owner that settings commit to. */
export function bindPluginCatalog(host: HostAuthorizationAccess & HostPluginReach & HostProjects, home: string, catalog: LocalWebCatalogRunner): void {
  const side = sides.get(home);
  if (side?.host === host) side.catalog = catalog;
}

export function pluginCatalogFor(home: string): LocalWebCatalogRunner | undefined {
  return sides.get(home)?.catalog;
}

/**
 * Which plugins a partition of this Home enables now, as its Host's catalog judges them at this moment (`currentProjectPluginReach`):
 * undefined where no Host with a catalog serves the Home. A judge's `undefined` means the directory has no project verdict for that provider.
 */
export function partitionPluginReachNow(home: string, partitionId: string): ((pluginId: string) => boolean | undefined) | undefined {
  return sides.get(home)?.host.currentProjectPluginReach(partitionId);
}

/** The Home's one permission service (`UnifiedPermissionService`), as its Host holds it now; undefined where no Host serves the Home in this process. */
export function homePermissionServiceNow(home: string): UnifiedPermissionService | undefined {
  return sides.get(home)?.host.permissions?.service;
}

/** True while this Home's Host has no catalog bound and was built with `membersWithoutCatalog` (a Host whose Home never has a catalog: a test's, the demo seed's, the development door's). */
export function everyShippedPluginWithoutCatalog(home: string): boolean {
  const side = sides.get(home);
  return side !== undefined && side.catalog === undefined && side.options.membersWithoutCatalog === "every shipped plugin";
}

/**
 * Binds a Host to its Home when it is built: what a plugin platform reads of this Host (its model injection, the fixtures it was given)
 * and `agents`, the Host's one Agent service. Platforms read it when they start or when a call needs it, not here.
 */
export function bindHomeSide(host: HostAuthorizationAccess & HostPluginReach & HostProjects, homeDirectory: string, options: HomeSideOptions, agents: () => AgentHostComposition): void {
  unbinds.set(host, sides.bind(homeDirectory, { host, options, agents, startedAt: new Date().toISOString() }));
}

/** A closing Host leaves the Home side, so its successor can bind before teardown finishes. */
export function releaseHomeSide(host: HostAuthorizationAccess & HostPluginReach & HostProjects): void {
  unbinds.get(host)?.();
  unbinds.delete(host);
}

/** The Home for a platform to be given: what it reads of the Host is looked up on each call. */
export function pluginHomeFor(homeDirectory: string): PluginPlatformHome {
  const directory = path.resolve(homeDirectory);
  const side = sides.get(directory);
  if (side?.platformHome?.directory === directory) return side.platformHome;
  const home = { directory, ...(side?.startedAt ? { startedAt: side.startedAt } : {}), completeText: () => sides.get(directory)?.options.completeText,
    consents: homeConsentLedger(directory), assertStorageOwner: homeStorageAssertion(directory),
    storedServiceAllows: () => sides.get(directory)?.host.permissions?.storedAllows };
  if (side) side.platformHome = home;
  return home;
}

function homeStorageAssertion(directory: string): () => StorageOwner {
  const host = sides.get(directory)?.host;
  return () => {
    if (!host || sides.get(directory)?.host !== host) throw pluginErrors.grant_denied("Original plugin Home storage lease expired", { key: "common.error.invalid" });
    return assertCurrentHomeStorageOwner(host, directory);
  };
}

/** The existing, single Agent runtime of this Home; never creates a second runtime for a plugin. */
export function pluginAgentRuntime(home: PluginPlatformHome) {
  return sides.get(home.directory)?.agents();
}

/**
 * A plugin a Host is given for a test or a probe: a definition, or a start-list entry holding one.
 */
export type PluginFixture = PluginDefinition | (PluginOwnerFilesEntry & Pick<PluginPlatformEntry, "localePacks">);

/**
 * The test fixtures the Host bound to this Home was given, as start entries for a project's platform. A fixture is not
 * code the Host's build owns, so it may take no shipped plugin's id and runs in the Host's process only as the object the Host admitted.
 */
export function projectFixtureEntries(homeDirectory: string | undefined): PartitionPluginEntry[] {
  return pluginFixtureEntries(fixtureDeclarationsFor(homeDirectory, "project"));
}

/** Pure projection for cross-scope declaration checks; unrelated execution checks stay at the original startup entry. */
export function pluginFixtureDeclarations(fixtures: readonly PluginFixture[]): PartitionPluginEntry[] {
  return fixtures.map(fixture => ({
    ...("manifest" in fixture ? { definition: fixture } : fixture),
    async preparePartitionSync() { /* The fixture is already loaded in this process. */ },
  }));
}

/**
 * What a Host given test fixtures admits to its Runtimes' process without owning them (S-75 ⑥): the fixtures it starts, and the
 * definitions its test installs by hand (`pluginFixtures.installed`, a set the test fills before it installs). Objects, as given.
 */
export function fixtureAdmission(entries: readonly PluginPlatformEntry[], installed: ReadonlySet<PluginDefinition> | undefined): InProcessAdmission {
  const listed = new Set(entries.map(entry => entry.definition));
  return { admit: { has: definition => listed.has(definition) || installed?.has(definition) === true } };
}

/** The set of definitions the test Host bound to this Home was told it would install by hand. */
export function installedFixturesFor(homeDirectory: string | undefined): ReadonlySet<PluginDefinition> | undefined {
  return homeDirectory ? sides.get(homeDirectory)?.options.pluginFixtures?.installed : undefined;
}

/** The bundled folder the Host bound to this Home was given (a test's), or none: the release's own (`bundledPackagesDirectory`). */
export function bundledDirectoryFor(homeDirectory: string | undefined): string | undefined {
  return homeDirectory ? sides.get(homeDirectory)?.options.bundledPluginsDirectory : undefined;
}

/** A Host's test fixtures run in each partition beside the built-ins (batch 109-3): there is no Home start list for them. */
export function fixtureDeclarationsFor(homeDirectory: string | undefined, scope: "home" | "project"): PartitionPluginEntry[] {
  return scope === "home" ? [] : pluginFixtureDeclarations(homeDirectory ? sides.get(homeDirectory)?.options.pluginFixtures?.project ?? [] : []);
}

/** Both scopes use the same in-process fixture declarations, which the Host does not own. */
export function pluginFixtureEntries(fixtures: readonly PluginFixture[]): PartitionPluginEntry[] {
  return pluginFixtureDeclarations(fixtures).map(entry => {
    const { definition } = entry;
    if (definition.execution === "sandbox") throw new Error(`Fixture plugin ${definition.manifest.plugin_uuid} cannot use sandbox execution`);
    return { ...entry };
  });
}

const savedHistoryReaders = homeBinding<PrologueSavedHistoryPort>("saved-history");

/** Binds the Home's saved session-history port once per open Host. */
export function bindSavedHistory(home: string, port: PrologueSavedHistoryPort): () => void {
  const bound = savedHistoryReaders.get(home);
  if (bound && bound !== port) {
    throw new ActionError("actions.home_mismatch", "Session history Home already bound", { text_key: "common.error.forbidden" });
  }
  return savedHistoryReaders.bind(home, port);
}

/** Reads the Home's bound saved session-history port, failing closed if unconfigured. */
export function savedHistoryFor(home: string): PrologueSavedHistoryPort {
  const value = savedHistoryReaders.get(home);
  if (!value) throw new ActionError("actions.plugin_unavailable", "Session history service not configured", { text_key: "common.error.unavailable" });
  return value;
}
