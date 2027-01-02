import {
  SQLITE_BUSY_TIMEOUT_MS, assertStorageOwner, homeSqlitePath, openHomeBlockDatabase, openHomeSqliteFile, readDatabaseSpace, readSnapshotFile, readStorageSpace,
  snapshotFileStat, homeTransaction, type HomeTables, type SqliteBaselineDatabase, type StorageOwner, type HomeDatabaseResult,
} from "@molis-ai/molis-work-storage";
import {
  isMemoryActor,
  type MemoryCandidateRecord, type MemoryCardRow, type MemoryChangeRecord, type MemoryForgettingDecision, type MemoryForgettingFacts,
  type MemoryLedgerPort, type MemoryNameGiven, type MemoryPrefs, type MemoryRevision, type MemoryTaskKind, type MemoryTaskRow, type MemoryUseRecord,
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
import { sqliteTableExists, isRecord, createKeyedQueue } from "@molis-ai/molis-work-plugin-sdk";
import { memoryNamesSince } from "../facts.js";

/**
 * The Host's memory ledger: what the platform knows around Prologue memory entries, in the unified `home` block
 * (`<Home>/home/home.db`, SLIM-05). `memory_events` is what happened: every change, who made each version, where memories were
 * used, what was done in the interface, which messages a memory came from and which memories are gone. `memory_pending` is what
 * is not finished, waits for the person, or may not be done again. `memory_cards` is where memories are kept: the categories and cards the
 * person made, changed or put something on (`category`, `card`), which memories are on which card (`item`), and the names Characters had
 * when a memory of theirs was kept (`character`). `memory_names` is what an AI named with the person's habits at hand: the name it gave, as the
 * thing itself has it, and by which memories. None of them holds the words of a memory or a suggestion.
 */
export const MEMORY_LEDGER_STORE = "home";

const MEMORY_LEDGER_SCHEMA = `
CREATE TABLE IF NOT EXISTS memory_events (
  entry TEXT NOT NULL CHECK (entry IN ('change', 'version', 'use', 'signal', 'source', 'removed')), id TEXT NOT NULL,
  actor_id TEXT, memory_id TEXT, version INTEGER, work_id TEXT, signal TEXT, occurrence TEXT,
  at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (entry, id)
);
CREATE INDEX IF NOT EXISTS memory_events_memory ON memory_events(entry, memory_id, at);
CREATE INDEX IF NOT EXISTS memory_events_changes ON memory_events(actor_id, at) WHERE entry = 'change';
CREATE INDEX IF NOT EXISTS memory_events_change_work ON memory_events(actor_id, work_id, at) WHERE entry = 'change';
CREATE INDEX IF NOT EXISTS memory_events_change_operation ON memory_events(actor_id, json_extract(body, '$.operation_id')) WHERE entry = 'change';
CREATE INDEX IF NOT EXISTS memory_events_merged ON memory_events(json_extract(body, '$.merged.memory_id')) WHERE entry = 'change';
CREATE INDEX IF NOT EXISTS memory_events_signal ON memory_events(actor_id, signal) WHERE entry = 'signal';
CREATE TABLE IF NOT EXISTS memory_pending (
  kind TEXT NOT NULL CHECK (kind IN ('forget', 'forget-soon', 'suggestion', 'pair', 'operation', 'scope-clear', 'batch', 'session-clear', 'project-clear', 'project-delete', 'upkeep-step', 'upkeep', 'upkeep-session', 'tidy')),
  id TEXT NOT NULL, actor_id TEXT NOT NULL, state TEXT, at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (kind, id, actor_id)
);
CREATE INDEX IF NOT EXISTS memory_pending_actor ON memory_pending(kind, actor_id, state);
CREATE TABLE IF NOT EXISTS memory_switches (
  actor_id TEXT NOT NULL, key TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (actor_id, key)
);
CREATE TABLE IF NOT EXISTS memory_cards (
  kind TEXT NOT NULL CHECK (kind IN ('category', 'card', 'item', 'character')), actor_id TEXT NOT NULL, id TEXT NOT NULL, memory_id TEXT NOT NULL,
  at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (actor_id, kind, id, memory_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS memory_cards_memory ON memory_cards(memory_id) WHERE kind = 'item';
CREATE TABLE IF NOT EXISTS memory_names (
  actor_id TEXT NOT NULL, project_id TEXT NOT NULL, owner TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL,
  name TEXT NOT NULL, at TEXT NOT NULL, memory_ids TEXT NOT NULL, PRIMARY KEY (actor_id, project_id, owner, kind, id)
) WITHOUT ROWID;
`;

export const MEMORY_LEDGER_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "horizontal/memory",
  schema: MEMORY_LEDGER_SCHEMA,
  // The Host runs memory's own step under this id instead (`MEMORY_OWNER`): it also clears the store and what the other tables keep of the project.
  forgetProject: { id: "memory", label: { key: "workbench.project-deletion.memory" }, forget: (db, projectId) => { forgetProjectNames(db, projectId); } },
};
const nameGiven = (row: Record<string, unknown>): MemoryNameGiven => ({ name: String(row.name), at: String(row.at), by: String(row.owner) || null, project_id: String(row.project_id) || null, kind: String(row.kind), id: String(row.id) });
const forgetProjectNames = (db: SqliteBaselineDatabase, projectId: string): void => {
  db.prepare("DELETE FROM memory_names WHERE project_id=?").run(projectId);
  // What the person changed them to, how they laid out what an AI wrote, and what they said in a call of a plugin's, is beside the switches, keyed by the project first (`habits.ts`, `calls.ts`).
  for (const profile of ["renamed", "naming-card", "ai-wrote", "laid-out", "said-in-call"]) { const start = prefsNotePrefix(profile) + JSON.stringify([projectId]).slice(0, -1) + ","; db.prepare("DELETE FROM memory_switches WHERE substr(key,1,?)=?").run(start.length, start); }
};

