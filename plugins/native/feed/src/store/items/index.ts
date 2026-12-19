import type {
  FeedApi,
  FeedItemDisposition,
  FeedMaterialRecord,
  IngestFeedItemInput,
} from "../../contract/feed.js";
import { FeedDispositions } from "./dispositions.js";
import { FeedGoalLinks } from "./goal-links.js";
import { FeedIngest } from "./ingest.js";
import { FeedRecords } from "./records.js";
import type { FeedSql } from "../sql.js";
import type { FeedAttentionPort, FeedModuleOptions } from "./types.js";

export type { FeedAttentionPort, FeedJournalEvent, FeedLedgerPort, FeedModuleOptions } from "./types.js";
export { FEED_ITEMS_SCHEMA_SQL } from "./schema.js";
export { feedContentReplicationDefinition } from "./replication.js";

export class FeedModule implements FeedApi {
  readonly query: FeedApi["query"];
  readonly commands: FeedApi["commands"];
  readonly events: FeedApi["events"];

  constructor(db: FeedSql, attention: FeedAttentionPort, options: FeedModuleOptions) {
    const records = new FeedRecords(db, new FeedGoalLinks(options.ledger), options);
    const ingest = new FeedIngest(records, attention);
    const dispositions = new FeedDispositions(records, attention);
    this.query = {
      list: (projectId, page) => records.list(projectId, page),
      materials: (projectId, itemId, cursor, limit) => records.materials(projectId, itemId, cursor, limit),
      hasVersion: (sourceId, externalId, hash) => records.hasVersion(sourceId, externalId, hash),
      facets: () => records.facets(),
      get: (projectId, itemId, materials) => records.get(projectId, itemId, materials),
      exists: (itemId: string) => records.exists(itemId),
      countBySource: (sourceId: string) => records.countBySource(sourceId),
      findByLinkedGoal: (projectId: string, goalId: string, itemId?: string) =>
        records.findByLinkedGoal(projectId, goalId, itemId),
    };
    this.commands = {
      ingest: (input: IngestFeedItemInput) => ingest.ingest(input),
      upsertMaterial: (material: FeedMaterialRecord) => ingest.upsertMaterial(material),
      setDisposition: (projectId: string, itemId: string, disposition: FeedItemDisposition) =>
        dispositions.setDisposition(projectId, itemId, disposition),
      restore: (projectId: string, itemId: string) =>
        dispositions.restore(projectId, itemId),
      undoIgnore: (projectId: string, itemId: string) => dispositions.undoIgnore(projectId, itemId),
      markRead: (projectId: string, itemId: string) => dispositions.markRead(projectId, itemId),
      linkGoal: (projectId: string, itemId: string, goalId: string, disposition: "promoted") =>
        dispositions.linkGoal(projectId, itemId, goalId, disposition),
      attachGoal: (projectId: string, itemId: string, goalId: string) => dispositions.attachGoal(projectId, itemId, goalId),
      deleteBySource: (projectId: string, sourceId: string) => dispositions.deleteBySource(projectId, sourceId),
    };
    this.events = { list: (projectId: string, itemId?: string) => records.listEvents(projectId, itemId) };
  }
}
