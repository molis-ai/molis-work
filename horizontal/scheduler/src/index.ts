import { createHash } from "node:crypto";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import type { OverviewIndexStage } from "@molis-ai/molis-work-contracts/services/search";
import { ActionError, RUN_MISSED_GRACE_MS, runIsMissed, type PieceOfWork } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_REFRESH_ENTRY_KEY } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { DueInterval, DueRepeat, RecurrenceTiming } from "@molis-ai/molis-work-contracts/platform/recurrence";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { type DueEntryOwner, type DueEntryRecord, type DueEntrySource, type DueExpiredRecord, type DueSubscription, type DueWatch, OBJECT_STATE_WORD, type ChangesSince, type ObjectChange } from "@molis-ai/molis-work-contracts/services/scheduler";
import { canonicalJsonText, isTimeZone, nextRecurrenceTimes, recurrenceProblem, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import {
  openHomeBlockDatabase, readSqliteKeysetPage, homeTransaction, type HomeTables, type HomeDatabaseResult,
} from "@molis-ai/molis-work-storage";

export type { DueEntryOwner, DueEntryRecord, DueEntrySource, DueExpiredRecord };

/**
 * The platform's due registry (specs/unified-partition-plugins §4.1 到期的工作, batch 106): what a (plugin, partition) instance has to do at
 * some time, kept in the Home so that the instance need not be running until then. At the time it wakes only that plugin in that partition
 * (S-partition-wake-scope), never a whole supervisor. Entries come from two places: the plugin registers its own (`plugin`), and the
 * overview index registers each reminder time it read from the plugin's overview table (`overview`), so a reminder synced in from another
 * device rings too. An entry reached past the missed grace period (`runIsMissed`) is never backfilled and is recorded as expired
 * (User 2026-12-06 §5.3, replacing the 7-day backfill window). Each entry taken off is noted in `due_done` with its time, so an overview
 * reminder read again at the same time does not ring twice. Entries go with the plugin's disabling or uninstalling and with the partition.
 *
 * An entry may repeat (`repeat`, batch 125): the registry keeps its rule and puts it on its next time by itself once it was woken or
 * missed, so no plugin runs a clock of its own. `due_at` is always its next time, worked out by the SDK's one calendar arithmetic.
 *
 * It is also where every change of an object that its owner names is reported (`report`, 120-4): one line each, with what happened, where the object stands now and the
 * pieces of work it was done for, whether or not anyone waits for it, and kept for 30 days. Whoever waits keeps only how far it has heard, so one that
 * begins to wait can also be handed what changed a while before (`subscribe`).
 *
 * An entry may wait for one object to change (`watch`, batch 124): it is put a while after the last change it has not heard of, or at most so long
 * after the first. What changed while a wake was under way is the next one's. A change is not a moment that passes: one the Host was off for is
 * handed over when it returns. Only a part of the platform waits for all of one kind, or for whatever changes in the project.
 *
 * The person may hold back what a partition does by itself until a time (`hold`): the entries that repeat or watch, and those registered as
 * `work`. A repeating one skips the times in between, which are not missed. Another keeps its own time (`due_at`) and waits until then (`held_until`). What is under way goes on:
 * a watch that only waits for its end (`under_way`) is not held back. A reminder is no such work.
 */
export const DUE_REGISTRY_STORE = "home";
const DUE_REGISTRY_SCHEMA = `
CREATE TABLE IF NOT EXISTS due_entries (
  install_id TEXT NOT NULL,
  plugin_id TEXT NOT NULL,
  partition_id TEXT NOT NULL,
  entry_key TEXT NOT NULL CHECK (length(entry_key) > 0),
  due_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('plugin', 'overview')),
  registered_at TEXT NOT NULL,
  repeat_json TEXT,
  work INTEGER NOT NULL DEFAULT 0,
  held_until TEXT,
  PRIMARY KEY (install_id, partition_id, source, entry_key)
);
CREATE TABLE IF NOT EXISTS due_holds (partition_id TEXT PRIMARY KEY, since TEXT NOT NULL, until TEXT NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS due_entries_due ON due_entries (due_at, install_id, partition_id, entry_key, source);
CREATE INDEX IF NOT EXISTS due_entries_partition ON due_entries (partition_id);
CREATE TABLE IF NOT EXISTS due_done (
  install_id TEXT NOT NULL,
  plugin_id TEXT NOT NULL,
  partition_id TEXT NOT NULL,
  entry_key TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('plugin', 'overview')),
  due_at TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('woken', 'expired')),
  done_at TEXT NOT NULL,
  PRIMARY KEY (install_id, partition_id, source, entry_key, due_at)
);
CREATE INDEX IF NOT EXISTS due_done_at ON due_done (done_at);
CREATE INDEX IF NOT EXISTS due_done_expired ON due_done (due_at, install_id, partition_id, entry_key, source) WHERE outcome = 'expired';
CREATE TABLE IF NOT EXISTS due_waits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  install_id TEXT NOT NULL,
  plugin_id TEXT NOT NULL,
  partition_id TEXT NOT NULL,
  entry_key TEXT NOT NULL CHECK (length(entry_key) > 0),
  subject_plugin TEXT,
  subject_kind TEXT,
  subject_id TEXT,
  quiet_ms INTEGER NOT NULL CHECK (quiet_ms > 0),
  most_ms INTEGER NOT NULL CHECK (most_ms >= quiet_ms),
  heard INTEGER NOT NULL,
  missing INTEGER NOT NULL,
  UNIQUE (install_id, partition_id, entry_key),
  CHECK ((subject_plugin IS NULL) = (subject_kind IS NULL) AND (subject_id IS NULL OR subject_kind IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS due_waits_under_way (
  install_id TEXT NOT NULL,
  partition_id TEXT NOT NULL,
  entry_key TEXT NOT NULL,
  PRIMARY KEY (install_id, partition_id, entry_key),
  FOREIGN KEY (install_id, partition_id, entry_key) REFERENCES due_waits (install_id, partition_id, entry_key) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS due_waits_not_of (
  install_id TEXT NOT NULL,
  partition_id TEXT NOT NULL,
  entry_key TEXT NOT NULL,
  work TEXT NOT NULL,
  PRIMARY KEY (install_id, partition_id, entry_key),
  FOREIGN KEY (install_id, partition_id, entry_key) REFERENCES due_waits (install_id, partition_id, entry_key) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS due_waits_asked (
  install_id TEXT NOT NULL,
  partition_id TEXT NOT NULL,
  entry_key TEXT NOT NULL,
  since TEXT NOT NULL,
  PRIMARY KEY (install_id, partition_id, entry_key),
  FOREIGN KEY (install_id, partition_id, entry_key) REFERENCES due_waits (install_id, partition_id, entry_key) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS due_waits_subject ON due_waits (partition_id, subject_plugin, subject_kind, subject_id);
CREATE TABLE IF NOT EXISTS due_changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  partition_id TEXT NOT NULL,
  subject_plugin TEXT NOT NULL,
  subject_kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  what TEXT NOT NULL CHECK (what IN ('made', 'changed', 'gone')),
  state TEXT,
  revision TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS due_changes_subject ON due_changes (partition_id, subject_plugin, subject_kind, subject_id, seq);
CREATE INDEX IF NOT EXISTS due_changes_kind ON due_changes (partition_id, subject_plugin, subject_kind, seq);
CREATE INDEX IF NOT EXISTS due_changes_partition ON due_changes (partition_id, seq);
CREATE INDEX IF NOT EXISTS due_changes_at ON due_changes (at);
-- The changes that another device made and that came in by sync.
CREATE TABLE IF NOT EXISTS due_changes_synced (seq INTEGER PRIMARY KEY REFERENCES due_changes (seq) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS due_changes_let_go (partition_id TEXT PRIMARY KEY, at TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS due_change_works (
  seq INTEGER NOT NULL REFERENCES due_changes (seq) ON DELETE CASCADE,
  plugin_uuid TEXT NOT NULL,
  work TEXT NOT NULL,
  led INTEGER NOT NULL,
  PRIMARY KEY (seq, plugin_uuid, work)
) WITHOUT ROWID;
`;
export const DUE_REGISTRY_HOME_TABLES: HomeTables = { block: "home", owner: "horizontal/scheduler", schema: DUE_REGISTRY_SCHEMA };
// Times are normalized to UTC. The remaining columns distinguish every owner, source and entry at that time.
/** How long a plugin's own missed times stay readable (`services.due.missed`). */
const MISSED_KEPT_MS = 30 * 86_400_000;
/** How long a change stays in the register, and so how far back a subscription may begin. One that somebody has still to hear of stays until then. */
const CHANGE_KEPT_MS = 30 * 86_400_000;
/** How many changes of a kind or a project are handed over at once: the rest falls due right after. */
const CHANGES_AT_ONCE = 500;
const DUE_ORDER = ["due_at", "install_id", "partition_id", "entry_key", "source"] as const;

type Database = ReturnType<typeof openHomeBlockDatabase>;

/** A part of the platform that keeps entries of its own, where a plugin has its UUID. */
export const isPlatformPart = (id: string): boolean => id.startsWith("system.");

type Subject = DueWatch["subject"];
/** What became of one object, as it is reported. */
export interface ReportedChange {
  readonly subject: Subject; readonly gone?: boolean; readonly made?: boolean; readonly state?: string; readonly revision?: string;
  /** Whoever tells compared it with how it stood then: it did change, unless the same was told since. What was told of it before says nothing of that. */
  readonly since?: string;
}
interface WatchRow {
  readonly id: number; readonly install_id: string; readonly plugin_id: string; readonly partition_id: string; readonly entry_key: string;
  readonly subject_plugin: string | null; readonly subject_kind: string | null; readonly subject_id: string | null;
  readonly quiet_ms: number; readonly most_ms: number; readonly heard: number; readonly missing: number; readonly under_way: number; readonly not_of: string | null;
}
interface ChangeRow { readonly seq: number; readonly subject_plugin: string; readonly subject_kind: string; readonly subject_id: string; readonly what: ObjectChange["what"]; readonly state: string | null; readonly revision: string | null; readonly at: string }
/** How long an object's kind and id may be: they are its address. What does not fit in it is no address, and is refused. */
const ADDRESS_CHARS = { plugin_uuid: 200, kind: 200, id: 1_024 } as const;
export const isSubject = (subject: Subject): boolean => (["plugin_uuid", "kind", "id"] as const).every(part => typeof subject[part] === "string" && subject[part] !== "" && subject[part].length <= ADDRESS_CHARS[part]);
/** An owner may point at any text of its answer as the version. One that is no plain token is kept as its digest: equal where the version is, and nothing else. */
const versionToken = (revision: string): string => /^[A-Za-z0-9_.:+/=-]{1,200}$/u.test(revision) ? revision : `sha256:${createHash("sha256").update(revision).digest("hex")}`;
const ONE_OBJECT = "partition_id = ? AND subject_plugin = ? AND subject_kind = ? AND subject_id = ?";
/** Whether a watch is of a change, both rows at hand. What another device did is the platform's own to hear of (S-partition-wake-scope). */
const MADE_HERE = "NOT EXISTS (SELECT 1 FROM due_changes_synced AS s WHERE s.seq = c.seq)";
const OF_CHANGE = `(substr(w.plugin_id, 1, 7) = 'system.' OR ${MADE_HERE}) AND (w.subject_plugin IS NULL OR w.subject_plugin = c.subject_plugin AND w.subject_kind = c.subject_kind AND (w.subject_id IS NULL OR w.subject_id = c.subject_id))
  AND NOT EXISTS (SELECT 1 FROM due_waits_not_of AS n JOIN due_change_works AS p ON p.seq = c.seq AND p.plugin_uuid = w.plugin_id AND p.work = n.work AND p.led = 0
    WHERE n.install_id = w.install_id AND n.partition_id = w.partition_id AND n.entry_key = w.entry_key)`;
/** The changes a watch has not heard of yet. */
function unheard(watch: WatchRow): { readonly where: string; readonly values: readonly (string | number)[] } {
  const named = ([["subject_plugin", watch.subject_plugin], ["subject_kind", watch.subject_kind], ["subject_id", watch.subject_id]] as const).filter(([, value]) => value !== null);
  const own = watch.not_of === null ? [] : ["NOT EXISTS (SELECT 1 FROM due_change_works AS own WHERE own.seq = c.seq AND own.plugin_uuid = ? AND own.work = ? AND own.led = 0)"];
  return { where: ["c.partition_id = ?", ...isPlatformPart(watch.plugin_id) ? [] : [MADE_HERE], ...named.map(([column]) => `c.${column} = ?`), "c.seq > ?", ...own].join(" AND "), values: [watch.partition_id, ...named.map(([, value]) => value!), watch.heard, ...watch.not_of === null ? [] : [watch.plugin_id, watch.not_of]] };
}
/** Each object once, as it last changed. One made since is new, whatever was done to it after. */
function eachOnce(rows: readonly ChangeRow[]): ObjectChange[] {
  const found = new Map<string, ObjectChange>();
  for (const { subject_plugin, subject_kind, subject_id, what, state, revision, at } of rows) {
    const key = JSON.stringify([subject_plugin, subject_kind, subject_id]);
    found.set(key, { subject: { plugin_uuid: subject_plugin, kind: subject_kind, id: subject_id }, what: what === "changed" && found.get(key)?.what === "made" ? "made" : what,
      ...(state === null ? {} : { state }), ...(revision === null ? {} : { revision }), ...(found.has(key) ? { more: true as const } : {}), at });
  }
  return [...found.values()];
}

export function openDueRegistry(home: string, options: { now?: () => Date } = {}): DueRegistry {
  return new DueRegistry(openHomeBlockDatabase(home, DUE_REGISTRY_HOME_TABLES), options.now ?? (() => new Date()));
}

const iso = (value: string): string => {
  const at = Date.parse(value);
  if (!/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:?\d{2})$/u.test(value) || Number.isNaN(at)) throw new ActionError("actions.input_invalid", "Due time must include a time zone", { text_key: "common.error.invalid" });
  return new Date(at).toISOString();
};
const rowOf = (row: Record<string, unknown>): DueEntryRecord => ({ install_id: String(row.install_id), plugin_id: String(row.plugin_id),
  partition_id: String(row.partition_id), entry_key: String(row.entry_key), due_at: String(row.due_at), source: row.source as DueEntrySource,
  ...(typeof row.repeat_json === "string" ? { repeat: JSON.parse(row.repeat_json) as DueRepeat } : {}), ...(row.work === 1 ? { work: true } : {}), ...(typeof row.held_until === "string" ? { held_until: row.held_until } : {}) });
