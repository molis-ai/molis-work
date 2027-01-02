import { ACTION_ERROR_CODE, ActionError, type ActionUserAction, isSharedRefusalTextKey, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { isNonEmptyString, isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import type { PluginInstallationClient, PluginInstanceRecord, PluginManifest, PluginRuntimeRepository, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginArtifactReadView, PluginConsentRecord, PluginInstalledView, PluginJobView, PluginPendingDefaultSource, PluginPermissionView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { systemOutputSource } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { assertCapturedPluginActionCurrent, consentSubject, currentPluginInvocation, isFrozenRegisteredManifest, type PluginConsentLedger, pluginManifestDigest, type PluginRuntimeDatabase, readInstalledManifest, refusingActivation } from "@molis-ai/molis-work-plugin-runtime";
import { type ManifestTextResolver, pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { HOST_OWNED_IDS } from "./host-plugin-ids.js";
import { hasPackage, type InstalledRelease, isPendingUninstall, sameInstalledRelease } from "./installed-release.js";
import { routedMaterialLinks } from "./material-entry.js";
import { PLUGINS_READ_PERMISSION } from "./plugin-callers.js";
import { installDatabaseOf, pluginInstallRecords } from "./plugin-install-records.js";
import { isWithdrawnRecord, preinstalledEntryOf } from "./preinstalled-packages.js";
import { readWorkbenchText, resolveActionErrorText } from "@molis-ai/molis-work-host-base";

const UNREADABLE = "plugin.package_invalid";
type RecoveryFailure = Pick<ActionError, "code" | "text_key" | "text_args">;

/** A retained failure no longer has the plugin activation that could vouch for its private words. */
export function storedPluginFailureText(error: unknown): Pick<ActionError, "text_key" | "text_args"> {
  if (!(error instanceof ActionError) || !error.text_key || (refusingActivation(error) && !isSharedRefusalTextKey(error.text_key))) return {};
  return { text_key: error.text_key, text_args: error.text_args };
}

/** Remember a failed installation by code. A page may open in another language long after startup. */
export class RecoveryErrors {
  private readonly failures = new Map<string, RecoveryFailure>();

  set(pluginId: string, reason: unknown): void {
    const code = errorCode(reason);
    this.failures.set(pluginId, {
      code: typeof code === "string" && ACTION_ERROR_CODE.test(code) ? code : UNREADABLE,
      ...storedPluginFailureText(reason),
    });
  }

  has(pluginId: string): boolean { return this.failures.has(pluginId); }
  delete(pluginId: string): void { this.failures.delete(pluginId); }
  code(pluginId: string): string | undefined { return this.failures.get(pluginId)?.code; }

  get(pluginId: string): string | undefined {
    const failure = this.failures.get(pluginId);
    if (!failure) return undefined;
    return resolveActionErrorText(failure) ?? readWorkbenchText(isPackageReadFailure(failure.code)
      ? "workbench.installed.error.unreadable" : "workbench.installed.error.restore-failed");
  }
}

export const isPackageReadFailure = (code?: string) => code === UNREADABLE || code === "plugin.package_missing";

/** The query a framed stage document is asked for with; without it the page is a direct visit and opens the workbench. */
export const FRAME_PARAM = "frame", FRAME_VALUE = "workbench";
const FRAME_QUERY = FRAME_PARAM + "=" + FRAME_VALUE;

type Release = Omit<SurfaceInstallationRef, "scope">;

/** The installation the page was drawn for: its UUID-based install id and generation (decision 70: a package's digest is content, not identity). */
export function installedPageRelease({ install_id, installation_generation, manifest_digest }: Release): Readonly<Release> {
  return Object.freeze({ install_id, installation_generation, manifest_digest });
}

export { sameInstalledRelease };
export const installationChangedError = () => new ActionError("actions.provider_changed", "Plugin installation changed", { text_key: "workbench.installed.error.changed" });

export const installedStageIdentity = (scope: SurfaceInstallationRef["scope"], record: Release): SurfaceInstallationRef =>
  ({ scope, ...installedPageRelease(record) });

const STAGE_INSTALLATION = "installation";
export function installedStagePath(prefix: string, pluginId: string, installation: SurfaceInstallationRef, view?: { slot: "side" | "home"; view_id: string }): string {
  return prefix + "/plugins/" + encodeURIComponent(pluginId) + "?" + FRAME_QUERY + "&" + STAGE_INSTALLATION + "=" + encodeURIComponent(JSON.stringify(installation))
    + (view === undefined ? "" : "&" + view.slot + "=" + encodeURIComponent(view.view_id));
}

export function requestedStageInstallation(url: URL): SurfaceInstallationRef | undefined {
  const values = url.searchParams.getAll(STAGE_INSTALLATION);
  if (!values.length) return undefined;
  const invalid = () => new ActionError("actions.input_invalid", "Invalid stage installation reference", { text_key: "common.error.invalid" });
  if (values.length !== 1 || values[0]!.length > 1200 || url.searchParams.get(FRAME_PARAM) !== FRAME_VALUE) throw invalid();
  let value: unknown;
  try { value = JSON.parse(values[0]!); } catch { throw invalid(); }
  if (!isRecord(value) || Object.keys(value).some(key => !["scope", "install_id", "installation_generation", "manifest_digest"].includes(key))) throw invalid();
  const { scope, install_id, installation_generation, manifest_digest } = value;
  if ((scope !== "project" && scope !== "home") || !isNonEmptyString(install_id, 200) || !isNonEmptyString(installation_generation, 200)
    || !isNonEmptyString(manifest_digest, 200)) throw invalid();
  return { scope, install_id, installation_generation, manifest_digest };
}

export function assertStageInstallation(scope: SurfaceInstallationRef["scope"], record: PluginInstanceRecord | null | undefined,
  expected?: SurfaceInstallationRef): asserts record is PluginInstanceRecord {
  if (!record || record.state !== "running" || (expected && (expected.scope !== scope || !sameInstalledRelease(expected, record)))) {
    throw new ActionError("actions.provider_changed", "Original plugin installation changed", { text_key: "workbench.installed.error.reopen" });
  }
}

const frozenDigests = new WeakMap<PluginManifest, string>();
/** S-75: a row running a package on an id the Host owns, or on a UUID the release preinstalls whose listed package it is not, declares nothing. */
const ownedIdTaken = (record: Pick<PluginInstanceRecord, "plugin_id" | "manifest_digest"> & { readonly package_digest: string }): boolean =>
  HOST_OWNED_IDS.ids.has(record.plugin_id) || HOST_OWNED_IDS.preinstalled.has(record.plugin_id)
    && !HOST_OWNED_IDS.preinstalled.matches(record.plugin_id, record.package_digest, record.manifest_digest);

/** S-75: whether a row runs a package on an id the Host owns, or on a UUID the release preinstalls whose listed package it is not. */
export const takesOwnedId = (record: Pick<PluginInstanceRecord, "plugin_id" | "manifest_digest" | "package_digest">): boolean =>
  hasPackage(record) && ownedIdTaken(record);

export function installedManifestMatches(record: Pick<PluginInstanceRecord, "plugin_id" | "manifest_digest"> & Partial<Pick<PluginInstanceRecord, "install_id" | "package_digest">>, manifest: PluginManifest | undefined): manifest is PluginManifest {
  if (!manifest || record.plugin_id !== manifest.plugin_uuid || record.install_id !== undefined && record.install_id !== record.plugin_id
    || hasPackage(record) && ownedIdTaken(record)) return false;
  const frozen = isFrozenRegisteredManifest(manifest);
  const digest = frozen && frozenDigests.get(manifest) || pluginManifestDigest(manifest);
  if (frozen) frozenDigests.set(manifest, digest);
  return record.manifest_digest === digest;
}

/** C-10/C-11: the manifest and activation must both belong to the specified installation. */
export function activationMatchesInstallation(record: Pick<PluginInstanceRecord, "plugin_id" | "install_id" | "installation_generation" | "manifest_digest">,
  source: { readonly manifest: PluginManifest; readonly activation: PluginStartContext }): boolean {
  return record.install_id === record.plugin_id && source.activation.plugin_id === record.plugin_id && source.activation.install_id === record.install_id
    && source.activation.installation_generation === record.installation_generation && installedManifestMatches(record, source.manifest);
}

export function runningInstallationMatches(record: PluginInstanceRecord,
  source: { readonly manifest: PluginManifest; readonly activation: PluginStartContext }): boolean {
  return record.state === "running" && activationMatchesInstallation(record, source);
}

/** The renderer must have the artifact of this exact installed release, even when its version string did not change. */
export function installedStageReleaseMatches(record: PluginInstanceRecord, release: InstalledRelease | undefined,
  activeManifest?: PluginManifest): release is InstalledRelease {
  return !!release && release.pluginId === record.plugin_id && release.digest === record.package_digest
    && installedManifestMatches(record, release.packaged.manifest ?? activeManifest);
}

// What a page's own entry door issued for one request (`web-entry-actions.ts`, B9); the Host's settings doors are `webEntryDoor`s too
// (`settings-entry-doors.ts`), each keeping its own issued credentials. Their text is audit evidence, never the credential.
const webEntries = new WeakSet<ActionUserAction>();
// What a door's `enter` issued: it keeps its identity through the Host's queue snapshots, and is no protected page action.
const kept = new WeakSet<ActionUserAction>();

/** Only `webEntryDoor` calls these: the issued object keeps its identity through the Host's queue while its request lasts. */
export function issueWebEntryAction(action: ActionUserAction): void { webEntries.add(action); }
export function revokeWebEntryAction(action: ActionUserAction): void { webEntries.delete(action); }
export function keepHostUserAction(action: ActionUserAction): void { kept.add(action); }
export function releaseHostUserAction(action: ActionUserAction): void { kept.delete(action); }
export function hasProtectedWebAction(action: ActionUserAction | undefined): action is ActionUserAction & { readonly source: "web" } {
  return Boolean(action && action.source === "web" && webEntries.has(action));
}

/** A review entry's own request-local immutable action: the one a decision is made under, or the management entry's read. */
export async function withProtectedHostAction<T>(action: ActionUserAction, invoke: () => Promise<T>): Promise<T> {
  if (webEntries.has(action)) return invoke();
  webEntries.add(action);
  try { return await invoke(); } finally { webEntries.delete(action); }
}

/** Snapshot ordinary audit locators as before; an issued, immutable credential keeps its identity through the Host's queue. */
export function snapshotHostUserAction(action: ActionUserAction): ActionUserAction {
  return webEntries.has(action) || kept.has(action) || routedMaterialLinks.has(action) ? action : { ...action };
}

/** What the Runtime's repository can answer for the scope it is in. */
export type InstallationDirectoryClient = Pick<PluginInstallationClient, "list" | "get">;
type ManifestReader = (pluginId: string) => PluginManifest | undefined;
const readers = new WeakMap<object, Set<ManifestReader>>();

/** Platforms sharing one project library contribute names; the Runtime repository remains the installation owner. */
export function openPluginInstallationDirectory(db: PluginRuntimeDatabase, records: PluginRuntimeRepository, manifest: ManifestReader) {
  const sources = readers.get(db) ?? new Set<ManifestReader>(); readers.set(db, sources); sources.add(manifest);
  let active = true;
  const view = (record: PluginInstanceRecord) => {
    const declared = declaredManifest(db, record);
    return { install_id: record.install_id, installation_generation: record.installation_generation, plugin_id: record.plugin_id,
      publisher_id: record.publisher_id, name: declared?.name ?? record.plugin_id, state: record.state };
  };
  const current = () => { if (!active) throw new ActionError("actions.forbidden", "Plugin installation directory is closed", { text_key: "common.error.forbidden" }); };
  const client: InstallationDirectoryClient = Object.freeze({
    list: () => { current(); return records.list().filter(record => record.state !== "uninstalled").map(view); },
    get: (installId: string) => { current(); const record = records.get(installId); return record ? view(record) : null; },
  });
  return { client, dispose() { active = false; sources.delete(manifest); if (!sources.size) readers.delete(db); } };
}

/**
 * The Manifest an installation was installed with: the release's list's for a row running a listed package (its UUID, package digest and
 * Manifest digest are the list's, so the stored copy is the same Manifest), else a running platform's, else its stored installation manifest.
 */
function declaredManifest(given: PluginRuntimeDatabase, record: PluginInstanceRecord): PluginManifest | undefined {
  const listed = preinstalledEntryOf(record)?.manifest;
  if (installedManifestMatches(record, listed)) return listed;
  // A partition keeps no installation of its own: its installations, and their manifests, are in the Home install table (batch 109).
  const db = installDatabaseOf(given) ?? given;
  for (const read of readers.get(db) ?? []) { const candidate = read(record.plugin_id); if (installedManifestMatches(record, candidate)) return candidate; }
  const stored = readInstalledManifest(db, record) ?? undefined;
  return installedManifestMatches(record, stored) ? stored : undefined;
}

/** Every installation of a project that has not been uninstalled, each with the Manifest it was installed with (undefined when that cannot be read). */
export function installedPluginEntries(db: PluginRuntimeDatabase, keptFor?: string): Array<{ record: PluginInstanceRecord; manifest: PluginManifest | undefined }> {
  return pluginInstallRecords(db).list().flatMap(record => record.state !== "uninstalled"
    ? [{ record, manifest: declaredManifest(db, record) }]
    : record.plugin_id === keptFor && record.retain_private_data ? [{ record, manifest: undefined }] : []);
}

/** A project's installation and its Manifest, for a check that needs what it declares; `null` when it is not installed there. */
export function installedPluginManifest(db: PluginRuntimeDatabase, install_id: string): { record: PluginInstanceRecord; manifest: PluginManifest } | null {
  const record = pluginInstallRecords(db).get(install_id);
  const manifest = record && record.state !== "uninstalled" ? declaredManifest(db, record) : undefined;
  return record && manifest ? { record, manifest } : null;
}

/** Read only the installation in the scope of this request. */
export async function installedPluginManifestFor<Reference>(install_id: string, plugin_id: string,
  home: { installation(id: string): PluginInstanceRecord | null; manifestOf(id: string): PluginManifest | undefined } | undefined,
  inProject: (reference: Reference) => Promise<{ record: PluginInstanceRecord; manifest: PluginManifest } | null>, reference: Reference | null | undefined) {
  if (reference === null) return null;
  let record: PluginInstanceRecord | null | undefined, manifest: PluginManifest | undefined;
  if (reference === undefined) {
    record = home?.installation(install_id);
    if (record?.plugin_id === plugin_id) manifest = home?.manifestOf(plugin_id);
  } else {
    const installed = await inProject(reference);
    record = installed?.record;
    manifest = installed?.manifest;
  }
  return record?.install_id === install_id && record.plugin_id === plugin_id && record.state !== "uninstalled"
    && installedManifestMatches(record, manifest) ? manifest : null;
}

export function pluginInstallationsFor(context: PluginStartContext, projectId: string | null,
  source: InstallationDirectoryClient | undefined, assertActive: () => void): PluginInstallationClient | undefined {
  if (!source) return undefined;
  const check = () => {
    assertActive(); context.requireGrant(PLUGINS_READ_PERMISSION);
    const scope = currentPluginInvocation();
    assertCapturedPluginActionCurrent(scope, context);
    // A Home instance's call carries the project it was made from: only a project instance is held to its own.
    if (projectId !== null && scope && scope.caller.project_id !== projectId) throw new ActionError("actions.forbidden", "Installation query belongs to another project", { text_key: "common.error.forbidden" });
  };
  return Object.freeze({
    list: () => { check(); return source.list(); },
    get: (id: string) => { check(); return source.get(id); },
  });
}

/** One installation of a project or of the Home, the Manifest it was installed with (undefined when that cannot be read), and why it is not running when its plugin host knows. */
export interface InstalledPluginEntry { record: PluginInstanceRecord; manifest: PluginManifest | undefined;
  /** Why it is not running, as a code of ours (`RecoveryErrors.code`); none while it runs or when its plugin host does not know. */
  recoveryCode?: string;
  localePacks?: PluginTextReader | null;
  iconDataUris?: Readonly<Record<string, string>>;
}

/**
 * The uninstall target of a row that runs a package, preinstalled or installed by the person (129-6 ⑤a), and the first data choice of an
 * uninstall whose clean-up has not finished (BL-915).
 */
function uninstallFields(record: PluginInstanceRecord): Pick<PluginInstalledView, 'uninstall_target' | 'pending_keep_data'> {
  if (!hasPackage(record)) return {};
  const uninstall_target = { install_id: record.install_id, installation_generation: record.installation_generation, manifest_digest: record.manifest_digest };
  return { uninstall_target, ...isPendingUninstall(record) ? { pending_keep_data: record.retain_private_data } : {} };
}

/**
 * What a Manifest asks for, each with the plugin's reason (the screen names the permission in its own words). Install means grant (user
 * decision 2026-11-28): an installation holds every one of them while it is enabled, so there is no per-permission state to show.
 */
export const permissionViews = (manifest: PluginManifest, resolve?: ManifestTextResolver): PluginPermissionView[] => {
  const owner = pluginTextOwner(manifest);
  return manifest.permissions.map(item => ({
    permission: item.permission,
    reason: resolveManifestText(owner, item.reason, item.reason_text, resolve),
  }));
};

/** No inferred types: the installed Manifest is the authorization and the install sheet's one source. */
export const artifactReadViews = (manifest: PluginManifest): PluginArtifactReadView[] => [
  ...manifest.artifacts.consumes.map(type => ({ kind: "artifact" as const, ...type })),
  ...(manifest.process_items?.consumes ?? []).map(type => ({ kind: "process_item" as const, ...type })),
];

/** The background jobs a Manifest declares. */
export const jobViews = (manifest: PluginManifest): PluginJobView[] =>
  (manifest.background?.jobs ?? []).map(job => ({ job_id: job.job_id, reason: job.reason, permissions: [...job.permissions] }));

/** Only the installation's own current platform defaults can be offered for the person's agreement. */
export function pendingDefaultSources(record: PluginInstanceRecord, manifest: PluginManifest | undefined, consents: readonly PluginConsentRecord[]): PluginPendingDefaultSource[] {
  if (!hasPackage(record) || record.state === "uninstalled" || record.state === "quarantined"
    || isWithdrawnRecord(record) || !installedManifestMatches(record, manifest)) return [];
  return (manifest.ports?.inputs ?? []).flatMap(input => {
    const source = input.default_source, system = source ? systemOutputSource(source.plugin_id) : undefined;
    if (!source || !system) return [];
    const subject = consentSubject.defaultWiring(input.port, source);
    const agreed = consents.some(row => row.kind === 'default_wiring' && row.subject === subject && row.revoked_at === null);
    return agreed ? [] : [{ port: input.port, source_plugin_id: system.plugin_id, source_name: system.name, source_port: source.port }];
  });
}

/** The plugin detail page's rows (ac-trust T7): where the install runs, what it asked for and runs, and the agreements the person gave it. */
export function installedPluginViews(entries: readonly InstalledPluginEntry[], ledger: PluginConsentLedger, resolveFor?: (entry: InstalledPluginEntry) => ManifestTextResolver | undefined,
  holderOf?: (manifest: PluginManifest) => string | undefined): PluginInstalledView[] {
  return entries.map((entry) => {
    const { record, manifest, recoveryCode } = entry;
    const consents = ledger.consents(record.plugin_id);
    const resolve = resolveFor?.(entry);
    const services = manifest?.connection_services, local = manifest?.local_access?.files || manifest?.local_access?.network ? manifest.local_access : undefined;
    const service = services?.find(item => item.mark) ?? services?.[0];
    const mark_uri = service?.mark && entry.iconDataUris?.[service.mark.svg_path];
    const recovery_error = recoveryCode ? (recoveryCode === "plugin.package_invalid" && record.last_error_code && ACTION_ERROR_CODE.test(record.last_error_code) ? record.last_error_code : recoveryCode) : null;
    const holder = manifest && recovery_error === "plugin.integration_declaration_conflict" ? holderOf?.(manifest) : undefined;
    return {
      install_id: record.install_id, plugin_id: record.plugin_id,
      name: manifest ? resolveManifestText(pluginTextOwner(manifest), manifest.name, manifest.name_text, resolve) : record.plugin_id, state: record.state,
      manifest_available: manifest !== undefined, has_views: !!manifest?.ui.views?.length,
      ...(mark_uri ? { mark_uri } : service ? { service_id: service.service_id, ui_kind: service.ui_kind } : {}),
      ...(manifest && local ? { local_reason: resolveManifestText(pluginTextOwner(manifest), "", local.reason_text, resolve) } : {}),
      permissions: manifest ? permissionViews(manifest, resolve) : [], artifact_reads: manifest ? artifactReadViews(manifest) : [], jobs: manifest ? jobViews(manifest) : [],
      consents, pending_defaults: pendingDefaultSources(record, manifest, consents), recovery_error, ...(holder ? { recovery_holder: holder } : {}),
      ...uninstallFields(record), ...(record.trial ? { trial: { since: record.trial.since } } : {}),
    };
  });
}
