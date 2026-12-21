import { readTextOrNull, statOrNull } from "../file-reads.js";
import { readErrorWord, readWorkbenchText, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installerErrors, installerFailure, type InstallerFailure } from "./errors.js";
import { promises as fs, type Stats } from "node:fs";
import { INTEGRATION_OWNER, integrationResult } from "./runtime-integration-contract.js";
import type { IntegrationReceipt, PreparedPlan, RuntimeIntegrationPlan, RuntimeIntegrationResult } from "./runtime-integration-contract.js";
import { replaceTextFile, restoreTextSnapshot, textWriteMatches } from "./runtime-installation-files.js";
import { changeMcpClientCredential } from "../mcp-client-credentials.js";

// A configuration can be shared by two Homes, and one Home's receipt can move between two configuration paths.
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
  receiptPath: string;
  validate(): Promise<boolean>;
  writeBackup(contents: string, mode: number | undefined): Promise<void>;
  writeReceipt(receipt: IntegrationReceipt, mode?: number): Promise<{identity: Stats; contents: string}>;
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
  let credentialChange: ReturnType<typeof changeMcpClientCredential> | undefined;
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
    credentialChange = changeMcpClientCredential(ports.homeDirectory, `runtime:${plan.runtime_id}`, plan.action, current);
    if (!await ports.validate()) throw installerErrors["installer.installation_invalid"]("Runtime connection validation failed", { key: "workbench.installer.error.validation-failed" });
    current();
    if (!await textWriteMatches(configPath, prepared.nextConfigText, configIdentity)) throw installerErrors["installer.service.conflict"]("Runtime configuration changed during validation", { key: "workbench.installer.error.config-changed" });
    current();
    if (plan.action === "connect") {
      if (!prepared.artifacts) throw installerErrors["installer.installation_invalid"]("Installation missing during validation", { key: "workbench.installer.error.repair-installation" });
      const inspection = prepared.adapter.inspectConfig(prepared.nextConfigText,
        prepared.adapter.desiredConnection(prepared.artifacts, ports.homeDirectory));
      if (!inspection.entryFingerprint) throw installerErrors["installer.config_invalid"]("Missing configuration ownership fingerprint", { key: "common.error.invalid" });
      if (!await textWriteMatches(ports.receiptPath, receiptBefore, originalReceiptIdentity)) throw installerErrors["installer.service.conflict"]("Integration receipt changed before write", { key: "workbench.installer.error.config-changed" });
      current();
      const writtenReceipt = await ports.writeReceipt({ schema_version: 1, owner: INTEGRATION_OWNER, runtime_id: plan.runtime_id,
        config_path: configPath, config_entry_fingerprint: inspection.entryFingerprint, connected_at: new Date().toISOString() }, originalReceiptIdentity?.mode);
      receiptIdentity = writtenReceipt.identity; receiptAfter = writtenReceipt.contents; receiptMutated = true; current();
      return integrationResult("connected", plan.runtime_id, plan.plan_id, plan.backup_path, ports.receiptPath,
        readWorkbenchText("workbench.installer.runtime.connected", undefined, textArgs({ tool: plan.display_name, instructions: plan.restart_instructions.join(" ") })));
    }
    if (!await textWriteMatches(ports.receiptPath, receiptBefore, originalReceiptIdentity)) throw installerErrors["installer.service.conflict"]("Integration receipt changed before removal", { key: "workbench.installer.error.config-changed" });
    current();
    await fs.rm(ports.receiptPath, { force: true });
    receiptMutated = true; current();
    return integrationResult("removed", plan.runtime_id, plan.plan_id, plan.backup_path, null,
      readWorkbenchText("workbench.installer.runtime.removed", undefined, textArgs({ tool: plan.display_name })));
  } catch (error) {
    // Strict C-09 zero-write (User 2026-12-08 A2 ruling): once authority is withdrawn/revoked, perform zero post-revocation disk writes.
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