/** From when an entry may be handed over: its own time, or the end of what held it back. */
const READY = "max(due_at, COALESCE(held_until, ''))";
const readyAt = (entry: Pick<DueEntryRecord, "due_at" | "held_until">): string => entry.held_until !== undefined && entry.held_until > entry.due_at ? entry.held_until : entry.due_at;
const isInterval = (repeat: DueRepeat): repeat is DueInterval => "every_minutes" in repeat;
/** Its first time after `after`. */
function nextTime(repeat: DueRepeat, after: number): string | null {
  if (!isInterval(repeat)) return nextRecurrenceTimes(repeat, after)[0]?.at ?? null;
  const from = Date.parse(repeat.from), step = repeat.every_minutes * 60_000;
  return new Date(from > after ? from : from + (Math.floor((after - from) / step) + 1) * step).toISOString();
}
/** Why a rule or interval cannot be kept, or null. `never`: it is well formed and simply has no time. */
function repeatProblem(repeat: DueRepeat): string | null {
  if (isInterval(repeat)) return Number.isSafeInteger(repeat.every_minutes) && repeat.every_minutes >= 1 && iso(repeat.from) ? null : "interval";
  return recurrenceProblem(repeat.rule, repeat.start) ?? (repeat.time_zone !== null && !isTimeZone(repeat.time_zone) ? "time_zone" : null);
}
const followsClock = (repeat: DueRepeat): repeat is RecurrenceTiming => !isInterval(repeat) && repeat.time_zone === null;

export class DueRegistry {
  constructor(private readonly db: Database, private readonly now: () => Date) {}

  /** Registers (or moves) one entry of the owner; the owner is the Host's stamp from the trusted context, never the plugin's word. */
  register(owner: DueEntryOwner, entry: { readonly entry_key: string; readonly due_at: string; readonly work?: true }, source: DueEntrySource = "plugin"): DueEntryRecord {
    checkOwner(owner);
    checkKey(entry.entry_key);
    const due_at = iso(entry.due_at), kept = this.kept(owner, entry.entry_key, source);
    // The same time again changes nothing, as with a rule: an owner says what it keeps each time it starts, and one held back keeps its hold.
    if (kept && !kept.repeat && kept.due_at === due_at && kept.work === entry.work && !this.watchOf(kept)) return kept;
    return this.put(owner, entry.entry_key, due_at, source, undefined, entry.work);
  }

