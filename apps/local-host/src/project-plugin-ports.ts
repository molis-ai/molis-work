import { isInstalledPackage, isPersonalSkillPack, type InstalledPackageRepair } from './installed-plugin-common.js';
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { registeredInstallationManifest } from "./ui-text-provider.js";
import { inLanguagePreview, languagePreviewUnavailable } from "./web-locale.js";
import { ActionError, LOCAL_PERSON_ACTOR_ID, requireSynchronous, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors, type PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AgentHostComposition } from "./agent-host-composition.js";
import { observeReviewSettlements, type AgentWritePlaces } from "./review-settlement-events.js";
import { agentContinuationStarts } from "./agent-continuation-starts.js";
import { ensureInstalledPlugins, runningInstalledPlugins } from "./installed-plugin-host.js";
import { installedPluginEntries, installedPluginManifest } from "./plugin-installation-directory.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import type { InstalledPluginEntry } from "./plugin-installed-view.js";
import { sameInstalledRelease, type InstalledRelease, type PackageInstallChoices } from "./installed-release.js";
import type { LocalHost } from "./local-host.js";
import type { MolisWorkLocalHost, MolisWorkLocalHostOptions, MolisWorkProjectRuntime } from "./project-host.js";
import { ensureProjectPlugins, refreshRunningProjectPlugins, runningProjectPlatform, type ProjectPluginState } from "./project-plugins.js";
import { readCatalogAccess } from "./team-catalog-access.js";
import { partitionMembersMoved } from "./project-workspace-actions.js";
import { hostLog } from "./host-log.js";
import { acceptDemoProjectRequirements } from "./plugin-demo-seed.js";
import { hostDependencyCheck } from "./plugin-actions-client.js";
import type { HomePluginHost } from "./home-plugins.js";
import type { ProjectPackageControl } from "./plugin-install-service.js";
import type { PartitionMembers } from "./installed-plugin-host.js";
import type { SurfaceInstallCatalog } from "./surface-installation.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import { projectReachStamp } from "./project-action-availability.js";
import { personalSpaceMembershipOf, readPartitionMembership, readPartitionPluginMembershipSet, type PartitionMembershipRead } from "./project-plugin-enablement.js";
import { controlOutcome, type PackageControlOutcome } from "./uninstall-retained.js";
import { isPendingUninstall } from "./installed-plugin-lifecycle.js";
import { runningPluginTextIn } from "./running-plugin-text.js";

/**
 * What the project's plugin ports are read from. `agents` is read when a call needs it, not when the Host is built: the
 * Agent service is attached to the Host afterwards.
 */
export interface ProjectPluginHost {
  readonly host: LocalHost<MolisWorkProjectRuntime>;
  readonly localHost?: MolisWorkLocalHost;
  readonly options: MolisWorkLocalHostOptions;
  agents(): AgentHostComposition | undefined;
  ownerClosing?(): boolean;
  /** The Home's plugin host, which runs a package that asks for the Home (BL-628); none when the Host has no Home. */
  homePlugins(): HomePluginHost | undefined;
  /** The project catalog, which holds what each partition enables (`partition_plugins`); none before the Host bound its Home. */
  catalog?(): LocalWebCatalogRunner | undefined;
  readCatalog?<T>(read: (catalog: MolisWorkProjectCatalog) => T): T | undefined;
}

/** What a partition enables, read from the project catalog: where a signed package counts as installed (batch 109-3). */
const catalogProject = (catalog: { listPartitions(): readonly { project_id: string }[] }, projectId: string) => catalog.listPartitions().some(row => row.project_id === projectId);

/**
 * Each partition's members as last read, kept while the catalog stays at the same live stamp (`projectReachStamp`): the installed plugins of a
 * partition read them again before every prepared request (`refreshPublicActions`), and any write to the catalog, a membership change among
 * them, changes the stamp before the next read. A catalog inside a transaction has no stamp and is read live.
 */
