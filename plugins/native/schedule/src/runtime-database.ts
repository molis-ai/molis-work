import { setTimeout } from "node:timers/promises";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  PluginDatabase,
  PluginDatabaseTransaction,
  PluginDueClient,
  PluginInstallationClient,
  PluginJobControl,
  PluginNotificationClient,
  PluginNotificationInput,
  PluginSqlValue,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { overviewRows } from "@molis-ai/molis-work-plugin-sdk";
import { settleMissedScheduleJobs, syncScheduleRunRows } from "./missed-runs.js";
import { cancelPluginOperations, listScheduledOperations, reconcileScheduledOperations } from "./operations.js";
import { cancelPluginReminders } from "./reminders.js";
import { rescheduleEnabledConversationTasks } from "./wakeup.js";
import {
  applyScheduleDueChanges,
  createOwnScheduleJobs,
  syncAllScheduleDue,
  type OwnScheduleJobs,
  type ScheduleDueChange,
} from "./own-scheduler.js";
import type { ScheduleTaskDatabase } from "./tasks.js";

interface PendingNotificationRow {
  readonly key: string;
  readonly payload_json: string;
}

/**
 * Schedule's own WAL partition database runtime (113-4):
 * - Owns `schedule_jobs`, tasks, reminders, operations, missed runs, `schedule_pending_notifications`, and `molis_overview_rows`
 *   in Schedule's own WAL DB (`services.database`).
 * - Synchronizes `services.due` post-commit on every write so the Home due timer wakes Schedule on time without keeping
 *   the partition open.
 * - Records pending notification intents inside the WAL commit and delivers them post-commit via `services.notifications.send`
 *   only after re-checking `beforeEffect()` (s-own-library-decisions-1206 #2, C-09).
 */
export function scheduleRuntimeDatabase(
  database: PluginDatabase,
  notifications: PluginNotificationClient,
  options: { readonly due?: PluginDueClient; readonly now?: () => number } = {},
) {
  let active: {
    transaction: PluginDatabaseTransaction;
    dueChanges: ScheduleDueChange[];
    afterCommit: Array<() => void>;
    pendingNotifications: Array<{ key: string; input: PluginNotificationInput }>;
  } | undefined;

  const current = () => {
    if (!active) throw new ActionError("actions.forbidden", "Schedule write requires an active transaction", { text_key: "common.error.forbidden" });
    return active;
  };

  const values = (parameters: readonly unknown[]): PluginSqlValue[] => parameters.map(value => {
    if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "bigint" || value instanceof Uint8Array) return value;
    throw new ActionError("actions.input_invalid", "Invalid Schedule SQL parameter", { text_key: "common.error.invalid" });
  });

  const db: ScheduleTaskDatabase = {
    exec: () => { throw new ActionError("actions.forbidden", "Only the manifest may define the Schedule schema", { text_key: "common.error.forbidden" }); },
    prepare: sql => ({
      get: (...parameters) => (active?.transaction ?? database).get(sql, values(parameters)),
      all: (...parameters) => (active?.transaction ?? database).all(sql, values(parameters)),
      run: (...parameters) => current().transaction.run(sql, values(parameters)),
    }),
    transaction: operation => {
      const execute = () => { current(); const result = operation(); requireSynchronous(result); return result; };
      return Object.assign(execute, { immediate: execute });
    },
  };

  const now = () => new Date(options.now?.() ?? Date.now());
  const schedule: OwnScheduleJobs = createOwnScheduleJobs(db, {
    now,
    onDueChange: change => { current().dueChanges.push(change); },
    afterCommit: effect => { current().afterCommit.push(effect); },
  });

  const deliverPending = async (
    beforeEffect: () => Promise<void>,
    entries: readonly { readonly key: string; readonly input: PluginNotificationInput }[],
  ): Promise<void> => {
    for (const entry of entries) {
      // C-09 (s-own-library-decisions-1206 #2): re-check authority right before sending; if disabled/revoked/cancelled, discard without sending.
      await beforeEffect();
      await notifications.send(entry.input);
      // Clear the sent intent from Schedule's own WAL DB. If cancelled after send, PluginNotificationQueue deduplicates by key.
      try {
        await database.transaction(beforeEffect, tx => {
          tx.run("DELETE FROM schedule_pending_notifications WHERE key = ?", [entry.key]);
        });
      } catch { /* best-effort cleanup after confirmed delivery */ }
    }
  };

  return {
    db,
    schedule,
    notify(input: PluginNotificationInput): void {
      const write = current();
      write.transaction.run(
        "INSERT OR IGNORE INTO schedule_pending_notifications (key, payload_json, created_at) VALUES (?, ?, ?)",
        [input.key, JSON.stringify(input), now().toISOString()],
      );
      write.pendingNotifications.push({ key: input.key, input });
    },
    syncDue(): void {
      syncAllScheduleDue(options.due, schedule.list());
    },
    async drainPendingNotifications(beforeEffect: () => Promise<void>): Promise<void> {
      const rows = database.all("SELECT key, payload_json FROM schedule_pending_notifications ORDER BY created_at ASC, key ASC") as unknown as PendingNotificationRow[];
      if (rows.length === 0) return;
      const entries: Array<{ key: string; input: PluginNotificationInput }> = [];
      for (const row of rows) {
        try {
          entries.push({ key: row.key, input: JSON.parse(row.payload_json) as PluginNotificationInput });
        } catch {
          await database.transaction(beforeEffect, tx => {
            tx.run("DELETE FROM schedule_pending_notifications WHERE key = ?", [row.key]);
          });
        }
      }
      await deliverPending(beforeEffect, entries);
    },
    async write<T>(beforeEffect: () => Promise<void>, operation: () => T): Promise<T> {
      const committed = await database.transaction(beforeEffect, transaction => {
        if (active) throw new ActionError("actions.forbidden", "Schedule transaction cannot be reentered", { text_key: "common.error.forbidden" });
        const state = {
          transaction,
          dueChanges: [] as ScheduleDueChange[],
          afterCommit: [] as Array<() => void>,
          pendingNotifications: [] as Array<{ key: string; input: PluginNotificationInput }>,
        };
        active = state;
        try {
          const value = operation();
          requireSynchronous(value);
          syncScheduleRunRows(transaction, overviewRows(transaction), db, schedule.list(), options.now?.() ?? Date.now());
          return {
            value,
            dueChanges: state.dueChanges,
            afterCommit: state.afterCommit,
            pendingNotifications: state.pendingNotifications,
          };
        } finally {
          active = undefined;
        }
      });
      for (const effect of committed.afterCommit) effect();
      if (committed.dueChanges.length > 0) {
        try { applyScheduleDueChanges(options.due, committed.dueChanges); } catch { /* reconciled on next pass if stopped */ }
      }
      if (committed.pendingNotifications.length > 0) {
        await deliverPending(beforeEffect, committed.pendingNotifications);
      }
      return committed.value;
    },
  };
}