  /** What one owner has registered here, as it is, into the registry of another Home, where a copy of it runs. */
  copyInto(other: DueRegistry, { install_id, partition_id }: Pick<DueEntryOwner, "install_id" | "partition_id">): void {
    const columns = ["install_id", "plugin_id", "partition_id", "entry_key", "due_at", "source", "registered_at", "repeat_json", "work", "held_until"];
    const put = other.db.prepare(`INSERT OR REPLACE INTO due_entries (${columns.join(", ")}) VALUES (${sqlPlaceholders(columns.length)})`);
    for (const row of this.db.prepare("SELECT * FROM due_entries WHERE install_id = ? AND partition_id = ?").all(install_id, partition_id) as Record<string, string | number | null>[]) put.run(...columns.map(column => row[column]!));
  }

  /** Registers (or changes) an entry that repeats, on its next time from now. Null when the rule has no time left: nothing stays under the key. */
  repeat(owner: DueEntryOwner, entryKey: string, timing: DueRepeat): DueEntryRecord | null {
    checkOwner(owner);
    checkKey(entryKey);
    const problem = repeatProblem(timing);
    // A rule that no longer has a time ahead is not an error: it simply is over.
    if (problem && problem !== "never") throw new ActionError("actions.input_invalid", `Repeating due entry has an unusable rule (${problem})`, { text_key: "common.error.invalid" });
    // The same rule again changes nothing, so an owner may say what it keeps each time it starts: a time that is due, or was missed, is still dealt with.
    const kept = this.kept(owner, entryKey);
    if (kept?.repeat && canonicalJsonText(kept.repeat) === canonicalJsonText(timing)) return kept;
    const next = problem ? null : this.nextHeld(owner.partition_id, timing, this.now().getTime());
    if (next !== null) return this.put(owner, entryKey, next, "plugin", timing);
    this.cancel(owner, entryKey);
    return null;
  }

  private kept(owner: DueEntryOwner, entryKey: string, source: DueEntrySource = "plugin"): DueEntryRecord | null {
    const row = this.db.prepare("SELECT * FROM due_entries WHERE install_id = ? AND partition_id = ? AND source = ? AND entry_key = ?").get(owner.install_id, owner.partition_id, source, entryKey);
    return row ? rowOf(row) : null;
  }

  private put(owner: DueEntryOwner, entryKey: string, dueAt: string, source: DueEntrySource, repeat?: DueRepeat, work?: true): DueEntryRecord {
    return this.write(() => {
      if (source === "plugin") this.forget(owner, entryKey);
      const until = work ? this.heldUntil(owner.partition_id) : null, held = until !== null && dueAt < until ? until : null;
      this.db.prepare(`INSERT INTO due_entries (install_id, plugin_id, partition_id, entry_key, due_at, source, registered_at, repeat_json, work, held_until) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (install_id, partition_id, source, entry_key) DO UPDATE SET due_at = excluded.due_at, plugin_id = excluded.plugin_id, registered_at = excluded.registered_at, repeat_json = excluded.repeat_json,
          work = excluded.work, held_until = excluded.held_until`)
        .run(owner.install_id, owner.plugin_id, owner.partition_id, entryKey, dueAt, source, this.now().toISOString(), repeat ? JSON.stringify(repeat) : null, work ? 1 : 0, held);
      return { install_id: owner.install_id, plugin_id: owner.plugin_id, partition_id: owner.partition_id, entry_key: entryKey, due_at: dueAt, source, ...(repeat ? { repeat } : {}), ...(work ? { work } : {}), ...(held === null ? {} : { held_until: held }) };
    });
  }

  private lastHold(partitionId: string) {
    return this.db.prepare("SELECT since, until FROM due_holds WHERE partition_id = ?").get(partitionId) as { since: string; until: string } | undefined;
  }

  /** Until when what this partition does by itself is held back, or null. */
  heldUntil(partitionId: string): string | null {
    const until = this.lastHold(partitionId)?.until;
    return until !== undefined && until > this.now().toISOString() ? until : null;
  }
  /** A rule's next time after `after`, and not before the hold of its partition is over. */
  private nextHeld(partitionId: string, repeat: DueRepeat, after: number): string | null {
    const until = this.heldUntil(partitionId);
    return nextTime(repeat, until === null ? after : Math.max(after, Date.parse(until) - 1));
  }

  /** Holds back what a partition does by itself until `until`, or lets it go on again (`null`). What is due already, or under way, is left as it is. */
  hold(partitionId: string, until: string | null): void {
    const now = this.now(), at = now.toISOString(), to = until === null ? null : iso(until);
    if (to !== null && to <= at) throw new ActionError("actions.input_invalid", "A hold ends at a time to come", { text_key: "common.error.invalid" });
    this.write(() => {
      // The last one stays when it is over: a time it passed over was held back, not missed. One set again while it lasts goes on from its beginning.
      if (to === null) this.db.prepare("UPDATE due_holds SET until = ? WHERE partition_id = ? AND until > ?").run(at, partitionId, at);
      else this.db.prepare(`INSERT INTO due_holds (partition_id, since, until) VALUES (?, ?, ?)
        ON CONFLICT (partition_id) DO UPDATE SET since = CASE WHEN until > excluded.since THEN since ELSE excluded.since END, until = excluded.until`).run(partitionId, at, to);
      const move = this.db.prepare("UPDATE due_entries SET due_at = ? WHERE install_id = ? AND partition_id = ? AND source = ? AND entry_key = ?");
      const drop = this.db.prepare("DELETE FROM due_entries WHERE install_id = ? AND partition_id = ? AND source = ? AND entry_key = ?");
      for (const raw of this.db.prepare("SELECT * FROM due_entries WHERE partition_id = ? AND due_at > ? AND repeat_json IS NOT NULL").all(partitionId, at)) {
        const row = rowOf(raw), key = [row.install_id, row.partition_id, row.source, row.entry_key] as const, next = this.nextHeld(partitionId, row.repeat!, now.getTime());
        if (next === null) drop.run(...key); else move.run(next, ...key);
      }
      // One whose own time went by while it was held runs now that it may, and is not missed.
      this.db.prepare(`UPDATE due_entries SET held_until = CASE WHEN due_at < ? THEN ? WHEN held_until IS NOT NULL AND due_at <= ? THEN ? END
        WHERE partition_id = ? AND source = 'plugin' AND repeat_json IS NULL AND (${READY} > ?) AND (work = 1 OR EXISTS
          (SELECT 1 FROM due_waits AS w WHERE w.install_id = due_entries.install_id AND w.partition_id = due_entries.partition_id AND w.entry_key = due_entries.entry_key AND NOT EXISTS
            (SELECT 1 FROM due_waits_under_way AS u WHERE u.install_id = w.install_id AND u.partition_id = w.partition_id AND u.entry_key = w.entry_key)))`)
        .run(to ?? "", to, at, at, partitionId, at);
    });
  }

  /** Entries that follow this computer's clock are put on their next time again: the computer may have moved to another zone since. One already due stays due. */
  followClock(): void {
    const now = this.now();
    this.write(() => {
      const move = this.db.prepare("UPDATE due_entries SET due_at = ? WHERE install_id = ? AND partition_id = ? AND source = ? AND entry_key = ?");
      const drop = this.db.prepare("DELETE FROM due_entries WHERE install_id = ? AND partition_id = ? AND source = ? AND entry_key = ?");
      for (const raw of this.db.prepare("SELECT * FROM due_entries WHERE repeat_json IS NOT NULL AND due_at > ?").all(now.toISOString())) {
        const row = rowOf(raw);
        if (!followsClock(row.repeat!)) continue;
        const next = this.nextHeld(row.partition_id, row.repeat!, now.getTime());
        if (next === null) drop.run(row.install_id, row.partition_id, row.source, row.entry_key);
        else if (next !== row.due_at) move.run(next, row.install_id, row.partition_id, row.source, row.entry_key);
      }
    });
  }

