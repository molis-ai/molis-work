import { createProjectJudgments } from "./judgment-uses.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { realpathSync } from "node:fs";
import { ActionError, asActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors, type PluginDefinition, type PluginInstanceRecord, type PluginManifest, type PluginStartControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginUninstallTarget } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { requiredCapabilities } from "@molis-ai/molis-work-plugin-runtime";
import { homeKey } from "@molis-ai/molis-work-storage";
import { hostLog, inLanguagePreview, languagePreviewUnavailable } from "@molis-ai/molis-work-host-base";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { reconcileSkillSettings } from "./agent-definitions/instructions.js";
import { capabilityOffered } from "./effective-plugin-manifests.js";
import { homeExtensionHost } from "./extension-host/extension-host.js";
import { pluginHomeFor } from "./home-side.js";
import { installedDefinitions, installedLocalAccess } from "./installed-code-definition.js";
import { installedLifecycle, uninstallInstalledRecord, type InstalledLifecycleContext, type InstalledPluginPlatform } from "./installed-plugin-lifecycle.js";
import { hasPackage, isPendingUninstall, isPersonalScopePackage, sameInstalledRelease, type InstalledPackageControl, type InstalledPackageRepair, type InstalledRelease } from "./installed-release.js";
import { isPackageReadFailure, RecoveryErrors } from "./installed-stage-identity.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { PartitionPrivateStorage } from "./partition-private-storage.js";
import { declaredOnlyHolds, forgetPluginAgentDefinitions, registerPluginAgentDefinitions, updatePluginAgentDefinitions } from "./plugin-instructions.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { createPluginPlatform, type PluginPlatform, type PluginPlatformOptions } from "./plugin-platform.js";
import type { LocalProjectDatabase } from "./project-database-schema.js";
import type { PartitionMembershipRead } from "./project-plugin-state.js";
import { projectPlatformActions } from "./project-plugin-state.js";
import { ensureProjectPlugins, type ProjectPluginPorts } from "./project-plugins.js";
import type { ProjectVersionStores } from "./project-version-stores.js";

/** Why the supervisor holds the plugin back (its start failed, it was quarantined …) says more than "not restored": its words, else that. */
const supervisorWords = (state: { readonly text_key?: string; readonly text_args?: TextArgs } | null | undefined) =>
  state?.text_key ? { text_key: state.text_key, ...(state.text_args ? { text_args: state.text_args } : {}) } : { text_key: "workbench.installed.error.restore-failed" };

export interface InstalledPluginHostOptions {
  store: LocalProjectDatabase;
  /** The project's 成果库 and process items from its runtime, the pair its other writers share: the installed plugins write through it too. */
  artifacts: ProjectVersionStores["artifacts"];
  processItems: ProjectVersionStores["processItems"];
  projectId: string;
  homeDirectory: string;
  actorId?: string;
  routePrefix?: string;
  actions?: PluginPlatformOptions["actions"];
  dependencyCheck?: PluginPlatformOptions["dependencyCheck"];
  /** The Host's permission service for the platform services this partition's plugins use (batch 113 P3). */
  servicePermits?: PluginPlatformOptions["servicePermits"];
  recordBuildMemberPermissions?: ProjectPluginPorts["recordBuildMemberPermissions"];
  /**
   * The plugins this partition enables (`partition_plugins`), read from the project catalog by the one read the built-in plugins take
   * (`readPartitionMembership`): a package is installed here when it is one of them (batch 109-3), whatever other partitions run it.
   * Without it (a library with no Home) every installation is here.
   */
  membership?: () => Promise<PartitionMembershipRead<PartitionMembers>>;
}

/**
 * A partition's members as the project catalog holds them: `plugins` it enables, and of those the ones the person switched off here
 * (`disabled`, 「停用」), which come back off after a Host restart until the person enables them again (user decision 2026-11-28).
 */
export interface PartitionMembers {
  plugins: readonly string[];
  disabled: readonly string[];
}

/** One execution owner per project database. Authoring and its Workflow are separate consumers. */
type InstalledPluginHost = Awaited<ReturnType<typeof openInstalledPlugins>>;
const hosts = new WeakMap<LocalProjectDatabase, Map<string, { home: string; actor: string; project: string; ready: Promise<InstalledPluginHost>; current?: InstalledPluginHost }>>();
/** In-flight partition package restores keyed by `[canonicalHome, projectId, pluginId]` so concurrent `ensureInstalledPlugins` calls never race `platform.start()`. */
const activeRestores = new Map<string, Promise<void>>();
/** The open installed-plugin hosts of this process, for a version switch in one partition to stop and restart the package in the others (ruling (a)). */
const live = new Set<{ home: string; projectId: string; suspend(pluginId: string): Promise<void>; reload(pluginId: string): Promise<void> }>();

/** Passive projection of the project's installed plugins once they are open; never opens them. They run on the project's own platform. */
export async function runningInstalledPlugins(store: LocalProjectDatabase, projectId: string): Promise<InstalledPluginHost | null> {
  const entry = hosts.get(store)?.get(projectId);
  return entry ? entry.ready : null;
}

