import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDeployment, PluginExecutor, PluginInstallationCleanup, PluginInstanceRecord, PluginManifest, PluginRuntimeRepository } from "@molis-ai/molis-work-contracts/platform/plugin";
import { comparePluginVersions } from "@molis-ai/molis-work-plugin-sdk";

import { pluginManifestDigest } from "./identity.js";

/**
 * Why a confirmed install at another version may not reuse the private data an uninstall kept, or undefined when it
 * may (and for every other install). An uninstalled row is no installation to protect, so the other version installs
 * fresh when the same declarations that allow an upgrade allow it: the target says it reads the uninstalled version's
 * data, the Host ships it as a newer version, or it is generated code (which rolls back without rolling its data back).
 * A migration needs an async check an install cannot run. Otherwise the person has to say the kept data is dropped
 * (`discard`); without that the install is refused with both ways forward.
 */
export function keptDataRefusal(previous: PluginInstanceRecord | null, manifest: PluginManifest, owner: boolean, discard: boolean): string | undefined {
  if (!previous || previous.state !== "uninstalled" || previous.version === manifest.version || !previous.retain_private_data || discard) return undefined;
  if (owner && comparePluginVersions(manifest.version, previous.version) > 0) return undefined;
  if ((manifest.upgrade_compatibility?.compatible_from_versions ?? []).includes(previous.version)) return undefined;
  if (previous.execution === "sandbox" && !manifest.databases && comparePluginVersions(manifest.version, previous.version) < 0) return undefined;
  if (comparePluginVersions(manifest.version, previous.version) < 0) {
    return `卸载时保留了 ${previous.version} 的数据，更旧的 ${manifest.version} 没有声明能读取它：可以放弃这些数据后全新安装，或者重新安装 ${previous.version}`;
  }
  return `卸载时保留了 ${previous.version} 的数据，${manifest.version} 没有声明能读取它：可以放弃这些数据后全新安装，或者先重新安装 ${previous.version}，再升级到 ${manifest.version}`;
}

/**
 * What an install holds (install means grant, user decision 2026-11-28): the one consent a person gives when adding a plugin is
 * permission for every permission its Manifest declares. A fresh install holds them all; a start of an existing installation at
 * another, compatible version replays what it holds. There is no switch after installing: the person turns a plugin off by
 * disabling or uninstalling it.
 */
export function installationGrants(current: PluginInstanceRecord | null, manifest: PluginManifest, owner: boolean, requested?: string[]): string[] {
  if (owner) return hostBuildGrants(manifest);
  const held = current && current.state !== "uninstalled" && current.version !== manifest.version ? current.grants : undefined;
  return normalizeGrants(manifest, requested ?? held ?? declaredPermissions(manifest));
}

/** Every reinstall first revokes its earlier installation's authorization; private cleanup follows the existing retention choice. */
export function prepareInstallationData(executor: PluginExecutor, installId: string, previous: PluginInstanceRecord | null, manifest: PluginManifest, owner: boolean, discard: boolean,
  cleanupOf: (record: PluginInstanceRecord) => PluginInstallationCleanup): void {
  const refusal = keptDataRefusal(previous, manifest, owner, discard);
  if (refusal) throw pluginErrors.kept_data_incompatible(refusal);
  if (!previous) { prepareNewInstall(executor, installId); return; }
  if (previous.state !== "uninstalled") return;
  try {
    executor.prepareReinstall?.(previous);
    if (previous.retain_private_data) return;
    if (!executor.keptDataDiscarded) {
      if (executor.uninstalled) throw pluginErrors.state_invalid("Plugin 的宿主没有同步数据清理能力，暂不能重装这个不保留数据的安装");
      return;
    }
    executor.keptDataDiscarded(previous, cleanupOf(previous));
  }
  catch (error) {
    if (error instanceof ActionError) throw error;
    throw pluginErrors.executor_failed("Plugin 已卸载数据清理失败，暂不能重装，请重试清理");
  }
}

