/**
 * Reads a verified package into what the Host keeps and installs, by its code entrypoints: a content package through the SDK's
 * `parseContentPackage` (every declared file there, nothing else, each path inside the package, each resource's size and digest as
 * declared), any other as a code package (`code-package.ts`). One install path for both:
 * the same package checks before, the same preview and confirmation after. It writes nothing; a package that does not fit stops here
 * with `plugin.declaration_invalid`.
 */
import { declaresOnly, pluginErrors, type PluginManifest, type PluginAgentBody, type PluginPackagePayload } from '@molis-ai/molis-work-contracts/platform/plugin';
import { parseContentPackage, regexPatternSafetyProblem, type ContentPackage } from '@molis-ai/molis-work-plugin-sdk';
import { pluginLocaleReader, type PluginLocaleReader } from '@molis-ai/molis-work-plugin-runtime';
import { packagedMethodBodies } from './packaged-method-bodies.js';
import { readCodePackage, type CodePackage } from './code-package.js';

const refuse = (detail: string): never => { throw pluginErrors.declaration_invalid('插件包：' + detail); };

const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

const MAX_MANIFEST_PATTERN_DEFAULT_CHARS = 512;

/**
 * Linear-time structural guard against catastrophic backtracking (ReDoS) before untrusted package manifests reach
 * `new RegExp(...)` during manifest parsing (`Q-cf2-04`).
 */
export function assertSafeRegexPattern(source: string, label: string): void {
  const problem = typeof source === 'string' ? regexPatternSafetyProblem(source) : '正则表达式长度超过安全上限';
  if (problem) refuse(`${label} 的${problem}`);
}

/** Inspect untrusted manifest connection_services / schema regex declarations before `parsePluginManifest` compiles them (`Q-cf2-04`). */
export function assertSafeManifestPatterns(rawManifest: unknown): void {
  if (!plain(rawManifest)) return;
  const services = Array.isArray(rawManifest.connection_services) ? rawManifest.connection_services : [];
  for (const service of services) {
    if (!plain(service)) continue;
    const auth = plain(service.auth) ? service.auth : null;
    const methods = auth && Array.isArray(auth.methods) ? auth.methods : [];
    for (const method of methods) {
      if (!plain(method)) continue;
      if (plain(method.endpoint_pattern) && typeof method.endpoint_pattern.source === 'string') {
        assertSafeRegexPattern(method.endpoint_pattern.source, 'endpoint_pattern');
      }
      const settings = Array.isArray(method.settings) ? method.settings : [];
      for (const setting of settings) {
        if (!plain(setting)) continue;
        if (typeof setting.pattern === 'string') {
          assertSafeRegexPattern(setting.pattern, `setting ${String(setting.key ?? '')}`);
          if (typeof setting.default === 'string' && setting.default.length > MAX_MANIFEST_PATTERN_DEFAULT_CHARS) {
            refuse(`setting ${String(setting.key ?? '')} 默认值超过安全上限`);
          }
        }
      }
      const contexts = Array.isArray(method.context) ? method.context : [];
      for (const entry of contexts) {
        if (!plain(entry) || !plain(entry.pick)) continue;
        if (typeof entry.pick.pattern === 'string') {
          assertSafeRegexPattern(entry.pick.pattern, `context ${String(entry.key ?? '')}`);
        }
      }
      const checkKeeps = (keeps: unknown, scope: string) => {
        if (!Array.isArray(keeps)) return;
        for (const keep of keeps) {
          if (!plain(keep) || !plain(keep.check)) continue;
          if (typeof keep.check.pattern === 'string') {
            assertSafeRegexPattern(keep.check.pattern, `${scope} ${String(keep.key ?? '')}`);
          }
        }
      };
      checkKeeps(method.token_keep, 'token_keep');
      if (plain(method.identity)) checkKeeps(method.identity.keep, 'identity.keep');
    }
  }
}


/**
 * A content package as the Host keeps it (specs/skill-packs/contract-design.md §3): the Manifest of a plugin with only declarations and
 * each declared Skill with the body its package ships. No code, and it asks for nothing.
 */
export interface ContentKeptPackage {
  readonly manifest: PluginManifest;
  readonly blueprint?: ContentPackage["blueprint"];
  readonly localePacks: PluginLocaleReader | null;
  readonly agentBodies: PluginAgentBody[];
}

/** Every package the Host keeps and installs: a code package or a content package. */
export type KeptPackage = CodePackage | ContentKeptPackage;
export const isContentPackage = (pkg: KeptPackage): pkg is ContentKeptPackage => declaresOnly(pkg.manifest);
export const isCodePackage = (pkg: KeptPackage): pkg is CodePackage => 'code' in pkg;

export function readKeptPackage(payload: PluginPackagePayload): KeptPackage {
  assertSafeManifestPatterns(payload.manifest);
  if (!declaresOnly(payload.manifest)) return readCodePackage(payload);
  const { manifest, skills, blueprint, locale_files } = parseContentPackage(payload);
  const localePacks = pluginLocaleReader(manifest, path => locale_files?.[path] ?? null);
  return { manifest, localePacks, agentBodies: packagedMethodBodies(manifest.methods ?? [], skills), ...(blueprint ? { blueprint } : {}) };
}
