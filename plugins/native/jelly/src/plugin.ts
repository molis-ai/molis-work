import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_REFRESH_ENTRY_KEY, OVERVIEW_TABLE, type PluginDefinition, type PluginWriteOptions } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPartitionStores, localDate, readOnlyPluginDatabase } from "@molis-ai/molis-work-plugin-sdk";
import { createJellyActionHandlers } from "./actions.js";
import { jellyManifest } from "./manifest.js";
import { armJellyWindow, jellyCollection, jellyDue, JellyStore, jellyWindowNeeded, jellyWindowPending, publicationHandlers, rollJellySeriesOverview, type JellyStores } from "./store.js";
import { jellyUiContribution } from "./ui.js";

/** One instance per partition Jelly is enabled in owns that partition's Jelly actions and views. Startup requires the database and fixed versions. Jelly needs no model or settings. */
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
      const roll = async (nowMs = Date.now(), options?: PluginWriteOptions) => {
        const changed = await database.transaction(transaction => {
          // Only membership can change as the clock advances; the facts themselves did not change.
          const ids = () => transaction.all(`SELECT row_id FROM ${OVERVIEW_TABLE} WHERE kind = 'event' ORDER BY row_id`).map(row => row.row_id);
          const before = ids();
          rollJellySeriesOverview(transaction, nowMs);
          const after = ids();
          return before.length !== after.length || before.some((id, index) => id !== after[index]);
        }, options);
        armJellyWindow(database, due, true, nowMs);
        if (changed) ui.invalidate({ topics: ["overview"] });
      };
      if (jellyWindowNeeded(database, localDate()) && (!due || !jellyWindowPending(due))) await roll();
      const stores: JellyStores = createPartitionStores(database, db => new JellyStore(db), {
        label: "Jelly",
        afterWrite: store => { armJellyWindow(database, due); store.changes.tell(ui); },
      });
      if (!services.fixedVersions) throw new ActionError("actions.unredeemed", "The host did not provide fixed versions for Jelly", { text_key: "common.error.unavailable" });
      return {
        views: [jellyUiContribution],
        actions: [...createJellyActionHandlers(stores, ui), ...publicationHandlers(services.fixedVersions, stores)],
        onDue: async (entry, delivery) => {
          if (entry.source === "plugin" && entry.entry_key === OVERVIEW_REFRESH_ENTRY_KEY) {
            const deliveredAt = entry.delivered_at ? Date.parse(entry.delivered_at) : Number.NaN;
            await roll(Number.isFinite(deliveredAt) ? deliveredAt : Date.now(), { before: async () => delivery.beforeEffect() });
            return {};
          }
          return jellyDue(readOnlyPluginDatabase(database, "Jelly"), entry.entry_key, entry.due_at);
        },
      };
    },
  };
}