const membersRead = new WeakMap<object, Map<string, { readonly stamp: string; readonly members: PartitionMembers | null }>>();

function readPartitionMembers(catalog: MolisWorkProjectCatalog, projectId: string): PartitionMembers | null {
  const before = projectReachStamp(catalog), kept = before === null ? undefined : membersRead.get(catalog)?.get(projectId);
  if (kept && kept.stamp === before) return kept.members;
  // A partition the catalog does not list has no membership to read: unknown (`readPartitionMembership`), so nothing starts, stops or is written.
  const members = catalogProject(catalog, projectId)
    ? { plugins: catalog.projectPluginMembership(projectId).plugins, disabled: catalog.disabledPartitionPlugins(projectId) } : null;
  if (before !== null && projectReachStamp(catalog) === before) {
    let entries = membersRead.get(catalog);
    if (!entries) membersRead.set(catalog, entries = new Map());
    entries.set(projectId, { stamp: before, members });
    for (const oldest of entries.keys()) {
      if (entries.size <= 64) break;
      entries.delete(oldest);
    }
  }
  return members;
}

/** The partition's membership as installed packages take it: the same read, and the same rule, as the built-in plugins (C-09). */
function partitionMembership(source: ProjectPluginHost, projectId: string): (() => Promise<PartitionMembershipRead<PartitionMembers>>) | undefined {
  const home = source.options.homeDirectory;
  if (!home) return undefined;
  return () => readPartitionMembership(home, catalog => readPartitionMembers(catalog, projectId));
}

/**
 * Records (`off`) or clears the person's 「停用」 of a member of this partition in the project catalog (`partition_plugins`, user decision
 * 2026-11-28): it is what keeps the installation off here after a Host restart, and in no other partition. A stop the system makes is not.
 */
function rememberSwitch(source: ProjectPluginHost, projectId: string): ((pluginId: string, off: boolean) => Promise<void>) | undefined {
  const runner = source.catalog?.(), home = source.options.homeDirectory;
  if (!runner || !home) return undefined;
  return async (pluginId, off) => {
    await runner({ homeDirectory: home }, async catalog => {
      if (!catalogProject(catalog, projectId)) return;
      // A personal Skill pack runs in every partition without a member row there (user decision 2026-11-28): switched off here, it gets one,
      // so the 「停用」 kept with it holds after a restart too.
      if (off && !catalog.projectPluginMembershipWithRevision(projectId).plugins.includes(pluginId)) {
        const access = await readCatalogAccess(home);
        access.require("manageProjectPlugins");
        const current = catalog.projectPluginMembershipWithRevision(projectId);
        if (!current.plugins.includes(pluginId))
          catalog.setProjectPlugin(projectId, LOCAL_PERSON_ACTOR_ID, { plugin_id: pluginId, enabled: true, expected_revision: current.revision });
      }
      catalog.setPartitionPluginDisabled(projectId, pluginId, LOCAL_PERSON_ACTOR_ID, off);
    });
  };
}

/**
 * Enables a package in the partition it was installed into, with what its Manifest turns on with it (`dependencies[].enable_with`, V9): the
 * catalog's registry knows the package once its installation stands, and enables its companions in the same change.
 */
