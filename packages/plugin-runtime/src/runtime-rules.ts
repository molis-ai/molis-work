import { randomUUID } from "node:crypto";
import { ActionError, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { declaresOnly, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type {
  PluginContribution,
  PluginDefinition,
  PluginDeployment,
  PluginExecutor,
  PluginInstallationCleanup,
  PluginInstanceRecord,
  PluginLifecycleReceipt,
  PluginManifest,
  PluginRuntimeApi,
  PluginRuntimeRepository,
  PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConsentGrant } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { parsePluginManifest, type KeyedQueue } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_ERROR_CODE } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginActionProvider, type PluginRuntimeActions } from "./action-provider.js";
import { outsidePluginAction } from "./action-scope.js";
import {
  captureStartControl,
  createActivationContext,
  releaseUnrecorded,
  stopActivation,
  type PluginServicePermits,
} from "./activation-jobs.js";
import { preinstallConsents, recordInstallConsents, type PluginConsentLedger } from "./consent-ledger.js";
import {
  assertContributionMatchesManifest,
  offeredManifest,
  undeliveredStateMachines,
  type OfferedContributions,
  type PluginStartNotice,
} from "./contribution.js";
import {
  UNINSTALL_PENDING,
  abandonRefusal,
  assertInstallIdentity,
  assertOwnedNames,
  assertPresentationAdmitted,
  assertStartIdentity,
  assertStartable,
  declaredPermissions,
  holdsInstalledEdition,
  installationGrants,
  isIdentityFailure,
  isListedDefinition,
  normalizeGrants,
  pendingOwnerFiles,
  preinstalledReplacement,
  prepareInstallationData,
  replacementRecord,
  resolveActionProviderId,
  uninstallRefusal,
  withPackageSource,
  withoutPendingConsents,
  withoutEarlier,
  withoutPrevious,
  withoutTrial,
  type InProcessAdmission,
  type PluginOwners,
  type PresentationAdmission,
  type ReleasePackages,
  type UninstallOptions,
} from "./install-rules.js";
import {
  freezeManifestWithDigest,
  isFrozenRegisteredManifest,
  isPluginRaised,
  platformDefinition,
  pluginManifestDigest,
  type LifecycleGuardedRepository,
} from "./lifecycle.js";

export const runtimeFailureCodes = {
  "plugin.manifest_invalid": true,
  "plugin.definition_missing": true,
  "plugin.definition_conflict": true,
  "plugin.entrypoint_missing": true,
  "plugin.grant_denied": true,
  "plugin.state_invalid": true,
  "plugin.id_namespace_conflict": true,
  "plugin.in_process_denied": true,
  "plugin.install_replaced": true,
  "plugin.executor_failed": true,
  "plugin.contribution_unredeemed": true,
  "plugin.integration_declaration_conflict": true,
  "plugin.declaration_invalid": true,
  "plugin.quarantined": true,
  "plugin.upgrade_required": true,
} as const;

/** Only a structured contract failure can describe the entrypoint error to the person. */
export function startRefusal(error: unknown): ActionError {
  // A runtime code is the Host's to raise: the same code from the plugin's own code is still the plugin's entrypoint failing.
  return error instanceof ActionError && Object.hasOwn(runtimeFailureCodes, error.code) && !isPluginRaised(error)
    ? error : pluginErrors.executor_failed("Plugin entrypoint failed to start and was recorded as crashed", { key: "workbench.project-plugin-stages.start-failed" }, safeVersionDetails(error));
}

const validated = new WeakSet<PluginManifest>();

/**
 * Freezes a Manifest of the release's preinstalled list (129-6 ②) with the two things the application's build already worked out from it:
 * its digest (`manifest_digest`) and that it is a valid Manifest (the build read each package with the Host's own reader, whose
 * `parsePluginPackageManifest` runs `parsePluginManifest` on this very Manifest). Like the action schemas the build checked
 * (`checked_schemas`), a Host neither computes nor checks them again; it trusts them as it trusts the application's other files. Only for
 * that list: any other Manifest is checked when it is installed or started.
 */
export function freezeReleaseManifest(manifest: PluginManifest, digest: string): void {
  freezeManifestWithDigest(manifest, digest);
  if (isFrozenRegisteredManifest(manifest)) validated.add(manifest);
}

export function validateManifest(manifest: PluginManifest): void {
  const immutable = isFrozenRegisteredManifest(manifest);
  if (immutable && validated.has(manifest)) return;
  parsePluginManifest(manifest);
  if (immutable) validated.add(manifest);
}

/** The entrypoint an installation runs: the Manifest's for the deployment, none for a plugin with only declarations. */
export function selectedEntrypoint(manifest: PluginManifest, deployment: PluginDeployment): string {
  if (declaresOnly(manifest)) return "";
  const entrypoint = manifest.entrypoints.find(candidate => candidate.deployment === deployment);
  if (!entrypoint) throw pluginErrors.entrypoint_missing("No plugin entrypoint for this deployment", { key: "common.error.invalid" });
  return entrypoint.entrypoint;
}

/** Normal recovery never releases quarantine; only the explicit lifecycle operation admits that state. */
export function assertRecoverableState(record: PluginInstanceRecord, releaseQuarantine: boolean): void {
  if (record.state !== (releaseQuarantine ? "quarantined" : "crashed")) {
    throw releaseQuarantine
      ? pluginErrors.state_invalid("Plugin is not quarantined", { key: "workbench.plugin-runtime.error.not-quarantined" })
      : pluginErrors.state_invalid(`Cannot recover a plugin in state ${record.state}`, record.state === "quarantined"
        ? { key: "workbench.project-plugin-stages.quarantined" } : { key: "common.error.invalid" });
  }
}

