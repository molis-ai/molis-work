import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, rmSync, statSync, type BigIntStats } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFileSync, readSnapshotFile, resolveHomeDirectory } from '@molis-ai/molis-work-storage';
import { pluginErrors, PLUGIN_PACKAGE_FILES, type PluginInstanceRecord, type PluginManifest, type PluginPackageBundle } from '@molis-ai/molis-work-contracts/platform/plugin';
import { isPluginUuid } from '@molis-ai/molis-work-contracts/platform/plugin-identity';
import { parsePluginPackage, pluginPackageDigest, pluginManifestDigest } from '@molis-ai/molis-work-plugin-runtime';
import { isCodePackage, isContentPackage, readKeptPackage, type KeptPackage } from './plugin-package.js';
import type { InstalledRelease } from './installed-release.js';
import { pluginInstallRecords } from './plugin-install-records.js';
import { withReadOnlyHomePluginStore } from './home-plugin-store.js';

export const BUNDLE_FILE = 'bundle.json';
type StoredPackageIdentity = Pick<PluginInstanceRecord, 'plugin_id' | 'package_digest' | 'manifest_digest'>;
const missingOr = (error: unknown, message: string) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
  ? pluginErrors.package_missing(message, { key: 'workbench.plugin-package.error.missing' }) : pluginErrors.package_invalid(message, { key: 'common.error.invalid' });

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
      ...(isCodePackage(pkg) && pkg.agentSkillBodies ? { agentSkillBodies: pkg.agentSkillBodies } : {}),
      ...('promptBodies' in pkg ? { promptBodies: pkg.promptBodies } : {}),
      ...(isContentPackage(pkg) && pkg.blueprint ? { blueprint: pkg.blueprint } : {}),
      ...(isCodePackage(pkg) && pkg.iconDataUris ? { iconDataUris: pkg.iconDataUris } : {}),
      ...(isCodePackage(pkg) ? { code: { entrySha256: sha256(pkg.code), ...(pkg.client ? { clientSha256: sha256(pkg.client) } : {}) } } : {}) },
  };
}

/**
 * A kept package as last read and checked, by its bundle file's path, while that file stays the same file (B-03 ③): every read still
 * looks at the files themselves (`lstat`) and reads, parses and checks them again only when one changed. A package is only ever written
 * by rename (a new file) or removed, so a replacement, a repair or a removal is seen by the very next read (C-09); a file that fails a
 * check is never kept. `code` is the identity of the code files the last full check compared against the bundle.
 */
interface CheckedPackage { readonly identity: string; readonly bundle: PluginPackageBundle; readonly pkg: KeptPackage; code?: string }
const checkedPackages = new Map<string, CheckedPackage>();
const fileIdentity = (stats: BigIntStats) => [stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs].join(':');
/** A regular file's identity, before it is read: a change after this read is seen by the next one. */
function identityOf(file: string, message: string): { identity: string; stats: BigIntStats } {
  let stats: BigIntStats;
  try { stats = lstatSync(file, { bigint: true }); } catch (error) { throw missingOr(error, message); }
  if (!stats.isFile()) throw pluginErrors.package_invalid(message, { key: 'common.error.invalid' });
  return { identity: fileIdentity(stats), stats };
}
/** Shared by every reader of the same file, so nobody may change it. Code bytes are compared, never handed out to be changed. */
function frozen<T>(value: T): T {
  if (value && typeof value === 'object' && !ArrayBuffer.isView(value) && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) frozen(child);
  }
  return value;
}

/**
 * A folder of kept packages, one `<plugin_uuid>/<package_digest>/` per release holding the bundle and its extracted code: the Home's
 * `plugin-packages/`, and the application's preinstalled packages (`preinstalled-packages.ts`), which the build writes with this same code.
 * Every read checks the bundle against its UUID and digest and the extracted code against the bundle.
 */
export class PackageFolder {
  constructor(readonly root: string) {}

  directory(id: string, digest: string): string {
    if (!isPluginUuid(id) || !/^[0-9a-f]{64}$/u.test(digest)) throw pluginErrors.package_invalid('Invalid plugin UUID or package digest', { key: 'common.error.invalid' });
    const owner = join(this.root, id), directory = join(owner, digest);
    for (const path of [this.root, owner, directory]) {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw pluginErrors.package_invalid('Package storage path is not a directory', { key: 'common.error.invalid' });
    }
    return directory;
  }

  save(bundle: PluginPackageBundle, pkg: KeptPackage): InstalledRelease {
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
    const directory = this.directory(id, digest);
    checkedPackages.delete(join(directory, BUNDLE_FILE));
    rmSync(directory, { recursive: true, force: true });
  }

  envelope(value: unknown, id: string, digest: string) {
    const bundle = parsePluginPackage(value);
    if (bundle.payload.manifest.plugin_uuid !== id || pluginPackageDigest(bundle.payload) !== digest) throw pluginErrors.package_invalid('Package identity or digest differs from the installation', { key: 'common.error.invalid' });
    return { bundle, pkg: readKeptPackage(bundle.payload) };
  }

