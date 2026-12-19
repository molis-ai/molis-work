import { declaresOnly } from '@molis-ai/molis-work-contracts/platform/plugin';
/**
 * What the Host runs an installed package from: the package as it was kept (`plugin-package-store.ts`), read back with the checks it was
 * installed with. A code package runs in the ExtensionHost; a content package is declared and never started.
 */
import type { PluginAgentBody, PluginInstanceRecord, PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { SurfaceInstallationRef } from '@molis-ai/molis-work-contracts/services/surface-composition';
import { UNINSTALL_PENDING, type PluginLocaleReader } from '@molis-ai/molis-work-plugin-runtime';
import type { ContentPackage } from '@molis-ai/molis-work-plugin-sdk';
import { isPreinstalledRecord, preinstalledPackageOf } from './preinstalled-packages.js';

/** Trusted Host completion inside the existing install/upgrade compensation window. */
export interface InstalledPackageControl {
  assertCurrent?(): void;
  scopeOpen?(): boolean;
  refresh?(): Promise<void>;
  /** The owning service's synchronous commit, after every asynchronous preparation and authority check. */
  complete?(): void;

}


/** A kept package: it runs under the Manifest it declared, which is the one the package was read and checked with. */
export interface InstalledRelease {
  /** The plugin's UUID (`manifest.plugin_uuid`). */
  readonly pluginId: string;
  readonly digest: string;
  /** Where the package is kept. */
  readonly directory: string;
  /** When the package was kept. */
  readonly publishedAt: string;
  readonly packaged: {
    readonly manifest: PluginManifest;
    /** A code package's files as kept (`PLUGIN_PACKAGE_FILES`): it runs in the ExtensionHost, its page from `client.mjs`, styled by `client.css`. */
    readonly code?: { readonly entrySha256: string; readonly clientSha256?: string; readonly styleSha256?: string };
    readonly agentBodies?: readonly PluginAgentBody[];
    /** A code package's own `agent.skills` bodies (`skills/<id>/SKILL.md`), read with its Manifest before the install. */
    readonly agentSkillBodies?: readonly PluginAgentBody[];
    /** A code package's prompt bodies (`prompts/`), by prompt id, read with its Manifest before the install. */
    readonly promptBodies?: Readonly<Record<string, string>>;
    readonly blueprint?: ContentPackage['blueprint'];
    readonly localePacks?: PluginLocaleReader | null;
    /** Sanitized `data:image/svg+xml;charset=utf-8,...` URIs for packaged SVG icons (`C-05`), keyed by `svg_path`. */
    readonly iconDataUris?: Readonly<Record<string, string>>;
  };
}

type InstalledEdition = Pick<PluginInstanceRecord, 'install_id' | 'installation_generation' | 'manifest_digest'>;

/**
 * Whether an installation runs a package (a non-empty `package_digest`): a package the release preinstalls, or one a person installed and
 * the Home keeps. Every such installation is started the one way (`installedPackage`).
 */
export const hasPackage = (record: { readonly package_digest?: string } | null | undefined): record is { readonly package_digest: string } =>
  typeof record?.package_digest === 'string' && record.package_digest.length > 0;

/**
 * Whether an installation's package is kept in the Home (`plugin-packages/<uuid>/<digest>/`): it has a package that is not one the release
 * preinstalls (129-6 ②); a withdrawn one (its package no longer listed) answers yes. Only ④a's page paths still use it (the installed page,
 * its `client.mjs`, the project home's cards, settings pages and stage owners), until every page comes from its package; nothing else may.
 */
export function hasStoredPackage(record: Pick<PluginInstanceRecord, 'plugin_id' | 'package_digest' | 'manifest_digest'> | null | undefined): record is Pick<PluginInstanceRecord, 'plugin_id' | 'manifest_digest'> & { readonly package_digest: string } {
  return hasPackage(record) && !isPreinstalledRecord(record);
}

/**
 * Whether `plugins.package.export` can hand an installation's package out (capability-pack §4.9), the one rule its flag in the kit and the
 * Skill catalog follow (129-6 ⑤a): a content package the Home keeps as it was installed. A code package is not one, preinstalled or not, and a
 * package the release lists is the application's own files, which the export never reads (`PluginPackageStore.keptText` refuses it).
 */
export const exportablePackage = (record: Pick<PluginInstanceRecord, 'plugin_id' | 'package_digest'>, manifest: PluginManifest | undefined): boolean =>
  !!manifest && declaresOnly(manifest) && hasPackage(record) && !preinstalledPackageOf(record.plugin_id, record.package_digest);

/** R8, C-09: a withdrawn or quarantined installation cannot be reached through an old partition membership. */
export const isAvailableInstallState = ({ state }: Pick<PluginInstanceRecord, 'state'>): boolean =>
  state !== 'uninstalled' && state !== 'disabled' && state !== 'quarantined';

/**
 * A personal Skill pack (user decision 2026-11-28, 「个人技能保留，自动带进每个项目」): a content package — Skills only, no code — that declares the
 * Home scope. It is installed once in the Home's install table and the platform makes it a member of every partition, later projects included.
 */
export const isPersonalSkillPack = (manifest: Pick<PluginManifest, 'entrypoints' | 'runtime'> | undefined): boolean =>
  manifest?.runtime?.scope === 'home' && declaresOnly(manifest);

/**
 * Any personal-space package (`runtime.scope === 'home'`, user A5-1 / #74): both content Skill packs and external sandboxed code
 * packages installed into Personal Space become active across all projects while remaining switchable per partition.
 */
export const isPersonalScopePackage = (manifest: Pick<PluginManifest, 'runtime'> | undefined): boolean =>
  manifest?.runtime?.scope === 'home';

/** Repair input for a stored package whose kept files on disk are missing or damaged. */
export type InstalledPackageRepair = { plugin_id: string; expected_installation: SurfaceInstallationRef; bundle?: unknown };

/** A package with unfinished Host cleanup or an executor that still owns folders marked for deletion. */
export const isPendingUninstall = (record: PluginInstanceRecord): boolean =>
  hasPackage(record) && record.state === 'uninstalled'
    && (record.last_error_code === UNINSTALL_PENDING || (!record.retain_private_data && record.holds_owner_files === true));

export function sameInstalledRelease(expected: InstalledEdition, actual: InstalledEdition | null | undefined): boolean {
  return actual?.install_id === expected.install_id && actual.installation_generation === expected.installation_generation
    && actual.manifest_digest === expected.manifest_digest;
}