/** A passive read never waits for a sandbox recovery or opens a plugin host. */
export const currentInstalledPluginHost = (store: LocalProjectDatabase, projectId: string) =>
  hosts.get(store)?.get(projectId)?.current;

/** Whether the project's installed plugins are still starting. */
export function installedPluginsStarting(store: LocalProjectDatabase, projectId: string): boolean {
  const entry = hosts.get(store)?.get(projectId);
  return !!entry && !entry.current;
}

export function ensureInstalledPlugins(options: InstalledPluginHostOptions): Promise<InstalledPluginHost> {
  const boards = hosts.get(options.store) ?? new Map();
  const identity = { home: homeKey(options.homeDirectory), actor: options.actorId ?? "web-user", project: options.actions?.project_id ?? options.projectId };
  const existing = boards.get(options.projectId);
  if (existing) {
    if (existing.home !== identity.home || existing.actor !== identity.actor || existing.project !== identity.project) {
      throw new ActionError("actions.execution_failed", "Installed plugin registry identity mismatch", { text_key: "common.error.internal" });
    }
    return existing.ready;
  }
  if (inLanguagePreview()) throw languagePreviewUnavailable();
  hosts.set(options.store, boards);
  const ready = openInstalledPlugins(options);
  const entry: NonNullable<ReturnType<typeof boards.get>> = {
    ...identity, ready: ready.then(installed => { entry.current = installed; return installed; }),
  };
  boards.set(options.projectId, entry);
  entry.ready.catch(() => { if (boards.get(options.projectId) === entry) boards.delete(options.projectId); });
  return entry.ready;
}

export async function releaseInstalledPlugins(store: LocalProjectDatabase, projectId: string): Promise<void> {
  const boards = hosts.get(store), entry = boards?.get(projectId);
  if (!entry) return;
  // Keep the owner visible until its processes and registrations are gone.
  try { await (await entry.ready).close(); }
  finally { if (boards?.get(projectId) === entry) boards.delete(projectId); }
}

interface InstalledHostState {
  readonly options: InstalledPluginHostOptions;
  readonly store: LocalProjectDatabase;
  readonly projectId: string;
  readonly homeDirectory: string;
  readonly platform: PluginPlatform;
  readonly actions: PluginPlatformOptions["actions"];
  readonly privateStorage: PartitionPrivateStorage;
  readonly packages: PluginPackageStore;
  readonly packagedFor: (record: PluginInstanceRecord) => InstalledRelease;
  readonly recoveryErrors: RecoveryErrors;
  readonly declared: ReturnType<typeof declaredOnlyHolds>;
  definition?: (release: InstalledRelease) => PluginDefinition;
  forgetDefinitions: (pluginId: string) => void;
  closed: boolean;
  here: ReadonlySet<string> | undefined;
  membershipRead: boolean;
  switchedOff: Set<string>;
  readonly installing: Set<string>;
  readonly personalReleases: Map<string, boolean>;
  readonly personalRows: WeakMap<PluginInstanceRecord, boolean>;
  readonly owned: Set<string>;
  readonly takenOut: Map<string, boolean>;
  readonly startingHere: Map<string, Promise<void>>;
  readonly startingFrom: AsyncLocalStorage<ReadonlySet<string>>;
  readonly suspended: Map<string, string>;
  lifecycleContext?: InstalledLifecycleContext;
  lifecycle?: ReturnType<typeof installedLifecycle>;
  recovery?: ReturnType<typeof installedPackageRecovery>;
  reloading?: { home: string; projectId: string; suspend(pluginId: string): Promise<void>; reload(pluginId: string): Promise<void> };
}

const partitionHostOf = (state: InstalledHostState) => existingPartitionPluginHost(state.homeDirectory);
const platformNowOf = (state: InstalledHostState, pluginId: string): PluginPlatform =>
  partitionHostOf(state)?.platform(pluginId, state.projectId) ?? state.platform;

async function platformOfPartition(state: InstalledHostState, pluginId: string, installId: string): Promise<PluginPlatform> {
  const host = partitionHostOf(state);
  if (!host) throw pluginErrors.capability_denied("Partition plugin host required", { key: "common.error.invalid" });
  return host.openPluginInstance(pluginId, state.projectId, installId);
}

function personalRowOf(state: InstalledHostState, row: PluginInstanceRecord): boolean {
  const known = state.personalRows.get(row);
  if (known !== undefined) return known;
  const key = JSON.stringify([row.plugin_id, row.package_digest, row.manifest_digest]);
  let personal = state.personalReleases.get(key);
  if (personal === undefined) state.personalReleases.set(key, personal = isPersonalScopePackage(state.packages.installedManifest(row)));
  state.personalRows.set(row, personal);
  return personal;
}

function installedPackageOf(state: InstalledHostState, pluginId: string): PluginInstanceRecord | undefined {
  const row = state.platform.installRecords.get(pluginId);
  return row?.plugin_id === pluginId && hasPackage(row) && row.state !== "uninstalled" ? row : undefined;
}