/** A first install in a scope has no earlier row of its own to revoke, but other places' last uninstall may have left its identity's shared bindings (BL-596). */
function prepareNewInstall(executor: PluginExecutor, installId: string): void {
  try { executor.prepareNewInstall?.(installId); }
  catch (error) {
    if (error instanceof ActionError) throw error;
    throw pluginErrors.executor_failed("Plugin 早先安装留下的连接绑定清理失败，暂不能安装，请重试");
  }
}

/**
 * A package lifecycle can stage an explicit discard before the candidate row is saved, then restore it if starting fails.
 * A standalone Runtime runs its executor's synchronous cleanup before returning the installation.
 */
export function saveInstalled(repository: PluginRuntimeRepository, executor: PluginExecutor, record: PluginInstanceRecord, replaced: PluginInstanceRecord | null, discard: boolean,
  cleanupOf: (record: PluginInstanceRecord) => PluginInstallationCleanup, stageDiscard?: (previous: PluginInstanceRecord, cleanup: PluginInstallationCleanup) => void): void {
  const kept = discard && replaced?.state === "uninstalled" && replaced.retain_private_data ? replaced : undefined;
  const cleanup = kept ? cleanupOf(kept) : undefined;
  if (kept && stageDiscard) stageDiscard(kept, cleanup!);
  repository.save(record);
  if (kept && !stageDiscard) {
    try { executor.keptDataDiscarded?.(kept, cleanup!); }
    catch (error) {
      repository.save(kept);
      throw error;
    }
  }
}

/** Every permission a Manifest declares: what one install consent covers. */
export function declaredPermissions(manifest: PluginManifest): string[] {
  return manifest.permissions.map(permission => permission.permission);
}

/**
 * A start that keeps an installation's grants with changed code (a same-version or declared-compatible build, not an upgrade the
 * person confirmed) may not run a Manifest that declares a permission the installation does not hold: the person's one consent at
 * install covered what was declared then, and there is no switch to grant the rest. The way to it is an upgrade confirmed in the market.
 */
export function assertConsentCovers(manifest: PluginManifest, held: readonly string[]): void {
  if (declaredPermissions(manifest).some(permission => !held.includes(permission))) {
    throw pluginErrors.state_invalid("这个构建申报了安装时没有同意过的权限；请在插件市场确认升级");
  }
}

/**
 * What code the Host's build owns holds: every permission its Manifest declares (install means grant,
 * user decision 2026-11-28). An installation already there that follows a new build holds what that build declares.
 */
export function hostBuildGrants(manifest: PluginManifest): string[] {
  return normalizeGrants(manifest, declaredPermissions(manifest));
}

/**
 * What a start asks for when its entry names no grants, for a plugin that is not of the Host's build: what the existing
 * installation already holds while the Manifest still declares all of it, so the next start of the same build replays it
 * instead of looking like a silent grant change; otherwise every declared permission.
 */
export function defaultGrants(manifest: PluginManifest, installs: readonly PluginInstanceRecord[]): string[] {
  const declared = new Set(declaredPermissions(manifest));
  const held = installs.find(record => record.plugin_id === manifest.plugin_uuid
    && record.state !== "uninstalled")?.grants;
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
    return pluginErrors.state_invalid("只能退回到同一安装、已卸载的记录");
  }
  if (earlier && current.installation_generation === earlier.installation_generation) return undefined;
  if (!holdsInstalledEdition(current, installed)) {
    return pluginErrors.install_replaced("这次安装已经换版、被另一次安装替换或卸载，不能退回");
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

/** The installation an uninstall names (BL-915): it must still be the row's, generation, version and digest alike. */
export interface UninstallExpectation { readonly installation_generation: string; readonly version: string; readonly manifest_digest: string }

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
  if (expected && (expected.installation_generation !== current.installation_generation || expected.version !== current.version || expected.manifest_digest !== current.manifest_digest)) {
    return pluginErrors.install_replaced("要卸载的已不是这次安装：它已经被重装或升级，请刷新后再试");
  }
  if (current.state === "uninstalled" && current.last_error_code === UNINSTALL_PENDING && options.retain_private_data !== undefined && options.retain_private_data !== current.retain_private_data) {
    return pluginErrors.state_invalid(current.retain_private_data ? "上次卸载选的是保留数据，重试沿用这个选择" : "上次卸载选的是删除数据，重试沿用这个选择");
  }
  return undefined;
}

