import { pluginManifestDigest } from "./identity.js";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginDefinition, PluginDeployment, PluginInstanceRecord, PluginManifest, PluginRuntimeRepository } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ACTION_ERROR_CODE, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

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
  "plugin.contribution_kind_invalid": true,
  "plugin.contribution_unredeemed": true,
  "plugin.quarantined": true,
  "plugin.upgrade_required": true,
  "plugin.upgrade_validation_failed": true,
  "plugin.upgrade_rollback_failed": true,
} as const;

export function validateManifest(manifest: PluginManifest): void {
  parsePluginManifest(manifest);
}

/**
 * A plugin with only declarations (`kind: "content"`, specs/skill-packs/contract-design.md §3) is declared, not started: it is installed,
 * enabled, disabled and uninstalled like any other, and has no entrypoint, so nothing of it is ever
 * started: no process, no sandbox instance, no routes, no actions. What it declares (its Skills) the Host reads from its verified package.
 */
export function declaresOnly(manifest: PluginManifest): boolean {
  return manifest.kind === "content";
}

/** The entrypoint an installation runs: the Manifest's for the deployment, none for a plugin with only declarations. */
export function selectedEntrypoint(manifest: PluginManifest, deployment: PluginDeployment): string {
  if (declaresOnly(manifest)) return "";
  const entrypoint = manifest.entrypoints.find(candidate => candidate.deployment === deployment);
  if (!entrypoint) throw pluginErrors.entrypoint_missing("Plugin 没有当前部署环境的 entrypoint");
  return entrypoint.entrypoint;
}

export function safeErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim() ? error.message : "数据无法读取";
}

/** Normal recovery never releases quarantine; only the explicit lifecycle operation admits that state. */
export function assertRecoverableState(record: PluginInstanceRecord, releaseQuarantine: boolean): void {
  if (record.state !== (releaseQuarantine ? "quarantined" : "crashed")) {
    throw pluginErrors.state_invalid(releaseQuarantine ? "只有 quarantined Plugin 可以显式解除隔离" : "只有 crashed Plugin 可以恢复");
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
  return { ...record, grants: [...record.grants] };
}

/** The Runtime owns both stores; these lookups add no state and keep the same refusal at every lifecycle entry. */
export function requireInstall(repository: Pick<PluginRuntimeRepository, "get">, installId: string): PluginInstanceRecord {
  const record = repository.get(installId);
  if (!record) throw pluginErrors.definition_missing("Plugin installation 不存在");
  return record;
}

export function requireDefinition(definitions: ReadonlyMap<string, PluginDefinition>, record: PluginInstanceRecord): PluginDefinition {
  const definition = definitions.get(definitionKey(record));
  if (!definition) throw pluginErrors.definition_missing("找不到与当前安装内容匹配的插件代码");
  return definition;
}
