import { sandboxPackageBuildId } from '@molis-ai/molis-work-plugin-sdk';
/**
 * Where the Host keeps the signed packages it installed (the Home's `plugin-packages/`): the package exactly as it was verified and a
 * sandbox plugin's code beside it, written once and read-only. A package is read back with the same checks it was installed with, so
 * an installed plugin runs from bytes whose signature, form and publisher the Host has checked again, not from a record of having checked;
 * a content package whose files no longer match its declarations (a body, a resource's digest) is not read back, and does not run.
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { atomicWriteFileSync, readSnapshotFile } from "@molis-ai/molis-work-storage";
import { join } from 'node:path';
import { pluginErrors, PLUGIN_PACKAGE_FILES, SANDBOX_PACKAGE_FILES, type PluginInstanceRecord, type PluginManifest, type PluginPackageBundle } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { SandboxPluginContract } from '@molis-ai/molis-work-contracts/platform/plugin-sandbox';
import { pluginManifestDigest, verifyPluginPackageSignature } from '@molis-ai/molis-work-plugin-runtime';
import { isCodePackage, isContentPackage, isIntegrationPackage, readKeptPackage, type KeptPackage, type SandboxPackage } from './sandbox-package.js';
import type { InstalledRelease } from './installed-release.js';

/** `ENOENT` is a missing package; any other failure to read a file that should be there is an invalid one. */
const missingOr = (error: unknown, said: string) => (error as { code?: unknown } | null)?.code === 'ENOENT' ? pluginErrors.package_missing(said) : pluginErrors.package_invalid(said);


export const BUNDLE_FILE = 'bundle.json';

/** The code files a package keeps beside its bundle, each as the signed payload has it: what the plugin runs from, and what is checked when it is read back. */
function keptCode(pkg: KeptPackage): Array<readonly [string, Uint8Array]> {
  if (isCodePackage(pkg)) return [[PLUGIN_PACKAGE_FILES.entry, pkg.code], ...(pkg.client ? [[PLUGIN_PACKAGE_FILES.client, pkg.client] as const] : [])];
  return 'entrypoint' in pkg ? [[SANDBOX_PACKAGE_FILES.entrypoint, pkg.entrypoint]] : [];
}
export const sandboxEditionKey = (pluginId: string, keyId: string, version: string) =>
  createHash('sha256').update(JSON.stringify([pluginId, keyId, version])).digest('hex').slice(0, 32);

/**
 * What the Host runs a verified package from: the release. An integration package
 * (BL-530) has no interface and no prompts: its release has none either. A content package has no code and no contract: its release
 * offers no operation, page or prompt, and Plugin Runtime never starts it (declared, not started); its Skills are its methods' bodies.
 */
export function packagedRelease(pkg: KeptPackage, directory: string, publishedAt: string): InstalledRelease {
  const { manifest } = pkg;
  const contract: SandboxPluginContract = isContentPackage(pkg) || isCodePackage(pkg)
    ? { version: 1, pluginId: manifest.plugin_uuid, revision: pluginManifestDigest(manifest), operations: [], entities: [], pages: [], acceptance: [] } : pkg.contract;
  const app: Pick<SandboxPackage, 'parts' | 'nodes' | 'prompts' | 'presentation' | 'ui'> = isContentPackage(pkg) || isCodePackage(pkg) || isIntegrationPackage(pkg)
    ? { parts: [], nodes: [], prompts: [] } : pkg;
  const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  const blueprint = isContentPackage(pkg) ? pkg.blueprint : undefined;
  return {
    // Names this plugin under this publisher: its actions are registered as `generated.<first 8>.<operation>`, so two plugins of one publisher must differ.
    buildId: sandboxPackageBuildId(manifest.plugin_uuid, manifest.publisher.signature), pluginId: manifest.plugin_uuid, version: 1,
    design: { id: contract.revision, title: manifest.name, description: '', rationale: '', journey: [], contract, parts: app.parts, acceptance: [],
      ...(app.presentation ? { presentation: app.presentation } : {}), ...(app.ui ? { ui: app.ui } : {}) },
    nodes: app.nodes, manifest: { version: 1, pluginId: contract.pluginId, revision: contract.revision, effects: pkg.permissions },
    directory, bundlePath: join(directory, isCodePackage(pkg) ? PLUGIN_PACKAGE_FILES.entry : SANDBOX_PACKAGE_FILES.entrypoint), packagePath: directory,
    permissions: pkg.permissions, publishedAt, prompts: app.prompts,
    packaged: { manifest, localePacks: pkg.localePacks, ...('agentBodies' in pkg ? { agentBodies: pkg.agentBodies } : {}), ...(blueprint ? { blueprint } : {}),
      ...('entrypoint' in pkg ? { entrypointSha256: sha256(pkg.entrypoint) } : {}),
      ...(isCodePackage(pkg) ? { code: { entrySha256: sha256(pkg.code), ...(pkg.client ? { clientSha256: sha256(pkg.client) } : {}) } } : {}) },
  };
}

