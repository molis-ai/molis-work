import { readFileSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { ActionError, answersModel, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLATFORM_ID_PREFIX, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type {
  PluginDefinition,
  PluginDeployment,
  PluginExecutor,
  PluginInstallationCleanup,
  PluginInstanceRecord,
  PluginManifest,
  PluginPackageBundle,
  PluginEarlierVersion,
  PluginTrial,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConsentGrant } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import {
  compareCodeUnits,
  isRecord,
  parsePluginManifest,
  parsePluginPackageManifest,
  promptBodyPath,
  readPackagedPrompts,
  refuseDeclarations,
} from "@molis-ai/molis-work-plugin-sdk";
import {
  pluginLocaleFilePaths,
  pluginLocaleReader,
  type PluginLocaleManifest,
  type PluginLocaleReader,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { assertConsentsDeclared } from "./consent-ledger.js";
import { canonicalJson, definitionOrigin, pluginManifestDigest } from "./lifecycle.js";

export {
  assertPluginLocales,
  inspectPluginLocales,
  refuseLocaleProblems,
  pluginLocaleFilePath,
  pluginLocaleFilePaths,
  pluginLocaleReader,
  type PluginLocaleManifest,
  type PluginLocaleRead,
  type PluginLocaleReader,
} from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * What an install holds (install means grant, user decision 2026-11-28): the one consent a person gives when adding a plugin is
 * permission for every permission its Manifest declares; an install over the same content asks for the same. There is no switch after
 * installing: the person turns a plugin off by disabling or uninstalling it.
 */
export function installationGrants(manifest: PluginManifest, requested?: string[]): string[] {
  return normalizeGrants(manifest, requested ?? declaredPermissions(manifest));
}

/**
 * Private cleanup before reinstalling an uninstalled record follows its retention choice (Decision 70 / SLIM-03):
 * authorizations persist across uninstall and reinstall and are never cleared here. The data an uninstall kept belongs
 * to the plugin's UUID: whatever content of the same UUID is installed again takes it over.
 */
export function prepareInstallationData(executor: PluginExecutor, previous: PluginInstanceRecord | null,
  cleanupOf: (record: PluginInstanceRecord) => PluginInstallationCleanup): void {
  if (!previous || previous.state !== "uninstalled" || previous.retain_private_data) return;
  try {
    if (!executor.keptDataDiscarded) {
      if (executor.uninstalled) throw pluginErrors.state_invalid("Reinstallation requires synchronous data cleanup", { key: "common.error.invalid" });
      return;
    }
    executor.keptDataDiscarded(previous, cleanupOf(previous));
  }
  catch (error) {
    if (error instanceof ActionError) throw error;
    throw pluginErrors.executor_failed("Cleanup of uninstalled plugin data failed", { key: "workbench.plugin-runtime.error.cleanup-failed" });
  }
}

/** Every permission a Manifest declares: what one install consent covers. */
export function declaredPermissions(manifest: Pick<PluginManifest, "permissions">): string[] {
  return manifest.permissions.map(permission => permission.permission);
}

/**
 * What a start asks for when its entry names no grants: what the existing
 * installation (including an uninstalled row of the same UUID, SLIM-03) already holds while the Manifest still declares
 * all of it, so neither restart nor reinstall resets grants; otherwise every declared permission.
 */
export function defaultGrants(manifest: PluginManifest, installs: readonly PluginInstanceRecord[]): string[] {
  const declared = new Set(declaredPermissions(manifest));
  const held = installs.find(record => record.plugin_id === manifest.plugin_uuid)?.grants;
  return held && held.every(permission => declared.has(permission)) ? [...held] : [...declared];
}

/**
 * Why an install that did not finish cannot be taken back (`abandonInstall`), or undefined when it can. `installed` is
 * the record that install returned, `earlier` the uninstalled record it replaced (none for a first-ever install, which
 * has nothing to go back to and is marked uninstalled with nothing kept). Only the installation `installed` names, while
 * the row still holds that edition, is undone. A row someone upgraded or replaced is not touched, and neither is one that is
 * uninstalled at the attempt's own installation generation: the install did not do that, so someone else did, and
 * their choice about the kept data stands. Both refuse with `plugin.install_replaced`, so the caller leaves everything
 * that belongs to the newer install or to that choice alone. A row back at `earlier` already is what this asks for.
 */
export function abandonRefusal(current: PluginInstanceRecord, installed: PluginInstanceRecord, earlier?: PluginInstanceRecord): ActionError | undefined {
  if (earlier && (earlier.install_id !== installed.install_id || earlier.state !== "uninstalled")) {
    return pluginErrors.state_invalid("Rollback requires the same uninstalled record", { key: "common.error.invalid" });
  }
  if (earlier && current.installation_generation === earlier.installation_generation) return undefined;
  if (!holdsInstalledEdition(current, installed)) {
    return pluginErrors.install_replaced("Replaced installation cannot be rolled back", { key: "workbench.plugin-runtime.error.rollback-unavailable" });
  }
  return undefined;
}

/**
 * The code an uninstall's tombstone carries until the Host's cleanup has finished (BL-915). It rides on `last_error_code`
 * of the `uninstalled` record rather than a state of its own: the install store's shape stays as it is, and an unfinished
 * cleanup is the failure that column already records. Its own column is BL-uninstall-pending-column.
 */
export const UNINSTALL_PENDING = "plugin.uninstall_cleanup_pending";

/** Replaying the executor's uninstall releases this persisted ownership only after every folder is clean. */
export function pendingOwnerFiles(record: PluginInstanceRecord): boolean {
  return record.state === "uninstalled" && !record.retain_private_data && record.holds_owner_files === true;
}

/** The installation an uninstall names (BL-915): it must still be the row's, generation and digest alike. */
export interface UninstallExpectation { readonly installation_generation: string; readonly manifest_digest: string }

/**
 * `expected`: the installation the person's request named, checked under the lock (BL-915). `cleanup`: the Host's own clean-up, run under the same
 * lock after the executor's; until both finish the tombstone carries `plugin.uninstall_cleanup_pending`, and a later uninstall of the same row
 * retries them with the first data choice. A finished tombstone is answered as it is, nothing cleaned twice. Without `cleanup` an uninstall is
 * the Runtime's alone, as before: no pending mark, and a replay runs the executor's clean-up again.
 */
export interface UninstallOptions {
  readonly retain_private_data?: boolean; readonly expected?: UninstallExpectation;
  readonly cleanup?: (record: PluginInstanceRecord) => Promise<void>; readonly assertCurrent?: () => void;
}

/**
 * Why an uninstall of `current` is refused before anything is withdrawn (BL-915): it names an installation the row no longer holds (reinstalled,
 * upgraded), or it retries an unfinished one with the other data choice. A retry keeps the first choice; it is not a second decision.
 */
export function uninstallRefusal(current: PluginInstanceRecord, options: { retain_private_data?: boolean; expected?: UninstallExpectation }): ActionError | undefined {
  const { expected } = options;
  if (expected && (expected.installation_generation !== current.installation_generation || expected.manifest_digest !== current.manifest_digest)) {
    return pluginErrors.install_replaced("Uninstall target was replaced", { key: "workbench.plugin-runtime.error.installation-changed" });
  }
  if (current.state === "uninstalled" && current.last_error_code === UNINSTALL_PENDING && options.retain_private_data !== undefined && options.retain_private_data !== current.retain_private_data) {
    return current.retain_private_data
      ? pluginErrors.state_invalid("Uninstall retry must keep private data", { key: "workbench.plugin-runtime.error.keep-data" })
      : pluginErrors.state_invalid("Uninstall retry must delete private data", { key: "workbench.plugin-runtime.error.delete-data" });
  }
  return undefined;
}

/** The Host's complete, scope-local action declarations for admission of presentation declarations. */
export type PresentationAdmission = (manifest: PluginManifest) => void;

export function assertPresentationAdmitted(manifest: PluginManifest, admit: PresentationAdmission | undefined,
  { retained }: { retained?: PluginInstanceRecord | null } = {}): void {
  if (manifest.presentation === undefined) return;
  if (!admit) throw pluginErrors.declaration_invalid("Cannot verify the presentation action catalog", { key: "common.error.invalid" });
  if (retained && retained.state !== "uninstalled" && retained.plugin_id === manifest.plugin_uuid
    && retained.manifest_digest === pluginManifestDigest(manifest)) return;
  admit(manifest);
}

/** Artifact types and link kinds are scoped by `(plugin_uuid, id)` (Decision 70 / S-82), so start only checks settings digest alignment. */
export function assertStartable(manifest: PluginManifest, record: PluginInstanceRecord): void {
  if (manifest.settings_entries?.entries.length && pluginManifestDigest(manifest) !== record.manifest_digest) {
    throw pluginErrors.upgrade_required("Settings declaration does not match the installed release", { key: "workbench.plugin-runtime.error.confirm-replacement" });
  }
}

/** The same installation and edition still hold their declarations, including while disabled or recovering. */
export function holdsInstalledEdition(current: PluginInstanceRecord | null, expected: PluginInstanceRecord): boolean {
  return current !== null && current.state !== "uninstalled" && sameRelease(current, expected);
}

/** One installation still running the same content, whatever its state. */
export const sameRelease = (record: PluginInstanceRecord, original: PluginInstanceRecord): boolean =>
  record.install_id === original.install_id && record.installation_generation === original.installation_generation
    && record.plugin_id === original.plugin_id
    && record.package_digest === original.package_digest && record.manifest_digest === original.manifest_digest;

/** The record of a plugin that is installed here, if it is. */
export const installedRecord = (records: readonly PluginInstanceRecord[], pluginId: string): PluginInstanceRecord | undefined =>
  records.find(record => record.plugin_id === pluginId && record.state !== "uninstalled");

/** Neither a different package nor a reinstall inherits work owed by the previous preinstallation. */
export function withoutPendingConsents(record: PluginInstanceRecord): PluginInstanceRecord {
  if (!record.pending_preinstall_consents) return record;
  const { pending_preinstall_consents: _pending, ...settled } = record;
  return settled;
}

/** The same installation, kept: nothing of it says that it is being tried. */
export function withoutTrial(record: PluginInstanceRecord): PluginInstanceRecord {
  const { trial: _trial, ...kept } = record;
  return kept;
}

/** The same installation with no version before it to go back to. That the person once did so is still told by its data. */
export function withoutPrevious(record: PluginInstanceRecord): PluginInstanceRecord {
  const { previous: _previous, ...kept } = record;
  return kept;
}
/** Nor is it told any more that they did. */
export function withoutEarlier(record: PluginInstanceRecord): PluginInstanceRecord {
  const { went_back: _wentBack, ...kept } = withoutPrevious(record);
  return kept;
}

/** The record a confirmed replacement saves: the same installation, now running `target`. */
export function replacementRecord(stopped: PluginInstanceRecord, target: PluginManifest, options: {
  deployment: PluginDeployment; entrypoint: string; grants: string[]; disabled: boolean; at: string; trial?: PluginTrial | null; earlier?: PluginEarlierVersion;
}): PluginInstanceRecord {
  const trial = options.trial === undefined ? stopped.trial : options.trial, { previous, went_back } = options.earlier ?? stopped;
  return {
    ...withoutEarlier(withoutTrial(withoutPendingConsents(stopped))), ...(trial ? { trial } : {}), ...(previous ? { previous } : {}), ...(went_back ? { went_back } : {}), publisher_id: target.publisher?.publisher_id ?? "", manifest_digest: pluginManifestDigest(target), deployment: options.deployment, selected_entrypoint: options.entrypoint, grants: options.grants,
    state: options.disabled ? "disabled" : "installed", recovery_count: 0, last_error_code: null, updated_at: options.at, uninstalled_at: null,
  };
}

export function normalizeGrants(manifest: PluginManifest, requested: string[]): string[] {
  const ceiling = new Set(declaredPermissions(manifest));
  const grants = [...new Set(requested.map((permission) => permission.trim()).filter(Boolean))].sort();
  if (grants.some((permission) => !ceiling.has(permission))) {
    throw pluginErrors.grant_denied("Granted permissions exceed the plugin declaration", { key: "common.error.invalid" });
  }
  return grants;
}

/**
 * The record a preinstalled package's replacement saves (129-6 ②): the same installation (install id, generation, install time, state,
 * the kept-data choice), now running the release's package for its UUID, holding every permission that package's Manifest declares. The
 * deployment cannot change.
 */
export function preinstalledReplacement(current: PluginInstanceRecord, manifest: PluginManifest, packageDigest: string, entrypoint: string, at: string): PluginInstanceRecord {
  return { ...withoutPendingConsents(current), publisher_id: manifest.publisher?.publisher_id ?? "", package_digest: packageDigest, manifest_digest: pluginManifestDigest(manifest),
    selected_entrypoint: entrypoint, grants: installationGrants(manifest), updated_at: at, package_source: "release" };
}

/** A record with its `package_source` as the package it now runs: `release` for the release's listed package, none for any other. */
export function withPackageSource(record: PluginInstanceRecord, listed: boolean): PluginInstanceRecord {
  const { package_source: _previous, ...rest } = record;
  return listed ? { ...rest, package_source: "release" } : rest;
}

// ── Install identity and ownership (formerly install-identity.ts) ──────────

// Who an install may say it is (S-75, batch 113 X-1a). A plugin is its `plugin_uuid` (W1-c): a UUID has no dotted path, so no id sits
// under another and only an exact match collides. There are no trust tiers: the one question is whether the code is the owner of what
// it names. A UUID the release preinstalls runs only the package the release's list names for it (129-6, S-34): its UUID, package digest
// and Manifest digest from the application's own list, run in the extension process, never anything a Manifest, a package, a caller's
// input or a stored record says. The platform's own ids are no plugin's.

/**
 * What the Host's build owns. A Runtime is always given one (a Host shipping no plugin gives empty ones). It is a construction option of
 * the Host's code: nothing a plugin writes can add an owner.
 */
export interface PluginOwners {
  /** The ids of the platform's own parts (its surfaces, Shelf, system Skill packs): no plugin's, whatever it carries. */
  readonly ids: ReadonlySet<string>;
  /** The release's list of preinstalled packages (129-6): a UUID it names runs only its listed package, in the extension process. */
  readonly preinstalled: PreinstalledPackages;
  /** Each default-rule key the Host's build declares, with the `plugin_uuid` (or Host provider) that declares it. */
  ruleKeyOwners(): ReadonlyMap<string, string>;
  /** Each word prefix the platform keys its own words with, with the `plugin_uuid` of the surface that owns it, or `null` for the platform's shared words. */
  textPrefixOwners(): ReadonlyMap<string, string | null>;
}

/**
 * The definitions the Host's own code lets run in its process without owning a shipped id (BL-588, S-75 ⑥): the development directory's
 * loaded plugin and the test fixtures, the closed list of such exceptions. A Runtime given one admits exactly these objects (asked at
 * each install and start, so a set the Host's code fills later counts), an empty set none; a Runtime given none checks nothing, which
 * only a test's bare Runtime does (a gate keeps every production construction naming it).
 */
export interface InProcessAdmission { readonly admit: { has(definition: PluginDefinition): boolean } }

/**
 * A list of packages the release ships, by UUID and content digest: its preinstalled packages (`PluginOwners.preinstalled`), and the
 * content packages of its bundled folder (P-13).
 */
export interface ReleasePackages {
  /** Whether the release ships a package with this id. */
  has(pluginId: string): boolean;
  /** Whether the release ships these exact package bytes for this UUID. */
  matches(pluginId: string, digest: string): boolean;
}

/** The release's list of preinstalled packages (`PluginOwners.preinstalled`, 129-6): by UUID, package digest and Manifest digest. */
export interface PreinstalledPackages {
  /** Whether the release preinstalls a package with this UUID. */
  has(pluginId: string): boolean;
  /** Whether the release lists this package for this UUID: these package bytes, declared by this Manifest (`pluginManifestDigest`). */
  matches(pluginId: string, packageDigest: string, manifestDigest: string): boolean;
}

/** No package of the release (a Runtime that installs no bundled package). */
const NO_RELEASE_PACKAGES: ReleasePackages = { has: () => false, matches: () => false };

/**
 * Whether a definition is the package the release's list names for its UUID, run in the extension process (129-6, S-34): its UUID,
 * package digest and Manifest are the list's, so no copy pairs a listed digest with another Manifest.
 */
export const isListedDefinition = (owners: Pick<PluginOwners, "preinstalled">, definition: Pick<PluginDefinition, "manifest" | "package_digest" | "execution">): boolean =>
  definition.execution === "sandbox" && definition.package_digest !== undefined && owners.preinstalled.has(definition.manifest.plugin_uuid)
  && owners.preinstalled.matches(definition.manifest.plugin_uuid, definition.package_digest, pluginManifestDigest(definition.manifest));

/**
 * Checks who an install says it is (S-75.2, S-reserved-host-prefix). A UUID
 * the release's list names runs only that list's package for it, in the extension process; no code takes one under the platform's `system.`
 * prefix or a platform part's id, nor one the release's bundled folder carries unless it is that folder's package (`release`, P-13)
 * (`plugin.id_namespace_conflict`). Code runs in the Host's process only if the Host's code admitted that very definition
 * (`plugin.in_process_denied`), and a personal-space plugin never does. The consents an install carries must be to the Manifest's own declarations.
 */
export function assertInstallIdentity(
  input: { readonly definition: PluginDefinition; readonly consents?: readonly PluginConsentGrant[] },
  owners: PluginOwners, inProcess?: InProcessAdmission, release: ReleasePackages = NO_RELEASE_PACKAGES, approvedDigest?: string,
): void {
  const { definition } = input, manifest = definition.manifest, id = manifest.plugin_uuid;
  assertConsentsDeclared(manifest, input.consents ?? []);
  if (definition.package_digest !== undefined && definition.execution !== "sandbox") {
    throw pluginErrors.in_process_denied("Installed packages must run in the extension process", { key: "common.error.invalid" });
  }
  assertIdUnowned(id, owners);
  if (owners.preinstalled.has(id) && !isListedDefinition(owners, definition)) {
    throw pluginErrors.id_namespace_conflict(`Only the release's own package of plugin ${id} can run`, { key: "workbench.plugin-runtime.error.already-included" });
  }
  // A bundled UUID is first installed from the release directory. Later starts select the bytes in its approved install row.
  if (release.has(id) && (definition.execution !== "sandbox" || !definition.package_digest || (definition.package_digest !== approvedDigest && !release.matches(id, definition.package_digest)))) {
    throw pluginErrors.id_namespace_conflict(`Only the bundled release of plugin ${id} can be installed`, { key: "workbench.plugin-runtime.error.bundled-only" });
  }
  if ((definition.execution ?? "host") === "host" && inProcess && !inProcess.admit.has(definitionOrigin(definition))) {
    throw pluginErrors.in_process_denied("Plugin is not admitted for in-process execution", { key: "common.error.invalid" });
  }
  // C-10 / S-80: a personal-space plugin, preinstalled or not, runs outside the Host process.
  if (manifest.runtime?.scope === "home" && definition.execution !== "sandbox") {
    throw pluginErrors.home_scope_unavailable("Home packages must run in the extension process", { key: "common.error.invalid" });
  }
}

/**
 * A platform part's id, or one under the platform's `system.` prefix, is no install's to take (`plugin.id_namespace_conflict`): the
 * Runtime asks it of every install, and an install preview asks it before reading further.
 */
export function assertIdUnowned(id: string, owners: Pick<PluginOwners, "ids">): void {
  if (id.startsWith(PLATFORM_ID_PREFIX)) throw pluginErrors.id_namespace_conflict(`Plugin UUID uses the reserved ${PLATFORM_ID_PREFIX} prefix`, { key: "workbench.plugin-runtime.error.name-reserved" });
  if (owners.ids.has(id)) throw pluginErrors.id_namespace_conflict(`Plugin UUID ${id} is already owned`, { key: "workbench.plugin-runtime.error.already-included" });
}

/**
 * A default-rule key and a word prefix each have one owner (batch 113 X-1a): an install declaring one that is another's is refused before
 * any record is written, whoever it is. `t()` finds the platform's words by their prefixes, so a package that took one would have its words
 * stand in for the platform's; a rule key decides which default rule a use asks. The owners are read from the declarations of the
 * release's own packages and the platform's parts, so a package owns neither unless it is that package (which the id check makes only
 * the listed package of its UUID).
 */
export function assertOwnedNames(manifest: Pick<PluginManifest, "plugin_uuid" | "ui" | "judgment_uses">, owners: Pick<PluginOwners, "ruleKeyOwners" | "textPrefixOwners">): void {
  const declared = (manifest.judgment_uses ?? []).flatMap(use => use.default_rule ? [use.default_rule.function_key] : []);
  // Whose the keys are is read from every open project's declarations, and every start asks: only for a plugin that declares one.
  const ruleKeys = declared.length ? owners.ruleKeyOwners() : undefined;
  const taken = declared.filter(key => ruleKeys!.has(key) && ruleKeys!.get(key) !== manifest.plugin_uuid);
  if (taken.length) throw pluginErrors.rule_key_reserved(`Default rule keys already owned by another plugin: ${taken.join(", ")}`,
    { key: "workbench.plugin-runtime.error.rule-conflict", args: { count: taken.length } });
  const prefix = manifest.ui?.locales?.text_prefix, prefixes = owners.textPrefixOwners();
  if (prefix !== undefined && prefixes.has(prefix) && prefixes.get(prefix) !== manifest.plugin_uuid) {
    throw pluginErrors.id_namespace_conflict(`Locale prefix ${prefix} is already owned`, { key: "workbench.plugin-runtime.error.name-reserved" });
  }
}

/** Rechecked before every activation and version change, with the definition that is about to run. */
export function assertStartIdentity(definition: PluginDefinition, owners: PluginOwners, inProcess?: InProcessAdmission, release?: ReleasePackages, approvedDigest?: string): void {
  assertInstallIdentity({ definition }, owners, inProcess, release, approvedDigest);
}

/** An identity conflict (or code that may not run in the Host's process, S-75 ⑥) needs changed installation facts, not repeated executor recovery attempts. */
export const isIdentityFailure = (error: unknown): error is ActionError => error instanceof ActionError
  && (error.code === "plugin.id_namespace_conflict" || error.code === "plugin.in_process_denied");

/**
 * The id an installation's actions are registered under, and the only place it is worked out (S-75.5): the plugin's bare `plugin_id`
 * (its UUID), wherever the code runs (batch 113 W1-f drops the sandbox's `plugin:` prefix; X-1a drops the installation-id branch). A
 * `plugin_id` is held by one installation only because the install refused any other package on a UUID the release preinstalls
 * (`assertInstallIdentity`), so no other installation can be the provider it names. Read from the record the install left, never from a caller.
 */
export function resolveActionProviderId(record: Pick<PluginInstanceRecord, "plugin_id">): string {
  return record.plugin_id;
}

// ── Package path and bundle verification (formerly package-verification.ts) ─

export function assertPluginPackagePath(value: string): void {
  if (typeof value !== "string" || !value || value.includes("\\") || value.includes("\0")
    || value.startsWith("/") || /^[a-zA-Z]:/u.test(value)
    || value.split("/").some(part => !part || part === "." || part === "..")) {
    throw pluginErrors.package_invalid("Package file paths must be relative without traversal", { key: "common.error.invalid" });
  }
}

export function parsePluginPackage(input: unknown): PluginPackageBundle {
  const bundle = object(input);
  const payload = object(bundle.payload);
  if (!Array.isArray(payload.files)) invalid("Plugin package lacks a file list");
  const manifest = parsePluginPackageManifest(payload.manifest);
  const paths = new Set<string>();
  const files = payload.files.map(value => {
    const file = object(value);
    if (typeof file.path !== "string" || typeof file.content_base64 !== "string") invalid("Invalid package file descriptor");
    assertPluginPackagePath(file.path);
    if (paths.has(file.path)) invalid("Duplicate file path in package");
    paths.add(file.path);
    if (Buffer.from(file.content_base64, "base64").toString("base64") !== file.content_base64) invalid("Invalid base64 file data in package");
    return { path: file.path, content_base64: file.content_base64 };
  }).sort((a, b) => compareCodeUnits(a.path, b.path));
  for (const entry of manifest.entrypoints) {
    const path = entry.entrypoint.replace(/^\.\//u, "");
    assertPluginPackagePath(path);
    if (!paths.has(path)) invalid("Declared entrypoint missing from package");
  }
  // Only that they are there: this runs on every read of a package, and a language's file is parsed the first time it is used (`locale-packs.ts`).
  for (const path of pluginLocaleFilePaths(manifest)) if (!paths.has(path)) invalid("Declared locale file missing from package");
  const manifestFile = files.find(file => file.path === "manifest.json");
  if (!manifestFile) invalid("Package lacks manifest.json");
  let fileManifest: unknown;
  try { fileManifest = JSON.parse(Buffer.from(manifestFile.content_base64, "base64").toString("utf8")); }
  catch { invalid("Invalid manifest.json in package"); }
  if (canonicalJson(fileManifest) !== canonicalJson(manifest)) invalid("Package manifest does not match manifest.json");
  return { payload: { manifest, files } };
}

function object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) invalid("Plugin package must be an object");
  return value;
}

function invalid(message: string): never {
  throw pluginErrors.package_invalid(message, { key: "common.error.invalid" });
}

// ── Development directory loader (formerly development-loader.ts) ──────────

function assertInsideProject(root: string, file: string, what: string): void {
  const relativePath = relative(root, file);
  if (relativePath.startsWith("..") || isAbsolute(relativePath)) throw pluginErrors.package_invalid(`${what} escapes the project directory`, { key: "common.error.invalid" });
}

/** A local project's Manifest alone, parsed as installation parses it; no code of the project is loaded. */
export async function readDevelopmentManifest(directory: string): Promise<PluginManifest> {
  return parsePluginManifest(JSON.parse(await readFile(join(await realpath(directory), "manifest.json"), "utf8")) as unknown);
}

/** Caller must have explicit authority to execute local source; this is not signed-package installation. */
export async function loadDevelopmentPlugin(directory: string): Promise<PluginDefinition> {
  const root = await realpath(directory);
  const manifest = await readDevelopmentManifest(root);
  const entry = manifest.entrypoints.find(value => value.deployment === "local");
  if (!entry) throw pluginErrors.package_invalid("Development package has no local entrypoint", { key: "common.error.invalid" });
  const file = entry.entrypoint.replace(/^\.\//u, "");
  assertPluginPackagePath(file);
  const entryPath = await realpath(join(root, file));
  assertInsideProject(root, entryPath, "Development entrypoint");
  const imported = await import(pathToFileURL(entryPath).href) as { default?: PluginDefinition };
  const written = imported.default;
  // The entrypoint brings `manifest.json` in as it was written; both are compared, and run, as the platform reads them.
  if (!written || typeof written.start !== "function" || !isDeepStrictEqual(parsePluginManifest(written.manifest), manifest)) {
    throw pluginErrors.package_invalid("Development entrypoint must default-export a definition matching its manifest", { key: "common.error.invalid" });
  }
  const definition: PluginDefinition = isDeepStrictEqual(written.manifest, manifest) ? written : { ...written, manifest };
  if (!manifest.prompts?.length) return definition;
  const files = new Map<string, Uint8Array>();
  for (const { prompt_id } of manifest.prompts) {
    const path = promptBodyPath(prompt_id);
    assertPluginPackagePath(path);
    const file = await realpath(join(root, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!file) continue;
    assertInsideProject(root, file, "Prompt");
    files.set(path, await readFile(file));
  }
  const { bodies, problems } = readPackagedPrompts(manifest, files);
  if (problems.length) refuseDeclarations(problems);
  return { ...definition, prompt_bodies: bodies };
}

/**
 * The languages of a local project, from its directory. Where each file really is gets settled here, so a file that is missing or a link that leaves the project stops
 * the run when it starts, rather than when a word first asks for it. The contents are still read the first time a language is used, and a language not used is not read.
 */
export async function loadDevelopmentLocalePacks(directory: string, manifest: PluginLocaleManifest): Promise<PluginLocaleReader | null> {
  const root = await realpath(directory);
  const located = new Map<string, string>();
  for (const path of pluginLocaleFilePaths(manifest)) {
    assertPluginPackagePath(path);
    const file = await realpath(join(root, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") throw pluginErrors.package_invalid("Declared locale file is missing from the development package", { key: "common.error.invalid" });
      throw error;
    });
    assertInsideProject(root, file, "Locale file");
    located.set(path, file);
  }
  return pluginLocaleReader(manifest, (path) => {
    const file = located.get(path);
    return file === undefined ? null : readFileSync(file, "utf8");
  });
}

// ── Cross-plugin call chain propagation (formerly enclosing-plugins.ts) ────

/**
 * The other plugins a plugin's call made inside `outer` passes through (`ActionCallContext.enclosing_plugins`, outermost first): those `outer`
 * itself passed through, the plugin whose action directory handed `outer` on (`delegated_by`) and `outer`'s plugin principal, never `self`. A
 * person's, Agent's or workflow's call adds none. The Host's permission service asks each of them about what a called action names, as it
 * asks the caller (C-11: the intersection only narrows; 统筹 12-05 security review), on every road a plugin reaches another provider by: its
 * own calls, its dynamic dependencies, the jobs it keeps and the calls its action directory hands on.
 */
export function enclosingPluginsOf(outer: Pick<ActionCallContext, "principal" | "enclosing_plugins" | "delegated_by"> | undefined, self: string):
  { readonly enclosing_plugins?: readonly string[] } {
  if (!outer) return {};
  const through = [...(outer.enclosing_plugins ?? []), ...(outer.delegated_by !== undefined ? [outer.delegated_by] : []),
    ...(outer.principal?.kind === "plugin" ? [outer.principal.plugin_uuid] : [])];
  const unique = [...new Set(through)].filter(id => id !== self);
  return unique.length ? { enclosing_plugins: Object.freeze(unique) } : {};
}

/** What a call made inside another carries of whom it answers: inside one that answers a model, plugins or the person alone, it answers those too, and goes without what that one does, whoever it is made as and however long after (a job it keeps). */
export function forModelOf(outer: Pick<ActionCallContext, "audience" | "for_model" | "person_only" | "answers_plugins" | "reads_without"> | undefined): Pick<ActionCallContext, "for_model" | "person_only" | "answers_plugins" | "reads_without"> {
  return { ...(outer && answersModel(outer) ? { for_model: true as const } : {}), ...(outer?.person_only ? { person_only: true as const } : {}), ...(outer?.answers_plugins?.length ? { answers_plugins: outer.answers_plugins } : {}), ...(outer?.reads_without?.length ? { reads_without: outer.reads_without } : {}) };
}
