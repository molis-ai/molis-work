import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import type { OverviewIndexStage } from "@molis-ai/molis-work-contracts/services/search";
import { ActionError, RUN_MISSED_GRACE_MS, runIsMissed, type PieceOfWork } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_REFRESH_ENTRY_KEY } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { DueInterval, DueRepeat, RecurrenceTiming } from "@molis-ai/molis-work-contracts/platform/recurrence";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { DueEntryOwner, DueEntryRecord, DueEntrySource, DueExpiredRecord, DueWatch } from "@molis-ai/molis-work-contracts/services/scheduler";
import { canonicalJsonText, isCalendarDate, isTimeZone, nextRecurrenceTimes, recurrenceProblem } from "@molis-ai/molis-work-plugin-sdk";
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
 * An entry may wait for one object to change (`watch`, batch 124): each change is noted with the plugin's own piece of work that made it, if one
 * did, and puts the entry a while after the last, or at most so long after the first. What changed while a wake was under way is the next one's.
 * A change is not a moment that passes: one the Host was off for is handed over when it returns.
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
CREATE TABLE IF NOT EXISTS due_unmissed (
  install_id TEXT NOT NULL,
  partition_id TEXT NOT NULL,
  entry_key TEXT NOT NULL,
  PRIMARY KEY (install_id, partition_id, entry_key)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS due_watches (
  install_id TEXT NOT NULL,
  plugin_id TEXT NOT NULL,
  partition_id TEXT NOT NULL,
  entry_key TEXT NOT NULL CHECK (length(entry_key) > 0),
  subject_plugin TEXT NOT NULL,
  subject_kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  quiet_ms INTEGER NOT NULL CHECK (quiet_ms > 0),
  most_ms INTEGER NOT NULL CHECK (most_ms >= quiet_ms),
  seen TEXT,
  PRIMARY KEY (install_id, partition_id, entry_key)
);
CREATE TABLE IF NOT EXISTS due_watches_under_way (
  install_id TEXT NOT NULL,
  partition_id TEXT NOT NULL,
  entry_key TEXT NOT NULL,
  PRIMARY KEY (install_id, partition_id, entry_key),
  FOREIGN KEY (install_id, partition_id, entry_key) REFERENCES due_watches (install_id, partition_id, entry_key) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS due_watches_subject ON due_watches (partition_id, subject_plugin, subject_kind, subject_id);
CREATE TABLE IF NOT EXISTS due_watch_changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  install_id TEXT NOT NULL,
  partition_id TEXT NOT NULL,
  entry_key TEXT NOT NULL,
  at TEXT NOT NULL,
  work TEXT,
  gone INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS due_watch_changes_entry ON due_watch_changes (install_id, partition_id, entry_key, seq);
CREATE TABLE IF NOT EXISTS due_watch_change_works (
  seq INTEGER NOT NULL REFERENCES due_watch_changes (seq) ON DELETE CASCADE,
  plugin_uuid TEXT NOT NULL,
  work TEXT NOT NULL,
  PRIMARY KEY (seq, plugin_uuid, work)
) WITHOUT ROWID;
`;
export const DUE_REGISTRY_HOME_TABLES: HomeTables = { block: "home", owner: "horizontal/scheduler", schema: DUE_REGISTRY_SCHEMA };
// Times are normalized to UTC. The remaining columns distinguish every owner, source and entry at that time.
/** How long a plugin's own missed times stay readable (`services.due.missed`). */
const MISSED_KEPT_MS = 30 * 86_400_000;
const DUE_ORDER = ["due_at", "install_id", "partition_id", "entry_key", "source"] as const;

type Database = ReturnType<typeof openHomeBlockDatabase>;

export function openDueRegistry(home: string, options: { now?: () => Date } = {}): DueRegistry {
  return new DueRegistry(openHomeBlockDatabase(home, DUE_REGISTRY_HOME_TABLES), options.now ?? (() => new Date()));
}

const iso = (value: string): string => {
  const at = new Date(value), year = at.getUTCFullYear();
  if (typeof value !== "string" || !isCalendarDate(value.slice(0, 10)) || !/^T.+(?:Z|[+-]\d{2}:?\d{2})$/u.test(value.slice(10)) ||
    !Number.isFinite(year) || year < 0 || year > 9999) {
    throw new ActionError("actions.input_invalid", "Due time must be a valid date with a time zone and a four-digit UTC year", { text_key: "common.error.invalid" });
  }
  return at.toISOString();
};
const rowOf = (row: Record<string, unknown>): DueEntryRecord => ({ install_id: String(row.install_id), plugin_id: String(row.plugin_id),
  partition_id: String(row.partition_id), entry_key: String(row.entry_key), due_at: String(row.due_at), source: row.source as DueEntrySource,
  ...(typeof row.repeat_json === "string" ? { repeat: JSON.parse(row.repeat_json) as DueRepeat } : {}), ...(row.work === 1 ? { work: true } : {}), ...(typeof row.held_until === "string" ? { held_until: row.held_until } : {}) });
/** From when an entry may be handed over: its own time, or the end of what held it back. */
const READY = "max(due_at, COALESCE(held_until, ''))";
const readyAt = (entry: Pick<DueEntryRecord, "due_at" | "held_until">): string => entry.held_until !== undefined && entry.held_until > entry.due_at ? entry.held_until : entry.due_at;
// A finite rule can have time left but none after an active hold. Keep its next occurrence internally
// until release, without advertising a wake. One-time work with held_until is still handed over.
type RepeatSlot = Pick<DueEntryRecord, "due_at" | "held_until">;
const VISIBLE = "(repeat_json IS NULL OR held_until IS NULL)";
// A delayed scan (for instance during wake backoff) must not leave a missed entry undoable.
// Use the same effective time, hold exclusions and strict grace boundary as dueNow.
const UNSCANNED_MISS = `EXISTS (SELECT 1 FROM due_entries e
  WHERE e.install_id = due_unmissed.install_id AND e.partition_id = due_unmissed.partition_id
    AND e.source = 'plugin' AND e.entry_key = due_unmissed.entry_key AND ${VISIBLE} AND ${READY} < ?
    AND e.entry_key <> ? AND NOT EXISTS (SELECT 1 FROM due_watches w
      WHERE w.install_id = e.install_id AND w.partition_id = e.partition_id AND w.entry_key = e.entry_key))`;
const missedBefore = (now: Date) => new Date(now.getTime() - RUN_MISSED_GRACE_MS).toISOString();
const isInterval = (repeat: DueRepeat): repeat is DueInterval => "every_minutes" in repeat;
/** Its first time after `after`. */
function nextTime(repeat: DueRepeat, after: number): string | null {
  if (!isInterval(repeat)) return nextRecurrenceTimes(repeat, after)[0]?.at ?? null;
  const from = Date.parse(repeat.from), step = repeat.every_minutes * 60_000;
  const next = new Date(from > after ? from : from + (Math.floor((after - from) / step) + 1) * step);
  return next.getUTCFullYear() <= 9999 ? next.toISOString() : null;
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
    return this.put(owner, entry.entry_key, source, { due_at, ...(entry.work ? { work: entry.work } : {}) });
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
    if (next !== null) {
      const row = this.put(owner, entryKey, "plugin", { ...next, repeat: timing });
      return next.held_until ? null : row;
    }
    // Replaying a finite rule after a hold can find no future time. That is not an explicit cancellation.
    this.removeEntry(owner, entryKey, "plugin", false);
    return null;
  }

  private kept(owner: DueEntryOwner, entryKey: string, source: DueEntrySource = "plugin"): DueEntryRecord | null {
    const row = this.db.prepare(`SELECT * FROM due_entries WHERE ${VISIBLE} AND install_id = ? AND partition_id = ? AND source = ? AND entry_key = ?`).get(owner.install_id, owner.partition_id, source, entryKey);
    return row ? rowOf(row) : null;
  }

  private put(owner: DueEntryOwner, entryKey: string, source: DueEntrySource,
    { due_at: dueAt, repeat, work, held_until }: Pick<DueEntryRecord, "due_at" | "repeat" | "work" | "held_until">): DueEntryRecord {
    return this.write(() => {
      if (source === "plugin") this.forget(owner, entryKey);
      const until = work ? this.heldUntil(owner.partition_id) : held_until ?? null, held = until !== null && dueAt < until ? until : null;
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
  /** Keep a rule until its last occurrence, even when the person may need to resume it early to use it. */
  private nextHeld(partitionId: string, repeat: DueRepeat, after: number): RepeatSlot | null {
    const until = this.heldUntil(partitionId);
    const due_at = nextTime(repeat, until === null ? after : Math.max(after, Date.parse(until) - 1));
    if (due_at !== null) return { due_at };
    if (!until) return null;
    const held = nextTime(repeat, after);
    return held ? { due_at: held, held_until: until } : null;
  }

  /** A change of system clock (no partition) only moves rules tied to this computer’s zone. */
  private reschedule(partition: string | null, now: Date): void {
    const query = `SELECT * FROM due_entries WHERE repeat_json IS NOT NULL AND ${READY} > ?`;
    const rows = partition === null ? this.db.prepare(query).all(now.toISOString())
      : this.db.prepare(query + " AND partition_id = ?").all(now.toISOString(), partition);
    for (const raw of rows) {
      const row = rowOf(raw);
      if (partition === null && !followsClock(row.repeat!)) continue;
      const next = this.nextHeld(row.partition_id, row.repeat!, now.getTime());
      if (next?.due_at !== row.due_at || next.held_until !== row.held_until) this.advance(row, next);
    }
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
      this.reschedule(partitionId, now);
      // One whose own time went by while it was held runs now that it may, and is not missed.
      this.db.prepare(`UPDATE due_entries SET held_until = CASE WHEN due_at < ? THEN ? WHEN held_until IS NOT NULL AND due_at <= ? THEN ? END
        WHERE partition_id = ? AND source = 'plugin' AND repeat_json IS NULL AND (${READY} > ?) AND (work = 1 OR EXISTS
          (SELECT 1 FROM due_watches AS w WHERE w.install_id = due_entries.install_id AND w.partition_id = due_entries.partition_id AND w.entry_key = due_entries.entry_key AND NOT EXISTS
            (SELECT 1 FROM due_watches_under_way AS u WHERE u.install_id = w.install_id AND u.partition_id = w.partition_id AND u.entry_key = w.entry_key)))`)
        .run(to ?? "", to, at, at, partitionId, at);
    });
  }

  /** Entries that follow this computer's clock are put on their next time again: the computer may have moved to another zone since. One already due stays due. */
  followClock(): void {
    const now = this.now();
    this.write(() => this.reschedule(null, now));
  }

  /** Keeps an entry that falls due once `subject` changed. The same again changes nothing; another object lets go of what was noted of the first. */
  watch(owner: DueEntryOwner, entryKey: string, { subject, quiet_ms, most_ms, under_way }: DueWatch): void {
    checkOwner(owner);
    checkKey(entryKey);
    if (![subject.plugin_uuid, subject.kind, subject.id].every(part => typeof part === "string" && part) || ![quiet_ms, most_ms].every(Number.isSafeInteger) || quiet_ms < 1 || most_ms < quiet_ms
      // What another plugin does was not begun by this one.
      || under_way && subject.plugin_uuid !== owner.plugin_id) {
      throw new ActionError("actions.input_invalid", "Unusable watch", { text_key: "common.error.invalid" });
    }
    this.write(() => {
      const kept = this.watchOf({ ...owner, entry_key: entryKey });
      if (kept?.subject_plugin === subject.plugin_uuid && kept.subject_kind === subject.kind && kept.subject_id === subject.id && kept.quiet_ms === quiet_ms && kept.most_ms === most_ms && Boolean(kept.under_way) === Boolean(under_way)) return;
      this.forget(owner, entryKey);
      // A time kept under this name before is not one of the object's.
      this.db.prepare("DELETE FROM due_entries WHERE install_id = ? AND partition_id = ? AND source = 'plugin' AND entry_key = ?").run(owner.install_id, owner.partition_id, entryKey);
      this.db.prepare("INSERT INTO due_watches VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)").run(owner.install_id, owner.plugin_id, owner.partition_id, entryKey, subject.plugin_uuid, subject.kind, subject.id, quiet_ms, most_ms);
      if (under_way) this.db.prepare("INSERT INTO due_watches_under_way VALUES (?, ?, ?)").run(owner.install_id, owner.partition_id, entryKey);
    });
  }

  /**
   * An object of a partition changed, or was deleted (`gone`); `by` names the pieces of work it was done for. `revision`: the version it is at now, where
   * whoever tells knows it: one that was told before is the same object saved again as it was. Answers whether an entry waits for that.
   */
  changed(partitionId: string, subject: DueWatch["subject"], by: readonly PieceOfWork[] = [], { gone = false, revision }: { readonly gone?: boolean; readonly revision?: string } = {}): boolean {
    const watches = this.db.prepare("SELECT * FROM due_watches WHERE partition_id = ? AND subject_plugin = ? AND subject_kind = ? AND subject_id = ?").all(partitionId, subject.plugin_uuid, subject.kind, subject.id)
      .filter(row => gone || revision === undefined || row.seen !== revision);
    if (!watches.length) return false;
    this.write(() => {
      for (const row of watches) {
        this.db.prepare("UPDATE due_watches SET seen = ? WHERE install_id = ? AND partition_id = ? AND entry_key = ?").run(revision ?? null, String(row.install_id), partitionId, String(row.entry_key));
        const owner = { install_id: String(row.install_id), plugin_id: String(row.plugin_id), partition_id: partitionId }, entryKey = String(row.entry_key);
        const { lastInsertRowid: seq } = this.db.prepare("INSERT INTO due_watch_changes (install_id, partition_id, entry_key, at, work, gone) VALUES (?, ?, ?, ?, ?, ?)")
          .run(owner.install_id, partitionId, entryKey, this.now().toISOString(), by.find(piece => piece.plugin_uuid === owner.plugin_id && !piece.led)?.work ?? null, gone ? 1 : 0);
        for (const piece of by) this.db.prepare("INSERT OR IGNORE INTO due_watch_change_works VALUES (?, ?, ?)").run(seq, piece.plugin_uuid, piece.work);
        this.placeWatch({ ...owner, entry_key: entryKey });
      }
    });
    return true;
  }
  private watchOf({ install_id, partition_id, entry_key }: Pick<DueEntryRecord, "install_id" | "partition_id" | "entry_key">) {
    return this.db.prepare(`SELECT *, EXISTS (SELECT 1 FROM due_watches_under_way AS u WHERE u.install_id = w.install_id AND u.partition_id = w.partition_id AND u.entry_key = w.entry_key) AS under_way
      FROM due_watches AS w WHERE install_id = ? AND partition_id = ? AND entry_key = ?`).get(install_id, partition_id, entry_key) as { under_way: number; plugin_id: string; subject_plugin: string; subject_kind: string; subject_id: string; quiet_ms: number; most_ms: number } | undefined;
  }
  /** Puts a watching entry where the changes that are still to be handed over have it, or takes it off when there are none. */
  private placeWatch(entry: DueEntryOwner & { readonly entry_key: string }): void {
    const watch = this.watchOf(entry), key = [entry.install_id, entry.partition_id, entry.entry_key] as const;
    const { first, last } = this.db.prepare("SELECT MIN(at) AS first, MAX(at) AS last FROM due_watch_changes WHERE install_id = ? AND partition_id = ? AND entry_key = ?").get(...key) as { first: string | null; last: string | null };
    this.db.prepare("DELETE FROM due_entries WHERE install_id = ? AND partition_id = ? AND source = 'plugin' AND entry_key = ?").run(...key);
    if (!watch || first === null || last === null) return;
    const due = new Date(Math.min(Date.parse(last) + watch.quiet_ms, Date.parse(first) + watch.most_ms)).toISOString(), until = watch.under_way ? null : this.heldUntil(entry.partition_id);
    this.db.prepare("INSERT INTO due_entries (install_id, plugin_id, partition_id, entry_key, due_at, source, registered_at, held_until) VALUES (?, ?, ?, ?, ?, 'plugin', ?, ?)")
      .run(entry.install_id, entry.plugin_id, entry.partition_id, entry.entry_key, due, this.now().toISOString(), until !== null && due < until ? until : null);
  }
  /** What a watching entry has to hand over now, with the last change of it, so that only those are let go of once its wake succeeded. */
  private changeOf(entry: DueEntryRecord): DueEntryRecord["change"] {
    const key = [entry.install_id, entry.partition_id, entry.entry_key] as const, own = entry.plugin_id;
    const rows = this.db.prepare("SELECT seq, work, gone FROM due_watch_changes WHERE install_id = ? AND partition_id = ? AND entry_key = ? ORDER BY seq").all(...key) as { seq: number; work: string | null; gone: number }[];
    const pieces = this.db.prepare(`SELECT seq, plugin_uuid, work FROM due_watch_change_works WHERE seq IN
      (SELECT seq FROM due_watch_changes WHERE install_id = ? AND partition_id = ? AND entry_key = ?) ORDER BY seq`).all(...key) as { seq: number; plugin_uuid: string; work: string }[];
    const behind = new Map<number, PieceOfWork[]>(), known = new Map<string, PieceOfWork>();
    for (const { seq, plugin_uuid, work } of pieces) {
      const name = JSON.stringify([plugin_uuid, work]), piece = known.get(name) ?? { plugin_uuid, work };
      known.set(name, piece); behind.set(seq, [...behind.get(seq) ?? [], piece]);
    }
    const works = new Set<string>(), led = new Set<string>();
    let others = false;
    for (const { seq, work } of rows) {
      const mine = behind.get(seq)?.filter(piece => piece.plugin_uuid === own) ?? [];
      if (work !== null) {
        works.add(work);
        for (const piece of mine) if (piece.work !== work) led.add(piece.work);
      } else if (mine.length) for (const piece of mine) led.add(piece.work);
      else others = true;
    }
    const last = rows.at(-1);
    return { of: this.watchOf(entry)?.subject_plugin ?? own, works: [...works], led: [...led], others, ...(last?.gone ? { gone: true as const } : {}), upto: last?.seq ?? 0,
      behind: rows.every(row => behind.has(row.seq)) ? [...known.values()] : [] };
  }
  /** A watching entry with all that changed until now. */
  asItStands(entry: DueEntryRecord): DueEntryRecord { return { ...entry, change: this.changeOf(entry)! }; }
  private forget(owner: Pick<DueEntryOwner, "install_id" | "partition_id">, entryKey: string): boolean {
    const key = [owner.install_id, owner.partition_id, entryKey] as const;
    this.db.prepare("DELETE FROM due_watch_changes WHERE install_id = ? AND partition_id = ? AND entry_key = ?").run(...key);
    const watched = Number(this.db.prepare("DELETE FROM due_watches WHERE install_id = ? AND partition_id = ? AND entry_key = ?").run(...key).changes) > 0;
    // An entry that waited for a change has nothing of its own to fall due for.
    if (watched) this.db.prepare("DELETE FROM due_entries WHERE install_id = ? AND partition_id = ? AND source = 'plugin' AND entry_key = ?").run(...key);
    return watched;
  }

  /** A local, positive receipt. Absence of a recent history row never proves a time was not missed. */
  trackUntilMissed(owner: DueEntryOwner, entryKey: string): void {
    checkOwner(owner);
    checkKey(entryKey);
    this.db.prepare("INSERT OR IGNORE INTO due_unmissed (install_id, partition_id, entry_key) VALUES (?, ?, ?)")
      .run(owner.install_id, owner.partition_id, entryKey);
  }

  /** A missed time observed before the next scan must stay missed even if the clock moves back. */
  confirmUnmissed(owner: DueEntryOwner, entryKey: string): boolean {
    checkOwner(owner);
    checkKey(entryKey);
    const key = [owner.install_id, owner.partition_id, entryKey] as const;
    return this.write(() => {
      this.db.prepare(`DELETE FROM due_unmissed WHERE install_id = ? AND partition_id = ? AND entry_key = ? AND ${UNSCANNED_MISS}`)
        .run(...key, missedBefore(this.now()), OVERVIEW_REFRESH_ENTRY_KEY);
      return !!this.db.prepare("SELECT 1 FROM due_unmissed WHERE install_id = ? AND partition_id = ? AND entry_key = ?").get(...key);
    });
  }

  private stopTracking(owner: DueEntryOwner, entryKey: string): void {
    this.db.prepare("DELETE FROM due_unmissed WHERE install_id = ? AND partition_id = ? AND entry_key = ?")
      .run(owner.install_id, owner.partition_id, entryKey);
  }

  cancel(owner: DueEntryOwner, entryKey: string, source: DueEntrySource = "plugin"): boolean {
    checkOwner(owner);
    return this.removeEntry(owner, entryKey, source, true);
  }

  private removeEntry(owner: DueEntryOwner, entryKey: string, source: DueEntrySource, explicit: boolean): boolean {
    return this.write(() => {
      if (source === "plugin") {
        if (explicit) this.stopTracking(owner, entryKey);
        if (this.forget(owner, entryKey)) return true;
      }
      return Number(this.db.prepare("DELETE FROM due_entries WHERE install_id = ? AND partition_id = ? AND source = ? AND entry_key = ?")
        .run(owner.install_id, owner.partition_id, source, entryKey).changes) > 0;
    });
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

  /** Clears an installation's entries, in one partition (it was disabled there) or in all of them (it was uninstalled). */
  clearInstall(installId: string, partitionId?: string): number {
    const sql = partitionId === undefined ? "install_id = ?" : "install_id = ? AND partition_id = ?";
    const parameters = partitionId === undefined ? [installId] : [installId, partitionId];
    return this.write(() => {
      this.db.prepare(`DELETE FROM due_unmissed WHERE ${sql} AND ${UNSCANNED_MISS}`).run(...parameters, missedBefore(this.now()), OVERVIEW_REFRESH_ENTRY_KEY);
      for (const table of ["due_done", "due_watches", "due_watch_changes"]) this.db.prepare(`DELETE FROM ${table} WHERE ${sql}`).run(...parameters);
      return Number(this.db.prepare(`DELETE FROM due_entries WHERE ${sql}`).run(...parameters).changes);
    });
  }

  /** Clears a partition's entries, when it is deleted. */
  clearPartition(partitionId: string): number {
    return this.write(() => {
      for (const table of ["due_done", "due_watches", "due_watch_changes", "due_holds", "due_unmissed"]) this.db.prepare(`DELETE FROM ${table} WHERE partition_id = ?`).run(partitionId);
      return Number(this.db.prepare("DELETE FROM due_entries WHERE partition_id = ?").run(partitionId).changes);
    });
  }

  /** Like its creation receipt this mark belongs to retained local data. Disabling the instance only drops pending wakes. */
  forgetUnmissed(installId: string, partitionId?: string): void {
    if (partitionId === undefined) this.db.prepare("DELETE FROM due_unmissed WHERE install_id = ?").run(installId);
    else this.db.prepare("DELETE FROM due_unmissed WHERE install_id = ? AND partition_id = ?").run(installId, partitionId);
  }

  /** Whether this time of an entry was missed, for an owner that was not there to be told: not when it waits still, or fell into the last hold and was moved on. */
  missedAt(owner: DueEntryOwner, entryKey: string, dueAt: string): boolean {
    const key = [owner.install_id, owner.partition_id, entryKey] as const;
    if (this.db.prepare("SELECT 1 FROM due_done WHERE install_id = ? AND partition_id = ? AND source = 'plugin' AND entry_key = ? AND due_at = ? AND outcome = 'expired'").get(...key, dueAt)) return true;
    const kept = this.kept(owner, entryKey);
    if (kept?.due_at === dueAt) return runIsMissed(readyAt(kept), this.now().getTime());
    return !this.db.prepare("SELECT 1 FROM due_holds WHERE partition_id = ? AND ? BETWEEN since AND until").get(owner.partition_id, dueAt);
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
    const filters = [VISIBLE], values: string[] = [];
    for (const column of ["partition_id", "install_id", "source"] as const) {
      if (query[column] !== undefined) {
        filters.push(`${column} = ?`);
        values.push(query[column]);
      }
    }
    const page = readSqliteKeysetPage(this.db, query, `SELECT * FROM due_entries WHERE ${filters.join(" AND ")}`, values, DUE_ORDER, reader, ["due.entries", query.partition_id, query.install_id, query.source]);
    return { ...page, items: page.items.map(rowOf) };
  }

  expired(query: PageRequest & { readonly partition_id?: string; readonly install_id?: string; readonly source?: DueEntrySource; readonly entry_key?: string } = {}, reader = "scheduler"): Page<DueExpiredRecord> {
    // A quiet Home may have had no writes to prune the previous month's plugin receipts.
    const filters = ["outcome = 'expired'", "(source <> 'plugin' OR due_at >= ?)"];
    const values = [new Date(this.now().getTime() - MISSED_KEPT_MS).toISOString()];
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
        // Nothing survived the hold and it was never shortened. Do not run or expire a skipped occurrence.
        if (row.repeat && row.held_until) { this.advance(row, null); continue; }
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
        this.advance(row, missed ? { due_at: missed } : this.nextHeld(row.partition_id, row.repeat, now.getTime()));
        if (missed !== null && Date.parse(missed) <= now.getTime()) due.push({ ...row, due_at: missed });
      }
      return { due, expired, next_cursor: page.next_cursor };
    });
  }

  /** A previous wake in the same page may have allowed the owner to reschedule or cancel this entry. */
  stillDue(entry: DueEntryRecord): boolean {
    return !!this.db.prepare(`SELECT 1 FROM due_entries WHERE ${VISIBLE} AND install_id = ? AND partition_id = ? AND source = ? AND entry_key = ? AND due_at = ? AND plugin_id = ?`)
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
      // What changed while the wake was under way stays, and gets its own time.
      this.db.prepare("DELETE FROM due_watch_changes WHERE install_id = ? AND partition_id = ? AND entry_key = ? AND seq <= ?").run(entry.install_id, entry.partition_id, entry.entry_key, entry.change.upto);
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
  private advance(row: DueEntryRecord, next: RepeatSlot | null): void {
    const where = "WHERE install_id = ? AND partition_id = ? AND source = ? AND entry_key = ? AND due_at = ?";
    const key = [row.install_id, row.partition_id, row.source, row.entry_key, row.due_at] as const;
    if (next === null) this.db.prepare(`DELETE FROM due_entries ${where}`).run(...key);
    else this.db.prepare(`UPDATE due_entries SET due_at = ?, held_until = ? ${where}`).run(next.due_at, next.held_until ?? null, ...key);
  }

  private note(entry: DueEntryRecord, outcome: "woken" | "expired", at: string): void {
    if (entry.source === "plugin" && outcome === "expired") this.stopTracking(entry, entry.entry_key);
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