function enableInPartition(source: ProjectPluginHost, projectId: string, moved: (members: { builtins: boolean }) => void): ((pluginId: string) => Promise<boolean>) | undefined {
  const runner = source.catalog?.(), home = source.options.homeDirectory;
  if (!runner || !home) return undefined;
  return async pluginId => {
    const access = await readCatalogAccess(home);
    const change = await runner({ homeDirectory: home }, catalog => {
      access.require("manageProjectPlugins");
      if (!catalogProject(catalog, projectId)) return null;
      const current = catalog.projectPluginMembershipWithRevision(projectId);
      // Installed into it now: an earlier 「停用」 of the same plugin here (kept with the member row across an uninstall) does not hold the new installation off.
      if (current.plugins.includes(pluginId)) {
        catalog.setPartitionPluginDisabled(projectId, pluginId, LOCAL_PERSON_ACTOR_ID, false);
        return true as const;
      }
      const saved = catalog.setProjectPlugin(projectId, LOCAL_PERSON_ACTOR_ID, { plugin_id: pluginId, enabled: true, expected_revision: current.revision });
      return { before: current.plugins, after: saved.plugins };
    });
    // The package and what it enables with it (`dependencies[].enable_with`) are members now, as a membership action would have made them.
    if (!change) return false;
    if (change !== true) moved(partitionMembersMoved(home, projectId, change.before, change.after));
    return true;
  };
}

/**
 * The person's own Skill pack replaced by one for a project (user decision 2026-11-28) is in the partition it was installed into alone: every
 * other partition the old pack was a member of leaves it.
 */
function leaveOtherPartitions(source: ProjectPluginHost, projectId: string): ((pluginId: string) => Promise<void>) | undefined {
  const runner = source.catalog?.(), home = source.options.homeDirectory;
  if (!runner || !home) return undefined;
  return async pluginId => {
    const access = await readCatalogAccess(home);
    await runner({ homeDirectory: home }, catalog => {
      access.require("manageProjectPlugins");
      for (const { project_id: other } of catalog.listPartitions()) {
        if (other === projectId) continue;
        const current = catalog.projectPluginMembershipWithRevision(other);
        if (current.plugins.includes(pluginId)) catalog.setProjectPlugin(other, LOCAL_PERSON_ACTOR_ID, { plugin_id: pluginId, enabled: false, expected_revision: current.revision });
      }
    });
  };
}

export async function readyAgentHost(source: Pick<ProjectPluginHost, "agents">) {
  const service = source.agents();
  await service?.ready;
  return service?.agentHost;
}

/** Reuse the complete production composition, without restoring external MCP or executing an Agent. */
export async function withPreparedProject<Result>(source: ProjectPluginHost, reference: LocalHostProjectReference,
  operation: (runtime: MolisWorkProjectRuntime) => Result | Promise<Result>, activatePlugins = false): Promise<Result> {
  if (inLanguagePreview()) {
    const result = await source.host.withExistingRuntime(reference, async runtime => {
      if (!await runningProjectPlatform(runtime.store, runtime.project_id)
        || source.options.homeDirectory && !await runningInstalledPlugins(runtime.store, runtime.project_id)) throw languagePreviewUnavailable();
      return { value: await operation(runtime) };
    });
    if (!result) throw languagePreviewUnavailable();
    return result.value;
  }
  const opened = activatePlugins ? await ensureProjectPluginActions(source, reference) : undefined;
  return source.host.withRuntime(reference, async runtime => { await prepareInstalledPlugins(source, reference, runtime, opened); return operation(runtime); });
}

/** The plugins installed in this project (generated, installed from the market): their actions join the project's directory. */
export async function prepareInstalledPlugins(source: ProjectPluginHost, reference: LocalHostProjectReference, runtime: MolisWorkProjectRuntime,
  /** The project's platform this request already opened; it is opened once per request, never again here. */
  opened?: ProjectPluginState): Promise<void> {
  if (!source.options.homeDirectory) return;
  // The installed plugins run on the project's platform (47-1 B): one that did not start runs none of them, and its page says why.
  // Preparing reads never starts the project's plugins: only a caller that activates them (or a platform already running) brings them in,
  // so a page's several prepared reads do not each re-read the project's plugin list either.
  const ready = opened ? !!opened.platform : !!await runningProjectPlatform(runtime.store, runtime.project_id);
  if (!ready) return;
  await (await installedPluginsOf(source, reference, runtime, true)).refreshPublicActions();
}