const listedHere = (state: InstalledHostState, pluginId: string) =>
  !state.here || state.here.has(pluginId) || state.installing.has(pluginId);

function isHereInPartition(state: InstalledHostState, pluginId: string, homeRows?: ReadonlyMap<string, PluginInstanceRecord>): boolean {
  if (listedHere(state, pluginId)) return true;
  if (!state.membershipRead) return false;
  const row = homeRows ? homeRows.get(pluginId) : installedPackageOf(state, pluginId);
  return !!row && row.plugin_id === pluginId && hasPackage(row) && row.state !== "uninstalled" && personalRowOf(state, row);
}

/** Reads the members again; answers the ones the person switched on since. */
async function readMembershipHere(state: InstalledHostState): Promise<ReadonlySet<string>> {
  const read = await state.options.membership?.();
  if (!read || read.state === "unknown") return new Set();
  const wasOff = state.switchedOff;
  state.membershipRead = true;
  state.here = read.state === "known" ? new Set(read.value.plugins) : undefined;
  state.switchedOff = new Set(read.state === "known" ? read.value.disabled : []);
  // Without a catalog nothing says who switched it on: what stands is what this host was told.
  return new Set(read.state === "known" ? [...wasOff].filter(id => !state.switchedOff.has(id)) : []);
}

const ownPlugin = <T extends { plugin_id: string } | null | undefined>(state: InstalledHostState, row: T): T => {
  if (row) state.owned.add(row.plugin_id);
  return row;
};
const currentRecordOf = (state: InstalledHostState, row: PluginInstanceRecord) =>
  partitionHostOf(state)?.platform(row.plugin_id, state.projectId)?.installRecords.get(row.install_id) ?? row;
const memberHere = (state: InstalledHostState, row: PluginInstanceRecord) =>
  listedHere(state, row.plugin_id) || state.membershipRead && personalRowOf(state, row);
const visibleHere = (state: InstalledHostState, row: PluginInstanceRecord) => row.state !== "uninstalled" && memberHere(state, row);
const recordsHere = (state: InstalledHostState) =>
  state.platform.runtime.list().filter(row => hasPackage(row) && memberHere(state, row)).map(row => currentRecordOf(state, row)).filter(row => visibleHere(state, row)).map(row => ownPlugin(state, row));

function recordForHere(state: InstalledHostState, pluginId: string, retryUninstall = false): PluginInstanceRecord | undefined {
  const row = platformNowOf(state, pluginId).installRecords.get(pluginId);
  if (row?.plugin_id !== pluginId || !hasPackage(row)) return;
  if (visibleHere(state, row) || retryUninstall && isPendingUninstall(row)) return ownPlugin(state, row);
}

function releaseForHere(state: InstalledHostState, pluginId: string): InstalledRelease | undefined {
  const record = recordForHere(state, pluginId);
  if (!record) return undefined;
  try { return state.packagedFor(record); } catch (error) { state.recoveryErrors.set(pluginId, error); return undefined; }
}

function registerPromptsHere(state: InstalledHostState, release: InstalledRelease, mode: "enabled" | "disabled"): void {
  const record = recordForHere(state, release.pluginId);
  if (!record || !release.packaged || record.package_digest !== release.digest) return;
  const value = state.definition!(release);
  state.declared.set(value, record.install_id, mode);
  updatePluginAgentDefinitions(pluginHomeFor(state.homeDirectory), value, record.install_id, mode, record.installation_generation);
  reconcileSkillSettings(state.homeDirectory, state.projectId, record.install_id, (value.manifest.methods ?? []).map(method => method.skill_id));
}

async function stopPluginHere(state: InstalledHostState, pluginId: string): Promise<void> {
  state.declared.release(pluginId);
  platformNowOf(state, pluginId).supervisor.revoke(pluginId);
  await partitionHostOf(state)?.stopPlugin(pluginId, state.projectId);
}

async function letGoInstalledPlugin(state: InstalledHostState, pluginId: string, installId: string): Promise<void> {
  state.owned.delete(pluginId);
  state.recoveryErrors.delete(pluginId);
  try { await state.platform.runtime.uninstall(installId); }
  finally { await state.lifecycleContext!.forget(pluginId, installId); }
}