export class SandboxPackageStore {
  constructor(private readonly home: string) {}

  private directory(pluginId: string, keyId: string, version: string): string {
    return join(this.home, 'plugin-packages', sandboxEditionKey(pluginId, keyId, version));
  }

  /**
   * Writes a verified package. The same package again changes nothing; other content under the same plugin, publisher and version is refused,
   * except a Skill pack's replacing the installed one (`replaceSkillPack`, user decision 2026-11-28: only the latest stays), which takes its place.
   */
  save(bundle: PluginPackageBundle, pkg: KeptPackage, replaceSkillPack = false): string {
    const { manifest } = pkg, directory = this.directory(manifest.plugin_uuid, manifest.publisher.signature, manifest.version);
    const text = JSON.stringify(bundle);
    const bundlePath = join(directory, BUNDLE_FILE);
    if (lstatSync(bundlePath, { throwIfNoEntry: false })) {
      if (readSnapshotFile(bundlePath, 64 * 1024 * 1024).toString('utf8') === text) return directory;
      if (!replaceSkillPack || !isContentPackage(pkg)) throw pluginErrors.package_invalid('这个版本已经有一份内容不同的包，不能覆盖');
      atomicWriteFileSync(bundlePath, text, { mode: 0o400, durable: true });
      return directory;
    }
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const write = (name: string, content: string | Uint8Array) => {
      atomicWriteFileSync(join(directory, name), typeof content === 'string' ? content : Buffer.from(content), { mode: 0o400, durable: true });
    };
    for (const [name, bytes] of keptCode(pkg)) write(name, bytes);
    write(BUNDLE_FILE, text);
    return directory;
  }

  /** Where this package is kept under its plugin, publisher and version, whether or not it is there yet. */
  keptDirectory(pkg: KeptPackage): string {
    return this.directory(pkg.manifest.plugin_uuid, pkg.manifest.publisher.signature, pkg.manifest.version);
  }

  /** Whether another package than this one is kept under its plugin, publisher and version. */
  keepsOther(bundle: PluginPackageBundle, pkg: KeptPackage): boolean {
    const { manifest } = pkg, bundlePath = join(this.directory(manifest.plugin_uuid, manifest.publisher.signature, manifest.version), BUNDLE_FILE);
    return !!lstatSync(bundlePath, { throwIfNoEntry: false }) && readSnapshotFile(bundlePath, 64 * 1024 * 1024).toString('utf8') !== JSON.stringify(bundle);
  }

  /** Removes a replaced Skill pack's kept package (user decision 2026-11-28: only the latest stays); nothing else is removed from the store. */
  discardReplacedSkillPack(pluginId: string, keyId: string, version: string): void {
    rmSync(this.directory(pluginId, keyId, version), { recursive: true, force: true });
  }

  /**
   * Where the packages kept for a plugin id say they run, if any is kept: a plugin id has one range, whoever signed it and whatever the
   * version (BL-628). Read without the package's checks, as it only refuses the install of another range; a directory it cannot read is not a package of this id.
   */
  scopeOf(pluginId: string, keyId: string): 'home' | 'project' | undefined {
    const root = join(this.home, 'plugin-packages');
    if (!existsSync(root)) return undefined;
    for (const name of readdirSync(root)) {
      const path = join(root, name, BUNDLE_FILE);
      try {
        if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
        const manifest = (JSON.parse(readSnapshotFile(path, 64 * 1024 * 1024).toString('utf8')) as { payload?: { manifest?: { plugin_uuid?: unknown; publisher?: { signature?: unknown }; runtime?: { scope?: unknown } } } }).payload?.manifest;
        // Another publisher's plugin under the same id is another plugin, with its own range (BL-586).
        if (manifest?.plugin_uuid === pluginId && manifest.publisher?.signature === keyId) {
          return manifest.runtime?.scope === 'home' ? 'home' : 'project';
        }
      } catch { /* not a package directory */ }
    }
    return undefined;
  }

