import type { AttentionStatus } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { parseJson } from "@molis-ai/molis-work-plugin-sdk";
import {
  feedErrors,
  type FeedApi,
  type FeedClosedAttention,
  type FeedItemDisposition,
  type FeedItemPlace,
  type FeedItemRecord,
  type FeedMaterialRecord,
  type IngestFeedItemInput,
} from "../contract/feed.js";
import { journalReason } from "../helpers.js";
import { ingestFeedItem, upsertFeedMaterial } from "./items-ingest.js";
import {
  createGoalLinks,
  type FeedAttentionPort,
  type FeedModuleOptions,
} from "./items-model.js";
import { createFeedRecords, type FeedRecords } from "./items-records.js";
import type { FeedSql } from "./sql.js";

export type { FeedAttentionPort, FeedJournalEvent, FeedLedgerPort, FeedModuleOptions } from "./items-model.js";
export { FEED_ITEMS_SCHEMA_SQL, feedContentReplicationDefinition } from "./items-model.js";

function activeAttention(attention: FeedAttentionPort, projectId: string, itemId: string) {
  return attention.query.findForSubject(projectId, "feed_item", itemId).filter(entry => entry.status === "open" || entry.status === "in_progress");
}

function settleActiveAttention(attention: FeedAttentionPort, projectId: string, itemId: string, status: AttentionStatus): void {
  for (const entry of activeAttention(attention, projectId, itemId)) attention.commands.setStatus(projectId, entry.entry_id, status);
}

