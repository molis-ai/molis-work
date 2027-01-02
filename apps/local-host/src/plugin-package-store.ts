import { sha256Hex } from '@molis-ai/molis-work-plugin-sdk/digest';
import { lstatSync, mkdirSync, readdirSync, rmSync, statSync, type BigIntStats } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFileSync, readSnapshotFile, resolveHomeDirectory } from '@molis-ai/molis-work-storage';
import { pluginErrors, PLUGIN_PACKAGE_FILES, type PluginInstanceRecord, type PluginManifest, type PluginPackageBundle } from '@molis-ai/molis-work-contracts/platform/plugin';
import { isPluginUuid } from '@molis-ai/molis-work-contracts/platform/plugin-identity';
import { parsePluginPackage, pluginPackageDigest, pluginManifestDigest } from '@molis-ai/molis-work-plugin-runtime';
import { isCodePackage, isContentPackage, readKeptPackage, type KeptPackage } from './plugin-package.js';
import type { InstalledRelease } from './installed-release.js';
import { pluginInstallRecords } from './plugin-install-records.js';
import { withReadOnlyHomePluginStore } from './home-plugin-store.js';
import { isListedPackageDigest, preinstalledEntryOf, preinstalledFile, preinstalledPackageOf, preinstalledRelease } from './preinstalled-packages.js';

export const BUNDLE_FILE = 'bundle.json';
type StoredPackageIdentity = Pick<PluginInstanceRecord, 'plugin_id' | 'package_digest' | 'manifest_digest' | 'package_source'>;
const missingOr = (error: unknown, message: string) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
  ? pluginErrors.package_missing(message, { key: 'workbench.plugin-package.error.missing' }) : pluginErrors.package_invalid(message, { key: 'common.error.invalid' });

