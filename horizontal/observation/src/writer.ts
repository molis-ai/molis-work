import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { homeSqlitePath, homeTransaction, withHomeDatabase, type HomeDatabaseResult } from "@molis-ai/molis-work-storage";
import { OBSERVATION_LIMITS, type ObservationCoverageState } from "@molis-ai/molis-work-contracts/services/observation";
import { observationErrors } from "./errors.js";
import { collectUnreferenced, resolveEvidence } from "./evidence.js";
import type { ObservationKeys } from "./keys.js";
import { OBSERVATION_HOME_TABLES, purgePluginRows, type PluginPurge } from "./lifecycle.js";
import { enforceDiskCap, measureStoredBytes, sweepExpiredRecords } from "./cleanup.js";
import { readStoredSettings } from "./management-state.js";
import type { CoverageKey, ObservationEnvironment, PendingRecord } from "./records.js";

export interface ObservationWriterOptions {
  readonly home: string;
  readonly env: ObservationEnvironment;
  /** The Home's evidence keys; `hasEvidence` tells them whether sealed bodies already exist. */
  readonly keys: (hasEvidence: () => boolean) => ObservationKeys;
  /** How long a record may wait before its batch is written (contract-design §9). */
  readonly flushDelayMs?: number;
  /** A batch is written at once when this many records wait. */
  readonly batchRows?: number;
  /** Records waiting beyond this are dropped and counted as lost: the queue never grows without bound. */
  readonly maxQueued?: number;
  /** Total stored disk rolling cap across `records` and `evidence_blobs` (L5-15; defaults to `OBSERVATION_LIMITS.max_disk_bytes`, 64 MiB). */
  readonly maxDiskBytes?: number;
}

interface Gap { key: CoverageKey; state: ObservationCoverageState; reason: string; started: string; ended: string; count: number }
interface Tally { key: CoverageKey; truncated: number; redacted: number; by_rule: number }
interface Quota { day: string; bytes: number; dirty: boolean }

const COALESCE_MS = 60_000;
/** Gaps of the same kind this close together are one stretch, so a flood of refusals is one row, not thousands. */
const GAP_JOIN_MS = 60_000;
/** Backoff after a failed store open so hot-path callers never hammer a broken filesystem. */
const OPEN_RETRY_BACKOFF_MS = 1_000;
const keyId = (key: CoverageKey) => JSON.stringify([key.owner, key.fact, key.entry, key.project_id]);
const WRITER_KEY: Omit<CoverageKey, "project_id"> = { owner: "observation", fact: "*", entry: "host" };

/**
 * The queue and its write batches (contract-design §6, §8, §9). `enqueue` only appends: it never reads, waits or throws, so no call is slowed
 * or failed by its record. A batch resolves the evidence, folds repeated reads, and updates the coverage register in one transaction; a batch
 * that cannot be written is counted as a `lost` stretch per coverage key, kept in memory until a later write succeeds. The library is the
 * Home's `observation` block, borrowed for each batch and each read (113-4 ②): nothing that waits happens while it is borrowed.
 */
export class ObservationWriter {
  /** Set once this run first reached the block: what it found then (an unclean last run, the pause, the keys) is loaded once per run. */
  private started = false;
  private keys: ObservationKeys | undefined;
  /** The connection of the borrow in progress: the keys ask it whether sealed bodies exist. The pool closes an idle block, so no borrow's connection outlives it. */
  private borrowed: DatabaseSync | undefined;
  private queue: PendingRecord[] = [];
  private gaps: Gap[] = [];
  private readonly folds = new Map<string, { record_id: string; at: number }>();
  private readonly quotas = new Map<string, Quota>();
  private readonly cleared = new Set<string>();
  /** Statements prepared on a connection of the block, kept with that connection: a closed one takes its statements with it. */
  private readonly statements = new WeakMap<DatabaseSync, Map<string, StatementSync>>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private paused: boolean | undefined;
  private openBackoffUntil = 0;
  private lastRetentionSweepDay: string | undefined;
  /** Expired records were left by the last sweep batch: the next flush takes another batch, without waiting for a report. */
  private sweepPending = false;
  /** Conservative upper bound of stored `records` + `evidence_blobs` bytes so normal batches skip full-table scans until near `maxDiskBytes`. */
  private approxStoredBytes: number | undefined;
  private closed = false;

  constructor(private readonly options: ObservationWriterOptions) {}