  read(id: string, digest: string, checkCode = true) {
    const directory = this.directory(id, digest), file = join(directory, BUNDLE_FILE);
    let checked = checkedPackages.get(file), current: ReturnType<typeof identityOf>;
    try { current = identityOf(file, 'Cannot read the installed plugin package'); } catch (error) { checkedPackages.delete(file); throw error; }
    const { identity, stats } = current;
    if (checked?.identity !== identity) {
      checkedPackages.delete(file);
      let bytes: Buffer;
      try { bytes = readSnapshotFile(file, 64 * 1024 * 1024); }
      catch (error) { throw missingOr(error, 'Cannot read the installed plugin package'); }
      let raw: unknown;
      try { raw = JSON.parse(bytes.toString('utf8')); } catch { throw pluginErrors.package_invalid('Stored package is not valid JSON', { key: 'common.error.invalid' }); }
      const { bundle, pkg } = this.envelope(raw, id, digest);
      checked = { identity, bundle: frozen(bundle), pkg: frozen(pkg) };
      checkedPackages.set(file, checked);
    }
    const { bundle, pkg } = checked;
    if (checkCode) {
      const files = keptCode(pkg).map(([name, expected]) => ({ path: join(directory, name), expected, ...identityOf(join(directory, name), 'Cannot read the installed plugin code') }));
      const code = files.map(item => item.identity).join('|');
      if (checked.code !== code) {
        checked.code = undefined;
        for (const { path, expected } of files) {
          let actual: Buffer;
          try { actual = readSnapshotFile(path, expected.length + 1); }
          catch (error) { throw missingOr(error, 'Cannot read the installed plugin code'); }
          if (!actual.equals(Buffer.from(expected))) throw pluginErrors.package_invalid('Installed code differs from the stored package', { key: 'common.error.invalid' });
        }
        checked.code = code;
      }
    }
    return { pkg, bundle, directory, publishedAt: stats.mtime.toISOString() };
  }

  load(id: string, digest: string): InstalledRelease {
    const { pkg, directory, publishedAt } = this.read(id, digest);
    return packagedRelease(pkg, directory, publishedAt, digest);
  }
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
  private readonly folder: PackageFolder;
  constructor(home: string) {
    this.home = resolveHomeDirectory(home);
    this.folder = new PackageFolder(join(this.home, 'plugin-packages'));
  }

  record(id: string): PluginInstanceRecord | null {
    return withReadOnlyHomePluginStore(this.home, db => pluginInstallRecords(db).get(id)) ?? null;
  }

  save(bundle: PluginPackageBundle, pkg: KeptPackage): InstalledRelease {
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    return this.folder.save(bundle, pkg);
  }

  discard(id: string, digest: string): void { this.folder.discard(id, digest); }

  private envelope(value: unknown, id: string, digest: string) { return this.folder.envelope(value, id, digest); }

  private read(id: string, digest: string, checkCode = true) { return this.folder.read(id, digest, checkCode); }

  load(id: string, digest = this.record(id)?.package_digest): InstalledRelease {
    if (!digest) throw pluginErrors.package_missing('Installed plugin package not found', { key: 'workbench.plugin-package.error.missing' });
    return this.folder.load(id, digest);
  }

  releasesOf(id: string): NonNullable<InstalledRelease['packaged']>[] {
    const digest = this.record(id)?.package_digest;
    return digest ? [this.load(id, digest).packaged] : [];
  }

  packageForControl(record: PluginInstanceRecord | undefined): InstalledRelease | undefined {
    return record?.package_digest ? this.load(record.plugin_id, record.package_digest) : undefined;
  }

  /** Public declarations and words come from the same verified package, even before its activation exists. */
  installedDeclaration(record: StoredPackageIdentity): Pick<KeptPackage, 'manifest' | 'localePacks'> | undefined {
    if (!record.package_digest) return;
    try {
      const { pkg } = this.read(record.plugin_id, record.package_digest, false);
      if (pluginManifestDigest(pkg.manifest) === record.manifest_digest) return { manifest: pkg.manifest, localePacks: pkg.localePacks };
    } catch { /* A damaged or missing package cannot establish library ownership. */ }
    return undefined;
  }

  installedManifest(record: StoredPackageIdentity): PluginManifest | undefined {
    return this.installedDeclaration(record)?.manifest;
  }

  repair(record: PluginInstanceRecord, replacement?: unknown): void {
    const { plugin_id: id, package_digest: digest } = record;
    if (!digest) throw pluginErrors.package_invalid('Installation has no stored package', { key: 'workbench.plugin-package.error.missing' });
    const source = replacement === undefined ? this.read(id, digest, false) : this.envelope(replacement, id, digest);
    this.save(source.bundle, source.pkg);
  }

  keptText(id: string, digest: string | undefined): string {
    if (!digest) throw pluginErrors.package_missing('Installed plugin package not found', { key: 'workbench.plugin-package.error.missing' });
    return JSON.stringify(this.read(id, digest).bundle);
  }

  skillResource(pluginId: string, skillId: string, resourcePath: string): Uint8Array {
    const digest = this.record(pluginId)?.package_digest;
    if (!digest) throw pluginErrors.package_missing('Installed plugin package not found', { key: 'workbench.plugin-package.error.missing' });
    const { pkg, bundle } = this.read(pluginId, digest);
    const declaration = pkg.manifest.methods?.find(skill => skill.skill_id === skillId)?.resources?.find(resource => resource.path === resourcePath);
    if (!declaration) throw pluginErrors.package_invalid("Skill resource is not declared", { key: "common.error.invalid" });
    const file = bundle.payload.files.find(item => item.path === resourcePath);
    if (!file) throw pluginErrors.package_invalid("Declared skill resource is missing from the package", { key: "common.error.invalid" });
    return Buffer.from(file.content_base64, "base64");
  }
}
