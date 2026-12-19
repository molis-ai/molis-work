import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDeployment, PluginExecutor, PluginInstallationCleanup, PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";

import { pluginManifestDigest } from "./identity.js";

/**
 * What an install holds (install means grant, user decision 2026-11-28): the one consent a person gives when adding a plugin is
 * permission for every permission its Manifest declares; an install over the same content asks for the same. There is no switch after
 * installing: the person turns a plugin off by disabling or uninstalling it.
 */
export function installationGrants(manifest: PluginManifest, requested?: string[]): string[] {
  return normalizeGrants(manifest, requested ?? declaredPermissions(manifest));
}

/**
 * Private cleanup before reinstalling an uninstalled record follows its retention choice (Decision 70 / SLIM-03):
 * authorizations persist across uninstall and reinstall and are never cleared here. The data an uninstall kept belongs
 * to the plugin's UUID: whatever content of the same UUID is installed again takes it over.
 */
export function prepareInstallationData(executor: PluginExecutor, previous: PluginInstanceRecord | null,
  cleanupOf: (record: PluginInstanceRecord) => PluginInstallationCleanup): void {
  if (!previous || previous.state !== "uninstalled" || previous.retain_private_data) return;
  try {
    if (!executor.keptDataDiscarded) {
      if (executor.uninstalled) throw pluginErrors.state_invalid("Reinstallation requires synchronous data cleanup", { key: "common.error.invalid" });
      return;
    }
    executor.keptDataDiscarded(previous, cleanupOf(previous));
  }
  catch (error) {
    if (error instanceof ActionError) throw error;
    throw pluginErrors.executor_failed("Cleanup of uninstalled plugin data failed", { key: "workbench.plugin-runtime.error.cleanup-failed" });
  }
}

/** Every permission a Manifest declares: what one install consent covers. */
export function declaredPermissions(manifest: PluginManifest): string[] {
  return manifest.permissions.map(permission => permission.permission);
}

/**
 * What a start asks for when its entry names no grants: what the existing
 * installation (including an uninstalled row of the same UUID, SLIM-03) already holds while the Manifest still declares
 * all of it, so neither restart nor reinstall resets grants; otherwise every declared permission.
 */
export function defaultGrants(manifest: PluginManifest, installs: readonly PluginInstanceRecord[]): string[] {
  const declared = new Set(declaredPermissions(manifest));
  const held = installs.find(record => record.plugin_id === manifest.plugin_uuid)?.grants;
  return held && held.every(permission => declared.has(permission)) ? [...held] : [...declared];
}

/**
 * Why an install that did not finish cannot be taken back (`abandonInstall`), or undefined when it can. `installed` is
 * the record that install returned, `earlier` the uninstalled record it replaced (none for a first-ever install, which
 * has nothing to go back to and is marked uninstalled with nothing kept). Only the installation `installed` names, while
 * the row still holds that edition, is undone. A row someone upgraded or replaced is not touched, and neither is one that is
 * uninstalled at the attempt's own installation generation: the install did not do that, so someone else did, and
 * their choice about the kept data stands. Both refuse with `plugin.install_replaced`, so the caller leaves everything
 * that belongs to the newer install or to that choice alone. A row back at `earlier` already is what this asks for.
 */
export function abandonRefusal(current: PluginInstanceRecord, installed: PluginInstanceRecord, earlier?: PluginInstanceRecord): ActionError | undefined {
  if (earlier && (earlier.install_id !== installed.install_id || earlier.state !== "uninstalled")) {
    return pluginErrors.state_invalid("Rollback requires the same uninstalled record", { key: "common.error.invalid" });
  }
  if (earlier && current.installation_generation === earlier.installation_generation) return undefined;
  if (!holdsInstalledEdition(current, installed)) {
    return pluginErrors.install_replaced("Replaced installation cannot be rolled back", { key: "workbench.plugin-runtime.error.rollback-unavailable" });
  }
  return undefined;
}

/**
 * The code an uninstall's tombstone carries until the Host's cleanup has finished (BL-915). It rides on `last_error_code`
 * of the `uninstalled` record rather than a state of its own: the install store's shape stays as it is, and an unfinished
 * cleanup is the failure that column already records. Its own column is BL-uninstall-pending-column.
 */
export const UNINSTALL_PENDING = "plugin.uninstall_cleanup_pending";

/** Replaying the executor's uninstall releases this persisted ownership only after every folder is clean. */
export function pendingOwnerFiles(record: PluginInstanceRecord): boolean {
  return record.state === "uninstalled" && !record.retain_private_data && record.holds_owner_files === true;
}

/** The installation an uninstall names (BL-915): it must still be the row's, generation and digest alike. */
export interface UninstallExpectation { readonly installation_generation: string; readonly manifest_digest: string }

/**
 * `expected`: the installation the person's request named, checked under the lock (BL-915). `cleanup`: the Host's own clean-up, run under the same
 * lock after the executor's; until both finish the tombstone carries `plugin.uninstall_cleanup_pending`, and a later uninstall of the same row
 * retries them with the first data choice. A finished tombstone is answered as it is, nothing cleaned twice. Without `cleanup` an uninstall is
 * the Runtime's alone, as before: no pending mark, and a replay runs the executor's clean-up again.
 */
export interface UninstallOptions {
  readonly retain_private_data?: boolean; readonly expected?: UninstallExpectation;
  readonly cleanup?: (record: PluginInstanceRecord) => Promise<void>; readonly assertCurrent?: () => void;
}

