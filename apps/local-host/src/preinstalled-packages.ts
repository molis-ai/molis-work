/**
 * The plugins this release preinstalls (129-6): standard code packages (`PLUGIN_PACKAGE_FILES`), the format a person installs. The build
 * (`scripts/build-builtin-plugins.mjs`) checks each with the Host's own package reader, then unpacks its files under
 * `dist/preinstalled-plugins/<plugin_uuid>/<package_digest>/` and lists it, with its Manifest, in `preinstalled.json`. They are part of the
 * application, like the Host's own code: the Host reads a file of one when it needs it (its code, one language's words, a body), and never
 * copies one into a Home. The list is the one answer to whether a package is the application's own (S-34, S-75): a UUID, package digest
 * and Manifest digest it names, nothing a Manifest, a package, a caller or a stored record says. The runtime does not check the files
 * under `<uuid>/<digest>/` against the digest: they are trusted as the application's own files are, from the installed application. A Home installs the listed packages like any other
 * (`preinstall-reconcile.ts`); a damaged package fails its own plugin alone.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { declaresOnly, PLUGIN_PACKAGE_FILES, pluginErrors, type PluginDefinition, type PluginInstanceRecord, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { freezeCatalogActions } from "@molis-ai/molis-work-kernel";
import { assertPluginPackagePath, pluginLocaleFilePaths, pluginLocaleReader, pluginManifestDigest, type PluginLocaleRead, type PluginLocaleReader, type PreinstalledPackages } from "@molis-ai/molis-work-plugin-runtime";
import { freezeReleaseManifest } from "@molis-ai/molis-work-plugin-runtime/release-manifest";
import { codePackageFiles, promptBodyPath, readPackagedPrompts, readPackagedSkills, refuseDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { packagedMethodBodies } from "./code-package.js";
import { PREINSTALLED_PLUGINS_DIRECTORY } from "./extension-host/launch.js";
import type { InstalledRelease } from "./installed-release.js";

/** The list of a release's preinstalled packages, beside them in their folder. */
export const PREINSTALLED_LIST_FILE = "preinstalled.json";

/** One package the release preinstalls, as its list names it. */
export interface PreinstalledEntry {
  readonly plugin_uuid: string;
  readonly package_digest: string;
  /** The package's Manifest, the same as its `manifest.json`: reading it here opens no package. */
  readonly manifest: PluginManifest;
  /** The Manifest's digest (`pluginManifestDigest`), computed once by the build so a Host does not compute it at each launch. */
  readonly manifest_digest: string;
  /** The build's check of the Manifest's action schemas (`checkCatalogActionSchemas`), so a Host does not compile them again. */
  readonly checked_schemas: string;
  /**
   * The package's SVG icons as the build read them, sanitized (`C-05`, `svgIconToDataUri`) and keyed by `svg_path`, as an install
   * sanitizes a package's icons when it reads the package (`code-package.ts`).
   */
  readonly icon_data_uris?: Readonly<Record<string, string>>;
}

/** What the Host keeps of a listed package: the list's own check of its schemas is used once, when the Manifest is frozen. */
export type PreinstalledDeclaration = Pick<PreinstalledEntry, "plugin_uuid" | "package_digest" | "manifest" | "manifest_digest" | "icon_data_uris">;

/** The release's list as its file holds it. A build always writes it; a missing list is a broken build, not an empty release. */
function readPreinstalledList(): readonly PreinstalledEntry[] {
  return (JSON.parse(readFileSync(join(PREINSTALLED_PLUGINS_DIRECTORY, PREINSTALLED_LIST_FILE), "utf8")) as { plugins: PreinstalledEntry[] }).plugins;
}

/**
 * The release's list, read once per process: each Manifest frozen with what the build worked out from it (its digest, that it is a valid
 * Manifest, and its check of its action schemas), so a Host computes, checks and compiles none of them again (`freezeReleaseManifest`).
 * Nothing changes it while the process runs; an update is seen by the next launch.
 */