function keptCode(pkg: KeptPackage): Array<readonly [string, Uint8Array]> {
  if (!isCodePackage(pkg)) return [];
  return [[PLUGIN_PACKAGE_FILES.entry, pkg.code], ...(pkg.client ? [[PLUGIN_PACKAGE_FILES.client, pkg.client] as const] : []),
    ...(pkg.style ? [[PLUGIN_PACKAGE_FILES.style, pkg.style] as const] : [])];
}
export function packagedRelease(pkg: KeptPackage, directory: string, publishedAt: string, digest: string): InstalledRelease {
  const { manifest } = pkg;
  return {
    pluginId: manifest.plugin_uuid, directory, publishedAt, digest,
    packaged: { manifest, localePacks: pkg.localePacks, ...('agentBodies' in pkg ? { agentBodies: pkg.agentBodies } : {}),
      ...('promptBodies' in pkg ? { promptBodies: pkg.promptBodies } : {}),
      ...(isContentPackage(pkg) && pkg.blueprint ? { blueprint: pkg.blueprint } : {}),
      ...(isCodePackage(pkg) && pkg.iconDataUris ? { iconDataUris: pkg.iconDataUris } : {}),
      ...(isCodePackage(pkg) ? { code: { entrySha256: sha256Hex(pkg.code), ...(pkg.client ? { clientSha256: sha256Hex(pkg.client) } : {}),
        ...(pkg.style ? { styleSha256: sha256Hex(pkg.style) } : {}) } } : {}) },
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

const listedRefusal = () => pluginErrors.package_invalid('A preinstalled package is part of the application', { key: 'workbench.plugin-package.error.preinstalled' });

/**
 * The package an installation runs, found the one way (129-6): a row running a package the release lists is read from the application's
 * folder (`preinstalledRelease`); any other from the Home's store. A row whose package is in neither fails its plugin alone: a row the
 * release's list installed (`package_source: "release"`) whose package this release no longer lists is withdrawn
 * (`plugin.package_withdrawn`), and its data stays until the person uninstalls it; a Home package that is gone is missing
 * (`plugin.package_missing`). Without a Home (a standalone library) only the application's folder is read.
 */
export function installedPackage(record: Pick<PluginInstanceRecord, 'plugin_id' | 'package_digest' | 'manifest_digest' | 'package_source'>, options: { readonly home?: string } = {}): InstalledRelease {
  const entry = preinstalledEntryOf(record);
  if (entry) return preinstalledRelease(entry);
  // S-75: bytes the release lists are that listed package only for its own UUID and Manifest; a row naming them otherwise runs nothing.
  if (record.package_digest && isListedPackageDigest(record.package_digest)) {
    throw pluginErrors.package_invalid('Listed package bytes under another UUID or Manifest', { key: 'common.error.invalid' });
  }
  if (record.package_digest && record.package_source === 'release') {
    throw pluginErrors.package_withdrawn('The release no longer ships this package', { key: 'workbench.plugin-package.error.withdrawn' });
  }
  if (!record.package_digest || options.home === undefined) throw pluginErrors.package_missing('Installed plugin package not found', { key: 'workbench.plugin-package.error.missing' });
  return new PluginPackageStore(options.home).load(record.plugin_id, record.package_digest);
}

/**
 * The Manifest and words of the package an installation runs, found the one way (`installedPackage`) and read without starting it: none
 * when the package cannot be read or no longer declares the row's Manifest. Without a Home only the application's folder is read.
 */
export function installedDeclaration(record: StoredPackageIdentity, options: { readonly home?: string } = {}): Pick<KeptPackage, 'manifest' | 'localePacks'> | undefined {
  if (!record.package_digest) return undefined;
  // A listed package is read from the application's folder before any Home is opened: a page reads many of them.
  const entry = preinstalledEntryOf(record);
  if (entry) return listedDeclaration(entry);
  return options.home === undefined ? undefined : new PluginPackageStore(options.home).installedDeclaration(record);
}

/** A listed package's declaration, for a row `preinstalledEntryOf` matched to it (UUID, package digest and Manifest digest). */
function listedDeclaration(entry: NonNullable<ReturnType<typeof preinstalledEntryOf>>): Pick<KeptPackage, 'manifest' | 'localePacks'> {
  return { manifest: entry.manifest, localePacks: preinstalledRelease(entry).packaged.localePacks ?? null };
}

interface InstallationLockState {
  activeReaders: number;
  activeWriter: boolean;
  queue: Array<{ readonly mode: 'shared' | 'exclusive'; readonly grant: () => void }>;
}
/**
 * Per-(home, plugin_id) FIFO read-write lock: Home-wide mutations (`confirm`, `restore`, `uninstall`, `repair`) take
 * an exclusive lock, while partition-local switches (`enable`, `disable`) take a shared Home lock plus an exclusive
 * per-partition lock so independent partitions never deadlock each other (S-84) and never interleave with Home mutations.
 */
const installationLocks = new Map<string, InstallationLockState>();
const partitionControlPending = new Map<string, Promise<void>>();

async function withInstallationLock<T>(key: string, mode: 'shared' | 'exclusive', apply: () => Promise<T>): Promise<T> {
  let state = installationLocks.get(key);
  if (!state) {
    state = { activeReaders: 0, activeWriter: false, queue: [] };
    installationLocks.set(key, state);
  }
  const canEnter = mode === 'shared'
    ? !state.activeWriter && state.queue.length === 0
    : !state.activeWriter && state.activeReaders === 0 && state.queue.length === 0;
  if (canEnter) {
    if (mode === 'shared') state.activeReaders++;
    else state.activeWriter = true;
  } else {
    await new Promise<void>(resolve => { state.queue.push({ mode, grant: resolve }); });
  }
  try {
    return await apply();
  } finally {
    if (mode === 'shared') state.activeReaders--;
    else state.activeWriter = false;
    while (state.queue.length > 0) {
      const next = state.queue[0]!;
      if (next.mode === 'exclusive') {
        if (state.activeWriter || state.activeReaders > 0) break;
        state.queue.shift();
        state.activeWriter = true;
        next.grant();
        break;
      }
      if (state.activeWriter) break;
      state.queue.shift();
      state.activeReaders++;
      next.grant();
    }
    if (!state.activeWriter && state.activeReaders === 0 && state.queue.length === 0) {
      installationLocks.delete(key);
    }
  }
}

async function withPartitionControlLock<T>(key: string, apply: () => Promise<T>): Promise<T> {
  const previous = partitionControlPending.get(key);
  let done!: () => void;
  const next = new Promise<void>(resolve => { done = resolve; });
  partitionControlPending.set(key, next);
  try { await previous; return await apply(); }
  finally { done(); if (partitionControlPending.get(key) === next) partitionControlPending.delete(key); }
}

/** One UUID owns a directory. Its installation row selects the approved bytes.
 * The previous bytes stay readable until the replacement has finished or rolled back. */
export class PluginPackageStore {
  async withInstallation<T>(id: string, apply: () => Promise<T>, options?: { readonly partitionId?: string }): Promise<T> {
    const key = JSON.stringify([this.home, id]);
    if (options?.partitionId !== undefined) {
      const partitionKey = JSON.stringify([this.home, id, options.partitionId]);
      return withInstallationLock(key, 'shared', () => withPartitionControlLock(partitionKey, apply));
    }
    return withInstallationLock(key, 'exclusive', apply);
  }

  private readonly home: string;
  constructor(home: string) { this.home = resolveHomeDirectory(home); }

  records(): readonly PluginInstanceRecord[] {
    return withReadOnlyHomePluginStore(this.home, db => pluginInstallRecords(db).list()) ?? [];
  }

  record(id: string): PluginInstanceRecord | null {
    return withReadOnlyHomePluginStore(this.home, db => pluginInstallRecords(db).get(id)) ?? null;
  }

  private directory(id: string, digest: string): string {
    if (!isPluginUuid(id) || !/^[0-9a-f]{64}$/u.test(digest)) throw pluginErrors.package_invalid('Invalid plugin UUID or package digest', { key: 'common.error.invalid' });
    const root = join(this.home, 'plugin-packages'), owner = join(root, id), directory = join(owner, digest);
    for (const path of [root, owner, directory]) {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw pluginErrors.package_invalid('Package storage path is not a directory', { key: 'common.error.invalid' });
    }
    return directory;
  }

  /** Never a listed package: the application's folder is not written, and nothing of it is copied into a Home. */
  save(bundle: PluginPackageBundle, pkg: KeptPackage): InstalledRelease {
    const digest = pluginPackageDigest(bundle.payload), id = pkg.manifest.plugin_uuid;
    if (preinstalledPackageOf(id, digest)) throw listedRefusal();
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    const directory = this.directory(id, digest);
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
    if (preinstalledPackageOf(id, digest)) throw listedRefusal();
    const directory = this.directory(id, digest);
    checkedPackages.delete(join(directory, BUNDLE_FILE));
    rmSync(directory, { recursive: true, force: true });
  }

  /**
   * Lets go of every package of this plugin that its installation neither runs nor goes back to (S-plugin-earlier-version), one that a Host which
   * stopped midway left behind among them. `over`: what was tried and did not stay, or is not to be gone back to. Without a record nothing else is
   * known to be unused. Only for whoever holds the installation (`withInstallation`).
   */
  sweep(id: string, over: readonly (string | undefined)[] = []): void {
    const record = this.record(id), kept = new Set([record?.package_digest, record?.previous?.package_digest]);
    const there = lstatSync(join(this.home, 'plugin-packages', id), { throwIfNoEntry: false })?.isDirectory() ? readdirSync(join(this.home, 'plugin-packages', id)) : [];
    for (const digest of there) if (/^[0-9a-f]{64}$/u.test(digest) && !kept.has(digest) && (record || over.includes(digest))) this.discard(id, digest);
  }

  /** A package the Home keeps, as it was handed in: to install it again. */
  bundleOf(id: string, digest: string): PluginPackageBundle {
    return structuredClone(this.read(id, digest).bundle);
  }

  private envelope(value: unknown, id: string, digest: string) {
    const bundle = parsePluginPackage(value);
    if (bundle.payload.manifest.plugin_uuid !== id || pluginPackageDigest(bundle.payload) !== digest) throw pluginErrors.package_invalid('Package identity or digest differs from the installation', { key: 'common.error.invalid' });
    return { bundle, pkg: readKeptPackage(bundle.payload) };
  }

  private read(id: string, digest: string, checkCode = true) {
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

  /**
   * The package of a UUID: the one with `digest`, or the one its installation row names. A row's package is the release's listed one only when
   * the row's UUID, package digest and Manifest digest are the list's (`preinstalledEntryOf`). Package bytes asked for by digest are the
   * listed package when their (UUID, package digest) are, since a package digest is taken over the package's own Manifest too; the third
   * check is for a row or a definition, which hold their Manifest apart from the bytes.
   */
  load(id: string, digest?: string): InstalledRelease {
    const record = digest === undefined ? this.record(id) : undefined, bytes = digest ?? record?.package_digest;
    if (!bytes) throw pluginErrors.package_missing('Installed plugin package not found', { key: 'workbench.plugin-package.error.missing' });
    const entry = record ? preinstalledEntryOf(record) : preinstalledPackageOf(id, bytes);
    if (entry) return preinstalledRelease(entry);
    const { pkg, directory, publishedAt } = this.read(id, bytes);
    return packagedRelease(pkg, directory, publishedAt, bytes);
  }

  releasesOf(id: string): NonNullable<InstalledRelease['packaged']>[] {
    return this.record(id)?.package_digest ? [this.load(id).packaged] : [];
  }

  packageForControl(record: PluginInstanceRecord | undefined): InstalledRelease | undefined {
    return record?.package_digest ? this.installed(record) : undefined;
  }

  /** The package an installation of this Home runs, found the one way (`installedPackage`). */
  installed(record: Pick<PluginInstanceRecord, 'plugin_id' | 'package_digest' | 'manifest_digest' | 'package_source'>): InstalledRelease {
    return installedPackage(record, { home: this.home });
  }

  /** Public declarations and words come from the same verified package, even before its activation exists. */
  installedDeclaration(record: StoredPackageIdentity): Pick<KeptPackage, 'manifest' | 'localePacks'> | undefined {
    if (!record.package_digest) return;
    const entry = preinstalledEntryOf(record);
    if (entry) return listedDeclaration(entry);
    if (record.package_source === 'release' || isListedPackageDigest(record.package_digest)) return;
    try {
      const { pkg } = this.read(record.plugin_id, record.package_digest, false);
      if (pluginManifestDigest(pkg.manifest) === record.manifest_digest) return { manifest: pkg.manifest, localePacks: pkg.localePacks };
    } catch { /* A damaged or missing package cannot establish library ownership. */ }
    return undefined;
  }

  installedManifest(record: StoredPackageIdentity): PluginManifest | undefined {
    return this.installedDeclaration(record)?.manifest;
  }

  /** What this package declares, where it is the very one the installation runs. */
  declaredBy({ plugin_id, package_digest }: Pick<PluginInstanceRecord, 'plugin_id' | 'package_digest'>, bundle: unknown): PluginManifest | undefined {
    try { return package_digest ? this.envelope(bundle, plugin_id, package_digest).pkg.manifest : undefined; } catch { return undefined; }
  }

  repair(record: PluginInstanceRecord, replacement?: unknown): void {
    const { plugin_id: id, package_digest: digest } = record;
    if (!digest) throw pluginErrors.package_invalid('Installation has no stored package', { key: 'workbench.plugin-package.error.missing' });
    if (preinstalledEntryOf(record)) throw listedRefusal();
    const source = replacement === undefined ? this.read(id, digest, false) : this.envelope(replacement, id, digest);
    this.save(source.bundle, source.pkg);
  }

  keptText(id: string, digest: string | undefined): string {
    if (!digest) throw pluginErrors.package_missing('Installed plugin package not found', { key: 'workbench.plugin-package.error.missing' });
    if (preinstalledPackageOf(id, digest)) throw listedRefusal();
    return JSON.stringify(this.read(id, digest).bundle);
  }

  skillResource(pluginId: string, skillId: string, resourcePath: string): Uint8Array {
    const record = this.record(pluginId), digest = record?.package_digest;
    if (!digest) throw pluginErrors.package_missing('Installed plugin package not found', { key: 'workbench.plugin-package.error.missing' });
    // The row's package is the listed one only when all three of its identity are the list's.
    const entry = preinstalledEntryOf(record);
    if (entry) {
      if (!entry.manifest.methods?.some(skill => skill.skill_id === skillId && skill.resources?.some(resource => resource.path === resourcePath))) {
        throw pluginErrors.package_invalid("Skill resource is not declared", { key: "common.error.invalid" });
      }
      const bytes = preinstalledFile(entry, resourcePath);
      if (!bytes) throw pluginErrors.package_invalid("Declared skill resource is missing from the package", { key: "common.error.invalid" });
      return bytes;
    }
    const { pkg, bundle } = this.read(pluginId, digest);
    const declaration = pkg.manifest.methods?.find(skill => skill.skill_id === skillId)?.resources?.find(resource => resource.path === resourcePath);
    if (!declaration) throw pluginErrors.package_invalid("Skill resource is not declared", { key: "common.error.invalid" });
    const file = bundle.payload.files.find(item => item.path === resourcePath);
    if (!file) throw pluginErrors.package_invalid("Declared skill resource is missing from the package", { key: "common.error.invalid" });
    return Buffer.from(file.content_base64, "base64");
  }
}
