import { promises as fs, type Stats } from "node:fs";
import type { SupportedRuntimeId } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readErrorWord, readWorkbenchText, resolveActionErrorText, readTextOrNull, statOrNull } from "@molis-ai/molis-work-host-base";
import { digest, installerErrors, installerFailure, replaceTextFile, restoreTextSnapshot, textWriteMatches, type InstallerFailure } from "./errors.js";
import type { ClientCredentials } from "./installer-host.js";
import {
  INTEGRATION_OWNER,
  integrationResult,
  type IntegrationReceipt,
  type PreparedPlan,
  type RuntimeAdapter,
  type RuntimeIntegrationAction,
  type RuntimeIntegrationChange,
  type RuntimeIntegrationPlan,
  type RuntimeIntegrationResult,
  type RuntimeSnapshot,
} from "./runtime-integration-contract.js";

// ── Runtime integration preview planner ──────────────────────────────────────

interface RuntimeIntegrationPlanPaths {
  homeDirectory: string;
  credentialStorePath: string;
  receiptPath(runtimeId: SupportedRuntimeId): string;
  backupPath(runtimeId: SupportedRuntimeId, planId: string): string;
}

interface PlanCommon {
  planId: string;
  planHash: string;
  adapter: RuntimeAdapter;
  action: RuntimeIntegrationAction;
}

/** The same entry can be present at two paths after the person moves a tool's configuration. */
export function ownsRuntimeEntry(snapshot: RuntimeSnapshot, receipt: IntegrationReceipt | null): boolean {
  return receipt?.config_path === snapshot.adapter.configPath
    && receipt.config_entry_fingerprint === snapshot.configInspection.entryFingerprint;
}

function buildPublicPlan(
  common: PlanCommon,
  status: RuntimeIntegrationPlan["status"],
  changes: RuntimeIntegrationChange[],
  backupPath: string | null,
  words: string | ActionErrorText,
): RuntimeIntegrationPlan {
  const confirmation = readWorkbenchText(
    common.action === "connect" ? "workbench.installer.plan.confirm-connect" : "workbench.installer.plan.confirm-remove",
    undefined,
    textArgs({ tool: common.adapter.displayName }),
  );
  const plan: RuntimeIntegrationPlan = {
    schema_version: 1,
    plan_id: common.planId,
    plan_hash: common.planHash,
    runtime_id: common.adapter.id,
    display_name: common.adapter.displayName,
    action: common.action,
    status,
    changes,
    backup_path: backupPath,
    confirmation,
    alternative: readWorkbenchText("workbench.installer.plan.alternative"),
    restart_instructions: [...common.adapter.restartInstructions],
    message: typeof words === "string" ? words : "",
  };
  if (typeof words !== "string") {
    // The preview and its later confirmation can be read in different languages.
    Object.defineProperty(plan, "message", {
      enumerable: true,
      get() { return readWorkbenchText(words.key, undefined, words.args && textArgs(words.args)); },
    });
  }
  return plan;
}

function preparedWithStatus(
  common: PlanCommon,
  snapshot: RuntimeSnapshot,
  receipt: IntegrationReceipt | null,
  status: RuntimeIntegrationPlan["status"],
  words: string | ActionErrorText,
): PreparedPlan {
  return {
    publicPlan: buildPublicPlan(common, status, [], null, words),
    adapter: common.adapter,
    beforeConfigText: snapshot.configText,
    beforeConfigHash: snapshot.configHash,
    credentialPresent: snapshot.credentialPresent,
    nextConfigText: snapshot.configText,
    artifacts: snapshot.artifacts,
    receipt,
  };
}

/** Builds previews only; cannot execute writes or authorize confirmation. */
export class RuntimeIntegrationPlanner {
  constructor(private readonly paths: RuntimeIntegrationPlanPaths) {}

