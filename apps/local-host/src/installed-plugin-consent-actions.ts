import { type ActionCallContext, type ActionDefinition, ActionError, type ActionHandlerBinding, type ActionProviderRegistration, type ActionReference, bindActionHandler, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConsentRecord } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { systemOutputSource } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { UUID_PATTERN } from "@molis-ai/molis-work-contracts/platform/uuid";
import { PROJECT_INSTALLATION } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { consentSubject, type PluginConsentLedger, pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { consentsChanged } from "./entry-user-action.js";
import { hasPackage, sameInstalledRelease } from "./installed-release.js";
import { installationChangedError, installedManifestMatches } from "./installed-stage-identity.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { isWithdrawnRecord } from "./preinstalled-packages.js";
import { pluginConsentSettingsDoor } from "./board-permission.js";

const pluginId = { type: "string", pattern: UUID_PATTERN } as const;

/** The installation an uninstall names (BL-915): the `uninstall_target` of the row the person acted on, checked against the trusted row under its lock. */
export const uninstallTarget = { type: "object", required: ["install_id", "installation_generation", "manifest_digest"],
  properties: { install_id: { type: "string", minLength: 1, maxLength: 200 }, installation_generation: { type: "string", minLength: 1, maxLength: 200 }, manifest_digest: { type: "string", minLength: 1, maxLength: 200 } } } as const;

/** What a preview checks: a package handed in whole, or one this release ships, named by the UUID and digest the person saw. */
const trialSource = { type: "object", required: ["plugin_id", "ref"], properties: { plugin_id: pluginId, ref: { type: "string", minLength: 1, maxLength: 200 } } } as const;
/** `previous`: the version that ran here before the installation `target` names, which the Home kept.
 * `trial`: whose work the package is, when the person is to try it first; the page route fills it from the page's own identity. */
export const previewInput = { type: "object", properties: { bundle: { type: "object" }, trial: trialSource,
  bundled: { type: "object", properties: { plugin_id: pluginId, package_digest: { type: "string", minLength: 64, maxLength: 64 } }, required: ["plugin_id", "package_digest"] },
  previous: { type: "object", required: ["plugin_id", "target"], properties: { plugin_id: pluginId, target: uninstallTarget } } },
oneOf: [{ required: ["bundle"] }, { required: ["bundled"] }, { required: ["previous"] }] } as const;
export type PluginInstallPreviewInput = InferActionInput<typeof previewInput>;

/** `plugins.install.wait`: the preview the person agreed to. */
export const waitInput = { type: "object", properties: { preview_id: { type: "string", minLength: 1, maxLength: 80 } }, required: ["preview_id"] } as const;
export type PluginInstallWaitInput = InferActionInput<typeof waitInput>;

/** `inherit_predecessor_grants`: opt-in; copy lasting grants from `manifest.supersedes` intersected with this package's declared capabilities (default `false`, S14/C-11).
 * `reopen_permissions`: the person agreed on a sheet that marked what they had turned off for this plugin; without it those stay off (C-09).
 * `unless_in_use`: only while nobody is in the middle of anything with the installed version; otherwise the answer says who is, and the preview stands. */
export const confirmInput = { type: "object", properties: { preview_id: { type: "string", minLength: 1, maxLength: 80 }, consent: { type: "boolean" }, inherit_predecessor_grants: { type: "boolean" }, reopen_permissions: { type: "boolean" }, unless_in_use: { type: "boolean" } },
  required: ["preview_id", "consent"] } as const;
export type PluginInstallConfirmInput = InferActionInput<typeof confirmInput>;

export const noInput = { type: "object", properties: {} } as const;
export const restoreInput = { type: "object", required: ["plugin_id", "target", "package_digest"],
  properties: { plugin_id: pluginId, target: uninstallTarget, package_digest: { type: "string", pattern: "^[0-9a-f]{64}$" } } } as const;
export type PluginRestoreInput = InferActionInput<typeof restoreInput>;

/** Turning on again what the person had turned off for an installed plugin (`open`, each named with the refusals they were shown), or taking that press back (`close`);
 * or agreeing to what its version asks for and nobody has decided about in this space yet (`agree`). */
export const permissionsInput = { type: "object", required: ["plugin_id", "target"], oneOf: [{ required: ["open"] }, { required: ["close"] }, { required: ["agree"] }], properties: {
  plugin_id: pluginId, target: uninstallTarget,
  open: { type: "array", minItems: 1, maxItems: 200, items: { type: "object", required: ["permission", "expected"], properties: {
    permission: { type: "string", minLength: 1, maxLength: 200 }, expected: { type: "string", minLength: 1, maxLength: 200 } } } },
  close: { type: "array", minItems: 1, maxItems: 200, items: { type: "object", required: ["permission", "scopes"], properties: {
    permission: { type: "string", minLength: 1, maxLength: 200 }, scopes: { type: "array", minItems: 1, maxItems: 2, items: { enum: ["project", "home"] } } } } },
  agree: { type: "array", minItems: 1, maxItems: 200, items: { type: "string", minLength: 1, maxLength: 200 } },
} } as const;
export type PluginPermissionsInput = InferActionInput<typeof permissionsInput>;

/** What is kept of the version before the installed one, asked for or cleared for exactly the installation a row named. */
export const earlierInput = { type: "object", required: ["plugin_id", "target"], properties: { plugin_id: pluginId, target: uninstallTarget } } as const;
export type PluginEarlierInput = InferActionInput<typeof earlierInput>;
/**
 * `replaced_at`: of the version before that they were shown as kept (`previous`), which another press or a trial's renewal may have put another one in the
 * place of; null where none was, as when a clearing goes on that could not finish. Whoever clears says which: what is left out is not taken for none.
 */
export const clearEarlierInput = { ...earlierInput, required: [...earlierInput.required, "replaced_at"], properties: { ...earlierInput.properties, replaced_at: { type: ["string", "null"], minLength: 1, maxLength: 40 } } } as const;
export type PluginClearEarlierInput = InferActionInput<typeof clearEarlierInput>;

export const trialKeepInput = { type: "object", required: ["plugin_id", "target"], properties: { plugin_id: pluginId, target: uninstallTarget } } as const;
export type PluginTrialKeepInput = InferActionInput<typeof trialKeepInput>;

export const repairInput = { type: "object", required: ["plugin_id", "target"],
  properties: { plugin_id: pluginId, target: uninstallTarget, bundle: { type: "object" } } } as const;
export const disableInput = { type: "object", properties: { plugin_id: pluginId }, required: ["plugin_id"] } as const;
export const enableInput = { type: "object", required: ["plugin_id", "expected_installation"], properties: {
  plugin_id: pluginId, expected_installation: PROJECT_INSTALLATION,
} } as const;
export const uninstallInput = { type: "object", properties: { plugin_id: pluginId, keep_data: { type: "boolean" }, target: uninstallTarget }, required: ["plugin_id", "keep_data", "target"] } as const;

// Taking an agreement back (ac-trust T5, specs/archive/repository-anti-corruption/slices/ac-trust-install.md §3.3, S-77). The Home's consent ledger
// holds one row for each declaration of a plugin that changes what it does elsewhere (a default wiring, a default input group, or a local directory). Only
// the person lists and takes them back: the audience is `user` and the handler requires the Host's settings entry credential, so neither an
// Agent, MCP, a workflow nor a plugin can withdraw (or by withdrawing, keep) an agreement. Revoking writes `revoked_at` on the row and
// nothing else is rewritten. Default wirings reconcile on the project's next request.

export const PLUGIN_CONSENT_PROVIDER_ID = "plugin-consents";
export const PLUGIN_CONSENT_READ = "plugin-consents:read";
export const PLUGIN_CONSENT_WRITE = "plugin-consents:write";
export const PLUGIN_CONSENT_PERMISSIONS = [PLUGIN_CONSENT_READ, PLUGIN_CONSENT_WRITE];

const metadata = { scope: "home", audiences: ["user"], subject_kinds: [] } as const;
const consentView = {
  type: "object",
  required: ["consent_id", "plugin_id", "kind", "subject", "manifest_digest", "granted_at", "granted_by", "revoked_at"],
  properties: {
    consent_id: { type: "string" }, plugin_id: { type: "string" }, kind: { enum: ["default_wiring", "default_group", "local_directory"] },
    subject: { type: "string" }, manifest_digest: { type: "string" }, granted_at: { type: "string" }, granted_by: { enum: ["user", "host_build"] }, revoked_at: { type: ["string", "null"] },
  },
};

const listInput = { type: "object", properties: { plugin_id: { type: "string", pattern: UUID_PATTERN } }, required: ["plugin_id"] } as const;
const revokeInput = { type: "object", properties: { consent_id: { type: "string", minLength: 1, maxLength: 80 } }, required: ["consent_id"] } as const;
const defaultSourceInput = { type: "object", properties: { target: uninstallTarget, plugin_id: { type: "string", pattern: UUID_PATTERN }, port: { type: "string", minLength: 1, maxLength: 100 } },
  required: ["plugin_id", "port", "target"] } as const;

export const pluginConsentActions = {
  list: { capability_id: "plugins.consents.list", operation: "query", action: { ...metadata,
    title: "查看插件的同意", description: "列出一个插件在本机的同意记录：默认连线、默认输入组、本机目录，含已撤回的；每一行说明是谁同意的（本人，或宿主代为同意）。",
    kind: "query", effect: "read", permissions: [PLUGIN_CONSENT_READ],
    input_schema: listInput,
    output_schema: { type: "object", properties: { consents: { type: "array", items: consentView } }, required: ["consents"] } } } as ActionDefinition<InferActionInput<typeof listInput>, { consents: PluginConsentRecord[] }>,
  revoke: { capability_id: "plugins.consents.revoke", operation: "command", action: { ...metadata,
    title: "撤回插件的同意", description: "撤回一条同意：默认连线下次评估时解开（人自己选的来源不动）。撤回后宿主不会为同一个插件再次代为同意；要恢复得由本人重新同意。",
    kind: "operation", effect: "local_write", permissions: [PLUGIN_CONSENT_WRITE],
    input_schema: revokeInput,
    output_schema: { type: "object", properties: { consent: consentView }, required: ["consent"] } } } as ActionDefinition<InferActionInput<typeof revokeInput>, { consent: PluginConsentRecord }>,
  /**
   * The person's own agreement to a default the Host does not give on its own: an installed plugin that reads, by default, from one of the
   * platform's producers, where an upgrade moved the default there (Files retirement, BSH-06). Only a port and source that plugin's
   * Manifest declares; the agreement is recorded as the person's, never the Host's.
   */
  grantDefaultSource: { capability_id: "plugins.consents.grant_default_source", operation: "command", action: { ...metadata,
    title: "同意默认来源", description: "本人同意已安装的插件按它声明的默认来源，从平台的资料服务读取输入；只能同意 Manifest 声明的端口与来源，记为本人的同意。",
    kind: "operation", effect: "local_write", permissions: [PLUGIN_CONSENT_WRITE],
    input_schema: defaultSourceInput,
    output_schema: { type: "object", properties: { consent: consentView }, required: ["consent"] } } } as ActionDefinition<InferActionInput<typeof defaultSourceInput>, { consent: PluginConsentRecord }>,
};

export function pluginConsentHandlers(ledger: PluginConsentLedger, now: () => string = () => new Date().toISOString(), home?: string): ActionHandlerBinding[] {
  return [
    bindActionHandler(pluginConsentActions.list, (input, caller) => {
      pluginConsentSettingsDoor.entryOf(caller);
      return { consents: ledger.consents(input.plugin_id) };
    }),
    bindActionHandler(pluginConsentActions.revoke, async (input, caller) => {
      pluginConsentSettingsDoor.entryOf(caller);
      await caller.beforeEffect();
      const consent = ledger.revoke(input.consent_id, now());
      if (!consent) throw pluginErrors.consent_unknown("Consent record not found", { key: "workbench.installed.error.consent-missing" });
      consentsChanged();
      return { consent };
    }),
    bindActionHandler(pluginConsentActions.grantDefaultSource, async (input, caller) => {
      pluginConsentSettingsDoor.entryOf(caller);
      const packages = home && new PluginPackageStore(home);
      const current = () => {
        const record = packages ? packages.record(input.plugin_id) : null;
        if (!record || !packages || !hasPackage(record) || record.plugin_id !== input.plugin_id
          || record.state === "uninstalled" || record.state === "quarantined" || isWithdrawnRecord(record)) return;
        const manifest = packages.installedManifest(record);
        if (!installedManifestMatches(record, manifest)) return;
        const source = manifest.ports?.inputs?.find(port => port.port === input.port)?.default_source;
        if (!source || !systemOutputSource(source.plugin_id)) return;
        return { record, manifest, subject: consentSubject.defaultWiring(input.port, source) };
      };
      const selected = current();
      if (!selected) throw new ActionError("actions.target_invalid", "Expected an installed default material source", { text_key: "workbench.installed.error.default-source" });
      const { manifest, subject } = selected;
      if (!sameInstalledRelease(input.target, selected.record)) throw installationChangedError();
      await caller.beforeEffect();
      pluginConsentSettingsDoor.entryOf(caller);
      const latest = current();
      if (!latest || !sameInstalledRelease(input.target, latest.record) || latest.subject !== subject
        || latest.record.package_digest !== selected.record.package_digest) throw installationChangedError();
      ledger.record({ plugin_id: manifest.plugin_uuid, manifest_digest: pluginManifestDigest(manifest), granted_by: "user",
        grants: [{ kind: "default_wiring", subject }], at: now() });
      const consent = ledger.consents(manifest.plugin_uuid).find(row => row.kind === "default_wiring" && row.subject === subject && row.revoked_at === null
       );
      if (!consent) throw pluginErrors.consent_unknown("Consent record missing after write", { key: "workbench.installed.error.consent-unsaved" });
      consentsChanged();
      return { consent };
    }),
  ];
}

/** Refuse plugin resolution before directory filtering can turn this entry restriction into a missing-dependency error. */
export function assertPluginConsentActionEntry(caller: ActionCallContext, reference: ActionReference): void {
  const named = (action: { capability_id: string }) => action.capability_id === reference.capability_id;
  if (Object.values(pluginConsentActions).some(named)) pluginConsentSettingsDoor.entryOf(caller);
}

/** The Host's own provider of the person's agreements; it grants nothing to a plugin. */
export function pluginConsentProvider(ledger: PluginConsentLedger, home?: string): ActionProviderRegistration {
  return { provider: { provider_id: PLUGIN_CONSENT_PROVIDER_ID, title: "插件的同意", title_text: { owner: "workbench", key: "workbench.provider.plugin-consent" }, kind: "system" },
    definitions: Object.values(pluginConsentActions) as ActionDefinition[], handlers: pluginConsentHandlers(ledger, undefined, home) };
}