/** Prepare the actual providers for the action entrance; a preview reads the prepared directory and cannot reconcile it. */
export async function prepareProjectActionDirectory(source: ProjectPluginHost, reference: LocalHostProjectReference, signal?: AbortSignal): Promise<void> {
  const opened = await ensureProjectPluginActions(source, reference);
  signal?.throwIfAborted();
  if (inLanguagePreview()) return;
  await source.agents()?.restoreExternalMcp(reference);
  signal?.throwIfAborted();
  await source.host.withRuntime(reference, runtime => prepareInstalledPlugins(source, reference, runtime, opened));
  signal?.throwIfAborted();
}

async function installedPluginsOf(source: ProjectPluginHost, reference: LocalHostProjectReference, runtime: MolisWorkProjectRuntime, platformOpen = false) {
  const { host, options } = source;
  // The installed plugins run on the project's one platform (47-1 B): open it with the Runtime's own stores first, unless this request already did.
  if (!platformOpen) await ensureProjectPlugins(projectPluginPorts(source, reference, runtime));
  const membership = partitionMembership(source, runtime.project_id);
  return ensureInstalledPlugins({ store: runtime.store, projectId: runtime.project_id, homeDirectory: options.homeDirectory!, actorId: LOCAL_PERSON_ACTOR_ID, ...membership ? { membership } : {},
    routePrefix: options.projectRoutePrefix?.(reference.project_id) ?? `/projects/${encodeURIComponent(reference.project_id)}`,
    dependencyCheck: hostDependencyCheck(host.client(reference)),
    actions: { registry: host.actionRegistry(reference), client: { ...host.actionClient(reference), ...host.syncActionClient(reference) }, scenes: host.sceneClient(reference), project_id: reference.project_id,
      // This internal directory is already in a prepared Host; recursing through the public entry would wait on itself.
      inspect: caller => host.inspectActions(caller, reference) } });
}

const projectScopeOpen = (source: ProjectPluginHost, projectId: string) => !source.ownerClosing?.() && source.host.lifecycle() === "running"
  && source.host.projects().some(row => row.project_id === projectId && row.state !== "closing");