export function installIdentity(manifest: Pick<PluginManifest, "plugin_uuid">): string {
  return manifest.plugin_uuid;
}

/** What an installation runs: its package's digest, or its Manifest's when there is no package (decision 70: content, not a version). */
export const installedContent = (record: Pick<PluginInstanceRecord, "package_digest" | "manifest_digest">): string => record.package_digest ?? record.manifest_digest;

/** Runtime implementations are selected by their approved contents while a replacement is in progress. */
export function definitionKey(value: PluginDefinition | PluginInstanceRecord): string {
  return "manifest" in value
    ? JSON.stringify([value.manifest.plugin_uuid, value.package_digest ?? pluginManifestDigest(value.manifest)])
    : JSON.stringify([value.plugin_id, value.package_digest ?? value.manifest_digest]);
}

export function normalizeErrorCode(value: string): string {
  return ACTION_ERROR_CODE.test(value) ? value : "plugin.process_crashed";
}

export function safeErrorCode(error: unknown): string {
  const code = errorCode(error);
  return code === undefined ? "plugin.executor_failed" : normalizeErrorCode(code);
}

/** Safe numeric store-version mismatch fields (`found`, `expected`, `recorded_version`, `declared_version`), never paths or raw error strings. */
export function safeVersionDetails(error: unknown): Readonly<Record<string, number>> | undefined {
  if (!(error instanceof ActionError) || !error.details || typeof error.details !== "object") return undefined;
  const raw = error.details as Readonly<Record<string, unknown>>;
  const picked: Record<string, number> = {};
  for (const key of ["found", "expected", "recorded_version", "declared_version"] as const) {
    if (typeof raw[key] === "number" && Number.isFinite(raw[key])) picked[key] = raw[key];
  }
  return Object.keys(picked).length ? picked : undefined;
}

export function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** The running record published by either a start or a recovery. */
export function startedInstall(record: PluginInstanceRecord, at: string, recoveryCount = record.recovery_count): PluginInstanceRecord {
  return { ...record, state: "running", recovery_count: recoveryCount, last_error_code: null, updated_at: at };
}

export function cloneRecord(record: PluginInstanceRecord): PluginInstanceRecord {
  return { ...record, grants: [...record.grants],
    ...(record.pending_preinstall_consents && { pending_preinstall_consents: record.pending_preinstall_consents.map(grant => ({ ...grant })) }) };
}

/** The Runtime owns both stores; these lookups add no state and keep the same refusal at every lifecycle entry. */
export function requireInstall(repository: Pick<PluginRuntimeRepository, "get">, installId: string): PluginInstanceRecord {
  const record = repository.get(installId);
  if (!record) throw pluginErrors.definition_missing("Plugin installation not found", { key: "workbench.plugin-runtime.error.not-installed" });
  return record;
}

export function requireDefinition(definitions: ReadonlyMap<string, PluginDefinition>, record: PluginInstanceRecord): PluginDefinition {
  const definition = definitions.get(definitionKey(record));
  if (!definition) throw pluginErrors.definition_missing("Installed plugin content is missing", { key: "workbench.plugin-runtime.error.content-missing" });
  return definition;
}

// ── Runtime lifecycle operations (extracted from PluginRuntime) ────────────

export interface RuntimeOptions {
  now?: () => Date;
  hostStartedAt?: string;
  maxRecoveryAttempts?: number;
  assertPresentation?: PresentationAdmission;
  /** Where consents are recorded (the Home's ledger). Without one a Runtime records none, so nothing it installs has any consent in effect. */
  consents?: PluginConsentLedger;
  /** What the Host's build owns (`PluginOwners`): required even for a Host shipping no plugins (S-75). */
  owners: PluginOwners;
  inProcess?: InProcessAdmission;
  /** The packages the release carries in its bundled folder: their UUIDs install only as that folder's package (P-13). */
  releaseIds?: ReleasePackages;
  /** Told what a start let through but the Host may want on record (D-07); it records and never throws, and nothing waits on it. */
  notice?: (notice: PluginStartNotice) => void;
  installationChanged?: () => void;
  /** The Host's permission service for the platform services a plugin uses (batch 113 P3). */
  servicePermits?: PluginServicePermits;
  /** The Home whose permission service that is, by its `homeKey`: only a grant revoked there ends the calls under way here (C-09). Without one, every revocation does. */
  home?: string;
  /** Register the activation's services before publishing it. A refusal fails this start. */
  registerIntegrations?: (definition: PluginDefinition, activation: PluginStartContext) => void;
  actions?: PluginRuntimeActions;
}

type StartWaiter = { readonly control?: Parameters<PluginRuntimeApi["start"]>[1]; failed?: boolean; error?: unknown };

export interface RuntimeState {
  readonly repository: LifecycleGuardedRepository;
  readonly executor: PluginExecutor;
  readonly options: RuntimeOptions;
  readonly definitions: Map<string, PluginDefinition>;
  readonly contributions: OfferedContributions;
  readonly contexts: Map<string, ReturnType<typeof createActivationContext>>;
  readonly locks: KeyedQueue;
  readonly starting: Map<string, { readonly promise: Promise<PluginLifecycleReceipt>; readonly waiters: Set<StartWaiter> }>;
  readonly actionDisposers: Map<string, () => void>;
  readonly startedAt: string;
  register(definition: PluginDefinition): void;
  capturePermission(installId: string, permission: string): () => void;
  redeem(definition: PluginDefinition, record: PluginInstanceRecord, contribution: PluginContribution, executorActorId?: string, onCleanup?: () => void): Promise<void>;
}

export const runtimeNow = (s: RuntimeState): string => (s.options.now?.() ?? new Date()).toISOString();
export const runtimePermits = (s: RuntimeState, record: PluginInstanceRecord, permission: string): boolean =>
  s.options.servicePermits ? s.options.servicePermits(record, permission) : record.grants.includes(permission);

