import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  PluginDatabase,
  PluginDatabaseTransaction,
  PluginDueClient,
  PluginNotificationClient,
  PluginNotificationInput,
  PluginSqlValue,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { overviewRows } from "@molis-ai/molis-work-plugin-sdk";
import { syncScheduleRunRows } from "./missed-runs.js";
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
