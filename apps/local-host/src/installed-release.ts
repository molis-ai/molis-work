/**
 * What the Host runs an installed package from: the package as it was kept (`plugin-package-store.ts`), read back with the checks it was
 * installed with. A code package runs in the ExtensionHost; a content package is declared and never started.
 */
import type { PluginAgentBody, PluginEffects, PluginInstanceRecord, PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { PluginLocaleReader } from '@molis-ai/molis-work-plugin-runtime';
import type { ContentPackage } from '@molis-ai/molis-work-plugin-sdk';

/** Trusted Host completion inside the existing install/upgrade compensation window. */
export interface InstalledPackageControl {
  /** The retained installation whose data the person explicitly agreed to discard in this preview. */
  expectedKeptGeneration?: string;
  /** The confirmation runs irreversible cleanup once both installations have committed. */
  afterInstall?(cleanup: () => Promise<void>): void;
  assertCurrent?(): void;
  scopeOpen?(): boolean;
  refresh?(): Promise<void>;
  /** The owning service's synchronous commit, after every asynchronous preparation and authority check. */
  complete?(): void;
  /** The keys the person typed in the confirmation, each for a reference the release declares; the lifecycle seals them. */
  secrets?: readonly PackageInstallSecret[];
  /**
   * The Skill pack's package kept at this version is another one (user decision 2026-11-28: only the latest stays): the installed pack is
   * replaced, never kept or enabled elsewhere as the same version, and this writes the new package over the kept one once the installed
   * pack has come off (or before the install when none is installed).
   */
  replaceSkillPack?: () => void;
}

/** One key the person typed for a package: the reference the package names, the request header it goes in, and its value. */
export interface PackageInstallSecret { readonly name: string; readonly header: string; readonly value: string }

/** What the person chose in the confirmation besides agreeing (`PluginInstallService.confirm`). */
export type PackageInstallChoices = Pick<InstalledPackageControl, 'secrets' | 'expectedKeptGeneration' | 'afterInstall' | 'replaceSkillPack'>;

export const HOME_INSTALL_SCOPE = '~home';

/** A kept package: it runs under the Manifest it declared, which is the one the package was read and checked with. */
export interface InstalledRelease {
  /** The plugin's UUID (`manifest.plugin_uuid`). */
  readonly pluginId: string;
  /** Where the package is kept. */
  readonly directory: string;
  /** When the package was kept. */
  readonly publishedAt: string;
  /** What the package adds to its Manifest: nothing (`{}`), as `readKeptPackage` reads every package; what the person approved is stored as this. */
  readonly permissions: PluginEffects;
  readonly packaged: {
    readonly manifest: PluginManifest;
    /** A code package's files as kept (`PLUGIN_PACKAGE_FILES`): it runs in the ExtensionHost, its page from `client.mjs`. */
    readonly code?: { readonly entrySha256: string; readonly clientSha256?: string };
    readonly agentBodies?: readonly PluginAgentBody[];
    readonly blueprint?: ContentPackage['blueprint'];
    readonly localePacks?: PluginLocaleReader | null;
  };
}

/** The version the plugin's installation record carries. */
export const installedVersion = (release: InstalledRelease): string => release.packaged.manifest.version;

type InstalledEdition = Pick<PluginInstanceRecord, 'install_id' | 'installation_generation' | 'version' | 'manifest_digest'>;

export function sameInstalledRelease(expected: InstalledEdition, actual: InstalledEdition | null | undefined): boolean {
  return actual?.install_id === expected.install_id && actual.installation_generation === expected.installation_generation
    && actual.version === expected.version && actual.manifest_digest === expected.manifest_digest;
}