/** Only an installation that claimed its UUID directory can discard it (S-64). */
const installationCleanup = (record: PluginInstanceRecord): PluginInstallationCleanup => ({ owner_files: record.holds_owner_files === true });
/** `record` as the owner of the folder named for its UUID when `manifest` declares owner files. */
const claimingOwnerFiles = (record: PluginInstanceRecord, manifest: PluginManifest): PluginInstanceRecord =>
  manifest.owner_files !== undefined && record.holds_owner_files !== true ? { ...record, holds_owner_files: true } : record;
const isRevoked = (s: RuntimeState, installId: string): boolean => s.contexts.get(installId)?.revoked() === true;
const disabledDuring = (phase: "startup" | "recovery"): ActionError =>
  pluginErrors.state_invalid(`Plugin disabled during ${phase}`, { key: "workbench.home-plugin-page.plugin-disabled" });
const saveCrashed = (s: RuntimeState, current: PluginInstanceRecord, error: unknown): void =>
  s.repository.saveFrom(current, { ...current, state: "crashed", last_error_code: safeErrorCode(error), updated_at: runtimeNow(s) });
const hasLiveInstance = (s: RuntimeState, installId: string): boolean => s.contributions.has(installId) && s.contexts.has(installId);
const liveContext = (s: RuntimeState, installId: string): PluginStartContext | null => s.contexts.get(installId)?.context ?? null;

/** `record` after the folder named for its UUID went with an uninstall or discard that kept nothing: it is no longer the folder's owner. */
function withoutOwnerFiles(record: PluginInstanceRecord): PluginInstanceRecord {
  const { holds_owner_files: _released, ...rest } = record;
  return rest;
}

function forgetUninstalledDefinitions(definitions: Map<string, PluginDefinition>, current: PluginInstanceRecord): void {
  // No implementation survives its installation. A later explicit reinstall may supply a new in-memory object.
  for (const [key, definition] of definitions) {
    if (definition.manifest.plugin_uuid === current.plugin_id) definitions.delete(key);
  }
}

export function runtimeReceipt(s: RuntimeState, operation: PluginLifecycleReceipt["operation"], install: PluginInstanceRecord, replayed: boolean): PluginLifecycleReceipt {
  return { receipt_id: `plugin-receipt-${randomUUID()}`, operation, install: cloneRecord(install), at: runtimeNow(s), replayed };
}

export function revokeRuntimeContext(s: RuntimeState, installId: string, retainForCleanup = false): void {
  s.actionDisposers.get(installId)?.();
  s.actionDisposers.delete(installId);
  s.contexts.get(installId)?.revoke();
  // Kept for a queued cleanup hook, the context and the contribution stay until it runs; otherwise both go now.
  if (!retainForCleanup) { s.contexts.delete(installId); s.contributions.delete(installId); }
}

function activateContext(s: RuntimeState, record: PluginInstanceRecord, definition: PluginDefinition): PluginStartContext {
  revokeRuntimeContext(s, record.install_id);
  const activation = createActivationContext(record, definition, resolveActionProviderId(record), s.startedAt, s.options.servicePermits, s.options.home);
  s.contexts.set(record.install_id, activation);
  return activation.context;
}

/** No yield between admitting the services and making this start visible. */
function publishActivation(s: RuntimeState, previous: PluginInstanceRecord | null, definition: PluginDefinition, record: PluginInstanceRecord, contribution?: PluginContribution): void {
  const activation = liveContext(s, record.install_id);
  if (activation) s.options.registerIntegrations?.(definition, activation);
  s.repository.saveFrom(previous, record, definition.manifest);
  if (contribution) s.contributions.set(record.install_id, contribution, definition.manifest);
}

/** A started Plugin must deliver exactly what its Manifest declared (a partial half: nothing beyond it), or it does not run. */
export async function redeemContribution(s: RuntimeState, definition: PluginDefinition, record: PluginInstanceRecord, contribution: PluginContribution, executorActorId?: string, onCleanup?: () => void): Promise<void> {
  try {
    assertContributionMatchesManifest(definition.manifest, contribution);
    const actions = s.options.actions, activation = liveContext(s, record.install_id), answers = activation && actions?.answers?.(definition.manifest, activation);
    const own = offeredManifest(definition.manifest, contribution), manifest = answers ? { ...own, actions: [...own.actions ?? [], ...answers.definitions] } : own;
    if ((manifest.actions?.length ?? 0) > 0 || (manifest.judgment_uses?.length ?? 0) > 0) {
      if (!actions || !activation) throw pluginErrors.contribution_unredeemed("Action registration requires a live activation and registry", { key: "common.error.invalid" });
      const ownerActorId = executorActorId ?? actions.actor_id ?? activation.actor_id;
      const registration = pluginActionProvider(manifest, answers ? { ...contribution, actions: [...contribution.actions ?? [], ...answers.handlers] } : contribution, activation, resolveActionProviderId(record), actions.project_id,
        { record: () => s.repository.get(record.install_id), live: () => s.contexts.has(record.install_id), checkGrant: permission => { s.capturePermission(record.install_id, permission); }, ownerActorId });
      s.actionDisposers.set(record.install_id, actions.registry.registerProvider(registration));
    }
    const machines = undeliveredStateMachines(definition.manifest, contribution);
    if (machines > 0) s.options.notice?.({ code: "plugin.state_machines_undelivered", plugin_id: record.plugin_id, install_id: record.install_id, machines });
  } catch (error) {
    onCleanup?.();
    const live = liveContext(s, record.install_id);
    try { if (live) await outsidePluginAction(() => s.executor.stop(definition, live)); } catch { /* The Plugin already failed its contract; lifecycle state stays authoritative. */ }
    if (error instanceof ActionError) {
      if (error.code === "plugin.contribution_unredeemed") throw error;
      throw pluginErrors.contribution_unredeemed(`Plugin registration failed (${error.code})`, { key: "common.error.invalid" });
    }
    throw error;
  }
}

