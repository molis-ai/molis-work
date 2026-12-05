import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFileSync, readSnapshotFile, resolveHomeDirectory } from '@molis-ai/molis-work-storage';
import { pluginErrors, PLUGIN_PACKAGE_FILES, type PluginInstanceRecord, type PluginManifest, type PluginPackageBundle } from '@molis-ai/molis-work-contracts/platform/plugin';
import { isPluginUuid } from '@molis-ai/molis-work-contracts/platform/plugin-identity';
import { parsePluginPackage, pluginPackageDigest, pluginManifestDigest, SqlitePluginRuntimeRepository } from '@molis-ai/molis-work-plugin-runtime';
import { isCodePackage, isContentPackage, readKeptPackage, type KeptPackage } from './plugin-package.js';
import type { InstalledRelease } from './installed-release.js';
import { withReadOnlyHomePluginStore } from './home-plugin-store.js';

export const BUNDLE_FILE = 'bundle.json';
const missingOr = (error: unknown, message: string) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
  ? pluginErrors.package_missing(message) : pluginErrors.package_invalid(message);

function keptCode(pkg: KeptPackage): Array<readonly [string, Uint8Array]> {
  if (!isCodePackage(pkg)) return [];
  return [[PLUGIN_PACKAGE_FILES.entry, pkg.code], ...(pkg.client ? [[PLUGIN_PACKAGE_FILES.client, pkg.client] as const] : [])];
}
export function packagedRelease(pkg: KeptPackage, directory: string, publishedAt: string, digest: string): InstalledRelease {
  const { manifest } = pkg;
  const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  return {
    pluginId: manifest.plugin_uuid, directory, publishedAt, digest,
    packaged: { manifest, localePacks: pkg.localePacks, ...('agentBodies' in pkg ? { agentBodies: pkg.agentBodies } : {}),
      ...(isContentPackage(pkg) && pkg.blueprint ? { blueprint: pkg.blueprint } : {}),
      ...(isCodePackage(pkg) ? { code: { entrySha256: sha256(pkg.code), ...(pkg.client ? { clientSha256: sha256(pkg.client) } : {}) } } : {}) },
  };
}

/** One UUID owns a directory. Its installation row selects the approved bytes.
 * The previous bytes stay readable until the replacement has finished or rolled back. */
const pending = new Map<string, Promise<void>>();
export class PluginPackageStore {
  async withInstallation<T>(id: string, apply: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([this.home, id]);
    const previous = pending.get(key);
    let done!: () => void;
    const next = new Promise<void>(resolve => { done = resolve; });
    pending.set(key, next);
    try { await previous; return await apply(); }
    finally { done(); if (pending.get(key) === next) pending.delete(key); }
  }

  private readonly home: string;
  constructor(home: string) { this.home = resolveHomeDirectory(home); }

  record(id: string): PluginInstanceRecord | null {
    return withReadOnlyHomePluginStore(this.home, db => new SqlitePluginRuntimeRepository(db).get(id)) ?? null;
  }

  private directory(id: string, digest: string): string {
    if (!isPluginUuid(id) || !/^[0-9a-f]{64}$/u.test(digest)) throw pluginErrors.package_invalid('无效的插件 UUID 或内容摘要');
    const root = join(this.home, 'plugin-packages'), owner = join(root, id), directory = join(owner, digest);
    for (const path of [root, owner, directory]) {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw pluginErrors.package_invalid('插件包的留存位置无效');
    }
    return directory;
  }

