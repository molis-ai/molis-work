import { ACTION_ERROR_CODE } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import { platformPermissionMeaning, type PluginConsentRecord, type PluginInstalledView, type PluginJobView, type PluginPendingDefaultSource, type PluginPermissionView } from '@molis-ai/molis-work-contracts/platform/plugin-trust';
import { systemOutputSource } from '@molis-ai/molis-work-contracts/platform/project-materials';
import { consentSubject, UNINSTALL_PENDING, type PluginConsentLedger } from '@molis-ai/molis-work-plugin-runtime';
import { pluginTextOwner, resolveManifestText, type ManifestTextResolver } from '@molis-ai/molis-work-plugin-sdk/ui';

/** One installation of a project or of the Home, the Manifest it was installed with (undefined when that cannot be read), and why it is not running when its plugin host knows. */
export interface InstalledPluginEntry { record: PluginInstanceRecord; manifest: PluginManifest | undefined;
  /** Why it is not running, as a code of ours (`RecoveryErrors.code`); none while it runs or when its plugin host does not know. */
  recoveryCode?: string }

/** A sandbox row's uninstall target, and the first data choice of an uninstall whose clean-up has not finished (BL-915). */
function uninstallFields(record: PluginInstanceRecord): Pick<PluginInstalledView, 'uninstall_target' | 'pending_keep_data'> {
  if (record.execution !== 'sandbox') return {};
  const uninstall_target = { install_id: record.install_id, installation_generation: record.installation_generation, version: record.version, manifest_digest: record.manifest_digest };
  return { uninstall_target, ...record.state === 'uninstalled' && record.last_error_code === UNINSTALL_PENDING ? { pending_keep_data: record.retain_private_data } : {} };
}

/**
 * What a Manifest asks for, each with the plugin's reason and what the platform says the permission is. Install means grant (user
 * decision 2026-11-28): an installation holds every one of them while it is enabled, so there is no per-permission state to show.
 */
export const permissionViews = (manifest: PluginManifest, resolve?: ManifestTextResolver): PluginPermissionView[] => {
  const owner = pluginTextOwner(manifest);
  const views = manifest.permissions.map(item => ({
    permission: item.permission,
    reason: resolveManifestText(owner, item.reason, item.reason_text, resolve), meaning: platformPermissionMeaning(item.permission),
  }));
  const access = manifest.local_access;
  if (access) for (const kind of ["files", "network"] as const) {
    if (!access[kind]) continue;
    const permission = "local:" + kind;
    views.push({ permission, reason: resolveManifestText(owner, permission, access.reason_text, resolve), meaning: platformPermissionMeaning(permission) });
  }
  return views;
};

/** The background jobs a Manifest declares. */
export const jobViews = (manifest: PluginManifest): PluginJobView[] =>
  (manifest.background?.jobs ?? []).map(job => ({ job_id: job.job_id, reason: job.reason, permissions: [...job.permissions] }));

/**
 * The platform defaults a bundled plugin declares and the person has not agreed to now: only for code the Host runs itself (the person's
 * agreement through the settings door takes only a bundled plugin's own declaration), each named by its complete current subject.
 */
export function pendingDefaultSources(record: PluginInstanceRecord, manifest: PluginManifest | undefined, consents: readonly PluginConsentRecord[]): PluginPendingDefaultSource[] {
  if (!manifest || record.execution === 'sandbox') return [];
  return (manifest.ports?.inputs ?? []).flatMap(input => {
    const source = input.default_source, system = source ? systemOutputSource(source.plugin_id) : undefined;
    if (!source || !system) return [];
    const subject = consentSubject.defaultWiring(input.port, source, system.signature);
    const agreed = consents.some(row => row.kind === 'default_wiring' && row.subject === subject && row.revoked_at === null && row.publisher_signature === record.publisher_signature);
    return agreed ? [] : [{ port: input.port, source_plugin_id: system.plugin_id, source_name: system.name, source_port: source.port }];
  });
}

/** The plugin detail page's rows (ac-trust T7): where the install runs, what it asked for and runs, and the agreements the person gave it. */
export function installedPluginViews(entries: readonly InstalledPluginEntry[], ledger: PluginConsentLedger, resolveFor?: (entry: InstalledPluginEntry) => ManifestTextResolver | undefined): PluginInstalledView[] {
  return entries.map((entry) => {
    const { record, manifest, recoveryCode } = entry;
    const consents = ledger.consents(record.plugin_id);
    const resolve = resolveFor?.(entry);
    return {
      install_id: record.install_id, plugin_id: record.plugin_id,
      name: manifest ? resolveManifestText(pluginTextOwner(manifest), manifest.name, manifest.name_text, resolve) : record.plugin_id, version: record.version, state: record.state,
      // `trust` stays in the contract until W1-f deletes it; it says only where the code runs (batch 113 X-1a: no trust tiers).
      trust: record.execution === 'sandbox' ? 'pinned' : 'host', publisher_signature: record.publisher_signature, publisher_label: null,
      manifest_available: manifest !== undefined, permissions: manifest ? permissionViews(manifest, resolve) : [], jobs: manifest ? jobViews(manifest) : [],
      consents, pending_defaults: pendingDefaultSources(record, manifest, consents), recovery_error: recoveryCode ? (recoveryCode === "plugin.package_invalid" && record.last_error_code && ACTION_ERROR_CODE.test(record.last_error_code) ? record.last_error_code : recoveryCode) : null,
      ...uninstallFields(record),
    };
  });
}