/** Installs a release read from a signed package in the project the person is in; the project's installed plugins are the ones that run it. */
export async function installPackageInProject(source: ProjectPluginHost, projectId: string, release: InstalledRelease, assertCurrent?: () => void, complete?: () => void, choices?: PackageInstallChoices): Promise<(() => void) | undefined> {
  const reference = source.host.projects().find(row => row.project_id === projectId);
  if (!reference || !source.options.homeDirectory) throw new ActionError("actions.scope_mismatch", "安装需要一个打开的项目");
  const access = await readCatalogAccess(source.options.homeDirectory);
  const assertInstallCurrent = () => {
    assertCurrent?.();
    access.require("manageProjectPlugins");
  };
  assertInstallCurrent();
  return source.host.withRuntime(reference, async runtime => {
    const installed = await installedPluginsOf(source, reference, runtime);
    assertInstallCurrent();
    const scopeOpen = () => projectScopeOpen(source, projectId);
    let companions = false, targetJoined = false;
    const addToPartition = enableInPartition(source, projectId, members => { companions ||= members.builtins; });
    const enableHere = addToPartition && (async (pluginId: string) => { targetJoined = await addToPartition(pluginId); });
    const onlyHere = leaveOtherPartitions(source, projectId);
    const { predecessorGrants, ...installationChoices } = choices ?? {};
    const members = () => source.readCatalog?.(catalog => readPartitionMembers(catalog, projectId)?.plugins);
    const currentTarget = () => installed.records().find(record => record.plugin_id === release.pluginId);
    let installedTarget: PluginInstanceRecord | undefined;
    const captureTarget = predecessorGrants ? () => {
      assertInstallCurrent();
      installedTarget = currentTarget();
      const manifest = release.packaged.manifest;
      if (!installedTarget || installedTarget.publisher_signature !== manifest.publisher.signature
        || installedTarget.manifest_digest !== pluginManifestDigest(manifest)) {
        throw pluginErrors.preview_unknown("新插件的安装已变化，请重新预览");
      }
      complete?.();
    } : complete;
    await installed.installPackage(release, { consent: true, assertCurrent: assertInstallCurrent, scopeOpen, complete: captureTarget, ...installationChoices, ...enableHere ? { enableHere } : {}, ...onlyHere ? { onlyHere } : {} });
    // A built-in plugin it enabled with it starts now; one that does not start yet starts on the project's next request, the install stands.
    if (companions) await refreshRunningProjectPlugins(runtime.store, projectId)
      .catch(error => hostLog.warn("projects", "project_plugins_refresh_failed", error, { project_id: projectId }));
    if (!predecessorGrants) return undefined;
    const target = installedTarget;
    if (!target || !targetJoined) {
      throw new ActionError("actions.scope_mismatch", "新插件未能加入原空间");
    }
    // The installer runs this last, after all ordinary install and cleanup steps have settled.
    return () => {
      assertInstallCurrent();
      if (!scopeOpen()) throw new ActionError("actions.host_closed", "插件安装的空间已关闭");
      const { expected, copy } = predecessorGrants;
      const activeMembers = members();
      const currentSource = installed.records().find(record => record.install_id === expected.install_id);
      const current = currentTarget();
      if (!activeMembers?.includes(expected.plugin_id) || !activeMembers.includes(target.plugin_id)
        || !currentSource || currentSource.plugin_id !== expected.plugin_id || currentSource.publisher_signature !== expected.publisher_signature
        || !sameInstalledRelease(expected, currentSource) || current?.publisher_signature !== target.publisher_signature
        || !sameInstalledRelease(target, current)) {
        throw pluginErrors.preview_unknown("插件安装已变化，请重新预览");
      }
      copy();
    };
  });
}

/**
 * Switches one package installation of the project off or on, or takes it off (BL-623). Only an installation that came from a package is
 * reached here. Answers the state the installation is in afterwards.
 */