  save(bundle: PluginPackageBundle, pkg: KeptPackage): InstalledRelease {
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    const digest = pluginPackageDigest(bundle.payload), id = pkg.manifest.plugin_uuid, directory = this.directory(id, digest);
    const fresh = !lstatSync(directory, { throwIfNoEntry: false });
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      for (const [name, bytes] of keptCode(pkg)) atomicWriteFileSync(join(directory, name), Buffer.from(bytes), { mode: 0o400, durable: true });
      atomicWriteFileSync(join(directory, BUNDLE_FILE), JSON.stringify(bundle), { mode: 0o400, durable: true });
      return packagedRelease(pkg, directory, statSync(join(directory, BUNDLE_FILE)).mtime.toISOString(), digest);
    } catch (error) {
      if (fresh) this.discard(id, digest);
      throw error;
    }
  }

  discard(id: string, digest: string): void {
    rmSync(this.directory(id, digest), { recursive: true, force: true });
  }

  private envelope(value: unknown, id: string, digest: string) {
    const bundle = parsePluginPackage(value);
    if (bundle.payload.manifest.plugin_uuid !== id || pluginPackageDigest(bundle.payload) !== digest) throw pluginErrors.package_invalid('插件包内容与原安装不符');
    return { bundle, pkg: readKeptPackage(bundle.payload) };
  }

  private read(id: string, digest: string, checkCode = true) {
    const directory = this.directory(id, digest);
    let bytes: Buffer;
    try { bytes = readSnapshotFile(join(directory, BUNDLE_FILE), 64 * 1024 * 1024); }
    catch (error) { throw missingOr(error, '找不到已安装的插件包'); }
    let raw: unknown;
    try { raw = JSON.parse(bytes.toString('utf8')); } catch { throw pluginErrors.package_invalid('留存包无法解析'); }
    const { bundle, pkg } = this.envelope(raw, id, digest);
    if (checkCode) for (const [name, expected] of keptCode(pkg)) {
      let actual: Buffer;
      try { actual = readSnapshotFile(join(directory, name), expected.length + 1); }
      catch (error) { throw missingOr(error, '无法读取已安装插件的代码'); }
      if (!actual.equals(Buffer.from(expected))) throw pluginErrors.package_invalid('留存代码与安装包不符');
    }
    return { pkg, bundle, directory };
  }

  load(id: string, digest = this.record(id)?.package_digest): InstalledRelease {
    if (!digest) throw pluginErrors.package_missing('找不到已安装的插件包');
    const { pkg, directory } = this.read(id, digest);
    return packagedRelease(pkg, directory, statSync(join(directory, BUNDLE_FILE)).mtime.toISOString(), digest);
  }

  releasesOf(id: string): NonNullable<InstalledRelease['packaged']>[] {
    const digest = this.record(id)?.package_digest;
    return digest ? [this.load(id, digest).packaged] : [];
  }

  retainedVersions(id: string): Array<{ version: string; saved_at: string }> {
    const record = this.record(id);
    if (!record?.package_digest) return [];
    const { packaged, publishedAt } = this.load(id, record.package_digest);
    return [{ version: packaged.manifest.version, saved_at: publishedAt }];
  }

  packageForControl(record: PluginInstanceRecord | undefined): InstalledRelease | undefined {
    return record?.package_digest ? this.load(record.plugin_id, record.package_digest) : undefined;
  }

  installedManifest(record: Pick<PluginInstanceRecord, 'plugin_id' | 'package_digest' | 'manifest_digest'>): PluginManifest | undefined {
    if (!record.package_digest) return;
    try {
      const { pkg } = this.read(record.plugin_id, record.package_digest, false);
      if (pluginManifestDigest(pkg.manifest) === record.manifest_digest) return pkg.manifest;
    } catch { /* A damaged or missing package cannot establish library ownership. */ }
    return undefined;
  }

  repair(record: PluginInstanceRecord, replacement?: unknown): void {
    const { plugin_id: id, package_digest: digest } = record;
    if (!digest) throw pluginErrors.package_invalid('这项安装没有留存包');
    const source = replacement === undefined ? this.read(id, digest, false) : this.envelope(replacement, id, digest);
    this.save(source.bundle, source.pkg);
  }

  keptText(id: string, digest: string | undefined): string {
    if (!digest) throw pluginErrors.package_missing('找不到已安装的插件包');
    return JSON.stringify(this.read(id, digest).bundle);
  }

  skillResource(pluginId: string, skillId: string, resourcePath: string): Uint8Array {
    const digest = this.record(pluginId)?.package_digest;
    if (!digest) throw pluginErrors.package_missing('找不到已安装的插件包');
    const { pkg, bundle } = this.read(pluginId, digest);
    const declaration = pkg.manifest.methods?.find(skill => skill.skill_id === skillId)?.resources?.find(resource => resource.path === resourcePath);
    if (!declaration) throw pluginErrors.package_invalid("技能没有声明这个附带文件");
    const file = bundle.payload.files.find(item => item.path === resourcePath);
    if (!file) throw pluginErrors.package_invalid("技能的附带文件缺失");
    return Buffer.from(file.content_base64, "base64");
  }
}
