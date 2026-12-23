import {
  SQLITE_BUSY_TIMEOUT_MS, homeSqlitePath, openHomeBlockDatabase, openHomeSqliteFile, readDatabaseSpace, readSnapshotFile, readStorageSpace,
  snapshotFileStat, sqlPlaceholders, homeTransaction, type HomeTables, type SqliteBaseline, type StorageOwner, type HomeDatabaseResult,
} from "@molis-ai/molis-work-storage";
import {
  isMemoryActor, memoryPreferenceMarkerPrefix,
  type MemoryCandidateRecord, type MemoryChangeRecord, type MemoryForgettingFacts,
  type MemoryLedgerPort, type MemoryPrefs, type MemoryRevision, type MemoryScope, type MemoryUseRecord,
} from "@molis-ai/molis-work-contracts/services/memory";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { inspectMemoryForgetting, openMemoryForgetting } from "./memory-forgetting.js";
import { memoryErrors, sameFileStat, withoutContent } from "../support.js";

/**
 * The Host's memory ledger (specs/archive/memory-system §5.1): what the platform knows around Prologue memory entries —
 * the log (every change, who made each version, where memories were used, what was done in the interface), notes on candidates, switches,
 * owners, pairs and per-person markers. Stored in the unified `home` block (`<Home>/home/home.db`, SLIM-05).
 */
export const MEMORY_LEDGER_STORE = "home";

const MEMORY_LEDGER_SCHEMA = `
CREATE TABLE IF NOT EXISTS memory_log (
  entry TEXT NOT NULL CHECK (entry IN ('change', 'version', 'use', 'signal')), id TEXT NOT NULL,
  actor_id TEXT, memory_id TEXT, version INTEGER, receipt_id TEXT, work_id TEXT, state TEXT, signal TEXT, occurrence TEXT,
  at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (entry, id)
);
CREATE INDEX IF NOT EXISTS memory_log_memory ON memory_log(entry, memory_id, at);
CREATE INDEX IF NOT EXISTS memory_log_changes ON memory_log(actor_id, at) WHERE entry = 'change';
CREATE INDEX IF NOT EXISTS memory_log_change_work ON memory_log(actor_id, work_id, at) WHERE entry = 'change';
CREATE INDEX IF NOT EXISTS memory_log_change_scope ON memory_log(actor_id, json_extract(body, '$.scope'), json_extract(body, '$.owner'), at) WHERE entry = 'change';
CREATE INDEX IF NOT EXISTS memory_log_merged ON memory_log(json_extract(body, '$.merged.memory_id')) WHERE entry = 'change';
CREATE INDEX IF NOT EXISTS memory_log_use_receipt ON memory_log(receipt_id) WHERE entry = 'use';
CREATE INDEX IF NOT EXISTS memory_log_use_work ON memory_log(work_id) WHERE entry = 'use';
CREATE INDEX IF NOT EXISTS memory_log_signal ON memory_log(actor_id, signal) WHERE entry = 'signal';
CREATE TABLE IF NOT EXISTS memory_candidates (
  candidate_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_candidates_actor ON memory_candidates(actor_id);
CREATE TABLE IF NOT EXISTS memory_prefs (
  actor_id TEXT NOT NULL, key TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (actor_id, key)
);
CREATE TABLE IF NOT EXISTS memory_owners (
  scope TEXT NOT NULL, owner TEXT NOT NULL, project_id TEXT, title TEXT NOT NULL, subject TEXT, PRIMARY KEY (scope, owner)
);
CREATE TABLE IF NOT EXISTS memory_pairs (
  pair_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_markers (
  actor_id TEXT NOT NULL, key TEXT NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (actor_id, key)
);
`;

/** The memory ledger's one current schema (repository-anti-corruption §4.1). */
export const MEMORY_LEDGER_BASELINE: SqliteBaseline = { version: 1, schema: MEMORY_LEDGER_SCHEMA };

export const MEMORY_LEDGER_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "horizontal/memory",
  schema: MEMORY_LEDGER_SCHEMA,
  forgetProject: {
    id: "memory",
    label: { key: "workbench.project-deletion.memory" },
    forget: (db, projectId) => { db.prepare("DELETE FROM memory_owners WHERE project_id = ?").run(projectId); },
  },
};

