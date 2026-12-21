import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { INTEGRATION_OWNER } from "./runtime-integration-contract.js";
import type { RuntimeAdapter, SupportedRuntimeId, RuntimeSnapshot, IntegrationReceipt, PreparedPlan, RuntimeIntegrationPlan, RuntimeIntegrationChange, RuntimeIntegrationAction } from "./runtime-integration-contract.js";
import { digest } from "./runtime-config-text.js";
import { mcpClientCredentialStorePath } from "../mcp-client-credentials.js";

interface RuntimeIntegrationPlanPaths {
  homeDirectory: string;
  receiptPath(runtimeId: SupportedRuntimeId): string;
  backupPath(runtimeId: SupportedRuntimeId, planId: string): string;
}

/** The same entry can be present at two paths after the person moves a tool's configuration. */
export function ownsRuntimeEntry(snapshot: RuntimeSnapshot, receipt: IntegrationReceipt | null): boolean {
  return receipt?.config_path === snapshot.adapter.configPath
    && receipt.config_entry_fingerprint === snapshot.configInspection.entryFingerprint;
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
    if (snapshot.configInspection.state === "conflict") {
      return preparedWithStatus(common, snapshot, receipt, "conflict", { key: "workbench.installer.error.config-conflict" });
    }

    const desired = adapter.desiredConnection(snapshot.artifacts, this.paths.homeDirectory);
    const current = snapshot.configInspection.state === "current";
    const nextConfig = current ? snapshot.configText : adapter.connectConfig(snapshot.configText, desired);
    const alreadyConnected = current && ownsRuntimeEntry(snapshot, receipt);
    const backupPath = snapshot.configText !== null && nextConfig !== snapshot.configText
      ? this.paths.backupPath(adapter.id, common.planId)
      : null;
    const changes: RuntimeIntegrationChange[] = [];
    if (nextConfig !== snapshot.configText) {
      changes.push({
        kind: "runtime_config",
        target_path: adapter.configPath,
        operation: snapshot.configInspection.state === "absent" ? "add" : "replace",
        before: snapshot.configInspection.summary,
        after: readWorkbenchText("workbench.installer.plan.config-after", undefined, textArgs({ launcher: snapshot.artifacts.launcherPath })),
      });
    }
    if (!alreadyConnected) {
      changes.push({
        kind: "ownership_receipt",
        target_path: this.paths.receiptPath(adapter.id),
        operation: receipt ? "replace" : "add",
        before: receipt ? readWorkbenchText("workbench.installer.plan.receipt-existing", undefined, textArgs({ path: receipt.config_path })) : readWorkbenchText("workbench.installer.plan.none"),
        after: readWorkbenchText("workbench.installer.plan.receipt-after", undefined, textArgs({ path: adapter.configPath })),
      });
    }
    if (!snapshot.credentialPresent) changes.push({ kind: "client_credential", target_path: mcpClientCredentialStorePath(this.paths.homeDirectory),
      operation: "add", before: readWorkbenchText("workbench.installer.plan.none"), after: readWorkbenchText("workbench.installer.plan.credential-add") });

    const publicPlan = this.publicPlan(common, alreadyConnected ? "no_change" : "ready", changes, backupPath,
      alreadyConnected
        ? readWorkbenchText("workbench.installer.plan.already-connected", undefined, textArgs({ tool: adapter.displayName }))
        : readWorkbenchText("workbench.installer.plan.prepare-connect", undefined, textArgs({ tool: adapter.displayName })));
    return {
      publicPlan,
      adapter,
      beforeConfigText: snapshot.configText,
      beforeConfigHash: snapshot.configHash,
      nextConfigText: nextConfig,
      artifacts: snapshot.artifacts,
      receipt,
    };
  }

  prepareRemove(snapshot: RuntimeSnapshot, receipt: IntegrationReceipt | null): PreparedPlan {
    const { adapter } = snapshot;
    const common = this.planCommon(snapshot, "remove", receipt);
    const hasMolisWorkState = snapshot.configInspection.state !== "absent";
    if (!receipt) {
      const status = hasMolisWorkState ? "conflict" : "no_change";
      const message = hasMolisWorkState
        ? { key: "workbench.installer.error.config-unowned" }
        : { key: "workbench.installer.plan.not-managed", args: { tool: adapter.displayName } };
      return preparedWithStatus(common, snapshot, receipt, status, message);
    }
    if (!ownsRuntimeEntry(snapshot, receipt)) {
      return preparedWithStatus(common, snapshot, receipt, "conflict", { key: "workbench.installer.error.removal-conflict" });
    }

    const nextConfig = adapter.removeConfig(snapshot.configText);
    const backupPath = snapshot.configText !== null && nextConfig !== snapshot.configText
      ? this.paths.backupPath(adapter.id, common.planId)
      : null;
    const changes: RuntimeIntegrationChange[] = [
      { kind: "client_credential", target_path: mcpClientCredentialStorePath(this.paths.homeDirectory), operation: "remove",
        before: readWorkbenchText("workbench.installer.plan.credential-existing"), after: readWorkbenchText("workbench.installer.plan.credential-remove") },
      {
        kind: "runtime_config",
        target_path: adapter.configPath,
        operation: "remove",
        before: snapshot.configInspection.summary,
        after: readWorkbenchText("workbench.installer.plan.config-remove"),
      },
      {
        kind: "ownership_receipt",
        target_path: this.paths.receiptPath(adapter.id),
        operation: "remove",
        before: readWorkbenchText("workbench.installer.plan.receipt-label"),
        after: readWorkbenchText("workbench.installer.plan.none"),
      },
    ];
    return {
      publicPlan: this.publicPlan(common, "ready", changes, backupPath,
        readWorkbenchText("workbench.installer.plan.prepare-remove", undefined, textArgs({ tool: adapter.displayName }))),
      adapter,
      beforeConfigText: snapshot.configText,
      beforeConfigHash: snapshot.configHash,
      nextConfigText: nextConfig,
      artifacts: snapshot.artifacts,
      receipt,
    };
  }

  private planCommon(snapshot: RuntimeSnapshot, action: RuntimeIntegrationAction, receipt: IntegrationReceipt | null): {
    planId: string;
    planHash: string;
    adapter: RuntimeAdapter;
    action: RuntimeIntegrationAction;
  } {
    const payload = {
      owner: INTEGRATION_OWNER,
      runtime_id: snapshot.adapter.id,
      action,
      config_path: snapshot.adapter.configPath,
      config_hash: snapshot.configHash,
      receipt,
      launcher_path: snapshot.artifacts?.launcherPath ?? null,
    };
    const planHash = digest(JSON.stringify(payload));
    return {
      planId: `runtime-integration-${planHash.slice(0, 24)}`,
      planHash,
      adapter: snapshot.adapter,
      action,
    };
  }

  private publicPlan(
    common: { planId: string; planHash: string; adapter: RuntimeAdapter; action: RuntimeIntegrationAction },
    status: RuntimeIntegrationPlan["status"],
    changes: RuntimeIntegrationChange[],
    backupPath: string | null,
    message: string,
  ): RuntimeIntegrationPlan {
    return {
      schema_version: 1,
      plan_id: common.planId,
      plan_hash: common.planHash,
      runtime_id: common.adapter.id,
      display_name: common.adapter.displayName,
      action: common.action,
      status,
      changes,
      backup_path: backupPath,
      confirmation: readWorkbenchText(common.action === "connect" ? "workbench.installer.plan.confirm-connect" : "workbench.installer.plan.confirm-remove", undefined, textArgs({ tool: common.adapter.displayName })),
      alternative: readWorkbenchText("workbench.installer.plan.alternative"),
      restart_instructions: [...common.adapter.restartInstructions],
      message,
    };
  }
}