  /**
   * When each retained release of this publisher's plugin was kept, read from its bundle without verifying it: display data for the AI
   * kit's 「上次升级」 (capability-pack §4.2), never an installation record. One entry per kept release of this plugin and publisher; a
   * directory it cannot read is skipped, as `scopeOf` does, so a foreign directory cannot fail a listing.
   */
  retainedVersions(pluginId: string, keyId: string): Array<{ version: string; saved_at: string }> {
    const root = join(this.home, 'plugin-packages');
    if (!existsSync(root)) return [];
    const versions: Array<{ version: string; saved_at: string }> = [];
    for (const name of readdirSync(root)) {
      const path = join(root, name, BUNDLE_FILE);
      try {
        if (!lstatSync(path, { throwIfNoEntry: false })) continue;
        const { payload } = JSON.parse(readSnapshotFile(path, 64 * 1024 * 1024).toString('utf8')) as PluginPackageBundle;
        if (payload.manifest.plugin_uuid !== pluginId || payload.manifest.publisher.signature !== keyId) continue;
        versions.push({ version: payload.manifest.version, saved_at: statSync(path).mtime.toISOString() });
      } catch { /* not a package directory this build can read: display data, not a refusal */ }
    }
    return versions;
  }

  /** All retained releases of this publisher's plugin, verified through the same reader as installations; uninstall keeps these bytes. */
  releases(pluginId: string, keyId: string): NonNullable<InstalledRelease['packaged']>[] {
    const root = join(this.home, 'plugin-packages');
    if (!existsSync(root)) return [];
    const releases: NonNullable<InstalledRelease['packaged']>[] = [];
    for (const name of readdirSync(root)) {
      const dir = join(root, name);
      if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
      const path = join(dir, BUNDLE_FILE);
      if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
      const { payload } = JSON.parse(readSnapshotFile(path, 64 * 1024 * 1024).toString('utf8')) as PluginPackageBundle;
      if (payload.manifest.plugin_uuid !== pluginId || payload.manifest.publisher.signature !== keyId) continue;
      releases.push(this.load(pluginId, keyId, payload.manifest.version).packaged!);
    }
    return releases;
  }

  /**
   * Every retained release of one plugin, whoever signed it: the versions a new import of the same source counts up from. A preview is
   * made before the person says which scope it goes to, and must not need this Home's publisher metadata to name the next version
   * (a missing `plugin-publisher.json` is recovered at confirmation, and preview and confirmation must agree on the version).
   */
  releasesOf(pluginId: string): NonNullable<InstalledRelease['packaged']>[] {
    const root = join(this.home, 'plugin-packages');
    if (!existsSync(root)) return [];
    const releases: NonNullable<InstalledRelease['packaged']>[] = [];
    for (const name of readdirSync(root)) {
      const dir = join(root, name);
      if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
      const path = join(dir, BUNDLE_FILE);
      if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
      const { payload } = JSON.parse(readSnapshotFile(path, 64 * 1024 * 1024).toString('utf8')) as PluginPackageBundle;
      if (payload.manifest.plugin_uuid !== pluginId) continue;
      const keyId = payload.manifest.publisher.signature;
      releases.push(this.load(pluginId, keyId, payload.manifest.version).packaged!);
    }
    return releases;
  }

  /** Reads an installed package back, checking it again: its signature, its form, and that it is the package the installation names. */
  /** Offline inspection reads only retained signed bytes and never imports the package or follows symlinks. */
  snapshotManifest(pluginId:string, keyId:string, version:string) {
    return this.snapshotEdition(pluginId, keyId, sandboxEditionKey(pluginId, keyId, version));
  }

  /** An interrupted upgrade keeps the fixed-size edition key even when the signed version string is long. */
  snapshotEdition(pluginId: string, keyId: string, edition: string) {
    if (!/^[0-9a-f]{32}$/u.test(edition)) throw pluginErrors.package_invalid("发行包标识无效");
    const path = join(this.home, "plugin-packages", edition, BUNDLE_FILE);
    if (!lstatSync(path,{throwIfNoEntry:false})) return undefined;
    const {bundle,key_id} = verifyPluginPackageSignature(JSON.parse(readSnapshotFile(path,64 * 1024 * 1024).toString("utf8")));
    const {manifest} = readKeptPackage(bundle.payload);
    if (key_id !== keyId || manifest.plugin_uuid !== pluginId || sandboxEditionKey(pluginId, keyId, manifest.version) !== edition)
      throw pluginErrors.signer_mismatch("留存发行包的身份与安装记录不符");
    return manifest;
  }

  /** The kept release for lifecycle controls. Only a sandbox installation has one. */
  packageForControl(record: PluginInstanceRecord | undefined): InstalledRelease | undefined {
    return record?.execution === 'sandbox' ? this.load(record.plugin_id, record.publisher_signature, record.version) : undefined;
  }

  /**
   * The Manifest an installation was installed with: its kept, signed bundle's, and only when that Manifest's digest is the installation's.
   * Undefined when the bundle is not there or does not verify: what owns a library is then unproven, and its library is kept (BL-915).
   */
  installedManifest(record: Pick<PluginInstanceRecord, 'plugin_id' | 'publisher_signature' | 'version' | 'manifest_digest'>): PluginManifest | undefined {
    let manifest: PluginManifest | undefined;
    try { manifest = this.snapshotManifest(record.plugin_id, record.publisher_signature, record.version); } catch { return undefined; }
    return manifest && pluginManifestDigest(manifest) === record.manifest_digest ? manifest : undefined;
  }

