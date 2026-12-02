import { PLATFORM_ID_PREFIX, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginDefinition, PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConsentGrant, PluginTrust } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { assertConsentsDeclared, assertPluginTrust, assertScopeFitsRuntime, assertTrustFitsDefinition, type InProcessAdmission } from "./trust-rules.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

// Who an install may say it is (ac-trust T6, specs/archive/repository-anti-corruption/slices/ac-trust-install.md §3.6, S-75). A publisher's
// signature is a label the author writes unless a pinned key backs it, so the label alone never gives a plugin another's identity. A
// plugin is its `plugin_uuid` (batch 113 W1-c): a UUID has no dotted path, so no id sits under another and only an exact match collides.

/**
 * The packages the release carries in its bundled folder (S-reserved-host-prefix, 44C P-13), as the Host reads it:
 * which UUIDs, and whose signature each installs under. A record that names such an id but carries another signer is refused at install
 * and at every start, so a package that skipped the preview cannot borrow a release id.
 */
export interface ReleasePackages {
  /** Whether the release's bundled folder carries a package with this id. */
  has(pluginId: string): boolean;
  /** Whether `signature` is the one that package installs under: the key that signed it in the folder, or this Home's own publisher key for one the release ships unsigned. */
  signedBy(pluginId: string, signature: string): boolean;
}

/** No package of the release (a Runtime that installs no bundled package). */
const NO_RELEASE_PACKAGES: ReleasePackages = { has: () => false, signedBy: () => false };

/** The form of a pinned key's fingerprint (`contracts/platform/plugin-trust`): a label in this form would pass for one. */
const FINGERPRINT_FORM = "ed25519:sha256:";

/**
 * Checks what an install is called with, and answers its trust. S-75.1: only `pinned` may carry a fingerprint, matching its trusted key
 * (`plugin.signer_mismatch`). S-75.2 and S-reserved-host-prefix, for an install that is not of the Host's build: its `plugin_uuid` may
 * not be one the Host's build ships (`hostIds`), nor sit under the platform's `system.` prefix; and one of `releaseIds`, the packages
 * the release itself carries in its bundled folder, installs only signed as that package is (P-13; the Host lets a package with such a
 * UUID be previewed only from that folder). Unsigned labels never establish identity (`plugin.id_namespace_conflict`).
 * The Host's build is not refused here: a UUID that comes with a later release is the Host's to give, and what already holds one is
 * then the later one's to answer.
 */
export function assertInstallIdentity(
  input: { readonly trust: unknown; readonly definition: PluginDefinition; readonly consents?: readonly PluginConsentGrant[] },
  hostIds: ReadonlySet<string>, runtimeScope?: "home" | "project", inProcess?: InProcessAdmission,
  releaseIds: ReleasePackages = NO_RELEASE_PACKAGES,
): PluginTrust {
  const trust = assertPluginTrust(input.trust);
  const { plugin_uuid: id, publisher } = input.definition.manifest;
  assertTrustFitsDefinition(input.definition, trust, inProcess);
  assertScopeFitsRuntime(input.definition.manifest, trust, runtimeScope);
  assertConsentsDeclared(input.definition.manifest, input.consents ?? []);
  if (trust.level === "pinned" ? publisher.signature !== trust.publisher_key_id : publisher.signature.trim().toLowerCase().startsWith(FINGERPRINT_FORM)) {
    throw pluginErrors.signer_mismatch("发布者签名只有验过的固定公钥才能写成指纹的形式；自己写的标签不能冒充某个发布者");
  }
  // Only the Host's own build runs a platform part under `system.` (the Shelf the runtime hosts, 44B); no package is installed there.
  if (trust.level === "host") return trust;
  if (id.startsWith(PLATFORM_ID_PREFIX)) throw pluginErrors.id_namespace_conflict(`插件 ID ${id} 用了平台自己的前缀 ${PLATFORM_ID_PREFIX}，请换成你自己的名字`);
  if (releaseIds.has(id) && !releaseIds.signedBy(id, publisher.signature)) throw pluginErrors.id_namespace_conflict(`插件 ${id} 是本次发布随包带的，只认随包那份的签名`);
  if (hostIds.has(id)) throw pluginErrors.id_namespace_conflict(`插件 ${id} 是随宿主发布的插件，不能再装一份`);
  return trust;
}

/** Recheck normally loaded records before any activation; persisted pinned signatures are the key bound at installation. */
export function assertStartIdentity(record: PluginInstanceRecord, definition: PluginDefinition, hostIds: ReadonlySet<string>,
  runtimeScope?: "home" | "project", inProcess?: InProcessAdmission, releaseIds?: ReleasePackages): void {
  const trust: PluginTrust = record.publisher_trust === "pinned"
    ? { level: "pinned", publisher_key_id: record.publisher_signature } : { level: record.publisher_trust };
  assertInstallIdentity({ trust, definition }, hostIds, runtimeScope, inProcess, releaseIds);
}

/** An identity conflict (or code that may not run in the Host's process, S-75 ⑥) needs changed installation facts, not repeated executor recovery attempts. */
export const isIdentityFailure = (error: unknown): error is ActionError => error instanceof ActionError
  && (error.code === "plugin.signer_mismatch" || error.code === "plugin.id_namespace_conflict" || error.code === "plugin.in_process_denied");

/** The provider a package running in the sandbox answers as: no `plugin_id` holds a colon, so it can never be another plugin's id. */
export const sandboxProviderId = (pluginId: string): string => `plugin:${pluginId}`;

/**
 * The id an installation's actions are registered under, and the only place it is worked out (S-75.5): its `plugin_id` if it is of the
 * Host's build, `plugin:<plugin_id>` if it runs in the sandbox (stable across its versions, projects and halves), its installation id
 * otherwise. It is read from the record the install left, never from the definition or a caller, so no other installation can be the
 * provider a `plugin_id` names.
 */
export function resolveActionProviderId(record: Pick<PluginInstanceRecord, "plugin_id" | "install_id" | "publisher_trust" | "execution">): string {
  if (record.publisher_trust === "host") return record.plugin_id;
  return record.execution === "sandbox" ? sandboxProviderId(record.plugin_id) : record.install_id;
}