export async function controlPackageInProject(source: ProjectPluginHost, projectId: string, input: ProjectPackageControl): Promise<PackageControlOutcome> {
  const reference = source.host.projects().find(row => row.project_id === projectId);
  if (!reference || !source.options.homeDirectory) throw new ActionError("actions.scope_mismatch", "需要一个打开的项目");
  return await source.host.withRuntime(reference, async runtime => {
    const installed = await installedPluginsOf(source, reference, runtime), { plugin_id: pluginId, action } = input;
    const read = () => installed.records().find(item => item.plugin_id === pluginId);
    const remember = rememberSwitch(source, projectId);
    if (action === "enable") {
      const { caller, expected_installation: expected } = input;
      const current = () => {
        caller.signal?.throwIfAborted();
        requireSynchronous(caller.assert_authority_current?.());
        if (!projectScopeOpen(source, projectId)) throw new ActionError("actions.host_closed", "项目运行环境已关闭");
        const record = read();
        // A retired row the 插件 list still shows (its clean-up to retry, BL-915) is no installation to switch on: say so, not that the row changed.
        if (!record && expected.scope === "project" && installed.platform.runtime.list().some(item => item.plugin_id === pluginId
          && item.install_id === expected.install_id && item.installation_generation === expected.installation_generation && item.state === "uninstalled"))
          throw pluginErrors.state_invalid("这个插件已经卸载，不能再启用；可以重新安装");
        if (expected.scope !== "project" || !record || record.execution !== "sandbox" || record.install_id !== expected.install_id
          || record.installation_generation !== expected.installation_generation || record.version !== expected.version
          || record.manifest_digest !== expected.manifest_digest)
          throw new ActionError("actions.provider_replaced", "原项目插件安装已变化，请重新查看");
        return record;
      };
      await caller.beforeEffect();
      const installation = current(), release = installed.packageOf(pluginId);
      if (!release) throw pluginErrors.state_invalid("这个项目里没有从签名的包装进来的这个插件");
      await installed.lifecycle(action, release, { enable: { installation, beforeEffect: caller.beforeEffect, assertCurrent: current } });
      await caller.beforeEffect();
      if (current().state !== "running") throw new ActionError("actions.provider_replaced", "原插件已退出运行，请重新查看");
      // Running again here: the person's 「停用」 no longer holds it off after a restart.
      await remember?.(pluginId, false);
      installed.noteSwitchedOff(pluginId, false);
      return controlOutcome("running");
    }
    // Taken off from its trusted row alone (BL-915): its package, gone or altered as it may be, is not read.
    if (action === "uninstall") {
      const retained = await installed.uninstall(pluginId, { keepData: input.keep_data, ...input.target ? { target: input.target } : {}, ...input.assertCurrent ? { assertCurrent: input.assertCurrent } : {} });
      // The installation is gone: a 「停用」 of it here goes with it.
      await remember?.(pluginId, false);
      installed.noteSwitchedOff(pluginId, false);
      await installed.refreshPublicActions();
      return controlOutcome(read()?.state ?? "uninstalled", retained);
    }
    const release = installed.packageOf(pluginId);
    if (!release) throw pluginErrors.state_invalid("这个项目里没有从签名的包装进来的这个插件");
    if (remember && source.readCatalog?.(catalog => !catalog.projectPluginMembershipWithRevision(projectId).plugins.includes(pluginId)))
      (await readCatalogAccess(source.options.homeDirectory!)).require("manageProjectPlugins");
    input.assertCurrent?.();
    await installed.lifecycle(action, release, {});
    // The person's 「停用」 is kept in this partition's member row (user decision 2026-11-28): it stays off here after a Host restart until
    // they enable it again, and the same installation keeps running in the other partitions. The Home's install row is not touched.
    input.assertCurrent?.();
    await remember?.(pluginId, true);
    installed.noteSwitchedOff(pluginId, true);
    await installed.refreshPublicActions();
    return controlOutcome(read()?.state ?? "uninstalled");
  });
}

/** Restore the current release in the scope named by the protected action context. */
export async function repairInstalledPackage(source: ProjectPluginHost, input: InstalledPackageRepair, caller: ActionExecutionContext) {
  const check = () => {
    caller.signal?.throwIfAborted();
    requireSynchronous(caller.assert_authority_current?.());
  };
  // A signed package runs in a partition (batch 109-3): there is no Home installation to repair.
  if (input.expected_installation.scope === "home") throw new ActionError("actions.scope_mismatch", "签名包只装在空间里");
  const reference = source.host.projects().find(row => row.project_id === caller.project_id);
  if (!reference || !source.options.homeDirectory) throw new ActionError("actions.scope_mismatch", "需要一个打开的项目");
  return source.host.withRuntime(reference, async runtime => {
    const installed = await installedPluginsOf(source, reference, runtime);
    await caller.beforeEffect();
    return installed.recovery.repair(input, () => {
      check();
      if (!projectScopeOpen(source, reference.project_id)) throw new ActionError("actions.host_closed", "项目运行环境已关闭");
    });
  });
}


/** A catalog only sees an open scope; this never starts its Runtime or asks what a caller may invoke. */
export async function installationPresentationCatalog(source: ProjectPluginHost, projectId: string | null): Promise<SurfaceInstallCatalog> {
  const home = source.homePlugins();
  if (projectId === null && home) return home.installationScope.catalog();
  const reference = source.host.projects().find(row => row.project_id === projectId);
  const catalog = reference && await source.host.withExistingRuntime(reference, runtime => ({
    projectId: runtime.project_id, home: source.options.homeDirectory, db: runtime.store.db, registry: source.host.actionRegistry(reference),
  }));
  if (!catalog) throw pluginErrors.declaration_invalid("呈现声明的安装范围不可读");
  return catalog;
}