function createFeedDispositions(records: FeedRecords, attention: FeedAttentionPort) {
  const openManualAttention = (projectId: string, itemId: string): void => {
    const stored = attention.commands.ensureFeedItem(projectId, itemId, "manual", { added_by: "web_user" });
    if (stored.entry.status === "done" || stored.entry.status === "dismissed") {
      attention.commands.setStatus(projectId, stored.entry.entry_id, "open");
    }
  };
  const reopenAttention = (projectId: string, itemId: string, kept: FeedClosedAttention): void => {
    const { entry } = attention.commands.create({
      project_id: projectId, subject_type: "feed_item", subject_id: itemId,
      reason: kept.reason, detail: kept.detail, entry_id: kept.entry_id,
    });
    if (entry.status === "done" || entry.status === "dismissed") attention.commands.setStatus(projectId, entry.entry_id, "open");
    if (kept.status === "in_progress" && entry.status !== "in_progress") attention.commands.setStatus(projectId, entry.entry_id, "in_progress");
  };
  /** The entries still waiting as the person sees them, with their own handling. */
  const seenWaiting = (projectId: string, itemId: string): FeedClosedAttention[] => attention.query.seenForSubject(projectId, "feed_item", itemId)
    .filter(entry => entry.status === "open" || entry.status === "in_progress")
    .map(entry => ({ entry_id: entry.entry_id, reason: entry.reason, status: entry.status as FeedClosedAttention["status"], detail: entry.detail }));
  /** Exactly these entries wait again; any other that does is closed. */
  const waitOnly = (projectId: string, itemId: string, entries: readonly FeedClosedAttention[]): void => {
    const returning = new Set(entries.map(entry => entry.entry_id));
    for (const entry of activeAttention(attention, projectId, itemId)) {
      if (!returning.has(entry.entry_id)) attention.commands.setStatus(projectId, entry.entry_id, "dismissed");
    }
    for (const entry of entries) reopenAttention(projectId, itemId, entry);
  };
  const place = (projectId: string, itemId: string): FeedItemPlace => {
    const { disposition } = records.get(projectId, itemId);
    const kept = records.db.get<{ ignored_from: FeedItemPlace["ignored_from"]; ignored_attention_json: string }>(
      "SELECT ignored_from, ignored_attention_json FROM feed_items WHERE item_id = ?", itemId)!;
    return { disposition, ignored_from: kept.ignored_from, ignored: parseJson<FeedClosedAttention[]>(kept.ignored_attention_json, []), waiting: seenWaiting(projectId, itemId) };
  };
  return {
    place,
    putBack: (projectId: string, itemId: string, revision: number, before: FeedItemPlace): FeedItemRecord =>
      records.db.transaction(() => {
        if (records.get(projectId, itemId).revision !== revision) throw feedErrors.revision_conflict("Feed item changed after the change being undone", { key: "feed.error.undo-changed" });
        const at = records.now().toISOString(), ignored = before.disposition === "archived";
        records.db.run("UPDATE feed_items SET disposition = ?, ignored_from = ?, ignored_attention_json = ?, revision = revision + 1, updated_at = ? WHERE item_id = ?",
          before.disposition, ignored ? before.ignored_from : null, ignored ? JSON.stringify(before.ignored) : "[]", at, itemId);
        waitOnly(projectId, itemId, before.waiting);
        records.appendEvent(projectId, itemId, "feed_item.restored", "feed_item.restored", journalReason("feed.journal.item-change-undone"), { disposition: before.disposition }, at);
        return records.get(projectId, itemId);
      }),
    setDisposition: (projectId: string, itemId: string, disposition: FeedItemDisposition): FeedItemRecord =>
      records.db.transaction(() => {
        const current = records.get(projectId, itemId);
        if (current.disposition === disposition) {
          if (disposition === "inbox") openManualAttention(projectId, itemId);
          return records.get(projectId, itemId);
        }
        if (current.disposition === "archived") {
          throw feedErrors.invalid_transition("The Feed item is ignored", { key: "feed.error.item-ignored" });
        }
        if (disposition === "inbox") {
          openManualAttention(projectId, itemId);
          return records.get(projectId, itemId);
        }
        const at = records.now().toISOString();
        if (disposition === "archived") {
          const closed = seenWaiting(projectId, itemId);
          records.db.run("UPDATE feed_items SET disposition = 'archived', ignored_from = ?, ignored_attention_json = ?, revision = revision + 1, updated_at = ? WHERE item_id = ?",
            current.disposition, JSON.stringify(closed), at, itemId);
        } else {
          records.db.run("UPDATE feed_items SET disposition = ?, revision = revision + 1, updated_at = ? WHERE item_id = ?",
            disposition, at, itemId);
        }
        settleActiveAttention(attention, projectId, itemId, disposition === "archived" ? "dismissed" : "done");
        records.appendEvent(projectId, itemId, `feed_item.${disposition}`, `feed_item.${disposition}`, journalReason(disposition === "archived"
          ? "feed.journal.item-ignored" : disposition === "promoted" ? "feed.journal.item-promoted" : "feed.journal.item-saved"), {}, at);
        return records.get(projectId, itemId);
      }),
    restore: (projectId: string, itemId: string): FeedItemRecord =>
      records.db.transaction(() => {
        const current = records.get(projectId, itemId);
        if (current.disposition !== "archived") return current;
        const at = records.now().toISOString();
        records.db.run("UPDATE feed_items SET disposition = 'inbox', ignored_from = NULL, ignored_attention_json = '[]', revision = revision + 1, updated_at = ? WHERE item_id = ?", at, itemId);
        settleActiveAttention(attention, projectId, itemId, "dismissed");
        records.appendEvent(projectId, itemId, "feed_item.restored", "feed_item.restored", journalReason("feed.journal.item-restored"), {}, at);
        return records.get(projectId, itemId);
      }),
    undoIgnore: (projectId: string, itemId: string): FeedItemRecord =>
      records.db.transaction(() => {
        const current = records.get(projectId, itemId);
        if (current.disposition !== "archived") return current;
        const { ignored_from, ignored } = place(projectId, itemId), back = ignored_from ?? "inbox";
        const at = records.now().toISOString();
        records.db.run("UPDATE feed_items SET disposition = ?, ignored_from = NULL, ignored_attention_json = '[]', revision = revision + 1, updated_at = ? WHERE item_id = ?", back, at, itemId);
        waitOnly(projectId, itemId, ignored);
        records.appendEvent(projectId, itemId, "feed_item.restored", "feed_item.restored", journalReason("feed.journal.item-ignore-undone"), { disposition: back }, at);
        return records.get(projectId, itemId);
      }),
    markRead: (projectId: string, itemId: string): FeedItemRecord =>
      records.db.transaction(() => {
        const current = records.get(projectId, itemId);
        if (current.read_at) return current;
        const at = records.now().toISOString();
        records.db.run("UPDATE feed_items SET read_at = ?, updated_at = ? WHERE item_id = ?", at, at, itemId);
        records.appendEvent(projectId, itemId, "feed_item.read", "feed_item.read", journalReason("feed.journal.item-read"), {}, at);
        return records.get(projectId, itemId);
      }),
    linkGoal: (projectId: string, itemId: string, goalId: string, disposition: "promoted"): FeedItemRecord =>
      records.db.transaction(() => {
        const current = records.get(projectId, itemId);
        if (current.disposition === "archived") {
          throw feedErrors.invalid_transition("The Feed item is ignored", { key: "feed.error.item-ignored" });
        }
        if (current.linked_goal_id === goalId && current.disposition === disposition) return current;
        const at = records.now().toISOString();
        records.goalLinks.set(projectId, itemId, goalId, at);
        records.db.run("UPDATE feed_items SET disposition = ?, revision = revision + 1, updated_at = ? WHERE item_id = ?", disposition, at, itemId);
        settleActiveAttention(attention, projectId, itemId, "done");
        records.appendEvent(projectId, itemId, "feed_item.promoted", "feed_item.promoted", journalReason("feed.journal.item-promoted"), { goal_id: goalId }, at);
        return records.get(projectId, itemId);
      }),
    attachGoal: (projectId: string, itemId: string, goalId: string): FeedItemRecord =>
      records.db.transaction(() => {
        const current = records.get(projectId, itemId);
        if (current.disposition !== "archived") throw feedErrors.invalid_transition("Link-only updates require an ignored item", { key: "common.error.invalid" });
        if (current.linked_goal_id === goalId) return current;
        const at = records.now().toISOString();
        records.goalLinks.set(projectId, itemId, goalId, at);
        records.db.run("UPDATE feed_items SET ignored_from = 'promoted', ignored_attention_json = '[]', revision = revision + 1, updated_at = ? WHERE item_id = ?", at, itemId);
        records.appendEvent(projectId, itemId, "feed_item.promoted", "feed_item.promoted", journalReason("feed.journal.item-promoted"), { goal_id: goalId }, at);
        return records.get(projectId, itemId);
      }),
    deleteBySource: (projectId: string, sourceId: string): number => {
      const { db } = records;
      return db.transaction(() => {
        const at = records.now().toISOString();
        let removed = 0;
        for (;;) {
          const ids = db.all<{ item_id: string; disposition: string }>("SELECT item_id, disposition FROM feed_items WHERE source_id = ? ORDER BY item_id LIMIT 200", sourceId);
          if (!ids.length) return removed;
          for (const { item_id: itemId, disposition } of ids) {
            records.goalLinks.remove(projectId, itemId);
            attention.commands.deleteSubject(projectId, "feed_item", itemId);
            db.run("DELETE FROM feed_items WHERE item_id = ?", itemId);
            records.appendEvent(projectId, itemId, "feed_item.deleted", "feed_item.deleted", journalReason("feed.journal.item-history-deleted"), { source_id: sourceId }, at, disposition !== "archived");
            removed++;
          }
        }
      });
    },
  };
}