export const PREINSTALLED_LIST: readonly PreinstalledDeclaration[] = readPreinstalledList().map(({ checked_schemas, ...entry }) => {
  freezeReleaseManifest(entry.manifest, entry.manifest_digest);
  if (entry.manifest.actions) freezeCatalogActions(entry.manifest.actions, checked_schemas);
  return entry;
});

const listed = new Map(PREINSTALLED_LIST.map(entry => [entry.plugin_uuid, entry]));
const listedDigests = new Set(PREINSTALLED_LIST.map(entry => entry.package_digest));

/** Whether these package bytes are a package this release lists, under whatever UUID or Manifest a row names them. */
export const isListedPackageDigest = (packageDigest: string): boolean => listedDigests.has(packageDigest);

/** The release's list as a Runtime asks it (`PluginOwners.preinstalled`): which UUIDs it ships, and the one package and Manifest of each. */
export const PREINSTALLED_PACKAGES: PreinstalledPackages = {
  has: pluginId => listed.has(pluginId),
  matches: (pluginId, packageDigest, manifestDigest) => {
    const entry = listed.get(pluginId);
    return entry?.package_digest === packageDigest && entry.manifest_digest === manifestDigest;
  },
};

/** The listed package with these bytes (`package_digest`): a package file of it is the application's, not one a Home keeps. */
export function preinstalledPackageOf(pluginId: string, packageDigest: string): PreinstalledDeclaration | undefined {
  const entry = listed.get(pluginId);
  return entry?.package_digest === packageDigest ? entry : undefined;
}

/** The listed package an installation runs, when its UUID, package digest and Manifest digest are the ones the release lists. */
export function preinstalledEntryOf(record: Pick<PluginInstanceRecord, "plugin_id" | "package_digest" | "manifest_digest"> | null | undefined): PreinstalledDeclaration | undefined {
  const entry = record ? listed.get(record.plugin_id) : undefined;
  return entry && record?.package_digest === entry.package_digest && record.manifest_digest === entry.manifest_digest ? entry : undefined;
}

/** Standalone tools without a Home can read the release files by the same package identity. */
export function preinstalledRow(pluginId: string): Pick<PluginInstanceRecord, "plugin_id" | "package_digest" | "manifest_digest" | "package_source"> | undefined {
  const entry = listed.get(pluginId);
  return entry && { plugin_id: entry.plugin_uuid, package_digest: entry.package_digest, manifest_digest: entry.manifest_digest, package_source: "release" };
}

/** Whether an installation runs a package this release lists (S-34): decided by its row's digests and the list alone. */
export const isPreinstalledRecord = (record: Pick<PluginInstanceRecord, "plugin_id" | "package_digest" | "manifest_digest"> | null | undefined): boolean =>
  preinstalledEntryOf(record) !== undefined;

/**
 * Whether an installation the release's list installed (`package_source: "release"`) runs a package this release no longer lists: withdrawn,
 * its data kept until the person uninstalls it (`plugin.package_withdrawn`).
 */
export const isWithdrawnRecord = (record: Pick<PluginInstanceRecord, "plugin_id" | "package_digest" | "manifest_digest" | "package_source">): boolean =>
  record.package_source === "release" && !isPreinstalledRecord(record);

/** Whether a definition is a listed package, run in the extension process (S-75): its UUID, package digest and Manifest are the list's. */
export const isPreinstalledDefinition = (definition: Pick<PluginDefinition, "manifest" | "package_digest" | "execution">): boolean =>
  definition.execution === "sandbox" && definition.package_digest !== undefined && listed.has(definition.manifest.plugin_uuid)
  && PREINSTALLED_PACKAGES.matches(definition.manifest.plugin_uuid, definition.package_digest, pluginManifestDigest(definition.manifest));

/** The folder a listed package is unpacked in. */
export function preinstalledDirectory(entry: PreinstalledDeclaration): string {
  if (!isPluginUuid(entry.plugin_uuid) || !/^[0-9a-f]{64}$/u.test(entry.package_digest)) {
    throw pluginErrors.package_invalid("Invalid preinstalled plugin UUID or package digest", { key: "common.error.invalid" });
  }
  return join(PREINSTALLED_PLUGINS_DIRECTORY, entry.plugin_uuid, entry.package_digest);
}

