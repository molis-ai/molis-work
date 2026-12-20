import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { pluginErrors, type PluginLocalesDeclaration, type PluginPackageBundle } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { ContentPackageDraft } from '@molis-ai/molis-work-contracts/platform/plugin';
import { completeContentPackagePayload } from '@molis-ai/molis-work-plugin-sdk';
import { parsePluginPackage } from '@molis-ai/molis-work-plugin-runtime';
import { assertSkillsDirectory, contentDraftFromFolder, prepareContentDraft, type PackContentOptions } from './pack-content.js';
import { packageFileReader } from './project-reader.js';

/** The file beside `skills/` that writes a content pack's publishing choices. */
export const BUNDLED_PACK_OPTIONS_FILE = 'pack-content.json';
// `scope: "home"` makes the person's own Skill pack, a member of every partition (user decision 2026-11-28); left out, `project`.
const OPTION_KEYS = new Set(['plugin_uuid', 'name', 'name_text', 'summary', 'summary_text', 'publisher_id', 'locales', 'scope', 'system']);

const text = (value: unknown, key: string, required: boolean): string | undefined => {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || !value.trim()) throw pluginErrors.package_invalid('Expected nonempty skill pack text', {
    key: 'workbench.plugin-cli.error.field-required', args: { file: BUNDLED_PACK_OPTIONS_FILE, field: key },
  });
  return value;
};

async function readBundledPackText(directory: string): Promise<string> {
  const read = await packageFileReader(directory);
  return (await read(BUNDLED_PACK_OPTIONS_FILE)).toString('utf8');
}

