import { declaresOnly } from '@molis-ai/molis-work-contracts/platform/plugin';
/**
 * What the Host runs an installed package from: the package as it was kept (`plugin-package-store.ts`), read back with the checks it was
 * installed with. A code package runs in the ExtensionHost; a content package is declared and never started.
 */
import type { PluginAgentBody, PluginInstanceRecord, PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { AgentPromptText } from '@molis-ai/molis-work-contracts/platform/plugin-agent';
import type { SurfaceInstallationRef } from '@molis-ai/molis-work-contracts/services/surface-composition';
import { UNINSTALL_PENDING, type PluginLocaleReader } from '@molis-ai/molis-work-plugin-runtime';
import type { ContentPackage } from '@molis-ai/molis-work-plugin-sdk';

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
    /** A code package's files as kept (`PLUGIN_PACKAGE_FILES`): it runs in the ExtensionHost, its page from `client.mjs`. */
    readonly code?: { readonly entrySha256: string; readonly clientSha256?: string };
    readonly agentBodies?: readonly PluginAgentBody[];
    /** A code package's own `agent.skills` bodies (`skills/<id>/SKILL.md`), read with its Manifest before the install. */
    readonly agentSkillBodies?: readonly PluginAgentBody[];
    /** A code package's Agent prompt bodies (`prompts/`), read with its Manifest before the install. */
    readonly agentPrompts?: readonly AgentPromptText[];
    readonly blueprint?: ContentPackage['blueprint'];
    readonly localePacks?: PluginLocaleReader | null;
    /** Sanitized `data:image/svg+xml;charset=utf-8,...` URIs for packaged SVG icons (`C-05`), keyed by `svg_path`. */
    readonly iconDataUris?: Readonly<Record<string, string>>;
  };
}

type InstalledEdition = Pick<PluginInstanceRecord, 'install_id' | 'installation_generation' | 'manifest_digest'>;

/**
 * Whether an install record backs a package stored under `plugin-packages/<uuid>/<digest>/` (a non-empty `package_digest`).
 * Both shipped built-ins and installed packages run in the same confined ExtensionHost (`execution === 'sandbox'`); only
 * installations from a stored package carry a `package_digest` on disk.
 */
export const hasStoredPackage = (record: { readonly package_digest?: string } | null | undefined): record is { readonly package_digest: string } =>
  typeof record?.package_digest === 'string' && record.package_digest.length > 0;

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
  hasStoredPackage(record) && record.state === 'uninstalled'
    && (record.last_error_code === UNINSTALL_PENDING || (!record.retain_private_data && record.holds_owner_files === true));

export function sameInstalledRelease(expected: InstalledEdition, actual: InstalledEdition | null | undefined): boolean {
  return actual?.install_id === expected.install_id && actual.installation_generation === expected.installation_generation
    && actual.manifest_digest === expected.manifest_digest;
}