/** A row's identity inside its own kind of entry: a memory's version, and one memory in one receipt. */
const versionId = (memoryId: string, version: number) => JSON.stringify([memoryId, version]);
const useId = (use: Pick<MemoryUseRecord, "memory_id" | "receipt_id">) => JSON.stringify([use.memory_id, use.receipt_id]);
const parse = <T>(row: Record<string, unknown> | undefined): T | null => row ? JSON.parse(String(row.body)) as T : null;
const inspectionErrors = defineErrorCodes("storage.memory", { invalid: "invalid", changed: "conflict" });
const REVISION_CHANGES: ReadonlySet<string> = new Set(["created", "edited", "replaced", "restored", "merged"]);
const FORGOTTEN_MARKER_PREFIX = "memory-forgotten:";

function parseRevisionBody(body: string): MemoryRevision {
  const raw = JSON.parse(body) as Record<string, unknown>;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)
    || Object.keys(raw).some(key => key !== "version" && key !== "change" && key !== "by" && key !== "at")
    || typeof raw.version !== "number" || !Number.isSafeInteger(raw.version) || raw.version < 1
    || typeof raw.change !== "string" || !REVISION_CHANGES.has(raw.change)
    || !isMemoryActor(raw.by)
    || typeof raw.at !== "string" || !raw.at) {
    throw inspectionErrors.invalid("Memory ledger schema is incomplete", { key: "common.error.invalid" });
  }
  return { version: raw.version, change: raw.change as MemoryRevision["change"], by: raw.by, at: raw.at };
}

function inspectionTemporaryParent(source: string): string {
  const parent = realpathSync(tmpdir()), distance = relative(realpathSync(source), parent);
  if (!lstatSync(parent).isDirectory() || !distance || distance !== ".." && !distance.startsWith(".." + sep) && !isAbsolute(distance))
    throw inspectionErrors.invalid("Memory inspection staging directory is inside the source", { key: "common.error.invalid" });
  return parent;
}

/** Internal owner inspection: even WAL read marks belong only to a private disposable copy. */
export function inspectMemoryLedgerSnapshot<T>(homeDirectory: string, read: (db: DatabaseSync) => T): T | undefined {
  const file = homeSqlitePath(homeDirectory, MEMORY_LEDGER_STORE);
  if (!lstatSync(file, { throwIfNoEntry: false })) return undefined;
  const paths = [file, file + "-wal", file + "-shm", file + "-journal"];
  const before = paths.map(path => lstatSync(path, { throwIfNoEntry: false }));
  const stage = mkdtempSync(join(inspectionTemporaryParent(homeDirectory), "molis-memory-inspection-"));
  let db: DatabaseSync | undefined;
  try {
    for (let at = 0; at < paths.length; at++) {
      if (!before[at]) continue;
      const source = paths[at]!;
      snapshotFileStat(source);
      // Shared-memory read marks are rebuilt only in the private copy; source SHM is never opened.
      if (at !== 2) writeFileSync(join(stage, "memory.db" + source.slice(file.length)), readSnapshotFile(source, before[at]!.size), { mode: 0o600 });
    }
    const unchanged = () => paths.every((path, at) => {
      const current = lstatSync(path, { throwIfNoEntry: false }), original = before[at];
      return original ? !!current && sameFileStat(current, original) : !current;
    });
    if (!unchanged()) throw inspectionErrors.changed("Memory ledger changed during inspection", { key: "common.error.conflict" });
    db = openHomeSqliteFile(join(stage, "memory.db"), { readOnly: true });
    const databaseSpace = readDatabaseSpace(db), homeSpace = readStorageSpace(homeDirectory);
    if (homeSpace && !isDeepStrictEqual(databaseSpace, homeSpace)) throw inspectionErrors.invalid("Memory ledger space differs from the Home", { key: "common.error.invalid" });
    if (db.prepare("PRAGMA integrity_check").all().some(row => Object.values(row).some(value => value !== "ok"))
      || db.prepare("PRAGMA foreign_key_check").all().length) throw inspectionErrors.invalid("Memory ledger integrity check failed", { key: "common.error.invalid" });
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_prefs'").get()) return undefined;
    const result = read(db);
    if (!unchanged()) throw inspectionErrors.changed("Memory ledger changed during inspection", { key: "common.error.conflict" });
    return result;
  } finally { try { db?.close(); } finally { rmSync(stage, { recursive: true, force: true }); } }
}

/** Whether this Home already has a memory ledger (`memory_prefs` table present in `home/home.db`) without mutating any file. */
export function hasMemoryLedger(homeDirectory: string): boolean {
  try { return inspectMemoryLedgerSnapshot(homeDirectory, () => true) === true; }
  catch { return lstatSync(homeSqlitePath(homeDirectory, MEMORY_LEDGER_STORE), { throwIfNoEntry: false }) !== undefined; }
}

