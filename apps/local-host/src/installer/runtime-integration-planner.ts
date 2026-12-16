import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { readWorkbenchText } from "../ui-error-words.js";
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
        after: `Molis Work MCP（命令 ${snapshot.artifacts.launcherPath}；环境仅含 MOLIS_WORK_HOME、MOLIS_WORK_MCP_AUDIENCE、MOLIS_WORK_RUNTIME_ID、MOLIS_WORK_CLIENT_AUTH，不含密钥）`,
      });
    }
    if (!alreadyConnected) {
      changes.push({
        kind: "ownership_receipt",
        target_path: this.paths.receiptPath(adapter.id),
        operation: receipt ? "replace" : "add",
        before: receipt ? `Molis Work 所有权收据（${receipt.config_path}）` : "无",
        after: `记录 ${adapter.configPath} 中的 Molis Work 字段指纹，不保存用户配置内容`,
      });
    }
    if (!snapshot.credentialPresent) changes.push({ kind: "client_credential", target_path: mcpClientCredentialStorePath(this.paths.homeDirectory),
      operation: "add", before: "无", after: "在本机密钥库里创建仅属于此客户端的连接凭据，不显示密钥；旧 Session 需重新连接" });

    const publicPlan = this.publicPlan(common, alreadyConnected ? "no_change" : "ready", changes, backupPath,
      alreadyConnected ? `${adapter.displayName} 已经接入，无需重复写入。` : `准备接入 ${adapter.displayName}。`);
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
        : `${adapter.displayName} 没有由 Molis Work 管理的接入。`;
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
      { kind: "client_credential", target_path: mcpClientCredentialStorePath(this.paths.homeDirectory), operation: "remove", before: "本机密钥库里此客户端的连接凭据", after: "撤销此客户端连接凭据，包含在途调用" },
      {
        kind: "runtime_config",
        target_path: adapter.configPath,
        operation: "remove",
        before: snapshot.configInspection.summary,
        after: "只移除 Molis Work MCP entry，保留其他 Runtime 配置",
      },
      {
        kind: "ownership_receipt",
        target_path: this.paths.receiptPath(adapter.id),
        operation: "remove",
        before: "Molis Work 所有权收据",
        after: "无",
      },
    ];
    return {
      publicPlan: this.publicPlan(common, "ready", changes, backupPath, `准备移除 ${adapter.displayName} 的 Molis Work 接入。`),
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
    const verb = common.action === "connect" ? "接入" : "移除接入";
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
      confirmation: `确认${verb} ${common.adapter.displayName}`,
      alternative: "可以保持当前状态，稍后再从设置页操作；Molis Work 本体和已有项目不会受影响。",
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
  const verb = common.action === "connect" ? "接入" : "移除接入";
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
      confirmation: `确认${verb} ${common.adapter.displayName}`,
      alternative: "可以保持当前状态，稍后再从设置页操作；Molis Work 本体和已有项目不会受影响。",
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