// What is read from a listed package is kept per Manifest object: the list's own, frozen one in production; a test that lists another
// Manifest for a UUID in its process (as a release that ships it would) gets what that Manifest declares.
const formats = new WeakMap<PluginManifest, ReadonlySet<string>>();
/** One file of a listed package, by its path in the package; a path the package format does not have is refused. */
function packageFile(entry: PreinstalledDeclaration, path: string): Buffer | null {
  assertPluginPackagePath(path);
  if (!formats.has(entry.manifest)) formats.set(entry.manifest, codePackageFiles(entry.manifest).paths);
  if (!formats.get(entry.manifest)!.has(path)) throw pluginErrors.package_invalid("Not a file of the package format", { key: "common.error.invalid" });
  try { return readFileSync(join(preinstalledDirectory(entry), path)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

/** The bodies a listed package ships, read by the same readers as a stored package's (`readPackagedSkills`, `readPackagedPrompts`). */
function preinstalledPackagedBodies(entry: PreinstalledDeclaration): Pick<InstalledRelease["packaged"], "agentBodies" | "agentSkillBodies" | "promptBodies"> {
  const { manifest } = entry;
  const declaredAgentSkills = (manifest.agent?.skills ?? []).filter(skill => Boolean(skill.body || skill.resources?.length));
  const paths = [...(manifest.prompts ?? []).map(({ prompt_id }) => promptBodyPath(prompt_id)),
    ...[...(manifest.methods ?? []), ...declaredAgentSkills].flatMap(skill => [...(skill.body ? [skill.body] : []), ...(skill.resources ?? []).map(item => item.path)])];
  const files = new Map(paths.flatMap(path => { const bytes = packageFile(entry, path); return bytes ? [[path, bytes] as const] : []; }));
  const prompts = readPackagedPrompts(manifest, files);
  const skills = readPackagedSkills(manifest.methods ?? [], files), agentSkills = readPackagedSkills(declaredAgentSkills, files);
  const problems = [...prompts.problems, ...skills.problems, ...agentSkills.problems];
  if (problems.length) refuseDeclarations(problems);
  const agentSkillBodies = packagedMethodBodies(declaredAgentSkills.filter(skill => Boolean(skill.body)), agentSkills.bodies);
  return { agentBodies: packagedMethodBodies(manifest.methods ?? [], skills.bodies), ...(agentSkillBodies.length ? { agentSkillBodies } : {}), promptBodies: prompts.bodies };
}

const words = new WeakMap<PluginManifest, PluginLocaleReader | null>();
/**
 * A listed package's words, each language read the first time it is used. A language file that cannot be read shows the Manifest's
 * own words, as a missing one does, and is logged.
 */
function preinstalledLocalePacks(entry: PreinstalledDeclaration): PluginLocaleReader | null {
  if (!words.has(entry.manifest)) {
    words.set(entry.manifest, pluginLocaleReader(entry.manifest, path => {
      try { return packageFile(entry, path)?.toString("utf8") ?? null; }
      catch (error) {
        hostLog.warn("plugins", "preinstalled_words_unreadable", error, { plugin_id: entry.plugin_uuid, path });
        return null;
      }
    }));
  }
  return words.get(entry.manifest)!;
}

/** A listed package's sanitized SVG icons (`C-05`), keyed by `svg_path`. */
export const preinstalledIcons = (entry: PreinstalledDeclaration): Readonly<Record<string, string>> | undefined => entry.icon_data_uris;

const pageFiles = new WeakMap<PreinstalledDeclaration, Map<string, boolean>>();
/** Whether a listed package ships one of its optional page files (`client.mjs`, `client.css`). */
function preinstalledShips(entry: PreinstalledDeclaration, path: typeof PLUGIN_PACKAGE_FILES.client | typeof PLUGIN_PACKAGE_FILES.style): boolean {
  let known = pageFiles.get(entry);
  if (!known) pageFiles.set(entry, known = new Map());
  if (!known.has(path)) known.set(path, existsSync(join(preinstalledDirectory(entry), path)));
  return known.get(path)!;
}

/** One file of a listed package by its path in the package (a declared skill resource), or null when the package has none there. */
export const preinstalledFile = (entry: PreinstalledDeclaration, path: string): Buffer | null => packageFile(entry, path);

const releases = new WeakMap<PluginManifest, InstalledRelease>();
/**
 * A listed package as an installation's package (`InstalledRelease`), read from the application's folder with the readers above: its
 * Manifest from the list, its bodies, words and icons, and its code files' digests once something asks for them. Nothing is copied.
 */
export function preinstalledRelease(entry: PreinstalledDeclaration): InstalledRelease {
  const known = releases.get(entry.manifest);
  if (known) return known;
  const directory = preinstalledDirectory(entry), { manifest } = entry;
  const sha256 = (path: string) => createHash("sha256").update(readFileSync(join(directory, path))).digest("hex");
  let entrySha256: string | undefined, publishedAt: string | undefined;
  // An optional page file's digest, read the first time it is asked for: none when the package does not ship it.
  const pageFile = (path: typeof PLUGIN_PACKAGE_FILES.client | typeof PLUGIN_PACKAGE_FILES.style) => {
    let digest: string | null | undefined;
    return () => {
      if (digest === undefined) digest = preinstalledShips(entry, path) ? sha256(path) : null;
      return digest ?? undefined;
    };
  };
  const client = pageFile(PLUGIN_PACKAGE_FILES.client), style = pageFile(PLUGIN_PACKAGE_FILES.style);
  const code = declaresOnly(manifest) ? undefined : {
    get entrySha256() { return entrySha256 ??= sha256(PLUGIN_PACKAGE_FILES.entry); },
    get clientSha256() { return client(); },
    get styleSha256() { return style(); },
  };
  let bodies: ReturnType<typeof preinstalledPackagedBodies> | undefined;
  const read = () => bodies ??= preinstalledPackagedBodies(entry);
  const packaged: InstalledRelease["packaged"] = {
    manifest,
    ...(code ? { code } : {}),
    get agentBodies() { return read().agentBodies; },
    get agentSkillBodies() { return read().agentSkillBodies; },
    get promptBodies() { return read().promptBodies; },
    localePacks: preinstalledLocalePacks(entry),
    ...(entry.icon_data_uris ? { iconDataUris: entry.icon_data_uris } : {}),
  };
  const release: InstalledRelease = {
    pluginId: entry.plugin_uuid, digest: entry.package_digest, directory, packaged,
    get publishedAt() { return publishedAt ??= statSync(directory).mtime.toISOString(); },
  };
  releases.set(entry.manifest, release);
  return release;
}

/**
 * A name from the Host's build registry, not the plugin's Manifest or a browser request. It may name an export of the package (Shelf's
 * runtime is `@molis-ai/molis-work-module-shelf/surface`, 44B): the directory is the package's own, whose name is the specifier's first part.
 */
export function registeredPackageDirectory(name: string): string {
  const root = name.split("/").slice(0, name.startsWith("@") ? 2 : 1).join("/");
  let directory = dirname(fileURLToPath(import.meta.resolve(name)));
  for (;;) {
    const file = join(directory, "package.json");
    if (existsSync(file) && (JSON.parse(readFileSync(file, "utf8")) as { name?: unknown }).name === root) return directory;
    const parent = dirname(directory);
    if (parent === directory) throw new Error("Registered plugin package directory missing");
    directory = parent;
  }
}

export function registeredPluginLocaleFiles(packageName: string, manifest: PluginManifest): PluginLocaleRead {
  const allowed = new Set(pluginLocaleFilePaths(manifest)), sources = new Map<string, string | null>();
  let directory: string | undefined;
  return path => {
    if (!allowed.has(path)) return null;
    if (sources.has(path)) return sources.get(path)!;
    const file = join(directory ??= registeredPackageDirectory(packageName), path);
    const source = existsSync(file) ? readFileSync(file, "utf8") : null;
    sources.set(path, source);
    return source;
  };
}