/**
 * The Host supplies who holds the artifact names across the Home (S-82). Setting keys are not among them: a key is named under the plugin that
 * declares it, so different plugins may declare the same one (user decision 2026-11-28, batch 109).
 */
export type DeclarationOwners = (manifest: PluginManifest, installId?: string) => readonly DeclarationOwner[];

/** The old edition is checked before its record is saved and again while it is starting. */
export interface PresentationRestoration {
  beforeCommit(): void;
  assertRestored(): void;
}

/** The Host's complete, scope-local action declarations. It can recognize its own exact failed-switch restoration. */
export type PresentationAdmission = (manifest: PluginManifest, rollback: boolean) => PresentationRestoration | undefined;

export function assertPresentationAdmitted(manifest: PluginManifest, admit: PresentationAdmission | undefined,
  { retained, rollback = false }: { retained?: PluginInstanceRecord | null; rollback?: boolean } = {}): PresentationRestoration | undefined {
  if (manifest.presentation === undefined) return;
  if (!admit) throw pluginErrors.declaration_invalid("这个宿主核对不了完整的呈现动作目录");
  if (retained && retained.state !== "uninstalled" && retained.plugin_id === manifest.plugin_uuid
    && retained.version === manifest.version && retained.manifest_digest === pluginManifestDigest(manifest)) return;
  return admit(manifest, rollback);
}

/** A start is an enable, so it rechecks the artifact names it will serve (S-82); a recovery passes no owners and keeps what it held. */
export function assertStartable(manifest: PluginManifest, record: PluginInstanceRecord, owners?: DeclarationOwners): void {
  if (manifest.settings_entries?.entries.length && pluginManifestDigest(manifest) !== record.manifest_digest) {
    throw pluginErrors.upgrade_required("设置声明必须属于已安装的发行版本，请先确认升级");
  }
  assertDeclarationsFree(manifest, record.install_id, owners);
}

export function assertDeclarationsFree(manifest: PluginManifest, installId: string, owners?: DeclarationOwners): void {
  if (!owners || (manifest.artifacts.produces.length === 0 && !manifest.artifacts.links?.length)) return;
  const refusal = declarationClaimRefusal(manifest, owners(manifest, installId));
  if (refusal) throw pluginErrors.definition_conflict(refusal);
}

/** The declarations an installation holds in the requested scope or the Host reserves (S-70). */
export interface DeclarationOwner {
  readonly plugin_id: string;
  readonly artifacts?: { readonly produces: readonly { readonly artifact_type_id: string }[]; readonly links?: readonly { readonly kind: string }[] };
}

function declarationClaimRefusal(manifest: PluginManifest, owners: readonly DeclarationOwner[]): string | undefined {
  for (const type of manifest.artifacts.produces) {
    const owner = owners.find(item => item.plugin_id !== manifest.plugin_uuid && item.artifacts?.produces.some(other => other.artifact_type_id === type.artifact_type_id));
    if (owner) return `成果类型 ${type.artifact_type_id} 已由 ${owner.plugin_id} 声明，${manifest.plugin_uuid} 不能再声明`;
  }
  for (const link of manifest.artifacts.links ?? []) {
    const owner = owners.find(item => item.plugin_id !== manifest.plugin_uuid && item.artifacts?.links?.some(other => other.kind === link.kind));
    if (owner) return `链接种类 ${link.kind} 已由 ${owner.plugin_id} 声明，${manifest.plugin_uuid} 不能再声明`;
  }
  return undefined;
}

/** The same installation and edition still hold their declarations, including while disabled or recovering. */
export function holdsInstalledEdition(current: PluginInstanceRecord | null, expected: PluginInstanceRecord): boolean {
  return current !== null && current.state !== "uninstalled" && current.install_id === expected.install_id
    && current.installation_generation === expected.installation_generation && current.package_digest === expected.package_digest
    && current.manifest_digest === expected.manifest_digest;
}

