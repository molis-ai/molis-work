import { ACTION_ERROR_CODE } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import { type PluginArtifactReadView, type PluginConsentRecord, type PluginInstalledView, type PluginJobView, type PluginPendingDefaultSource, type PluginPermissionView } from '@molis-ai/molis-work-contracts/platform/plugin-trust';
import { systemOutputSource } from '@molis-ai/molis-work-contracts/platform/project-materials';
import { consentSubject, type PluginConsentLedger } from '@molis-ai/molis-work-plugin-runtime';
import { hasPackage, isPendingUninstall } from './installed-release.js';
import type { PluginTextReader } from '@molis-ai/molis-work-ui-host';
import { isPreinstalledRecord } from './preinstalled-packages.js';
import { pluginTextOwner, resolveManifestText, type ManifestTextResolver } from '@molis-ai/molis-work-plugin-sdk/ui';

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

/**
 * The platform defaults a preinstalled plugin declares and the person has not agreed to now: only for an installation running the release's
 * own package (the person's agreement through the settings door takes only that package's own declaration), each named by its complete
 * current subject.
 */
export function pendingDefaultSources(record: PluginInstanceRecord, manifest: PluginManifest | undefined, consents: readonly PluginConsentRecord[]): PluginPendingDefaultSource[] {
  if (!manifest || !isPreinstalledRecord(record)) return [];
  return (manifest.ports?.inputs ?? []).flatMap(input => {
    const source = input.default_source, system = source ? systemOutputSource(source.plugin_id) : undefined;
    if (!source || !system) return [];
    const subject = consentSubject.defaultWiring(input.port, source);
    const agreed = consents.some(row => row.kind === 'default_wiring' && row.subject === subject && row.revoked_at === null);
    return agreed ? [] : [{ port: input.port, source_plugin_id: system.plugin_id, source_name: system.name, source_port: source.port }];
  });
}

/** The plugin detail page's rows (ac-trust T7): where the install runs, what it asked for and runs, and the agreements the person gave it. */
export function installedPluginViews(entries: readonly InstalledPluginEntry[], ledger: PluginConsentLedger, resolveFor?: (entry: InstalledPluginEntry) => ManifestTextResolver | undefined): PluginInstalledView[] {
  return entries.map((entry) => {
    const { record, manifest, recoveryCode } = entry;
    const consents = ledger.consents(record.plugin_id);
    const resolve = resolveFor?.(entry);
    const services = manifest?.connection_services;
    const service = services?.find(item => item.mark) ?? services?.[0];
    const mark_uri = service?.mark && entry.iconDataUris?.[service.mark.svg_path];
    return {
      install_id: record.install_id, plugin_id: record.plugin_id,
      name: manifest ? resolveManifestText(pluginTextOwner(manifest), manifest.name, manifest.name_text, resolve) : record.plugin_id, state: record.state,
      manifest_available: manifest !== undefined, has_views: !!manifest?.ui.views?.length,
      ...(mark_uri ? { mark_uri } : service ? { service_id: service.service_id, ui_kind: service.ui_kind } : {}),
      permissions: manifest ? permissionViews(manifest, resolve) : [], artifact_reads: manifest ? artifactReadViews(manifest) : [], jobs: manifest ? jobViews(manifest) : [],
      consents, pending_defaults: pendingDefaultSources(record, manifest, consents), recovery_error: recoveryCode ? (recoveryCode === "plugin.package_invalid" && record.last_error_code && ACTION_ERROR_CODE.test(record.last_error_code) ? record.last_error_code : recoveryCode) : null,
      ...uninstallFields(record),
    };
  });
}
