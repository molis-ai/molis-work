/**
 * Reads a code package (the install format in `PLUGIN_PACKAGE_FILES`: the standard Manifest, the plugin's code as `index.mjs`, its page as
 * an optional `client.mjs`, its words under `locales/`, the bodies its Manifest's methods name, and its Agent prompts under `prompts/`) into what the Host keeps and runs.
 * It is the format every plugin is built to (the plugin studio's build writes it), and an installed plugin runs it in the ExtensionHost
 * (`extension-host/`), as any plugin does. It writes nothing: it runs after the package is checked and before the first
 * record of an install is written, and a package that does not fit stops here with `plugin.declaration_invalid`.
 *
 * What a code package asks for is what its Manifest declares, read by the install like any Manifest's (`declaredPermissions`); the
 * package itself adds nothing to it.
 */
import { Buffer } from 'node:buffer';
import { isDeepStrictEqual } from 'node:util';
import { declaresOnly, PLUGIN_PACKAGE_FILES, pluginErrors, type PluginAgentBody, type PluginManifest, type PluginPackagePayload } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { AgentPromptText } from '@molis-ai/molis-work-contracts/platform/plugin-agent';
import { manifestSvgIconPaths, parsePluginManifest, readPackagedPrompts, readPackagedSkills, refuseDeclarations, skillTranslationPath, svgIconToDataUri } from '@molis-ai/molis-work-plugin-sdk';
import { assertPluginLocales, pluginLocaleFilePaths, pluginLocaleReader, type PluginLocaleReader } from '@molis-ai/molis-work-plugin-runtime';
import { packagedMethodBodies } from './packaged-method-bodies.js';

export interface CodePackage {
  readonly manifest: PluginManifest;
  readonly localePacks: PluginLocaleReader | null;
  /** Each declared method with the body the package ships. */
  readonly agentBodies: PluginAgentBody[];
  /** Each declared `agent.skills` entry with the body the package ships. */
  readonly agentSkillBodies?: PluginAgentBody[];
  /** The body of each Agent prompt and child role the Manifest's `agent` block declares, as the package ships it under `prompts/`. */
  readonly agentPrompts: AgentPromptText[];
  /** The plugin's code (`index.mjs`), as the package ships it. */
  readonly code: Uint8Array;
  /** The plugin's page (`client.mjs`), when it has one. */
  readonly client?: Uint8Array;
  /** Sanitized `data:image/svg+xml;charset=utf-8,...` URIs for declared packaged SVG icons (`C-05`), keyed by `svg_path`. */
  readonly iconDataUris?: Readonly<Record<string, string>>;
}

const refuse = (detail: string): never => { throw pluginErrors.declaration_invalid('插件包：' + detail); };

/** A step of the reading that the Host's validators fail: the package, not the person's input, is wrong. */
function validated<T>(what: string, check: () => T): T {
  try { return check(); } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'plugin.declaration_invalid') throw error;
    return refuse(what + '：' + (error instanceof Error ? error.message : String(error)));
  }
}

const utf8 = (bytes: Uint8Array): string => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

/** Words come from the installed payload, never the extracted package directory or a caller. The running reader parses a language on first use. */
function signedLocalePacks(manifest: PluginManifest, files: ReadonlyMap<string, Uint8Array>): PluginLocaleReader | null {
  const sources = new Map<string, string>();
  for (const path of pluginLocaleFilePaths(manifest)) {
    const bytes = files.get(path);
    if (bytes === undefined) continue;
    sources.set(path, validated(path, () => utf8(bytes)));
  }
  const read = (path: string) => sources.get(path) ?? null;
  validated('语言文件', () => assertPluginLocales(manifest, read));
  return pluginLocaleReader(manifest, read);
}

/** Every file a method or `agent.skills` declaration names: its body, its translations and its resources. */
function methodFilePaths(manifest: PluginManifest): string[] {
  return [...(manifest.methods ?? []), ...(manifest.agent?.skills ?? [])].flatMap(method => [
    ...(method.body ? [method.body] : []),
    ...(method.locales ?? []).map(locale => skillTranslationPath(method.skill_id, locale)),
    ...(method.resources ?? []).map(resource => resource.path),
  ]);
}