export class FeedModule implements FeedApi {
  readonly query: FeedApi["query"];
  readonly commands: FeedApi["commands"];
  readonly events: FeedApi["events"];

  constructor(db: FeedSql, attention: FeedAttentionPort, options: FeedModuleOptions) {
    const records = createFeedRecords(db, createGoalLinks(options.ledger), options);
    const dispositions = createFeedDispositions(records, attention);
    this.query = {
      list: records.list,
      directory: records.directory,
      materials: records.materials,
      hasVersion: records.hasVersion,
      facets: records.facets,
      publishedDates: records.publishedDates,
      get: records.get,
      exists: records.exists,
      place: dispositions.place,
      countBySource: records.countBySource,
      findByLinkedGoal: records.findByLinkedGoal,
    };
    this.commands = {
      ingest: (input: IngestFeedItemInput) => ingestFeedItem(records, attention, input),
      upsertMaterial: (material: FeedMaterialRecord) => upsertFeedMaterial(records, material),
      setDisposition: dispositions.setDisposition,
      restore: dispositions.restore,
      undoIgnore: dispositions.undoIgnore,
      putBack: dispositions.putBack,
      markRead: dispositions.markRead,
      linkGoal: dispositions.linkGoal,
      attachGoal: dispositions.attachGoal,
      deleteBySource: dispositions.deleteBySource,
    };
    this.events = { list: records.listEvents };
  }
}
