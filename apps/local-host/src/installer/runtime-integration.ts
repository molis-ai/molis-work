import { readTextOrNull, statOrNull } from "../file-reads.js";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { installerErrors, type InstallerFailure } from "./errors.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import os from "node:os";
import path from "node:path";
import { validateMolisWorkMcpLauncher } from "@molis-ai/molis-work-app-mcp";
import { INTEGRATION_OWNER, integrationResult } from "./runtime-integration-contract.js";
import { RUNTIME_INTEGRATION_RECEIPT_FILE } from "./runtime-integration-receipt.js";
import { readVersionedFile } from "@molis-ai/molis-work-storage";
import { absoluteSearchPath } from "@molis-ai/molis-work-contracts/platform/local-process";
import { LOCAL_SEARCH_PATH_SYNTAX } from "@molis-ai/molis-work-service-runtime-host";
import { readInstalledRelease } from "./home-files.js";
import type { RuntimeIntegrationServiceOptions, PreparedPlan, RuntimeIntegrationDetection, SupportedRuntimeId, RuntimeIntegrationAction, RuntimeIntegrationPlan, RuntimeIntegrationConfirmation, RuntimeIntegrationResult, RuntimeAdapter, RuntimeSnapshot, ConfigInspection, InstalledArtifacts, IntegrationReceipt, RuntimeConnectionState } from "./runtime-integration-contract.js";
import { runtimeAdapters, adapterFor } from "./runtime-config-adapters.js";
import { applyRuntimeIntegration, serializeRuntimeConfirmation } from "./runtime-integration-apply.js";
import { ownsRuntimeEntry, RuntimeIntegrationPlanner } from "./runtime-integration-planner.js";
import { captureRuntimeConfigBackup, runtimeConfigBackupPath } from "./runtime-config-backups.js";
import { digest } from "./runtime-config-text.js";
import { writeAtomic, anyPathExists, canExecute, isInside } from "./runtime-installation-files.js";
import { resolveConfiguredHome } from "../product-home.js";
import { hasMcpClientCredential } from "../mcp-client-credentials.js";

export class RuntimeIntegrationService {
  private readonly adapters: readonly RuntimeAdapter[];
  private readonly planner: RuntimeIntegrationPlanner;

  readonly homeDirectory: string;

  readonly userHomeDirectory: string;

  private readonly options: RuntimeIntegrationServiceOptions;

  private readonly preparedPlans = new Map<string, PreparedPlan>();

  constructor(options: RuntimeIntegrationServiceOptions = {}) {
    this.homeDirectory = resolveConfiguredHome(options.homeDirectory);
    this.userHomeDirectory = path.resolve(options.userHomeDirectory ?? os.homedir());
    this.options = options;
    const env = options.configEnvironment ?? (options.userHomeDirectory === undefined ? process.env : {});
    this.adapters = runtimeAdapters(this.userHomeDirectory, env);
    this.planner = new RuntimeIntegrationPlanner({ homeDirectory: this.homeDirectory, receiptPath: id => this.receiptPath(id), backupPath: (id, plan) => runtimeConfigBackupPath(this.homeDirectory, id, plan) });
  }

  clientDescriptors(): readonly { id: string; title: string }[] {
    return this.adapters.map(adapter => ({ id: `runtime:${adapter.id}`, title: adapter.displayName }));
  }

  async detectAll(): Promise<RuntimeIntegrationDetection[]> {
    return Promise.all(this.adapters.map((adapter) => this.detect(adapter.id)));
  }

  async detect(runtimeId: SupportedRuntimeId): Promise<RuntimeIntegrationDetection> {
    const snapshot = await this.snapshot(adapterFor(this.adapters, runtimeId));
    let connectionState = connectionStateFor(snapshot);
    if (connectionState === "connected") {
      try {
        if (!ownsRuntimeEntry(snapshot, await this.readReceipt(runtimeId))) connectionState = "needs_repair";
      } catch (error) {
        if (!(error instanceof ActionError && error.code === "installer.receipt_invalid")) throw error;
        connectionState = "conflict";
      }
    }
    return {
      runtime_id: snapshot.adapter.id,
      display_name: snapshot.adapter.displayName,
      executable_path: snapshot.executablePath,
      config_path: snapshot.adapter.configPath,
      connection_state: connectionState,
      message: detectionMessage(connectionState, snapshot.adapter.displayName),
    };
  }

