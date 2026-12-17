import { feedErrors } from "../../contract/feed.js";
import type { AttentionStatus } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { FeedItemDisposition, FeedItemRecord } from "../../contract/feed.js";
import type { FeedRecords } from "./records.js";
import type { FeedAttentionPort } from "./types.js";
import { journalReason } from "../../journal-reason.js";

/** What happens to an item after it is in the Feed: its disposition, read mark, Goal link, and removal with its source. */
export class FeedDispositions {
  constructor(private readonly records: FeedRecords, private readonly attention: FeedAttentionPort) {}

  setDisposition(
    projectId: string,
    itemId: string,
    disposition: FeedItemDisposition,
  ): FeedItemRecord {
    // On this machine the last action wins (spec slimming §5.8); devices disagreeing meet at the sync conflict exit, not here.
    return this.records.db.transaction(() => {
      const current = this.records.get(projectId, itemId);
      if (current.disposition === disposition) {
        if (disposition === "inbox") this.openManualAttention(projectId, itemId);
        return this.records.get(projectId, itemId);
      }
      // An ignored item is brought back by restore, never by admitting it to the Inbox or by another disposition.
      if (current.disposition === "archived") {
        throw feedErrors.invalid_transition("The Feed item is ignored", { key: "feed.error.item-ignored" });
      }
      if (disposition === "inbox") {
        this.openManualAttention(projectId, itemId);
        return this.records.get(projectId, itemId);
      }
      const at = this.records.now().toISOString();
      this.records.db.run(`
        UPDATE feed_items
        SET disposition = ?, revision = revision + 1, updated_at = ?
        WHERE item_id = ?
      `, disposition, at, itemId);
      settleActiveAttention(this.attention, projectId, itemId, disposition === "archived" ? "dismissed" : "done");
      this.records.appendEvent(
        projectId,
        itemId,
        `feed_item.${disposition}`,
        `feed_item.${disposition}`,
        journalReason("feed.journal.item-marked", { disposition }),
        {},
        at,
      );
      return this.records.get(projectId, itemId);
    });
  }

  restore(projectId: string, itemId: string): FeedItemRecord {
    return this.records.db.transaction(() => {
      const current = this.records.get(projectId, itemId);
      if (current.disposition !== "archived") return current;
      const at = this.records.now().toISOString();
      this.records.db.run(`
        UPDATE feed_items
        SET disposition = 'inbox', revision = revision + 1, updated_at = ?
        WHERE item_id = ?
      `, at, itemId);
      settleActiveAttention(this.attention, projectId, itemId, "dismissed");
      this.records.appendEvent(
        projectId,
        itemId,
        "feed_item.restored",
        "feed_item.restored",
        journalReason("feed.journal.item-restored"),
        {},
        at,
      );
      return this.records.get(projectId, itemId);
    });
  }

  markRead(projectId: string, itemId: string): FeedItemRecord {
    return this.records.db.transaction(() => {
      const current = this.records.get(projectId, itemId);
      if (current.read_at) return current;
      const at = this.records.now().toISOString();
      this.records.db.run(`
        UPDATE feed_items SET read_at = ?, updated_at = ?
        WHERE item_id = ?
      `, at, at, itemId);
      this.records.appendEvent(
        projectId,
        itemId,
        "feed_item.read",
        "feed_item.read",
        journalReason("feed.journal.item-read"),
        {},
        at,
      );
      return this.records.get(projectId, itemId);
    });
  }

  linkGoal(
    projectId: string,
    itemId: string,
    goalId: string,
    disposition: "promoted",
  ): FeedItemRecord {
    return this.records.db.transaction(() => {
      const current = this.records.get(projectId, itemId);
      if (current.disposition === "archived") {
        throw feedErrors.invalid_transition("The Feed item is ignored", { key: "feed.error.item-ignored" });
      }
      if (current.linked_goal_id === goalId && current.disposition === disposition) return current;
      const at = this.records.now().toISOString();
      this.records.goalLinks.set(projectId, itemId, goalId, at);
      this.records.db.run(`
        UPDATE feed_items
        SET disposition = ?, revision = revision + 1, updated_at = ?
        WHERE item_id = ?
      `, disposition, at, itemId);
      settleActiveAttention(this.attention, projectId, itemId, "done");
      this.records.appendEvent(
        projectId,
        itemId,
        "feed_item.promoted",
        "feed_item.promoted",
        journalReason("feed.journal.item-promoted"),
        { goal_id: goalId },
        at,
      );
      return this.records.get(projectId, itemId);
    });
  }

  /**
   * A promotion asked before the item was ignored: its Goal is already made, so it is linked (no Goal is left that no item points to) and
   * the item stays ignored, the later of the two acts; restoring it later finds the Goal through the link. Only that case comes here.
   */
  attachGoal(projectId: string, itemId: string, goalId: string): FeedItemRecord {
    return this.records.db.transaction(() => {
      const current = this.records.get(projectId, itemId);
      if (current.disposition !== "archived") throw feedErrors.invalid_transition("Link-only updates require an ignored item", { key: "common.error.invalid" });
      if (current.linked_goal_id === goalId) return current;
      const at = this.records.now().toISOString();
      this.records.goalLinks.set(projectId, itemId, goalId, at);
      this.records.db.run("UPDATE feed_items SET revision = revision + 1, updated_at = ? WHERE item_id = ?", at, itemId);
      this.records.appendEvent(projectId, itemId, "feed_item.promoted", "feed_item.promoted", journalReason("feed.journal.item-promoted"), { goal_id: goalId }, at);
      return this.records.get(projectId, itemId);
    });
  }

  deleteBySource(projectId: string, sourceId: string): number {
    const { db } = this.records;
    return db.transaction(() => {
      const at = this.records.now().toISOString();
      let removed = 0;
      for (;;) {
        const ids = db.all<{ item_id: string; disposition: string }>("SELECT item_id, disposition FROM feed_items WHERE source_id = ? ORDER BY item_id LIMIT 200", sourceId);
        if (!ids.length) return removed;
        for (const { item_id: itemId, disposition } of ids) {
          this.records.goalLinks.remove(projectId, itemId);
          this.attention.commands.deleteSubject(projectId, "feed_item", itemId);
          db.run("DELETE FROM feed_items WHERE item_id = ?", itemId);
          this.records.appendEvent(projectId, itemId, "feed_item.deleted", "feed_item.deleted", journalReason("feed.journal.item-history-deleted"), { source_id: sourceId }, at, disposition !== "archived");
          removed++;
        }
      }
    });
  }

  private openManualAttention(projectId: string, itemId: string): void {
    const stored = this.attention.commands.ensureFeedItem(
      projectId,
      itemId,
      "manual",
      { added_by: "web_user" },
    );
    if (stored.entry.status === "done" || stored.entry.status === "dismissed") {
      this.attention.commands.setStatus(projectId, stored.entry.entry_id, "open");
    }
  }
}

/**
 * An item can be in the Inbox for more than one reason at once (the person added it, a capture rule admitted it,
 * a capture-out failure). What happens to the item happens to all of those entries, in the item's transaction.
 */
function settleActiveAttention(attention: FeedAttentionPort, projectId: string, itemId: string, status: AttentionStatus): void {
  for (const entry of attention.query.findForSubject(projectId, "feed_item", itemId)) {
    if (entry.status === "open" || entry.status === "in_progress") {
      attention.commands.setStatus(projectId, entry.entry_id, status);
    }
  }
}
