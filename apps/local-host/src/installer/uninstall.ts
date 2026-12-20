import { readWorkbenchText } from "../ui-error-words.js";
import { installerErrors, installerFailure } from "./errors.js";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { HomeStoreRegistry, StorageOwner } from "@molis-ai/molis-work-storage";
import { agentRuntimeDirectory } from "../agent-runtime-paths.js";
import { resolveConfiguredHome } from "../product-home.js";
import { homeStores } from "../home-stores.js";
import { hostLog } from "../host-log.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { RuntimeIntegrationService } from "./runtime-integration.js";
import { SUPPORTED_RUNTIME_IDS } from "./runtime-integration-contract.js";
import { MolisWorkWebServiceManager } from "./web-service.js";
import { withUninstallOwner } from "./uninstall-owner.js";
import { assertPurgeComplete, inspectPurgeInventory, purgePathFingerprint, purgeRegisteredPath } from "./uninstall-purge.js";
import { UNINSTALL_OWNER, type MolisWorkUninstallServiceOptions, type MolisWorkUninstallPlan, type MolisWorkUninstallResult, type MolisWorkUninstallChange, type PreparedUninstallPlan, type UninstallReceipt } from "./uninstall-contract.js";
import { inspectOwnedHomeAssets, existingPaths, assetKind, assetKindLabel, pathFingerprint, digest, removeEmptyDirectory } from "./uninstall-files.js";
import { listArg, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
export class MolisWorkUninstallService {
  readonly homeDirectory: string;
  readonly receiptPath: string;
  private readonly runtimeIntegrations: RuntimeIntegrationService;
  private readonly webService: MolisWorkWebServiceManager;
  private readonly plans = new Map<string, PreparedUninstallPlan>();

  constructor(private readonly options: MolisWorkUninstallServiceOptions) {
    this.homeDirectory = resolveConfiguredHome(options.homeDirectory);
    this.receiptPath = path.join(this.homeDirectory, "config", "uninstall.json");
    this.runtimeIntegrations = options.runtimeIntegrationService
      ?? new RuntimeIntegrationService({ homeDirectory: this.homeDirectory });
    this.webService = options.webServiceManager
      ?? new MolisWorkWebServiceManager({ homeDirectory: this.homeDirectory });
  }

  async prepare(options: { purge_user_data?: boolean } = {}): Promise<MolisWorkUninstallPlan> {
    const purgeUserData = options.purge_user_data === true;
    const catalog = await this.options.projects.inspect();
    const runtimePlans = await Promise.all(
      SUPPORTED_RUNTIME_IDS
        .map((runtimeId) => this.runtimeIntegrations.prepare(runtimeId, "remove")),
    );
    const webPlan = await this.webService.prepare("remove");
    const assets = await inspectOwnedHomeAssets(this.homeDirectory);
    // What a purge removes and fingerprints: every store the Home's registry lists, with what a restore left beside them.
    const purgeRegistry = purgeUserData ? homeStores(this.homeDirectory) : undefined;
    const conflicts = [
      ...(catalog.conflict ? [catalog.conflict] : []),
      ...assets.conflicts,
      ...runtimePlans.filter((plan) => plan.status === "conflict").map((plan) => plan.message),
      ...(webPlan.status === "conflict" ? [webPlan.message] : []),
    ];
    // The personal space is part of the Home, not one of the person's projects: it is not counted in "N projects" (C2).
    const userProjects = catalog.projects.filter((project) => project.project_id !== PERSONAL_SPACE_PROJECT_ID);
    const purgeDataPaths = purgeRegistry
      // Every store the Home's registry lists (W4-11): its owners declare them, so a new store is purged without a list here. Every
      // plugin library in the Home, shipped or installed, is in its one `libraries/` folder.
      ? await existingPaths(purgeRegistry.paths(this.homeDirectory))
      : [];
    if (purgeUserData) conflicts.push(...await inspectPurgeInventory(this.homeDirectory,
      [...purgeDataPaths, ...assets.ownedPaths, ...(webPlan.status === "ready" ? [this.webService.receiptPath] : [])], this.receiptPath));
    const changes: MolisWorkUninstallChange[] = [
      ...runtimePlans.flatMap((plan) => plan.status === "ready"
        ? [{ kind: "runtime" as const, target: plan.display_name, description: readWorkbenchText("workbench.installer.uninstall.change-runtime", undefined, textArgs({ tool: plan.display_name })) }]
        : []),
      ...(webPlan.status === "ready"
        ? [{ kind: "web_service" as const, target: webPlan.detection.plist_path, description: readWorkbenchText("workbench.installer.uninstall.change-web-service") }]
        : []),
      ...assets.ownedPaths.map((ownedPath) => ({
        kind: assetKind(ownedPath),
        target: ownedPath,
        description: readWorkbenchText("workbench.installer.uninstall.change-asset", undefined, textArgs({ kind: assetKindLabel(assetKind(ownedPath)) })),
      })),
      ...purgeDataPaths.map((dataPath) => ({
        kind: "user_data" as const,
        target: dataPath,
        description: dataPath === path.join(this.homeDirectory, "projects")
          ? readWorkbenchText("workbench.installer.uninstall.change-projects", undefined, textArgs({ count: String(userProjects.length) }))
          : dataPath === agentRuntimeDirectory(this.homeDirectory) ? readWorkbenchText("workbench.installer.uninstall.change-agent-runtime")
          : readWorkbenchText("workbench.installer.uninstall.change-data", undefined, textArgs({ name: path.basename(dataPath) })),
      })),
    ];
    const preservedPaths = purgeUserData
      ? [agentRuntimeDirectory(this.homeDirectory)]
      : [path.join(this.homeDirectory, "projects"), path.join(this.homeDirectory, "backups"), path.join(this.homeDirectory, "logs")];
    const status = conflicts.length > 0 ? "conflict" : changes.length > 0 ? "ready" : "no_change";
    const plan: MolisWorkUninstallPlan = {
      plan_id: `uninstall-plan-${randomUUID()}`,
      status,
      home_directory: this.homeDirectory,
      purge_user_data: purgeUserData,
      user_project_count: userProjects.length,
      changes,
      preserved_paths: preservedPaths,
      conflicts,
      confirmation: purgeUserData
        ? readWorkbenchText("workbench.installer.uninstall.confirm-purge", undefined, textArgs({ path: this.homeDirectory, count: String(userProjects.length) }))
        : readWorkbenchText("workbench.installer.uninstall.confirm-keep"),
      message: status === "conflict"
        ? readWorkbenchText("workbench.installer.error.uninstall-conflict")
        : status === "no_change"
          ? readWorkbenchText("workbench.installer.uninstall.no-change")
          : purgeUserData
            ? readWorkbenchText("workbench.installer.uninstall.preview-purge")
            : readWorkbenchText("workbench.installer.uninstall.preview-keep"),
    };
    const snapshotPaths = [...assets.snapshotPaths, path.join(this.homeDirectory, "projects", "catalog.db"), ...purgeDataPaths];
    this.plans.set(plan.plan_id, {
      publicPlan: plan,
      snapshotHash: await this.snapshotHash(snapshotPaths, purgeRegistry),
      purgeRegistry,
      runtimePlans,
      webPlan,
      ownedPaths: assets.ownedPaths,
      purgeDataPaths,
      snapshotPaths,
    });
    return plan;
  }

  async confirm(input: {
    plan_id: string;
    decision: "confirmed" | "declined";
    purge_confirmation?: { home_directory: string; user_project_count: number };
  }): Promise<MolisWorkUninstallResult> {
    const prepared = this.plans.get(input.plan_id);
    if (input.decision === "declined" || prepared?.publicPlan.status !== "ready") return this.confirmPrepared(input);
    if (!prepared.publicPlan.purge_user_data && this.options.localHost && prepared.webPlan.detection.running) {
      throw installerErrors["installer.uninstall.conflict"]("Cannot uninstall from the running web service", { key: "workbench.installer.error.stop-before-uninstall" });
    }
    // Refuse before consuming the preview or writing a receipt. The same explicit confirmation can retry after release.
    return withUninstallOwner(this.homeDirectory, this.options.localHost,
      owner => this.confirmPrepared(input, owner), prepared.publicPlan.purge_user_data);
  }

  private async confirmPrepared(input: Parameters<MolisWorkUninstallService["confirm"]>[0], owner?: StorageOwner): Promise<MolisWorkUninstallResult> {
    const prepared = this.plans.get(input.plan_id);
    if (!prepared) throw installerErrors["installer.uninstall.plan_missing"]("Uninstall plan missing or expired", { key: "workbench.installer.error.uninstall-plan-missing" });
    this.plans.delete(input.plan_id);
    const plan = prepared.publicPlan;
    if (input.decision === "declined") {
      return { status: "declined", home_directory: this.homeDirectory, removed_paths: [], preserved_paths: plan.preserved_paths, receipt_path: null, message: readWorkbenchText("workbench.installer.uninstall.declined") };
    }
    if (plan.status === "conflict") throw installerErrors["installer.uninstall.conflict"]("Uninstall plan has ownership conflicts", { key: "workbench.installer.error.uninstall-conflict" });
    if (await this.snapshotHash(prepared.snapshotPaths, prepared.purgeRegistry) !== prepared.snapshotHash) {
      throw installerErrors["installer.uninstall.plan_stale"]("Installation changed after uninstall preview", { key: "workbench.installer.error.uninstall-plan-stale" });
    }
    if (plan.purge_user_data) this.requirePurgeConfirmation(plan, input.purge_confirmation);
    if (plan.status === "no_change") {
      return { status: "unchanged", home_directory: this.homeDirectory, removed_paths: [], preserved_paths: plan.preserved_paths, receipt_path: null, message: plan.message };
    }
    if (plan.purge_user_data) {
      if (!owner) throw installerErrors["installer.uninstall.conflict"]("Purge requires exclusive storage ownership", { key: "common.error.invalid" });
      const conflicts = await inspectPurgeInventory(this.homeDirectory,
        [...prepared.purgeDataPaths, ...prepared.ownedPaths, ...(prepared.webPlan.status === "ready" ? [this.webService.receiptPath] : [])], this.receiptPath);
      if (conflicts.length) throw installerErrors["installer.uninstall.plan_stale"]("Purge inventory changed after preview",
        { key: "workbench.installer.error.purge-plan-stale", args: { conflicts: listArg(conflicts) } });
    }

    const catalogInspection = await this.options.projects.inspect();
    const receipt: UninstallReceipt = {
      schema_version: 1,
      owner: UNINSTALL_OWNER,
      plan_id: plan.plan_id,
      home_directory: this.homeDirectory,
      purge_user_data: plan.purge_user_data,
      preserved_projects: catalogInspection.projects
        .filter((project) => project.project_id !== PERSONAL_SPACE_PROJECT_ID)
        .map((project) => ({ project_id: project.project_id, display_name: project.display_name, data_class: project.data_class })),
      completed_steps: [],
      removed_paths: [],
      state: "in_progress",
      error: null,
      updated_at: new Date().toISOString(),
    };
    await this.writeReceipt(receipt);
    try {
      for (const runtimePlan of prepared.runtimePlans) {
        if (runtimePlan.status !== "ready") continue;
        const result = await this.runtimeIntegrations.confirm({ runtime_id: runtimePlan.runtime_id, plan_id: runtimePlan.plan_id, decision: "confirmed" });
        if (!['removed', 'already_removed'].includes(result.status)) throw installerErrors["installer.uninstall.step_failed"](`Runtime removal returned ${result.status}`, { key: "workbench.installer.error.tool-removal-failed", args: { tool: runtimePlan.display_name } });
        receipt.completed_steps.push(`runtime:${runtimePlan.runtime_id}`);
        await this.writeReceipt(receipt);
      }
      if (prepared.webPlan.status === "ready") {
        await this.webService.confirm({ plan_id: prepared.webPlan.plan_id, decision: "confirmed" });
        receipt.completed_steps.push("web-service");
        await this.writeReceipt(receipt);
      }
      for (const ownedPath of prepared.ownedPaths) {
        await fs.rm(ownedPath, { recursive: true, force: true });
        receipt.removed_paths.push(ownedPath);
      }
      receipt.completed_steps.push("owned-program-files");
      if (plan.purge_user_data) {
        for (const dataPath of prepared.purgeDataPaths) {
          receipt.removed_paths.push(...await purgeRegisteredPath(this.homeDirectory, dataPath, owner!));
        }
        receipt.completed_steps.push("user-data-purged");
      }
      receipt.state = "complete";
      receipt.updated_at = new Date().toISOString();
      if (!plan.purge_user_data) await this.writeReceipt(receipt);
      else {
        await fs.rm(this.receiptPath, { force: true });
        for (const directory of [
          path.join(this.homeDirectory, "config"),
          path.join(this.homeDirectory, "bin"),
          path.join(this.homeDirectory, "releases"),
        ]) {
          if (await removeEmptyDirectory(directory)) receipt.removed_paths.push(directory);
        }
        await assertPurgeComplete(this.homeDirectory, owner!);
      }
      return {
        status: plan.purge_user_data ? "purged" : "uninstalled",
        home_directory: this.homeDirectory,
        removed_paths: receipt.removed_paths,
        preserved_paths: plan.preserved_paths,
        receipt_path: plan.purge_user_data ? null : this.receiptPath,
        message: plan.purge_user_data
          ? readWorkbenchText("workbench.installer.uninstall.purged")
          : readWorkbenchText("workbench.installer.uninstall.uninstalled"),
      };
    } catch (error) {
      receipt.state = "failed";
      receipt.error = installerFailure(error);
      receipt.updated_at = new Date().toISOString();
      const receiptSaved = await this.writeReceipt(receipt).then(() => true, (receiptError: unknown) => {
        hostLog.warn("installer", "uninstall_receipt_write_failed", receiptError, { completed_steps: receipt.completed_steps.length, purge_user_data: plan.purge_user_data });
        return false;
      });
      const failure = installerErrors["installer.uninstall.step_failed"](`Uninstall step failed with ${receipt.error.code}`, {
        key: receiptSaved ? "workbench.installer.error.uninstall-progress-saved" : "workbench.installer.error.uninstall-progress-unsaved",
      });
      throw Object.defineProperty(failure, "cause", { value: error });
    }
  }

  private requirePurgeConfirmation(
    plan: MolisWorkUninstallPlan,
    confirmation: { home_directory: string; user_project_count: number } | undefined,
  ): void {
    if (
      confirmation
      && resolveConfiguredHome(confirmation.home_directory) === this.homeDirectory
      && confirmation.user_project_count === plan.user_project_count
    ) return;
    throw installerErrors["installer.uninstall.purge_confirmation_required"]("Purge confirmation does not match the directory and project count", { key: "workbench.installer.error.purge-confirmation", args: { path: this.homeDirectory, count: plan.user_project_count } });
  }

  private async writeReceipt(receipt: UninstallReceipt): Promise<void> {
    await fs.mkdir(path.dirname(this.receiptPath), { recursive: true });
    const temporary = `${this.receiptPath}.tmp-${randomUUID()}`;
    try {
      await fs.writeFile(temporary, `${JSON.stringify(receipt, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      await fs.rename(temporary, this.receiptPath);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(cleanupError => hostLog.warn("installer", "uninstall_receipt_cleanup_failed", cleanupError,
        { purge_user_data: receipt.purge_user_data }));
      throw error;
    }
  }

  private async snapshotHash(paths: string[], registry?: HomeStoreRegistry): Promise<string> {
    const values = await Promise.all([...new Set(paths)].sort().map(async (target) => ({ target,
      value: await (registry ? purgePathFingerprint(this.homeDirectory, target, registry) : pathFingerprint(target)) })));
    return digest(JSON.stringify(values));
  }
}
