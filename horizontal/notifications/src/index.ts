import { randomUUID } from "node:crypto";
import { NOTIFICATION_LEVELS, type NotificationLevel } from "@molis-ai/molis-work-contracts/platform/notifications";
import type {
  NotificationOccurrence, NotificationReceipt, NotificationRecord, NotificationState, NotificationTarget,
} from "@molis-ai/molis-work-contracts/services/notifications";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { openHomeBlockDatabase, type HomeTables } from "@molis-ai/molis-work-storage";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS notifications (
  notification_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  install_id TEXT,
  partition_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  key TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('strong', 'gentle', 'silent', 'off')),
  waits INTEGER NOT NULL CHECK (waits IN (0, 1)),
  work_id TEXT,
  object_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('new', 'seen', 'removed', 'over')),
  content_json TEXT,
  words TEXT NOT NULL,
  arrived_at TEXT NOT NULL,
  UNIQUE (owner_id, partition_id, key)
);
CREATE INDEX IF NOT EXISTS notifications_arrived ON notifications (state, arrived_at);
CREATE INDEX IF NOT EXISTS notifications_work ON notifications (work_id) WHERE work_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_partition ON notifications (partition_id);
`;

/** The person's notifications in `home/home.db`. No other package reads or writes the table. */
export const NOTIFICATION_HOME_TABLES: HomeTables = {
  block: "home", owner: "horizontal/notifications", schema: SCHEMA,
  // A project's notifications go with it; the person is told of the conversations and objects themselves by their owners.
  forgetProject: { id: "notifications", label: null, forget: (db, projectId) => { db.prepare("DELETE FROM notifications WHERE partition_id = ?").run(projectId); } },
};

/** Something not looked at for this long is no longer news: it stops counting and is only kept to be found again. */
export const NOTIFICATION_FRESH_MS = 48 * 60 * 60 * 1000;
/** After this long only the key and the mark of its words stay, so the same thing is never told twice. */
const CONTENT_KEPT_MS = 30 * 86_400_000;
/** No space of its own. A space's id is never empty. */
const NOWHERE = "";

type Database = ReturnType<typeof openHomeBlockDatabase>;
type Row = Record<string, unknown>;

export interface NotificationsOptions {
  readonly now?: () => Date;
  /** The level the person chose for a kind; nothing when they never did. */
  readonly chosen?: (ownerId: string, channelId: string) => NotificationLevel | undefined;
  /** Something a page shows may have changed. */
  readonly changed?: () => void;
}

const lower = (one: NotificationLevel, other: NotificationLevel): NotificationLevel =>
  NOTIFICATION_LEVELS[Math.max(NOTIFICATION_LEVELS.indexOf(one), NOTIFICATION_LEVELS.indexOf(other))]!;

export function openNotifications<Content extends object>(home: string, options?: NotificationsOptions): Notifications<Content> {
  return new Notifications(openHomeBlockDatabase(home, NOTIFICATION_HOME_TABLES), options);
}

/**
 * What the person is told, whoever says it. An owner says what happened and when it is over; this keeps one record for each occurrence
 * at every level, `off` too, because owners ask it whether something was told before. It knows no owner: kinds and levels come from the caller.
 */
export class Notifications<Content extends object> {
  readonly #now: () => Date;

  constructor(private readonly db: Database, private readonly options: NotificationsOptions = {}) {
    this.#now = options.now ?? (() => new Date());
  }

  /**
   * Says something happened. The same key with the same words changes nothing, whatever the person did with it; with other words it has
   * arrived again: unseen, at the level its kind has now.
   */
  post(input: NotificationOccurrence<Content>): NotificationReceipt {
    const id = randomUUID(), partition = input.partition_id ?? NOWHERE;
    const written = this.db.prepare(`INSERT INTO notifications
        (notification_id, owner_id, install_id, partition_id, channel_id, key, level, waits, work_id, object_id, state, content_json, words, arrived_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?)
      ON CONFLICT (owner_id, partition_id, key) DO UPDATE SET install_id = excluded.install_id, channel_id = excluded.channel_id, level = excluded.level,
        waits = excluded.waits, work_id = excluded.work_id, object_id = excluded.object_id, state = 'new', content_json = excluded.content_json,
        words = excluded.words, arrived_at = excluded.arrived_at
      WHERE notifications.words <> excluded.words
      RETURNING notification_id`)
      .get(id, input.owner_id, input.install_id ?? null, partition, input.channel_id, input.key, this.options.chosen?.(input.owner_id, input.channel_id) ?? input.recommended,
        input.waits ? 1 : 0, input.work_id ?? null, input.object_id ?? null, JSON.stringify(input.content), sha256Json(input.content), this.#now().toISOString());
    if (written) {
      this.options.changed?.();
      return { notification_id: String(written.notification_id), outcome: written.notification_id === id ? "new" : "changed" };
    }
    const kept = this.db.prepare("SELECT notification_id FROM notifications WHERE owner_id = ? AND partition_id = ? AND key = ?").get(input.owner_id, partition, input.key)!;
    return { notification_id: String(kept.notification_id), outcome: "same" };
  }

  /** Whether this occurrence was ever told, whatever became of it. */
  told(ownerId: string, partitionId: string | null, key: string): boolean {
    return this.db.prepare("SELECT 1 FROM notifications WHERE owner_id = ? AND partition_id = ? AND key = ?").get(ownerId, partitionId ?? NOWHERE, key) !== undefined;
  }

  /** What the person has not seen and is still news, newest first, at every level; what waits for them is news until it is over. */
  unseen(): NotificationRecord<Content>[] {
    const since = new Date(this.#now().getTime() - NOTIFICATION_FRESH_MS).toISOString();
    return this.db.prepare("SELECT * FROM notifications WHERE state = 'new' AND content_json IS NOT NULL AND (waits = 1 OR arrived_at >= ?) ORDER BY arrived_at DESC, rowid DESC")
      .all(since).map(row => this.#record(row));
  }

  /** Seen, put away or over. One already put away or over stays so. Answers how many changed. */
  close(target: NotificationTarget, state: Exclude<NotificationState, "new">): number {
    const [where, values] = condition(target);
    const from = state === "seen" ? "state = 'new'" : "state IN ('new', 'seen')";
    const changed = Number(this.db.prepare(`UPDATE notifications SET state = ? WHERE ${from} AND ${where}`).run(state, ...values).changes);
    if (changed) this.options.changed?.();
    return changed;
  }

  /** An installation's data is gone, in one space or in all: so is what it said there. */
  forgetInstallation(installId: string, partitionId: string | null = null): void {
    const { changes } = this.db.prepare("DELETE FROM notifications WHERE install_id = ? AND (? IS NULL OR partition_id = ?)").run(installId, partitionId, partitionId);
    if (changes) this.options.changed?.();
  }

  /** Drops the content of what is long past. What still waits for the person keeps it. */
  prune(): number {
    const before = new Date(this.#now().getTime() - CONTENT_KEPT_MS).toISOString();
    return Number(this.db.prepare("UPDATE notifications SET content_json = NULL WHERE content_json IS NOT NULL AND arrived_at < ? AND NOT (waits = 1 AND state IN ('new', 'seen'))").run(before).changes);
  }

  /** Lets go of the connection. */
  dispose(): void { this.db.close(); }

  #record(row: Row): NotificationRecord<Content> {
    const owner = String(row.owner_id), channel = String(row.channel_id), text = (name: string) => row[name] === null ? undefined : String(row[name]);
    const arrived = row.level as NotificationLevel, chosen = this.options.chosen?.(owner, channel);
    const install = text("install_id"), work = text("work_id"), object = text("object_id");
    return {
      notification_id: String(row.notification_id), owner_id: owner, partition_id: row.partition_id === NOWHERE ? null : String(row.partition_id), channel_id: channel,
      key: String(row.key), content: JSON.parse(String(row.content_json)) as Content, state: row.state as NotificationState, arrived_at: String(row.arrived_at),
      level: chosen === undefined ? arrived : lower(arrived, chosen), ...(row.waits ? { waits: true } : {}),
      ...(install === undefined ? {} : { install_id: install }), ...(work === undefined ? {} : { work_id: work }), ...(object === undefined ? {} : { object_id: object }),
    };
  }
}

function condition(target: NotificationTarget): [where: string, values: string[]] {
  if ("notification_id" in target) return ["notification_id = ?", [target.notification_id]];
  if ("work_id" in target) {
    const channels = target.channels;
    return channels === undefined ? ["work_id = ?", [target.work_id]] : [`work_id = ? AND channel_id IN (${channels.map(() => "?").join(", ")})`, [target.work_id, ...channels]];
  }
  const space = target.partition_id === undefined ? "" : " AND partition_id = ?", owner = [target.owner_id, ...(target.partition_id === undefined ? [] : [target.partition_id ?? NOWHERE])];
  if ("object_id" in target) return [`owner_id = ?${space} AND object_id = ?`, [...owner, target.object_id]];
  const keep = target.keep_prefix;
  return [`owner_id = ?${space} AND substr(key, 1, length(?)) = ?${keep === undefined ? "" : " AND substr(key, 1, length(?)) <> ?"}`,
    [...owner, target.key_prefix, target.key_prefix, ...(keep === undefined ? [] : [keep, keep])]];
}