export type ScheduleRuntime = ReturnType<typeof scheduleRuntimeDatabase>;

/** Only explicit uninstall with no live installation for the same plugin UUID removes its reminders and operations. */
function pruneUninstalledSchedules(runtime: ScheduleRuntime, installations: PluginInstallationClient): void {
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

/** No work starts inside activation: Runtime first registers the contribution and marks its installation running. */
export async function reconcileSchedule(runtime: ScheduleRuntime, installations: PluginInstallationClient, control: PluginJobControl, changed: () => void = () => undefined): Promise<void> {
  await setTimeout(0, undefined, { signal: control.signal });
  while (!control.signal.aborted) {
    // A task stopped or set for its next time after its round, or a one-time item ended after its missed grace: the open page shows
    // it again (96-2), told once per pass and only by a job whose authority is still current. Set inside Schedule's write; when
    // something after it fails, the page is told anyway (a write that did not go in only costs the page one more read).
    let rescheduled = false;
    const tell = () => { if (rescheduled) { rescheduled = false; changed(); } };
    try {
      await runtime.write(control.beforeEffect, () => {
        const nowMs = Date.now();
        pruneUninstalledSchedules(runtime, installations);
        const missed = settleMissedScheduleJobs(runtime.db, runtime.schedule, nowMs);
        reconcileScheduledOperations(runtime.db, runtime.schedule);
        const moved = rescheduleEnabledConversationTasks(runtime.db, runtime.schedule);
        rescheduled = missed || moved;
      });
      control.assert_authority_current();
      runtime.syncDue();
      await runtime.drainPendingNotifications(control.beforeEffect);
      // Reconcile finished, but this round may have been cancelled or stripped of authority while it ran: only a still-current job may say so.
      control.assert_authority_current();
      tell();
    } catch {
      control.assert_authority_current();
      // Something after Schedule's own write failed (a notice it settles): the write still shows on the open page now, not at some
      // later change (the next pass may have nothing to reschedule).
      tell();
    }
    await setTimeout(5_000, undefined, { signal: control.signal });
  }
}