/** A row's identity inside its own kind of entry: a memory's version, and one memory in one piece of work. */
const versionId = (memoryId: string, version: number) => JSON.stringify([memoryId, version]);
const useId = (use: Pick<MemoryUseRecord, "memory_id" | "work">) => JSON.stringify([use.memory_id, use.work]);
/** Enough to tell that a memory is used in different work, without keeping a history of every answer. */
const USES_KEPT = 20;
/** Names given: for looking at what a habit does. */
const NAMES_KEPT = 200;
const taskRow = (row: Record<string, unknown>): MemoryTaskRow => ({ id: String(row.id), at: String(row.at), body: JSON.parse(String(row.body)) as unknown });
const parse = <T>(row: Record<string, unknown> | undefined): T | null => row ? JSON.parse(String(row.body)) as T : null;
const inspectionErrors = defineErrorCodes("storage.memory", { invalid: "invalid", changed: "conflict" });
const REVISION_CHANGES: ReadonlySet<string> = new Set(["created", "edited", "replaced", "restored", "merged"]);
/** The other things a preference profile keeps in the settings table, under names no profile can have. */
const prefsNotePrefix = (profile: string) => "settings/" + JSON.stringify(profile) + "/";
/** What was done in the interface is counted by the space it was done in. */
export const signalSpacePrefix = (space: string): string => JSON.stringify(space) + "|";
/** Suggestions are compared as `sameText` does: the text without the spaces around it. */
export const suggestionFingerprint = (text: string): string => createHash("sha256").update(text.trim()).digest("hex");
const suggestionNote = (record: MemoryCandidateRecord): MemoryCandidateRecord => {
  const fingerprint = record.fingerprint ?? (record.text ? suggestionFingerprint(record.text) : undefined);
  // The words of a card it brings are kept only while it waits.
  return { ...record, text: "", applies: {}, ...(record.state === "pending" ? {} : { new_card: null }), ...(record.why_in_origin ? { why: "" } : {}), ...(fingerprint ? { fingerprint } : {}) };
};

function parseRevisionBody(body: string): MemoryRevision {
  const raw = JSON.parse(body) as Record<string, unknown>;
  if (!isRecord(raw)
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
    if (!sqliteTableExists(db, "memory_switches")) return undefined;
    const result = read(db);
    if (!unchanged()) throw inspectionErrors.changed("Memory ledger changed during inspection", { key: "common.error.conflict" });
    return result;
  } finally { try { db?.close(); } finally { rmSync(stage, { recursive: true, force: true }); } }
}

/** Whether this Home already has a memory ledger (`memory_switches` table present in `home/home.db`) without mutating any file. */
export function hasMemoryLedger(homeDirectory: string): boolean {
  try { return inspectMemoryLedgerSnapshot(homeDirectory, () => true) === true; }
  catch { return lstatSync(homeSqlitePath(homeDirectory, MEMORY_LEDGER_STORE), { throwIfNoEntry: false }) !== undefined; }
}

/* ---- Retention & forgetting fences ---- */

interface OperationTaskBody {
  memory_id?: string; drop?: { memory_id?: string }; result?: { memory_id?: string }; spaces?: readonly string[];
  trigger_evidence?: unknown; work?: unknown;
}

type Steps = Record<string, OperationTaskBody>;
const closeSteps = (steps: Steps, matches: (step: OperationTaskBody) => boolean): Steps =>
  Object.fromEntries(Object.entries(steps).map(([key, { work, ...step }]) => [key, matches(step) ? { ...step, phase: "closed" } : { ...step, ...(work ? { work } : {}) }]));

