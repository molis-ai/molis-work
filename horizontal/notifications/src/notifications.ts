import { randomUUID } from "node:crypto";
import { NOTIFICATION_LEVELS, type NotificationLevel } from "@molis-ai/molis-work-contracts/platform/notifications";
import type {
  NotificationChoice, NotificationKindRef, NotificationLater, NotificationOccurrence, NotificationPage, NotificationPutOff,
  NotificationQuietInput, NotificationQuietRule, NotificationReceipt, NotificationRecord, NotificationState, NotificationTarget,
} from "@molis-ai/molis-work-contracts/services/notifications";
import { pageCursor, sha256Json, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import type { HomeTables, openHomeBlockDatabase } from "@molis-ai/molis-work-storage";
import { checkedQuiet, quietNow, refuseQuiet, type QuietChoices } from "./quiet.js";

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
  later_until TEXT,
  banner_at TEXT,
  UNIQUE (owner_id, partition_id, key)
);
CREATE INDEX IF NOT EXISTS notifications_arrived ON notifications (state, arrived_at);
CREATE INDEX IF NOT EXISTS notifications_work ON notifications (work_id) WHERE work_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_partition ON notifications (partition_id);
CREATE TABLE IF NOT EXISTS notification_settings (
  kind TEXT NOT NULL CHECK (kind IN ('level', 'quiet')),
  id TEXT NOT NULL,
  value_json TEXT NOT NULL,
  set_at TEXT NOT NULL,
  PRIMARY KEY (kind, id)
);
`;

/** The person's notifications and what they chose about them, in `home/home.db`. No other package reads or writes the tables. */
export const NOTIFICATION_HOME_TABLES: HomeTables = {
  block: "home", owner: "horizontal/notifications", schema: SCHEMA,
  // A project's notifications go with it; the person is told of the conversations and objects themselves by their owners.
  forgetProject: { id: "notifications", label: null, forget: (db, projectId) => { db.prepare("DELETE FROM notifications WHERE partition_id = ?").run(projectId); } },
};

/** Something not looked at for this long is no longer news: it stops counting and is only kept to be found again. */
const NOTIFICATION_FRESH_MS = 48 * 60 * 60 * 1000;
/** After this long only the key and the mark of its words stay, so the same thing is never told twice. */
const CONTENT_KEPT_MS = 30 * 86_400_000;
/** A banner says something is happening now: what arrived longer ago than this is only in the list. */
const BANNER_MS = 60_000;
/** The kind of the rows that only say something was put off where it waits. They are in no list, and no owner can declare a kind of this name. */
const PUT_OFF = "(later)";
interface PutOffContent { readonly mark: string; readonly also: readonly string[] }
/** `?` is a JSON list of ids. */
const OBJECTS = "object_id IN (SELECT value FROM json_each(?))";
/** Still news, or still waiting for the person; `?` is the time before which something is no longer news. */
const CURRENT = "(waits = 1 AND state IN ('new', 'seen') OR state = 'new' AND arrived_at >= ?)";
const LISTED = "content_json IS NOT NULL AND later_until IS NULL";
/** No space of its own. A space's id is never empty. */
const NOWHERE = "";

type Row = Record<string, unknown>;

export interface NotificationsOptions {
  readonly now?: () => Date;
  /** Something a page shows may have changed. */
  readonly changed?: () => void;
}

const lower = (one: NotificationLevel, other: NotificationLevel): NotificationLevel =>
  NOTIFICATION_LEVELS[Math.max(NOTIFICATION_LEVELS.indexOf(one), NOTIFICATION_LEVELS.indexOf(other))]!;

/**
 * What the person is told, whoever says it. An owner says what happened and when it is over; this keeps one record for each occurrence
 * at every level, `off` too, because owners ask it whether something was told before. It knows no owner: kinds and levels come from the caller.
 */
export class Notifications<Content extends object> {
  readonly #now: () => Date;

  /** `db` is the Home block `home`, opened with `NOTIFICATION_HOME_TABLES`; whoever opened it closes it. */
  constructor(private readonly db: ReturnType<typeof openHomeBlockDatabase>, private readonly options: NotificationsOptions = {}) {
    this.#now = options.now ?? (() => new Date());
  }

  /**
   * Says something happened. The same key with the same words changes nothing, whatever the person did with it; with other words it has
   * arrived again: unseen, at the level its kind has now, also when it was put off, and without another banner. So has one that waits for the
   * person when its owner had said it was over: it still waits. So has one whose owner
   * says each time all that stands (`stands`): it stands again. One that waits brings back what they put off about the same thing.
   */
  post(input: NotificationOccurrence<Content>): NotificationReceipt {
    const id = randomUUID(), partition = input.partition_id ?? NOWHERE;
    const written = this.db.prepare(`INSERT INTO notifications
        (notification_id, owner_id, install_id, partition_id, channel_id, key, level, waits, work_id, object_id, state, content_json, words, arrived_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?)
      ON CONFLICT (owner_id, partition_id, key) DO UPDATE SET install_id = excluded.install_id, channel_id = excluded.channel_id, level = excluded.level,
        waits = excluded.waits, work_id = excluded.work_id, object_id = excluded.object_id, state = 'new', content_json = excluded.content_json,
        words = excluded.words, arrived_at = excluded.arrived_at, later_until = NULL, banner_at = excluded.arrived_at
      WHERE notifications.words <> excluded.words OR (excluded.waits = 1 OR ?) AND notifications.state = 'over'
      RETURNING notification_id`)
      .get(id, input.owner_id, input.install_id ?? null, partition, input.channel_id, input.key, this.#chosen().get(kindId(input)) ?? input.recommended,
        input.waits ? 1 : 0, input.work_id ?? null, input.object_id ?? null, JSON.stringify(input.content), sha256Json(input.content), this.#now().toISOString(), input.stands ? 1 : 0);
    if (written) {
      // Something else about it waits for the person now: it does not stay where they put it before.
      if (input.waits && input.object_id !== undefined) this.takeBack(input, input.object_id);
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

  /** What an owner said under keys that start so and has not taken back, however long ago and wherever the person put it. */
  standing(ownerId: string, keyPrefix: string): { notification_id: string; key: string; partition_id: string | null }[] {
    return this.db.prepare("SELECT notification_id, key, partition_id FROM notifications WHERE owner_id = ? AND substr(key, 1, length(?)) = ? AND channel_id <> ? AND state IN ('new', 'seen')")
      .all(ownerId, keyPrefix, keyPrefix, PUT_OFF).map(row => ({ notification_id: String(row.notification_id), key: String(row.key), partition_id: spaceOf(row) }));
  }

  /** What counts now, newest first, at every level: news the person has not seen, and what waits for them until it is over. */
  current(): NotificationRecord<Content>[] {
    return this.#records(this.db.prepare(`SELECT * FROM notifications WHERE ${LISTED} AND ${CURRENT} ORDER BY arrived_at DESC, rowid DESC`).all(this.#ago(NOTIFICATION_FRESH_MS)));
  }

  /** What was seen or is no longer news, newest first, while its words are kept. */
  earlier(cursor: string | null, size: number, notificationId: string | null = null): NotificationPage<Content> {
    const place = pageCursor(["text", "text"], "person", ["notifications.earlier"]), after = place.decode(cursor);
    // Opening a system banner can land beyond the first page. Narrow the same list before paging.
    const only = notificationId === null ? "" : " AND notification_id = ?";
    const rows = this.db.prepare(`SELECT * FROM notifications WHERE ${LISTED} AND state IN ('new', 'seen') AND NOT ${CURRENT}${only}
      AND (? IS NULL OR (arrived_at, notification_id) < (?, ?)) ORDER BY arrived_at DESC, notification_id DESC LIMIT ?`)
      .all(this.#ago(NOTIFICATION_FRESH_MS), ...(notificationId === null ? [] : [notificationId]), after?.[0] ?? null, after?.[0] ?? null, after?.[1] ?? null, size + 1);
    const last = rows.length > size ? rows[size - 1]! : undefined;
    return { items: this.#records(rows.slice(0, size)), next_cursor: last ? place.encode(String(last.arrived_at), String(last.notification_id)) : null };
  }

  /** Seen, put away or over. One already put away or over stays so. Answers how many changed. */
  close(target: NotificationTarget, state: Exclude<NotificationState, "new">): number {
    const [where, values] = condition(target);
    const from = state === "seen" ? "state = 'new'" : "state IN ('new', 'seen')";
    // One that is over or put away comes back at no time, and its words go when they are old.
    const changed = Number(this.db.prepare(`UPDATE notifications SET state = ?${state === "seen" ? "" : ", later_until = NULL"} WHERE ${from} AND ${where}`).run(state, ...values).changes);
    if (changed) this.options.changed?.();
    return changed;
  }

  /** The person takes back that they put it away: it is among the earlier ones. */
  putBack(notificationId: string): void {
    this.#write("UPDATE notifications SET state = 'seen' WHERE notification_id = ? AND state = 'removed'", notificationId);
  }

  /** Out of every list until then. `null` brings it back as it was. Answers false when it is gone or over. */
  later(notificationId: string, until: NotificationLater | null): boolean {
    return this.#write("UPDATE notifications SET later_until = ? WHERE notification_id = ? AND state IN ('new', 'seen')", until, notificationId);
  }

  /**
   * The person puts off something where it waits for them, and with it what this owner said about it. `mark` says how it stands: the page
   * that shows what waits compares it, so that something new about it comes back before its time. `also`: the other ids its owner may have
   * said it under. Answers the id its time is kept under.
   */
  putOff(of: { readonly owner_id: string }, { partition_id, object_id, mark, until }: NotificationPutOff, also: readonly string[] = []): string {
    const partition = partition_id ?? NOWHERE, content = JSON.stringify({ mark, also } satisfies PutOffContent);
    this.db.prepare(`UPDATE notifications SET later_until = ? WHERE owner_id = ? AND partition_id = ? AND ${OBJECTS} AND channel_id <> ? AND state IN ('new', 'seen')`)
      .run(until, of.owner_id, partition, JSON.stringify([object_id, ...also]), PUT_OFF);
    const row = this.db.prepare(`INSERT INTO notifications (notification_id, owner_id, partition_id, channel_id, key, level, waits, object_id, state, content_json, words, arrived_at, later_until)
        VALUES (?, ?, ?, ?, ?, 'off', 0, ?, 'new', ?, '', ?, ?)
      ON CONFLICT (owner_id, partition_id, key) DO UPDATE SET state = 'new', content_json = excluded.content_json, arrived_at = excluded.arrived_at, later_until = excluded.later_until RETURNING notification_id`)
      .get(randomUUID(), of.owner_id, partition, PUT_OFF, `${PUT_OFF}:${object_id}`, object_id, content, this.#now().toISOString(), until)!;
    this.options.changed?.();
    return String(row.notification_id);
  }

  /**
   * What the person put off where it waits is back, as it was, with what was told about it: they took it back, or it stands otherwise now.
   * `objectId` names it, or something it was put off with. Answers the ids its time was kept under.
   */
  takeBack(of: { readonly owner_id: string; readonly partition_id: string | null }, objectId: string): string[] {
    const where = [of.owner_id, of.partition_id ?? NOWHERE];
    const rows = this.db.prepare(`DELETE FROM notifications WHERE owner_id = ? AND partition_id = ? AND channel_id = ?
      AND (object_id = ? OR EXISTS (SELECT 1 FROM json_each(content_json, '$.also') WHERE value = ?)) RETURNING notification_id, object_id, content_json`).all(...where, PUT_OFF, objectId, objectId);
    for (const row of rows) this.db.prepare(`UPDATE notifications SET later_until = NULL WHERE owner_id = ? AND partition_id = ? AND ${OBJECTS} AND later_until IS NOT NULL`).run(...where, putOffIds(row));
    if (rows.length) this.options.changed?.();
    return rows.map(row => String(row.notification_id));
  }

  /** What is put off where it waits. */
  putOffs(): NotificationPutOff[] {
    return this.db.prepare("SELECT partition_id, object_id, content_json, later_until FROM notifications WHERE channel_id = ? AND state = 'new' AND content_json IS NOT NULL").all(PUT_OFF)
      .map(row => ({ partition_id: spaceOf(row), object_id: String(row.object_id), mark: (JSON.parse(String(row.content_json)) as PutOffContent).mark, until: String(row.later_until) }));
  }

  /**
   * What was put off to a time that has come is news again, whoever asks and however often. When that time is longer ago than a banner
   * waits, nothing ran then, and it comes back without one. Answers whether there was anything to bring back.
   */
  comeBackDue(): boolean {
    const now = this.#now().toISOString();
    const waiting = this.db.prepare("DELETE FROM notifications WHERE channel_id = ? AND later_until <= ?").run(PUT_OFF, now).changes > 0;
    const told = this.db.prepare(`UPDATE notifications SET state = 'new', arrived_at = ?, banner_at = CASE WHEN later_until < ? THEN ? END, later_until = NULL
      WHERE later_until <= ? AND state IN ('new', 'seen')`).run(now, this.#ago(BANNER_MS), now, now).changes > 0;
    if (waiting || told) this.options.changed?.();
    return waiting || told;
  }

  /** Which of these this window may show a banner for. Each is given out once, to whichever window asks first. */
  claimBanners(notificationIds: readonly string[]): string[] {
    const claim = this.db.prepare("UPDATE notifications SET banner_at = ? WHERE notification_id = ? AND banner_at IS NULL AND state = 'new' AND later_until IS NULL AND arrived_at >= ?");
    const now = this.#now().toISOString(), since = this.#ago(BANNER_MS);
    return notificationIds.filter(id => claim.run(now, id, since).changes > 0);
  }

  /** The kinds whose level the person chose themselves. */
  choices(): NotificationChoice[] { return this.#settings<NotificationChoice>("level"); }

  /** The person's level for a kind; `null` goes back to what its owner recommends. */
  choose(kind: NotificationKindRef, level: NotificationLevel | null): void {
    this.#set("level", kindId(kind), level && { owner_id: kind.owner_id, channel_id: kind.channel_id, level });
  }

  /** The person's quiet times, in the order they were made. */
  quietRules(): NotificationQuietRule[] { return this.#settings<NotificationQuietRule>("quiet"); }

  /**
   * Adds a quiet time, or changes one (`ruleId`). A page it names has to be one there is now and a kind it lets through has to exist,
   * except those the one being changed names already, so that turning it on or off still works after a plugin was taken out.
   */
  changeQuiet(input: NotificationQuietInput, known: QuietChoices, ruleId?: string): NotificationQuietRule[] {
    const existing = ruleId === undefined ? undefined : this.quietRules().find(rule => rule.rule_id === ruleId);
    if (ruleId !== undefined && !existing) throw refuseQuiet("actions.missing", "Quiet time not found", "workbench.notification.error-quiet-gone");
    this.saveQuietRule(checkedQuiet(input, known, existing, this.#now()));
    return this.quietRules();
  }

  /** A pause that has ended goes when the next quiet time is kept: nothing shows it any more. */
  saveQuietRule(rule: NotificationQuietRule): void {
    const now = this.#now().toISOString();
    for (const one of this.quietRules()) if (one.kind === "pause" && one.until !== undefined && one.until <= now) this.removeQuietRule(one.rule_id);
    this.#set("quiet", rule.rule_id, rule);
  }
  removeQuietRule(ruleId: string): void { this.#set("quiet", ruleId, null); }

  /** Where the person's quiet times hold back this kind's banner now: on every page (`true`), or with one of these in front. None: something that is no notification, which no rule lets through. */
  quiet(kind: NotificationKindRef | null): true | readonly string[] {
    const places = this.quietRules().filter(rule => !(kind && rule.except.some(one => kindId(one) === kindId(kind)))).map(rule => quietNow(rule, this.#now()));
    return places.includes(true) || [...new Set(places.flatMap(one => one === true ? [] : one))];
  }

  /** An installation's data is gone, in one space or in all: so is what it said there. */
  forgetInstallation(installId: string, partitionId: string | null = null): void {
    const { changes } = this.db.prepare("DELETE FROM notifications WHERE install_id = ? AND (? IS NULL OR partition_id = ?)").run(installId, partitionId, partitionId);
    if (changes) this.options.changed?.();
  }

  /** A pending choice, including waiting for a change, still needs its mark and related notifications. */
  prune(): number {
    return Number(this.db.prepare(`UPDATE notifications SET content_json = NULL WHERE content_json IS NOT NULL AND arrived_at < ? AND NOT (waits = 1 AND state IN ('new', 'seen'))
      AND later_until IS NULL`).run(this.#ago(CONTENT_KEPT_MS)).changes);
  }

  #ago(milliseconds: number): string { return new Date(this.#now().getTime() - milliseconds).toISOString(); }

  #write(sql: string, ...values: (string | null)[]): boolean {
    const { changes } = this.db.prepare(sql).run(...values);
    if (changes) this.options.changed?.();
    return changes > 0;
  }

  #settings<Value>(kind: "level" | "quiet"): Value[] {
    return this.db.prepare("SELECT value_json FROM notification_settings WHERE kind = ? ORDER BY rowid").all(kind).map(row => JSON.parse(String(row.value_json)) as Value);
  }

  #set(kind: "level" | "quiet", id: string, value: object | null): void {
    if (value) this.#write("INSERT INTO notification_settings (kind, id, value_json, set_at) VALUES (?, ?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET value_json = excluded.value_json, set_at = excluded.set_at",
      kind, id, JSON.stringify(value), this.#now().toISOString());
    else this.#write("DELETE FROM notification_settings WHERE kind = ? AND id = ?", kind, id);
  }

  #chosen(): Map<string, NotificationLevel> { return new Map(this.choices().map(choice => [kindId(choice), choice.level])); }

  #records(rows: readonly Row[]): NotificationRecord<Content>[] {
    const chosen = this.#chosen(), justNow = this.#ago(BANNER_MS);
    return rows.map(row => {
      const kind = { owner_id: String(row.owner_id), channel_id: String(row.channel_id) }, text = (name: string) => row[name] === null ? undefined : String(row[name]);
      const arrived = row.level as NotificationLevel, level = lower(arrived, chosen.get(kindId(kind)) ?? arrived), arrivedAt = String(row.arrived_at);
      const install = text("install_id"), work = text("work_id"), object = text("object_id");
      return {
        notification_id: String(row.notification_id), ...kind, partition_id: spaceOf(row),
        key: String(row.key), content: JSON.parse(String(row.content_json)) as Content, state: row.state as NotificationState, arrived_at: arrivedAt,
        level, banner_due: level === "strong" && row.state === "new" && row.banner_at === null && arrivedAt >= justNow, ...(row.waits ? { waits: true } : {}),
        ...(install === undefined ? {} : { install_id: install }), ...(work === undefined ? {} : { work_id: work }), ...(object === undefined ? {} : { object_id: object }),
      };
    });
  }
}

const spaceOf = ({ partition_id }: Row): string | null => partition_id === NOWHERE ? null : String(partition_id);

/** Everything a row of what was put off stands for, as the list `OBJECTS` takes. */
const putOffIds = ({ object_id, content_json }: Row): string => JSON.stringify([object_id, ...content_json === null ? [] : (JSON.parse(String(content_json)) as PutOffContent).also]);

const kindId = (kind: NotificationKindRef): string => JSON.stringify([kind.owner_id, kind.channel_id]);

function condition(target: NotificationTarget): [where: string, values: string[]] {
  if ("notification_id" in target) return ["notification_id = ?", [target.notification_id]];
  if ("work_id" in target) {
    const channels = target.channels;
    return channels === undefined ? ["work_id = ?", [target.work_id]] : [`work_id = ? AND channel_id IN (${sqlPlaceholders(channels.length)})`, [target.work_id, ...channels]];
  }
  const space = target.partition_id === undefined ? "" : " AND partition_id = ?", owner = [target.owner_id, ...(target.partition_id === undefined ? [] : [target.partition_id ?? NOWHERE])];
  if ("object_id" in target) return [`owner_id = ?${space} AND object_id = ? AND substr(key, 1, length(?)) = ? AND notification_id NOT IN (SELECT value FROM json_each(?))`,
    [...owner, target.object_id, target.key_prefix ?? "", target.key_prefix ?? "", JSON.stringify(target.keep ?? [])]];
  const keep = target.keep_prefix, channel = target.channel_id;
  return [`owner_id = ?${space}${channel === undefined ? "" : " AND channel_id = ?"} AND substr(key, 1, length(?)) = ?${keep === undefined ? "" : " AND substr(key, 1, length(?)) <> ?"}`,
    [...owner, ...(channel === undefined ? [] : [channel]), target.key_prefix, target.key_prefix, ...(keep === undefined ? [] : [keep, keep])]];
}
