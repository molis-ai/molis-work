/**
 * Reads a code package (the install format in `PLUGIN_PACKAGE_FILES`: the standard Manifest, the plugin's code as `index.mjs`, its page as
 * an optional `client.mjs`, its words under `locales/`, and the bodies its Manifest's methods name) into what the Host keeps and runs.
 * It is the format every plugin is built to (the plugin studio's build writes it), and an installed plugin runs it in the ExtensionHost
 * (`extension-host/`), as any plugin does. It writes nothing: it runs after the package's signature is verified and before the first
 * record of an install is written, and a package that does not fit stops here with `plugin.declaration_invalid`.
 *
 * What a code package asks for is what its Manifest declares, read by the install like any Manifest's (`declaredPermissions`); the
 * package itself adds nothing to it.
 */
import { Buffer } from 'node:buffer';
import { isDeepStrictEqual } from 'node:util';
import { PLUGIN_PACKAGE_FILES, pluginErrors, type PluginManifest, type PluginPackagePayload, type SandboxAgentBody } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { SandboxEffects } from '@molis-ai/molis-work-contracts/platform/plugin-sandbox';
import { UI_FILE_LIMITS } from '@molis-ai/molis-work-contracts/platform/ui';
import { parsePluginManifest, readPackagedSkills, refuseDeclarations, skillTranslationPath } from '@molis-ai/molis-work-plugin-sdk';
import { assertPluginLocales, pluginLocaleFilePaths, pluginLocaleReader, type PluginLocaleReader } from '@molis-ai/molis-work-plugin-runtime';
import { packagedMethodBodies } from './sandbox-agent-bodies.js';

export interface CodePackage {
  readonly manifest: PluginManifest;
  readonly localePacks: PluginLocaleReader | null;
  /** Each declared method with the body the package ships. */
  readonly agentBodies: SandboxAgentBody[];
  /** The plugin's code (`index.mjs`), as the package ships it. */
  readonly code: Uint8Array;
  /** The plugin's page (`client.mjs`), when it has one. */
  readonly client?: Uint8Array;
  /** Nothing beyond its Manifest: what it may do is what the Manifest declares, read by the install as any Manifest's. */
  readonly permissions: SandboxEffects;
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

/** Words come from the signed payload, never the extracted package directory or a caller. The running reader parses a language on first use. */
function signedLocalePacks(manifest: PluginManifest, files: ReadonlyMap<string, Uint8Array>): PluginLocaleReader | null {
  const sources = new Map<string, string>();
  for (const path of pluginLocaleFilePaths(manifest)) {
    const bytes = files.get(path);
    if (bytes === undefined) continue;
    if (bytes.length > UI_FILE_LIMITS.locale) refuse(path + ' 太大');
    sources.set(path, validated(path, () => utf8(bytes)));
  }
  const read = (path: string) => sources.get(path) ?? null;
  validated('语言文件', () => assertPluginLocales(manifest, read));
  return pluginLocaleReader(manifest, read);
}

/** Every file a method declaration names: its body, its translations and its resources. */
function methodFilePaths(manifest: PluginManifest): string[] {
  return (manifest.methods ?? []).flatMap(method => [...(method.body ? [method.body] : []),
    ...(method.locales ?? []).map(locale => skillTranslationPath(method.skill_id, locale)), ...(method.resources ?? []).map(resource => resource.path)]);
}

/** Whether a verified payload is a code package: it ships the plugin's code where the format puts it. */
export const isCodePayload = (payload: PluginPackagePayload): boolean => payload.files.some(file => file.path === PLUGIN_PACKAGE_FILES.entry);

export function readCodePackage(payload: PluginPackagePayload): CodePackage {
  const manifest = validated('清单', () => parsePluginManifest(payload.manifest));
  if (manifest.kind === 'content') refuse('内容包不带代码');
  const files = new Map(payload.files.map(file => [file.path, Buffer.from(file.content_base64, 'base64')] as const));
  if (files.size !== payload.files.length) refuse('包内文件路径重复');
  const wanted = new Set<string>([PLUGIN_PACKAGE_FILES.manifest, PLUGIN_PACKAGE_FILES.entry, PLUGIN_PACKAGE_FILES.client,
    ...pluginLocaleFilePaths(manifest), ...methodFilePaths(manifest)]);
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

  const skills = readPackagedSkills(manifest.methods ?? [], files);
  if (skills.problems.length) refuseDeclarations(skills.problems);
  return { manifest, localePacks: signedLocalePacks(manifest, files), agentBodies: packagedMethodBodies(manifest.methods ?? [], skills.bodies), code,
    ...(client ? { client } : {}), permissions: {} };
}
