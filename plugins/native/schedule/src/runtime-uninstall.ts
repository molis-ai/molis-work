import type { PluginInstallationClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ScheduleRuntime } from "./runtime-actions.js";
import { cancelPluginReminders } from "./reminders.js";
import { cancelPluginOperations, listScheduledOperations } from "./operations.js";

/** Only explicit uninstall with no live installation for the same plugin UUID removes its reminders and operations. */
export function pruneUninstalledSchedules(runtime: ScheduleRuntime, installations: PluginInstallationClient): void {
  const reminders = runtime.db.prepare("SELECT DISTINCT plugin_id, installation_id FROM schedule_plugin_reminders").all() as Array<{ plugin_id: string; installation_id: string | null }>;
  const owners = [
    ...reminders.map(row => [row.plugin_id, row.installation_id] as const),
    ...listScheduledOperations(runtime.db).map(run => [run.pluginId, run.installationId] as const),
  ];
  const live = new Set(installations.list().filter(record => record.state !== "uninstalled").map(record => record.plugin_id));
  const handled = new Set<string>();
  for (const [pluginId, installId] of owners) {
    if (!installId || handled.has(pluginId) || live.has(pluginId)) continue;
    const record = installations.get(installId);
    if (record?.state !== "uninstalled" || record.plugin_id !== pluginId) continue;
    handled.add(pluginId);
    cancelPluginReminders(runtime.db, runtime.schedule, pluginId);
    cancelPluginOperations(runtime.db, runtime.schedule, pluginId);
  }
}
