import type { PluginNotificationClient } from "@molis-ai/molis-work-contracts/platform/notifications";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FeedApplication } from "./application.js";
import { FEED_PLUGIN_ID } from "./constants.js";
import type { FeedSql } from "./store/sql.js";

export const NEW_MAIL_CHANNEL_ID = "new-mail";

/** The batch of each source the person was told about and has not finished: what came in at `since` or later. */
export const FEED_NEW_MAIL_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS feed_new_mail (
      source_id TEXT PRIMARY KEY,
      since TEXT NOT NULL
    );
`;

/** One write of Feed's own, for whoever is asking. */
type Commit = <T>(body: () => T) => Promise<T>;
interface Batch { readonly source_id: string; readonly since: string }

/** In the list and not opened: the same messages whose row in Feed carries the unread ring. */
const UNREAD = "read_at IS NULL AND disposition = 'inbox'";

/**
 * Tells the person that a source brought something in while nobody was looking, one notification a source. More of the same batch says
 * the new number under the same key; once the person has opened or filed any of it they have seen that one, so what comes next is a batch
 * of its own. It is over when nothing of it is unread, or when its source is paused or gone.
 *
 * Telling and taking down take turns, so a batch that is being closed never takes the next one down with it.
 */
export class NewMail {
  #turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly ports: {
    readonly projectId: string;
    readonly sql: FeedSql;
    readonly sources: () => Pick<FeedApplication["sources"], "list">;
    readonly notifications: PluginNotificationClient;
  }) {}

  /** Says what a scheduled pull that began at `from` brought in, if anything. */
  async tell(sourceId: string, from: string, commit: Commit): Promise<void> {
    await this.#inTurn(async () => {
      const source = this.#following(sourceId);
      if (!source || this.#unread(sourceId, from) === 0) return;
      let since = this.#batches().find(batch => batch.source_id === sourceId)?.since;
      if (since === undefined || this.#touched(sourceId, since)) {
        if (since !== undefined) await this.ports.notifications.settle({ id: sourceId });
        since = from;
        await commit(() => this.ports.sql.run("INSERT INTO feed_new_mail (source_id, since) VALUES (?, ?) ON CONFLICT (source_id) DO UPDATE SET since = excluded.since", sourceId, from));
      }
      const count = this.#unread(sourceId, since);
      // Read while the batch was being written down.
      if (count === 0) return;
      await this.ports.notifications.send({
        channel_id: NEW_MAIL_CHANNEL_ID, key: `${sourceId}:${since}`,
        title: { key: "feed.notification.new-mail-count", args: textArgs({ source: source.name, count }) },
        body: this.#latestTitle(sourceId, since) || { key: "feed.ui.untitled-message" },
        open: { surface: FEED_PLUGIN_ID, id: sourceId },
      });
    });
  }

  /** Takes down every batch that is over. What could not be taken down now is tried again the next time. */
  async settleFinished(commit: Commit): Promise<void> {
    if (!this.#batches().some(batch => this.#isOver(batch))) return;
    await this.#inTurn(async () => {
      for (const batch of this.#batches()) {
        if (!this.#isOver(batch)) continue;
        await this.ports.notifications.settle({ id: batch.source_id });
        await commit(() => this.ports.sql.run("DELETE FROM feed_new_mail WHERE source_id = ? AND since = ?", batch.source_id, batch.since));
      }
    });
  }

  #inTurn(run: () => Promise<void>): Promise<void> {
    const mine = this.#turn.then(run);
    this.#turn = mine.catch(() => undefined);
    return mine;
  }

  #batches(): Batch[] { return this.ports.sql.all<Batch>("SELECT source_id, since FROM feed_new_mail ORDER BY source_id"); }
  #following(sourceId: string) { return this.ports.sources().list(this.ports.projectId).find(source => source.source_id === sourceId && source.enabled && source.status !== "paused"); }
  #isOver({ source_id, since }: Batch): boolean { return !this.#following(source_id) || this.#unread(source_id, since) === 0; }

  #unread(sourceId: string, since: string): number {
    return Number(this.ports.sql.get<{ n: number }>(`SELECT COUNT(*) AS n FROM feed_items WHERE source_id = ? AND imported_at >= ? AND ${UNREAD}`, sourceId, since)!.n);
  }
  #touched(sourceId: string, since: string): boolean {
    return this.ports.sql.get(`SELECT 1 AS one FROM feed_items WHERE source_id = ? AND imported_at >= ? AND NOT (${UNREAD}) LIMIT 1`, sourceId, since) !== undefined;
  }
  #latestTitle(sourceId: string, since: string): string {
    return this.ports.sql.get<{ title: string }>(`SELECT title FROM feed_items WHERE source_id = ? AND imported_at >= ? AND ${UNREAD}
      ORDER BY coalesce(source_updated_at, source_created_at, imported_at) DESC, item_id LIMIT 1`, sourceId, since)?.title ?? "";
  }
}