export function readCodePackage(payload: PluginPackagePayload): CodePackage {
  const manifest = validated('清单', () => parsePluginManifest(payload.manifest));
  if (declaresOnly(manifest)) refuse('内容包不带代码');
  const files = new Map(payload.files.map(file => [file.path, Buffer.from(file.content_base64, 'base64')] as const));
  if (files.size !== payload.files.length) refuse('包内文件路径重复');
  const prompts = readPackagedPrompts(manifest, files);
  const iconPaths = manifestSvgIconPaths(manifest);
  const wanted = new Set<string>([PLUGIN_PACKAGE_FILES.manifest, PLUGIN_PACKAGE_FILES.entry, PLUGIN_PACKAGE_FILES.client,
    ...pluginLocaleFilePaths(manifest), ...methodFilePaths(manifest), ...prompts.paths, ...iconPaths]);
  // A path is the publisher's text: each one is named, quoted and cut short, as every package refusal names a file.
  const outside = [...files.keys()].filter(path => !wanted.has(path));
  if (outside.length) refuseDeclarations(outside.map(path => ({ path, reason: '插件包的格式里没有这个文件' })));

  const written = files.get(PLUGIN_PACKAGE_FILES.manifest) ?? refuse('缺少 ' + PLUGIN_PACKAGE_FILES.manifest);
  const shipped = validated(PLUGIN_PACKAGE_FILES.manifest, () => JSON.parse(utf8(written)) as unknown);
  if (!isDeepStrictEqual(shipped, JSON.parse(JSON.stringify(payload.manifest)))) refuse(PLUGIN_PACKAGE_FILES.manifest + ' 与包的清单不一致');
  const code = files.get(PLUGIN_PACKAGE_FILES.entry);
  if (!code?.length) return refuse(PLUGIN_PACKAGE_FILES.entry + ' 是空的');
  const client = files.get(PLUGIN_PACKAGE_FILES.client);
  if (client && !client.length) refuse(PLUGIN_PACKAGE_FILES.client + ' 是空的');

  const iconDataUris: Record<string, string> = {};
  const iconProblems: Array<{ path: string; reason: string }> = [];
  for (const svgPath of iconPaths) {
    const bytes = files.get(svgPath);
    if (!bytes?.length) {
      iconProblems.push({ path: svgPath, reason: '声明的 SVG 图标文件缺失或为空' });
      continue;
    }
    let rawSvg: string;
    try { rawSvg = utf8(bytes); } catch {
      iconProblems.push({ path: svgPath, reason: 'SVG 图标必须是有效的 UTF-8 文字' });
      continue;
    }
    const sanitizedUri = svgIconToDataUri(rawSvg);
    if (!sanitizedUri) {
      iconProblems.push({ path: svgPath, reason: 'SVG 图标不合法或不包含安全的几何图形（C-05）' });
      continue;
    }
    iconDataUris[svgPath] = sanitizedUri;
  }
  if (iconProblems.length) refuseDeclarations(iconProblems);

  const skills = readPackagedSkills(manifest.methods ?? [], files);
  const declaredAgentSkills = (manifest.agent?.skills ?? []).filter(skill => Boolean(skill.body || skill.resources?.length));
  const agentSkills = readPackagedSkills(declaredAgentSkills, files);
  if (skills.problems.length || agentSkills.problems.length) refuseDeclarations([...skills.problems, ...agentSkills.problems]);
  if (prompts.problems.length) refuseDeclarations(prompts.problems);
  const agentSkillBodies = packagedMethodBodies(declaredAgentSkills.filter(skill => Boolean(skill.body)), agentSkills.bodies);
  return { manifest, localePacks: signedLocalePacks(manifest, files), agentBodies: packagedMethodBodies(manifest.methods ?? [], skills.bodies),
    ...(agentSkillBodies.length ? { agentSkillBodies } : {}),
    agentPrompts: prompts.prompts, code,
    ...(client ? { client } : {}),
    ...(Object.keys(iconDataUris).length ? { iconDataUris } : {}) };
}
