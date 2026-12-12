import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { pluginErrors, type PluginPackagePayload, type PluginManifest, type PluginLocalesDeclaration } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { ContentPackageDraft } from '@molis-ai/molis-work-contracts/platform/plugin';
import { SKILL_LIMITS } from '@molis-ai/molis-work-contracts/platform/plugin-agent';
import { completeContentPackagePayload, contentPackageDraft, parsePluginManifest, skillFromFolder } from '@molis-ai/molis-work-plugin-sdk';
import { assertPluginLocales } from '@molis-ai/molis-work-plugin-runtime';
import { packDeclaredLocales } from './package-files.js';
import { validateTranslations } from './validate.js';
import { packageFileReader } from './project-reader.js';

// A folder of Skill folders (each `<skill_id>/SKILL.md` with its `references/`, `scripts/`, `assets/`) packed into the content package
// of a plugin with only declarations (specs/skill-packs/contract-design.md §3, §4.1): what `pack` makes of a directory with
// `pack-content.json` and `skills/`. The same packer as the Host's Skills import (`skillFromFolder`, `contentPackagePayload`).

export interface PackContentOptions {
  pluginId: string;
  name: string;
  publisherId: string;
  /** `home`: the person's own Skill pack, a member of every partition (user decision 2026-11-28). Only a content pack takes it. */
  scope?: 'project' | 'home';
  nameText?: PluginManifest['name_text'];
  summary?: string;
  summaryText?: PluginManifest['summary_text'];
  localeSource?: { directory: string; declaration: PluginLocalesDeclaration };
}

const invalid = (message: string): never => { throw pluginErrors.package_invalid(message); };

/** Every regular file under one Skill folder, by its path there; a link, or anything that is neither file nor folder, is refused. */
async function folderFiles(root: string, budget: { files: number; bytes: number }): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  const walk = async (directory: string, prefix: string): Promise<void> => {
    for (const name of (await readdir(directory)).sort()) {
      const path = join(directory, name), relative = prefix + name, stat = await lstat(path);
      if (stat.isSymbolicLink()) invalid(`打包不接受符号链接：${relative}`);
      if (stat.isDirectory()) { await walk(path, `${relative}/`); continue; }
      if (!stat.isFile()) invalid(`不是普通文件：${relative}`);
      if (++budget.files > SKILL_LIMITS.filesPerPackage) invalid(`内容包至多 ${SKILL_LIMITS.filesPerPackage} 个文件`);
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const size = (await handle.stat()).size;
        if (size > SKILL_LIMITS.fileBytes || (budget.bytes += size) > SKILL_LIMITS.packageBytes) invalid(`文件或总量超过大小限制：${relative}`);
        files.set(relative, await handle.readFile());
      } finally { await handle.close(); }
    }
  };
  await walk(root, '');
  return files;
}


/** The unsigned payload of the content package the Skill folders under `directory` make, written by nothing yet. */
export async function contentPayloadFromFolder(directory: string, options: PackContentOptions): Promise<PluginPackagePayload> {
  return completeContentPackagePayload(await contentDraftFromFolder(directory, options), { publisher_id: options.publisherId });
}

/**
 * The same package before anyone publishes it: its declaration without a publisher and its files without `manifest.json`, the two
 * things whoever signs it writes (`completeContentPackagePayload`). The locale files it declares are packed with it.
 */
export async function contentDraftFromFolder(directory: string, options: PackContentOptions): Promise<ContentPackageDraft> {
  return (await prepareContentDraft(directory, options, 'pack')).draft;
}

export async function prepareContentDraft(directory: string, options: PackContentOptions, mode: 'pack' | 'install') {
  const root = await realpath(directory), budget = { files: 0, bytes: 0 }, skills = [];
  for (const name of (await readdir(root)).sort()) {
    const path = join(root, name), stat = await lstat(path);
    if (stat.isSymbolicLink()) invalid(`打包不接受符号链接：${name}`);
    if (!stat.isDirectory()) continue;
    skills.push(skillFromFolder(await folderFiles(path, budget)));
  }
  if (!skills.length) invalid('目录里没有技能：每个技能是一个带 SKILL.md 的子目录');
  // Only read to check the locale declaration: a draft carries no publisher, so any well-formed one does.
  const publisher = { publisher_id: options.publisherId };
  const localeSource = options.localeSource;
  const draft = contentPackageDraft({ plugin_uuid: options.pluginId, name: options.name,
    ...(options.nameText !== undefined ? { name_text: options.nameText } : {}), ...(options.summary ? { summary: options.summary } : {}),
    ...(options.summaryText !== undefined ? { summary_text: options.summaryText } : {}),
    ...(localeSource ? { locales: localeSource.declaration } : {}), scope: options.scope ?? 'project',
    skills });
  if (!localeSource) return { draft, localeNotes: [] };
  const manifest = parsePluginManifest({ ...draft.manifest, publisher });
  const files = [...draft.files];
  const locales = await packDeclaredLocales(manifest, files, await packageFileReader(localeSource.directory));
  const localeNotes = mode === 'pack'
    ? await validateTranslations(manifest, locales)
    : assertPluginLocales(manifest, path => locales.get(path) ?? null);
  return { draft: { ...draft, files }, localeNotes };
}

