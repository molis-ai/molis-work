import assert from "node:assert/strict";
import { runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { SCHEDULE_PLUGIN_ID } from "@molis-ai/molis-work-plugin-schedule";
import { withPersonNotices } from "../../apps/local-host/dist/notifications/person-notices.js";

/** Fires the Home due timer at `at` and counts how many Schedule entries in `projectId` were due and settled. */
export async function fireScheduleDue(home: string, projectId: string, at: string | Date): Promise<{ invoked: number; failed: number; skipped: number }> {
  const target = at instanceof Date ? at : new Date(at);
  const services = runningPartitionPlatformServices(home);
  assert.ok(services, "Home PartitionPlatformServices must be running");
  const listDue = () => services.due.entries({ partition_id: projectId }).items
    .filter(entry => entry.plugin_id === SCHEDULE_PLUGIN_ID && Date.parse(entry.due_at) <= target.getTime());
  const before = listDue();
  await services.timer.fire(target);
  const still = new Set(listDue().map(entry => `${entry.entry_key}@${entry.due_at}`));
  let failed = 0;
  for (const entry of before) {
    if (still.has(`${entry.entry_key}@${entry.due_at}`)) failed += 1;
  }
  return { invoked: before.length - failed, failed, skipped: 0 };
}

/** What Schedule has told the person in one project, oldest first. */
export const scheduleTold = (home: string, projectId: string) =>
  (withPersonNotices(home, false, ({ all }) => all.current()) ?? []).filter(row => row.owner_id === SCHEDULE_PLUGIN_ID && row.partition_id === projectId).reverse();