function preparedWithStatus(
  common: { planId: string; planHash: string; adapter: RuntimeAdapter; action: RuntimeIntegrationAction },
  snapshot: RuntimeSnapshot,
  receipt: IntegrationReceipt | null,
  status: RuntimeIntegrationPlan["status"],
  words: string | ActionErrorText,
): PreparedPlan {
  return {
    publicPlan: {
      schema_version: 1,
      plan_id: common.planId,
      plan_hash: common.planHash,
      runtime_id: common.adapter.id,
      display_name: common.adapter.displayName,
      action: common.action,
      status,
      changes: [],
      backup_path: null,
      confirmation: readWorkbenchText(common.action === "connect" ? "workbench.installer.plan.confirm-connect" : "workbench.installer.plan.confirm-remove", undefined, textArgs({ tool: common.adapter.displayName })),
      alternative: readWorkbenchText("workbench.installer.plan.alternative"),
      restart_instructions: [...common.adapter.restartInstructions],
      // The preview and its later confirmation can be read in different languages.
      get message() { return typeof words === "string" ? words : readWorkbenchText(words.key, undefined, words.args && textArgs(words.args)); },
    },
    adapter: common.adapter,
    beforeConfigText: snapshot.configText,
    beforeConfigHash: snapshot.configHash,
    nextConfigText: snapshot.configText,
    artifacts: snapshot.artifacts,
    receipt,
  };
}

