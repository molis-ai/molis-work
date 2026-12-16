/** Ordinary content packages shipped alongside the application. Reading this directory performs no installation. */
import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { declaresOnly, pluginErrors, type PluginManifest, type PluginPackageBundle } from '@molis-ai/molis-work-contracts/platform/plugin';
import { isPluginUuid } from '@molis-ai/molis-work-contracts/platform/plugin-identity';
import { SKILL_LIMITS } from '@molis-ai/molis-work-contracts/platform/plugin-agent';
import { parsePluginPackage, pluginPackageDigest, type ReleasePackages } from '@molis-ai/molis-work-plugin-runtime';
import { readKeptPackage, type KeptPackage } from './plugin-package.js';

/** A package is at most this big, as the CLI and the install read one. */
const MAX_PACKAGE_BYTES = SKILL_LIMITS.packageBytes;

/**
 * The release's own folder of bundled packages: `bundled-plugins/` in this package's build output, which the Home release and the
 * desktop payload copy with the rest of the code. No setting, environment variable or action input names another; only a test hands
 * the Host one (`MolisWorkLocalHostOptions.bundledPluginsDirectory`).
 */
export function bundledPackagesDirectory(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'bundled-plugins');
}

/**
 * The plugin UUIDs a release folder carries, read from its file names (`<plugin_uuid>.json`, `<plugin_uuid>.draft.json`)
 * without opening them (S-reserved-host-prefix). A package is still verified in full when it is listed or previewed; this only says which
 * ids only the folder's own package may install. A folder that is not there carries none.
 */
export function releasePackageIds(directory: string): ReadonlySet<string> {
  let names: string[];
  try { names = readdirSync(directory); } catch { return new Set(); }
  return new Set(names.filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)).filter(isPluginUuid));
}

/** Recognise a shipped artifact by the UUID and contents in the application's directory. */
export function releasePackages(directory: string, ids: ReadonlySet<string>): ReleasePackages {
  return {
    has: id => ids.has(id),
    matches(id, digest) {
      if (!ids.has(id) || !isPluginUuid(id)) return false;
      try {
        const raw = readReleaseFile(path.join(directory, id + '.json'));
        if (raw === undefined) return false;
        const bundle = parsePluginPackage(JSON.parse(raw));
        const { manifest } = readKeptPackage(bundle.payload);
        return declaresOnly(manifest) && manifest.plugin_uuid === id && pluginPackageDigest(bundle.payload) === digest;
      } catch (error) { throw refusal(error); }
    },
  };
}

function readReleaseFile(file: string): string | undefined {
  let fd: number;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_PACKAGE_BYTES) throw pluginErrors.package_invalid("Invalid bundled file", { key: "common.error.invalid" });
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

/** The package read from the application's release directory, with its declarations and language files. */
export interface BundledPackage {
  file: string;
  bundle: PluginPackageBundle;
  manifest: PluginManifest;
  localePacks: KeptPackage["localePacks"];
}

/** A file in the folder that is not a bundled package the Host takes, with the refusal reading it raised. */
export interface BundledRefusal {
  file: string;
  error: ActionError;
}

const refusal = (error: unknown): ActionError => error instanceof ActionError ? error : pluginErrors.package_invalid("Failed to read bundled plugin", { key: "common.error.invalid" });

/** Read and validate each release file independently. */
export async function readBundledPackages(directory: string): Promise<{ packages: BundledPackage[]; refused: BundledRefusal[] }> {
  const packages: BundledPackage[] = [], refused: BundledRefusal[] = [];
  const folder = await lstat(directory).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error; });
  if (!folder) return { packages, refused };
  if (!folder.isDirectory()) return { packages, refused: [{ file: '.', error: pluginErrors.package_invalid("Bundled plugin location is not a directory", { key: "common.error.invalid" }) }] };
  const files = (await readdir(directory)).sort();
  for (const file of files) {
    try {
      const bundle = parsePluginPackage(JSON.parse(await readRegularFile(path.join(directory, file))));
      const { manifest, localePacks } = readKeptPackage(bundle.payload);
      if (!declaresOnly(manifest)) throw pluginErrors.declaration_invalid("Bundled content pack has a code entry", { key: "common.error.invalid" });
      if (file !== `${manifest.plugin_uuid}.json`) throw pluginErrors.package_invalid("Bundled plugin filename does not match its UUID", { key: "common.error.invalid" });
      packages.push({ file, bundle, manifest, localePacks });
    } catch (error) { refused.push({ file, error: refusal(error) }); }
  }
  return { packages, refused };
}

/** A regular file's text, read without following a link and only within the package limit. */
async function readRegularFile(location: string): Promise<string> {
  const stat = await lstat(location);
  if (stat.isSymbolicLink() || !stat.isFile()) throw pluginErrors.package_invalid("Expected a regular bundled file", { key: "common.error.invalid" });
  const handle = await open(location, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if ((await handle.stat()).size > MAX_PACKAGE_BYTES) throw pluginErrors.package_invalid("Bundled plugin exceeds 64 MiB", { key: "common.error.invalid" });
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}