function createLifecycleContext(state: InstalledHostState): InstalledLifecycleContext {
  const home = state.homeDirectory, projectId = state.projectId;
  return {
    platform: state.platform,
    platformOf: (pluginId, installId) => platformOfPartition(state, pluginId, installId),
    installedManifest: record => state.packages.installedManifest(record),
    beforeInstallationChange: async pluginId => {
      for (const other of [...live]) if (other.home === homeKey(home) && other.projectId !== projectId) await other.suspend(pluginId);
      // Also stop any dormant cold-woken assembly instance in closed partitions before the shared installation changes (`C-09`, `P0-1`).
      await partitionHostOf(state)?.stopPlugin(pluginId, undefined, projectId);
    },
    afterInstallationChange: async pluginId => {
      partitionHostOf(state)?.syncInstalledEntries(true);
      for (const other of [...live]) if (other.home === homeKey(home) && other.projectId !== projectId) await other.reload(pluginId);
    },
    home, library: state.store.path, project_id: projectId, privateStorage: state.privateStorage, recoveryErrors: state.recoveryErrors,
    closed: () => state.closed,
    recordFor: (pluginId, retryUninstall) => recordForHere(state, pluginId, retryUninstall),
    releaseFor: pluginId => releaseForHere(state, pluginId),
    definition: release => state.definition!(release),
    registerPrompts: (release, mode) => registerPromptsHere(state, release, mode),
    async forget(pluginId, installId) {
      state.declared.release(pluginId);
      forgetPluginAgentDefinitions(pluginHomeFor(home), installId);
      state.forgetDefinitions(pluginId);
    },
  };
}

function createReloadHandle(state: InstalledHostState) {
  return {
    home: homeKey(state.homeDirectory), projectId: state.projectId,
    async suspend(pluginId: string) {
      const record = recordForHere(state, pluginId);
      if (state.closed || !state.owned.has(pluginId) || !record) return;
      state.suspended.set(pluginId, record.install_id);
      await stopPluginHere(state, pluginId);
    },
    async reload(pluginId: string) {
      const stopped = state.suspended.get(pluginId);
      state.suspended.delete(pluginId);
      const record = recordForHere(state, pluginId);
      if (state.closed || !state.owned.has(pluginId)) return;
      if (!record) {
        if (stopped !== undefined) await letGoInstalledPlugin(state, pluginId, stopped).catch(error => hostLog.warn("plugins", "partition_let_go_failed", error, { plugin_id: pluginId, install_id: stopped }));
        return;
      }
      await stopPluginHere(state, pluginId);
      // What went wrong at an earlier start is over; what goes wrong at this one is recorded anew.
      state.recoveryErrors.delete(pluginId);
      try { await state.recovery!.restoreOne(record); } catch (error) { state.recoveryErrors.set(pluginId, error); }
    },
  };
}

async function closeInstalledHost(state: InstalledHostState): Promise<void> {
  if (state.closed) return;
  state.closed = true;
  state.declared.releaseAll();
  const failures: unknown[] = [];
  try { recordsHere(state); } catch (error) { failures.push(error); }
  // Every installed package runs in its own (package, partition) instance; stop all in ascending order and unwrap AggregateErrors.
  for (const pluginId of [...state.owned].sort()) {
    await partitionHostOf(state)?.stopPlugin(pluginId, state.projectId, undefined, "partition").catch(error => {
      if (error instanceof AggregateError) failures.push(...error.errors);
      else failures.push(error);
    });
  }
  await state.platform.closeCoordination().catch(error => { failures.push(error); });
  state.privateStorage.close();
  if (state.reloading) live.delete(state.reloading);
  if (failures.length) {
    throw asActionError(Object.assign(new AggregateError(failures, "Failed to stop installed plugins"),
      { code: "actions.execution_failed", text_key: "workbench.installed.error.stop-failed" }));
  }
}

function requirementsMet(state: InstalledHostState, row: PluginInstanceRecord): boolean {
  const manifest = state.packages.installedManifest(row);
  return manifest !== undefined && requiredCapabilities(manifest).every(({ capability_id }) => capabilityOffered(state.projectId, state.homeDirectory, capability_id, row.plugin_id,
    reference => state.options.dependencyCheck?.(reference).available === true));
}

async function startNewlyHerePlugins(state: InstalledHostState, switchedOn: ReadonlySet<string>): Promise<void> {
  // The installations `records()` lists, walked from their Home rows: one already here is passed by before its instance's record is read.
  for (const row of state.platform.runtime.list()) {
    if (!hasPackage(row) || row.state === "uninstalled" || !memberHere(state, row)) continue;
    const pluginId = ownPlugin(state, row).plugin_id;
    if (state.installing.has(pluginId) || state.suspended.has(pluginId)) continue;
    const inFlight = state.startingHere.get(pluginId);
    if (inFlight) {
      if (!state.startingFrom.getStore()?.size) await inFlight;
      continue;
    }
    const known = platformNowOf(state, pluginId).supervisor.state(pluginId);
    // Held back at its last start by a capability that is offered here now: it starts like one that is new here.
    const unblocked = switchedOn.has(pluginId) || state.recoveryErrors.code(pluginId) === "plugin.capability_missing" && requirementsMet(state, row);
    if (!unblocked && !known && partitionHostOf(state)?.failure(pluginId, state.projectId)) continue;
    if (!unblocked && known != null && !state.takenOut.has(pluginId) && state.recoveryErrors.code(pluginId) !== "plugin.executor_failed") continue;
    const record = currentRecordOf(state, row);
    if (!visibleHere(state, record)) continue;
    const back = state.takenOut.has(pluginId) && (known == null || known.code === "plugin.revoked") && record.state !== "uninstalled";
    const recovered = known?.status === "running" && record.state === "running"
      && (state.takenOut.has(pluginId) || state.recoveryErrors.code(pluginId) === "plugin.executor_failed");
    if (!recovered && !unblocked && (state.recoveryErrors.has(pluginId) || known != null && !back)) continue;
    const release = releaseForHere(state, pluginId);
    if (!release) continue;
    const stoppedByTakeOut = state.takenOut.get(pluginId) === true;
    state.takenOut.delete(pluginId);
    const rejoined = (back && stoppedByTakeOut || switchedOn.has(pluginId)) && record.state === "disabled" && !state.switchedOff.has(pluginId);
    const releaseHold = state.switchedOff.has(pluginId) ? undefined : partitionHostOf(state)?.holdInstall(pluginId, state.projectId);
    const start = state.startingFrom.run(new Set([...state.startingFrom.getStore() ?? [], pluginId]),
      () => rejoined ? state.lifecycle!("enable", release, {}) : state.recovery!.restoreOne(record))
      .then(() => { state.recoveryErrors.delete(pluginId); }, (error: unknown) => { state.recoveryErrors.set(pluginId, error); })
      .finally(() => { releaseHold?.(); if (state.startingHere.get(pluginId) === start) state.startingHere.delete(pluginId); });
    state.startingHere.set(pluginId, start);
    await start;
  }
}