  prepareConnect(snapshot: RuntimeSnapshot, receipt: IntegrationReceipt | null): PreparedPlan {
    const { adapter } = snapshot;
    const common = this.planCommon(snapshot, "connect", receipt);
    if (!snapshot.runtimeDetected) {
      return preparedWithStatus(common, snapshot, receipt, "unavailable", { key: "workbench.installer.error.tool-missing", args: { tool: adapter.displayName } });
    }
    if (!snapshot.artifacts) {
      return preparedWithStatus(common, snapshot, receipt, "unavailable", { key: "workbench.installer.error.repair-installation" });
    }
    if (snapshot.configInspection.state === "invalid") {
      return preparedWithStatus(common, snapshot, receipt, "conflict", { key: "workbench.installer.error.config-invalid" });
    }
    if (snapshot.configInspection.state === "conflict") {
      return preparedWithStatus(common, snapshot, receipt, "conflict", { key: "workbench.installer.error.config-conflict" });
    }

    const desired = adapter.desiredConnection(snapshot.artifacts, this.paths.homeDirectory);
    const current = snapshot.configInspection.state === "current";
    const nextConfig = current ? snapshot.configText : adapter.connectConfig(snapshot.configText, desired);
    const alreadyConnected = current && ownsRuntimeEntry(snapshot, receipt);
    const backupPath = snapshot.configText !== null && nextConfig !== snapshot.configText
      ? this.paths.backupPath(adapter.id, common.planId) : null;
    const changes: RuntimeIntegrationChange[] = [];
    if (nextConfig !== snapshot.configText) {
      changes.push({
        kind: "runtime_config", target_path: adapter.configPath,
        operation: snapshot.configInspection.state === "absent" ? "add" : "replace",
        before: snapshot.configInspection.summary,
        after: readWorkbenchText("workbench.installer.plan.config-after", undefined, textArgs({ launcher: snapshot.artifacts.launcherPath })),
      });
    }
    if (!alreadyConnected) {
      changes.push({
        kind: "ownership_receipt", target_path: this.paths.receiptPath(adapter.id),
        operation: receipt ? "replace" : "add",
        before: receipt ? readWorkbenchText("workbench.installer.plan.receipt-existing", undefined, textArgs({ path: receipt.config_path })) : readWorkbenchText("workbench.installer.plan.none"),
        after: readWorkbenchText("workbench.installer.plan.receipt-after", undefined, textArgs({ path: adapter.configPath })),
      });
    }
    if (!snapshot.credentialPresent) {
      changes.push({
        kind: "client_credential", target_path: this.paths.credentialStorePath,
        operation: "add", before: readWorkbenchText("workbench.installer.plan.none"),
        after: readWorkbenchText("workbench.installer.plan.credential-add"),
      });
    }
    const message = alreadyConnected
      ? readWorkbenchText("workbench.installer.plan.already-connected", undefined, textArgs({ tool: adapter.displayName }))
      : readWorkbenchText("workbench.installer.plan.prepare-connect", undefined, textArgs({ tool: adapter.displayName }));
    return {
      publicPlan: buildPublicPlan(common, alreadyConnected ? "no_change" : "ready", changes, backupPath, message),
      adapter, beforeConfigText: snapshot.configText, beforeConfigHash: snapshot.configHash, nextConfigText: nextConfig,
      credentialPresent: snapshot.credentialPresent, artifacts: snapshot.artifacts, receipt,
    };
  }

  prepareRemove(snapshot: RuntimeSnapshot, receipt: IntegrationReceipt | null): PreparedPlan {
    const { adapter } = snapshot;
    const common = this.planCommon(snapshot, "remove", receipt);
    if (snapshot.configInspection.state === "invalid") {
      return preparedWithStatus(common, snapshot, receipt, "conflict", { key: "workbench.installer.error.config-invalid" });
    }
    const hasMolisWorkState = snapshot.configInspection.state !== "absent";
    if (!receipt) {
      return preparedWithStatus(
        common, snapshot, receipt, hasMolisWorkState ? "conflict" : "no_change",
        hasMolisWorkState ? { key: "workbench.installer.error.config-unowned" } : { key: "workbench.installer.plan.not-managed", args: { tool: adapter.displayName } },
      );
    }
    if (!ownsRuntimeEntry(snapshot, receipt)) {
      return preparedWithStatus(common, snapshot, receipt, "conflict", { key: "workbench.installer.error.removal-conflict" });
    }

    const nextConfig = adapter.removeConfig(snapshot.configText);
    const backupPath = snapshot.configText !== null && nextConfig !== snapshot.configText
      ? this.paths.backupPath(adapter.id, common.planId) : null;
    const changes: RuntimeIntegrationChange[] = [
      { kind: "runtime_config", target_path: adapter.configPath, operation: "remove",
        before: snapshot.configInspection.summary, after: readWorkbenchText("workbench.installer.plan.config-remove") },
      { kind: "ownership_receipt", target_path: this.paths.receiptPath(adapter.id), operation: "remove",
        before: readWorkbenchText("workbench.installer.plan.receipt-label"), after: readWorkbenchText("workbench.installer.plan.none") },
    ];
    if (snapshot.credentialPresent) {
      changes.unshift({
        kind: "client_credential", target_path: this.paths.credentialStorePath, operation: "remove",
        before: readWorkbenchText("workbench.installer.plan.credential-existing"),
        after: readWorkbenchText("workbench.installer.plan.credential-remove"),
      });
    }
    return {
      publicPlan: buildPublicPlan(common, "ready", changes, backupPath, readWorkbenchText("workbench.installer.plan.prepare-remove", undefined, textArgs({ tool: adapter.displayName }))),
      adapter, beforeConfigText: snapshot.configText, beforeConfigHash: snapshot.configHash, nextConfigText: nextConfig,
      credentialPresent: snapshot.credentialPresent, artifacts: snapshot.artifacts, receipt,
    };
  }