// A crash between the two stores leaves the outstanding declarations on this installation. Never infer consent from an empty ledger.
function finishPreinstall(s: RuntimeState, record: PluginInstanceRecord, defaults: readonly PluginConsentGrant[], now: string): PluginInstanceRecord {
  const pending = record.pending_preinstall_consents;
  if (!s.options.consents || !pending) return record;
  const grants = defaults.filter(grant => pending.some(item => item.kind === grant.kind && item.subject === grant.subject));
  recordInstallConsents(s.options.consents, record, "host_build", grants, now);
  const latest = s.repository.get(record.install_id);
  if (!latest || latest.package_source !== "release" || !holdsInstalledEdition(latest, record)) {
    throw pluginErrors.install_replaced("Preinstallation changed during consent recording", { key: "workbench.plugin-runtime.error.installation-changed" });
  }
  const settled = withoutPendingConsents(latest);
  s.repository.saveFrom(latest, settled);
  return settled;
}

export function installPreinstalledRecord(s: RuntimeState, given: PluginDefinition): PluginLifecycleReceipt {
  const definition = platformDefinition(given), manifest = definition.manifest;
  if (!isListedDefinition(s.options.owners, definition)) {
    throw pluginErrors.id_namespace_conflict(`Not the release's own package of plugin ${manifest.plugin_uuid}`, { key: "workbench.plugin-runtime.error.already-included" });
  }
  validateManifest(manifest);
  assertInstallIdentity({ definition }, s.options.owners, s.options.inProcess, s.options.releaseIds);
  assertOwnedNames(manifest, s.options.owners);
  const installId = installIdentity(manifest), current = s.repository.get(installId);
  if (current?.state === "uninstalled") throw pluginErrors.state_invalid("A preinstalled plugin the person uninstalled stays uninstalled", { key: "workbench.plugin-runtime.error.not-installed" });
  if (current && current.package_source !== "release") {
    throw pluginErrors.id_namespace_conflict(`Plugin ${manifest.plugin_uuid} is another package's installation; the release never replaces it`, { key: "workbench.plugin-runtime.error.already-included" });
  }
  if (current && current.execution !== "sandbox") throw pluginErrors.definition_conflict("Cannot change the execution boundary of an installed plugin", { key: "common.error.invalid" });
  const digest = pluginManifestDigest(manifest), now = runtimeNow(s);
  const defaults = preinstallConsents(manifest, id => s.options.owners.preinstalled.has(id));
  if (current && current.package_digest === definition.package_digest && current.manifest_digest === digest) {
    s.register(definition);
    return runtimeReceipt(s, "install", finishPreinstall(s, current, defaults, now), true);
  }
  assertPresentationAdmitted(manifest, s.options.assertPresentation);
  s.register(definition);
  const record: PluginInstanceRecord = claimingOwnerFiles(current
    ? preinstalledReplacement(current, manifest, definition.package_digest!, selectedEntrypoint(manifest, current.deployment), now)
    : {
      install_id: installId, installation_generation: randomUUID(), plugin_id: manifest.plugin_uuid, publisher_id: manifest.publisher?.publisher_id ?? "",
      package_digest: definition.package_digest!, manifest_digest: digest, deployment: "local", selected_entrypoint: selectedEntrypoint(manifest, "local"),
      grants: installationGrants(manifest), execution: "sandbox", state: "installed", recovery_count: 0, last_error_code: null,
      installed_at: now, updated_at: now, uninstalled_at: null, retain_private_data: true, package_source: "release",
    }, manifest);
  if (s.options.consents && defaults.length) record.pending_preinstall_consents = defaults;
  s.repository.saveFrom(current, record, manifest);
  return runtimeReceipt(s, "install", finishPreinstall(s, record, defaults, now), false);
}

