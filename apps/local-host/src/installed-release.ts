/**
 * What the Host runs an installed package from: the package as it was kept (`plugin-package-store.ts`), read back with the checks it was
 * installed with. A code package runs in the ExtensionHost; a content package is declared and never started.
 */
import type { PluginAgentBody, PluginInstanceRecord, PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { AgentPromptText } from '@molis-ai/molis-work-contracts/platform/plugin-agent';
import { UNINSTALL_PENDING, type PluginLocaleReader } from '@molis-ai/molis-work-plugin-runtime';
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

}

/** One key the person typed for a package: the reference the package names, the request header it goes in, and its value. */
/** What the person chose in the confirmation besides agreeing (`PluginInstallService.confirm`). */
export type PackageInstallChoices = Pick<InstalledPackageControl, 'expectedKeptGeneration' | 'afterInstall'>;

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
    /** A code package's Agent prompt bodies (`prompts/`), read with its Manifest before the install. */
    readonly agentPrompts?: readonly AgentPromptText[];
    readonly blueprint?: ContentPackage['blueprint'];
    readonly localePacks?: PluginLocaleReader | null;
  };
}

type InstalledEdition = Pick<PluginInstanceRecord, 'install_id' | 'installation_generation' | 'version' | 'manifest_digest'>;

/** A package with unfinished Host cleanup or an executor that still owns folders marked for deletion. */
export const isPendingUninstall = (record: PluginInstanceRecord): boolean =>
  record.execution === 'sandbox' && record.state === 'uninstalled'
    && (record.last_error_code === UNINSTALL_PENDING || (!record.retain_private_data && record.holds_owner_files === true));

export function sameInstalledRelease(expected: InstalledEdition, actual: InstalledEdition | null | undefined): boolean {
  return actual?.install_id === expected.install_id && actual.installation_generation === expected.installation_generation
    && actual.version === expected.version && actual.manifest_digest === expected.manifest_digest;
}
