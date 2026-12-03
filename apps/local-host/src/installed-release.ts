/**
 * What the Host runs an installed sandbox plugin from. The studio's release is one kind of it; a signed package read by `readSandboxPackage`
 * is the other (`packaged`). Nothing here names how either was made.
 */
import type { AgentRelease } from './installed-release-shape.js';
import type { PluginInstanceRecord, PluginManifest, SandboxAgentBody } from '@molis-ai/molis-work-contracts/platform/plugin';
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

export const releaseVersion = (version: number) => `${version}.0.0`;

/**
 * A packaged release runs under the Manifest it declared (checked against the sandbox form when the package was read).
 */
export type InstalledRelease = AgentRelease & {
  readonly packaged?: {
    readonly manifest: PluginManifest;
    readonly entrypointSha256?: string;
    /** A code package's files as kept (`PLUGIN_PACKAGE_FILES`): it runs in the ExtensionHost, its page from `client.mjs`. */
    readonly code?: { readonly entrySha256: string; readonly clientSha256?: string };
    readonly agentBodies?: readonly SandboxAgentBody[];
    readonly blueprint?: ContentPackage['blueprint'];
    readonly localePacks?: PluginLocaleReader | null;
  };
};

export function installedInstanceOperations(release: InstalledRelease, scope: 'project' | 'home') {
  const operations = release.design.contract.operations;
  return scope === 'project' ? operations : operations.filter(operation => !operation.project_instance);
}

/** The version the plugin's installation record carries. */
export const installedVersion = (release: InstalledRelease): string => release.packaged?.manifest.version ?? releaseVersion(release.version);

type InstalledEdition = Pick<PluginInstanceRecord, 'install_id' | 'installation_generation' | 'version' | 'manifest_digest'>;

export function sameInstalledRelease(expected: InstalledEdition, actual: InstalledEdition | null | undefined): boolean {
  return actual?.install_id === expected.install_id && actual.installation_generation === expected.installation_generation
    && actual.version === expected.version && actual.manifest_digest === expected.manifest_digest;
}