export function installPluginRecord(s: RuntimeState, input: Parameters<PluginRuntimeApi["install"]>[0], readCurrent?: PluginInstanceRecord | null): PluginLifecycleReceipt {
  const manifest = input.definition.manifest;
  validateManifest(manifest);
  const installId = installIdentity(manifest);
  const entrypoint = selectedEntrypoint(manifest, input.deployment);
  const current = readCurrent !== undefined && installId === manifest.plugin_uuid ? readCurrent : s.repository.get(installId);
  if (current?.state === "uninstalled" && (current.last_error_code === UNINSTALL_PENDING || pendingOwnerFiles(current))) {
    throw pluginErrors.uninstall_cleanup_pending("Previous uninstall cleanup is pending", { key: "workbench.plugin-runtime.error.uninstall-pending" });
  }
  if (current?.state === "uninstalled" && s.locks.busy(installId)) throw pluginErrors.state_invalid("Cannot install while uninstall is in progress", { key: "workbench.plugin-runtime.error.uninstall-busy" });
  // C-12/S-75 ⑥: the execution boundary of an installation never changes, whatever its content.
  if (current && current.execution !== (input.definition.execution ?? "host")) throw pluginErrors.definition_conflict("Cannot change the execution boundary of an installed plugin", { key: "common.error.invalid" });
  const digest = pluginManifestDigest(manifest);
  assertPresentationAdmitted(manifest, s.options.assertPresentation, { retained: current });
  // Decision 70: one installation per UUID and no version numbers. Same content is the same installation; other content requires `upgrade`.
  if (current && current.state !== "uninstalled" && installedContent(current) !== (input.definition.package_digest ?? digest)) {
    throw pluginErrors.upgrade_required("Changed plugin content requires replacement approval", { key: "workbench.plugin-runtime.error.confirm-replacement" });
  }
  const grants = installationGrants(manifest, input.grants);
  prepareInstallationData(s.executor, current, installationCleanup);
  s.register(input.definition);
  if (current && current.state !== "uninstalled") {
    if (current.deployment === input.deployment && sameStrings(current.grants, grants)) {
      const claimed = claimingOwnerFiles(current, manifest);
      s.repository.saveFrom(current, claimed, manifest);
      return runtimeReceipt(s, "install", claimed, true);
    }
    throw pluginErrors.state_invalid("Reinstall cannot change deployment or grants", { key: "common.error.invalid" });
  }
  const now = runtimeNow(s);
  const record: PluginInstanceRecord = {
    install_id: installId, installation_generation: randomUUID(), plugin_id: manifest.plugin_uuid, publisher_id: manifest.publisher?.publisher_id ?? "",
    ...(input.definition.package_digest ? { package_digest: input.definition.package_digest } : {}),
    manifest_digest: digest, deployment: input.deployment, selected_entrypoint: entrypoint, grants,
    execution: input.definition.execution ?? "host", state: "installed", recovery_count: 0, last_error_code: null,
    installed_at: now, updated_at: now, uninstalled_at: null, retain_private_data: input.retain_private_data ?? current?.retain_private_data ?? true,
    // The folder stays this installation's through a reinstall over the data it kept; one following a non-retaining uninstall owns it again only by declaring owner files.
    ...manifest.owner_files !== undefined || (current?.state === "uninstalled" && current.retain_private_data && current.holds_owner_files === true)
      ? { holds_owner_files: true } : {},
    ...isListedDefinition(s.options.owners, input.definition) ? { package_source: "release" as const } : {},
    ...input.trial ? { trial: { source: { plugin_id: input.trial.plugin_id, ref: input.trial.ref }, since: now } } : {},
    // Another package over the data that was kept may be an earlier one as well as a later: what one of them copied, the other may have gone on with since.
    ...current?.state === "uninstalled" && current.retain_private_data && (current.went_back || current.package_digest !== input.definition.package_digest) ? { went_back: "was" as const } : {},
  };
  s.repository.saveFrom(current, record, manifest);
  return runtimeReceipt(s, "install", record, false);
}

/** Explicit, user-confirmed content replacement for the same plugin UUID (Decision 70 / SLIM-14). */
export async function upgradePluginRecord(s: RuntimeState, given: Parameters<PluginRuntimeApi["upgrade"]>[0]): Promise<PluginLifecycleReceipt> {
  const input = { ...given, definition: platformDefinition(given.definition) };
  return s.locks.run(input.install_id, async () => {
    input.assertCurrent?.();
    const target = input.definition.manifest;
    validateManifest(target);
    const current = requireInstall(s.repository, input.install_id);
    if (current.execution !== (input.definition.execution ?? "host")) throw pluginErrors.definition_conflict("Cannot change the execution boundary of an installed plugin", { key: "common.error.invalid" });
    // What fails again and again is not replaced by another version in passing; the person goes back from it to the one that worked.
    const held = current.state === "quarantined", back = held && current.previous !== undefined && current.previous.package_digest === input.definition.package_digest;
    if (current.state === "uninstalled" || held && !back) {
      throw pluginErrors.state_invalid(`Cannot upgrade a plugin in state ${current.state}`, current.state === "quarantined"
        ? { key: "workbench.plugin-runtime.error.upgrade-blocked" } : { key: "workbench.plugin-runtime.error.not-installed" });
    }
    if (current.plugin_id !== target.plugin_uuid) throw pluginErrors.definition_conflict("Upgrade target UUID does not match the installed plugin", { key: "common.error.invalid" });
    assertStartIdentity(input.definition, s.options.owners, s.options.inProcess, s.options.releaseIds, current.package_digest ? input.definition.package_digest : undefined);
    assertPresentationAdmitted(target, s.options.assertPresentation);
    const declared = new Set(declaredPermissions(target));
    if (input.grants !== undefined && current.grants.some(permission => declared.has(permission) && !input.grants!.includes(permission))) {
      throw pluginErrors.grant_denied("Upgrade would drop existing grants", { key: "workbench.plugin-runtime.error.upgrade-permissions" });
    }
    const targetGrants = normalizeGrants(target, input.grants ?? [...declared]);
    const deployment = input.deployment ?? current.deployment;
    const entrypoint = selectedEntrypoint(target, deployment);
    const stopped = current.state === "running"
      ? (await stopPluginOnce(s, input.install_id), requireInstall(s.repository, input.install_id))
      : held ? { ...current, state: "crashed" as const } : current;
    try { input.assertCurrent?.(); }
    catch (error) {
      // Withdrawn between the stop and the replacement: nothing was replaced, so what ran before runs on instead of staying switched off.
      if (current.state === "running") await startPluginOnce(s, input.install_id).catch(() => undefined);
      throw error;
    }
    const upgraded = claimingOwnerFiles(withPackageSource({
      ...replacementRecord(stopped, target, { deployment, entrypoint, grants: targetGrants, disabled: current.state === "disabled", at: runtimeNow(s), trial: input.trial, earlier: input.earlier }),
      package_digest: input.definition.package_digest,
    }, isListedDefinition(s.options.owners, input.definition)), target);
    s.register(input.definition);
    if (held) s.repository.saveFrom(current, stopped);
    s.repository.saveFrom(stopped, upgraded, target);
    const receipt = current.state === "disabled" ? runtimeReceipt(s, "start", upgraded, false)
      : await startPluginOnce(s, input.install_id, { assertCurrent: input.assertCurrent });
    return { ...receipt, operation: "upgrade", replayed: false };
  });
}