/* ---- Retention & forgetting fences ---- */

interface OperationMarkerBody {
  memory_id?: string; drop?: { memory_id?: string }; result?: { memory_id?: string };
  scope?: string; owner?: string; merge?: unknown; trigger_evidence?: unknown;
}

function closeMatchingMarkers(db: DatabaseSync, matches: (mark: OperationMarkerBody) => boolean): void {
  const update = db.prepare("UPDATE memory_markers SET body=? WHERE actor_id=? AND key=?");
  for (const row of db.prepare("SELECT actor_id, key, body FROM memory_markers WHERE key LIKE 'memory-operation:%'").all()) {
    const mark = JSON.parse(String(row.body)) as OperationMarkerBody;
    if (!matches(mark)) continue;
    const { merge: _merge, trigger_evidence: _evidence, ...rest } = mark;
    update.run(JSON.stringify({ ...rest, phase: "closed" }), String(row.actor_id), String(row.key));
  }
}

/** Purge ledger copies and fence late receipts in the ledger's existing transaction. */
function createMemoryLedgerRetention(db: DatabaseSync, transaction: MemoryLedgerPort["transaction"], accepted: () => MemoryForgettingFacts) {
  const mode = (memoryId: string, facts?: MemoryForgettingFacts) => {
    const decisions = (facts ?? accepted()).decisions.filter(one => one.memories.some(item => item.memory_id === memoryId));
    return decisions.some(one => one.selection_mode === "related") ? "related" : decisions[0]?.selection_mode;
  };
  // A purged SDK identity is never reused. This existing marker carries no body and survives scope cleanup.
  const forgottenKey = (memoryId: string) => FORGOTTEN_MARKER_PREFIX + memoryId;
  let forgottenMarker: ReturnType<typeof db.prepare> | undefined;
  const isForgotten = (memoryId: string, facts?: MemoryForgettingFacts) => mode(memoryId, facts) !== undefined
    || !!(forgottenMarker ??= db.prepare("SELECT 1 FROM memory_markers WHERE actor_id='' AND key=?")).get(forgottenKey(memoryId));
  const assertNotForgotten = (memoryId: string) => {
    if (isForgotten(memoryId)) throw memoryErrors.conflict("Cannot restore a deleted memory or its usage", { key: "workbench.memory.error.forgotten" });
  };
  const dropScopedRows = (table: "memory_log" | "memory_candidates" | "memory_pairs", key: string, gone: ReadonlySet<string>) => {
    const rows = table === "memory_log" ? "memory_log WHERE entry='change'" : table;
    for (const row of db.prepare(`SELECT ${key} AS id, body FROM ${rows}`).all()) {
      const record = JSON.parse(String(row.body)) as { scope?: string; owner?: string };
      if (gone.has(JSON.stringify([record.scope, record.owner])))
        db.prepare(`DELETE FROM ${rows}${table === "memory_log" ? " AND" : " WHERE"} ${key}=?`).run(String(row.id));
    }
  };
  return {
    assertNotForgotten,
    isForgotten,
    forgottenIds: (memoryIds: readonly string[], facts: MemoryForgettingFacts): Set<string> => {
      const requested = new Set(memoryIds), forgotten = new Set<string>();
      for (const decision of facts.decisions) for (const memory of decision.memories)
        if (requested.has(memory.memory_id)) forgotten.add(memory.memory_id);
      const identities = [...requested];
      // Stay below SQLite's binding limit; every identity participates, including accepted ones.
      for (let offset = 0; offset < identities.length; offset += 128) {
        const batch = identities.slice(offset, offset + 128);
        for (const row of db.prepare(`SELECT key FROM memory_markers WHERE actor_id='' AND key IN (${sqlPlaceholders(batch.length)})`)
          .all(...batch.map(forgottenKey))) forgotten.add(String(row.key).slice(FORGOTTEN_MARKER_PREFIX.length));
      }
      return forgotten;
    },
    assertCandidateWritable: (record: MemoryCandidateRecord) => {
      const row = db.prepare("SELECT body FROM memory_candidates WHERE candidate_id=?").get(record.candidate_id);
      const previous = row ? JSON.parse(String(row.body)) as MemoryCandidateRecord : undefined;
      if (accepted().decisions.some(one => [previous, record].some(candidate => candidate && one.scope === candidate.scope && one.owner === candidate.owner
        && one.candidates.some(item => item.candidate_id === candidate.candidate_id))))
        throw memoryErrors.conflict("Cannot restore a forgotten suggestion", { key: "workbench.memory.error.suggestion-missing" });
      // Only an unselected candidate's already-settled exact history may remain unchanged.
      // Related forgetting and a first late acceptance keep their original closed write gate.
      for (const memoryId of [previous?.memory_id, record.memory_id]) {
        if (!memoryId || !isForgotten(memoryId)) continue;
        if (mode(memoryId) !== "exact-identities" || !isDeepStrictEqual(previous, record)) assertNotForgotten(memoryId);
      }
    },
    forget: ((memoryId, selection_mode, options) => transaction(() => {
      db.prepare("INSERT OR IGNORE INTO memory_markers(actor_id,key,at,body) VALUES ('',?,?,?)")
        .run(forgottenKey(memoryId), new Date().toISOString(), JSON.stringify({ memory_id: memoryId, state: "forgotten" }));
      db.prepare("DELETE FROM memory_log WHERE entry IN ('version', 'use') AND memory_id=?").run(memoryId);
      // Recent changes stay (what happened, when), with nothing left to read back or take back.
      const saveBody = db.prepare("UPDATE memory_log SET body=? WHERE entry='change' AND id=?");
      for (const row of db.prepare("SELECT id, body FROM memory_log WHERE entry='change' AND memory_id=?").all(memoryId))
        saveBody.run(JSON.stringify({ ...withoutContent(JSON.parse(String(row.body)) as MemoryChangeRecord), ...(options?.moved_to ? { moved_to: options.moved_to } : {}) }), String(row.id));
      // The memory it had been merged into stays, but that merge can no longer be undone.
      for (const row of db.prepare("SELECT id, body FROM memory_log WHERE entry='change' AND json_extract(body, '$.merged.memory_id')=?").all(memoryId))
        saveBody.run(JSON.stringify({ ...JSON.parse(String(row.body)) as MemoryChangeRecord, undoable: false, undo: null }), String(row.id));
      // A pair that named it shows no copy of it any more.
      for (const row of db.prepare("SELECT pair_id, body FROM memory_pairs").all()) {
        const pair = JSON.parse(String(row.body)) as { a: { memory_id: string }; b: { memory_id: string } };
        if (pair.a.memory_id === memoryId || pair.b.memory_id === memoryId) db.prepare("DELETE FROM memory_pairs WHERE pair_id=?").run(String(row.pair_id));
      }
      // Candidates that became this memory keep no copy of it either.
      for (const row of db.prepare("SELECT candidate_id, body FROM memory_candidates").all()) {
        const candidate = JSON.parse(String(row.body)) as MemoryCandidateRecord;
        if ((selection_mode === "related" || mode(memoryId) === "related") && candidate.memory_id === memoryId)
          db.prepare("UPDATE memory_candidates SET body=? WHERE candidate_id=?").run(JSON.stringify({ ...candidate, text: "", why: "", memory_id: null }), String(row.candidate_id));
      }
      // A late ledger receipt cannot put back forgotten history. Operation markers contain identity only.
      closeMatchingMarkers(db, mark => mark.memory_id === memoryId || mark.drop?.memory_id === memoryId || mark.result?.memory_id === memoryId);
    })) as MemoryLedgerPort["forget"],
    forgetScopes: (input => transaction(() => {
      const gone = new Set(input.scopes.map(item => JSON.stringify([item.scope, item.owner])));
      dropScopedRows("memory_log", "id", gone);
      dropScopedRows("memory_candidates", "candidate_id", gone);
      dropScopedRows("memory_pairs", "pair_id", gone);
      for (const item of input.scopes) db.prepare("DELETE FROM memory_owners WHERE scope=? AND owner=?").run(item.scope, item.owner);
      db.prepare("DELETE FROM memory_owners WHERE project_id=?").run(input.project_id);
      for (const key of input.prefs_keys) {
        db.prepare("DELETE FROM memory_prefs WHERE key=?").run(key);
        const prefix = memoryPreferenceMarkerPrefix(key);
        db.prepare("DELETE FROM memory_markers WHERE substr(key,1,length(?))=?").run(prefix, prefix);
      }
      for (const key of input.marker_keys) if (!key.startsWith(FORGOTTEN_MARKER_PREFIX)) db.prepare("DELETE FROM memory_markers WHERE key=?").run(key);
      closeMatchingMarkers(db, mark => gone.has(JSON.stringify([mark.scope, mark.owner])));
      for (const prefix of input.signal_prefixes) db.prepare("DELETE FROM memory_log WHERE entry='signal' AND substr(signal, 1, ?)=?").run(prefix.length, prefix);
    })) as MemoryLedgerPort["forgetScopes"],
  };
}

