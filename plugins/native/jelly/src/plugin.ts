import { publicationHandlers } from "./publication.js";
import { jellyCollection } from "./replication.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { localDate } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createJellyActionHandlers } from "./actions.js";
import { OVERVIEW_REFRESH_ENTRY_KEY, OVERVIEW_TABLE } from "@molis-ai/molis-work-contracts/platform/plugin";
import { armJellyWindow, jellyDue, jellyWindowNeeded, jellyWindowPending } from "./overview.js";
import { jellyManifest } from "./manifest.js";
import { JellyStore, rollJellySeriesOverview, type JellyStores } from "./store.js";
import { jellyUiContribution } from "./ui.js";

/** One instance per partition Jelly is enabled in owns that partition's Jelly actions and views. It needs its database and nothing else: no model, no settings. */
export function createJellyPlugin(): PluginDefinition {
  return {
    manifest: jellyManifest,
    syncProjection(_id, { projectId, database, due }) {
      const refresh = () => { if (database) armJellyWindow(database, due); };
      return { records: jellyCollection(projectId), afterApply: refresh, afterRetry: refresh };
    },
    async start(context) {
      // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
      const services = context.services;
      if (!services?.database) throw new ActionError("actions.unredeemed", "The host did not provide the Jelly database", { text_key: "common.error.unavailable" });
      const { database, due, ui } = services;
      const readOnly = () => {
        throw new ActionError("actions.execution_failed", "Jelly reads do not write", { text_key: "common.error.internal" });
      };
      const roll = async (check: () => void, nowMs = Date.now()) => {
        const changed = await database.transaction(
          async () => check(),
          transaction => {
            // Only membership can change as the clock advances; the facts themselves did not change.
            const ids = () => transaction.all(`SELECT row_id FROM ${OVERVIEW_TABLE} WHERE kind = 'event' ORDER BY row_id`).map(row => row.row_id);
            const before = ids();
            rollJellySeriesOverview(transaction, nowMs);
            const after = ids();
            return before.length !== after.length || before.some((id, index) => id !== after[index]);
          },
        );
        armJellyWindow(database, due, true, nowMs);
        if (changed) ui.invalidate({ topics: ["overview"] });
      };
      if (
        jellyWindowNeeded(database, localDate()) &&
        (!due || !jellyWindowPending(due))
      )
        await roll(() => context.requireGrant("storage:private"));
      const stores: JellyStores = {
        read: (run) =>
          run(
            new JellyStore({
              get: (sql, parameters) => database.get(sql, parameters),
              all: (sql, parameters) => database.all(sql, parameters),
              run: readOnly,
              savepoint: readOnly,
            }),
          ),
        write: async (caller, run) => {
          const result = await database.transaction(
            () => caller.beforeEffect(),
            (transaction) => run(new JellyStore(transaction)),
          );
          armJellyWindow(database, due);
          return result;
        },
      };
      if (!services.fixedVersions) throw new ActionError("actions.unredeemed", "The host did not provide fixed versions for Jelly", { text_key: "common.error.unavailable" });
      return {

        views: [jellyUiContribution],
        actions: [...createJellyActionHandlers(stores, ui), ...publicationHandlers(services.fixedVersions, stores)],
        onDue: async (entry, delivery) => {
          if (entry.source === "plugin" && entry.entry_key === OVERVIEW_REFRESH_ENTRY_KEY) {
            const deliveredAt = entry.delivered_at ? Date.parse(entry.delivered_at) : Number.NaN;
            await roll(delivery.beforeEffect, Number.isFinite(deliveredAt) ? deliveredAt : Date.now());
            return {};
          }
          return jellyDue({ get: database.get.bind(database), run: readOnly }, entry.entry_key, entry.due_at);
        },
      };
    },
  };
}
