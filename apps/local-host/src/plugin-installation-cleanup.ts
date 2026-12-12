import { withdrawInstalledConnectorCredentials } from "./connectors/oauth.js";
import { observationPluginDataCleared } from "./observation-host.js";
import { reconcileSkillSettings } from "./agent-definitions/skill-settings-lifecycle.js";
import { pluginErrors, type PluginInstallationCleanup, type PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { forgetDeclaredRulesIn, forgetInstallJudgmentsIn } from "@molis-ai/molis-work-module-judgment-rules";
import { closeInstallationMcpSessions } from "./connectors/mcp-transport.js";
import { forgetInstallationAttachments } from "./material-attachments.js";
import { hostLog } from "./host-log.js";
import { installedIn, readHolders, sameInstallScope, type InstallHolders, type InstallScope } from "./plugin-holders.js";
import { forgetPluginImageBindings, hasPluginImageBindings } from "./plugin-image-generation-service.js";
import { removePluginOwnerFiles, type PluginOwnerFilesScope } from "./plugin-sandbox-owner-files.js";
import { noteRetained } from "./uninstall-retained.js";
import { forgetAttentionHandlingEverywhere, forgetInstallationPlatformRecords, forgetPartitionAttentionHandling, forgetRetainedPlatformRecords } from "./partition-platform-services.js";

/** A Home that could not be read (`holders` null) counts the installation as installed elsewhere: what it would take stays. */
function installedElsewhereExcluding(holders: InstallHolders, installId: string, excludeScopes: readonly InstallScope[]): boolean {
  return holders === null || holders.some(held => held.record.state !== "uninstalled"
    && held.record.install_id === installId
    && !excludeScopes.some(scope => sameInstallScope(held.scope, scope)));
}

/** A Home that could not be read (`holders` null) counts the plugin as held: its rules stay. */
function pluginHeldElsewhereExcluding(holders: InstallHolders, pluginId: string, installId: string, excludeScopes: readonly InstallScope[]): boolean {
  // Every row is the Home's one install table's since batch 109 (scope `home`), so the installation being cleaned is its own row whichever
  // partition cleans it: it never holds the rules against itself. Another installation of the plugin still holds.
  return holders === null || holders.some(held => held.record.plugin_id === pluginId
    && !(held.record.install_id === installId && (held.scope.kind === "home" || excludeScopes.some(scope => sameInstallScope(held.scope, scope)))));
}

/**
 * Runtime cleanup on uninstall: clears Skill settings, closes live MCP sessions (C-09), withdraws runtime platform records, and drops
 * retained data when `dataGoes` is true. Original-file registrations and account bindings are lasting authorizations keyed by plugin UUID
 * (Decision 70 / SLIM-03) and are NEVER cleared on uninstall or reinstall — only on explicit user revocation/unbind or project deletion.
 * The default rules the plugin declared and the judgments it recorded are data, not authorization: they go only when the data goes
 * (`dataGoes`, by default what the record says), never with an uninstall that keeps the data (RAC-503).
 * `holders` is the step's one read of the Home (`readHolders`), made by the entry that runs this: every decision here is taken on it.
 */
export function forgetInstallationRecords(scope: PluginOwnerFilesScope, record: PluginInstanceRecord, holders: InstallHolders, dataGoes: boolean = !record.retain_private_data): void {
  if (!scope.home) return;
  // An uninstallation is installed nowhere (the Home's one install row, BL-b47): its Skill settings go in every scope, the
  // Home's own layer included (a personal Skill pack's, user decision 2026-11-28).
  const settingsScope = record.state === "uninstalled" ? "home" : scope.project_id ?? "home";
  if (record.state === "uninstalled") withdrawInstalledConnectorCredentials(scope.home.directory, record.install_id);
  reconcileSkillSettings(scope.home.directory, settingsScope, record.install_id, null);
  void closeInstallationMcpSessions(scope.home.directory, record); // Its open MCP sessions close now, in every project (C-09).
  forgetInstallationPlatformRecords(scope.home.directory, record.install_id, scope.project_id, { dataGoes: false, installedElsewhere: true });
  if (dataGoes) void forgetRetainedInstallationRecords(scope.home.directory, scope.project_id, record, holders)
    .catch(error => hostLog.warn("plugins", "attachments_not_removed", error));
}

/**
 * Retained data in platform services goes with an uninstall that takes the data. `holders` is the
 * caller's one read of the Home (`readHolders`); a Home that could not be read keeps the rules and the person's settings.
 */
export function forgetRetainedInstallationRecords(home: string, projectId: string | null, record: PluginInstanceRecord, holders: InstallHolders): Promise<void> {
  const scope: InstallScope = projectId ? { kind: "project", project_id: projectId } : { kind: "home" };
  const excludeScopes = [scope];
  observationPluginDataCleared(home, record, projectId ?? undefined);
  forgetInstallationRules(home, record, projectId, holders, excludeScopes);
  if (projectId) {
    forgetInstallJudgmentsIn(home, record.install_id, projectId);
    // The person's handling of its Attention entries goes with its entries (batch 113 item 20).
    forgetPartitionAttentionHandling(home, projectId, record.plugin_id);
  } else {
    // A Home-level plugin's entries were in every partition its library was in: the handling goes from each of them.
    forgetAttentionHandlingEverywhere(home, record.plugin_id);
  }
  const installedElsewhere = installedElsewhereExcluding(holders, record.install_id, excludeScopes);
  forgetRetainedPlatformRecords(home, record.install_id, projectId ?? undefined, installedElsewhere);
  return forgetInstallationAttachments(home, record.plugin_id, record.install_id, projectId);
}

/**
 * The scene bindings that name the default rules the plugin's scenes declared go with this installation's data: the person chose to keep
 * none of it. The rules go only with the last installation: while the plugin is still installed (or kept) in another project or the Home,
 * they stay with whatever that installation put on them. A plugin that keeps its data leaves everything (the provider is gone, so nothing
 * calls them); a reinstall registers it again and finds them.
 */
function forgetInstallationRules(home: string, record: PluginInstanceRecord, projectId: string | null, holders: InstallHolders, excludeScopes: readonly InstallScope[]): void {
  const forgotten = forgetDeclaredRulesIn(home, record.plugin_id, projectId, pluginHeldElsewhereExcluding(holders, record.plugin_id, record.install_id, excludeScopes));
  if (forgotten && (forgotten.removed.length || forgotten.kept.length || forgotten.bindings)) hostLog.debug("functions", "declared_rules_forgotten", { plugin_id: record.plugin_id, project_id: projectId, ...forgotten });
  if (forgotten?.kept.length) noteRetained(projectId, record.install_id, { kind: "declared_rule", reason: "other_holder" });
}

/**
 * What a plugin keeps in the Home that every partition it is enabled in shares: its image slots (by plugin UUID, RAC-2631). An uninstall that
 * keeps no data takes them once the installation is installed nowhere (a Home that cannot be read keeps them); the person's accounts and models
 * stay. `holders` is the uninstall's one read. The plugin's files are not decided here: its owner's go everywhere at once (S-64).
 */
export function forgetHomeChoicesOf(scope: PluginOwnerFilesScope, record: Pick<PluginInstanceRecord, "install_id" | "plugin_id">, holders: InstallHolders): void {
  if (!scope.home) return;
  if (scope.project_id !== null && (holders === null || installedIn(holders).has(record.install_id))) {
    // Kept because the Home could not be read: said to the person taking it off when there is an image slot to keep (user 2026-12-02). Another place
    // that still has it installed shares them; that is not said.
    if (holders === null && hasImageSlots(scope.home.directory, record)) noteRetained(scope.project_id, record.install_id, { kind: "image_slot", reason: "inventory_unavailable" });
    return;
  }
  forgetPluginImageBindings(scope.home.directory, record.plugin_id);
}

/** Whether the plugin has an image slot bound. A check that cannot tell counts as having one: what is kept is said. */
function hasImageSlots(home: string, record: Pick<PluginInstanceRecord, "install_id" | "plugin_id">): boolean {
  try {
    return hasPluginImageBindings(home, record.plugin_id);
  } catch (error) {
    hostLog.warn("plugins", "image_slots_unreadable", error, { install_id: record.install_id });
    return true;
  }
}

/** The synchronous install boundary: verify the KV owner is available before touching files, then finish the person's non-retaining cleanup. */
export function discardInstallationOwnerData(scope: PluginOwnerFilesScope, record: PluginInstanceRecord, cleanup: PluginInstallationCleanup, deleteInstallationData?: (installId: string) => void): void {
  if (!record.retain_private_data && !deleteInstallationData) throw pluginErrors.state_invalid("Plugin 的宿主没有本安装的 KV 数据清理能力，暂不能重装");
  if (scope.home) {
    // The folder named for its UUID only when it is this installation's (S-64, `cleanup.owner_files`), in the Home and every partition.
    if (cleanup.owner_files) removePluginOwnerFiles(scope.home.directory, record.plugin_id);
    // An uninstallation is installed nowhere (the Home's one install row), so its image slots in the Home go in any scope.
    forgetPluginImageBindings(scope.home.directory, record.plugin_id);
  }
  if (!record.retain_private_data) deleteInstallationData?.(record.install_id);
  // This discard's one read of the Home, for every decision its clean-up makes (B27-UN-02).
  forgetInstallationRecords(scope, record, scope.home ? readHolders(scope.home.directory, record.install_id) : null, true);
}