async function refreshInstalledPublicActions(state: InstalledHostState): Promise<void> {
  const switchedOn = await readMembershipHere(state);
  // Taken out of this partition since: it stops here, and its installation stays the Home's for the partitions that still run it.
  const homeRows = new Map(state.platform.runtime.list().map(row => [row.install_id, row]));
  for (const pluginId of [...state.owned]) {
    if (isHereInPartition(state, pluginId, homeRows)) continue;
    state.declared.release(pluginId);
    const here = partitionHostOf(state)?.platform(pluginId, state.projectId);
    if (!here) {
      // The partition finished the removal. Its absence must never stop the Home's shared row.
      state.owned.delete(pluginId);
      state.takenOut.set(pluginId, false);
      continue;
    }
    // A failed partition stop already revoked this provider. Only the partition queue retries that stop.
    if (partitionHostOf(state)?.assembly.hasUnfinishedStop(pluginId, state.projectId)) continue;
    here.supervisor.revoke(pluginId);
    const row = here.installRecords.get(pluginId);
    let stoppedHere = false;
    if (row?.plugin_id === pluginId && hasPackage(row) && row.state === "running") {
      stoppedHere = await here.runtime.stop(row.install_id).then(() => true, (error: unknown) => {
        if (!(error instanceof ActionError && error.code === "plugin.state_invalid")) throw error;
        return false;
      });
    }
    await partitionHostOf(state)?.stopPlugin(pluginId, state.projectId);
    state.owned.delete(pluginId);
    state.takenOut.set(pluginId, stoppedHere);
  }
  await startNewlyHerePlugins(state, switchedOn);
}

type InstallPackageInput = {
  consent: true;
  enableHere?: (pluginId: string, newInstallation: boolean) => Promise<void>;
  onlyHere?: (pluginId: string) => Promise<void>;
} & InstalledPackageControl;

async function installPackageHere(state: InstalledHostState, release: InstalledRelease, input: InstallPackageInput): Promise<void> {
  const { enableHere, onlyHere, ...control } = input, pluginId = release.pluginId, next = release.packaged.manifest;
  const standing = installedPackageOf(state, pluginId);
  const wasPersonal = standing && isPersonalScopePackage(state.packages.installedManifest(standing));
  const elsewhere = !isHereInPartition(state, pluginId) ? standing : undefined;
  state.installing.add(pluginId);
  // The partition's membership rounds leave this instance to the install until it commits and is enabled here (`enableHere`).
  const releaseHold = partitionHostOf(state)?.holdInstall(pluginId, state.projectId);
  try {
    if (elsewhere && elsewhere.package_digest === release.digest) {
      control.assertCurrent?.();
      await state.recovery!.restoreOne(recordForHere(state, pluginId) ?? elsewhere, control.assertCurrent);
      try {
        await refreshInstalledPublicActions(state);
        control.assertCurrent?.();
        if (wasPersonal && !isPersonalScopePackage(next)) await onlyHere?.(pluginId);
        control.assertCurrent?.();
        await enableHere?.(pluginId, standing === undefined);
        control.assertCurrent?.();
        control.complete?.();
      } catch (error) {
        await stopPluginHere(state, pluginId).catch(() => {});
        throw error;
      }
    } else {
      try {
        await state.lifecycle!(standing ? "upgrade" : "install", release, {
          ...control,
          refresh: async () => {
            await refreshInstalledPublicActions(state);
            control.assertCurrent?.();
            if (wasPersonal && !isPersonalScopePackage(next)) await onlyHere?.(pluginId);
            control.assertCurrent?.();
            await enableHere?.(pluginId, standing === undefined);
          },
        });
      } catch (error) {
        if (!standing) {
          state.owned.delete(pluginId);
          await partitionHostOf(state)?.stopPlugin(pluginId, state.projectId).catch(() => {});
          partitionHostOf(state)?.syncInstalledEntries(true);
        }
        throw error;
      }
    }
    if (state.here) state.here = new Set([...state.here, pluginId]);
  } finally { state.installing.delete(pluginId); releaseHold?.(); }
  // What it enabled with it here (`dependencies[].enable_with`) starts too.
  await startNewlyHerePlugins(state, await readMembershipHere(state));
}

