/**
 * The plugins this release preinstalls (129-6): standard code packages (`PLUGIN_PACKAGE_FILES`), the format a person installs, which the
 * build (`scripts/build-builtin-plugins.mjs`) writes under `dist/preinstalled-plugins/` in the Home store's own layout
 * (`<plugin_uuid>/<package_digest>/`, `PackageFolder`). `preinstalled.json` lists each package with its Manifest, so what the release
 * ships is known without opening a package. A package is read and checked when it is first used, and one that fails its checks fails
 * alone.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pluginErrors, type PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import { pluginManifestDigest } from '@molis-ai/molis-work-plugin-runtime';
import { PREINSTALLED_PLUGINS_DIRECTORY } from './extension-host/launch.js';
import type { InstalledRelease } from './installed-release.js';
import { PackageFolder } from './plugin-package-store.js';
import type { KeptPackage } from './plugin-package.js';

/** The list of a release's preinstalled packages, beside them in their folder. */
export const PREINSTALLED_LIST_FILE = 'preinstalled.json';

/** One package the release preinstalls, as its list names it. */
export interface PreinstalledEntry {
  readonly plugin_uuid: string;
  readonly package_digest: string;
  /** The package's Manifest, the same as its `manifest.json`: reading it here opens no package. */
  readonly manifest: PluginManifest;
  /** The build's check of the Manifest's action schemas (`checkCatalogActionSchemas`), so a Host does not compile them again. */
  readonly checked_schemas: string;
}

/** What the Host keeps of a listed package: the list's own check of its schemas is used once, when the Manifest is frozen. */
export type PreinstalledDeclaration = Pick<PreinstalledEntry, 'plugin_uuid' | 'package_digest' | 'manifest'>;

/** The release's list, read once. A build always writes it; a missing list is a broken build, not an empty release. */
export function readPreinstalledList(directory = PREINSTALLED_PLUGINS_DIRECTORY): readonly PreinstalledEntry[] {
  return (JSON.parse(readFileSync(join(directory, PREINSTALLED_LIST_FILE), 'utf8')) as { plugins: PreinstalledEntry[] }).plugins;
}

const folder = new PackageFolder(PREINSTALLED_PLUGINS_DIRECTORY);

/** A listed package's Manifest must be the one its package ships. */
function sameManifest(entry: Pick<PreinstalledEntry, 'manifest'>, manifest: PluginManifest): void {
  if (pluginManifestDigest(manifest) !== pluginManifestDigest(entry.manifest)) {
    throw pluginErrors.package_invalid('Preinstalled package differs from its release list', { key: 'common.error.invalid' });
  }
}

/** The preinstalled package a listed entry names, with its extracted code checked: what its definition runs from. */
export function preinstalledRelease(entry: PreinstalledDeclaration): InstalledRelease {
  const release = folder.load(entry.plugin_uuid, entry.package_digest);
  sameManifest(entry, release.packaged.manifest);
  return release;
}

/** A listed package's declarations and files (words, icons, bodies), read without its code. */
export function preinstalledPackage(entry: PreinstalledDeclaration): KeptPackage {
  const { pkg } = folder.read(entry.plugin_uuid, entry.package_digest, false);
  sameManifest(entry, pkg.manifest);
  return pkg;
}

/** What a listed package's display needs, read once its package is read; a package that cannot be read shows none of it (its plugin
 * does not start, and says why where it fails). */
function displayed<T>(entry: PreinstalledDeclaration, pick: (pkg: KeptPackage) => T): T | undefined {
  try { return pick(preinstalledPackage(entry)); } catch { return undefined; }
}

/** A listed package's sanitized SVG icons (`C-05`), keyed by `svg_path`. */
export const preinstalledIcons = (entry: PreinstalledDeclaration): Readonly<Record<string, string>> | undefined =>
  displayed(entry, pkg => 'iconDataUris' in pkg ? pkg.iconDataUris : undefined);

/** Whether a listed package ships a page script (`client.mjs`). */
export const preinstalledHasClient = (entry: PreinstalledDeclaration): boolean =>
  displayed(entry, pkg => 'client' in pkg && pkg.client !== undefined) ?? false;