  async prepare(runtimeId: SupportedRuntimeId, action: RuntimeIntegrationAction): Promise<RuntimeIntegrationPlan> {
    const adapter = adapterFor(this.adapters, runtimeId);
    const snapshot = await this.snapshot(adapter);
    const receipt = await this.readReceipt(adapter.id);
    const prepared = action === "connect"
      ? this.planner.prepareConnect(snapshot, receipt)
      : this.planner.prepareRemove(snapshot, receipt);
    this.preparedPlans.set(prepared.publicPlan.plan_id, prepared);
    return structuredClone(prepared.publicPlan);
  }

  confirm(confirmation: RuntimeIntegrationConfirmation, assertCurrent: () => void = () => {}): Promise<RuntimeIntegrationResult> {
    const request = structuredClone(confirmation);
    const target = adapterFor(this.adapters, request.runtime_id).configPath;
    return serializeRuntimeConfirmation([target, this.receiptPath(request.runtime_id)], () => this.confirmPrepared(request, assertCurrent));
  }

  private async confirmPrepared(confirmation: RuntimeIntegrationConfirmation, assertCurrent: () => void): Promise<RuntimeIntegrationResult> {
    assertCurrent();
    const prepared = this.preparedPlans.get(confirmation.plan_id);
    if (!prepared) {
      return integrationResult(
        "plan_not_found",
        confirmation.runtime_id,
        confirmation.plan_id,
        null,
        null,
        readWorkbenchText("workbench.installer.error.tool-plan-missing"),
      );
    }
    const plan = prepared.publicPlan;
    if (confirmation.runtime_id !== plan.runtime_id || confirmation.plan_id !== plan.plan_id) {
      return integrationResult(
        "confirmation_mismatch",
        confirmation.runtime_id,
        confirmation.plan_id,
        null,
        null,
        readWorkbenchText("workbench.installer.error.confirmation-mismatch"),
      );
    }
    if (confirmation.decision === "declined") {
      return integrationResult(
        "declined",
        plan.runtime_id,
        plan.plan_id,
        null,
        null,
        readWorkbenchText("workbench.installer.runtime.declined", undefined, textArgs({ tool: plan.display_name, alternative: plan.alternative })),
      );
    }
    if (plan.status === "unavailable") {
      return integrationResult("unavailable", plan.runtime_id, plan.plan_id, null, null, plan.message);
    }
    if (plan.status === "conflict") {
      return integrationResult("conflict", plan.runtime_id, plan.plan_id, null, null, plan.message);
    }

    const current = await this.snapshot(prepared.adapter);
    assertCurrent();
    if (plan.action === "connect" && !current.artifacts) {
      return integrationResult("unavailable", plan.runtime_id, plan.plan_id, null, null, readWorkbenchText("workbench.installer.error.repair-installation"));
    }
    const receipt = await this.readReceipt(plan.runtime_id);
    assertCurrent();
    const replay = this.replayedResult(prepared, current, receipt);
    if (replay) return replay;
    if (current.configHash !== prepared.beforeConfigHash || !isDeepStrictEqual(receipt, prepared.receipt) || plan.status === "no_change") {
      return integrationResult(
        "stale",
        plan.runtime_id,
        plan.plan_id,
        null,
        this.receiptPath(plan.runtime_id),
        readWorkbenchText("workbench.installer.error.tool-plan-stale"),
      );
    }

    return applyRuntimeIntegration(prepared, {
      assertCurrent,
      homeDirectory: this.homeDirectory,
      receiptPath: this.receiptPath(plan.runtime_id), validate: () => this.validateAppliedPlan(prepared, assertCurrent),
      writeBackup: (contents, mode) => captureRuntimeConfigBackup(this.homeDirectory, plan.runtime_id, plan.plan_id, contents, mode, assertCurrent),
      writeReceipt: (receipt, mode) => this.writeReceipt(receipt, assertCurrent, mode),
      writeAttempt: (attemptPlan, status, error) => this.writeAttempt(attemptPlan, status, error, assertCurrent),
    });
  }