  /** Keeps an entry that falls due once `subject` changed from now on. The same again changes nothing; another object lets go of what was still to be heard of the first. */
  watch(owner: DueEntryOwner, entryKey: string, { subject, quiet_ms, most_ms, under_way, asked }: DueWatch): void {
    // What another plugin does was not begun by this one.
    if (!isSubject(subject) || under_way && subject.plugin_uuid !== owner.plugin_id) throw new ActionError("actions.input_invalid", "Unusable watch", { text_key: "common.error.invalid" });
    this.keepWatch(owner, entryKey, { subject_plugin: subject.plugin_uuid, subject_kind: subject.kind, subject_id: subject.id, quiet_ms, most_ms, under_way: under_way ? 1 : 0, not_of: null }, () => ({ heard: this.lastSeq(), missing: 0 }), asked);
  }

  /** What is waited for and has to be asked about (`DueWatch.asked`), each entry by itself. `since`: what has become of it from then on is still to be told. */
  asked(): readonly (DueEntryOwner & { readonly entry_key: string; readonly subject: Subject; readonly since: string })[] {
    return (this.db.prepare("SELECT w.*, a.since FROM due_waits AS w JOIN due_waits_asked AS a USING (install_id, partition_id, entry_key) ORDER BY w.id").all() as unknown as (WatchRow & { since: string })[])
      .map(({ install_id, plugin_id, partition_id, entry_key, subject_plugin, subject_kind, subject_id, since }) => ({ install_id, plugin_id, partition_id, entry_key, subject: { plugin_uuid: subject_plugin!, kind: subject_kind!, id: subject_id! }, since }));
  }
  /** What had become of it until then was told. */
  askedUntil({ install_id, partition_id }: Pick<DueEntryOwner, "install_id" | "partition_id">, entryKey: string, at: string): void {
    this.db.prepare("UPDATE due_waits_asked SET since = ? WHERE install_id = ? AND partition_id = ? AND entry_key = ?").run(iso(at), install_id, partition_id, entryKey);
  }

  /**
   * As `watch`, for a part of the platform (S-partition-wake-scope): also all of one kind or whatever changes in the project, and from `since` on.
   * The same again changes nothing, so a part may say what it waits for each time it starts and is handed nothing twice. A plugin is refused.
   */
  subscribe(owner: DueEntryOwner, entryKey: string, { to, since, quiet_ms, most_ms, not_of }: DueSubscription): void {
    if (!isPlatformPart(owner.plugin_id)) throw new ActionError("actions.forbidden", "Only the platform subscribes to changes", { text_key: "common.error.forbidden" });
    const of = to === "project" ? null : to;
    if (of && !isSubject({ ...of, id: of.id ?? "all" }) || since && "revision" in since && !of?.id) throw new ActionError("actions.input_invalid", "Unusable subscription", { text_key: "common.error.invalid" });
    this.keepWatch(owner, entryKey, { subject_plugin: of?.plugin_uuid ?? null, subject_kind: of?.kind ?? null, subject_id: of?.id ?? null, quiet_ms, most_ms, under_way: 0, not_of: not_of ?? null }, () => {
      if (!since) return { heard: this.lastSeq(), missing: 0 };
      if ("revision" in since) {
        const at = this.db.prepare(`SELECT MAX(seq) AS seq FROM due_changes WHERE ${ONE_OBJECT} AND revision = ?`).get(owner.partition_id, of!.plugin_uuid, of!.kind, of!.id!, versionToken(since.revision)) as { seq: number | null };
        // Never reported at that version: what is known of it is handed over, and its owner is asked for the rest.
        return at.seq === null ? { heard: 0, missing: 1 } : { heard: at.seq, missing: 0 };
      }
      const from = iso(since.at), { seq } = this.db.prepare("SELECT MIN(seq) AS seq FROM due_changes WHERE partition_id = ? AND at >= ?").get(owner.partition_id, from) as { seq: number | null };
      const gone = this.db.prepare("SELECT at FROM due_changes_let_go WHERE partition_id = ?").get(owner.partition_id) as { at: string } | undefined;
      return { heard: seq === null ? this.lastSeq() : seq - 1, missing: Date.parse(from) < this.now().getTime() - CHANGE_KEPT_MS || gone !== undefined && from <= gone.at ? 1 : 0 };
    });
  }