/** The choices `pack-content.json` writes, read strictly: a key it does not take, or a value of the wrong kind, is refused by name. */
export async function readBundledPackOptions(directory: string): Promise<PackContentOptions> {
  let raw: unknown;
  try { raw = JSON.parse(await readBundledPackText(directory)); }
  catch (error) {
    if (error instanceof ActionError && error.code === 'plugin.package_invalid') throw error;
    throw pluginErrors.package_invalid('Cannot read or parse skill pack options', { key: 'workbench.plugin-cli.error.options-unreadable', args: { file: BUNDLED_PACK_OPTIONS_FILE } });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw pluginErrors.package_invalid('Skill pack options must be an object', { key: 'workbench.plugin-cli.error.options-object', args: { file: BUNDLED_PACK_OPTIONS_FILE } });
  const fields = raw as Record<string, unknown>;
  for (const key of Object.keys(fields)) if (!OPTION_KEYS.has(key)) throw pluginErrors.package_invalid('Unknown skill pack option', {
    key: 'workbench.plugin-cli.error.unknown-field', args: { file: BUNDLED_PACK_OPTIONS_FILE, field: key },
  });
  const summary = text(fields.summary, 'summary', false);
  if (fields.scope !== undefined && fields.scope !== 'project' && fields.scope !== 'home') throw pluginErrors.package_invalid('Invalid skill pack scope', {
    key: 'workbench.plugin-cli.error.scope', args: { file: BUNDLED_PACK_OPTIONS_FILE, field: 'scope', project: 'project', home: 'home' },
  });
  return { pluginId: text(fields.plugin_uuid, 'plugin_uuid', true)!, name: text(fields.name, 'name', true)!,
    publisherId: text(fields.publisher_id, 'publisher_id', true)!,
    ...(fields.name_text !== undefined ? { nameText: fields.name_text as PackContentOptions['nameText'] } : {}),
    ...(fields.summary_text !== undefined ? { summaryText: fields.summary_text as PackContentOptions['summaryText'] } : {}),
    ...(summary ? { summary } : {}), ...(fields.scope !== undefined ? { scope: fields.scope as 'project' | 'home' } : {}),
    ...(fields.locales !== undefined ? { localeSource: { directory, declaration: fields.locales as PluginLocalesDeclaration } } : {}) };
}

/** How every Skill of a pack that comes with the system starts, before the person changes it. */
export type SystemPackDefault = 'auto' | 'manual';

/**
 * `system` in `pack-content.json`: this pack is not installed by anyone, it comes with the system (用户 2026-11-14 定) — its Skills are
 * in every Home's catalog from the first start, each in `default_state` (or its `skill_default_states[skill_id]` override) until the
 * person changes it. Absent: an ordinary bundled pack.
 */
export interface SystemPackChoice {
  default_state: SystemPackDefault;
  skill_default_states?: Record<string, SystemPackDefault>;
}
const SYSTEM_KEYS = new Set(['default_state', 'skill_default_states']);
const isSystemPackDefault = (value: unknown): value is SystemPackDefault => value === 'auto' || value === 'manual';

export async function readSystemPackChoice(directory: string): Promise<SystemPackChoice | undefined> {
  const system = (JSON.parse(await readBundledPackText(directory)) as { system?: unknown }).system;
  if (system === undefined) return undefined;
  const record = system && typeof system === 'object' && !Array.isArray(system) ? system as Record<string, unknown> : undefined;
  const state = record && Object.keys(record).every(key => SYSTEM_KEYS.has(key)) ? record.default_state : undefined;
  if (!isSystemPackDefault(state)) throw pluginErrors.package_invalid('Invalid default state for system skill pack', {
    key: 'workbench.plugin-cli.error.default-state', args: { file: BUNDLED_PACK_OPTIONS_FILE, field: 'system.default_state', auto: 'auto', manual: 'manual' },
  });
  const overridesRaw = record?.skill_default_states;
  if (overridesRaw === undefined) return { default_state: state };
  if (!overridesRaw || typeof overridesRaw !== 'object' || Array.isArray(overridesRaw)) throw pluginErrors.package_invalid('Invalid per-skill default states for system skill pack', {
    key: 'workbench.plugin-cli.error.default-state', args: { file: BUNDLED_PACK_OPTIONS_FILE, field: 'system.skill_default_states', auto: 'auto', manual: 'manual' },
  });
  const skill_default_states: Record<string, SystemPackDefault> = {};
  for (const [skillId, value] of Object.entries(overridesRaw as Record<string, unknown>)) {
    if (!skillId.trim() || !isSystemPackDefault(value)) throw pluginErrors.package_invalid('Invalid per-skill default state for system skill pack', {
      key: 'workbench.plugin-cli.error.default-state', args: { file: BUNDLED_PACK_OPTIONS_FILE, field: `system.skill_default_states.${skillId}`, auto: 'auto', manual: 'manual' },
    });
    skill_default_states[skillId] = value;
  }
  return { default_state: state, ...(Object.keys(skill_default_states).length ? { skill_default_states } : {}) };
}

/**
 * Packs a pack that comes with the system: the same declaration and files as a draft, with how its Skills start, written to
 * `<outputDirectory>/<plugin_uuid>.json` in the Host's build output. The Host reads it as its own content, as it reads a built-in
 * plugin's methods; nobody installs or signs it.
 */
export async function packSystemPack(directory: string, outputDirectory: string, outputs?: Set<string>): Promise<{ draft: ContentPackageDraft; file: string }> {
  const options = await readBundledPackOptions(directory), system = await readSystemPackChoice(directory);
  if (!system) throw pluginErrors.package_invalid('System skill pack has no system options', { key: 'workbench.plugin-cli.error.system-required', args: { file: BUNDLED_PACK_OPTIONS_FILE, field: 'system' } });
  const draft = await contentDraftFromFolder(await assertSkillsDirectory(directory), options);
  completeContentPackagePayload(draft, { publisher_id: options.publisherId });
  if (system.skill_default_states) {
    const known = new Set((draft.manifest.methods as Array<{ skill_id: string }> | undefined ?? []).map(method => method.skill_id));
    for (const skillId of Object.keys(system.skill_default_states)) {
      if (!known.has(skillId)) throw pluginErrors.package_invalid('Unknown skill in system.skill_default_states', {
        key: 'workbench.plugin-cli.error.unknown-field', args: { file: BUNDLED_PACK_OPTIONS_FILE, field: `system.skill_default_states.${skillId}` },
      });
    }
  }
  const file = join(outputDirectory, `${options.pluginId}.json`);
  if (outputs?.has(file)) throw pluginErrors.package_invalid('Duplicate plugin UUID in the same build', { key: 'workbench.plugin-cli.error.duplicate-pack' });
  outputs?.add(file);
  await mkdir(outputDirectory, { recursive: true });
  await rm(file, { force: true });
  await writeFile(file, JSON.stringify({ ...draft, default_state: system.default_state, ...(system.skill_default_states ? { skill_default_states: system.skill_default_states } : {}) }) + '\n', { flag: 'wx' });
  return { draft, file };
}

/** The content package a directory with `pack-content.json` and `skills/` makes, in memory: what `pack` and `install` make of it. */
export async function bundleContentProject(directory: string): Promise<PluginPackageBundle> {
  return (await prepareContentProject(directory, 'pack')).bundle;
}

export async function prepareContentProject(directory: string, mode: 'pack' | 'install') {
  const options = await readBundledPackOptions(directory);
  const { draft, localeNotes } = await prepareContentDraft(await assertSkillsDirectory(directory), options, mode);
  const payload = completeContentPackagePayload(draft, { publisher_id: options.publisherId });
  return { bundle: parsePluginPackage({ payload }), localeNotes };
}

/** Builds the release's ordinary installable content package. */
export async function packBundledContent(directory: string, outputDirectory: string, outputs?: Set<string>): Promise<{ bundle: PluginPackageBundle; file: string }> {
  const bundle = await bundleContentProject(directory), payload = bundle.payload;
  const file = join(outputDirectory, `${payload.manifest.plugin_uuid}.json`);
  if (outputs?.has(file)) throw pluginErrors.package_invalid('Duplicate plugin UUID in the same build', { key: 'workbench.plugin-cli.error.duplicate-pack' });
  outputs?.add(file);
  await mkdir(outputDirectory, { recursive: true });
  await rm(file, { force: true });
  await writeFile(file, JSON.stringify(bundle) + '\n', { flag: 'wx' });
  return { bundle, file };
}
