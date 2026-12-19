import { freezeManifestWithDigest, pluginManifestDigest } from "./identity.js";
import { isFrozenRegisteredManifest } from "./platform-definitions.js";
import { declaresOnly, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginDefinition, PluginDeployment, PluginInstanceRecord, PluginManifest, PluginRuntimeRepository } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ACTION_ERROR_CODE, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginRaised } from "./plugin-refusal-door.js";

export const runtimeFailureCodes = {
  "plugin.manifest_invalid": true,
  "plugin.definition_missing": true,
  "plugin.definition_conflict": true,
  "plugin.entrypoint_missing": true,
  "plugin.grant_denied": true,
  "plugin.state_invalid": true,
  "plugin.id_namespace_conflict": true,
  "plugin.in_process_denied": true,
  "plugin.install_replaced": true,
  "plugin.executor_failed": true,
  "plugin.contribution_unredeemed": true,
  "plugin.integration_declaration_conflict": true,
  "plugin.declaration_invalid": true,
  "plugin.quarantined": true,
  "plugin.upgrade_required": true,
} as const;

/** Only a structured contract failure can describe the entrypoint error to the person. */
export function startRefusal(error: unknown): ActionError {
  // A runtime code is the Host's to raise: the same code from the plugin's own code is still the plugin's entrypoint failing.
  return error instanceof ActionError && Object.hasOwn(runtimeFailureCodes, error.code) && !isPluginRaised(error)
    ? error : pluginErrors.executor_failed("Plugin entrypoint failed to start and was recorded as crashed", { key: "workbench.project-plugin-stages.start-failed" }, safeVersionDetails(error));
}

const validated = new WeakSet<PluginManifest>();

/**
 * Freezes a Manifest of the release's preinstalled list (129-6 ②) with the two things the application's build already worked out from it:
 * its digest (`manifest_digest`) and that it is a valid Manifest (the build read each package with the Host's own reader, whose
 * `parsePluginPackageManifest` runs `parsePluginManifest` on this very Manifest). Like the action schemas the build checked
 * (`checked_schemas`), a Host neither computes nor checks them again; it trusts them as it trusts the application's other files. Only for
 * that list: any other Manifest is checked when it is installed or started.
 */
export function freezeReleaseManifest(manifest: PluginManifest, digest: string): void {
  freezeManifestWithDigest(manifest, digest);
  if (isFrozenRegisteredManifest(manifest)) validated.add(manifest);
}

export function validateManifest(manifest: PluginManifest): void {
  const immutable = isFrozenRegisteredManifest(manifest);
  if (immutable && validated.has(manifest)) return;
  parsePluginManifest(manifest);
  if (immutable) validated.add(manifest);
}

/** The entrypoint an installation runs: the Manifest's for the deployment, none for a plugin with only declarations. */
export function selectedEntrypoint(manifest: PluginManifest, deployment: PluginDeployment): string {
  if (declaresOnly(manifest)) return "";
  const entrypoint = manifest.entrypoints.find(candidate => candidate.deployment === deployment);
  if (!entrypoint) throw pluginErrors.entrypoint_missing("No plugin entrypoint for this deployment", { key: "common.error.invalid" });
  return entrypoint.entrypoint;
}

/** Normal recovery never releases quarantine; only the explicit lifecycle operation admits that state. */
export function assertRecoverableState(record: PluginInstanceRecord, releaseQuarantine: boolean): void {
  if (record.state !== (releaseQuarantine ? "quarantined" : "crashed")) {
    throw releaseQuarantine
      ? pluginErrors.state_invalid("Plugin is not quarantined", { key: "workbench.plugin-runtime.error.not-quarantined" })
      : pluginErrors.state_invalid(`Cannot recover a plugin in state ${record.state}`, record.state === "quarantined"
        ? { key: "workbench.project-plugin-stages.quarantined" } : { key: "common.error.invalid" });
  }
}

export function installIdentity(manifest: Pick<PluginManifest, "plugin_uuid">): string {
  return manifest.plugin_uuid;
}

/** What an installation runs: its package's digest, or its Manifest's when there is no package (decision 70: content, not a version). */
export const installedContent = (record: Pick<PluginInstanceRecord, "package_digest" | "manifest_digest">): string => record.package_digest ?? record.manifest_digest;

/** Runtime implementations are selected by their approved contents while a replacement is in progress. */
export function definitionKey(value: PluginDefinition | PluginInstanceRecord): string {
  return "manifest" in value
    ? JSON.stringify([value.manifest.plugin_uuid, value.package_digest ?? pluginManifestDigest(value.manifest)])
    : JSON.stringify([value.plugin_id, value.package_digest ?? value.manifest_digest]);
}

export function normalizeErrorCode(value: string): string {
  return ACTION_ERROR_CODE.test(value) ? value : "plugin.process_crashed";
}

export function safeErrorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return normalizeErrorCode(code);
  }
  return "plugin.executor_failed";
}

/** Safe numeric store-version mismatch fields (`found`, `expected`, `recorded_version`, `declared_version`), never paths or raw error strings. */
export function safeVersionDetails(error: unknown): Readonly<Record<string, number>> | undefined {
  if (!(error instanceof ActionError) || !error.details || typeof error.details !== "object") return undefined;
  const raw = error.details as Readonly<Record<string, unknown>>;
  const picked: Record<string, number> = {};
  for (const key of ["found", "expected", "recorded_version", "declared_version"] as const) {
    if (typeof raw[key] === "number" && Number.isFinite(raw[key])) picked[key] = raw[key];
  }
  return Object.keys(picked).length ? picked : undefined;
}

export function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** The running record published by either a start or a recovery. */
export function startedInstall(record: PluginInstanceRecord, at: string, recoveryCount = record.recovery_count): PluginInstanceRecord {
  return { ...record, state: "running", recovery_count: recoveryCount, last_error_code: null, updated_at: at };
}

export function cloneRecord(record: PluginInstanceRecord): PluginInstanceRecord {
  return { ...record, grants: [...record.grants],
    ...(record.pending_preinstall_consents && { pending_preinstall_consents: record.pending_preinstall_consents.map(grant => ({ ...grant })) }) };
}

/** The Runtime owns both stores; these lookups add no state and keep the same refusal at every lifecycle entry. */
export function requireInstall(repository: Pick<PluginRuntimeRepository, "get">, installId: string): PluginInstanceRecord {
  const record = repository.get(installId);
  if (!record) throw pluginErrors.definition_missing("Plugin installation not found", { key: "workbench.plugin-runtime.error.not-installed" });
  return record;
}

export function requireDefinition(definitions: ReadonlyMap<string, PluginDefinition>, record: PluginInstanceRecord): PluginDefinition {
  const definition = definitions.get(definitionKey(record));
  if (!definition) throw pluginErrors.definition_missing("Installed plugin content is missing", { key: "workbench.plugin-runtime.error.content-missing" });
  return definition;
}
