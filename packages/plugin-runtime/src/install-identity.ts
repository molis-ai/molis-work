import { PLATFORM_ID_PREFIX, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginDefinition, PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConsentGrant } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertConsentsDeclared } from "./consent-rules.js";
import { definitionOrigin } from "./platform-definitions.js";

// Who an install may say it is (S-75, batch 113 X-1a). A plugin is its `plugin_uuid` (W1-c): a UUID has no dotted path, so no id sits
// under another and only an exact match collides. There are no trust tiers: the one question is whether the code is the owner of what
// it names. The Host's build owns the ids it ships, recognised by the very definition objects the Host's code registered
// (`PluginOwners.owns`), never by anything a Manifest, a package, a caller's input or a stored record says.

/**
 * What the Host's build owns, and the code that owns it. A Runtime is always given one (a Host shipping no plugin gives empty ones). It
 * is a construction option of the Host's code: nothing a plugin writes can make `owns` answer yes or add an owner.
 */
export interface PluginOwners {
  /** The `plugin_uuid`s the Host's build ships: its native plugins, surfaces, built-in integrations and system Skill packs. */
  readonly ids: ReadonlySet<string>;
  /** Whether a definition is one the Host's own code registered, by object identity. */
  owns(definition: PluginDefinition): boolean;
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
 * The packages the release carries in its bundled folder (S-reserved-host-prefix, 44C P-13, kept under decision 70 until the official-UUID
 * list of X-6 replaces it): which UUIDs, and which signer each comes from there. Such a UUID is the folder's package's: code from anywhere
 * else does not take it, at install and at every start, so a package that skipped the preview cannot borrow a release id either.
 */
export interface ReleasePackages {
  /** Whether the release's bundled folder carries a package with this id. */
  has(pluginId: string): boolean;
  /** Whether `signature` is the one that package installs under: the key that signed it in the folder, or this Home's own publisher key for one the release ships unsigned. */
  signedBy(pluginId: string, signature: string): boolean;
}

/** No package of the release (a Runtime that installs no bundled package). */
const NO_RELEASE_PACKAGES: ReleasePackages = { has: () => false, signedBy: () => false };

/** Whether the Host's build owns this definition: asked of the object the Host registered, not of the platform's view of it. */
export const ownsDefinition = (owners: PluginOwners, definition: PluginDefinition): boolean => owners.owns(definitionOrigin(definition));

/**
 * Checks who an install says it is (S-75.2, S-reserved-host-prefix) and answers whether the Host's build owns it. Code the Host does not
 * own may not take a `plugin_uuid` the Host's build ships, nor one under the platform's `system.` prefix, nor one the release's bundled
 * folder carries unless it is that folder's package (`release`, P-13) (`plugin.id_namespace_conflict`),
 * and runs in the Host's process only if the Host's code admitted that very definition (`plugin.in_process_denied`). A Manifest that
 * declares the Home is not installed into a project's Runtime, and only owned code looks for local tools. The consents an install carries must be to the Manifest's own declarations.
 */
export function assertInstallIdentity(
  input: { readonly definition: PluginDefinition; readonly consents?: readonly PluginConsentGrant[] },
  owners: PluginOwners, runtimeScope?: "home" | "project", inProcess?: InProcessAdmission, release: ReleasePackages = NO_RELEASE_PACKAGES,
): boolean {
  const { definition } = input, manifest = definition.manifest, id = manifest.plugin_uuid;
  assertConsentsDeclared(manifest, input.consents ?? []);
  if (ownsDefinition(owners, definition)) {
    // The Host agrees to an owned definition's declarations on its build's behalf: that holds only for code the build runs itself, so a
    // sandboxed definition is never one the Host's code may own (a wiring slip would otherwise agree to a package's default wirings).
    if (definition.execution === "sandbox") throw pluginErrors.grant_denied("随宿主发布的代码在宿主进程里运行：装进来的代码包不能登记成宿主构建拥有的代码");
    return true;
  }
  assertIdUnowned(id, owners);
  // A UUID the release's folder carries comes only from that folder: the folder's packages are sandboxed packages, signed there (or by
  // this Home when the release ships them unsigned), so code in the Host's process or a package signed by anyone else does not take it.
  if (release.has(id) && (definition.execution !== "sandbox" || !release.signedBy(id, manifest.publisher.signature))) {
    throw pluginErrors.id_namespace_conflict(`插件 ${id} 是本次发布随包带的，只能从随包的那一份安装`);
  }
  if ((definition.execution ?? "host") === "host" && inProcess && !inProcess.admit.has(definitionOrigin(definition))) {
    throw pluginErrors.in_process_denied("在宿主进程里运行的代码只给随宿主发布的插件：别处来的插件要装成代码包，在扩展进程里运行（开发目录与测试夹具是宿主代码逐个放行的例外）");
  }
  assertScopeFitsRuntime(manifest, definition.execution ?? "host", runtimeScope);
  // Looking for this machine's command-line tools is the Host's own code's alone (PG-112, S-79), wherever the code runs.
  if (manifest.local_tools !== undefined) throw pluginErrors.declaration_invalid("本机工具查找（local_tools）现在只给随宿主发布的插件，请删掉 Manifest 的 local_tools");
  return false;
}

/**
 * A `plugin_uuid` the Host's code owns, or one under the platform's `system.` prefix, is not another install's to take
 * (`plugin.id_namespace_conflict`): the Runtime asks it of code it does not own, and an install preview asks it before reading further.
 */
export function assertIdUnowned(id: string, owners: Pick<PluginOwners, "ids">): void {
  if (id.startsWith(PLATFORM_ID_PREFIX)) throw pluginErrors.id_namespace_conflict(`插件 ID ${id} 用了平台自己的前缀 ${PLATFORM_ID_PREFIX}，请换成你自己的名字`);
  if (owners.ids.has(id)) throw pluginErrors.id_namespace_conflict(`插件 ${id} 已有主人，不能再装一份`);
}

/**
 * A default-rule key and a word prefix each have one owner (batch 113 X-1a): an install declaring one that is another's is refused before
 * any record is written, whoever it is. `t()` finds the platform's words by their prefixes, so a package that took one would have its words
 * stand in for the platform's; a rule key decides which default rule a scene runs. The owners are the Host's registrations, so a package
 * owns neither unless it is that registration (which the id check makes only the Host's own code).
 */
export function assertOwnedNames(manifest: Pick<PluginManifest, "plugin_uuid" | "ui" | "action_scenes">, owners: Pick<PluginOwners, "ruleKeyOwners" | "textPrefixOwners">): void {
  const ruleKeys = owners.ruleKeyOwners();
  const taken = (manifest.action_scenes ?? []).flatMap(scene => {
    const key = scene.default_rule?.function_key, owner = key === undefined ? undefined : ruleKeys.get(key);
    return key !== undefined && owner !== undefined && owner !== manifest.plugin_uuid ? [key] : [];
  });
  if (taken.length) throw pluginErrors.rule_key_reserved(`默认规则 ${taken.join("、")} 已有主人，这个插件不能声明`);
  const prefix = manifest.ui?.locales?.text_prefix, prefixes = owners.textPrefixOwners();
  if (prefix !== undefined && prefixes.has(prefix) && prefixes.get(prefix) !== manifest.plugin_uuid) {
    throw pluginErrors.id_namespace_conflict(`插件 ${manifest.plugin_uuid} 的 text_prefix 是平台自己的 ${prefix}，请换一个自己的名字`);
  }
}

/**
 * Where code the Host's build does not own may run (S-80, BL-628). Home code with the Host's powers comes only from the Host's own Home
 * registrations, so code that runs in the Host's process and is not owned (a development directory's plugin, a test fixture) never
 * declares the Home. And the Runtime a plugin is installed into is the one its Manifest names: code that declares the Home is never
 * installed into a project's Runtime, and a sandboxed definition that does not is never installed into the Home's. A personal Skill pack
 * (`kind: "content"`: Skills only, no code) is a member of every partition (user decision 2026-11-28). The Host's own registrations are
 * placed by the Host and are not asked, and neither is a Runtime that does not say where it is.
 */
function assertScopeFitsRuntime(manifest: PluginManifest, execution: "host" | "sandbox", runtimeScope: "home" | "project" | undefined): void {
  const declaredHome = manifest.runtime?.scope === "home";
  if (declaredHome && execution === "host") {
    throw pluginErrors.home_scope_unavailable("Home 级插件在宿主进程里运行，只来自宿主自己的 Home 登记：请删掉 Manifest 的 runtime");
  }
  if (runtimeScope === "project" && declaredHome && manifest.kind !== "content") {
    throw pluginErrors.home_scope_unavailable("这个插件的 Manifest 声明了 runtime.scope: home，只能装进 Home，不能装进项目");
  }
  if (runtimeScope === "home" && execution === "sandbox" && !declaredHome) {
    throw pluginErrors.home_scope_unavailable("这个插件的 Manifest 没有声明 runtime.scope: home，只能装进项目，不能装进 Home");
  }
}

/** Rechecked before every activation and version change, with the definition that is about to run. */
export function assertStartIdentity(definition: PluginDefinition, owners: PluginOwners, runtimeScope?: "home" | "project", inProcess?: InProcessAdmission, release?: ReleasePackages): void {
  assertInstallIdentity({ definition }, owners, runtimeScope, inProcess, release);
}

/** An identity conflict (or code that may not run in the Host's process, S-75 ⑥) needs changed installation facts, not repeated executor recovery attempts. */
export const isIdentityFailure = (error: unknown): error is ActionError => error instanceof ActionError
  && (error.code === "plugin.id_namespace_conflict" || error.code === "plugin.in_process_denied");

/** The provider a package running in the sandbox answers as: no `plugin_id` holds a colon, so it can never be another plugin's id. */
export const sandboxProviderId = (pluginId: string): string => `plugin:${pluginId}`;

/**
 * The id an installation's actions are registered under, and the only place it is worked out (S-75.5): `plugin:<plugin_id>` if it runs
 * in the sandbox (stable across its versions, projects and halves), its `plugin_id` otherwise. An in-process installation holds its
 * `plugin_id` only because the install refused code that takes a shipped id it does not own (`assertInstallIdentity`), so no other
 * installation can be the provider a shipped `plugin_id` names. Read from the record the install left, never from a caller.
 */
export function resolveActionProviderId(record: Pick<PluginInstanceRecord, "plugin_id" | "execution">): string {
  return record.execution === "sandbox" ? sandboxProviderId(record.plugin_id) : record.plugin_id;
}