export function versionChangeRecord(stopped: PluginInstanceRecord, target: PluginManifest, options: {
  deployment: PluginDeployment; entrypoint: string; grants: string[]; disabled: boolean; at: string;
}): PluginInstanceRecord {
  return {
    ...stopped, version: target.version, publisher_id: target.publisher.publisher_id, manifest_digest: pluginManifestDigest(target), deployment: options.deployment, selected_entrypoint: options.entrypoint, grants: options.grants,
    state: options.disabled ? "disabled" : "installed", recovery_count: 0, last_error_code: null, updated_at: options.at, uninstalled_at: null,
  };
}

export function assertMutable(record: PluginInstanceRecord): void {
  if (record.state === "uninstalled" || record.state === "quarantined") {
    throw pluginErrors.state_invalid(`Plugin 当前状态 ${record.state} 不允许修改`);
  }
}

export function normalizeGrants(manifest: PluginManifest, requested: string[]): string[] {
  const ceiling = new Set(manifest.permissions.map((permission) => permission.permission));
  const grants = [...new Set(requested.map((permission) => permission.trim()).filter(Boolean))].sort();
  if (grants.some((permission) => !ceiling.has(permission))) {
    throw pluginErrors.grant_denied("实际 grant 不能超过 Manifest 声明上限");
  }
  return grants;
}

/**
 * The record a plugin of the Host's build is to be moved onto, or null. A plugin of the Host's build runs the Host's build
 * whatever its install record holds (2026-10-04 for a higher version, 2026-10-08 for a lower one and for the same version with
 * another Manifest digest; docs/releases/POLICY.md section 7), and always holds every permission that build declares, so a record
 * of this very build that holds anything else is moved too.
 * Null when the plugin is not of the Host's build, has no installation (an uninstalled row is installed afresh, under the kept-data rule),
 * or its record already is the build with exactly its declared permissions.
 */
export function recordToFollow(current: PluginInstanceRecord | null, manifest: PluginManifest, digest: string, owner: boolean): PluginInstanceRecord | null {
  if (!owner || !current || current.state === "uninstalled") return null;
  const declared = declaredPermissions(manifest);
  return current.version !== manifest.version || current.manifest_digest !== digest || current.grants.length !== new Set(declared).size
    || declared.some(permission => !current.grants.includes(permission)) ? current : null;
}

/**
 * The record moved onto the build's Manifest. It stays the same installation: install_id, installation generation, state,
 * install time and the retained-data choice are untouched, so private data stays attached; the deployment cannot change.
 * It holds every permission the new Manifest declares (`hostBuildGrants`), whether the build is newer, older or the same version.
 */
export function followHostBuild(current: PluginInstanceRecord, deployment: PluginDeployment, manifest: PluginManifest, digest: string, entrypoint: string, at: string): PluginInstanceRecord {
  if (current.deployment !== deployment) throw pluginErrors.state_invalid("已有安装不能通过启动改变部署环境");
  return { ...current, version: manifest.version, publisher_id: manifest.publisher.publisher_id, manifest_digest: digest, selected_entrypoint: entrypoint,
    grants: hostBuildGrants(manifest), updated_at: at };
}

/**
 * Whether the Host's own definition can run over an install record without restoring a stored release. A plugin of the Host's build always
 * can: its record is moved onto the build (`followHostBuild`). Any other plugin only at the recorded digest, or when its
 * Manifest names the recorded version as an upgrade source and is the same version or higher.
 */
export function directlyUsable(manifest: PluginManifest, owner: boolean, installed: PluginInstanceRecord): boolean {
  if (owner) return true;
  const named = (manifest.upgrade_compatibility?.compatible_from_versions ?? []).includes(installed.version);
  return installed.version === manifest.version
    ? installed.manifest_digest === pluginManifestDigest(manifest) || named
    : comparePluginVersions(manifest.version, installed.version) > 0 && named;
}
