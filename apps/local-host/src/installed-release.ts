import { declaresOnly, type PluginAgentBody, type PluginEarlierVersion, type PluginInstanceRecord, type PluginManifest, type PluginTrialSource } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginUnreadable } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { type PluginLocaleReader, UNINSTALL_PENDING } from "@molis-ai/molis-work-plugin-runtime";
import type { ContentPackage } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { UNREADABLE_PACKAGE } from "@molis-ai/molis-work-app-workbench";
import { projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import { preinstalledPackageOf } from "./preinstalled-packages.js";
import type { PluginDirectoryEntry, UnavailablePluginStage } from "./workbench-renderer.js";

/** Trusted Host completion inside the existing install/upgrade compensation window. */
export interface InstalledPackageControl {
  assertCurrent?(): void;
  scopeOpen?(): boolean;
  refresh?(): Promise<void>;
  /** The owning service's synchronous commit, after every asynchronous preparation and authority check. */
  complete?(): void;
  /** Whose work a new installation is a trial of. For a replacement, `null` ends the trial that stands; absent, it goes on (batch 114-2). */
  readonly trial?: PluginTrialSource | null;
  /** This puts back what a replacement took the place of: what that installation's record said of the version before it stands again as it was. */
  readonly undoes?: PluginEarlierVersion;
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
    /** A code package's prompt bodies (`prompts/`), by prompt id, read with its Manifest before the install. */
    readonly promptBodies?: Readonly<Record<string, string>>;
    readonly blueprint?: ContentPackage['blueprint'];
    readonly localePacks?: PluginLocaleReader | null;
    /** Sanitized `data:image/svg+xml;charset=utf-8,...` URIs for packaged SVG icons (`C-05`), keyed by `svg_path`. */
    readonly iconDataUris?: Readonly<Record<string, string>>;
  };
}

type InstalledEdition = Pick<PluginInstanceRecord, 'install_id' | 'installation_generation' | 'manifest_digest'>;

/** What an installation asks for is agreed to in each space by itself; what the application brings is agreed to by its membership there. */
export const agreedToHere = (record: PluginInstanceRecord): boolean => record.package_source !== "release" && hasPackage(record);

/**
 * Whether an installation runs a package (a non-empty `package_digest`): a package the release preinstalls, or one a person installed and
 * the Home keeps. Every such installation is started the one way (`installedPackage`).
 */
export const hasPackage = (record: { readonly package_digest?: string } | null | undefined): record is { readonly package_digest: string } =>
  typeof record?.package_digest === 'string' && record.package_digest.length > 0;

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

const recoveryWords = () => ({ name: uiText.text("workbench.immersive-shell.plugin"), ui: { views: [{ view_id: "recovery", slot: "stage" as const, title: uiText.text("workbench.immersive-shell.plugin") }] } });

/** Whose a package that cannot be read is to bring back, the same for the plugin's own page and its row in the settings. */
export const unreadableOf = ({ package_source }: Pick<PluginInstanceRecord, "package_source">, inStudio: boolean): PluginUnreadable => package_source === "release" ? "application" : inStudio ? "studio" : "package";

/** A damaged install keeps its surface key. If its Manifest cannot be verified, only the Host's recovery card is placed there. */
export function installedRepairStage({ record, manifest: readable, kept }: { record: PluginInstanceRecord; manifest?: PluginManifest; /** What the Studio's own copy of the package declares. */ kept?: PluginManifest },
  scope: SurfaceInstallationRef["scope"], prefix: string): { directory: PluginDirectoryEntry; unavailable: UnavailablePluginStage } | undefined {
  const manifest = readable ?? kept;
  if (manifest && !manifest.ui.views?.some(view => view.slot === "stage")) return;
  const pluginId = record.plugin_id;
  if (record.package_source === "release") {
    const words = manifest ? projectDirectoryWords(manifest) : recoveryWords();
    return {
      directory: { plugin_id: pluginId, ...(scope === "home" ? { home: true } : {}), ...words },
      unavailable: { scope, surface: pluginId, label: words.name, reason: uiText.text(UNREADABLE_PACKAGE[unreadableOf(record, false)]),
        plugin_id: pluginId, code: "plugin.package_invalid", restart: null },
    };
  }
  const { install_id, installation_generation, manifest_digest } = record;
  const words = manifest ? projectDirectoryWords(manifest) : recoveryWords();
  return {
    directory: { plugin_id: pluginId, ...(scope === "home" ? { home: true } : {}), ...words },
    unavailable: {
      scope, surface: pluginId, label: words.name, reason: uiText.text(UNREADABLE_PACKAGE[unreadableOf(record, !readable && kept !== undefined)]),
      packageRepair: { plugin_id: pluginId, target: { install_id, installation_generation, manifest_digest },
        needsFile: !manifest, uninstallHref: prefix + "/settings/plugins?installation=" + encodeURIComponent(install_id) },
    },
  };
}

/**
 * A member whose package the release no longer ships (129-6 ②, `plugin.package_withdrawn`) keeps its surface key too: the project page says it
 * is unavailable and why, with the same card as any plugin that cannot open, and no way to start it (its data stays until the person
 * uninstalls it in the settings). Named as a damaged one is: by the Manifest its row keeps when that can be read, else 「插件」.
 */
export function installedWithdrawnStage(record: PluginInstanceRecord, manifest: PluginManifest | undefined, scope: SurfaceInstallationRef["scope"],
  reason: string): { directory: PluginDirectoryEntry; unavailable: UnavailablePluginStage } | undefined {
  if (manifest && !manifest.ui.views?.some(view => view.slot === "stage")) return;
  const pluginId = record.plugin_id, words = manifest ? projectDirectoryWords(manifest) : recoveryWords();
  return {
    directory: { plugin_id: pluginId, ...(scope === "home" ? { home: true } : {}), ...words },
    unavailable: { scope, surface: pluginId, label: words.name, reason, plugin_id: pluginId, code: "plugin.package_withdrawn", restart: null },
  };
}