/**
 * Why an uninstall of `current` is refused before anything is withdrawn (BL-915): it names an installation the row no longer holds (reinstalled,
 * upgraded), or it retries an unfinished one with the other data choice. A retry keeps the first choice; it is not a second decision.
 */
export function uninstallRefusal(current: PluginInstanceRecord, options: { retain_private_data?: boolean; expected?: UninstallExpectation }): ActionError | undefined {
  const { expected } = options;
  if (expected && (expected.installation_generation !== current.installation_generation || expected.manifest_digest !== current.manifest_digest)) {
    return pluginErrors.install_replaced("Uninstall target was replaced", { key: "workbench.plugin-runtime.error.installation-changed" });
  }
  if (current.state === "uninstalled" && current.last_error_code === UNINSTALL_PENDING && options.retain_private_data !== undefined && options.retain_private_data !== current.retain_private_data) {
    return current.retain_private_data
      ? pluginErrors.state_invalid("Uninstall retry must keep private data", { key: "workbench.plugin-runtime.error.keep-data" })
      : pluginErrors.state_invalid("Uninstall retry must delete private data", { key: "workbench.plugin-runtime.error.delete-data" });
  }
  return undefined;
}

/** The Host's complete, scope-local action declarations for admission of presentation declarations. */
export type PresentationAdmission = (manifest: PluginManifest) => void;

export function assertPresentationAdmitted(manifest: PluginManifest, admit: PresentationAdmission | undefined,
  { retained }: { retained?: PluginInstanceRecord | null } = {}): void {
  if (manifest.presentation === undefined) return;
  if (!admit) throw pluginErrors.declaration_invalid("Cannot verify the presentation action catalog", { key: "common.error.invalid" });
  if (retained && retained.state !== "uninstalled" && retained.plugin_id === manifest.plugin_uuid
    && retained.manifest_digest === pluginManifestDigest(manifest)) return;
  admit(manifest);
}

/** Artifact types and link kinds are scoped by `(plugin_uuid, id)` (Decision 70 / S-82), so start only checks settings digest alignment. */
export function assertStartable(manifest: PluginManifest, record: PluginInstanceRecord): void {
  if (manifest.settings_entries?.entries.length && pluginManifestDigest(manifest) !== record.manifest_digest) {
    throw pluginErrors.upgrade_required("Settings declaration does not match the installed release", { key: "workbench.plugin-runtime.error.confirm-replacement" });
  }
}

/** The same installation and edition still hold their declarations, including while disabled or recovering. */
export function holdsInstalledEdition(current: PluginInstanceRecord | null, expected: PluginInstanceRecord): boolean {
  return current !== null && current.state !== "uninstalled" && current.install_id === expected.install_id
    && current.installation_generation === expected.installation_generation && current.package_digest === expected.package_digest
    && current.manifest_digest === expected.manifest_digest;
}

/** Neither a different package nor a reinstall inherits work owed by the previous preinstallation. */
export function withoutPendingConsents(record: PluginInstanceRecord): PluginInstanceRecord {
  if (!record.pending_preinstall_consents) return record;
  const { pending_preinstall_consents: _pending, ...settled } = record;
  return settled;
}

/** The record a confirmed replacement saves: the same installation, now running `target`. */
export function replacementRecord(stopped: PluginInstanceRecord, target: PluginManifest, options: {
  deployment: PluginDeployment; entrypoint: string; grants: string[]; disabled: boolean; at: string;
}): PluginInstanceRecord {
  return {
    ...withoutPendingConsents(stopped), publisher_id: target.publisher?.publisher_id ?? "", manifest_digest: pluginManifestDigest(target), deployment: options.deployment, selected_entrypoint: options.entrypoint, grants: options.grants,
    state: options.disabled ? "disabled" : "installed", recovery_count: 0, last_error_code: null, updated_at: options.at, uninstalled_at: null,
  };
}

export function normalizeGrants(manifest: PluginManifest, requested: string[]): string[] {
  const ceiling = new Set(manifest.permissions.map((permission) => permission.permission));
  const grants = [...new Set(requested.map((permission) => permission.trim()).filter(Boolean))].sort();
  if (grants.some((permission) => !ceiling.has(permission))) {
    throw pluginErrors.grant_denied("Granted permissions exceed the plugin declaration", { key: "common.error.invalid" });
  }
  return grants;
}

/**
 * The record a preinstalled package's replacement saves (129-6 ②): the same installation (install id, generation, install time, state,
 * the kept-data choice), now running the release's package for its UUID, holding every permission that package's Manifest declares. The
 * deployment cannot change.
 */
export function preinstalledReplacement(current: PluginInstanceRecord, manifest: PluginManifest, packageDigest: string, entrypoint: string, at: string): PluginInstanceRecord {
  return { ...withoutPendingConsents(current), publisher_id: manifest.publisher?.publisher_id ?? "", package_digest: packageDigest, manifest_digest: pluginManifestDigest(manifest),
    selected_entrypoint: entrypoint, grants: installationGrants(manifest), updated_at: at, package_source: "release" };
}

/** A record with its `package_source` as the package it now runs: `release` for the release's listed package, none for any other. */
export function withPackageSource(record: PluginInstanceRecord, listed: boolean): PluginInstanceRecord {
  const { package_source: _previous, ...rest } = record;
  return listed ? { ...rest, package_source: "release" } : rest;
}
