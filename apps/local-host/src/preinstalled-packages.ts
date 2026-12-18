/**
 * The plugins this release preinstalls (129-6): standard code packages (`PLUGIN_PACKAGE_FILES`), the format a person installs. The build
 * (`scripts/build-builtin-plugins.mjs`) checks each with the Host's own package reader, then unpacks its files under
 * `dist/preinstalled-plugins/<plugin_uuid>/<package_digest>/` and lists it, with its Manifest, in `preinstalled.json`. They are part of the
 * application, like the Host's own code: the Host reads a file of one when it needs it (its code, one language's words, a body). A
 * missing body fails where the definitions are made, as the build's own declarations did; that a damaged package fails its plugin alone
 * comes with installing the preinstalled packages like any other (129-6 ②).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLUGIN_PACKAGE_FILES, pluginErrors, type PluginDefinition, type PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import { isPluginUuid } from '@molis-ai/molis-work-contracts/platform/plugin-identity';
import { assertPluginPackagePath, pluginLocaleReader, type PluginLocaleReader } from '@molis-ai/molis-work-plugin-runtime';
import { codePackageFiles, promptBodyPath, readPackagedPrompts, readPackagedSkills, refuseDeclarations } from '@molis-ai/molis-work-plugin-sdk';
import { PREINSTALLED_PLUGINS_DIRECTORY } from './extension-host/launch.js';
import { hostLog } from './host-log.js';
import { packageAgentBodies } from './installed-agent-bodies.js';
import { packagedMethodBodies } from './packaged-method-bodies.js';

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
  /**
   * The package's SVG icons as the build read them, sanitized (`C-05`, `svgIconToDataUri`) and keyed by `svg_path`, as an install
   * sanitizes a package's icons when it reads the package (`code-package.ts`).
   */
  readonly icon_data_uris?: Readonly<Record<string, string>>;
}

/** What the Host keeps of a listed package: the list's own check of its schemas is used once, when the Manifest is frozen. */
export type PreinstalledDeclaration = Pick<PreinstalledEntry, 'plugin_uuid' | 'package_digest' | 'manifest' | 'icon_data_uris'>;

/** The release's list, read once. A build always writes it; a missing list is a broken build, not an empty release. */
export function readPreinstalledList(): readonly PreinstalledEntry[] {
  return (JSON.parse(readFileSync(join(PREINSTALLED_PLUGINS_DIRECTORY, PREINSTALLED_LIST_FILE), 'utf8')) as { plugins: PreinstalledEntry[] }).plugins;
}

/** The folder a listed package is unpacked in. */
export function preinstalledDirectory(entry: PreinstalledDeclaration): string {
  if (!isPluginUuid(entry.plugin_uuid) || !/^[0-9a-f]{64}$/u.test(entry.package_digest)) {
    throw pluginErrors.package_invalid('Invalid preinstalled plugin UUID or package digest', { key: 'common.error.invalid' });
  }
  return join(PREINSTALLED_PLUGINS_DIRECTORY, entry.plugin_uuid, entry.package_digest);
}

const formats = new WeakMap<PreinstalledDeclaration, ReadonlySet<string>>();
/** One file of a listed package, by its path in the package; a path the package format does not have is refused. */
function packageFile(entry: PreinstalledDeclaration, path: string): Buffer | null {
  assertPluginPackagePath(path);
  if (!formats.has(entry)) formats.set(entry, codePackageFiles(entry.manifest).paths);
  if (!formats.get(entry)!.has(path)) throw pluginErrors.package_invalid('Not a file of the package format', { key: 'common.error.invalid' });
  try { return readFileSync(join(preinstalledDirectory(entry), path)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}

/** A listed package's code, run in the ExtensionHost like any installed package's. */
export const preinstalledEntry = (entry: PreinstalledDeclaration): string => join(preinstalledDirectory(entry), PLUGIN_PACKAGE_FILES.entry);

/**
 * The methods, Agent skills and prompts a listed package ships with their bodies: what its definition offers before it starts, read and
 * shaped by the same readers as an installed package's (`readPackagedSkills`, `readPackagedPrompts`, `packageAgentBodies`).
 */
export function preinstalledBodies(entry: PreinstalledDeclaration): Pick<PluginDefinition, 'methods' | 'prompt_bodies' | 'agent_skills'> {
  const { manifest } = entry;
  const declaredAgentSkills = (manifest.agent?.skills ?? []).filter(skill => Boolean(skill.body || skill.resources?.length));
  const paths = [...(manifest.prompts ?? []).map(({ prompt_id }) => promptBodyPath(prompt_id)),
    ...[...(manifest.methods ?? []), ...declaredAgentSkills].flatMap(skill => [...(skill.body ? [skill.body] : []), ...(skill.resources ?? []).map(item => item.path)])];
  const files = new Map(paths.flatMap(path => { const bytes = packageFile(entry, path); return bytes ? [[path, bytes] as const] : []; }));
  const prompts = readPackagedPrompts(manifest, files);
  const skills = readPackagedSkills(manifest.methods ?? [], files), agentSkills = readPackagedSkills(declaredAgentSkills, files);
  const problems = [...prompts.problems, ...skills.problems, ...agentSkills.problems];
  if (problems.length) refuseDeclarations(problems);
  const agentSkillBodies = packagedMethodBodies(declaredAgentSkills.filter(skill => Boolean(skill.body)), agentSkills.bodies);
  return packageAgentBodies({ packaged: { manifest, agentBodies: packagedMethodBodies(manifest.methods ?? [], skills.bodies),
    ...(agentSkillBodies.length ? { agentSkillBodies } : {}), promptBodies: prompts.bodies } });
}

const words = new WeakMap<PreinstalledDeclaration, PluginLocaleReader | null>();
/**
 * A listed package's words, each language read the first time it is used. A language file that cannot be read shows the Manifest's
 * own words, as a missing one does, and is logged.
 */
export function preinstalledLocalePacks(entry: PreinstalledDeclaration): PluginLocaleReader | null {
  if (!words.has(entry)) words.set(entry, pluginLocaleReader(entry.manifest, path => {
    try { return packageFile(entry, path)?.toString('utf8') ?? null; }
    catch (error) {
      hostLog.warn('plugins', 'preinstalled_words_unreadable', error, { plugin_id: entry.plugin_uuid, path });
      return null;
    }
  }));
  return words.get(entry)!;
}

/** A listed package's sanitized SVG icons (`C-05`), keyed by `svg_path`. */
export const preinstalledIcons = (entry: PreinstalledDeclaration): Readonly<Record<string, string>> | undefined => entry.icon_data_uris;

const clients = new WeakMap<PreinstalledDeclaration, boolean>();
/** Whether a listed package ships a page script (`client.mjs`). */
export function preinstalledHasClient(entry: PreinstalledDeclaration): boolean {
  if (!clients.has(entry)) clients.set(entry, existsSync(join(preinstalledDirectory(entry), PLUGIN_PACKAGE_FILES.client)));
  return clients.get(entry)!;
}