type NamedInstallation = Parameters<PluginRuntimeApi["endTrial"]>[1];
/** Something of its record alone goes. It goes on running as it is; an installation that changed meanwhile is not the one that was meant. */
function settleInstall(s: RuntimeState, installId: string, expected: NamedInstallation, assertCurrent: (() => void) | undefined, settled: (current: PluginInstanceRecord) => PluginInstanceRecord | null): Promise<PluginInstanceRecord> {
  return s.locks.run(installId, () => {
    assertCurrent?.();
    const current = requireInstall(s.repository, installId);
    if (current.state === "uninstalled" || current.installation_generation !== expected.installation_generation
      || current.manifest_digest !== expected.manifest_digest || current.package_digest !== expected.package_digest) {
      throw pluginErrors.install_replaced("The plugin changed meanwhile", { key: "workbench.plugin-runtime.error.installation-changed" });
    }
    const kept = settled(current);
    if (!kept) return current;
    const saved = { ...kept, updated_at: runtimeNow(s) };
    s.repository.saveFrom(current, saved);
    return saved;
  });
}

/** The person keeps what they were trying. */
export const endPluginTrial = (s: RuntimeState, installId: string, expected: NamedInstallation, assertCurrent?: () => void): Promise<PluginInstanceRecord> =>
  settleInstall(s, installId, expected, assertCurrent, current => current.trial ? withoutTrial(current) : null);

/** Nobody goes back to the version before any more (`previous`); nor, once nothing is left of its data, is it told that somebody did (`all`). */
export const forgetEarlierPlugin = (s: RuntimeState, installId: string, expected: NamedInstallation, what: "previous" | "all", assertCurrent?: () => void): Promise<PluginInstanceRecord> =>
  settleInstall(s, installId, expected, assertCurrent, current => current.previous || what === "all" && current.went_back ? (what === "all" ? withoutEarlier : withoutPrevious)(current) : null);

export function joinOrStartPlugin(s: RuntimeState, installId: string, control?: Parameters<PluginRuntimeApi["start"]>[1]): Promise<PluginLifecycleReceipt> {
  const waiter: StartWaiter = { control };
  let shared = s.starting.get(installId);
  if (!shared) {
    const waiters = new Set<StartWaiter>([waiter]);
    let entry: { readonly promise: Promise<PluginLifecycleReceipt>; readonly waiters: Set<StartWaiter> } | undefined;
    // Drop this shared attempt as soon as all waiters fail, cleanup starts, or it settles so newly arriving authorized callers wait on the install lock.
    const detach = () => { if (entry && s.starting.get(installId) === entry) s.starting.delete(installId); };
    const sharedControl: NonNullable<Parameters<PluginRuntimeApi["start"]>[1]> = {
      // A person waiting for this same start must hear a failure now.
      get openingPartition() { return [...waiters].every(current => current.control?.openingPartition); },
      assertCurrent: () => {
        let lastError: unknown, hadError = false;
        for (const current of [...waiters]) {
          try { current.control?.assertCurrent?.(); }
          catch (error) { current.failed = true; current.error = error; waiters.delete(current); lastError = error; hadError = true; }
        }
        if (waiters.size === 0 && hadError) { detach(); throw lastError; }
      },
      beforeEffect: async () => {
        let lastError: unknown, hadError = false;
        for (const current of [...waiters]) {
          try { if (current.control?.beforeEffect) await current.control.beforeEffect(); current.control?.assertCurrent?.(); }
          catch (error) { current.failed = true; current.error = error; waiters.delete(current); lastError = error; hadError = true; }
        }
        if (waiters.size === 0 && hadError) { detach(); throw lastError; }
      },
    };
    const attempt = s.locks.run(installId, async () => {
      try { return await startPluginOnce(s, installId, sharedControl, detach); } finally { detach(); }
    });
    entry = shared = { promise: attempt, waiters };
    s.starting.set(installId, shared);
    // Drop the shared attempt before callers resume, so a start that follows `await start()` is a new call and can report an honest replay.
    void attempt.then(detach, detach);
  } else {
    shared.waiters.add(waiter);
  }
  return shared.promise.then(
    receipt => { shared!.waiters.delete(waiter); if (waiter.failed) throw waiter.error; return receipt; },
    error => { shared!.waiters.delete(waiter); if (waiter.failed) throw waiter.error; throw error; },
  );
}