  private planCommon(snapshot: RuntimeSnapshot, action: RuntimeIntegrationAction, receipt: IntegrationReceipt | null): PlanCommon {
    const planHash = digest(JSON.stringify({
      owner: INTEGRATION_OWNER,
      runtime_id: snapshot.adapter.id,
      action,
      config_path: snapshot.adapter.configPath,
      config_hash: snapshot.configHash,
      credential_present: snapshot.credentialPresent,
      receipt,
      launcher_path: snapshot.artifacts?.launcherPath ?? null,
    }));
    return { planId: `runtime-integration-${planHash.slice(0, 24)}`, planHash, adapter: snapshot.adapter, action };
  }
}

// ── Serialized confirmation apply & C-09 rollback ────────────────────────────

const confirmations = new Map<string, Promise<unknown>>();

export async function serializeRuntimeConfirmation<T>(targets: readonly string[], apply: () => Promise<T>): Promise<T> {
  const pending = Promise.allSettled(targets.map(target => confirmations.get(target))).then(apply);
  for (const target of targets) confirmations.set(target, pending);
  try { return await pending; }
  finally {
    for (const target of targets) if (confirmations.get(target) === pending) confirmations.delete(target);
  }
}

interface ApplyPorts {
  assertCurrent?: () => void;
  homeDirectory: string;
  credentials: ClientCredentials;
  receiptPath: string;
  validate(): Promise<boolean>;
  writeBackup(contents: string, mode: number | undefined): Promise<void>;
  writeReceipt(receipt: IntegrationReceipt, mode?: number): Promise<{ identity: Stats; contents: string }>;
  writeAttempt(plan: RuntimeIntegrationPlan, status: "rolled_back" | "conflict", error: InstallerFailure): Promise<void>;
}

