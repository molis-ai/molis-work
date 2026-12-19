import { PLATFORM_ID_PREFIX, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginDefinition, PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConsentGrant } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertConsentsDeclared } from "./consent-rules.js";
import { pluginManifestDigest } from "./identity.js";
import { definitionOrigin } from "./platform-definitions.js";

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
export const isListedDefinition = (owners: Pick<PluginOwners, "preinstalled">, definition: PluginDefinition): boolean =>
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
 * stand in for the platform's; a rule key decides which default rule a scene runs. The owners are read from the declarations of the
 * release's own packages and the platform's parts, so a package owns neither unless it is that package (which the id check makes only
 * the listed package of its UUID).
 */
export function assertOwnedNames(manifest: Pick<PluginManifest, "plugin_uuid" | "ui" | "action_scenes">, owners: Pick<PluginOwners, "ruleKeyOwners" | "textPrefixOwners">): void {
  const ruleKeys = owners.ruleKeyOwners();
  const taken = (manifest.action_scenes ?? []).flatMap(scene => {
    const key = scene.default_rule?.function_key, owner = key === undefined ? undefined : ruleKeys.get(key);
    return key !== undefined && owner !== undefined && owner !== manifest.plugin_uuid ? [key] : [];
  });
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