  private envelope(value: unknown, pluginId: string, keyId: string, version: string) {
    const { bundle, key_id } = verifyPluginPackageSignature(value);
    const { manifest } = bundle.payload;
    if (key_id !== keyId || manifest.plugin_uuid !== pluginId || manifest.version !== version)
      throw pluginErrors.signer_mismatch('签名包与安装记录不符');
    return { bundle, pkg: readKeptPackage(bundle.payload) };
  }

  private readEnvelope(directory: string, pluginId: string, keyId: string, version: string) {
    let text: string;
    try { text = readSnapshotFile(join(directory, BUNDLE_FILE), 64 * 1024 * 1024).toString('utf8'); }
    catch (error) { throw missingOr(error, '找不到已安装的插件包：' + pluginId + ' ' + version); }
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { throw pluginErrors.package_invalid('已存的插件包读不出来：' + pluginId + ' ' + version); }
    return this.envelope(raw, pluginId, keyId, version);
  }

  /** Restore the snapshot of the current installation under the original signing key and Manifest digest. */
  repair(record: PluginInstanceRecord, replacement?: unknown): void {
    const { plugin_id: id, publisher_signature: key, publisher_id: publisher, version } = record;
    const directory = this.directory(id, key, version);
    for (const path of [join(this.home, 'plugin-packages'), directory]) {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw pluginErrors.package_invalid('插件包的留存位置无效');
    }
    const exact = (item: ReturnType<SandboxPackageStore['envelope']>) => {
      if (item.pkg.manifest.publisher.publisher_id !== publisher || pluginManifestDigest(item.pkg.manifest) !== record.manifest_digest)
        throw pluginErrors.package_invalid('插件包内容与原安装不符');
      return item;
    };
    let kept: ReturnType<SandboxPackageStore['envelope']> | undefined;
    try { kept = exact(this.readEnvelope(directory, id, key, version)); }
    catch (error) { if (replacement === undefined) throw error; }
    const source = replacement === undefined ? kept! : exact(this.envelope(replacement, id, key, version));
    if (kept && source.bundle.signature?.value_base64 !== kept.bundle.signature?.value_base64)
      throw pluginErrors.package_invalid('请选择本次安装使用的原签名包');
    for (const [name, bytes] of keptCode(source.pkg)) atomicWriteFileSync(join(directory, name), Buffer.from(bytes), { mode: 0o400, durable: true });
    if (!kept) atomicWriteFileSync(join(directory, BUNDLE_FILE), JSON.stringify(source.bundle), { mode: 0o400, durable: true });
  }

  private read(pluginId: string, keyId: string, version: string) {
    const directory = this.directory(pluginId, keyId, version);
    const { pkg, bundle } = this.readEnvelope(directory, pluginId, keyId, version);
    for (const [name, bytes] of keptCode(pkg)) {
      let kept: Buffer;
      try { kept = readSnapshotFile(join(directory, name), bytes.length + 1); } catch (error) { throw missingOr(error, '找不到已安装插件的代码：' + pluginId + ' ' + version); }
      if (!kept.equals(Buffer.from(bytes))) throw pluginErrors.package_invalid('已存的插件代码被改过：' + pluginId + ' ' + version);
    }
    return { pkg, bundle, directory };
  }

  /** The kept bundle's text exactly as written, after the same checks as a load: what 「导出这个包」 hands out, never re-signed (capability-pack §4.9). */
  keptText(pluginId: string, keyId: string, version: string): string {
    const { directory } = this.read(pluginId, keyId, version);
    return readSnapshotFile(join(directory, BUNDLE_FILE), 64 * 1024 * 1024).toString('utf8');
  }

  load(pluginId: string, keyId: string, version: string): InstalledRelease {
    const { pkg, directory } = this.read(pluginId, keyId, version);
    return packagedRelease(pkg, directory, statSync(join(directory, BUNDLE_FILE)).mtime.toISOString());
  }

  /** SKC-09: only a declared resource from the currently verified signed package, never a filesystem path from the caller. */
  skillResource(pluginId: string, keyId: string, version: string, skillId: string, resourcePath: string): Uint8Array {
    const { pkg, bundle } = this.read(pluginId, keyId, version);
    const declaration = pkg.manifest.methods?.find(skill => skill.skill_id === skillId)?.resources?.find(resource => resource.path === resourcePath);
    if (!declaration) throw pluginErrors.package_invalid("技能没有声明这个附带文件");
    const file = bundle.payload.files.find(item => item.path === resourcePath);
    if (!file) throw pluginErrors.package_invalid("技能的附带文件缺失");
    return Buffer.from(file.content_base64, "base64");
  }
}