async function openInstalledPlugins(options: InstalledPluginHostOptions) {
  const { store, projectId, homeDirectory } = options;
  const given = options.actions ?? standaloneActions(projectId);
  const privateStorage = new PartitionPrivateStorage({ homeDirectory, partitionRoot: partitionRoot(realpathSync(homeDirectory), projectId) });
  const opened = await openInstalledRegistry(options, given, privateStorage);
  const packages = new PluginPackageStore(homeDirectory);
  const state: InstalledHostState = {
    options, store, projectId, homeDirectory, platform: opened.platform, actions: opened.actions, privateStorage, packages,
    packagedFor: packagedReleases(packages), recoveryErrors: new RecoveryErrors(), declared: declaredOnlyHolds(pluginHomeFor(homeDirectory)),
    forgetDefinitions: () => {},
    closed: false, here: options.membership ? new Set() : undefined, membershipRead: !options.membership,
    switchedOff: new Set(), installing: new Set(), personalReleases: new Map(), personalRows: new WeakMap(),
    owned: new Set(), takenOut: new Map(), startingHere: new Map(), startingFrom: new AsyncLocalStorage(), suspended: new Map(),
  };
  const defs = installedDefinitions({
    extensionHost: localAccess => homeExtensionHost(homeDirectory, localAccess),
    localAccess: (manifest, _partitionId, revoke) => {
      if (state.closed || state.switchedOff.has(manifest.plugin_uuid) || !isHereInPartition(state, manifest.plugin_uuid)) return undefined;
      return installedLocalAccess(homeDirectory, projectId, manifest, revoke);
    },
    holdAgentDefinitions: (definition, installId) => registerPluginAgentDefinitions(pluginHomeFor(homeDirectory), definition, installId, platformNowOf(state, definition.manifest.plugin_uuid).runtime.get(installId)),
  });
  state.definition = defs.definition;
  state.forgetDefinitions = defs.forget;
  state.lifecycleContext = createLifecycleContext(state);
  state.lifecycle = installedLifecycle(state.lifecycleContext);
  state.reloading = createReloadHandle(state);
  state.recovery = installedPackageRecovery({
    packages, scope: "project", homeKey: homeKey(homeDirectory), projectId,
    recordFor: pluginId => recordForHere(state, pluginId), records: () => recordsHere(state), releaseFor: pluginId => releaseForHere(state, pluginId),
    recoveryErrors: state.recoveryErrors, registerPrompts: (release, mode) => registerPromptsHere(state, release, mode),
    platform: state.platform, platformOf: (pluginId, installId) => platformOfPartition(state, pluginId, installId), platformNow: pluginId => platformNowOf(state, pluginId),
    definition: release => state.definition!(release), closed: state.lifecycleContext.closed, heldOffHere: record => state.switchedOff.has(record.plugin_id),
  });
  const close = () => closeInstalledHost(state);
  try {
    await readMembershipHere(state);
    live.add(state.reloading);
    await state.recovery.open();
    return {
      platform: state.platform,
      platformFor: (pluginId: string) => platformNowOf(state, pluginId),
      platformOf: (pluginId: string, installId: string) => platformOfPartition(state, pluginId, installId),
      actions: state.actions, lifecycle: state.lifecycle, recovery: state.recovery, close,
      records: () => recordsHere(state), releaseFor: (pluginId: string) => releaseForHere(state, pluginId), recoveryErrors: state.recoveryErrors,
      installPackage: (release: InstalledRelease, input: InstallPackageInput) => installPackageHere(state, release, input),
      packageOf: (pluginId: string) => packages.packageForControl(recordForHere(state, pluginId)),
      uninstall: async (pluginId: string, input: { keepData?: boolean; target?: PluginUninstallTarget; assertCurrent?: () => void }) => {
        const retained = await uninstallInstalledRecord(state.lifecycleContext!, pluginId, input);
        await partitionHostOf(state)?.stopPlugin(pluginId, projectId).catch(() => {});
        partitionHostOf(state)?.syncInstalledEntries(true);
        return retained;
      },
      pendingUninstalls: () => state.platform.runtime.list().filter(isPendingUninstall),
      refreshPublicActions: () => refreshInstalledPublicActions(state),
      reload: (pluginId: string) => state.reloading!.reload(pluginId),
      switchedOffHere: (pluginId: string) => state.switchedOff.has(pluginId),
      noteSwitchedOff(pluginId: string, off: boolean) {
        if (off) state.switchedOff.add(pluginId);
        else state.switchedOff.delete(pluginId);
      },
      installations: () => recordsHere(state).map(item => ({
        record: item, pluginId: item.plugin_id,
        state: state.recoveryErrors.has(item.plugin_id) ? "failed" : item.state,
        ...(state.recoveryErrors.has(item.plugin_id) ? { error: state.recoveryErrors.get(item.plugin_id) } : {}),
      })),
    };
  } catch (error) { await close(); throw error; }
}