/** A request that arrives late cannot put back what is gone: its step for it is closed for good. */
function closeMatchingOperations(db: DatabaseSync, matches: (step: OperationTaskBody) => boolean): void {
  const update = db.prepare("UPDATE memory_pending SET state=?, body=? WHERE kind=? AND id=? AND actor_id=?");
  for (const row of db.prepare("SELECT kind, id, actor_id, body FROM memory_pending WHERE kind IN ('operation', 'upkeep-step')").all()) {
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
  const removed = (memoryId: string) => !!(removedRow ??= db.prepare("SELECT 1 FROM memory_events WHERE entry='removed' AND id=?")).get(memoryId);
  const isForgotten = (memoryId: string, facts?: MemoryForgettingFacts) => mode(memoryId, facts) !== undefined || removed(memoryId);
  const assertNotForgotten = (memoryId: string) => {
    if (isForgotten(memoryId)) throw memoryErrors.conflict("Cannot restore a deleted memory or its usage", { key: "workbench.memory.error.forgotten" });
  };
  return {
    assertNotForgotten,
    isForgotten,
    removed,
    assertCandidateWritable: (record: MemoryCandidateRecord) => {
      const row = db.prepare("SELECT body FROM memory_pending WHERE kind='suggestion' AND id=?").get(record.candidate_id);
      const previous = row ? JSON.parse(String(row.body)) as MemoryCandidateRecord : undefined;
      if (accepted().decisions.some(one => one.candidates.some(item => item.candidate_id === record.candidate_id)))
        throw memoryErrors.conflict("Cannot restore a forgotten suggestion", { key: "workbench.memory.error.suggestion-missing" });
      // Only an unselected candidate's already-settled exact history may remain unchanged.
      // Related forgetting and a first late acceptance keep their original closed write gate.
      for (const memoryId of [previous?.memory_id, record.memory_id]) {
        if (!memoryId || !isForgotten(memoryId)) continue;
        if (mode(memoryId) !== "exact-identities" || !isDeepStrictEqual(previous, record)) assertNotForgotten(memoryId);
      }
    },
    forget: ((memoryId, selection_mode) => transaction(() => {
      db.prepare("INSERT OR IGNORE INTO memory_events(entry,id,memory_id,at,body) VALUES ('removed',?,?,?,'{}')").run(memoryId, memoryId, new Date().toISOString());
      db.prepare("DELETE FROM memory_events WHERE entry IN ('version', 'use', 'source') AND memory_id=?").run(memoryId);
      db.prepare("DELETE FROM memory_cards WHERE kind='item' AND memory_id=?").run(memoryId);
      db.prepare("UPDATE memory_names SET memory_ids=(SELECT json_group_array(value) FROM json_each(memory_names.memory_ids) WHERE value<>?1) WHERE EXISTS (SELECT 1 FROM json_each(memory_names.memory_ids) WHERE value=?1)").run(memoryId);
      // Recent changes stay (what happened, when), with nothing left to read back or take back.
      const saveBody = db.prepare("UPDATE memory_events SET body=? WHERE entry='change' AND id=?"), gone = (step: OperationTaskBody) => step.memory_id === memoryId || step.drop?.memory_id === memoryId || step.result?.memory_id === memoryId;
      for (const row of db.prepare("SELECT id, body FROM memory_events WHERE entry='change' AND memory_id=?").all(memoryId)) {
        const { steps, ...change } = withoutContent(JSON.parse(String(row.body)) as MemoryChangeRecord);
        saveBody.run(JSON.stringify({ ...change, ...(steps ? { steps: closeSteps(steps as Steps, gone) } : {}) }), String(row.id));
      }
      // The memory it had been merged into stays, but that merge can no longer be undone.
      for (const row of db.prepare("SELECT id, body FROM memory_events WHERE entry='change' AND json_extract(body, '$.merged.memory_id')=?").all(memoryId))
        saveBody.run(JSON.stringify({ ...JSON.parse(String(row.body)) as MemoryChangeRecord, undoable: false, undo: null }), String(row.id));
      // A pair that named it has nothing left to compare.
      for (const row of db.prepare("SELECT id, body FROM memory_pending WHERE kind='pair'").all()) {
        const pair = JSON.parse(String(row.body)) as { a: { memory_id: string }; b: { memory_id: string } };
        if (pair.a.memory_id === memoryId || pair.b.memory_id === memoryId) db.prepare("DELETE FROM memory_pending WHERE kind='pair' AND id=?").run(String(row.id));
      }
      // Suggestions that became this memory keep nothing to recognise it by either.
      for (const row of db.prepare("SELECT id, body FROM memory_pending WHERE kind='suggestion'").all()) {
        const { fingerprint: _fingerprint, ...note } = JSON.parse(String(row.body)) as MemoryCandidateRecord;
        if ((selection_mode === "related" || mode(memoryId) === "related") && note.memory_id === memoryId)
          db.prepare("UPDATE memory_pending SET body=? WHERE kind='suggestion' AND id=?").run(JSON.stringify({ ...note, why: "", memory_id: null }), String(row.id));
      }
      // A late receipt cannot put back forgotten history. Operations contain identity only.
      closeMatchingOperations(db, gone);
    })) as MemoryLedgerPort["forget"],
    forgetSpace: (input => transaction(() => {
      // What was used only there goes; what is also used elsewhere stops naming it.
      for (const rows of ["memory_events WHERE entry='change'", "memory_pending WHERE kind='suggestion'", "memory_pending WHERE kind='pair'"] as const) {
        const [table, kind] = rows.split(" WHERE "), drop = db.prepare(`DELETE FROM ${rows} AND id=?`), keep = db.prepare(`UPDATE ${table} SET body=? WHERE ${kind} AND id=?`);
        for (const row of db.prepare(`SELECT id, body FROM ${rows}`).all()) {
          const body = JSON.parse(String(row.body)) as { spaces: string[] }, left = body.spaces.filter(space => space !== input.space);
          if (left.length === body.spaces.length) continue;
          if (left.length) keep.run(JSON.stringify({ ...body, spaces: left }), String(row.id)); else drop.run(String(row.id));
        }
      }
      for (const row of db.prepare("SELECT id FROM memory_pending WHERE kind='tidy'").all())
        if ((JSON.parse(String(row.id)) as { spaces: string[] }).spaces.includes(input.space)) db.prepare("DELETE FROM memory_pending WHERE kind='tidy' AND id=?").run(String(row.id));
      // Nor can a request that arrives late save anything where only that space was named.
      closeMatchingOperations(db, step => !!step.spaces?.length && step.spaces.every(space => space === input.space));
      // Whatever was being cleared there went with it.
      for (const row of db.prepare("SELECT id, body FROM memory_pending WHERE kind='scope-clear'").all())
        if ((JSON.parse(String(row.body)) as { spaces: string[] }).spaces.every(space => space === input.space)) db.prepare("DELETE FROM memory_pending WHERE kind='scope-clear' AND id=?").run(String(row.id));
      for (const key of input.prefs_keys) {
        const notes = prefsNotePrefix(key);
        db.prepare("DELETE FROM memory_switches WHERE key=? OR substr(key,1,length(?))=?").run(key, notes, notes);
      }
      const counted = signalSpacePrefix(input.space);
      db.prepare("DELETE FROM memory_events WHERE entry='signal' AND substr(signal, 1, ?)=?").run(counted.length, counted);
      forgetProjectNames(db, input.space);
    })) as MemoryLedgerPort["forgetSpace"],
  };
}

export function openMemoryLedger(options: { homeDirectory: string; storageOwner?: StorageOwner }): MemoryLedgerPort {
  const db = openHomeBlockDatabase(options.homeDirectory, MEMORY_LEDGER_HOME_TABLES);
  let depth = 0, closed = false;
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
      const rows = db.prepare("SELECT id, actor_id, body FROM memory_pending WHERE kind='forget' ORDER BY actor_id, id").all();
      decided = { version, facts: Object.freeze({ decisions: Object.freeze(rows.map(row => {
        let body: unknown;
        try { body = JSON.parse(String(row.body)); } catch { body = undefined; }
        const decision = decodeMemoryForgetting(body);
        if (decision.operation_id !== row.id || decision.actor_id !== row.actor_id) throw memoryErrors.forgetting_invalid("Memory forgetting row names another operation", { key: "common.error.invalid" });
        return decision;
      })), leaving: Object.freeze(db.prepare("SELECT body FROM memory_pending WHERE kind='forget-soon' ORDER BY actor_id, id").all()
        .flatMap(row => (JSON.parse(String(row.body)) as { memory_ids: string[] }).memory_ids)) }) };
    }
    return decided.facts;
  };
  // The owner of the memories never starts on decisions it cannot read.
  if (options.storageOwner) try { decisions(); } catch (error) { db.close(); throw error; }
  const retention = createMemoryLedgerRetention(db, work => ledger.transaction(work), () => ledger.forgetting.read());
  const visibleChange = (record: MemoryChangeRecord, facts?: MemoryForgettingFacts): MemoryChangeRecord =>
    record.memory_id && retention.isForgotten(record.memory_id, facts) ? withoutContent(record) : record;
  const proposalWrites = createKeyedQueue();
  const filings = new Map<string, { version: string; of: ReadonlyMap<string, readonly string[]> }>();
  const putCard = (kind: string, actorId: string, id: string, memoryId: string, at: string, body: object) => {
    db.prepare("INSERT INTO memory_cards(kind,actor_id,id,memory_id,at,body) VALUES (?,?,?,?,?,?) ON CONFLICT(actor_id,kind,id,memory_id) DO UPDATE SET body=excluded.body").run(kind, actorId, id, memoryId, at, JSON.stringify(body));
  };
  const ledger: MemoryLedgerPort = {
    // Authority-bound services share this Home's ledger. Never hold a SQLite transaction across an SDK call.
    withProposalIntake: (key, submit) => proposalWrites.run(key, submit),
    forgetting: {
      read: decisions,
      accept: selection => {
        if (!options.storageOwner) throw memoryErrors.unavailable("Accepting a forgetting decision requires the storage owner", { key: "common.error.unavailable" });
        if (depth > 0) throw memoryErrors.conflict("A forgetting decision is its own commit", { key: "common.error.conflict" });
        assertOwner();
        const decision = ledger.transaction((): MemoryForgettingDecision => {
          const earlier = decisions().decisions.find(item => item.actor_id === selection.actor_id && item.operation_id === selection.operation_id);
          const next = decideMemoryForgetting(selection, earlier, new Date().toISOString());
          if (!earlier) db.prepare("INSERT INTO memory_pending(kind,id,actor_id,at,body) VALUES ('forget',?,?,?,?)").run(next.operation_id, next.actor_id, next.accepted_at, JSON.stringify(next));
          decided = undefined;
          return next;
        });
        assertOwner();
        return decision;
      },
    },
    forget: retention.forget,
    forgetSpace: retention.forgetSpace,
    removed: retention.removed,
    sources: (actorId, memoryId) => db.prepare("SELECT body FROM memory_events WHERE entry='source' AND memory_id=? AND actor_id=? ORDER BY rowid").all(memoryId, actorId)
      .map(row => JSON.parse(String(row.body)) as { event_id: string; version: string }),
    addSources: (actorId, memoryId, refs, at) => ledger.transaction(() => {
      const add = db.prepare("INSERT OR IGNORE INTO memory_events(entry,id,actor_id,memory_id,at,body) VALUES ('source',?,?,?,?,?)");
      for (const { event_id, version } of refs) add.run(JSON.stringify([actorId, memoryId, event_id, version]), actorId, memoryId, at, JSON.stringify({ event_id, version }));
    }),
    revisions: memoryId => retention.isForgotten(memoryId) ? []
      : db.prepare("SELECT body FROM memory_events WHERE entry='version' AND memory_id=? ORDER BY version").all(memoryId).map(row => parseRevisionBody(String(row.body))),
    pruneRevisions: (memoryId, throughVersion) => {
      if (Number.isSafeInteger(throughVersion) && throughVersion > 0) db.prepare("DELETE FROM memory_events WHERE entry='version' AND memory_id=? AND version<=?").run(memoryId, throughVersion);
    },
    addRevision: (memoryId, revision) => ledger.transaction(() => {
      retention.assertNotForgotten(memoryId);
      // Historical text and snapshots stay in Prologue's single encrypted record; the ledger keeps only change attribution.
      const stored: MemoryRevision = { version: revision.version, change: revision.change, by: revision.by, at: revision.at };
      // The first attribution of a version stands: a retry never rewrites who made it, and only says so where nobody knew.
      db.prepare(`INSERT INTO memory_events(entry,id,memory_id,version,at,body) VALUES ('version',?,?,?,?,?)
        ON CONFLICT(entry,id) DO UPDATE SET at=excluded.at, body=excluded.body WHERE json_extract(memory_events.body, '$.by')='unknown'`)
        .run(versionId(memoryId, stored.version), memoryId, stored.version, stored.at, JSON.stringify(stored));
    }),
    candidates: actorId => db.prepare("SELECT body FROM memory_pending WHERE kind='suggestion' AND actor_id=? ORDER BY rowid").all(actorId)
      .map(row => JSON.parse(String(row.body)) as MemoryCandidateRecord),
    saveCandidate: record => ledger.transaction(() => {
      const note = suggestionNote(record);
      retention.assertCandidateWritable(note);
      db.prepare("INSERT INTO memory_pending(kind,id,actor_id,state,at,body) VALUES ('suggestion',?,?,?,?,?) ON CONFLICT(kind,id,actor_id) DO UPDATE SET state=excluded.state, body=excluded.body")
        .run(note.candidate_id, note.actor_id, note.state, note.created_at, JSON.stringify(note));
    }),
    dropCandidate: candidateId => { db.prepare("DELETE FROM memory_pending WHERE kind='suggestion' AND id=?").run(candidateId); },
    changes(actorId, limit, filter) {
      if (limit === 0) return [];
      const where = ["entry='change'", "actor_id=?"], values = [actorId];
      if (filter?.work_id !== undefined) { where.push("work_id=?"); values.push(filter.work_id); }
      if (filter?.since !== undefined) { where.push("at>=?"); values.push(filter.since); }
      const select = db.prepare(`SELECT body FROM memory_events WHERE ${where.join(" AND ")} ORDER BY at DESC, rowid DESC`);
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
      const rows = db.prepare("SELECT body FROM memory_events WHERE entry='change' AND memory_id=? ORDER BY at DESC, rowid DESC").all(memoryId);
      let facts: MemoryForgettingFacts | undefined;
      return rows.map(row => {
        const record = JSON.parse(String(row.body)) as MemoryChangeRecord;
        return visibleChange(record, record.memory_id ? (facts ??= ledger.forgetting.read()) : undefined);
      });
    },
    change: changeId => {
      const record = parse<MemoryChangeRecord>(db.prepare("SELECT body FROM memory_events WHERE entry='change' AND id=?").get(changeId));
      return record ? visibleChange(record) : null;
    },
    saveChange: record => ledger.transaction(() => {
      const { text, trigger_evidence, content = text ? {} : undefined, ...facts } = record;
      if (record.memory_id && (content || record.reason || trigger_evidence?.length || record.undoable || record.undo)) retention.assertNotForgotten(record.memory_id);
      // The words stay in Prologue's encrypted record; the log keeps only where to read them back from.
      const stored: MemoryChangeRecord = { ...facts, text: "", reason: content?.reason ? null : record.reason,
        ...(trigger_evidence !== undefined && !content?.evidence ? { trigger_evidence } : {}), ...(content ? { content } : {}) };
      db.prepare("INSERT INTO memory_events(entry,id,actor_id,memory_id,work_id,at,body) VALUES ('change',?,?,?,?,?,?) ON CONFLICT(entry,id) DO UPDATE SET memory_id=excluded.memory_id, body=excluded.body")
        .run(record.change_id, record.actor_id, record.memory_id, record.work?.work_id ?? null, record.at, JSON.stringify(stored));
    }),
    prefs: (actorId, key) => parse<Partial<MemoryPrefs>>(db.prepare("SELECT body FROM memory_switches WHERE actor_id=? AND key=?").get(actorId, key)),
    savePrefs: (actorId, key, prefs) => {
      db.prepare("INSERT INTO memory_switches(actor_id,key,body) VALUES (?,?,?) ON CONFLICT(actor_id,key) DO UPDATE SET body=excluded.body").run(actorId, key, JSON.stringify(prefs));
    },
    deleteProjectPrefs: (actorId, projectId) => {
      db.prepare("DELETE FROM memory_switches WHERE actor_id=? AND key=?").run(actorId, "project:" + projectId);
    },
    prefsNote: (actorId, profile, name) => parse<unknown>(db.prepare("SELECT body FROM memory_switches WHERE actor_id=? AND key=?").get(actorId, prefsNotePrefix(profile) + name)),
    prefsNotes: (actorId, profile) => { const prefix = prefsNotePrefix(profile);
      return db.prepare("SELECT key, body FROM memory_switches WHERE actor_id=? AND substr(key,1,?)=?").all(actorId, prefix.length, prefix).map(row => ({ name: String(row.key).slice(prefix.length), body: JSON.parse(String(row.body)) as unknown })); },
    savePrefsNote: (actorId, profile, name, body) => {
      db.prepare("INSERT INTO memory_switches(actor_id,key,body) VALUES (?,?,?) ON CONFLICT(actor_id,key) DO UPDATE SET body=excluded.body").run(actorId, prefsNotePrefix(profile) + name, JSON.stringify(body));
    },
    dropPrefsNote: (actorId, profile, name) => { db.prepare("DELETE FROM memory_switches WHERE actor_id=? AND key=?").run(actorId, prefsNotePrefix(profile) + name); },
    countSignal: input => ledger.transaction(() => {
      const inserted = db.prepare("INSERT OR IGNORE INTO memory_events(entry,id,actor_id,signal,occurrence,at,body) VALUES ('signal',?,?,?,?,?,'{}')")
        .run(input.event_id, input.actor_id, input.key, input.occurrence, input.at);
      const counts = db.prepare("SELECT COUNT(*) AS count, COUNT(DISTINCT occurrence) AS distinct_count FROM memory_events WHERE entry='signal' AND actor_id=? AND signal=?").get(input.actor_id, input.key)!;
      return { state: Number(inserted.changes) > 0 ? "counted" as const : "duplicate" as const, count: Number(counts.count), distinct: Number(counts.distinct_count) };
    }),
    noteUses: uses => ledger.transaction(() => {
      const note = db.prepare("INSERT INTO memory_events(entry,id,memory_id,work_id,at,body) VALUES ('use',?,?,?,?,?) ON CONFLICT(entry,id) DO UPDATE SET at=excluded.at, body=excluded.body WHERE excluded.at >= at");
      const trim = db.prepare("DELETE FROM memory_events WHERE entry='use' AND memory_id=?1 AND id NOT IN (SELECT id FROM memory_events WHERE entry='use' AND memory_id=?1 ORDER BY at DESC, rowid DESC LIMIT ?2)");
      for (const use of uses) {
        // A late receipt must not bring a forgotten memory's history back, nor keep the others' from being noted.
        if (retention.isForgotten(use.memory_id)) continue;
        note.run(useId(use), use.memory_id, use.work_id, use.at, JSON.stringify(use));
        trim.run(use.memory_id, USES_KEPT);
      }
    }),
    lastUse: (memoryId, apartFrom = "") => retention.isForgotten(memoryId) ? null : parse<MemoryUseRecord>(db.prepare("SELECT body FROM memory_events WHERE entry='use' AND memory_id=? AND json_extract(id,'$[1]')<>? ORDER BY at DESC, rowid DESC LIMIT 1").get(memoryId, apartFrom)),
    usedIn: work => db.prepare("SELECT memory_id FROM memory_events WHERE entry='use' AND json_extract(id,'$[1]')=? ORDER BY at DESC, rowid DESC").all(work).map(row => String(row.memory_id)).filter(id => !retention.isForgotten(id)),
    noteName: (actorId, { name, at, by, project_id, kind, id }, memoryIds) => ledger.transaction(() => {
      const still = memoryIds.filter(one => !retention.isForgotten(one)), place = [actorId, project_id ?? "", by ?? "", kind, id];
      db.prepare("INSERT OR REPLACE INTO memory_names(actor_id,project_id,owner,kind,id,name,at,memory_ids) VALUES (?,?,?,?,?,?,?,?)").run(...place, name, at, JSON.stringify(still));
      db.prepare("DELETE FROM memory_names WHERE actor_id=?1 AND (at<?2 OR (project_id,owner,kind,id) NOT IN (SELECT project_id,owner,kind,id FROM memory_names WHERE actor_id=?1 ORDER BY at DESC LIMIT ?3))")
        .run(actorId, memoryNamesSince(new Date(at)), NAMES_KEPT);
    }),
    namesBy: (actorId, memoryId, since, projectId) => retention.isForgotten(memoryId) ? [] : db.prepare(`SELECT name, at, owner, project_id, kind, id FROM memory_names WHERE actor_id=?1 AND at>=?2 AND (?3 IS NULL OR project_id=?3)
        AND EXISTS (SELECT 1 FROM json_each(memory_ids) WHERE value=?4) ORDER BY at DESC`)
      .all(actorId, since, projectId ?? null, memoryId).map(nameGiven),
    nameOf: (actorId, { by, project_id, kind, id }, since) => {
      const row = db.prepare("SELECT name, memory_ids FROM memory_names WHERE actor_id=? AND project_id=? AND owner=? AND kind=? AND id=? AND at>=?").get(actorId, project_id ?? "", by ?? "", kind, id, since);
      return row && { name: String(row.name), memory_ids: (JSON.parse(String(row.memory_ids)) as string[]).filter(one => !retention.isForgotten(one)) };
    },
    replaceInNames: (actorId, was, now) => { db.prepare("UPDATE memory_names SET memory_ids=(SELECT json_group_array(CASE value WHEN ?2 THEN ?3 ELSE value END) FROM json_each(memory_names.memory_ids)) WHERE actor_id=?1 AND EXISTS (SELECT 1 FROM json_each(memory_names.memory_ids) WHERE value=?2)").run(actorId, was, now); },
    namesOf: (actorId, by, since) => db.prepare("SELECT name, at, owner, project_id, kind, id FROM memory_names WHERE actor_id=? AND owner=? AND at>=? ORDER BY at DESC").all(actorId, by ?? "", since).map(nameGiven),
    dropName: ({ by, project_id, kind, id }) => { db.prepare("DELETE FROM memory_names WHERE project_id=? AND owner=? AND kind=? AND id=?").run(project_id ?? "", by ?? "", kind, id); },
    characterTitle: characterId => {
      const row = db.prepare("SELECT body FROM memory_cards WHERE kind='character' AND actor_id='' AND id=? AND memory_id=''").get(characterId);
      return row ? (JSON.parse(String(row.body)) as { title: string }).title : null;
    },
    noteCharacter: input => { putCard("character", "", input.character_id, "", new Date().toISOString(), { title: input.title }); },
    cards: actorId => db.prepare("SELECT kind, id, at, body FROM memory_cards WHERE kind IN ('category', 'card') AND actor_id=? ORDER BY at, id").all(actorId)
      .map(row => ({ ...JSON.parse(String(row.body)) as Omit<MemoryCardRow, "kind" | "id" | "at">, kind: row.kind as MemoryCardRow["kind"], id: String(row.id), at: String(row.at) })),
    saveCard: (actorId, { kind, id, at, ...body }) => { putCard(kind, actorId, id, "", at, body); },
    filed: actorId => {
      // Asked at every read of a memory, several times over: read again only once something was written, by any connection.
      const version = `${String(db.prepare("PRAGMA data_version").get()!.data_version)}:${String(db.prepare("SELECT total_changes() AS n").get()!.n)}`;
      const known = filings.get(actorId);
      if (known?.version === version) return known.of;
      const of = new Map<string, string[]>();
      for (const row of db.prepare("SELECT id, memory_id FROM memory_cards WHERE kind='item' AND actor_id=? ORDER BY at, id").all(actorId))
        of.set(String(row.memory_id), [...of.get(String(row.memory_id)) ?? [], String(row.id)]);
      filings.set(actorId, { version, of });
      return of;
    },
    file: (actorId, cardId, memoryId, at) => ledger.transaction(() => {
      retention.assertNotForgotten(memoryId);
      db.prepare("INSERT OR IGNORE INTO memory_cards(kind,actor_id,id,memory_id,at,body) VALUES ('item',?,?,?,?,'{}')").run(actorId, cardId, memoryId, at);
    }),
    unfile: (actorId, cardId, memoryId) => { db.prepare("DELETE FROM memory_cards WHERE kind='item' AND actor_id=? AND id=? AND memory_id=?").run(actorId, cardId, memoryId); },
    pairs: actorId => db.prepare("SELECT body FROM memory_pending WHERE kind='pair' AND actor_id=? ORDER BY rowid").all(actorId).map(row => JSON.parse(String(row.body)) as ReturnType<MemoryLedgerPort["pairs"]>[number]).filter(one => !retention.isForgotten(one.a.memory_id) && !retention.isForgotten(one.b.memory_id)),
    savePair: (actorId, pair) => ledger.transaction(() => {
      retention.assertNotForgotten(pair.a.memory_id); retention.assertNotForgotten(pair.b.memory_id);
      const stored = { ...pair, a: { ...pair.a, text: "" }, b: { ...pair.b, text: "" } };
      db.prepare("INSERT INTO memory_pending(kind,id,actor_id,state,at,body) VALUES ('pair',?,?,?,?,?) ON CONFLICT(kind,id,actor_id) DO UPDATE SET state=excluded.state, body=excluded.body")
        .run(pair.pair_id, actorId, pair.state, pair.created_at, JSON.stringify(stored));
    }),
    task: (kind, actorId, id) => {
      const row = db.prepare("SELECT id, at, body FROM memory_pending WHERE kind=? AND id=? AND actor_id=?").get(kind, id, actorId);
      return row ? taskRow(row) : null;
    },
    tasks: (kind, actorId, input = {}) => {
      if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1)) throw new Error("Memory tasks are listed with a positive limit");
      return db.prepare(`SELECT id, at, body FROM memory_pending WHERE kind=? AND actor_id=? AND id>?${input.state === undefined ? "" : " AND state=?"} ORDER BY id LIMIT ?`)
        .all(kind, actorId, input.after ?? "", ...(input.state === undefined ? [] : [input.state]), input.limit ?? -1).map(taskRow);
    },
    saveTask: (kind: MemoryTaskKind, actorId, id, body, at) => {
      const phase = (body as { phase?: unknown } | null)?.phase;
      db.prepare("INSERT INTO memory_pending(kind,id,actor_id,state,at,body) VALUES (?,?,?,?,?,?) ON CONFLICT(kind,id,actor_id) DO UPDATE SET state=excluded.state, at=excluded.at, body=excluded.body")
        .run(kind, id, actorId, typeof phase === "string" ? phase : null, at, JSON.stringify(body));
      if (kind === "forget-soon") decided = undefined;
    },
    dropTask: (kind, actorId, id) => {
      db.prepare("DELETE FROM memory_pending WHERE kind=? AND id=? AND actor_id=?").run(kind, id, actorId);
      if (kind === "forget-soon") decided = undefined;
    },
    recordedSteps: (actorId, operationId) => Object.assign({}, ...db.prepare("SELECT json_extract(body, '$.steps') AS steps FROM memory_events WHERE entry='change' AND actor_id=? AND json_extract(body, '$.operation_id')=? ORDER BY rowid")
      .all(actorId, operationId).map(row => row.steps === null ? {} : JSON.parse(String(row.steps)) as object)) as Record<string, unknown>,
    transaction: <T>(work: () => T): T => {
      if (depth > 0) return work();
      depth += 1;
      try {
        return homeTransaction(db, () => {
          const result = work();
          return result as HomeDatabaseResult<T>;
        }, "Memory");
      }
      finally { depth -= 1; }
    },
    close: () => { db.close(); closed = true; },
  };
  return ledger;
}
