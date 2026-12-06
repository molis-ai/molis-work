import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pluginErrors, type PluginLocalesDeclaration, type PluginPackageBundle } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { ContentPackageDraft } from '@molis-ai/molis-work-contracts/platform/plugin';
import { completeContentPackagePayload } from '@molis-ai/molis-work-plugin-sdk';
import { contentDraftFromFolder, contentPayloadFromFolder, type PackContentOptions } from './pack-content.js';

/** The file beside `skills/` that writes the publishing choices `pack-content` takes as options. */
export const BUNDLED_PACK_OPTIONS_FILE = 'pack-content.json';
// No `scope`: a signed package is installed into a project's partition and nowhere else (batch 109-3), so the key is refused as any unknown one.
const OPTION_KEYS = new Set(['plugin_uuid', 'version', 'name', 'name_text', 'summary', 'summary_text', 'publisher_id', 'compatible_from', 'locales', 'system']);

const invalid = (message: string): never => { throw pluginErrors.package_invalid(`${BUNDLED_PACK_OPTIONS_FILE}：${message}`); };
const text = (value: unknown, key: string, required: boolean): string | undefined => {
  if (value === undefined && !required) return undefined;
  return typeof value === 'string' && value.trim() ? value : invalid(`${key} 要写成非空的文字`);
};

/** The choices `pack-content.json` writes, read strictly: a key it does not take, or a value of the wrong kind, is refused by name. */
export async function readBundledPackOptions(directory: string): Promise<PackContentOptions> {
  let raw: unknown;
  try { raw = JSON.parse(await readFile(join(directory, BUNDLED_PACK_OPTIONS_FILE), 'utf8')); } catch (error) { return invalid(`读不了：${error instanceof Error ? error.message : String(error)}`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid('要是一个对象');
  const fields = raw as Record<string, unknown>;
  for (const key of Object.keys(fields)) if (!OPTION_KEYS.has(key)) invalid(`不认识的键 ${key}`);
  const from = fields.compatible_from;
  if (from !== undefined && (!Array.isArray(from) || !from.every(item => typeof item === 'string'))) invalid('compatible_from 要写成版本号的列表');
  const summary = text(fields.summary, 'summary', false);
  return { pluginId: text(fields.plugin_uuid, 'plugin_uuid', true)!, version: text(fields.version, 'version', false), name: text(fields.name, 'name', true)!,
    publisherId: text(fields.publisher_id, 'publisher_id', true)!,
    ...(fields.name_text !== undefined ? { nameText: fields.name_text as PackContentOptions['nameText'] } : {}),
    ...(fields.summary_text !== undefined ? { summaryText: fields.summary_text as PackContentOptions['summaryText'] } : {}),
    ...(summary ? { summary } : {}), ...(from ? { upgradesFrom: from as string[] } : {}),
    ...(fields.locales !== undefined ? { localeSource: { directory, declaration: fields.locales as PluginLocalesDeclaration } } : {}) };
}

/** How every Skill of a pack that comes with the system starts, before the person changes it. */
export type SystemPackDefault = 'auto' | 'manual';

/**
 * `system` in `pack-content.json`: this pack is not installed by anyone, it comes with the system (用户 2026-11-14 定) — its Skills are
 * in every Home's catalog from the first start, each in `default_state` until the person changes it. Absent: an ordinary bundled pack.
 */
export async function readSystemPackChoice(directory: string): Promise<{ default_state: SystemPackDefault } | undefined> {
  const system = (JSON.parse(await readFile(join(directory, BUNDLED_PACK_OPTIONS_FILE), 'utf8')) as { system?: unknown }).system;
  if (system === undefined) return undefined;
  const state = system && typeof system === 'object' && !Array.isArray(system) && Object.keys(system).every(key => key === 'default_state') ? (system as { default_state?: unknown }).default_state : undefined;
  if (state !== 'auto' && state !== 'manual') return invalid('system 要写成 { "default_state": "auto" } 或 { "default_state": "manual" }');
  return { default_state: state };
}

/**
 * Packs a pack that comes with the system: the same declaration and files as a draft, with how its Skills start, written to
 * `<outputDirectory>/<plugin_uuid>.json` in the Host's build output. The Host reads it as its own content, as it reads a built-in
 * plugin's methods; nobody installs or signs it.
 */
export async function packSystemPack(directory: string, outputDirectory: string): Promise<{ draft: ContentPackageDraft; file: string }> {
  const options = await readBundledPackOptions(directory), system = await readSystemPackChoice(directory);
  if (!system) invalid('这个包没有写 system');
  const draft = await contentDraftFromFolder(join(directory, 'skills'), options);
  completeContentPackagePayload(draft, { publisher_id: options.publisherId });
  const file = join(outputDirectory, `${options.pluginId}.json`);
  await mkdir(outputDirectory, { recursive: true });
  await rm(file, { force: true });
  await writeFile(file, JSON.stringify({ ...draft, default_state: system!.default_state }) + '\n', { flag: 'wx' });
  return { draft, file };
}

/** Builds the release's ordinary installable content package. */
export async function packBundledContent(directory: string, outputDirectory: string): Promise<{ bundle: PluginPackageBundle; file: string }> {
  const options = await readBundledPackOptions(directory);
  const payload = await contentPayloadFromFolder(join(directory, 'skills'), options);
  const bundle = { payload };
  const file = join(outputDirectory, `${payload.manifest.plugin_uuid}.json`);
  await mkdir(outputDirectory, { recursive: true });
  await rm(file, { force: true });
  await writeFile(file, JSON.stringify(bundle) + '\n', { flag: 'wx' });
  return { bundle, file };
}
