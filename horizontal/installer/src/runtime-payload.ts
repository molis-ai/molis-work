import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { DEFAULT_HOST_PORT, isLocalOnlyHostname, isLocalServiceOrigin, loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import { isPublicAddress } from "@molis-ai/molis-work-contracts/platform/public-address";
import { parseAccountEnvironment } from "@molis-ai/molis-work-service-account";
import { lstatOrNull } from "@molis-ai/molis-work-host-base";
import { installerErrors } from "./errors.js";
import { createRelease } from "./home-release.js";
import type { InstallerHost } from "./installer-host.js";
import { assertFreshRepositoryBuild, collectRuntimeDependencies, copyReleaseEntries, declaredReleaseFileEntries, digestPaths, inspectSource, removedByOverrides } from "./home-source.js";

// ── Desktop self-contained runtime payload ───────────────────────────────────

export interface MolisWorkRuntimePayloadOptions {
  sourceDirectory: string;
  /** A new output directory. Existing outputs are never replaced by this API. */
  destinationDirectory: string;
  /** Desktop tooling verifies download integrity and architecture before calling. */
  nodeExecutablePath: string;
  /** Build outputs only. The signer and its private key never enter the payload. */
  desktopDistribution: { readonly profile: string; readonly bundledPackages?: string; readonly account: unknown; readonly syncOrigin?: string };
}

function validateDistributionSyncOrigin(syncOrigin: string | undefined, expected: string, authOrigin: string): string | undefined {
  if (syncOrigin === undefined || syncOrigin === "") return undefined;
  if (typeof syncOrigin !== "string") throw new Error("Release sync origin is invalid");
  if (expected === "dev") {
    if (syncOrigin === authOrigin || !isLocalServiceOrigin(syncOrigin)) throw new Error("Release sync origin does not match its profile");
    return syncOrigin;
  }
  let parsed: URL;
  try { parsed = new URL(syncOrigin); }
  catch { throw new Error("Release sync origin is invalid"); }
  const bareHost = parsed.hostname.replace(/^\[|\]$/gu, "").replace(/\.+$/u, "");
  const nonPublicIp = isIP(bareHost) !== 0 && !isPublicAddress(bareHost);
  const testDomain = parsed.hostname === "test.molis.ai" || parsed.hostname.endsWith(".test.molis.ai");
  if (
    parsed.origin !== syncOrigin
    || parsed.protocol !== "https:"
    || parsed.origin === authOrigin
    || isLocalOnlyHostname(parsed.hostname)
    || nonPublicIp
    || testDomain !== (expected === "test")
  ) {
    throw new Error("Release sync origin does not match its profile");
  }
  return syncOrigin;
}

/** Packages the same self-contained release used by Home installation, without installing or starting it. */
export async function createMolisWorkRuntimePayload(host: InstallerHost, options: MolisWorkRuntimePayloadOptions): Promise<{ directory: string; version: string }> {
  const destination = path.resolve(options.destinationDirectory);
  if (await lstatOrNull(destination)) throw installerErrors["installer.source.invalid"]("Runtime payload destination exists", { key: "workbench.installer.error.output-exists", args: { path: destination } });
  const nodeExecutable = path.resolve(options.nodeExecutablePath);
  if (!(await lstatOrNull(nodeExecutable))?.isFile()) throw installerErrors["installer.source.invalid"]("Node executable is not a file", { key: "workbench.installer.error.executable-missing", args: { path: nodeExecutable } });
  const distribution = options.desktopDistribution;
  if (typeof distribution?.profile !== "string" || !distribution.profile) {
    throw installerErrors["installer.source.invalid"]("Missing desktopDistribution.profile for runtime payload", { key: "common.error.invalid" });
  }
  const expected = host.accountEnvironmentOf(distribution.profile);
  const account = parseAccountEnvironment(distribution.account);
  const kind = expected === "prod" ? "PRODUCTION" : expected === "test" ? "TEST" : "LOCAL";
  if (account.environmentKind !== kind || account.deliveryMode !== "LIVE" || account.providerMode !== "LIVE"
    || account.productOrigin !== loopbackOrigin(DEFAULT_HOST_PORT))
    throw new Error("Release account configuration does not match its profile");
  const syncOrigin = validateDistributionSyncOrigin(distribution.syncOrigin, expected, account.authOrigin);
  const source = await inspectSource(path.resolve(options.sourceDirectory), undefined);
  source.bundledNodePath = nodeExecutable;
  source.contentDigest = createHash("sha256").update(JSON.stringify({
    source: source.contentDigest,
    node: await digestPaths(path.dirname(nodeExecutable), [path.basename(nodeExecutable)]),
    profile: distribution.profile,
    account,
    syncOrigin,
    bundledPackages: distribution.bundledPackages
      ? await digestPaths(path.dirname(distribution.bundledPackages), [path.basename(distribution.bundledPackages)])
      : null,
  })).digest("hex");
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const temporary = await fs.mkdtemp(path.join(path.dirname(destination), ".molis-work-payload-"));
  try {
    const staged = path.join(temporary, "payload");
    await createRelease(staged, source, source.version);
    const hostDist = path.join(staged, "node_modules", "@molis-ai", "molis-work-app-local-host", "dist");
    await fs.mkdir(hostDist, { recursive: true });
    await fs.writeFile(path.join(hostDist, "selected-release-profile"), distribution.profile + "\n", { flag: "wx" });
    await fs.writeFile(path.join(hostDist, "selected-account-config.json"), JSON.stringify({ account, syncOrigin }), { flag: "wx" });
    if (distribution.bundledPackages) {
      const bundled = path.join(hostDist, "bundled-plugins");
      await fs.rm(bundled, { recursive: true, force: true });
      await fs.cp(distribution.bundledPackages, bundled, { recursive: true });
    }
    await fs.rename(staged, destination);
    return { directory: destination, version: source.version };
  } finally { await fs.rm(temporary, { recursive: true, force: true }); }
}

// ── Portable npm distribution directory ──────────────────────────────────────

interface PackageMetadata {
  name: string;
  version: string;
  files: string[];
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  devDependencies?: Record<string, string>;
  bundledDependencies?: string[];
}

/** A portable npm distribution: bundle local JS packages, install registry/native dependencies on the consumer. */
export async function createMolisWorkNpmPackageDirectory(options: {
  sourceDirectory: string;
  destinationDirectory: string;
  sourceRevision?: string;
}): Promise<{ directory: string; bundledPackages: string[] }> {
  const source = path.resolve(options.sourceDirectory);
  const destination = path.resolve(options.destinationDirectory);
  if (await lstatOrNull(destination)) throw installerErrors["installer.source.invalid"]("npm package destination exists", { key: "workbench.installer.error.output-exists", args: { path: destination } });
  await assertFreshRepositoryBuild(source);
  const root = await readPackage(source);
  const dependencies = await collectRuntimeDependencies(path.join(source, "package.json"), root, await removedByOverrides(source));
  const packages = new Map(await Promise.all(dependencies.map(async item =>
    [item.name, { ...item, metadata: await readPackage(item.directory) }] as const)));
  const bundled = new Set<string>();
  for (const metadata of [root, ...[...packages.values()].map(item => item.metadata)]) {
    for (const [name, spec] of Object.entries({ ...metadata.dependencies, ...metadata.optionalDependencies })) {
      if (spec.startsWith("workspace:") || spec.startsWith("file:")) bundled.add(name);
    }
  }
  const registryDependencies: Record<string, string> = {};
  const optionalDependencies: Record<string, string> = {};
  for (const metadata of [root, ...[...bundled].map(name => packages.get(name)!.metadata)]) {
    for (const [field, output] of [["dependencies", registryDependencies], ["optionalDependencies", optionalDependencies]] as const) {
      for (const name of Object.keys(metadata[field] ?? {})) {
        if (!bundled.has(name)) {
          const dependency = packages.get(name);
          output[name] = dependency?.version ?? metadata[field]![name]!;
        }
      }
    }
  }
  for (const name of Object.keys(registryDependencies)) delete optionalDependencies[name];
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const temporary = await fs.mkdtemp(path.join(path.dirname(destination), ".molis-work-npm-"));
  try {
    const staged = path.join(temporary, "package");
    await copyPackageFiles(source, staged, root);
    await linkAuthorSourceReferences(source, staged, options.sourceRevision);
    for (const name of bundled) {
      const dependency = packages.get(name)!;
      const target = path.join(staged, "node_modules", name);
      await copyPackageFiles(dependency.directory, target, dependency.metadata);
      await writePackage(target, publishMetadata(dependency.metadata, packages));
    }
    const manifest = publishMetadata(root, packages);
    manifest.dependencies = {
      ...registryDependencies,
      ...Object.fromEntries([...bundled].map(name => [name, packages.get(name)!.version])),
    };
    manifest.optionalDependencies = optionalDependencies;
    manifest.bundledDependencies = [...bundled].sort();
    await writePackage(staged, manifest);
    await fs.rename(staged, destination);
    return { directory: destination, bundledPackages: manifest.bundledDependencies };
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

async function readPackage(directory: string): Promise<PackageMetadata> {
  return JSON.parse(await fs.readFile(path.join(directory, "package.json"), "utf8"));
}

function publishMetadata(metadata: PackageMetadata, packages: ReadonlyMap<string, { version: string }>): PackageMetadata {
  const result = { ...metadata };
  delete result.scripts;
  delete result.devDependencies;
  for (const field of ["dependencies", "optionalDependencies"] as const) {
    if (metadata[field]) result[field] = Object.fromEntries(Object.entries(metadata[field]).map(([name, spec]) =>
      [name, spec.startsWith("workspace:") || spec.startsWith("file:") ? packages.get(name)!.version : spec]));
  }
  return result;
}

async function copyPackageFiles(source: string, destination: string, metadata: PackageMetadata): Promise<void> {
  await copyReleaseEntries(source, destination, await declaredReleaseFileEntries(source, metadata));
}

async function writePackage(directory: string, metadata: PackageMetadata): Promise<void> {
  await fs.writeFile(path.join(directory, "package.json"), `${JSON.stringify(metadata, null, 2)}\n`);
}

async function linkAuthorSourceReferences(source: string, staged: string, revision?: string): Promise<void> {
  const directory = path.join(staged, "skills", "molis-plugin-dev");
  const remote = "https://github.com/molis-ai/molis-work";
  const commit = revision && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(revision) ? revision : undefined;
  for (const file of await fs.readdir(directory)) {
    if (!file.endsWith(".md")) continue;
    const filename = path.join(directory, file);
    const original = await fs.readFile(filename, "utf8");
    let markdown = original;
    for (const match of original.matchAll(/\[([^\]\n]+)\]\((\.\.\/[^)\s#]+)(#[^)\s]*)?\)/gu)) {
      const target = path.resolve(directory, match[2]!);
      if (await lstatOrNull(target)) continue;
      const relative = path.relative(staged, target).split(path.sep).join("/");
      const sourceTarget = await fs.stat(path.join(source, relative));
      const urlPath = relative.split("/").map(encodeURIComponent).join("/");
      const reference = commit
        ? `[${match[1]}](${remote}/${sourceTarget.isDirectory() ? "tree" : "blob"}/${commit}/${urlPath}${match[3] ?? ""})`
        : `${match[1]}（源码 \`${relative}\`）`;
      markdown = markdown.replaceAll(match[0], reference);
    }
    if (markdown !== original) await fs.writeFile(filename, markdown);
  }
}