/** A host opened without the project's action directory (a standalone test) gets one of its own. */
function standaloneActions(projectId: string): NonNullable<InstalledPluginHostOptions["actions"]> {
  const service = new ActionService();
  return { registry: service, client: service, judgments: createProjectJudgments({ actions: service }), project_id: projectId };
}

async function openInstalledRegistry(options: InstalledPluginHostOptions, actions: PluginPlatformOptions["actions"], storage: PartitionPrivateStorage): Promise<{ platform: PluginPlatform; actions: PluginPlatformOptions["actions"] }> {
  const state = await ensureProjectPlugins({
    store: options.store, artifacts: options.artifacts, processItems: options.processItems, projectId: options.projectId, actorId: options.actorId ?? "web-user",
    homeDirectory: options.homeDirectory, actions, ...(options.dependencyCheck ? { dependencyCheck: options.dependencyCheck } : {}),
    recordBuildMemberPermissions: options.recordBuildMemberPermissions,
    ...(options.servicePermits ? { servicePermits: options.servicePermits } : {}), ...(options.routePrefix === undefined ? {} : { routePrefix: options.routePrefix }),
  });
  if (state.error) throw new ActionError("actions.plugin_unavailable", "Project plugin platform unavailable", { text_key: "common.error.unavailable" });
  const resolvedActions = projectPlatformActions(options.store, options.projectId) ?? actions;
  const host = existingPartitionPluginHost(options.homeDirectory);
  if (!host) throw new ActionError("actions.plugin_unavailable", "Partition plugin host was not started", { text_key: "common.error.unavailable" });
  const platform = createPluginPlatform({
    project_id: options.projectId, actor_id: options.actorId ?? "web-user", db: options.store.db, journal: options.store,
    artifacts: options.artifacts, processItems: options.processItems, ui: new UiHost(), actions: resolvedActions,
    privateStorageFor: (context, manifest) => storage.forPlugin(context, manifest),
    deleteInstallationData: installId => storage.deleteInstallationData(installId),
    ...(options.dependencyCheck ? { dependencyCheck: options.dependencyCheck } : {}),
    ...(options.servicePermits ? { servicePermits: options.servicePermits } : {}),
    home: pluginHomeFor(options.homeDirectory), installDatabase: host.installDb(), managementOnly: true, inProcess: { admit: new Set() },
  });
  return { platform, actions: resolvedActions };
}

/** A package's release, found the one way (`installedPackage`: the application's folder or the Home's store) the first time an installation asks for it. */
function packagedReleases(packages: PluginPackageStore) {
  const loaded = new Map<string, InstalledRelease>();
  return (record: PluginInstanceRecord): InstalledRelease => {
    const key = JSON.stringify([record.plugin_id, record.package_digest]);
    let release = loaded.get(key);
    if (!release) {
      release = packages.installed(record);
      loaded.set(key, release);
    }
    return release;
  };
}

/** Whether an installation comes back switched off: the person switched it off or it is quarantined. */
const heldOff = (record: PluginInstanceRecord) => record.state === "disabled" || record.state === "quarantined";

interface InstalledRecoveryContext {
  packages: PluginPackageStore;
  scope: SurfaceInstallationRef["scope"];
  homeKey: string;
  projectId: string;
  closed(): boolean;
  recordFor(pluginId: string): PluginInstanceRecord | undefined;
  records(): PluginInstanceRecord[];
  releaseFor(pluginId: string): InstalledRelease | undefined;
  recoveryErrors: RecoveryErrors;
  registerPrompts(release: InstalledRelease, state: "enabled" | "disabled"): void;
  platform: InstalledPluginPlatform;
  platformOf?(pluginId: string, installId: string, manifest: PluginManifest | undefined): Promise<InstalledPluginPlatform>;
  platformNow?(pluginId: string): InstalledPluginPlatform;
  definition(release: InstalledRelease): PluginDefinition;
  heldOffHere?(record: PluginInstanceRecord): boolean;
}