  private async snapshot(adapter: RuntimeAdapter): Promise<RuntimeSnapshot> {
    const executablePath = await this.findRuntimeExecutable(adapter);
    const runtimeDetected = executablePath != null || await anyPathExists(adapter.detectionPaths);
    const artifacts = await this.installedArtifacts();
    const configPath = adapter.configPath;
    const configText = await readTextOrNull(configPath);
    const inspectionArtifacts = artifacts ?? { launcherPath: path.join(this.homeDirectory, "bin", "molis-work-mcp") };
    const desired = adapter.desiredConnection(inspectionArtifacts, this.homeDirectory);
    let configInspection: ConfigInspection;
    try {
      configInspection = adapter.inspectConfig(configText, desired);
    } catch {
      configInspection = {
        state: "conflict",
        summary: readWorkbenchText("workbench.installer.error.config-invalid"),
        entryFingerprint: null,
      };
    }
    const credentialPresent = hasMcpClientCredential(this.homeDirectory, `runtime:${adapter.id}`);
    if (configInspection.state === "current" && !credentialPresent) configInspection = { ...configInspection, state: "outdated", summary: readWorkbenchText("workbench.installer.runtime.credential-missing") };
    return {
      adapter,
      executablePath,
      runtimeDetected,
      artifacts,
      configText,
      configHash: configText == null ? null : digest(configText),
      configInspection,
      credentialPresent,
    };
  }

  private async installedArtifacts(): Promise<InstalledArtifacts | null> {
    try {
      const installed = await readInstalledRelease(this.homeDirectory);
      if (!installed) return null;
      const releasePath = path.resolve(this.homeDirectory, installed.installation.release_path);
      if (!isInside(this.homeDirectory, releasePath)) return null;
      const nextLauncher = path.join(this.homeDirectory, "bin", "molis-work-mcp");
      if (!(await statOrNull(nextLauncher))?.isFile()) return null;
      return { launcherPath: nextLauncher };
    } catch {
      return null;
    }
  }

  private async findRuntimeExecutable(adapter: RuntimeAdapter): Promise<string | null> {
    if (Object.prototype.hasOwnProperty.call(this.options.runtimeExecutables ?? {}, adapter.id)) {
      const configured = this.options.runtimeExecutables?.[adapter.id];
      if (!configured) return null;
      return await canExecute(configured) ? path.resolve(configured) : null;
    }
    const pathEnvironment = this.options.pathEnvironment ?? process.env.PATH ?? "";
    // Only absolute entries are searched (C-06), the same rule as `resolveLocalExecutable`; the names stay inner so the first directory wins.
    for (const directory of absoluteSearchPath(pathEnvironment, LOCAL_SEARCH_PATH_SYNTAX).split(path.delimiter).filter(Boolean)) {
      for (const executable of adapter.executableNames) {
        const candidate = path.resolve(directory, executable);
        if (await canExecute(candidate)) return candidate;
      }
    }
    return null;
  }

  private async validateAppliedPlan(prepared: PreparedPlan, assertCurrent: () => void): Promise<boolean> {
    assertCurrent();
    const plan = prepared.publicPlan;
    const current = await this.snapshot(prepared.adapter);
    assertCurrent();
    if (plan.action === "remove") {
      return current.configInspection.state === "absent";
    }
    if (!prepared.artifacts || current.configInspection.state !== "current") {
      return false;
    }
    const validate = this.options.validateConnection ?? validateMolisWorkMcpLauncher;
    let problem: ActionError | undefined;
    const valid = await validate({
      runtime_id: plan.runtime_id,
      launcher_path: prepared.artifacts.launcherPath,
      home_directory: this.homeDirectory,
      plan_id: plan.plan_id,
      onProtocolError: (step, code) => {
        problem = installerErrors["installer.installation_invalid"](`MCP ${step} failed with code ${code}`, {
          key: step === "initialize" ? "workbench.installer.error.connect-failed" : "workbench.installer.error.tool-list-failed", args: { code },
        });
      },
    });
    assertCurrent();
    if (!valid && problem) throw problem;
    return Boolean(valid);
  }

