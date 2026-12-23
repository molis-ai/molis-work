import {
  SQLITE_BUSY_TIMEOUT_MS, assertStorageOwner, homeSqlitePath, openHomeBlockDatabase, openHomeSqliteFile, readDatabaseSpace, readSnapshotFile, readStorageSpace,
  snapshotFileStat, sqlPlaceholders, homeTransaction, type HomeTables, type SqliteBaseline, type StorageOwner, type HomeDatabaseResult,
} from "@molis-ai/molis-work-storage";
import {
  isMemoryActor,
  type MemoryCandidateRecord, type MemoryChangeRecord, type MemoryForgettingDecision, type MemoryForgettingFacts,
  type MemoryLedgerPort, type MemoryPrefs, type MemoryRevision, type MemoryScope, type MemoryTaskKind, type MemoryTaskRow, type MemoryUseRecord,
} from "@molis-ai/molis-work-contracts/services/memory";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { decideMemoryForgetting, decodeMemoryForgetting } from "./memory-forgetting.js";
import { memoryErrors, sameFileStat, withoutContent } from "../support.js";

/**
 * The Host's memory ledger: what the platform knows around Prologue memory entries, in the unified `home` block
 * (`<Home>/home/home.db`, SLIM-05). `memory_log` is what happened: every change, who made each version, where memories were
 * used, what was done in the interface, which messages a memory came from and which memories are gone. `memory_tasks` is what
 * is not finished, waits for the person, or may not be done again. Neither holds the words of a memory or a suggestion.
 */
export const MEMORY_LEDGER_STORE = "home";