  private lastSeq(): number { return (this.db.prepare("SELECT MAX(seq) AS seq FROM due_changes").get() as { seq: number | null }).seq ?? 0; }
  private keepWatch(owner: DueEntryOwner, entryKey: string, watch: Pick<WatchRow, "subject_plugin" | "subject_kind" | "subject_id" | "quiet_ms" | "most_ms" | "under_way" | "not_of">, from: () => Pick<WatchRow, "heard" | "missing">, asked?: true): void {
    checkOwner(owner);
    checkKey(entryKey);
    const { quiet_ms, most_ms } = watch;
    if (![quiet_ms, most_ms].every(Number.isSafeInteger) || quiet_ms < 1 || most_ms < quiet_ms) throw new ActionError("actions.input_invalid", "Unusable watch", { text_key: "common.error.invalid" });
    this.write(() => {
      const kept = this.watchOf({ ...owner, entry_key: entryKey });
      if (kept && (Object.keys(watch) as (keyof typeof watch)[]).every(column => kept[column] === watch[column])) return;
      this.forget(owner, entryKey);
      // A time kept under this name before is not one of the object's.
      this.db.prepare("DELETE FROM due_entries WHERE install_id = ? AND partition_id = ? AND source = 'plugin' AND entry_key = ?").run(owner.install_id, owner.partition_id, entryKey);
      const { heard, missing } = from();
      this.db.prepare("INSERT INTO due_waits (install_id, plugin_id, partition_id, entry_key, subject_plugin, subject_kind, subject_id, quiet_ms, most_ms, heard, missing) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(owner.install_id, owner.plugin_id, owner.partition_id, entryKey, watch.subject_plugin, watch.subject_kind, watch.subject_id, quiet_ms, most_ms, heard, missing);
      if (watch.not_of !== null) this.db.prepare("INSERT INTO due_waits_not_of VALUES (?, ?, ?, ?)").run(owner.install_id, owner.partition_id, entryKey, watch.not_of);
      if (asked) this.db.prepare("INSERT INTO due_waits_asked VALUES (?, ?, ?, ?)").run(owner.install_id, owner.partition_id, entryKey, this.now().toISOString());
      if (watch.under_way) this.db.prepare("INSERT INTO due_waits_under_way VALUES (?, ?, ?)").run(owner.install_id, owner.partition_id, entryKey);
      this.placeWatch({ ...owner, entry_key: entryKey });
    });
  }

  /**
   * An object of a partition changed, was made or was deleted (`gone`); `by` names the pieces of work it was done for. `revision`: the version it is at
   * now, where whoever tells knows it: one that was told last is the same object saved again as it was, whether or not it is said again where it
   * stands. One that was deleted and is there again is new. Answers whether an entry waits for that.
   */
  changed(partitionId: string, subject: Subject, by: readonly PieceOfWork[] = [], became: Omit<ReportedChange, "subject"> = {}): boolean {
    return this.report(partitionId, [{ subject, ...became }], by);
  }
  /** As `changed`, for all that one write did. `synced`: another device did it, and it came in: a plugin's watch does not hear of it. */
  report(partitionId: string, changes: readonly ReportedChange[], by: readonly PieceOfWork[] = [], { synced = false }: { readonly synced?: boolean } = {}): boolean {
    if (!partitionId || !changes.every(({ subject }) => isSubject(subject))) throw new ActionError("actions.input_invalid", "A change names its object", { text_key: "common.error.invalid" });
    return this.write(() => {
      const at = this.now().toISOString(), waiting = new Map<number, WatchRow>();
      for (const { subject, gone, made, state: said, revision: version, since } of changes) {
        const revision = version === undefined ? null : versionToken(version);
        const key = [partitionId, subject.plugin_uuid, subject.kind, subject.id] as const, state = said !== undefined && OBJECT_STATE_WORD.test(said) ? said : null;
        const last = this.db.prepare(`SELECT seq, what, state, revision FROM due_changes WHERE ${ONE_OBJECT}${since === undefined ? "" : " AND at >= ?"} ORDER BY seq DESC LIMIT 1`).get(...key, ...since === undefined ? [] : [iso(since)]) as Pick<ChangeRow, "seq" | "what" | "state" | "revision"> | undefined;
        if (gone && since !== undefined && last?.what === "gone") continue;
        if (!gone && revision !== null && last && last.what !== "gone" && last.revision === revision && (state === null || last.state === null || last.state === state)) {
          if (last.state === null && state !== null) this.db.prepare("UPDATE due_changes SET state = ? WHERE seq = ?").run(state, last.seq);
          continue;
        }
        const { lastInsertRowid: seq } = this.db.prepare("INSERT INTO due_changes (partition_id, subject_plugin, subject_kind, subject_id, what, state, revision, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .run(...key, gone ? "gone" : made || last?.what === "gone" ? "made" : "changed", state, revision, at);
        if (synced) this.db.prepare("INSERT INTO due_changes_synced VALUES (?)").run(seq);
        // Of each plugin's pieces the first that is worked for is whose change it is. A part of the platform has it done by all of its own that are worked for: a
        // conversation that handed something out, and the one that does it (`DueSubscription.not_of`).
        const makers = new Map<string, string>();
        for (const { plugin_uuid, work, led } of by) if (!led && !makers.has(plugin_uuid)) makers.set(plugin_uuid, work);
        const only_led = ({ plugin_uuid, work, led }: PieceOfWork) => isPlatformPart(plugin_uuid) ? !!led : makers.get(plugin_uuid) !== work;
        for (const piece of by) this.db.prepare("INSERT OR IGNORE INTO due_change_works VALUES (?, ?, ?, ?)").run(seq, piece.plugin_uuid, piece.work, only_led(piece) ? 1 : 0);
        const watches = this.db.prepare(`SELECT w.* FROM due_waits AS w JOIN due_changes AS c ON c.seq = ? WHERE w.partition_id = c.partition_id AND ${OF_CHANGE}`).all(seq) as unknown as WatchRow[];
        for (const watch of watches) waiting.set(watch.id, watch);
      }
      for (const watch of waiting.values()) this.placeWatch(watch);
      const old = new Date(Date.parse(at) - CHANGE_KEPT_MS).toISOString(), heard = `at < ? AND NOT EXISTS (SELECT 1 FROM due_waits AS w WHERE w.partition_id = c.partition_id AND w.heard < c.seq AND ${OF_CHANGE})`;
      // How far back it still reaches is kept: a clock that was set back would not tell. By the index on the time, or each write would walk the whole log.
      this.db.prepare(`INSERT INTO due_changes_let_go SELECT partition_id, MAX(at) FROM due_changes AS c INDEXED BY due_changes_at WHERE ${heard} GROUP BY partition_id ON CONFLICT (partition_id) DO UPDATE SET at = MAX(at, excluded.at)`).run(old);
      this.db.prepare(`DELETE FROM due_changes AS c INDEXED BY due_changes_at WHERE ${heard}`).run(old);
      return waiting.size > 0;
    });
  }
  /** What was told last of one object, whoever did that. `own`: this piece of work did, or had it done. */
  lastOf(partitionId: string, { plugin_uuid, kind, id }: Subject, piece?: PieceOfWork): (ObjectChange & { readonly own?: true }) | undefined {
    const rows = this.db.prepare(`SELECT * FROM due_changes WHERE ${ONE_OBJECT} ORDER BY seq DESC LIMIT 1`).all(partitionId, plugin_uuid, kind, id) as unknown as ChangeRow[], [last] = eachOnce(rows);
    const own = last && piece && this.db.prepare("SELECT 1 FROM due_change_works WHERE seq = ? AND plugin_uuid = ? AND work = ? AND led = 0").get(rows[0]!.seq, piece.plugin_uuid, piece.work);
    return last && { ...last, ...(own ? { own: true as const } : {}) };
  }
  /**
   * What changed in a project after `at`, for a part of the platform that looks by itself and keeps nothing waiting; null where nothing did. Left out is what
   * pieces of `but` did or had done: one that looks at what changed is not to be set off by its own; and whatever `counts` says no to.
   */
  changesSince(partitionId: string, at: string, but: string, counts: (subject: Subject) => boolean = () => true): ChangesSince | null {
    const rows = (this.db.prepare(`SELECT * FROM due_changes AS c WHERE partition_id = ? AND at > ?
      AND NOT EXISTS (SELECT 1 FROM due_change_works AS own WHERE own.seq = c.seq AND own.plugin_uuid = ? AND own.led = 0) ORDER BY seq`).all(partitionId, iso(at), but) as unknown as ChangeRow[]).filter(({ subject_plugin: plugin_uuid, subject_kind: kind, subject_id: id }) => counts({ plugin_uuid, kind, id }));
    return rows.length ? { changes: eachOnce(rows), first_at: rows[0]!.at, last_at: rows.at(-1)!.at } : null;
  }
  /** What changed in a project after `at` by nobody but `of`: for a part of the platform that hears of the change from elsewhere, where it does not say whose it is. */
  ownSince(partitionId: string, at: string, of: string): Subject[] {
    return this.db.prepare(`SELECT subject_plugin AS plugin_uuid, subject_kind AS kind, subject_id AS id FROM due_changes AS c WHERE partition_id = ? AND at > ? GROUP BY subject_plugin, subject_kind, subject_id
      HAVING MIN(EXISTS (SELECT 1 FROM due_change_works AS own WHERE own.seq = c.seq AND own.plugin_uuid = ? AND own.led = 0)) = 1`).all(partitionId, iso(at), of) as unknown as Subject[];
  }
  private watchOf({ install_id, partition_id, entry_key }: Pick<DueEntryRecord, "install_id" | "partition_id" | "entry_key">) {
    return this.db.prepare(`SELECT *, EXISTS (SELECT 1 FROM due_waits_under_way AS u WHERE u.install_id = w.install_id AND u.partition_id = w.partition_id AND u.entry_key = w.entry_key) AS under_way,
      (SELECT n.work FROM due_waits_not_of AS n WHERE n.install_id = w.install_id AND n.partition_id = w.partition_id AND n.entry_key = w.entry_key) AS not_of
      FROM due_waits AS w WHERE install_id = ? AND partition_id = ? AND entry_key = ?`).get(install_id, partition_id, entry_key) as unknown as WatchRow | undefined;
  }
  /** Puts a watching entry where the changes that are still to be handed over have it, or takes it off when there are none. */
  private placeWatch(entry: DueEntryOwner & { readonly entry_key: string }): void {
    const watch = this.watchOf(entry), key = [entry.install_id, entry.partition_id, entry.entry_key] as const, now = this.now().toISOString();
    this.db.prepare("DELETE FROM due_entries WHERE install_id = ? AND partition_id = ? AND source = 'plugin' AND entry_key = ?").run(...key);
    if (!watch) return;
    const { where, values } = unheard(watch), end = (order: "ASC" | "DESC") => (this.db.prepare(`SELECT at FROM due_changes AS c WHERE ${where} ORDER BY seq ${order} LIMIT 1`).get(...values) as { at: string } | undefined)?.at;
    const first = end("ASC"), last = end("DESC");
    if (!watch.missing && (first === undefined || last === undefined)) return;
    // What the register cannot tell is looked up with the owners at once.
    const due = watch.missing ? now : new Date(Math.min(Date.parse(last!) + watch.quiet_ms, Date.parse(first!) + watch.most_ms)).toISOString(), until = watch.under_way ? null : this.heldUntil(entry.partition_id);
    this.db.prepare("INSERT INTO due_entries (install_id, plugin_id, partition_id, entry_key, due_at, source, registered_at, held_until) VALUES (?, ?, ?, ?, ?, 'plugin', ?, ?)")
      .run(entry.install_id, watch.plugin_id, entry.partition_id, entry.entry_key, due, now, until !== null && due < until ? until : null);
  }
  /** What a watching entry has to hand over now, with the last change of it, so that only those are let go of once its wake succeeded. */
  private changeOf(entry: DueEntryRecord): DueEntryRecord["change"] {
    const watch = this.watchOf(entry), own = entry.plugin_id;
    if (!watch) return entry.change;
    const { where, values } = unheard(watch), one = watch.subject_id !== null;
    const rows = this.db.prepare(`SELECT * FROM due_changes AS c WHERE ${where} ORDER BY seq${one ? "" : ` LIMIT ${CHANGES_AT_ONCE}`}`).all(...values) as unknown as ChangeRow[], last = rows.at(-1), upto = last?.seq ?? watch.heard;
    const pieces = this.db.prepare(`SELECT p.* FROM due_change_works AS p JOIN due_changes AS c ON c.seq = p.seq WHERE ${where} AND c.seq <= ? ORDER BY p.seq, p.plugin_uuid, p.work`).all(...values, upto) as { seq: number; plugin_uuid: string; work: string; led: number }[];
    const known = new Map<string, PieceOfWork>(), behind = new Set<number>(), mine = new Set<number>(), works = new Set<string>(), led = new Set<string>();
    for (const { seq, plugin_uuid, work, led: only } of pieces) {
      const name = JSON.stringify([plugin_uuid, work]);
      if (!known.has(name)) known.set(name, { plugin_uuid, work });
      // Which conversation of the Assistant did it is the platform's to know, and no piece of work that set anything off: the person may have been there.
      if (!isPlatformPart(plugin_uuid)) behind.add(seq);
      if (plugin_uuid === own) { mine.add(seq); (only ? led : works).add(work); }
    }
    return { of: watch.subject_plugin ?? own, ...(watch.subject_id === null ? {} : { of_id: watch.subject_id }), works: [...works], led: [...led], others: rows.some(row => !mine.has(row.seq)), ...(one && last?.what === "gone" ? { gone: true as const } : {}), watch: watch.id, upto,
      behind: rows.every(row => behind.has(row.seq)) ? [...known.values()] : [], ...(isPlatformPart(own) ? { changes: eachOnce(rows), ...(watch.missing ? { missing: true as const } : {}) } : {}) };
  }
  /** A watching entry with all that changed until now. */
  asItStands(entry: DueEntryRecord): DueEntryRecord { return { ...entry, change: this.changeOf(entry)! }; }
  private forget(owner: Pick<DueEntryOwner, "install_id" | "partition_id">, entryKey: string): boolean {
    const key = [owner.install_id, owner.partition_id, entryKey] as const;
    const watched = Number(this.db.prepare("DELETE FROM due_waits WHERE install_id = ? AND partition_id = ? AND entry_key = ?").run(...key).changes) > 0;
    // An entry that waited for a change has nothing of its own to fall due for.
    if (watched) this.db.prepare("DELETE FROM due_entries WHERE install_id = ? AND partition_id = ? AND source = 'plugin' AND entry_key = ?").run(...key);
    return watched;
  }

  cancel(owner: DueEntryOwner, entryKey: string, source: DueEntrySource = "plugin"): boolean {
    checkOwner(owner);
    if (source === "plugin" && this.write(() => this.forget(owner, entryKey))) return true;
    return Number(this.db.prepare("DELETE FROM due_entries WHERE install_id = ? AND partition_id = ? AND source = ? AND entry_key = ?")
      .run(owner.install_id, owner.partition_id, source, entryKey).changes) > 0;
  }

  /**
   * Makes the owner's `overview` entries exactly these, in one transaction: the reminder times the overview index read from the plugin's
   * overview table in that partition. A plugin's own entries are untouched.
   */
  replaceOverview(owner: DueEntryOwner, entries: readonly { readonly entry_key: string; readonly due_at: string }[]): void {
    const times = new Map(entries.map(entry => [entry.entry_key, iso(entry.due_at)]));
    for (const entry of entries) if (!entry.entry_key) throw new ActionError("actions.input_invalid", "Due entry key is required", { text_key: "common.error.invalid" });
    const pages = function* () { yield entries; };
    for (const _ of this.reconcileOverview(owner, { reminders: pages, reminder: key => times.get(key) ?? null })) { /* synchronous registry API */ }
  }

  /**
   * Reconcile bounded groups against the completed projection. A restarted refresh reads the actual outstanding entries and receipts.
   * `gone` hears at once that a time already reached no longer stands, so that what it told can be taken down, also after a refresh that was cut short.
   */
  *reconcileOverview(owner: DueEntryOwner, stage: Pick<OverviewIndexStage, "reminders" | "reminder">, gone?: () => void): Generator<void> {
    checkOwner(owner);
    const ids = [owner.install_id, owner.partition_id] as const;
    const scope = "install_id = ? AND partition_id = ? AND source = 'overview'", at = this.now().toISOString();
    for (const table of ["due_entries", "due_done"]) {
      const keys = this.db.prepare(`SELECT DISTINCT entry_key FROM ${table} WHERE ${scope} AND entry_key > ? ORDER BY entry_key LIMIT 200`);
      const prune = this.db.prepare(`DELETE FROM ${table} WHERE ${scope} AND entry_key = ? AND due_at IS NOT ? RETURNING due_at`);
      let cursor = "";
      for (;;) {
        const page = keys.all(...ids, cursor);
        this.write(() => {
          for (const { entry_key } of page) {
            cursor = String(entry_key);
            const desired = stage.reminder(cursor);
            const pruned = prune.all(...ids, cursor, desired === null ? null : iso(desired));
            if (pruned.some(row => String(row.due_at) <= at)) gone?.();
          }
        });
        if (page.length < 200) break;
        yield;
      }
    }
    const insert = this.db.prepare(`INSERT OR IGNORE INTO due_entries (install_id, plugin_id, partition_id, entry_key, due_at, source, registered_at)
      SELECT ?, ?, ?, ?, ?, 'overview', ? WHERE NOT EXISTS
      (SELECT 1 FROM due_done WHERE ${scope} AND entry_key = ? AND due_at = ?)`);
    let first = true;
    for (const page of stage.reminders()) {
      if (!first) yield;
      first = false;
      this.write(() => {
        for (const entry of page) {
          const time = iso(entry.due_at);
          insert.run(owner.install_id, owner.plugin_id, owner.partition_id, entry.entry_key, time, at, ...ids, entry.entry_key, time);
        }
      });
    }
  }

  /** Whether an installation has a time of its own to come in a partition: a reminder, or work it does then. Its overview being read again is neither. */
  hasTimes(installId: string, partitionId: string): boolean {
    return this.db.prepare("SELECT 1 FROM due_entries WHERE install_id = ? AND partition_id = ? AND entry_key <> ? LIMIT 1").get(installId, partitionId, OVERVIEW_REFRESH_ENTRY_KEY) !== undefined;
  }

  /** Clears an installation's entries, in one partition (it was disabled there) or in all of them (it was uninstalled). */
  clearInstall(installId: string, partitionId?: string): number {
    const sql = partitionId === undefined ? "install_id = ?" : "install_id = ? AND partition_id = ?";
    const parameters = partitionId === undefined ? [installId] : [installId, partitionId];
    return this.write(() => {
      for (const table of ["due_done", "due_waits"]) this.db.prepare(`DELETE FROM ${table} WHERE ${sql}`).run(...parameters);
      return Number(this.db.prepare(`DELETE FROM due_entries WHERE ${sql}`).run(...parameters).changes);
    });
  }

  /** Lets go of what was reported of a plugin's objects, in one partition or in all of them: its data went. Nobody is woken for what is no longer there. */
  forgetObjects(pluginUuid: string, partitionId?: string): void {
    const [here, only] = partitionId === undefined ? ["", []] : [" AND partition_id = ?", [partitionId]];
    this.write(() => {
      this.db.prepare(`DELETE FROM due_changes WHERE subject_plugin = ?${here}`).run(pluginUuid, ...only);
      for (const wait of this.db.prepare(`SELECT * FROM due_waits WHERE (subject_plugin IS NULL OR subject_plugin = ?)${here}`).all(pluginUuid, ...only) as unknown as WatchRow[]) this.placeWatch(wait);
    });
  }

  /** Clears a partition's entries, when it is deleted. */
  clearPartition(partitionId: string): number {
    return this.write(() => {
      for (const table of ["due_done", "due_waits", "due_changes", "due_changes_let_go", "due_holds"]) this.db.prepare(`DELETE FROM ${table} WHERE partition_id = ?`).run(partitionId);
      return Number(this.db.prepare("DELETE FROM due_entries WHERE partition_id = ?").run(partitionId).changes);
    });
  }

  /** Whether this time of an entry was missed, for an owner that was not there to be told: not when it waits still, or fell into the last hold and was moved on. */
  missedAt(owner: DueEntryOwner, entryKey: string, dueAt: string): boolean {
    const key = [owner.install_id, owner.partition_id, entryKey] as const;
    if (this.db.prepare("SELECT 1 FROM due_done WHERE install_id = ? AND partition_id = ? AND source = 'plugin' AND entry_key = ? AND due_at = ? AND outcome = 'expired'").get(...key, dueAt)) return true;
    const kept = this.kept(owner, entryKey);
    if (kept?.due_at === dueAt) return runIsMissed(readyAt(kept), this.now().getTime());
    return !kept || !this.db.prepare("SELECT 1 FROM due_holds WHERE partition_id = ? AND ? BETWEEN since AND until").get(owner.partition_id, dueAt);
  }

  /** When an entry of the owner's own is handed over next, or null when there is none. */
  readyAt(owner: DueEntryOwner, entryKey: string): string | null {
    const kept = this.kept(owner, entryKey);
    return kept && readyAt(kept);
  }

  /** The earliest time anything is due, or null. */
  next(): string | null {
    return (this.db.prepare(`SELECT MIN(${READY}) AS next FROM due_entries`).get() as { next: string | null } | undefined)?.next ?? null;
  }

  entries(query: PageRequest & { readonly partition_id?: string; readonly install_id?: string; readonly source?: DueEntrySource } = {}, reader = "scheduler"): Page<DueEntryRecord> {
    const filters: string[] = [], values: string[] = [];
    for (const column of ["partition_id", "install_id", "source"] as const) {
      if (query[column] !== undefined) {
        filters.push(`${column} = ?`);
        values.push(query[column]);
      }
    }
    const page = readSqliteKeysetPage(this.db, query, `SELECT * FROM due_entries WHERE ${filters.join(" AND ") || "1"}`, values, DUE_ORDER, reader, ["due.entries", query.partition_id, query.install_id, query.source]);
    return { ...page, items: page.items.map(rowOf) };
  }

  expired(query: PageRequest & { readonly partition_id?: string; readonly install_id?: string; readonly source?: DueEntrySource; readonly entry_key?: string } = {}, reader = "scheduler"): Page<DueExpiredRecord> {
    const filters = ["outcome = 'expired'"], values: string[] = [];
    for (const column of ["partition_id", "install_id", "source", "entry_key"] as const) {
      if (query[column] === undefined) continue;
      filters.push(`${column} = ?`);
      values.push(query[column]);
    }
    const page = readSqliteKeysetPage(this.db, query, `SELECT * FROM due_done WHERE ${filters.join(" AND ")}`, values, DUE_ORDER, reader,
      ["due.expired", query.partition_id, query.install_id, query.source, query.entry_key]);
    return { ...page, items: page.items.map(row => ({ ...rowOf(row), expired_at: String(row.done_at) })) };
  }

  /**
   * One page due by the start of this round, in time order, without taking it off: an entry goes only once its wake succeeded (`settle`), so a wake that fails
   * or a Host that stops halfway leaves it to be tried again within the missed grace window. An entry past `RUN_MISSED_GRACE_MS` (`runIsMissed`) is taken off here and
   * kept as expired without waking (User 2026-12-06 §5.3: missed runs are not backfilled). A projection refresh rebuilds current data whenever the Host returns.
   * A repeating entry notes every time it missed and goes on: it is due now when its latest time is still within the grace, else waits for the next.
   * `taken` (keyed as `dueKey`) are the entries already handed out or waiting their turn: they were reached in time and are left alone.
   */
  dueNow(request: PageRequest = {}, now = this.now(), taken: ReadonlySet<string> = new Set()): { due: DueEntryRecord[]; expired: DueExpiredRecord[]; next_cursor: string | null } {
    const at = now.toISOString();
    return this.write(() => {
      const page = readSqliteKeysetPage(this.db, request, "SELECT * FROM due_entries WHERE due_at <= ? AND (held_until IS NULL OR held_until <= ?)", [at, at], DUE_ORDER, "scheduler");
      const due: DueEntryRecord[] = [], expired: DueExpiredRecord[] = [];
      for (const raw of page.items) {
        const row = rowOf(raw);
        if (taken.has(dueKey(row))) continue;
        if (row.source === "plugin" && this.watchOf(row)) { due.push({ ...row, change: this.changeOf(row)! }); continue; }
        if ((row.source === "plugin" && row.entry_key === OVERVIEW_REFRESH_ENTRY_KEY) || !runIsMissed(readyAt(row), now.getTime())) {
          due.push(row);
          continue;
        }
        const oldest = now.getTime() - RUN_MISSED_GRACE_MS;
        if (!row.repeat) {
          this.remove(row, "expired", at);
          expired.push({ ...row, expired_at: at });
          continue;
        }
        // An outstanding wake may predate a hold that ended while the Host was away.
        const hold = this.lastHold(row.partition_id);
        let missed: string | null = row.due_at;
        while (missed !== null && Date.parse(missed) < oldest) {
          this.note({ ...row, due_at: missed }, "expired", at);
          expired.push({ ...row, due_at: missed, expired_at: at });
          // A Home closed for years is not walked day by day: only the times still kept are noted, and an interval's gap is noted once.
          // nextTime is exclusive. Seek the latest tick, including one exactly at the start of the grace period.
          const after = isInterval(row.repeat)
            ? Math.max(oldest - 1, now.getTime() - row.repeat.every_minutes * 60_000)
            : Math.max(Date.parse(missed), now.getTime() - MISSED_KEPT_MS);
          missed = nextTime(row.repeat, after);
          // Keep earlier missed dates, but only the original outstanding wake may still run from before a hold.
          if (hold && missed && missed < hold.until && (missed > hold.since || Date.parse(missed) >= oldest)) {
            missed = nextTime(row.repeat, Date.parse(hold.until) - 1);
          }
        }
        this.advance(row, missed);
        if (missed !== null && Date.parse(missed) <= now.getTime()) due.push({ ...row, due_at: missed });
      }
      return { due, expired, next_cursor: page.next_cursor };
    });
  }

  /** A previous wake in the same page may have allowed the owner to reschedule or cancel this entry. */
  stillDue(entry: DueEntryRecord): boolean {
    return !!this.db.prepare("SELECT 1 FROM due_entries WHERE install_id = ? AND partition_id = ? AND source = ? AND entry_key = ? AND due_at = ? AND plugin_id = ?")
      .get(entry.install_id, entry.partition_id, entry.source, entry.entry_key, entry.due_at, entry.plugin_id);
  }

  /**
   * Takes one entry off once its wake succeeded, noted as woken. Only the entry as it was handed out: one the plugin registered again under
   * the same key for another time is a new entry and stays (the alternating one-shot of #2257). A repeating entry goes on to its next time.
   * False when it was no longer there.
   */
  settle(entry: DueEntryRecord): boolean {
    const at = this.now().toISOString();
    return this.write(() => this.remove(entry, "woken", at));
  }

  /** The earliest time something is due, leaving out the entries a failing wake put off (`skip`, keyed as `dueKey`). */
  nextExcept(skip: ReadonlySet<string>): string | null {
    if (skip.size === 0) return this.next();
    for (const raw of this.db.prepare(`SELECT * FROM due_entries ORDER BY ${READY} LIMIT ?`).iterate(skip.size + 1)) {
      const row = rowOf(raw);
      if (!skip.has(dueKey(row))) return readyAt(row);
    }
    return null;
  }

  private remove(entry: DueEntryRecord, outcome: "woken" | "expired", at: string): boolean {
    if (entry.change) {
      // What changed while the wake was under way is still to be heard, and gets its own time. One that was registered anew meanwhile was handed nothing yet.
      this.db.prepare("UPDATE due_waits SET heard = MAX(heard, ?), missing = CASE WHEN ? THEN 0 ELSE missing END WHERE id = ?").run(entry.change.upto, entry.change.missing ? 1 : 0, entry.change.watch);
      if (!this.watchOf(entry)) return false;
      this.placeWatch(entry);
      return true;
    }
    // The rule as it is kept now: a wake may have changed it under the same key and time.
    const kept = this.db.prepare("SELECT * FROM due_entries WHERE install_id = ? AND partition_id = ? AND source = ? AND entry_key = ? AND due_at = ?")
      .get(entry.install_id, entry.partition_id, entry.source, entry.entry_key, entry.due_at);
    if (!kept) return false;
    const row = rowOf(kept);
    this.advance(row, row.repeat ? this.nextHeld(row.partition_id, row.repeat, Math.max(Date.parse(row.due_at), Date.parse(at))) : null);
    this.note(entry, outcome, at);
    return true;
  }

  /** Puts an entry on its next time, or takes it off when it has none. */
  private advance(row: DueEntryRecord, next: string | null): void {
    const where = "WHERE install_id = ? AND partition_id = ? AND source = ? AND entry_key = ? AND due_at = ?";
    const key = [row.install_id, row.partition_id, row.source, row.entry_key, row.due_at] as const;
    if (next === null) this.db.prepare(`DELETE FROM due_entries ${where}`).run(...key);
    else this.db.prepare(`UPDATE due_entries SET due_at = ? ${where}`).run(next, ...key);
  }

  private note(entry: DueEntryRecord, outcome: "woken" | "expired", at: string): void {
    // A plugin's own woken entry is never read again. Its missed ones are, for a while. An overview note lives as long as its reminder is in the table (`replaceOverview`).
    if (entry.source === "overview" || outcome === "expired") {
      this.db.prepare("INSERT OR REPLACE INTO due_done VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(entry.install_id, entry.plugin_id, entry.partition_id, entry.entry_key, entry.source, entry.due_at, outcome, at);
    }
    this.db.prepare("DELETE FROM due_done WHERE source = 'plugin' AND due_at < ?").run(new Date(Date.parse(at) - MISSED_KEPT_MS).toISOString());
  }

  close(): void { this.db.close(); }

  private write<T>(run: () => T): T {
    return homeTransaction(this.db, run as () => HomeDatabaseResult<T>, "Due times");
  }
}

function checkKey(entryKey: unknown): void {
  if (typeof entryKey !== "string" || entryKey.length < 1) throw new ActionError("actions.input_invalid", "Due entry key is required", { text_key: "common.error.invalid" });
}

function checkOwner(owner: DueEntryOwner): void {
  if (!owner.install_id || !owner.plugin_id || !owner.partition_id) throw new ActionError("actions.input_invalid", "Due entry owner lacks an installation, plugin or partition", { text_key: "common.error.invalid" });
}

/** One entry's identity as the timer keeps it while a failed wake puts it off. */
export const dueKey = (entry: Pick<DueEntryRecord, "install_id" | "partition_id" | "source" | "entry_key" | "due_at">): string =>
  JSON.stringify([entry.install_id, entry.partition_id, entry.source, entry.entry_key, entry.due_at]);

/** How long an entry waits for the one before it of the same owner: well inside the grace, so that one that takes long, or never ends, costs the others nothing. */
const TURN_WAIT_MS = 5 * 60_000;
/** Settles with `before`, or once that has taken too long to wait for. */
const turnAfter = (before: Promise<void>): Promise<void> => new Promise(resolve => {
  const timer = setTimeout(resolve, TURN_WAIT_MS), go = () => { clearTimeout(timer); resolve(); };
  timer.unref?.();
  before.then(go, go);
});
/** How long a failed wake waits before it is tried again: doubling from a minute, at most half an hour. */
const RETRY_FIRST_MS = 60_000, RETRY_MOST_MS = 30 * 60_000;

/**
 * The one timer of the registry: armed for the earliest entry, it reads what is due, wakes each (plugin, partition) through `wake` (the
 * per-partition assembly's `acquire(..., "due")` in the Host), takes each off only once its wake succeeded, and arms itself again. One owner's
 * entries go one after another in time order, so that what one wake cancels or moves is seen by the next, but none waits longer than
 * `TURN_WAIT_MS` for the one before it; another owner's never wait for them, those that fall due meanwhile included. One whose turn comes past the grace is missed like any other. `arm()` is called after every
 * change to the registry. A wake that fails is told to `failed` and tried again later, the entry put off in this process alone (doubling
 * from a minute); a Host that stops before the wake finished finds the entry still there when it starts.
 */
export class DueTimer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private readonly putOff = new Map<string, { readonly entry: DueEntryRecord; readonly until: number; readonly wait: number }>();
  /** The last entry handed to, or waiting for, each owner. */
  private readonly owners = new Map<string, Promise<void>>();
  /** Every entry handed out or waiting, until it is done. */
  private readonly handed = new Set<Promise<void>>();
  /** Entries handed out or waiting their turn, by `dueKey`. */
  private readonly taken = new Set<string>();

  constructor(private readonly registry: DueRegistry, private readonly options: {
    readonly wake: (entry: DueEntryRecord) => Promise<void>;
    readonly expired?: (entries: readonly DueExpiredRecord[]) => void;
    /** A wake that failed; null when the registry itself could not be read. */
    readonly failed?: (entry: DueEntryRecord | null, error: unknown) => void;
    readonly now?: () => Date;
  }) {}

  private now(): number { return (this.options.now ?? (() => new Date()))().getTime(); }

  arm(): void {
    if (this.closed) return;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    for (const [key, retry] of this.putOff) {
      if (!this.registry.stillDue(retry.entry)) this.putOff.delete(key);
    }
    const next = this.registry.nextExcept(new Set([...this.putOff.keys(), ...this.taken]));
    let earliest = next === null ? Infinity : Date.parse(next);
    for (const [key, entry] of this.putOff) if (!this.taken.has(key)) earliest = Math.min(earliest, entry.until);
    if (earliest === Infinity) return;
    const delay = Math.min(MAX_TIMER_MS, Math.max(0, earliest - this.now()));
    this.look(delay);
  }

  private look(delay: number): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      // A registry that cannot be read now is looked at again later, not at once.
      void this.fire().catch((error: unknown) => {
        this.options.failed?.(null, error);
        if (!this.closed) this.look(RETRY_FIRST_MS);
      });
    }, delay);
    this.timer.unref?.();
  }

  /** Looks at what is due now, whatever the timer says, and resolves once all it handed out is done. The timer is armed again right away. */
  async fire(at?: Date): Promise<void> {
    if (this.closed) return this.drain();
    const now = at ?? new Date(this.now()), handed: Promise<void>[] = [];
    let cursor: string | null = null;
    do {
      const { due, expired, next_cursor }: ReturnType<DueRegistry["dueNow"]> = this.registry.dueNow({ cursor }, now, this.taken);
      if (expired.length) {
        try { this.options.expired?.(expired); } catch { /* An expired-entry listener never drops due wakeups. */ }
      }
      for (const entry of due) {
        const off = this.putOff.get(dueKey(entry));
        if (!off || off.until <= now.getTime()) handed.push(this.take(entry, now));
      }
      cursor = next_cursor;
    } while (cursor !== null);
    this.arm();
    await Promise.all(handed);
  }

  /** Hands an entry out once its owner has done with those before it. */
  private take(entry: DueEntryRecord, now: Date): Promise<void> {
    const key = dueKey(entry), owner = JSON.stringify([entry.install_id, entry.partition_id]), before = this.owners.get(owner);
    this.taken.add(key);
    const done = (before ? turnAfter(before) : Promise.resolve()).then(() => this.hand(entry, now)).finally(() => {
      this.taken.delete(key);
      this.handed.delete(done);
      if (this.owners.get(owner) === done) this.owners.delete(owner);
      this.arm();
    });
    this.owners.set(owner, done);
    this.handed.add(done);
    // Heard by whoever called `fire`; when that already ended with an error of its own, it must not go unhandled.
    done.catch(() => undefined);
    return done;
  }

  /** Wakes one entry and takes it off once that worked; a wake that failed puts it off. */
  private async hand(entry: DueEntryRecord, now: Date): Promise<void> {
    if (this.closed) return;
    const key = dueKey(entry), off = this.putOff.get(key);
    if (!this.registry.stillDue(entry)) { this.putOff.delete(key); return; }
    // It waited too long for its turn: the next look, right after this, notes it as missed.
    if (!entry.change && entry.entry_key !== OVERVIEW_REFRESH_ENTRY_KEY && runIsMissed(readyAt(entry), Math.max(now.getTime(), this.now()))) return;
    let woken = false;
    try {
      // What changed while it waited its turn goes with it.
      if (entry.change) entry = this.registry.asItStands(entry);
      await this.options.wake(entry);
      woken = true;
      this.putOff.delete(key);
      if (this.closed) {
        // Best-effort settle if the registry is still open; never treat a post-close DB closure as a wake failure.
        try { this.registry.settle(entry); } catch { /* registry already closed during shutdown */ }
        return;
      }
      this.registry.settle(entry);
    } catch (error) {
      if (this.closed && woken) return;
      const wait = off ? Math.min(off.wait * 2, RETRY_MOST_MS) : RETRY_FIRST_MS;
      this.putOff.set(key, { entry, until: Math.max(now.getTime(), this.now()) + wait, wait });
      this.options.failed?.(entry, error);
    }
  }

  /** Resolves once all that was handed out is done. */
  async drain(): Promise<void> { await Promise.allSettled(this.handed); }

  close(): Promise<void> {
    this.closed = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    return this.drain();
  }
}