  private replayedResult(prepared: PreparedPlan, current: RuntimeSnapshot, receipt: IntegrationReceipt | null): RuntimeIntegrationResult | null {
    const plan = prepared.publicPlan;
    if (plan.action === "connect") {
      if (current.configInspection.state === "current" && ownsRuntimeEntry(current, receipt)) {
        return integrationResult(
          "already_connected",
          plan.runtime_id,
          plan.plan_id,
          null,
          this.receiptPath(plan.runtime_id),
          readWorkbenchText("workbench.installer.runtime.already-connected", undefined, textArgs({ tool: plan.display_name })),
        );
      }
      return null;
    }
    if (current.configInspection.state === "absent" && !receipt) {
      return integrationResult("already_removed", plan.runtime_id, plan.plan_id, null, null,
        readWorkbenchText("workbench.installer.runtime.already-removed", undefined, textArgs({ tool: plan.display_name })));
    }
    return null;
  }

  private receiptPath(runtimeId: SupportedRuntimeId): string {
    return path.join(this.homeDirectory, "runtime-integrations", `${runtimeId}.json`);
  }

  private async readReceipt(runtimeId: SupportedRuntimeId): Promise<IntegrationReceipt | null> {
    const filePath = this.receiptPath(runtimeId);
    // Only the current version is read; a receipt at another version is never converted (zero migration).
    const read = readVersionedFile(RUNTIME_INTEGRATION_RECEIPT_FILE, filePath);
    if (read.status === "absent") return null;
    if (read.status === "current" && read.value.runtime_id === runtimeId) return read.value;
    throw installerErrors["installer.receipt_invalid"](`Cannot parse integration receipt for ${runtimeId}`, { key: "common.error.invalid" });
  }

  private async writeReceipt(receipt: IntegrationReceipt, assertCurrent?: () => void, mode?: number): Promise<{identity: import("node:fs").Stats; contents: string}> {
    const contents = `${JSON.stringify(receipt, null, 2)}\n`;
    const identity = await writeAtomic(this.receiptPath(receipt.runtime_id), contents, mode, assertCurrent);
    return { identity, contents };
  }

  private async writeAttempt(plan: RuntimeIntegrationPlan, status: "rolled_back" | "conflict", error: InstallerFailure, assertCurrent?: () => void): Promise<void> {
    const filePath = path.join(this.homeDirectory, "runtime-integration-attempts", `${plan.plan_id}-${randomUUID()}.json`);
    await writeAtomic(filePath, `${JSON.stringify({
      schema_version: 1,
      owner: INTEGRATION_OWNER,
      plan_id: plan.plan_id,
      runtime_id: plan.runtime_id,
      action: plan.action,
      status,
      error,
      recorded_at: new Date().toISOString(),
    }, null, 2)}\n`, undefined, assertCurrent);
  }
}

function connectionStateFor(snapshot: RuntimeSnapshot): RuntimeConnectionState {
  if (!snapshot.runtimeDetected) return "not_detected";
  if (!snapshot.artifacts) return "molis_work_unavailable";
  if (snapshot.configInspection.state === "conflict") return "conflict";
  if (snapshot.configInspection.state === "current") return "connected";
  if (snapshot.configInspection.state === "absent") return "not_connected";
  return "needs_repair";
}

function detectionMessage(state: RuntimeConnectionState, displayName: string): string {
  if (state === "not_detected") return readWorkbenchText("workbench.installer.detection.not-detected", undefined, textArgs({ tool: displayName }));
  if (state === "molis_work_unavailable") return readWorkbenchText("workbench.installer.detection.unavailable");
  if (state === "not_connected") return readWorkbenchText("workbench.installer.detection.not-connected", undefined, textArgs({ tool: displayName }));
  if (state === "needs_repair") return readWorkbenchText("workbench.installer.detection.needs-repair", undefined, textArgs({ tool: displayName }));
  if (state === "connected") return readWorkbenchText("workbench.installer.detection.connected", undefined, textArgs({ tool: displayName }));
  return readWorkbenchText("workbench.installer.detection.conflict", undefined, textArgs({ tool: displayName }));
}