const MEMORY_LEDGER_SCHEMA = `
CREATE TABLE IF NOT EXISTS memory_log (
  entry TEXT NOT NULL CHECK (entry IN ('change', 'version', 'use', 'signal', 'source', 'removed')), id TEXT NOT NULL,
  actor_id TEXT, memory_id TEXT, version INTEGER, receipt_id TEXT, work_id TEXT, state TEXT, signal TEXT, occurrence TEXT,
  at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (entry, id)
);
CREATE INDEX IF NOT EXISTS memory_log_memory ON memory_log(entry, memory_id, at);
CREATE INDEX IF NOT EXISTS memory_log_changes ON memory_log(actor_id, at) WHERE entry = 'change';
CREATE INDEX IF NOT EXISTS memory_log_change_work ON memory_log(actor_id, work_id, at) WHERE entry = 'change';
CREATE INDEX IF NOT EXISTS memory_log_change_scope ON memory_log(actor_id, json_extract(body, '$.scope'), json_extract(body, '$.owner'), at) WHERE entry = 'change';
CREATE INDEX IF NOT EXISTS memory_log_change_operation ON memory_log(actor_id, json_extract(body, '$.operation_id')) WHERE entry = 'change';
CREATE INDEX IF NOT EXISTS memory_log_merged ON memory_log(json_extract(body, '$.merged.memory_id')) WHERE entry = 'change';
CREATE INDEX IF NOT EXISTS memory_log_use_receipt ON memory_log(receipt_id) WHERE entry = 'use';
CREATE INDEX IF NOT EXISTS memory_log_use_work ON memory_log(work_id) WHERE entry = 'use';
CREATE INDEX IF NOT EXISTS memory_log_signal ON memory_log(actor_id, signal) WHERE entry = 'signal';
CREATE TABLE IF NOT EXISTS memory_tasks (
  kind TEXT NOT NULL CHECK (kind IN ('forget', 'suggestion', 'pair', 'operation', 'scope-clear', 'batch', 'session-clear', 'project-clear', 'project-delete', 'upkeep-step', 'upkeep', 'upkeep-session', 'tidy')),
  id TEXT NOT NULL, actor_id TEXT NOT NULL, state TEXT, at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (kind, id, actor_id)
);
CREATE INDEX IF NOT EXISTS memory_tasks_actor ON memory_tasks(kind, actor_id, state);
CREATE TABLE IF NOT EXISTS memory_prefs (
  actor_id TEXT NOT NULL, key TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (actor_id, key)
);
CREATE TABLE IF NOT EXISTS memory_owners (
  scope TEXT NOT NULL, owner TEXT NOT NULL, project_id TEXT, title TEXT NOT NULL, subject TEXT, PRIMARY KEY (scope, owner)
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
const taskRow = (row: Record<string, unknown>): MemoryTaskRow => ({ id: String(row.id), at: String(row.at), body: JSON.parse(String(row.body)) as unknown });
const parse = <T>(row: Record<string, unknown> | undefined): T | null => row ? JSON.parse(String(row.body)) as T : null;
const inspectionErrors = defineErrorCodes("storage.memory", { invalid: "invalid", changed: "conflict" });
const REVISION_CHANGES: ReadonlySet<string> = new Set(["created", "edited", "replaced", "restored", "merged"]);
/** The other things a preference profile keeps in the settings table, under names no profile can have. */
const prefsNotePrefix = (profile: string) => "settings/" + JSON.stringify(profile) + "/";
const placeId = (place: { scope?: string; owner?: string }) => JSON.stringify([place.scope, place.owner]);
/** Suggestions are compared as `sameText` does: the text without the spaces around it. */
export const suggestionFingerprint = (text: string): string => createHash("sha256").update(text.trim()).digest("hex");
const suggestionNote = (record: MemoryCandidateRecord): MemoryCandidateRecord => {
  const fingerprint = record.fingerprint ?? (record.text ? suggestionFingerprint(record.text) : undefined);
  return { ...record, text: "", applies: {}, ...(record.why_in_origin ? { why: "" } : {}), ...(fingerprint ? { fingerprint } : {}) };
};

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

interface OperationTaskBody {
  memory_id?: string; drop?: { memory_id?: string }; result?: { memory_id?: string };
  scope?: string; owner?: string; trigger_evidence?: unknown; work?: unknown;
}

type Steps = Record<string, OperationTaskBody>;
const closeSteps = (steps: Steps, matches: (step: OperationTaskBody) => boolean): Steps =>
  Object.fromEntries(Object.entries(steps).map(([key, { work, ...step }]) => [key, matches(step) ? { ...step, phase: "closed" } : { ...step, ...(work ? { work } : {}) }]));

/** A request that arrives late cannot put back what is gone: its step for it is closed for good. */
function closeMatchingOperations(db: DatabaseSync, matches: (step: OperationTaskBody) => boolean): void {
  const update = db.prepare("UPDATE memory_tasks SET state=?, body=? WHERE kind=? AND id=? AND actor_id=?");
  for (const row of db.prepare("SELECT kind, id, actor_id, body FROM memory_tasks WHERE kind IN ('operation', 'upkeep-step')").all()) {
    const body = JSON.parse(String(row.body)) as OperationTaskBody & { steps?: Steps }, key = [String(row.kind), String(row.id), String(row.actor_id)] as const;
    if (row.kind === "operation") {
      if (Object.values(body.steps!).some(matches)) update.run(null, JSON.stringify({ ...body, steps: closeSteps(body.steps!, matches) }), ...key);
    } else if (matches(body)) {
      const { trigger_evidence: _evidence, ...rest } = body;
      update.run("closed", JSON.stringify({ ...rest, phase: "closed" }), ...key);
    }
  }
}

/** Purge ledger copies and fence late receipts in the ledger's existing transaction. */
function createMemoryLedgerRetention(db: DatabaseSync, transaction: MemoryLedgerPort["transaction"], accepted: () => MemoryForgettingFacts) {
  const mode = (memoryId: string, facts?: MemoryForgettingFacts) => {
    const decisions = (facts ?? accepted()).decisions.filter(one => one.memories.some(item => item.memory_id === memoryId));
    return decisions.some(one => one.selection_mode === "related") ? "related" : decisions[0]?.selection_mode;
  };
  // A removed identity is never used again, so its row in the log is never cleared.
  let removedRow: ReturnType<typeof db.prepare> | undefined;
  const removed = (memoryId: string) => !!(removedRow ??= db.prepare("SELECT 1 FROM memory_log WHERE entry='removed' AND id=?")).get(memoryId);
  const isForgotten = (memoryId: string, facts?: MemoryForgettingFacts) => mode(memoryId, facts) !== undefined || removed(memoryId);
  const assertNotForgotten = (memoryId: string) => {
    if (isForgotten(memoryId)) throw memoryErrors.conflict("Cannot restore a deleted memory or its usage", { key: "workbench.memory.error.forgotten" });
  };
  const dropScopedRows = (rows: "memory_log WHERE entry='change'" | "memory_tasks WHERE kind='suggestion'" | "memory_tasks WHERE kind='pair'", gone: ReadonlySet<string>) => {
    const drop = db.prepare(`DELETE FROM ${rows} AND id=?`);
    for (const row of db.prepare(`SELECT id, body FROM ${rows}`).all())
      if (gone.has(placeId(JSON.parse(String(row.body)) as { scope?: string; owner?: string }))) drop.run(String(row.id));
  };
  return {
    assertNotForgotten,
    isForgotten,
    removed,
    forgottenIds: (memoryIds: readonly string[], facts: MemoryForgettingFacts): Set<string> => {
      const requested = new Set(memoryIds), forgotten = new Set<string>();
      for (const decision of facts.decisions) for (const memory of decision.memories)
        if (requested.has(memory.memory_id)) forgotten.add(memory.memory_id);
      const identities = [...requested];
      // Stay below SQLite's binding limit; every identity participates, including accepted ones.
      for (let offset = 0; offset < identities.length; offset += 128) {
        const batch = identities.slice(offset, offset + 128);
        for (const row of db.prepare(`SELECT id FROM memory_log WHERE entry='removed' AND id IN (${sqlPlaceholders(batch.length)})`)
          .all(...batch)) forgotten.add(String(row.id));
      }
      return forgotten;
    },
    assertCandidateWritable: (record: MemoryCandidateRecord) => {
      const row = db.prepare("SELECT body FROM memory_tasks WHERE kind='suggestion' AND id=?").get(record.candidate_id);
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
      db.prepare("INSERT OR IGNORE INTO memory_log(entry,id,memory_id,at,body) VALUES ('removed',?,?,?,'{}')").run(memoryId, memoryId, new Date().toISOString());
      db.prepare("DELETE FROM memory_log WHERE entry IN ('version', 'use', 'source') AND memory_id=?").run(memoryId);
      // Recent changes stay (what happened, when), with nothing left to read back or take back.
      const saveBody = db.prepare("UPDATE memory_log SET body=? WHERE entry='change' AND id=?"), gone = (step: OperationTaskBody) => step.memory_id === memoryId || step.drop?.memory_id === memoryId || step.result?.memory_id === memoryId;
      for (const row of db.prepare("SELECT id, body FROM memory_log WHERE entry='change' AND memory_id=?").all(memoryId)) {
        const { steps, ...change } = withoutContent(JSON.parse(String(row.body)) as MemoryChangeRecord);
        saveBody.run(JSON.stringify({ ...change, ...(options?.moved_to ? { moved_to: options.moved_to } : {}), ...(steps ? { steps: closeSteps(steps as Steps, gone) } : {}) }), String(row.id));
      }
      // The memory it had been merged into stays, but that merge can no longer be undone.
      for (const row of db.prepare("SELECT id, body FROM memory_log WHERE entry='change' AND json_extract(body, '$.merged.memory_id')=?").all(memoryId))
        saveBody.run(JSON.stringify({ ...JSON.parse(String(row.body)) as MemoryChangeRecord, undoable: false, undo: null }), String(row.id));
      // A pair that named it has nothing left to compare.
      for (const row of db.prepare("SELECT id, body FROM memory_tasks WHERE kind='pair'").all()) {
        const pair = JSON.parse(String(row.body)) as { a: { memory_id: string }; b: { memory_id: string } };
        if (pair.a.memory_id === memoryId || pair.b.memory_id === memoryId) db.prepare("DELETE FROM memory_tasks WHERE kind='pair' AND id=?").run(String(row.id));
      }
      // Suggestions that became this memory keep nothing to recognise it by either.
      for (const row of db.prepare("SELECT id, body FROM memory_tasks WHERE kind='suggestion'").all()) {
        const { fingerprint: _fingerprint, ...note } = JSON.parse(String(row.body)) as MemoryCandidateRecord;
        if ((selection_mode === "related" || mode(memoryId) === "related") && note.memory_id === memoryId)
          db.prepare("UPDATE memory_tasks SET body=? WHERE kind='suggestion' AND id=?").run(JSON.stringify({ ...note, why: "", memory_id: null }), String(row.id));
      }
      // A late receipt cannot put back forgotten history. Operations contain identity only.
      closeMatchingOperations(db, gone);
    })) as MemoryLedgerPort["forget"],
    forgetScopes: (input => transaction(() => {
      const gone = new Set(input.scopes.map(placeId));
      dropScopedRows("memory_log WHERE entry='change'", gone);
      dropScopedRows("memory_tasks WHERE kind='suggestion'", gone);
      dropScopedRows("memory_tasks WHERE kind='pair'", gone);
      for (const item of input.scopes) {
        db.prepare("DELETE FROM memory_owners WHERE scope=? AND owner=?").run(item.scope, item.owner);
        db.prepare("DELETE FROM memory_tasks WHERE kind='tidy' AND id=?").run(placeId(item));
        // Whatever was being cleared there went with it.
        db.prepare("DELETE FROM memory_tasks WHERE kind IN ('scope-clear', 'batch') AND json_extract(body, '$.scope')=? AND json_extract(body, '$.owner')=?").run(item.scope, item.owner);
      }
      db.prepare("DELETE FROM memory_owners WHERE project_id=?").run(input.project_id);
      for (const key of input.prefs_keys) {
        const notes = prefsNotePrefix(key);
        db.prepare("DELETE FROM memory_prefs WHERE key=? OR substr(key,1,length(?))=?").run(key, notes, notes);
      }
      closeMatchingOperations(db, mark => gone.has(placeId(mark)));
      for (const prefix of input.signal_prefixes) db.prepare("DELETE FROM memory_log WHERE entry='signal' AND substr(signal, 1, ?)=?").run(prefix.length, prefix);
    })) as MemoryLedgerPort["forgetScopes"],
  };
}

export function openMemoryLedger(options: { homeDirectory: string; storageOwner?: StorageOwner }): MemoryLedgerPort {
  const db = openHomeBlockDatabase(options.homeDirectory, MEMORY_LEDGER_HOME_TABLES);
  let depth = 0, closed = false;
  let receiptFailure: { error: unknown } | undefined, receiptPhase = 0;
  // What the person decided to forget is on the disk before anything is removed, also through a power cut: this whole
  // connection syncs every commit. The memory service writes little, so nothing is switched back and forth for it.
  try { db.exec(`PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS}; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA fullfsync=ON;`); }
  catch (error) { db.close(); throw error; }
  const assertOwner = () => {
    if (closed) throw new Error("Memory ledger is closed");
    if (options.storageOwner) assertStorageOwner(join(options.homeDirectory, "agent-runtime"), options.storageOwner);
  };
  // Every memory operation asks this, some of them again right before each commit: decoded once, until any connection writes.
  let decided: { version: unknown; facts: MemoryForgettingFacts } | undefined;
  const decisions = (): MemoryForgettingFacts => {
    assertOwner();
    const version = db.prepare("PRAGMA data_version").get()!.data_version;
    if (decided?.version !== version) {
      const rows = db.prepare("SELECT id, actor_id, body FROM memory_tasks WHERE kind='forget' ORDER BY actor_id, id").all();
      decided = { version, facts: Object.freeze({ decisions: Object.freeze(rows.map(row => {
        let body: unknown;
        try { body = JSON.parse(String(row.body)); } catch { body = undefined; }
        const decision = decodeMemoryForgetting(body);
        if (decision.operation_id !== row.id || decision.actor_id !== row.actor_id) throw memoryErrors.forgetting_invalid("Memory forgetting row names another operation", { key: "common.error.invalid" });
        return decision;
      })) }) };
    }
    return decided.facts;
  };
  // The owner of the memories never starts on decisions it cannot read.
  if (options.storageOwner) try { decisions(); } catch (error) { db.close(); throw error; }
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
      read: decisions,
      accept: selection => {
        if (!options.storageOwner) throw memoryErrors.unavailable("Accepting a forgetting decision requires the storage owner", { key: "common.error.unavailable" });
        if (depth > 0) throw memoryErrors.conflict("A forgetting decision is its own commit", { key: "common.error.conflict" });
        assertOwner();
        const decision = ledger.transaction((): MemoryForgettingDecision => {
          const earlier = decisions().decisions.find(item => item.actor_id === selection.actor_id && item.operation_id === selection.operation_id);
          const next = decideMemoryForgetting(selection, earlier, new Date().toISOString());
          if (!earlier) db.prepare("INSERT INTO memory_tasks(kind,id,actor_id,at,body) VALUES ('forget',?,?,?,?)").run(next.operation_id, next.actor_id, next.accepted_at, JSON.stringify(next));
          decided = undefined;
          return next;
        });
        assertOwner();
        return decision;
      },
    },
    forget: retention.forget,
    forgetScopes: retention.forgetScopes,
    removed: retention.removed,
    sources: (actorId, memoryId) => db.prepare("SELECT body FROM memory_log WHERE entry='source' AND memory_id=? AND actor_id=? ORDER BY rowid").all(memoryId, actorId)
      .map(row => JSON.parse(String(row.body)) as { event_id: string; version: string }),
    addSources: (actorId, memoryId, refs, at) => ledger.transaction(() => {
      const add = db.prepare("INSERT OR IGNORE INTO memory_log(entry,id,actor_id,memory_id,at,body) VALUES ('source',?,?,?,?,?)");
      for (const { event_id, version } of refs) add.run(JSON.stringify([actorId, memoryId, event_id, version]), actorId, memoryId, at, JSON.stringify({ event_id, version }));
    }),
    revisions: memoryId => retention.isForgotten(memoryId) ? []
      : db.prepare("SELECT body FROM memory_log WHERE entry='version' AND memory_id=? ORDER BY version").all(memoryId).map(row => parseRevisionBody(String(row.body))),
    pruneRevisions: (memoryId, throughVersion) => {
      if (Number.isSafeInteger(throughVersion) && throughVersion > 0) db.prepare("DELETE FROM memory_log WHERE entry='version' AND memory_id=? AND version<=?").run(memoryId, throughVersion);
    },
    addRevision: (memoryId, revision) => ledger.transaction(() => {
      retention.assertNotForgotten(memoryId);
      // Historical text and snapshots stay in Prologue's single encrypted record; the ledger keeps only change attribution.
      const stored: MemoryRevision = { version: revision.version, change: revision.change, by: revision.by, at: revision.at };
      // The first attribution of a version stands: a retry never rewrites who made it, and only says so where nobody knew.
      db.prepare(`INSERT INTO memory_log(entry,id,memory_id,version,at,body) VALUES ('version',?,?,?,?,?)
        ON CONFLICT(entry,id) DO UPDATE SET at=excluded.at, body=excluded.body WHERE json_extract(memory_log.body, '$.by')='unknown'`)
        .run(versionId(memoryId, stored.version), memoryId, stored.version, stored.at, JSON.stringify(stored));
    }),
    candidates: actorId => db.prepare("SELECT body FROM memory_tasks WHERE kind='suggestion' AND actor_id=? ORDER BY rowid").all(actorId)
      .map(row => JSON.parse(String(row.body)) as MemoryCandidateRecord),
    saveCandidate: record => ledger.transaction(() => {
      const note = suggestionNote(record);
      retention.assertCandidateWritable(note);
      db.prepare("INSERT INTO memory_tasks(kind,id,actor_id,state,at,body) VALUES ('suggestion',?,?,?,?,?) ON CONFLICT(kind,id,actor_id) DO UPDATE SET state=excluded.state, body=excluded.body")
        .run(note.candidate_id, note.actor_id, note.state, note.created_at, JSON.stringify(note));
    }),
    dropCandidate: candidateId => { db.prepare("DELETE FROM memory_tasks WHERE kind='suggestion' AND id=?").run(candidateId); },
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
    prefsNote: (actorId, profile, name) => parse<unknown>(db.prepare("SELECT body FROM memory_prefs WHERE actor_id=? AND key=?").get(actorId, prefsNotePrefix(profile) + name)),
    savePrefsNote: (actorId, profile, name, body) => {
      db.prepare("INSERT INTO memory_prefs(actor_id,key,body) VALUES (?,?,?) ON CONFLICT(actor_id,key) DO UPDATE SET body=excluded.body").run(actorId, prefsNotePrefix(profile) + name, JSON.stringify(body));
    },
    countSignal: input => ledger.transaction(() => {
      const inserted = db.prepare("INSERT OR IGNORE INTO memory_log(entry,id,actor_id,signal,occurrence,at,body) VALUES ('signal',?,?,?,?,?,'{}')")
        .run(input.event_id, input.actor_id, input.key, input.occurrence, input.at);
      const counts = db.prepare("SELECT COUNT(*) AS count, COUNT(DISTINCT occurrence) AS distinct_count FROM memory_log WHERE entry='signal' AND actor_id=? AND signal=?").get(input.actor_id, input.key)!;
      return { state: Number(inserted.changes) > 0 ? "counted" as const : "duplicate" as const, count: Number(counts.count), distinct: Number(counts.distinct_count) };
    }),
    recordUses: uses => ledger.transaction(() => {
      try {
        const phase = ++receiptPhase;
        const facts = ledger.forgetting.read();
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
        // Serialization or SQL hooks can reenter `forget` after the initial set query; a decision itself never joins a transaction.
        if ([...retention.forgottenIds(memoryIds, facts)].some(memoryId => !forgotten.has(memoryId)))
          throw memoryErrors.conflict("Forgetting marker changed before receipt commit", { key: "common.error.conflict" });
        // A reentrant receipt writer invalidates prefetched rows, even if it touched no forgetting markers.
        if (phase !== receiptPhase)
          throw memoryErrors.conflict("Reentrant write during memory receipt batch", { key: "common.error.conflict" });
      } catch (error) {
        receiptFailure ??= { error };
        throw error;
      }
    }),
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
      for (const row of db.prepare("SELECT body FROM memory_tasks WHERE kind='suggestion'").all()) {
        const note = JSON.parse(String(row.body)) as MemoryCandidateRecord;
        if (note.project_id === projectId) found.set(JSON.stringify([note.scope, note.owner]), { scope: note.scope, owner: note.owner });
      }
      return [...found.values()];
    },
    pairs: actorId => db.prepare("SELECT body FROM memory_tasks WHERE kind='pair' AND actor_id=? ORDER BY rowid").all(actorId).map(row => JSON.parse(String(row.body)) as ReturnType<MemoryLedgerPort["pairs"]>[number]).filter(one => !retention.isForgotten(one.a.memory_id) && !retention.isForgotten(one.b.memory_id)),
    savePair: (actorId, pair) => ledger.transaction(() => {
      retention.assertNotForgotten(pair.a.memory_id); retention.assertNotForgotten(pair.b.memory_id);
      const stored = { ...pair, a: { ...pair.a, text: "" }, b: { ...pair.b, text: "" } };
      db.prepare("INSERT INTO memory_tasks(kind,id,actor_id,state,at,body) VALUES ('pair',?,?,?,?,?) ON CONFLICT(kind,id,actor_id) DO UPDATE SET state=excluded.state, body=excluded.body")
        .run(pair.pair_id, actorId, pair.state, pair.created_at, JSON.stringify(stored));
    }),
    task: (kind, actorId, id) => {
      const row = db.prepare("SELECT id, at, body FROM memory_tasks WHERE kind=? AND id=? AND actor_id=?").get(kind, id, actorId);
      return row ? taskRow(row) : null;
    },
    tasks: (kind, actorId, input = {}) => {
      if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1)) throw new Error("Memory tasks are listed with a positive limit");
      return db.prepare(`SELECT id, at, body FROM memory_tasks WHERE kind=? AND actor_id=? AND id>?${input.state === undefined ? "" : " AND state=?"} ORDER BY id LIMIT ?`)
        .all(kind, actorId, input.after ?? "", ...(input.state === undefined ? [] : [input.state]), input.limit ?? -1).map(taskRow);
    },
    saveTask: (kind: MemoryTaskKind, actorId, id, body, at) => {
      const phase = (body as { phase?: unknown } | null)?.phase;
      db.prepare("INSERT INTO memory_tasks(kind,id,actor_id,state,at,body) VALUES (?,?,?,?,?,?) ON CONFLICT(kind,id,actor_id) DO UPDATE SET state=excluded.state, at=excluded.at, body=excluded.body")
        .run(kind, id, actorId, typeof phase === "string" ? phase : null, at, JSON.stringify(body));
    },
    dropTask: (kind, actorId, id) => { db.prepare("DELETE FROM memory_tasks WHERE kind=? AND id=? AND actor_id=?").run(kind, id, actorId); },
    recordedSteps: (actorId, operationId) => Object.assign({}, ...db.prepare("SELECT json_extract(body, '$.steps') AS steps FROM memory_log WHERE entry='change' AND actor_id=? AND json_extract(body, '$.operation_id')=? ORDER BY rowid")
      .all(actorId, operationId).map(row => row.steps === null ? {} : JSON.parse(String(row.steps)) as object)) as Record<string, unknown>,
    transaction: <T>(work: () => T): T => {
      if (depth > 0) return work();
      depth += 1;
      try {
        return homeTransaction(db, () => {
          const result = work();
          if (receiptFailure) throw receiptFailure.error;
          if (receiptPhase) assertOwner();
          return result as HomeDatabaseResult<T>;
        }, "Memory");
      }
      finally { depth -= 1; receiptFailure = undefined; receiptPhase = 0; }
    },
    close: () => { db.close(); closed = true; },
  };
  return ledger;
}