/** The installation facts and live display words behind an already prepared action directory. */
export function projectActionInstallationsIn({ store, project_id }: MolisWorkProjectRuntime, localHost: MolisWorkLocalHost) {
  const records = pluginInstallRecords(store.db);
  return {
    get: records.get, list: records.list,
    manifest: (id: string) => installedPluginManifest(store.db, id)?.manifest,
    text: runningPluginTextIn({ store, localHost, projectId: project_id }),
  };
}

/** The plugins installed in a project, each with the Manifest it was installed with; the project's built-in plugins are started first so they are listed too. */
export async function installedPluginsInProject(source: ProjectPluginHost, projectId: string, keptFor?: string): Promise<InstalledPluginEntry[]> {
  const reference = source.host.projects().find(row => row.project_id === projectId);
  if (!reference) throw new ActionError("actions.scope_mismatch", "需要一个打开的项目");
  await ensureProjectPluginActions(source, reference);
  const entries = await source.host.withRuntime(reference, async runtime => {
    const installed = source.options.homeDirectory ? await installedPluginsOf(source, reference, runtime, true) : undefined;
    // Why a package of this project is not running, when its plugin host knows; a plugin of the Host's build has none here.
    // An uninstall whose clean-up did not finish stays listed, stopped, so the person can retry it with the same choice (BL-915).
    const pending = (installed?.pendingUninstalls() ?? []).map(record => ({ record, manifest: undefined }));
    // A signed package is listed where it is installed (enabled in this partition, batch 109-3); the Home's row of one installed elsewhere is not this partition's.
    const here = installed ? new Set(installed.records().map(record => record.plugin_id)) : undefined;
    const elsewhere = (record: InstalledPluginEntry["record"]) => !!here && isInstalledPackage(record) && record.state !== "uninstalled" && !here.has(record.plugin_id);
    return [...installedPluginEntries(runtime.store.db, keptFor).filter(entry => !isPendingUninstall(entry.record) && !elsewhere(entry.record)), ...pending].map(entry => ({ ...entry, recoveryCode: installed?.recoveryErrors.code(entry.record.plugin_id) }));
  });
  return entries;
}

/**
 * The plugins that run as the Home's own instance, each with the Manifest the Home runs it by (BL-700) and why it is not running when the Home
 * knows (BL-715).
 */
export async function installedHomePlugins(homePlugins: HomePluginHost | undefined, keptFor?: string): Promise<InstalledPluginEntry[]> {
  if (!homePlugins) return [];
  await homePlugins.ready();
  return observedHomePlugins(homePlugins, keptFor);
}

/**
 * 「个人空间里的插件」 on the Host settings door (`plugins.home.installed.list@1`): the Home's one install table lists every partition's
 * installations. Its registered surfaces, personal partition members and personal Skill packs are selected by the same membership
 * check the Home kit and Skill catalog use.
 */
export async function personalSpacePlugins(source: ProjectPluginHost, keptFor?: string): Promise<InstalledPluginEntry[]> {
  const homePlugins = source.homePlugins(), home = source.options.homeDirectory;
  const rows = await personalSpacePluginRows(homePlugins, home, keptFor);
  if (!homePlugins || !rows.length) return rows;
  const homeOwn = new Set(homePlugins.registered().map(entry => entry.manifest.plugin_uuid));
  const membership = await readPartitionPluginMembershipSet(home, PERSONAL_SPACE_PROJECT_ID);
  return rows.filter(({ record, manifest }) => personalSpaceMembershipOf(record, {
    homeOwn, membership, isPersonalSkill: isPersonalSkillPack(manifest),
  }));
}