async function restoreInstalledRecord(ctx: InstalledRecoveryContext, record: PluginInstanceRecord, control: PluginStartControl): Promise<void> {
  const { assertCurrent } = control;
  const restoreKey = JSON.stringify([ctx.homeKey, ctx.projectId, record.plugin_id]);
  const run = async (): Promise<void> => {
    assertCurrent?.();
    if (ctx.closed()) return;
    const release = ctx.releaseFor(record.plugin_id);
    if (!release) {
      if (!ctx.recoveryErrors.has(record.plugin_id)) ctx.recoveryErrors.set(record.plugin_id, pluginErrors.package_invalid("Installed release not found", { key: "workbench.installed.error.unreadable" }));
      return;
    }
    const switchedOffHere = !heldOff(record) && ctx.heldOffHere?.(record) === true;
    ctx.registerPrompts(release, heldOff(record) || switchedOffHere ? "disabled" : "enabled");
    if (!heldOff(record) && !switchedOffHere) {
      const current = ctx.platformNow?.(record.plugin_id);
      if (current?.supervisor.state(record.plugin_id)?.status === "running" && current.installRecords.get(record.install_id)?.package_digest === record.package_digest) {
        assertCurrent?.();
        return;
      }
    }
    const platform = ctx.platformOf ? await ctx.platformOf(record.plugin_id, record.install_id, release.packaged.manifest) : ctx.platform;
    if (ctx.closed()) return;
    if (heldOff(record) || switchedOffHere) {
      const restored = ctx.definition(release);
      platform.runtime.register(restored);
      await platform.start([{ definition: restored, grants: record.grants, enabled: false }], control);
      if (switchedOffHere) await platform.runtime.stop(record.install_id).catch((error: unknown) => {
        if (!(error instanceof ActionError && error.code === "plugin.state_invalid")) throw error;
      });
      return;
    }
    const liveState = platform.supervisor.state(record.plugin_id);
    const liveRow = platform.installRecords.get(record.install_id);
    if (liveState?.status === "running" && liveRow?.package_digest === record.package_digest) { assertCurrent?.(); return; }
    if (liveRow && liveRow.package_digest === record.package_digest && (liveRow.state === "crashed" || liveRow.state === "quarantined") && liveState?.status === "failed") {
      ctx.registerPrompts(release, "disabled");
      throw new ActionError(liveRow.last_error_code ?? liveState.code ?? "actions.plugin_unavailable", "Installed plugin failed to recover", supervisorWords(liveState));
    }
    const definition = ctx.definition(release);
    const report = await platform.start([{ definition, grants: record.grants }], control);
    assertCurrent?.();
    if (ctx.closed()) return;
    const revoked = !report.running.includes(record.plugin_id) && platform.supervisor.state(record.plugin_id)?.code === "plugin.revoked";
    if (revoked) platform.runtime.register(definition);
    const running = report.running.includes(record.plugin_id) || (revoked && (await platform.supervisor.enable(record.plugin_id)).status === "running");
    assertCurrent?.();
    if (!running) {
      ctx.registerPrompts(release, "disabled");
      const failure = platform.supervisor.state(record.plugin_id);
      throw new ActionError(failure?.code ?? "actions.plugin_unavailable", "Installed plugin failed to recover", supervisorWords(failure));
    }
  };
  if (!assertCurrent) {
    const tracked = (activeRestores.get(restoreKey) ?? Promise.resolve()).catch(() => {}).then(run);
    activeRestores.set(restoreKey, tracked);
    try { await tracked; } finally { if (activeRestores.get(restoreKey) === tracked) activeRestores.delete(restoreKey); }
    return;
  }
  await run();
}

/** Brings each installation that runs a package back when the partition opens, preinstalled or installed by a person (129-6 ⑤a), and repairs damaged packages in place. */
function installedPackageRecovery(ctx: InstalledRecoveryContext) {
  return {
    restoreOne: (record: PluginInstanceRecord, assertCurrent?: () => void) => restoreInstalledRecord(ctx, record, { assertCurrent }),
    async open() {
      for (const record of ctx.records()) {
        try { await restoreInstalledRecord(ctx, record, { openingPartition: true }); }
        catch (error) { ctx.recoveryErrors.set(record.plugin_id, error); }
      }
    },
    damaged(record: PluginInstanceRecord) {
      if (!isPackageReadFailure(ctx.recoveryErrors.code(record.plugin_id))) return;
      if ((ctx.platformNow?.(record.plugin_id) ?? ctx.platform).supervisor.state(record.plugin_id)?.status === "running") return;
      return { record, manifest: ctx.packages.installedManifest(record) };
    },
    async repair({ plugin_id, expected_installation, bundle }: InstalledPackageRepair, assertAuthority: () => void) {
      const check = () => {
        assertAuthority();
        const current = ctx.recordFor(plugin_id);
        if (expected_installation.scope !== ctx.scope || !current || !sameInstalledRelease(expected_installation, current))
          throw pluginErrors.install_replaced("Original plugin installation changed", { key: "workbench.installed.error.reopen" });
        return current;
      };
      const record = check();
      if (!isPackageReadFailure(ctx.recoveryErrors.code(plugin_id)))
        throw pluginErrors.state_invalid("Installation does not need repair", { key: "workbench.installed.error.repair-unneeded" });
      ctx.packages.repair(record, bundle);
      try {
        await restoreInstalledRecord(ctx, record, { assertCurrent: check });
        check();
        if (!ctx.releaseFor(plugin_id)) throw pluginErrors.package_invalid("Restored plugin package unreadable", { key: "workbench.installed.error.unreadable" });
        ctx.recoveryErrors.delete(plugin_id);
        return { plugin_id };
      } catch (error) {
        check();
        ctx.recoveryErrors.set(plugin_id, error);
        throw error;
      }
    },
  };
}