export async function applyRuntimeIntegration(prepared: PreparedPlan, ports: ApplyPorts): Promise<RuntimeIntegrationResult> {
  let withdrawn = false;
  const current = () => { try { ports.assertCurrent?.(); } catch (error) { withdrawn = true; throw error; } }; current();
  const plan = prepared.publicPlan;
  const configPath = prepared.adapter.configPath;
  const originalConfigIdentity = prepared.beforeConfigText == null ? null : await fs.lstat(configPath);
  current();
  const receiptBefore = await readTextOrNull(ports.receiptPath); current();
  const originalReceiptIdentity = receiptBefore == null ? null : await fs.lstat(ports.receiptPath); current();
  let receiptMutated = false, receiptIdentity: Stats | null = null, receiptAfter: string | null = null;
  let configMutated = false;
  let configIdentity: Stats | null = null;
  let credentialChange: ReturnType<ClientCredentials["change"]> | undefined;
  try {
    if (prepared.nextConfigText !== prepared.beforeConfigText) {
      if (prepared.beforeConfigText != null && plan.backup_path) {
        const mode = (await statOrNull(configPath))?.mode; current();
        await ports.writeBackup(prepared.beforeConfigText, mode === undefined ? undefined : mode & 0o777); current();
      }
      if (!await textWriteMatches(configPath, prepared.beforeConfigText, originalConfigIdentity)) {
        throw installerErrors["installer.service.conflict"]("Runtime configuration changed before write", { key: "workbench.installer.error.config-changed" });
      }
      current();
      const mode = (await statOrNull(configPath))?.mode; current();
      configIdentity = await replaceTextFile(configPath, prepared.nextConfigText, mode, current);
      configMutated = true; current();
    } else if (prepared.nextConfigText != null) { configIdentity = await fs.lstat(configPath); current(); }
    current();
    const client = `runtime:${plan.runtime_id}`;
    if (ports.credentials.held(ports.homeDirectory, client) !== prepared.credentialPresent) {
      throw installerErrors["installer.service.conflict"]("Client credential changed after preview", { key: "workbench.installer.error.tool-plan-stale" });
    }
    credentialChange = ports.credentials.change(ports.homeDirectory, client, plan.action, current);
    if (!await ports.validate()) throw installerErrors["installer.installation_invalid"]("Runtime connection validation failed", { key: "workbench.installer.error.validation-failed" });
    current();
    if (!await textWriteMatches(configPath, prepared.nextConfigText, configIdentity)) throw installerErrors["installer.service.conflict"]("Runtime configuration changed during validation", { key: "workbench.installer.error.config-changed" });
    current();
    if (plan.action === "connect") {
      if (!prepared.artifacts) throw installerErrors["installer.installation_invalid"]("Installation missing during validation", { key: "workbench.installer.error.repair-installation" });
      const inspection = prepared.adapter.inspectConfig(prepared.nextConfigText, prepared.adapter.desiredConnection(prepared.artifacts, ports.homeDirectory));
      if (!inspection.entryFingerprint) throw installerErrors["installer.config_invalid"]("Missing configuration ownership fingerprint", { key: "common.error.invalid" });
      if (!await textWriteMatches(ports.receiptPath, receiptBefore, originalReceiptIdentity)) throw installerErrors["installer.service.conflict"]("Integration receipt changed before write", { key: "workbench.installer.error.config-changed" });
      current();
      const writtenReceipt = await ports.writeReceipt({ schema_version: 1, owner: INTEGRATION_OWNER, runtime_id: plan.runtime_id,
        config_path: configPath, config_entry_fingerprint: inspection.entryFingerprint, connected_at: new Date().toISOString() }, originalReceiptIdentity?.mode);
      receiptIdentity = writtenReceipt.identity; receiptAfter = writtenReceipt.contents; receiptMutated = true; current();
      return integrationResult("connected", plan.runtime_id, plan.plan_id, plan.backup_path, ports.receiptPath,
        readWorkbenchText("workbench.installer.runtime.connected", undefined, textArgs({ tool: plan.display_name, instructions: prepared.adapter.restartInstructions.join(" ") })));
    }
    if (!await textWriteMatches(ports.receiptPath, receiptBefore, originalReceiptIdentity)) throw installerErrors["installer.service.conflict"]("Integration receipt changed before removal", { key: "workbench.installer.error.config-changed" });
    current();
    await fs.rm(ports.receiptPath, { force: true });
    receiptMutated = true; current();
    return integrationResult("removed", plan.runtime_id, plan.plan_id, plan.backup_path, null,
      readWorkbenchText("workbench.installer.runtime.removed", undefined, textArgs({ tool: plan.display_name })));
  } catch (error) {
    // Strict C-09 zero-write: once authority is withdrawn/revoked, perform zero post-revocation disk writes.
    const stillCurrent = () => { try { current(); return true; } catch { return false; } };
    if (withdrawn || !stillCurrent()) throw error;
    const configRestored = await (configMutated
      ? restoreTextSnapshot(configPath, prepared.beforeConfigText, prepared.nextConfigText, configIdentity, current)
      : textWriteMatches(configPath, prepared.beforeConfigText, originalConfigIdentity)).catch(() => false);
    if (withdrawn || !stillCurrent()) throw error;
    const receiptRestored = !receiptMutated || await restoreTextSnapshot(ports.receiptPath, receiptBefore, receiptAfter, receiptAfter === null ? originalReceiptIdentity : receiptIdentity, current).catch(() => false);
    if (withdrawn || !stillCurrent()) throw error;
    const credentialRestored = credentialChange?.rollback() ?? true;
    const status = configRestored && receiptRestored && credentialRestored ? "rolled_back" : "conflict";
    const failure = installerFailure(error);
    current();
    await ports.writeAttempt(plan, status, failure);
    const reason = resolveActionErrorText(failure) ?? readErrorWord("common.error.internal");
    const message = status === "rolled_back"
      ? readWorkbenchText("workbench.installer.error.rolled-back", undefined, textArgs({ reason }))
      : plan.backup_path
        ? readWorkbenchText("workbench.installer.error.rollback-backup", undefined, textArgs({ reason, path: plan.backup_path }))
        : readWorkbenchText("workbench.installer.error.rollback-incomplete", undefined, textArgs({ reason }));
    return integrationResult(status, plan.runtime_id, plan.plan_id, plan.backup_path, null, message);
  }
}