/** Recheck identity even for a live replay. Cold running rows activate again; crashed/quarantined rows require recover. */
async function startPluginOnce(s: RuntimeState, installId: string, control?: Parameters<PluginRuntimeApi["start"]>[1], onCleanup?: () => void): Promise<PluginLifecycleReceipt> {
  const { assertCurrent, beforeEffect } = captureStartControl(control) ?? {};
  if (beforeEffect) await beforeEffect();
  assertCurrent?.();
  const current = requireInstall(s.repository, installId);
  if (current.state !== "installed" && current.state !== "disabled" && current.state !== "running") {
    const key = current.state === "crashed" ? "workbench.project-plugin-stages.start-failed"
      : current.state === "quarantined" ? "workbench.project-plugin-stages.quarantined"
      : current.state === "uninstalled" ? "workbench.plugin-runtime.error.not-installed" : "common.error.invalid";
    throw pluginErrors.state_invalid(`Cannot start a plugin in state ${current.state}`, { key });
  }
  const definition = requireDefinition(s.definitions, current);
  assertStartable(definition.manifest, current);
  assertPresentationAdmitted(definition.manifest, s.options.assertPresentation, { retained: current });
  let startedContext: PluginStartContext | null = null;
  try {
    assertStartIdentity(definition, s.options.owners, s.options.inProcess, s.options.releaseIds, current.package_digest);
    if (current.state === "running" && hasLiveInstance(s, installId)) return runtimeReceipt(s, "start", current, true);
    const handle = declaresOnly(definition.manifest) ? undefined : await outsidePluginAction(() => s.executor.start(definition, activateContext(s, current, definition), control?.openingPartition));
    if (handle) {
      startedContext = liveContext(s, installId);
      if (isRevoked(s, installId)) throw disabledDuring("startup");
      if (beforeEffect) await beforeEffect();
      assertCurrent?.();
      startedContext = null; // Redemption owns cleanup if it rejects the contribution.
      await s.redeem(definition, current, handle.contribution, handle.actor_id, onCleanup);
      startedContext = liveContext(s, installId);
      if (isRevoked(s, installId)) throw disabledDuring("startup");
    }
    if (isRevoked(s, installId)) throw disabledDuring("startup");
    if (beforeEffect) await beforeEffect();
    assertCurrent?.();
    const updated = startedInstall(current, runtimeNow(s));
    publishActivation(s, current, definition, updated, handle?.contribution);
    return runtimeReceipt(s, "start", updated, false);
  } catch (error) {
    onCleanup?.();
    const cancelled = !isIdentityFailure(error) && isRevoked(s, installId);
    revokeRuntimeContext(s, installId);
    await stopActivation(startedContext ? { context: startedContext, definition } : undefined, s.executor);
    if (cancelled) throw disabledDuring("startup");
    if (beforeEffect) await beforeEffect();
    assertCurrent?.();
    saveCrashed(s, current, error);
    throw startRefusal(error);
  }
}

export async function stopPluginOnce(s: RuntimeState, installId: string, preserveEnabled = false): Promise<PluginLifecycleReceipt> {
  const current = s.repository.get(installId) ?? await releaseUnrecorded(s.contexts.get(installId), s.executor, () => revokeRuntimeContext(s, installId));
  // A per-partition runtime shares Home's install record: release the live session without overwriting Home's durable state.
  const externallyClosed = preserveEnabled && (current.state === "disabled" || current.state === "uninstalled" || current.state === "installed") && hasLiveInstance(s, installId);
  if (current.state === "disabled" && !externallyClosed) return runtimeReceipt(s, "stop", current, true);
  // Nothing runs in a crashed or never-started install; the person's stop still switches it off.
  const idle = current.state === "crashed" || current.state === "installed";
  if (current.state !== "running" && !(idle && !preserveEnabled) && !externallyClosed) {
    throw pluginErrors.state_invalid(`Cannot stop a plugin in state ${current.state}`, { key: "common.error.invalid" });
  }
  if (!hasLiveInstance(s, installId)) {
    revokeRuntimeContext(s, installId);
    const updated = { ...current, state: preserveEnabled ? "installed" as const : "disabled" as const, last_error_code: idle ? current.last_error_code : null, updated_at: runtimeNow(s) };
    s.repository.saveFrom(current, updated);
    return runtimeReceipt(s, "stop", updated, false);
  }
  const activation = s.contexts.get(installId);
  revokeRuntimeContext(s, installId);
  try {
    if (activation) await outsidePluginAction(() => s.executor.stop(activation.definition, activation.context));
  } catch (error) {
    s.contributions.delete(installId);
    if (externallyClosed) throw pluginErrors.executor_failed("Plugin stop failed", { key: "workbench.plugin-runtime.error.stop-failed" });
    saveCrashed(s, current, error);
    throw pluginErrors.executor_failed("Plugin stop failed and was recorded as a crash", { key: "workbench.plugin-runtime.error.stop-failed" });
  }
  s.contributions.delete(installId);
  if (externallyClosed) return runtimeReceipt(s, "stop", current, false);
  const updated = { ...current, state: preserveEnabled ? "installed" as const : "disabled" as const, last_error_code: null, updated_at: runtimeNow(s) };
  s.repository.saveFrom(current, updated);
  return runtimeReceipt(s, "stop", updated, false);
}

export async function reportPluginCrashOnce(s: RuntimeState, installId: string, errorCode: string): Promise<PluginLifecycleReceipt> {
  const current = requireInstall(s.repository, installId);
  if (current.state !== "running") throw pluginErrors.state_invalid("Only a running plugin can report a crash", { key: "common.error.invalid" });
  const activation = hasLiveInstance(s, installId) ? s.contexts.get(installId) : undefined;
  if (activation) {
    try { await outsidePluginAction(() => s.executor.stop(activation.definition, activation.context)); } catch { /* A crashed executor may already be unavailable; lifecycle state is still authoritative. */ }
  }
  revokeRuntimeContext(s, installId);
  const updated = { ...current, state: "crashed" as const, last_error_code: normalizeErrorCode(errorCode), updated_at: runtimeNow(s) };
  s.repository.saveFrom(current, updated);
  return runtimeReceipt(s, "crash", updated, false);
}

