import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabase, PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { createPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { createBriefHandlers, createFixHandlers, createNextHandlers, type BriefPorts } from "./briefs.js";
import { workBriefManifest } from "./manifest.js";
import { BRIEF_KIND } from "./model.js";
import { createPresentationHandlers } from "./presentation.js";
import { BriefStore, briefCollection, workBriefErrors } from "./store.js";
import { workBriefUiContribution } from "./ui.js";

/** The partition's library, read on its own connection and written one transaction per call. */
export function briefStores(database: PluginDatabase, partitionId: string, fixed?: PluginFixedVersionsClient): Pick<BriefPorts, "read" | "write"> {
  return createPartitionStores(
    database,
    (db, readonly) => new BriefStore(readonly ? { get: db.get, all: db.all, requests: db.requests } : db, partitionId, fixed),
    { label: "Work Brief" },
  );
}
export const newBriefId = (prefix: string) => `${prefix}-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

/**
 * Work Brief in one partition (the personal space or a project): the partition's briefs and the page. Its rows are in the partition's own
 * library (`databases.partition`); everything of another plugin is read through the action directory as the caller (`actions:delegate`).
 * Without a library (no Home) the instance still starts and its actions answer `work_brief.unavailable`.
 */
export function createWorkBriefPlugin(): PluginDefinition {
  return { manifest: workBriefManifest,
    syncProjection: (_id, scope) => ({ records: briefCollection(scope.projectId) }),
    async start(context) {
    // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
    const projectId = context.project_id, database = context.services?.database, directory = context.services?.actions?.directory;
    if (!projectId) throw new ActionError("actions.scope_mismatch", "Work Brief requires a partition", { text_key: "common.error.forbidden" });
    const missing = (): never => { throw workBriefErrors.unavailable("A required Work Brief service is unavailable", { key: "common.error.unavailable" }); };
    const stores: Pick<BriefPorts, "read" | "write"> = database ? briefStores(database, projectId, context.services.fixedVersions) : { read: missing, write: missing };
    const ports: BriefPorts = { ...stores, now: () => new Date().toISOString(), newId: newBriefId,
      directory: () => directory ?? missing(),
      invalidate(brief, change) {
        const topics: InvalidateTopic[] = ["self"];
        if (change !== "proposal") {
          topics.push("search"); // A version or pin changes the indexed revision and modification time.
          if (change === "version" || brief.scope === "topic") topics.push("home"); // Lede, topic ordering or waiting count.
          if (change === "version" && brief.scope === "home") topics.push("overview");
        }
        context.services?.ui?.invalidate({ topics, subjects: [{ kind: BRIEF_KIND, id: brief.brief_id }],
          // A pin is kept beside the brief, which stays as it was.
          ...(change === "pin" ? { objects: "same" as const } : {}) });
      } };
    return { views: [workBriefUiContribution], actions: [...createBriefHandlers(ports), ...createNextHandlers(ports), ...createPresentationHandlers(ports),
      ...createFixHandlers(ports, context.services?.fixedVersions ?? { fix: missing, readJson: missing, matchesJson: missing })] };
  } };
}