  /** Whether the person has paused recording (loaded from `writer_state` on first library open). */
  isPaused(): boolean {
    if (this.paused === undefined) this.borrow(() => undefined);
    return this.paused === true;
  }

  /** Synchronize the in-memory pause gate after `observation.settings.set@1` commits. */
  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  /** Drop cached read-coalescing targets after records are removed outside the writer queue. */
  clearFolds(): void {
    this.folds.clear();
    this.approxStoredBytes = undefined;
  }

  /** A sweep outside the queue left expired records: the next flushes take them, one batch each, without waiting for a report. */
  continueRetentionSweep(): void {
    if (this.closed) return;
    this.sweepPending = true;
    this.schedule();
  }

  enqueue(record: PendingRecord): void {
    if (this.closed || this.paused === true) return;
    const project = record.row.project_id;
    if (project && this.cleared.has(project)) {
      if (this.options.env.projectClass(project) === undefined) return;
      this.cleared.delete(project);
    }
    if (this.queue.length >= (this.options.maxQueued ?? 10_000)) { this.gap(record.coverage, "lost", "queue_full", 1); return; }
    this.queue.push(record);
    this.schedule(this.queue.length === (this.options.batchRows ?? 200));
  }

  private schedule(ready = false): void {
    if (this.closed || (this.timer && !ready)) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = undefined; this.flush(); }, ready ? 0 : this.options.flushDelayMs ?? 250);
    this.timer.unref?.();
  }

  /** Statements are prepared once per connection of the block. */
  private run(db: DatabaseSync, sql: string, ...values: (string | number | bigint | null | Uint8Array)[]) {
    let prepared = this.statements.get(db);
    if (!prepared) this.statements.set(db, prepared = new Map());
    let statement = prepared.get(sql);
    if (!statement) prepared.set(sql, statement = db.prepare(sql));
    return statement.run(...values);
  }

  /** A stretch of the register with no records, or records without content: joined with the last stretch of the same kind if close. */
  gap(key: CoverageKey, state: ObservationCoverageState, reason: string, count: number): void {
    const now = this.options.env.now().toISOString();
    const last = [...this.gaps].reverse().find(gap => keyId(gap.key) === keyId(key) && gap.state === state && gap.reason === reason);
    if (last && Date.parse(now) - Date.parse(last.ended) <= GAP_JOIN_MS) { last.ended = now; last.count += count; }
    else this.gaps.push({ key, state, reason, started: now, ended: now, count });
    this.schedule();
  }

  /**
   * Whether `reporter` may have `bytes` more content today (contract-design §4, L5-15). Counted per UTC day in the library, so
   * a restart does not reset it. Past the daily content-byte allowance, the report is turned down and one `lost` stretch is kept for the reporter alone.
   */
  admit(reporter: string, key: CoverageKey, facts: number, bytes: number): boolean {
    const day = this.options.env.now().toISOString().slice(0, 10);
    let quota = this.quotas.get(reporter);
    if (!quota || quota.day !== day) {
      const row = this.borrow(db => db.prepare("SELECT bytes FROM report_quota WHERE reporter = ? AND day = ?").get(reporter, day) as { bytes: number } | undefined)?.value;
      quota = { day, bytes: row?.bytes ?? 0, dirty: false };
      this.quotas.set(reporter, quota);
    }
    if (quota.bytes + bytes > OBSERVATION_LIMITS.content_bytes_per_reporter_day) {
      this.gap(key, "lost", "report_quota", facts);
      return false;
    }
    quota.bytes += bytes; quota.dirty = true;
    return true;
  }

  /** Write what waits. Never throws: a failure becomes a `lost` stretch for each key of the batch. */
  flush(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    const batch = this.queue; this.queue = [];
    const quotas = [...this.quotas].filter(([, quota]) => quota.dirty);
    const hasWork = batch.length > 0 || this.gaps.length > 0 || quotas.length > 0 || this.sweepPending;
    if (!hasWork && this.started) return;
    if (!hasWork && !this.hasDatabase()) return;
    const wrote = this.borrow(db => {
      const effectiveBatch = this.paused === true ? [] : batch;
      const nowDate = this.options.env.now();
      const now = nowDate.toISOString(), today = now.slice(0, 10), gaps = this.gaps.splice(0);
      const needsRetentionSweep = this.sweepPending || this.lastRetentionSweepDay !== today;
      if (effectiveBatch.length === 0 && gaps.length === 0 && quotas.length === 0 && !needsRetentionSweep) return;
      // Gaps raised while the batch is written (a key that cannot be had) are written with it; if the transaction fails, every
      // one of them goes back, not only those already waiting before it.
      let pendingGaps: Gap[] = gaps;
      let clearedFolds = false;
      let nextStoredBytes = this.approxStoredBytes;
      let sweepMore = false;
      const maxDiskBytes = this.options.maxDiskBytes ?? OBSERVATION_LIMITS.max_disk_bytes;
      try {
        homeTransaction(db, () => {
          if (needsRetentionSweep) {
            // One batch per flush, so opening the Home or a day's first write never waits on the whole backlog (M11-05).
            // It runs before this batch is written: it ages out what was kept before, never what this flush brings.
            const swept = sweepExpiredRecords(db, nowDate, { batches: 1 });
            sweepMore = swept?.more ?? false;
            if ((swept?.result.deleted_records ?? 0) > 0) {
              clearedFolds = true;
              nextStoredBytes = undefined;
            }
          }
          const tallies = new Map<string, Tally>();
          let batchBytes = 0;
          for (const record of effectiveBatch) batchBytes += this.write(db, record, now, tallies);
          for (const tally of tallies.values()) this.cover(db, tally, now);
          pendingGaps = [...gaps, ...this.gaps.splice(0)];
          for (const gap of pendingGaps) this.writeGap(db, gap);
          for (const [reporter, quota] of quotas) this.run(db, "INSERT INTO report_quota (reporter, day, bytes) VALUES (?, ?, ?) ON CONFLICT (reporter, day) DO UPDATE SET bytes = excluded.bytes",
            reporter, quota.day, quota.bytes);
          if (effectiveBatch.length > 0) {
            nextStoredBytes = nextStoredBytes === undefined ? measureStoredBytes(db) : nextStoredBytes + batchBytes;
            if (nextStoredBytes > maxDiskBytes) {
              const capped = enforceDiskCap(db, maxDiskBytes, nowDate);
              nextStoredBytes = capped.stored_bytes;
              if ((capped.result?.deleted_records ?? 0) > 0) clearedFolds = true;
            }
          }
          this.run(db, "INSERT INTO writer_state (key, value) VALUES ('last_write_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", now);
        }, OBSERVATION_HOME_TABLES.owner);
        if (needsRetentionSweep && !sweepMore) this.lastRetentionSweepDay = today;
        this.sweepPending = sweepMore;
        this.approxStoredBytes = nextStoredBytes;
        if (clearedFolds) this.folds.clear();
        for (const [, quota] of quotas) quota.dirty = false;
      } catch {
        // What was folded into a record of this batch would point at nothing; the stretches the failed transaction carried wait for the next write.
        this.folds.clear();
        this.approxStoredBytes = undefined;
        this.gaps.unshift(...pendingGaps);
        this.lose(effectiveBatch, "write_failed");
      }
    });
    if (wrote === undefined) this.lose(batch, "store_unavailable");
    else if (this.sweepPending) this.schedule();
  }

  private write(db: DatabaseSync, record: PendingRecord, now: string, tallies: Map<string, Tally>): number {
    const keys = this.keys!;
    const resolved = resolveEvidence(db, keys, record.evidence, now);
    const tally = tallies.get(keyId(record.coverage)) ?? { key: record.coverage, truncated: 0, redacted: 0, by_rule: 0 };
    tally.truncated += resolved.truncated + (record.cut ? 1 : 0); tally.redacted += resolved.redacted; tally.by_rule += resolved.by_rule;
    tallies.set(keyId(record.coverage), tally);
    if (resolved.unavailable) this.gaps.push({ key: record.coverage, state: "unavailable", reason: "evidence_key", started: now, ended: now, count: resolved.unavailable });
    // Missing content has no equality proof: two unknown reads must remain independent metadata records.
    if (record.coalesce_key && !resolved.unavailable && resolved.digests.length === record.evidence.length) {
      const fold = createHash("sha256").update(record.coalesce_key).update(resolved.digests.join(",")).digest("hex");
      const at = Date.parse(record.row.occurred_at), held = this.folds.get(fold);
      if (held && at - held.at <= COALESCE_MS) {
        const updated = this.run(db, "UPDATE records SET coalesced_count = COALESCE(coalesced_count, 1) + 1, coalesced_last_at = ? WHERE record_id = ?", record.row.occurred_at, held.record_id);
        if (Number(updated.changes) > 0) return resolved.stored_blob_bytes;
        this.folds.delete(fold);
      }
      this.folds.set(fold, { record_id: record.row.record_id, at });
      if (this.folds.size > 4096) for (const [key, value] of this.folds) if (at - value.at > COALESCE_MS) this.folds.delete(key);
    }
    const evidenceJson = JSON.stringify(resolved.evidence);
    const row = { ...record.row, evidence: evidenceJson };
    const columns = Object.keys(row);
    const inserted = this.run(db, `INSERT INTO records (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, ...Object.values(row));
    for (const digest of resolved.kept) this.run(db, "INSERT OR IGNORE INTO record_evidence (seq, digest) VALUES (?, ?)", inserted.lastInsertRowid, digest);
    return (
      64
      + Buffer.byteLength(row.record_id, "utf8")
      + Buffer.byteLength(row.fact, "utf8")
      + Buffer.byteLength(row.subjects, "utf8")
      + Buffer.byteLength(row.conditions, "utf8")
      + Buffer.byteLength(row.detail, "utf8")
      + Buffer.byteLength(evidenceJson, "utf8")
      + resolved.stored_blob_bytes
    );
  }

  private cover(db: DatabaseSync, tally: Tally, now: string): void {
    const { key } = tally;
    this.run(db, `INSERT INTO coverage (owner, fact, entry, project_id, state, since, since_version, reason, truncated, redacted, by_rule, updated_at)
      VALUES (?, ?, ?, ?, 'complete', ?, ?, NULL, ?, ?, ?, ?)
      ON CONFLICT (owner, fact, entry, project_id) DO UPDATE SET state = 'complete', reason = NULL, truncated = truncated + excluded.truncated,
        redacted = redacted + excluded.redacted, by_rule = by_rule + excluded.by_rule, updated_at = excluded.updated_at`,
      key.owner, key.fact, key.entry, key.project_id, now, this.options.env.platformVersion, tally.truncated, tally.redacted, tally.by_rule, now);
  }

  private writeGap(db: DatabaseSync, gap: Gap): void {
    const { key } = gap;
    this.run(db, "INSERT INTO coverage_gaps (owner, fact, entry, project_id, state, started_at, ended_at, count, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      key.owner, key.fact, key.entry, key.project_id, gap.state, gap.started, gap.ended, gap.count, gap.reason);
    this.run(db, `INSERT INTO coverage (owner, fact, entry, project_id, state, since, since_version, reason, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (owner, fact, entry, project_id) DO UPDATE SET state = excluded.state, reason = excluded.reason, updated_at = excluded.updated_at`,
      key.owner, key.fact, key.entry, key.project_id, gap.state, gap.started, this.options.env.platformVersion, gap.reason, gap.ended);
  }

  /** Records that could not be written: counted per key and kept as stretches until a write succeeds (OCL-15). */
  private lose(batch: readonly PendingRecord[], reason: string): void {
    for (const record of batch) this.gap(record.coverage, "lost", reason, 1);
  }

  /**
   * Borrows the block for synchronous work. The first time this run reaches it, a run that ended without writing its queue is found: `open`
   * still says so, and the stretch from the last write to now is kept as lost for an unknown reason (contract-design §8). Undefined when the
   * block cannot be opened (and for a while after, so hot-path callers never hammer a broken filesystem); an error of `work` is thrown.
   */
  private borrow<T>(work: (db: DatabaseSync) => HomeDatabaseResult<T>, force = false): { readonly value: T } | undefined {
    const nowMs = Date.now();
    if (!force && nowMs < this.openBackoffUntil) return undefined;
    let reached = false;
    try {
      const value = withHomeDatabase<T>(this.options.home, OBSERVATION_HOME_TABLES, ({ writer: db }) => {
        const outer = this.borrowed;
        this.borrowed = db;
        try {
          if (!this.started) this.start(db);
          reached = true;
          return work(db);
        } finally {
          this.borrowed = outer;
        }
      });
      return { value };
    } catch (error) {
      if (reached) throw error;
      this.openBackoffUntil = nowMs + OPEN_RETRY_BACKOFF_MS;
      return undefined;
    } finally {
      if (reached) this.openBackoffUntil = 0;
    }
  }

  private start(db: DatabaseSync): void {
    const state = (key: string) => (db.prepare("SELECT value FROM writer_state WHERE key = ?").get(key) as { value: string } | undefined)?.value;
    const now = this.options.env.now().toISOString();
    if (state("open") === "1") this.gaps.push({ key: { ...WRITER_KEY, project_id: "" }, state: "lost", reason: "unknown_exit", started: state("last_write_at") ?? now, ended: now, count: 0 });
    db.prepare("INSERT INTO writer_state (key, value) VALUES ('open', '1') ON CONFLICT (key) DO UPDATE SET value = '1'").run();
    // Asked inside a later batch's transaction, so it reads through that borrow's connection and never borrows again.
    this.keys = this.options.keys(() => {
      if (this.borrowed === undefined) throw new Error("observation keys asked outside a borrow of the block");
      return this.borrowed.prepare("SELECT 1 FROM evidence_blobs LIMIT 1").get() !== undefined;
    });
    this.paused = readStoredSettings(db).paused;
    const nowDate = this.options.env.now();
    // The retention sweep is not run while opening: a flush right after takes it in batches, in the background.
    this.sweepPending = true;
    this.schedule();
    try {
      this.approxStoredBytes = enforceDiskCap(db, this.options.maxDiskBytes ?? OBSERVATION_LIMITS.max_disk_bytes, nowDate).stored_bytes;
    } catch { /* disk cap enforcement retries on next flush */ }
    this.started = true;
  }

  hasDatabase(): boolean {
    return this.started || existsSync(homeSqlitePath(this.options.home, OBSERVATION_HOME_TABLES.block));
  }

  /** Borrows the block for reads and the lifecycle hooks; undefined when it cannot be opened. */
  withDatabase<T>(work: (db: DatabaseSync, keys: ObservationKeys) => HomeDatabaseResult<T>): { readonly value: T } | undefined {
    return this.borrow(db => work(db, this.keys!));
  }

  /** An action's borrow: what waits is written first (unless only stored settings are needed), and a block that cannot be opened is its error. */
  withDatabaseForAction<T>(work: (db: DatabaseSync, keys: ObservationKeys) => HomeDatabaseResult<T>, { flushPending = true }: { flushPending?: boolean } = {}): T {
    if (flushPending) this.flush();
    const done = this.withDatabase(work);
    if (!done) throw observationErrors.store_unavailable("工作记录库当前不可用");
    return done.value;
  }

  /**
   * A project was deleted (contract-design §6, `ProjectDeletedOwner`): drop what waits for it, delete what is kept, and turn its writes away
   * until the catalog has a project of this id again. Idempotent; throws when the block cannot be written, so deletion retries it.
   */
  clearProject(projectId: string): void {
    this.cleared.add(projectId);
    this.queue = this.queue.filter(record => record.row.project_id !== projectId);
    this.gaps = this.gaps.filter(gap => gap.key.project_id !== projectId);
    for (const [fold] of this.folds) this.folds.delete(fold);
    this.approxStoredBytes = undefined;
    this.flush();
    const forgetting = OBSERVATION_HOME_TABLES.forgetProject!;
    if (!this.borrow(db => homeTransaction(db, () => forgetting.forget(db, projectId), OBSERVATION_HOME_TABLES.owner), true)) throw new Error("observation store unavailable");
  }

  /** The person cleared a plugin's data (contract-design §6): its own records go, and the content of the calls it answered or made. */
  purgePlugin(purge: PluginPurge): void {
    // What waits is written first, so the clean-up below sees it: its calls keep their rows, their content goes like the rest.
    this.folds.clear();
    this.approxStoredBytes = undefined;
    this.flush();
    const now = this.options.env.now().toISOString();
    const done = this.borrow(db => homeTransaction(db, () => {
      purgePluginRows(db, purge, now);
      collectUnreferenced(db);
    }, OBSERVATION_HOME_TABLES.owner), true);
    if (!done) throw new Error("observation store unavailable");
  }

  /** Write what waits and mark the run as ended cleanly. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.flush();
    // A failed last batch leaves a gap. If even the gap cannot be written, keep the unclean-exit marker.
    if (this.gaps.length) this.flush();
    if (!this.started || this.gaps.length) return;
    try { this.borrow(db => { db.prepare("UPDATE writer_state SET value = '0' WHERE key = 'open'").run(); }, true); } catch { /* a closing Home: the next start reports the stretch */ }
  }
}