export function openMemoryLedger(options: { homeDirectory: string; storageOwner?: StorageOwner }): MemoryLedgerPort {
  const db = openHomeBlockDatabase(options.homeDirectory, MEMORY_LEDGER_HOME_TABLES);
  let depth = 0, closed = false;
  // Only receipt batches in the current transaction; cleared on either commit or rollback.
  let receiptFacts: MemoryForgettingFacts[] = [];
  let receiptFailure: { error: unknown } | undefined;
  let receiptPhase = 0;
  const assertReceiptFacts = (before: MemoryForgettingFacts, current: MemoryForgettingFacts) => {
    if (!isDeepStrictEqual(before, current)) throw memoryErrors.conflict("Forgetting facts changed before receipt commit", { key: "common.error.conflict" });
  };
  let forgetting: ReturnType<typeof openMemoryForgetting> | undefined;
  try {
    db.exec(`PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS}; PRAGMA journal_mode=WAL;`);
    forgetting = options.storageOwner ? openMemoryForgetting({ homeDirectory: options.homeDirectory, storageOwner: options.storageOwner,
      assertCurrent: () => { if (closed) throw new Error("Memory ledger is closed"); } }) : undefined;
  } catch (error) { db.close(); throw error; }
  const retention = createMemoryLedgerRetention(db, work => ledger.transaction(work), () => ledger.forgetting.read());
  const visibleChange = (record: MemoryChangeRecord, facts?: MemoryForgettingFacts): MemoryChangeRecord =>
    record.memory_id && retention.isForgotten(record.memory_id, facts) ? withoutContent(record) : record;
  const proposalWrites = new Map<string, Promise<void>>();
  const ledger: MemoryLedgerPort = {
    async withProposalIntake(scope, owner, submit) {
      // Authority-bound services share this Home's ledger. Never hold a SQLite transaction across an SDK call.
      const key = `${scope}:${owner}`;
      const previous = proposalWrites.get(key) ?? Promise.resolve();
      const result = previous.then(submit);
      const done = result.then(() => undefined, () => undefined);
      proposalWrites.set(key, done);
      try { return await result; }
      finally { if (proposalWrites.get(key) === done) proposalWrites.delete(key); }
    },
    forgetting: {
      read: () => { if (closed) throw new Error("Memory ledger is closed"); return forgetting?.read() ?? inspectMemoryForgetting(options.homeDirectory); },
      accept: selection => {
        if (!forgetting) throw memoryErrors.unavailable("Accepting a forgetting decision requires the storage owner", { key: "common.error.unavailable" });
        return forgetting.accept(selection);
      },
    },
    forget: retention.forget,
    forgetScopes: retention.forgetScopes,
    revisions: memoryId => retention.isForgotten(memoryId) ? []
      : db.prepare("SELECT body FROM memory_log WHERE entry='version' AND memory_id=? ORDER BY version").all(memoryId).map(row => parseRevisionBody(String(row.body))),
    pruneRevisions: (memoryId, throughVersion) => {
      if (Number.isSafeInteger(throughVersion) && throughVersion > 0) db.prepare("DELETE FROM memory_log WHERE entry='version' AND memory_id=? AND version<=?").run(memoryId, throughVersion);
    },
    addRevision: (memoryId, revision) => ledger.transaction(() => {
      retention.assertNotForgotten(memoryId);
      // Historical text and snapshots stay in Prologue's single encrypted record; the ledger keeps only change attribution.
      const stored: MemoryRevision = { version: revision.version, change: revision.change, by: revision.by, at: revision.at };
      // The first attribution of a version stands: a retry never rewrites who made it.
      db.prepare("INSERT OR IGNORE INTO memory_log(entry,id,memory_id,version,at,body) VALUES ('version',?,?,?,?,?)")
        .run(versionId(memoryId, stored.version), memoryId, stored.version, stored.at, JSON.stringify(stored));
    }),
    candidates: actorId => db.prepare("SELECT body FROM memory_candidates WHERE actor_id=? ORDER BY rowid").all(actorId)
      .map(row => JSON.parse(String(row.body)) as MemoryCandidateRecord),
    saveCandidate: record => ledger.transaction(() => {
      retention.assertCandidateWritable(record);
      db.prepare("INSERT INTO memory_candidates(candidate_id,actor_id,state,body) VALUES (?,?,?,?) ON CONFLICT(candidate_id) DO UPDATE SET state=excluded.state, body=excluded.body")
        .run(record.candidate_id, record.actor_id, record.state, JSON.stringify(record));
    }),
    dropCandidate: candidateId => { db.prepare("DELETE FROM memory_candidates WHERE candidate_id=?").run(candidateId); },
    changes(actorId, limit, filter) {
      if (limit === 0 || filter?.scopes.length === 0) return [];
      const where = ["entry='change'", "actor_id=?"], values = [actorId];
      if (filter?.work_id !== undefined) { where.push("work_id=?"); values.push(filter.work_id); }
      if (filter) {
        // A single bound array keeps each authorized scope and owner paired, regardless of the number of characters.
        where.push(`(json_extract(body, '$.scope'), json_extract(body, '$.owner')) IN
          (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?))`);
        values.push(JSON.stringify(filter.scopes.map(({ scope, owner }) => [scope, owner])));
      }
      const select = db.prepare(`SELECT body FROM memory_log WHERE ${where.join(" AND ")} ORDER BY at DESC, rowid DESC`);
      // Stop the cursor after the requested number of visible records. Forgetting uses -1 for all records.
      const result: MemoryChangeRecord[] = [];
      let facts: MemoryForgettingFacts | undefined;
      for (const row of select.iterate(...values)) {
        const change = JSON.parse(String(row.body)) as MemoryChangeRecord;
        if (filter?.include && !filter.include(change)) continue;
        result.push(visibleChange(change, change.memory_id ? (facts ??= ledger.forgetting.read()) : undefined));
        if (result.length === limit) break;
      }
      return result;
    },
    changesOf: memoryId => {
      const rows = db.prepare("SELECT body FROM memory_log WHERE entry='change' AND memory_id=? ORDER BY at DESC, rowid DESC").all(memoryId);
      let facts: MemoryForgettingFacts | undefined;
      return rows.map(row => {
        const record = JSON.parse(String(row.body)) as MemoryChangeRecord;
        return visibleChange(record, record.memory_id ? (facts ??= ledger.forgetting.read()) : undefined);
      });
    },
    change: changeId => {
      const record = parse<MemoryChangeRecord>(db.prepare("SELECT body FROM memory_log WHERE entry='change' AND id=?").get(changeId));
      return record ? visibleChange(record) : null;
    },
    saveChange: record => ledger.transaction(() => {
      const { text, trigger_evidence, content = text ? {} : undefined, ...facts } = record;
      if (record.memory_id && (content || record.reason || trigger_evidence?.length || record.undoable || record.undo)) retention.assertNotForgotten(record.memory_id);
      // The words stay in Prologue's encrypted record; the log keeps only where to read them back from.
      const stored: MemoryChangeRecord = { ...facts, text: "", reason: content?.reason ? null : record.reason,
        ...(trigger_evidence !== undefined && !content?.evidence ? { trigger_evidence } : {}), ...(content ? { content } : {}) };
      db.prepare("INSERT INTO memory_log(entry,id,actor_id,memory_id,work_id,at,body) VALUES ('change',?,?,?,?,?,?) ON CONFLICT(entry,id) DO UPDATE SET memory_id=excluded.memory_id, body=excluded.body")
        .run(record.change_id, record.actor_id, record.memory_id, record.work?.work_id ?? null, record.at, JSON.stringify(stored));
    }),
    prefs: (actorId, key) => parse<Partial<MemoryPrefs>>(db.prepare("SELECT body FROM memory_prefs WHERE actor_id=? AND key=?").get(actorId, key)),
    savePrefs: (actorId, key, prefs) => {
      db.prepare("INSERT INTO memory_prefs(actor_id,key,body) VALUES (?,?,?) ON CONFLICT(actor_id,key) DO UPDATE SET body=excluded.body").run(actorId, key, JSON.stringify(prefs));
    },
    deleteProjectPrefs: (actorId, projectId) => {
      db.prepare("DELETE FROM memory_prefs WHERE actor_id=? AND key=?").run(actorId, "project:" + projectId);
    },
    countSignal: input => ledger.transaction(() => {
      const inserted = db.prepare("INSERT OR IGNORE INTO memory_log(entry,id,actor_id,signal,occurrence,at,body) VALUES ('signal',?,?,?,?,?,'{}')")
        .run(input.event_id, input.actor_id, input.key, input.occurrence, input.at);
      const counts = db.prepare("SELECT COUNT(*) AS count, COUNT(DISTINCT occurrence) AS distinct_count FROM memory_log WHERE entry='signal' AND actor_id=? AND signal=?").get(input.actor_id, input.key)!;
      return { state: Number(inserted.changes) > 0 ? "counted" as const : "duplicate" as const, count: Number(counts.count), distinct: Number(counts.distinct_count) };
    }),
    recordUses: uses => {
      const nested = depth > 0;
      return ledger.transaction(() => {
        try {
          const phase = ++receiptPhase;
          const facts = ledger.forgetting.read();
          receiptFacts.push(facts);
          // Freeze getter-backed inputs before querying identity sets. All caches die with this synchronous batch.
          const inputs = uses.map(use => ({ ...use })), memoryIds = inputs.map(use => use.memory_id);
          const forgotten = retention.forgottenIds(memoryIds, facts);
          const identities = [...new Map(inputs.filter(use => !forgotten.has(use.memory_id)).map(use => [useId(use), use])).values()];
          const previous = new Map<string, MemoryUseRecord>();
          // Seven write bindings per row remain below SQLite's binding limit; reads use the same bounded sets.
          const batchSize = 128;
          for (let offset = 0; offset < identities.length; offset += batchSize) {
            const batch = identities.slice(offset, offset + batchSize);
            for (const row of db.prepare(`SELECT id, body FROM memory_log WHERE entry='use' AND id IN (${sqlPlaceholders(batch.length)})`)
              .all(...batch.map(useId))) previous.set(String(row.id), JSON.parse(String(row.body)) as MemoryUseRecord);
          }
          const pending = new Map<string, { record: MemoryUseRecord; body: string; workId: string | null }>();
          for (const use of inputs) {
            // A late multi-reference receipt must not resurrect a forgotten entry or hide the other entries' facts.
            if (forgotten.has(use.memory_id)) continue;
            const identity = useId(use), before = previous.get(identity);
            if (before?.source === "run-context") {
              if (use.source !== "run-context" || !isDeepStrictEqual([before.run, before.memory_version, before.at, before.consumer, before.work_id],
                [use.run, use.memory_version, use.at, use.consumer, use.work_id]))
                throw memoryErrors.conflict("Memory receipt execution or version mismatch", { key: "common.error.conflict" });
              const rank = (state: MemoryUseRecord["state"]) => state === "response-observed" ? 3 : state === "dispatched-or-unknown" ? 2 : 1;
              if (rank(before.state) >= rank(use.state)) continue;
            }
            const body = JSON.stringify(use);
            // The next duplicate observes the same JSON record a per-row SQL read used to return.
            previous.set(identity, JSON.parse(body) as MemoryUseRecord);
            const staged = pending.get(identity);
            pending.set(identity, { record: use, body, workId: staged ? staged.workId : use.work_id });
          }
          const writes = [...pending.values()];
          for (let offset = 0; offset < writes.length; offset += batchSize) {
            const batch = writes.slice(offset, offset + batchSize);
            db.prepare(`INSERT INTO memory_log(entry,id,memory_id,receipt_id,at,work_id,state,body) VALUES ${batch.map(() => "('use',?,?,?,?,?,?,?)").join(",")}
              ON CONFLICT(entry,id) DO UPDATE SET at=excluded.at, state=excluded.state, body=excluded.body`)
              .run(...batch.flatMap(({ record, body, workId }) => [useId(record), record.memory_id, record.receipt_id, record.at, workId, record.state, body]));
          }
          // Serialization or SQL hooks can reenter forgetting after the initial set query.
          if ([...retention.forgottenIds(memoryIds, facts)].some(memoryId => !forgotten.has(memoryId)))
            throw memoryErrors.conflict("Forgetting marker changed before receipt commit", { key: "common.error.conflict" });
          // An outer caller may do more work after this phase; also recheck immediately before its COMMIT.
          if (nested) assertReceiptFacts(facts, ledger.forgetting.read());
          // A reentrant receipt writer invalidates prefetched rows, even if it touched no forgetting markers.
          if (phase !== receiptPhase)
            throw memoryErrors.conflict("Reentrant write during memory receipt batch", { key: "common.error.conflict" });
        } catch (error) {
          receiptFailure ??= { error };
          throw error;
        }
      });
    },
    lastUse: memoryId => retention.isForgotten(memoryId) ? null : parse<MemoryUseRecord>(db.prepare("SELECT body FROM memory_log WHERE entry='use' AND memory_id=? AND state='response-observed' ORDER BY at DESC, rowid DESC LIMIT 1").get(memoryId)),
    uses: filter => {
      const where = ["entry='use'"], values: string[] = [];
      if (filter.receipt_id) { where.push("receipt_id=?"); values.push(filter.receipt_id); }
      if (filter.work_id) { where.push("work_id=?"); values.push(filter.work_id); }
      if (filter.memory_id) { where.push("memory_id=?"); values.push(filter.memory_id); }
      return db.prepare(`SELECT body FROM memory_log WHERE ${where.join(" AND ")} ORDER BY at DESC, rowid DESC LIMIT ?`)
        .all(...values, filter.limit ?? -1).map(row => JSON.parse(String(row.body)) as MemoryUseRecord).filter(one => !retention.isForgotten(one.memory_id));
    },
    owners: projectId => db.prepare("SELECT scope, owner, title, subject FROM memory_owners WHERE project_id=? ORDER BY rowid").all(projectId)
      .map(row => ({ scope: String(row.scope) as never, owner: String(row.owner), title: String(row.title), subject: row.subject === null || row.subject === undefined ? null : String(row.subject) })),
    noteOwner: input => {
      db.prepare("INSERT INTO memory_owners(scope,owner,project_id,title,subject) VALUES (?,?,?,?,?) ON CONFLICT(scope,owner) DO UPDATE SET project_id=excluded.project_id, title=excluded.title, subject=COALESCE(excluded.subject, memory_owners.subject)")
        .run(input.scope, input.owner, input.project_id, input.title, input.subject ?? null);
    },
    candidateOwners: projectId => {
      const found = new Map<string, { scope: MemoryScope; owner: string }>();
      for (const row of db.prepare("SELECT body FROM memory_candidates").all()) {
        const note = JSON.parse(String(row.body)) as MemoryCandidateRecord;
        if (note.project_id === projectId) found.set(JSON.stringify([note.scope, note.owner]), { scope: note.scope, owner: note.owner });
      }
      return [...found.values()];
    },
    pairs: actorId => db.prepare("SELECT body FROM memory_pairs WHERE actor_id=? ORDER BY rowid").all(actorId).map(row => JSON.parse(String(row.body)) as ReturnType<MemoryLedgerPort["pairs"]>[number]).filter(one => !retention.isForgotten(one.a.memory_id) && !retention.isForgotten(one.b.memory_id)),
    savePair: (actorId, pair) => ledger.transaction(() => {
      retention.assertNotForgotten(pair.a.memory_id); retention.assertNotForgotten(pair.b.memory_id);
      db.prepare("INSERT INTO memory_pairs(pair_id,actor_id,state,body) VALUES (?,?,?,?) ON CONFLICT(pair_id) DO UPDATE SET state=excluded.state, body=excluded.body")
        .run(pair.pair_id, actorId, pair.state, JSON.stringify(pair));
    }),
    listMarkers: (actorId, input) => {
      if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 101 || !input.prefix.startsWith("memory-"))
        throw new Error("Memory marker discovery needs a bounded owner prefix");
      return db.prepare("SELECT key,at,body FROM memory_markers WHERE actor_id=? AND key>=? AND key<? AND key>? ORDER BY key LIMIT ?")
        .all(actorId, input.prefix, input.prefix + "\uffff", input.after ?? "", input.limit)
        .map(row => ({ key: String(row.key), at: String(row.at), body: JSON.parse(String(row.body)) as unknown }));
    },
    marker: (actorId, key) => {
      const row = db.prepare("SELECT at, body FROM memory_markers WHERE actor_id=? AND key=?").get(actorId, key);
      return row ? { at: String(row.at), body: JSON.parse(String(row.body)) as unknown } : null;
    },
    setMarker: (actorId, key, body, at) => {
      db.prepare("INSERT INTO memory_markers(actor_id,key,at,body) VALUES (?,?,?,?) ON CONFLICT(actor_id,key) DO UPDATE SET at=excluded.at, body=excluded.body")
        .run(actorId, key, at, JSON.stringify(body));
    },
    transaction: <T>(work: () => T): T => {
      if (depth > 0) return work();
      depth += 1;
      try {
        return homeTransaction(db, () => {
          const result = work();
          if (receiptFailure) throw receiptFailure.error;
          if (receiptFacts.length) {
            const current = ledger.forgetting.read();
            for (const facts of receiptFacts) assertReceiptFacts(facts, current);
          }
          return result as HomeDatabaseResult<T>;
        }, "Memory");
      }
      finally { depth -= 1; receiptFacts = []; receiptFailure = undefined; receiptPhase = 0; }
    },
    close: () => { db.close(); closed = true; },
  };
  return ledger;
}