export async function recoverPluginOnce(s: RuntimeState, installId: string, releaseQuarantine = false): Promise<PluginLifecycleReceipt> {
  const current = requireInstall(s.repository, installId);
  assertRecoverableState(current, releaseQuarantine);
  const maxAttempts = s.options.maxRecoveryAttempts ?? 3;
  const definition = requireDefinition(s.definitions, current);
  assertPresentationAdmitted(definition.manifest, s.options.assertPresentation, { retained: current });
  assertStartable(definition.manifest, current);
  const recoveryCount = current.recovery_count + 1;
  let stage = current;
  let startedContext: PluginStartContext | null = null;
  try {
    assertStartIdentity(definition, s.options.owners, s.options.inProcess, s.options.releaseIds, current.package_digest);
    // Explicit release admits this attempt's start-time jobs; a failed start below restores quarantine.
    if (releaseQuarantine) { stage = { ...current, state: "crashed", updated_at: runtimeNow(s) }; s.repository.saveFrom(current, stage); }
    const handle = declaresOnly(definition.manifest) ? undefined : await outsidePluginAction(() => s.executor.start(definition, activateContext(s, current, definition)));
    if (handle) {
      startedContext = liveContext(s, installId);
      if (isRevoked(s, installId)) throw disabledDuring("recovery");
      await s.redeem(definition, current, handle.contribution, handle.actor_id);
      startedContext = liveContext(s, installId);
    }
    if (isRevoked(s, installId)) throw disabledDuring("recovery");
    const updated = startedInstall(current, runtimeNow(s), 0);
    publishActivation(s, stage, definition, updated, handle?.contribution);
    return runtimeReceipt(s, "recover", updated, false);
  } catch (error) {
    // Interrupted by a stop, the recovery is cancelled: no attempt is counted, and a release puts the quarantine back as it was.
    const cancelled = !isIdentityFailure(error) && isRevoked(s, installId);
    revokeRuntimeContext(s, installId);
    await stopActivation(startedContext ? { context: startedContext, definition } : undefined, s.executor);
    if (cancelled && releaseQuarantine) s.repository.saveFrom(stage, { ...current, updated_at: runtimeNow(s) });
    if (cancelled) throw disabledDuring("recovery");
    const quarantined = !isIdentityFailure(error) && (releaseQuarantine || recoveryCount >= maxAttempts);
    const updated = {
      ...current, state: quarantined ? "quarantined" as const : "crashed" as const,
      recovery_count: isIdentityFailure(error) ? current.recovery_count : recoveryCount,
      last_error_code: safeErrorCode(error), updated_at: runtimeNow(s),
    };
    s.repository.saveFrom(stage, updated);
    if (isIdentityFailure(error)) throw error;
    throw !quarantined && startedContext && error instanceof ActionError && Object.hasOwn(runtimeFailureCodes, error.code) ? error
      : quarantined ? pluginErrors.quarantined("Repeated recovery failures quarantined the plugin", { key: "workbench.project-plugin-stages.quarantined" }, safeVersionDetails(error))
      : pluginErrors.executor_failed("Plugin recovery failed", { key: "workbench.project-plugin-stages.start-failed" }, safeVersionDetails(error));
  }
}

export async function abandonPluginInstall(s: RuntimeState, installed: PluginInstanceRecord, earlier?: PluginInstanceRecord): Promise<PluginLifecycleReceipt> {
  return s.locks.run(installed.install_id, async () => {
    const refusal = abandonRefusal(requireInstall(s.repository, installed.install_id), installed, earlier);
    if (refusal) throw refusal;
    return uninstallPluginOnce(s, installed.install_id, { retain_private_data: false }, earlier);
  });
}

export async function uninstallPluginOnce(s: RuntimeState, installId: string, options: UninstallOptions, restore?: PluginInstanceRecord): Promise<PluginLifecycleReceipt> {
  const current = requireInstall(s.repository, installId), refusal = restore ? undefined : uninstallRefusal(current, options);
  if (refusal) throw refusal;
  options.assertCurrent?.();
  const host = !restore && options.cleanup !== undefined; // see `UninstallOptions`
  const pending = !restore && current.state === "uninstalled" && current.last_error_code === UNINSTALL_PENDING;
  const replayed = current.state === "uninstalled" && !pending && (!restore || restore.installation_generation === current.installation_generation);
  if (replayed && host && !pendingOwnerFiles(current)) return runtimeReceipt(s, "uninstall", current, true);
  if (current.state === "running" && hasLiveInstance(s, installId)) {
    const activation = s.contexts.get(installId);
    revokeRuntimeContext(s, installId);
    try { if (activation) await outsidePluginAction(() => s.executor.stop(activation.definition, activation.context)); }
    catch (error) {
      revokeRuntimeContext(s, installId);
      saveCrashed(s, current, error);
      throw pluginErrors.executor_failed("Plugin stop failed during uninstall after permissions were revoked", { key: "workbench.plugin-runtime.error.uninstall-stop-failed" });
    }
  }
  revokeRuntimeContext(s, installId);
  const at = runtimeNow(s);
  // An install taken back hands the folder's ownership back with the row it replaced: the same installation may have written to it.
  const restored = restore && current.holds_owner_files === true ? { ...cloneRecord(restore), holds_owner_files: true } : restore && cloneRecord(restore);
  const updated = replayed || pending ? current : restored ? restored : {
    ...withoutPrevious(withoutTrial(withoutPendingConsents(current))), state: "uninstalled" as const,
    retain_private_data: options.retain_private_data ?? current.retain_private_data,
    last_error_code: host ? UNINSTALL_PENDING : null, updated_at: at, uninstalled_at: at,
  };
  if (!replayed && !pending) s.repository.saveFrom(current, updated);
  try {
    await s.executor.uninstalled?.(updated, installationCleanup(updated));
    if (!restore) { options.assertCurrent?.(); await options.cleanup?.(updated); }
  } finally {
    forgetUninstalledDefinitions(s.definitions, current);
  }
  // The folder is gone with the data the uninstall did not keep: the installation is no longer its owner (S-64).
  const released = !updated.retain_private_data && updated.holds_owner_files === true ? withoutOwnerFiles(updated) : updated;
  if (!host) {
    if (released !== updated) s.repository.saveFrom(updated, released);
    return runtimeReceipt(s, "uninstall", released, replayed);
  }
  const done = { ...released, last_error_code: null, updated_at: runtimeNow(s) };
  s.repository.saveFrom(updated, done);
  return runtimeReceipt(s, "uninstall", done, false);
}