/** A personal-space read includes installations with a library per partition. Their install record lives in the same Home table. */
export async function personalSpacePluginRows(homePlugins: HomePluginHost | undefined, home?: string, keptFor?: string): Promise<InstalledPluginEntry[]> {
  if (!homePlugins) return [];
  const platform = await homePlugins.ready();
  const packages = home ? new PluginPackageStore(home) : undefined;
  return observedHomePlugins(homePlugins, keptFor, platform.runtime.list()).map(({ record, manifest }) => ({
    record, manifest: manifest ?? registeredInstallationManifest(record) ?? packages?.installedManifest(record),
  }));
}

export function observedHomePlugins(homePlugins: HomePluginHost, keptFor?: string, records = homePlugins.installations()): InstalledPluginEntry[] {
  return records.filter(record => record.state !== "uninstalled" || isPendingUninstall(record) || (record.plugin_id === keptFor && record.retain_private_data))
    .map(record => ({ record, manifest: homePlugins.manifest(record.plugin_id) }));
}

/** The project's built-in Runtime plugins (Coding, Files, Git, ...): started once per project, their actions registered. */
export function ensureProjectPluginActions(source: ProjectPluginHost, reference: LocalHostProjectReference): Promise<ProjectPluginState> {
  return source.host.withRuntime(reference, runtime => ensureProjectPlugins(projectPluginPorts(source, reference, runtime)));
}

/** The ports the project's plugin platform opens with: the Runtime's stores, its action directory and the Agent observers. */
/** Runs `work` with a partition's plugin ports, opening its runtime when needed but never its project platform (the per-partition assembly's opener). */
export function withPartitionPluginPorts<Result>(source: ProjectPluginHost, reference: LocalHostProjectReference,
  work: (ports: Parameters<typeof ensureProjectPlugins>[0]) => Promise<Result>): Promise<Result> {
  return source.host.withRuntime(reference, runtime => work(projectPluginPorts(source, reference, runtime)));
}

function projectPluginPorts(source: ProjectPluginHost, reference: LocalHostProjectReference, runtime: MolisWorkProjectRuntime): Parameters<typeof ensureProjectPlugins>[0] {
  const { host, options } = source;
  const agents = () => source.agents();
  return {
    store: runtime.store, artifacts: runtime.artifacts, processItems: runtime.processItems, projectId: runtime.project_id, actorId: LOCAL_PERSON_ACTOR_ID, homeDirectory: options.homeDirectory,
    dependencyCheck: hostDependencyCheck(host.client(reference)),
    ...(source.localHost ? { acceptDemoRequirements: items => acceptDemoProjectRequirements(source.localHost!, reference, items) } : {}),
    actions: { registry: host.actionRegistry(reference), client: { ...host.actionClient(reference), ...host.syncActionClient(reference) }, scenes: host.sceneClient(reference), project_id: reference.project_id },
    ...(agents() ? { observeReviewSettlements: listener => observeReviewSettlements(agents()!.agentHost.reviews, runtime.project_id, listener,
      agentWritePlaces(source, runtime.project_id)), observeContinuations: listener => agentContinuationStarts(agents()!.agentHost).observeProject(runtime.project_id, listener) } : {}),
  };
}

/** Where an Agent's approved write in this project landed (BL-366): its round's frozen directory, and the project's workspaces. */
function agentWritePlaces(source: ProjectPluginHost, projectId: string): AgentWritePlaces {
  return {
    async runDirectory(run) {
      const host = source.agents()?.agentHost;
      for (const { runtime_id } of host?.descriptors() ?? []) {
        const view = await host!.adapter(runtime_id).read(run).catch(() => null);
        if (view) return view.frozen.directory?.canonical_path ?? null;
      }
      return null;
    },
    async workspaces() {
      const { workspacesFor, workspaceFor } = source.options;
      if (workspacesFor) return workspacesFor(projectId);
      const one = await workspaceFor?.(projectId);
      return one ? [one] : [];
    },
  };
}
