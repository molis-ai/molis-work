import type { InstalledPluginPlatform } from "./installed-plugin-lifecycle.js";
import { createProjectJudgments } from "./judgment-uses.js";
import type { HostActionClients, HostAuthorizationAccess, HostHomeParts, HostPluginReach } from "./project-host-ports.js";
import { hasPackage, isPersonalScopePackage, type InstalledPackageRepair } from './installed-release.js';
import { preinstalledPackageOf } from "./preinstalled-packages.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { homeInstallationDirectory, pluginReachDirectory } from "./effective-plugin-manifests.js";
import { installedManifestMatches } from "./installed-stage-identity.js";
import { inLanguagePreview, languagePreviewUnavailable, hostLog } from "@molis-ai/molis-work-host-base";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionExecutionContext, assertCallerCurrent } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors, type PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AgentHostComposition } from "./agent-host-composition.js";
import { observeReviewSettlements, type AgentWritePlaces } from "./periodic-tasks.js";
import { currentInstalledPluginHost, ensureInstalledPlugins, runningInstalledPlugins, type InstalledPluginHostOptions } from "./installed-plugin-host.js";
import { installedPluginEntries, installedPluginManifest, isPackageReadFailure } from "./installed-stage-identity.js";
import { packageToPutBack } from "./plugin-studio/put-back.js";
import { recordBuildMemberPermissions } from "./permission-host.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { assertTrialMayJoin } from "./plugin-trial.js";
import type { InstalledPluginEntry } from "./installed-stage-identity.js";
import type { InstalledPackageControl, InstalledRelease } from "./installed-release.js";
import type { LocalHost } from "./local-host.js";
import type { MolisWorkLocalHostOptions, MolisWorkProjectRuntime } from "./project-host-options.js";
import { ensureProjectPlugins, refreshRunningProjectPlugins } from "./project-plugins.js";
import {
  personalSpaceMembershipOf,
  projectMembership,
  projectReachState,
  readPartitionMembership,
  readPartitionPluginMembershipSet,
  runningProjectPluginState,
  withPartitionMembershipCatalog,
  type ProjectPluginState,
} from "./project-plugin-state.js";
import { readCatalogAccess } from "./team-spaces.js";
import { partitionMembersMoved } from "./project-workspace-actions.js";
import { hostDependencyCheck } from "./plugin-actions-client.js";
import type { ShelfPart } from "./shelf-part.js";
import { withReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { holdsInstalledEdition, readPluginRuntimeRecords } from "@molis-ai/molis-work-plugin-runtime";
import { perPartitionPlugins } from "./partition-plugin-host.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import type { ProjectPackageControl } from "./plugin-install-service.js";
import type { SurfaceInstallCatalog } from "./surface-installation.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { controlOutcome, type PackageControlOutcome } from "./code-package.js";
import { isPendingUninstall } from "./installed-release.js";
import { runningHomePluginText, runningPluginTextIn } from "./running-plugin-text.js";

/**
 * What the project's plugin ports are read from. `agents` is read when a call needs it, not when the Host is built: the
 * Agent service is attached to the Host afterwards.
 */
export interface ProjectPluginHost {
  readonly host: LocalHost<MolisWorkProjectRuntime>;
  readonly localHost?: HostAuthorizationAccess & HostHomeParts & HostPluginReach & Pick<HostActionClients, "actionClient" | "homeActionClient" | "localPersonContext">;
  readonly options: MolisWorkLocalHostOptions;
  agents(): AgentHostComposition | undefined;
  ownerClosing?(): boolean;
  /** The Host's permission service for the platform services a partition's plugins use (batch 113 P3); required, so a partition never answers from the installation's grants. */
  servicePermits(projectId: string): NonNullable<import("./project-plugins.js").ProjectPluginPorts["servicePermits"]>;
  /** Shelf, the platform part the Host mounts in its Home (`ShelfPart`); none when the Host has no Home. */
  shelf(): ShelfPart | undefined;
  /** The project catalog, which holds what each partition enables (`partition_plugins`); none before the Host bound its Home. */
  catalog?(): LocalWebCatalogRunner | undefined;
}

/** What a partition enables, read from the project catalog: where a package counts as installed (batch 109-3). */
const catalogProject = (catalog: { listPartitions(): readonly { project_id: string }[] }, projectId: string) => catalog.listPartitions().some(row => row.project_id === projectId);

/** A project page and a prepared action can each be first to open this owner. Both restore only this partition's installations and switches. */
export function ensureProjectInstalledPlugins(options: InstalledPluginHostOptions) {
  return ensureInstalledPlugins({ ...options, membership: () => readPartitionMembership(options.homeDirectory,
    catalog => projectMembership(catalog, options.projectId)?.stored ?? null) });
}

/**
 * Records (`off`) or clears the person's 「停用」 of a member of this partition in the project catalog (`partition_plugins`, user decision
 * 2026-11-28): it is what keeps the installation off here after a Host restart, and in no other partition. A stop the system makes is not.
 */
function rememberSwitch(source: ProjectPluginHost, projectId: string, beforeWrite?: () => Promise<void>): ((pluginId: string, off: boolean) => Promise<void>) | undefined {
  const runner = source.catalog?.(), home = source.options.homeDirectory;
  if (!runner || !home) return undefined;
  return async (pluginId, off) => {
    await runner({ homeDirectory: home }, async catalog => {
      if (!catalogProject(catalog, projectId)) return;
      await beforeWrite?.();
      // A personal Skill pack runs in every partition without a member row there (user decision 2026-11-28): switched off here, it gets one,
      // so the 「停用」 kept with it holds after a restart too.
      if (off) {
        const current = catalog.projectPluginMembershipWithRevision(projectId);
        if (!current.plugins.includes(pluginId))
          catalog.setPartitionPlugins(projectId, LOCAL_PERSON_ACTOR_ID, { changes: [{ plugin_id: pluginId, enabled: true }], expected_revision: current.revision });
      }
      catalog.setPartitionPluginDisabled(projectId, pluginId, LOCAL_PERSON_ACTOR_ID, off);
    });
  };
}

/** Keep the initiating team catalog lease and refresh live policy across async boundaries (C-09 / S-team-project-access). */
async function manageProjectPluginsGuard(home: string, projectId: string) {
  const original = await readCatalogAccess(home);
  let current = original;
  const assertCurrent = () => {
    original.require("manageProjectPlugins", { projectId });
    if (current !== original) current.require("manageProjectPlugins", { projectId });
  };
  assertCurrent();
  if (!original.status) return { assertCurrent() {}, async refresh() {} };
  return {
    assertCurrent,
    async refresh() {
      assertCurrent();
      current = await readCatalogAccess(home);
      assertCurrent();
    },
  };
}

/**
 * Enables a package in the partition it was installed into, with what its Manifest turns on with it (`dependencies[].enable_with`, V9): the
 * catalog's registry knows the package once its installation stands, and enables its companions in the same change.
 */
function enableInPartition(source: ProjectPluginHost, projectId: string, companionsMoved: (enabledCompanions: readonly string[]) => void): ((pluginId: string, newInstallation: boolean) => Promise<void>) | undefined {
  const runner = source.catalog?.(), home = source.options.homeDirectory;
  if (!runner || !home) return undefined;
  return async (pluginId, newInstallation) => {
    const access = await readCatalogAccess(home);
    const change = await runner({ homeDirectory: home }, catalog => {
      access.require("manageProjectPlugins", { projectId });
      if (!catalogProject(catalog, projectId)) return null;
      const current = catalog.projectPluginMembershipWithRevision(projectId);
      if (current.plugins.includes(pluginId)) {
        // A fresh install clears a switch left by an uninstall. Replacing the package keeps this member’s current switch.
        if (newInstallation) catalog.setPartitionPluginDisabled(projectId, pluginId, LOCAL_PERSON_ACTOR_ID, false);
        return null;
      }
      const saved = catalog.setPartitionPlugins(projectId, LOCAL_PERSON_ACTOR_ID, { changes: [{ plugin_id: pluginId, enabled: true }], expected_revision: current.revision });
      return { before: current.plugins, after: saved.plugins };
    });
    // The package and what it enables with it (`dependencies[].enable_with`) are members now, as a membership action would have made them.
    if (change) {
      const moved = partitionMembersMoved(home, projectId, change.before, change.after);
      if ([...moved.keys()].some(id => id !== pluginId)) {
        companionsMoved([...moved.entries()].filter(([id, enabled]) => id !== pluginId && enabled).map(([id]) => id));
      }
    }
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
      access.require("manageProjectPlugins", { projectId });
      for (const { project_id: other } of catalog.listPartitions()) {
        if (other === projectId) continue;
        if (!access.allows("manageProjectPlugins", { projectId: other })) continue;
        const current = catalog.projectPluginMembershipWithRevision(other);
        if (current.plugins.includes(pluginId)) {
          access.require("manageProjectPlugins", { projectId: other });
          catalog.setPartitionPlugins(other, LOCAL_PERSON_ACTOR_ID, { changes: [{ plugin_id: pluginId, enabled: false }], expected_revision: current.revision });
        }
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
      const state = await runningProjectPluginState(runtime.store, runtime.project_id);
      if (!state || state.error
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
  const state = opened ?? await runningProjectPluginState(runtime.store, runtime.project_id);
  const ready = !!state && !state.error;
  if (!ready) return;
  await (await installedPluginsOf(source, reference, runtime, true)).refreshPublicActions();
}

/** Prepare the actual providers for the action entrance; a preview reads the prepared directory and cannot reconcile it. */
export async function prepareProjectActionDirectory(source: ProjectPluginHost, reference: LocalHostProjectReference, signal?: AbortSignal): Promise<void> {
  const prepare = async () => {
    const opened = await ensureProjectPluginActions(source, reference);
    signal?.throwIfAborted();
    if (inLanguagePreview()) return;
    await source.agents()?.restoreExternalMcp(reference);
    signal?.throwIfAborted();
    await source.host.withRuntime(reference, runtime => prepareInstalledPlugins(source, reference, runtime, opened));
    signal?.throwIfAborted();
  };
  const home = source.options.homeDirectory;
  return home && !inLanguagePreview() ? withPartitionMembershipCatalog(home, prepare) : prepare();
}

// Directory lookups already run inside the project. Consult the currently installed release without reopening a runtime.
function projectReaders(runtime: MolisWorkProjectRuntime): import("./action-words.js").ActionLocaleReaders {
  const installed = () => currentInstalledPluginHost(runtime.store, runtime.project_id);
  return { get: id => installed()?.releaseFor(id)?.packaged.localePacks,
    // The running releases that ship a rule: whose words name it here.
    get manifests() {
      const host = installed();
      return (host?.records() ?? []).flatMap(record => { const manifest = host!.releaseFor(record.plugin_id)?.packaged.manifest; return manifest?.judgment_uses?.length ? [manifest] : []; });
    } };
}

/** Asked through the running project's own client: preparing its plugins again from inside one of them would wait on itself. */
const pluginJudgments = (source: ProjectPluginHost, reference: LocalHostProjectReference, runtime: MolisWorkProjectRuntime) =>
  createProjectJudgments({ actions: source.host.actionClient(reference), asking: source.host.actionClient(reference, true), ...source.localHost?.judgmentRules?.(), projectReaders: projectReaders(runtime) });

async function installedPluginsOf(source: ProjectPluginHost, reference: LocalHostProjectReference, runtime: MolisWorkProjectRuntime, platformOpen = false) {
  const { host, options } = source;
  // The installed plugins run on the project's one platform (47-1 B): open it with the Runtime's own stores first, unless this request already did.
  if (!platformOpen) await ensureProjectPlugins(projectPluginPorts(source, reference, runtime));
  return ensureProjectInstalledPlugins({ store: runtime.store, artifacts: runtime.artifacts, processItems: runtime.processItems, projectId: runtime.project_id, homeDirectory: options.homeDirectory!, actorId: LOCAL_PERSON_ACTOR_ID,
    routePrefix: options.projectRoutePrefix?.(reference.project_id) ?? `/projects/${encodeURIComponent(reference.project_id)}`,
    recordBuildMemberPermissions: memberPermissionRecorder(source.localHost, options.homeDirectory, runtime.project_id),
    dependencyCheck: hostDependencyCheck(host.client(reference)), servicePermits: source.servicePermits(runtime.project_id),
    actions: { registry: host.actionRegistry(reference), projectReaders: projectReaders(runtime), client: { ...host.actionClient(reference), ...host.syncActionClient(reference) }, judgments: pluginJudgments(source, reference, runtime), project_id: reference.project_id,
      // This internal directory is already in a prepared Host; recursing through the public entry would wait on itself.
      inspect: caller => host.inspectActions(caller, reference) } });
}

const projectScopeOpen = (source: ProjectPluginHost, projectId: string) => !source.ownerClosing?.() && source.host.lifecycle() === "running"
  && source.host.projects().some(row => row.project_id === projectId && row.state !== "closing");

export async function resolveProjectInstallReference(source: ProjectPluginHost, projectId: string): Promise<LocalHostProjectReference | undefined> {
  const open = source.host.projects().find(row => row.project_id === projectId && row.state !== "closing");
  if (open) return { project_id: open.project_id, storage_key: open.storage_key };
  if (projectId !== PERSONAL_SPACE_PROJECT_ID || !source.options.homeDirectory) return undefined;
  const runner = source.catalog?.();
  if (!runner) return undefined;
  const found = await runner({ homeDirectory: source.options.homeDirectory }, catalog => catalog.getProject(PERSONAL_SPACE_PROJECT_ID));
  return found ? { project_id: found.project_id, storage_key: found.database_path } : undefined;
}

/** Installs a release read from a package in the project the person is in; the project's installed plugins are the ones that run it. */
export async function installPackageInProject(source: ProjectPluginHost, projectId: string, release: InstalledRelease, assertCurrent?: () => void, complete?: () => void, beforeInstall?: () => void,
  trial?: InstalledPackageControl["trial"], undoes?: InstalledPackageControl["undoes"]): Promise<void> {
  const reference = await resolveProjectInstallReference(source, projectId);
  if (!reference || !source.options.homeDirectory) throw new ActionError("actions.scope_mismatch", "Installation requires an open project", { text_key: "workbench.project.error.open-first" });
  const manage = await manageProjectPluginsGuard(source.options.homeDirectory, projectId);
  const assertInstallCurrent = () => {
    assertCurrent?.();
    manage.assertCurrent();
  };
  assertInstallCurrent();
  await source.host.withRuntime(reference, async runtime => {
    await manage.refresh();
    const installed = await installedPluginsOf(source, reference, runtime);
    await manage.refresh();
    assertInstallCurrent();
    const scopeOpen = () => projectScopeOpen(source, projectId);
    let companions = false;
    let enabledCompanions: readonly string[] = [];
    const enableHere = enableInPartition(source, projectId, added => { companions = true; enabledCompanions = added; }), onlyHere = leaveOtherPartitions(source, projectId);
    beforeInstall?.();
    await installed.installPackage(release, { consent: true, assertCurrent: assertInstallCurrent, scopeOpen, complete, ...trial === undefined ? {} : { trial }, ...undoes ? { undoes } : {}, ...enableHere ? { enableHere } : {}, ...onlyHere ? { onlyHere } : {} });
    // Restoring a preinstalled package (or enabling preinstalled companions alongside an install) commits through a bare
    // instance without hitting partition cold-start consent recording. Fill any missing HELD_SERVICES build grants once
    // committed (`ifAbsent` guarded by live reachability never overwrites explicit user denies, C-09/C-11).
    const buildMembers = [
      ...(preinstalledPackageOf(release.pluginId, release.digest) ? [release.pluginId] : []),
      ...enabledCompanions,
    ];
    if (buildMembers.length) {
      const recordMembers = memberPermissionRecorder(source.localHost, source.options.homeDirectory, projectId);
      if (recordMembers) {
        assertInstallCurrent();
        await recordMembers(buildMembers)
          .catch(error => hostLog.warn("plugins", "member_permissions_unrecorded", error, { project_id: projectId, plugin_id: release.pluginId }));
      }
    }
    // A companion it enabled with it starts now; one that does not start yet starts on the project's next request, the install stands.
    if (companions) await refreshRunningProjectPlugins(runtime.store, projectId)
      .catch(error => hostLog.warn("projects", "project_plugins_refresh_failed", error, { project_id: projectId }));
  });
}

/** The installation goes on as it is, and something of its record goes: written where it runs in this project. */
export async function settleInProject(source: ProjectPluginHost, projectId: string, record: PluginInstanceRecord, settle: (runtime: InstalledPluginPlatform["runtime"]) => Promise<unknown>): Promise<void> {
  const reference = await resolveProjectInstallReference(source, projectId);
  if (!reference) throw new ActionError("actions.scope_mismatch", "An open project is required", { text_key: "workbench.project.error.open-first" });
  await source.host.withRuntime(reference, async runtime => {
    const installed = await installedPluginsOf(source, reference, runtime);
    await settle((await installed.platformOf(record.plugin_id, record.install_id)).runtime);
  });
}

/** A trial is over and the plugin stands: the projects that list it have it again, the open ones at once (S-plugin-trial). That it is over is settled: one that cannot start it now does on its next opening. */
export async function trialOverInProjects(source: ProjectPluginHost, pluginId: string): Promise<void> {
  const runner = source.catalog?.(), home = source.options.homeDirectory;
  if (!runner || !home) return;
  const unmet = (error: unknown, project_id?: string) => hostLog.warn("projects", "project_plugins_refresh_failed", error, { ...(project_id ? { project_id } : {}), plugin_id: pluginId });
  const listing = await runner({ homeDirectory: home }, catalog => catalog.listPartitions().map(row => row.project_id).filter(id => id !== PERSONAL_SPACE_PROJECT_ID && catalog.enabledPartitionPlugins(id).includes(pluginId)))
    .catch((error: unknown) => { unmet(error); return []; });
  for (const projectId of listing) {
    partitionMembersMoved(home, projectId, [], [pluginId]);
    const reference = source.host.projects().find(row => row.project_id === projectId);
    if (reference) await source.host.withExistingRuntime(reference, async runtime => {
      await refreshRunningProjectPlugins(runtime.store, projectId);
      await currentInstalledPluginHost(runtime.store, projectId)?.refreshPublicActions();
    }).catch((error: unknown) => unmet(error, projectId));
  }
}

/** Reloads a newly installed package in an already-open project runtime so its live activation picks up post-commit grants (e.g. `services.predecessor`). */
export async function reloadInstalledPackageInProject(source: ProjectPluginHost, projectId: string, pluginId: string, unreadableOnly = false): Promise<void> {
  const reference = source.host.projects().find(row => row.project_id === projectId);
  if (!reference || !source.options.homeDirectory) return;
  await source.host.withExistingRuntime(reference, async runtime => {
    const installed = await runningInstalledPlugins(runtime.store, runtime.project_id);
    if (!unreadableOnly || isPackageReadFailure(installed?.recoveryErrors.code(pluginId))) await installed?.reload(pluginId);
  });
}

/**
 * Switches one package installation of the project off or on, or takes it off (BL-623). Only an installation that came from a package is
 * reached here. Answers the state the installation is in afterwards.
 */
export async function controlPackageInProject(source: ProjectPluginHost, projectId: string, input: ProjectPackageControl): Promise<PackageControlOutcome> {
  const reference = source.host.projects().find(row => row.project_id === projectId);
  if (!reference || !source.options.homeDirectory) throw new ActionError("actions.scope_mismatch", "An open project is required", { text_key: "workbench.project.error.open-first" });
  const manage = await manageProjectPluginsGuard(source.options.homeDirectory, projectId);
  return await source.host.withRuntime(reference, async runtime => {
    await manage.refresh();
    const installed = await installedPluginsOf(source, reference, runtime), { plugin_id: pluginId, action } = input;
    await manage.refresh();
    const read = () => installed.records().find(item => item.plugin_id === pluginId);
    const remember = rememberSwitch(source, projectId, manage.refresh);
    if (action === "enable") {
      const { caller, expected_installation: expected } = input;
      const beforeEnableEffect = async () => {
        await caller.beforeEffect();
        await manage.refresh();
      };
      const current = () => {
        assertCallerCurrent(caller);
        manage.assertCurrent();
        if (!projectScopeOpen(source, projectId)) throw new ActionError("actions.host_closed", "Project runtime closed", { text_key: "workbench.project.error.reopen" });
        const record = read();
        // Switched on, it would start here before the catalog could refuse it.
        assertTrialMayJoin(record?.trial, projectId);
        // A retired row the 插件 list still shows (its clean-up to retry, BL-915) is no installation to switch on: say so, not that the row changed.
        if (!record && expected.scope === "project" && installed.platform.runtime.list().some(item => item.plugin_id === pluginId
          && item.install_id === expected.install_id && item.installation_generation === expected.installation_generation && item.state === "uninstalled"))
          throw pluginErrors.state_invalid("Cannot enable an uninstalled plugin", { key: "workbench.project.error.plugin-uninstalled" });
        if (expected.scope !== "project" || !record || !hasPackage(record) || record.install_id !== expected.install_id
          || record.installation_generation !== expected.installation_generation
          || record.manifest_digest !== expected.manifest_digest)
          throw new ActionError("actions.provider_replaced", "Project plugin installation changed", { text_key: "workbench.project.error.plugin-changed" });
        return record;
      };
      await beforeEnableEffect();
      const installation = current(), release = installed.packageOf(pluginId);
      if (!release) throw pluginErrors.state_invalid("Packaged plugin is not installed in this project", { key: "workbench.plugin-slots.error.plugin-not-installed" });
      await installed.lifecycle(action, release, { enable: { installation, beforeEffect: beforeEnableEffect, assertCurrent: current }, onEnabled: async () => {
        await beforeEnableEffect();
        const assertRunning = () => {
          const running = current();
          if (running.state !== "running" || !holdsInstalledEdition(running, installation))
            throw new ActionError("actions.provider_replaced", "Original plugin instance stopped", { text_key: "workbench.project.error.plugin-changed" });
        };
        assertRunning();
        // Running again here: the person's 「停用」 no longer holds it off after a restart.
        await remember?.(pluginId, false);
        installed.noteSwitchedOff(pluginId, false);
        assertRunning();
        source.localHost?.recordEnabledConsent(caller, [pluginId]);
      } });
      return controlOutcome("running");
    }
    const assertControlCurrent = () => { input.assertCurrent?.(); manage.assertCurrent(); };
    const beforeControlEffect = async () => { input.assertCurrent?.(); await manage.refresh(); };
    // Taken off from its trusted row alone (BL-915): its package, gone or altered as it may be, is not read.
    if (action === "uninstall") {
      await beforeControlEffect();
      const retained = await installed.uninstall(pluginId, {
        keepData: input.keep_data,
        ...input.target ? { target: input.target } : {},
        assertCurrent: assertControlCurrent,
        beforeEffect: beforeControlEffect,
      });
      // The installation is gone: a 「停用」 of it here goes with it.
      await beforeControlEffect();
      await remember?.(pluginId, false);
      installed.noteSwitchedOff(pluginId, false);
      await installed.refreshPublicActions();
      return controlOutcome(read()?.state ?? "uninstalled", retained);
    }
    const release = installed.packageOf(pluginId);
    if (!release) throw pluginErrors.state_invalid("Packaged plugin is not installed in this project", { key: "workbench.plugin-slots.error.plugin-not-installed" });
    await beforeControlEffect();
    await installed.lifecycle(action, release, { assertCurrent: assertControlCurrent, beforeEffect: beforeControlEffect });
    // The person's 「停用」 is kept in this partition's member row (user decision 2026-11-28): it stays off here after a Host restart until
    // they enable it again, and the same installation keeps running in the other partitions. The Home's install row is not touched.
    await beforeControlEffect();
    await remember?.(pluginId, true);
    installed.noteSwitchedOff(pluginId, true);
    await installed.refreshPublicActions();
    return controlOutcome(read()?.state ?? "uninstalled");
  });
}

/** Restore the current release in the scope named by the protected action context. */
export async function repairInstalledPackage(source: ProjectPluginHost, input: InstalledPackageRepair, caller: ActionExecutionContext) {
  const check = () => {
    assertCallerCurrent(caller);
  };
  // A package runs in a partition (batch 109-3): there is no Home installation to repair.
  if (input.expected_installation.scope === "home") throw new ActionError("actions.scope_mismatch", "A plugin package requires a space", { text_key: "common.error.forbidden" });
  const reference = source.host.projects().find(row => row.project_id === caller.project_id);
  if (!reference || !source.options.homeDirectory) throw new ActionError("actions.scope_mismatch", "An open project is required", { text_key: "workbench.project.error.open-first" });
  return source.host.withRuntime(reference, async runtime => {
    const installed = await installedPluginsOf(source, reference, runtime);
    const record = installed.records().find(row => row.plugin_id === input.plugin_id);
    const bundle = input.bundle ?? (record && await packageToPutBack(source.options.homeDirectory!, record));
    await caller.beforeEffect();
    const repaired = await installed.recovery.repair({ ...input, bundle }, () => {
      check();
      if (!projectScopeOpen(source, reference.project_id)) throw new ActionError("actions.host_closed", "Project runtime closed", { text_key: "workbench.project.error.reopen" });
    });
    // The package is one for all spaces: each open one in which it could not be read either starts it again. One that cannot does not undo this.
    for (const { project_id } of source.host.projects()) if (project_id !== reference.project_id) {
      await reloadInstalledPackageInProject(source, project_id, input.plugin_id, true).catch((error: unknown) => hostLog.warn("plugins", "package_repair_reload_failed", error, { project_id, plugin_id: input.plugin_id }));
    }
    return repaired;
  });
}


/** A catalog only sees an open scope; this never starts its Runtime or asks what a caller may invoke. */
export async function installationPresentationCatalog(source: ProjectPluginHost, projectId: string | null): Promise<SurfaceInstallCatalog> {
  const reference = source.host.projects().find(row => row.project_id === projectId);
  const catalog = reference && await source.host.withExistingRuntime(reference, runtime => ({
    projectId: runtime.project_id, home: source.options.homeDirectory, db: runtime.store.db, registry: source.host.actionRegistry(reference),
  }));
  if (!catalog) throw pluginErrors.declaration_invalid("Cannot read presentation installation scope", { key: "common.error.invalid" });
  return catalog;
}

/** The installation facts and live display words behind an already prepared action directory. */
export function projectActionInstallationsIn({ store, project_id }: MolisWorkProjectRuntime, localHost: HostAuthorizationAccess & HostHomeParts) {
  const records = pluginInstallRecords(store.db);
  return {
    get: records.get, list: records.list,
    manifest: (id: string) => installedPluginManifest(store.db, id)?.manifest,
    text: runningPluginTextIn({ store, localHost, projectId: project_id }),
  };
}

/** The same facts of the one installation that runs in the Home itself. */
export function homeActionInstallationsIn(localHost: Pick<HostHomeParts, "shelf">) {
  return {
    get: (id: string) => localHost.shelf?.installation(id),
    manifest: (id: string) => localHost.shelf?.installation(id) ? localHost.shelf.manifest : undefined,
    text: runningHomePluginText(localHost),
  };
}

/** The plugins installed in a project, each with the Manifest it was installed with; the project's built-in plugins are started first so they are listed too. */
export async function installedPluginsInProject(source: ProjectPluginHost, projectId: string, keptFor?: string): Promise<InstalledPluginEntry[]> {
  const reference = await resolveProjectInstallReference(source, projectId);
  if (!reference) throw new ActionError("actions.scope_mismatch", "An open project is required", { text_key: "workbench.project.error.open-first" });
  await ensureProjectPluginActions(source, reference);
  const entries = await source.host.withRuntime(reference, async runtime => {
    const installed = source.options.homeDirectory ? await installedPluginsOf(source, reference, runtime, true) : undefined;
    const partition = source.options.homeDirectory ? existingPartitionPluginHost(source.options.homeDirectory) : undefined;
    // An uninstall whose clean-up did not finish stays listed, stopped, so the person can retry it with the same choice (BL-915).
    const pending = (installed?.pendingUninstalls() ?? []).map(record => ({ record, manifest: undefined }));
    // A package is listed where it is installed (enabled in this partition, batch 109-3); the Home's row of one installed elsewhere is not this partition's.
    const here = installed ? new Set(installed.records().map(record => record.plugin_id)) : undefined;
    const elsewhere = (record: InstalledPluginEntry["record"]) => !!here && hasPackage(record) && record.state !== "uninstalled" && !here.has(record.plugin_id);
    return [...installedPluginEntries(runtime.store.db, keptFor).filter(entry => !isPendingUninstall(entry.record) && !elsewhere(entry.record)), ...pending].map(entry => {
      const { record } = entry, id = record.plugin_id;
      if (record.state !== "uninstalled" && installed?.switchedOffHere(id)) return { ...entry, record: { ...record, state: "disabled" as const }, recoveryCode: installed.recoveryErrors.code(id) };
      const failure = record.state === "disabled" ? undefined : partition?.failure(id, projectId);
      return { ...entry, recoveryCode: installed?.recoveryErrors.code(id) ?? (failure ? failure.code ?? "plugin.executor_failed" : undefined) };
    });
  });
  return entries;
}

/** Every row of the Home's one install table, read on the process's held read-only connection; none while the table is not there. */
export function readHomeInstallRecords(home: string): PluginInstanceRecord[] {
  return withReadOnlyHomePluginStore(home, db => readPluginRuntimeRecords(db)) ?? [];
}

/**
 * The Home install table's rows of plugins that do not run in the partitions (a personal Skill pack among them), as the Home reads them: no
 * project is asked and nothing starts.
 */
export function installedHomePlugins(home: string | undefined, keptFor?: string): InstalledPluginEntry[] {
  if (!home) return [];
  const partitioned = perPartitionPlugins(home);
  return personalSpacePluginRows(home, keptFor).filter(({ record }) => !partitioned.has(record.plugin_id));
}

/**
 * 「个人空间里的插件」 on the Host settings door (`plugins.home.installed.list@1`): the Home's one install table lists every partition's
 * installations. Personal partition members and personal Skill packs are selected by the same membership check the Home kit and Skill
 * catalog use. Shelf is a platform part, never one of them.
 */
export async function personalSpacePlugins(source: ProjectPluginHost, keptFor?: string): Promise<InstalledPluginEntry[]> {
  const home = source.options.homeDirectory;
  const rows = personalSpacePluginRows(home, keptFor);
  if (!rows.length) return rows;
  const membership = await readPartitionPluginMembershipSet(home, PERSONAL_SPACE_PROJECT_ID);
  return rows.filter(({ record, manifest }) => personalSpaceMembershipOf(record, { membership, isPersonalSkill: isPersonalScopePackage(manifest) }));
}

/** A personal-space read includes installations with a library per partition. Their install record lives in the same Home table. */
export function personalSpacePluginRows(home?: string, keptFor?: string): InstalledPluginEntry[] {
  if (!home) return [];
  return [...homeInstallationDirectory(home).values()].flatMap(({ record, manifest }) => {
    if (!record || (record.state === "uninstalled" && !isPendingUninstall(record) && !(record.plugin_id === keptFor && record.retain_private_data))) return [];
    return [{ record, manifest: installedManifestMatches(record, manifest) ? manifest : undefined }];
  });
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

/** HTTP and action requests can each open the first instance. Confirm current membership at the write on either path. */
export function memberPermissionRecorder(localHost: HostAuthorizationAccess & HostHomeParts | undefined, home: string | undefined, projectId: string): InstalledPluginHostOptions["recordBuildMemberPermissions"] {
  const permissions = localHost?.permissions?.service;
  if (!permissions || !home) return undefined;
  return async pluginIds => {
    const read = await readPartitionMembership(home, catalog => {
      const directory = pluginReachDirectory(home);
      recordBuildMemberPermissions(permissions, projectId, pluginIds, directory,
        id => projectReachState(catalog, projectId, home, directory)(id) === "reachable");
      return true;
    });
    // Only the Home's own disposable Host can declare all plugins members when no catalog is bound.
    if (read.state === "every") {
      recordBuildMemberPermissions(permissions, projectId, pluginIds, pluginReachDirectory(home), () => true);
    }
  };
}

function projectPluginPorts(source: ProjectPluginHost, reference: LocalHostProjectReference, runtime: MolisWorkProjectRuntime): Parameters<typeof ensureProjectPlugins>[0] {
  const { host, options } = source;
  const agents = () => source.agents();
  return {
    store: runtime.store, artifacts: runtime.artifacts, processItems: runtime.processItems, projectId: runtime.project_id, actorId: LOCAL_PERSON_ACTOR_ID, homeDirectory: options.homeDirectory,
    dependencyCheck: hostDependencyCheck(host.client(reference)), servicePermits: source.servicePermits(runtime.project_id),
    recordBuildMemberPermissions: memberPermissionRecorder(source.localHost, options.homeDirectory, runtime.project_id),
    actions: { registry: host.actionRegistry(reference), projectReaders: projectReaders(runtime), client: { ...host.actionClient(reference), ...host.syncActionClient(reference) }, judgments: pluginJudgments(source, reference, runtime), project_id: reference.project_id },
    ...(agents() ? { observeReviewSettlements: listener => observeReviewSettlements(agents()!.agentHost.reviews, runtime.project_id, listener,
      agentWritePlaces(source, runtime.project_id)) } : {}),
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
