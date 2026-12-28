import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { canonicalJsonText, createSyncConflictState, isRecord, mergeOwnFields, mergeRowExtras, splitFields, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import { createSqliteReplica, namespacedReplicaDatabase, readReplicaExtras, replicaMarkSql, replicaSchemaSql, seedReplicaStateSql, writeReplicaExtras, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";

// ── schema.ts ──

/** The sync journal of the platform's requirements and acceptance (contract-design §10.5): one key per subject. */
export const ACCEPTANCE_JOURNAL = "acceptance";

const LOGS = ["requirements", "deliveries", "checks", "decisions", "evidence"] as const;
/** Every log refuses a change or a removal, except inside a sync resolution the person chose (the replica's own marker, §10.5). */
const appendOnly = (table: string) => `
CREATE TRIGGER acceptance_${table}_no_update BEFORE UPDATE ON acceptance_${table}
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;
CREATE TRIGGER acceptance_${table}_no_delete BEFORE DELETE ON acceptance_${table}
  WHEN NOT EXISTS (SELECT 1 FROM acceptance_sync_resolving) BEGIN SELECT RAISE(ABORT, 'acceptance records are append-only'); END;`;
/** A subject's key: the project (the partition), the journal, and who owns which object. */
const mark = (row: "NEW" | "OLD") => replicaMarkSql(
  `(SELECT json_array(s.project_id,'acceptance',s.provider_id,s.subject_kind,s.subject_id) FROM acceptance_subjects s WHERE s.subject_no=${row}.subject_no)`,
  undefined, ACCEPTANCE_JOURNAL);

/**
 * Requirements, deliveries, checks and the person's decisions for the objects of one project, in that project's library
 * (contract-design §10.2): the record is per project, so it lives, syncs and is deleted with the project. Every table but
 * `acceptance_subjects` is a log: a row is written once and never changed, so a requirement's earlier versions, every check and every
 * decision stay readable after rework (PWA-146). A requirement that changes gets a row with the next `version`; one taken off the list
 * gets a row marked `withdrawn`, and so does evidence the person takes off again. `round` and `stands_round` say which delivery a row was made against; `clock` orders checks and
 * decisions of one subject the same way on every device (§10.5); `subject_no` and `seq` are this library's own and never travel.
 */
export const ACCEPTANCE_SCHEMA_SQL = `
  CREATE TABLE acceptance_subjects (
    subject_no INTEGER PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
    provider_id TEXT NOT NULL,
    subject_kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (project_id, provider_id, subject_kind, subject_id)
  );
  CREATE TABLE acceptance_requirements (
    seq INTEGER PRIMARY KEY,
    subject_no INTEGER NOT NULL REFERENCES acceptance_subjects(subject_no),
    requirement_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    statement TEXT NOT NULL,
    expected TEXT,
    part TEXT,
    requires_person INTEGER NOT NULL,
    withdrawn INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL,
    by_person INTEGER NOT NULL,
    actor_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (subject_no, requirement_id, version)
  );
  CREATE TABLE acceptance_deliveries (
    seq INTEGER PRIMARY KEY,
    subject_no INTEGER NOT NULL REFERENCES acceptance_subjects(subject_no),
    round INTEGER NOT NULL,
    version TEXT NOT NULL,
    summary TEXT,
    touches_json TEXT CHECK (touches_json IS NULL OR (json_valid(touches_json) AND json_type(touches_json) = 'array')),
    made_in_session TEXT,
    made_in_run TEXT,
    actor_id TEXT NOT NULL,
    delivered_at TEXT NOT NULL,
    UNIQUE (subject_no, round),
    UNIQUE (subject_no, version)
  );
  CREATE TABLE acceptance_checks (
    seq INTEGER PRIMARY KEY,
    check_id TEXT NOT NULL UNIQUE,
    subject_no INTEGER NOT NULL REFERENCES acceptance_subjects(subject_no),
    clock INTEGER NOT NULL,
    requirement_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    round INTEGER NOT NULL,
    kind TEXT NOT NULL,
    verdict TEXT NOT NULL CHECK (verdict IN ('supports', 'contradicts')),
    gap TEXT CHECK (gap IS NULL OR gap IN ('evidence_missing', 'evidence_stale', 'wrong_object', 'evidence_unreadable', 'check_failed')),
    checked_version TEXT NOT NULL,
    method TEXT NOT NULL,
    observed TEXT NOT NULL,
    evidence_json TEXT NOT NULL CHECK (json_valid(evidence_json) AND json_type(evidence_json) = 'array'),
    reporter_session TEXT,
    actor_id TEXT NOT NULL,
    reported_at TEXT NOT NULL
  );
  CREATE INDEX acceptance_checks_by_subject ON acceptance_checks (subject_no, requirement_id, clock);
  CREATE TABLE acceptance_decisions (
    seq INTEGER PRIMARY KEY,
    decision_id TEXT NOT NULL,
    subject_no INTEGER NOT NULL REFERENCES acceptance_subjects(subject_no),
    clock INTEGER NOT NULL,
    requirement_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    stands_round INTEGER NOT NULL,
    version TEXT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('accepted', 'returned')),
    note TEXT,
    origin TEXT NOT NULL CHECK (origin IN ('trusted_decision')),
    origin_ref TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    decided_at TEXT NOT NULL,
    UNIQUE (decision_id, requirement_id)
  );
  CREATE INDEX acceptance_decisions_by_subject ON acceptance_decisions (subject_no, requirement_id, clock);
  CREATE TABLE acceptance_evidence (
    seq INTEGER PRIMARY KEY,
    evidence_id TEXT NOT NULL,
    subject_no INTEGER NOT NULL REFERENCES acceptance_subjects(subject_no),
    requirement_id TEXT NOT NULL,
    requirement_version INTEGER NOT NULL,
    round INTEGER NOT NULL,
    version_uuid TEXT NOT NULL,
    title TEXT NOT NULL,
    withdrawn INTEGER NOT NULL CHECK (withdrawn IN (0, 1)),
    actor_id TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    UNIQUE (evidence_id, withdrawn, recorded_at)
  );
  CREATE INDEX acceptance_evidence_by_subject ON acceptance_evidence (subject_no, recorded_at);
  CREATE TABLE acceptance_sync_resolving (marker INTEGER PRIMARY KEY CHECK (marker = 1));
${LOGS.map(appendOnly).join("\n")}
${replicaSchemaSql(ACCEPTANCE_JOURNAL)}
${seedReplicaStateSql(ACCEPTANCE_JOURNAL)}
${LOGS.flatMap(table => [`CREATE TRIGGER acceptance_${table}_mark AFTER INSERT ON acceptance_${table} BEGIN ${mark("NEW")} END;`]).join("\n")}
`;

// ── replica.ts ──

/*
 * The platform's requirements and acceptance between one person's devices (contract-design §10.5): one key per subject. Requirements and
 * deliveries move only forward: another device's copy that extends this one adds its tail, one this copy extends changes nothing, and two
 * that each went on is a conflict, kept local until the person picks a side. Checks, decisions and the person's evidence are a union, each landing only where the
 * requirement version and delivery it names are already here. Nothing here re-runs a trusted decision: a synced decision counts once its
 * record is in this library too (the project approvals collection travels with this one).
 */

type Cell = string | number | null;
type Row = Record<string, Cell>;
const REQUIREMENT = ["requirement_id", "version", "statement", "expected", "part", "requires_person", "withdrawn", "position", "by_person", "actor_id", "created_at"] as const;
const DELIVERY = ["round", "version", "summary", "touches_json", "made_in_session", "made_in_run", "actor_id", "delivered_at"] as const;
const CHECK = ["check_id", "clock", "requirement_id", "requirement_version", "round", "kind", "verdict", "gap", "checked_version", "method", "observed", "evidence_json",
  "reporter_session", "actor_id", "reported_at"] as const;
const DECISION = ["decision_id", "clock", "requirement_id", "requirement_version", "stands_round", "version", "decision", "note", "origin", "origin_ref", "actor_id", "decided_at"] as const;
const EVIDENCE = ["evidence_id", "requirement_id", "requirement_version", "round", "version_uuid", "title", "withdrawn", "actor_id", "recorded_at"] as const;
const TABLES = { requirements: REQUIREMENT, deliveries: DELIVERY, checks: CHECK, decisions: DECISION, evidence: EVIDENCE } as const;
type Table = keyof typeof TABLES;
const ORDER: Record<Table, string> = { requirements: "seq", deliveries: "round", checks: "clock, check_id", decisions: "clock, decision_id, requirement_id", evidence: "recorded_at, evidence_id, withdrawn" };

const invalid = () => new ActionError("actions.input_invalid", "Synced acceptance records do not match the project", { text_key: "common.error.invalid" });
const collision = () => new ActionError("actions.conflict", "Acceptance histories diverged across devices", { text_key: "workbench.acceptance.error.sync-conflict" });
const same = (a: unknown, b: unknown) => canonicalJsonText(a, "null") === canonicalJsonText(b, "null");
const pick = (row: Record<string, unknown>, columns: readonly string[]): Row => Object.fromEntries(columns.map(column => [column, (row[column] ?? null) as Cell]));

/** The key of one subject in one project: [project, journal, provider, kind, id], as the schema's marks write it. */
export function acceptanceSyncKey(projectId: string, subject: { provider_id: string; subject: { kind: string; id: string } }): string {
  return JSON.stringify([projectId, ACCEPTANCE_JOURNAL, subject.provider_id, subject.subject.kind, subject.subject.id]);
}

const CHECK_VERDICTS = new Set(["supports", "contradicts"]);
const CHECK_GAPS = new Set(["evidence_missing", "evidence_stale", "wrong_object", "evidence_unreadable", "check_failed"]);
const DECISIONS = new Set(["accepted", "returned"]);

const nonEmptyText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const positiveInt = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1;
const bitFlag = (value: unknown): boolean => value === 0 || value === 1;
/** Taken off on two devices is taken off, at two times: both are kept, as they were written. */
const evidenceKey = (row: Row) => `${row.evidence_id}\u0000${row.withdrawn}${row.withdrawn === 1 ? `\u0000${row.recorded_at}` : ""}`;
const requirementKey = (row: Row) => `${row.requirement_id}\u0000${row.version}`;
const deliveryVersions = (rows: readonly Row[]) => new Map(rows.map(row => [Number(row.round), String(row.version)]));
const refExists = (requirements: Set<string>, rounds: Map<number, string>, row: Row, table: "checks" | "decisions" | "evidence") =>
  requirements.has(`${row.requirement_id}\u0000${row.requirement_version}`)
  // Evidence may be put beside a requirement before anything is delivered against it (round 0).
  && (table === "decisions" ? rounds.get(Number(row.stands_round)) === row.version : table === "evidence" && row.round === 0 || rounds.has(Number(row.round)));
/** A withdrawal names exactly the original attachment. Two devices may take that same attachment off at different times. */
function paired(rows: readonly Row[]): boolean {
  const attached = new Map<string, Row>();
  for (const row of rows) if (row.withdrawn === 0) {
    const id = String(row.evidence_id);
    if (attached.has(id)) return false;
    attached.set(id, row);
  }
  return rows.every(row => {
    if (row.withdrawn === 0) return true;
    const one = attached.get(String(row.evidence_id));
    return one && one.requirement_id === row.requirement_id && one.requirement_version === row.requirement_version
      && one.round === row.round && one.version_uuid === row.version_uuid && one.title === row.title;
  });
}

function parseJson(raw: unknown): unknown {
  if (typeof raw !== "string") throw invalid();
  try { return JSON.parse(raw); } catch { throw invalid(); }
}

function validateEvidenceRef(ref: unknown): "artifact_version" | "command_receipt" {
  if (!isRecord(ref)) throw invalid();
  if (ref.kind === "artifact_version") {
    if (!isUuid(ref.version_uuid) || Object.keys(ref).some(key => key !== "kind" && key !== "version_uuid")) throw invalid();
    return "artifact_version";
  }
  if (ref.kind === "command_receipt") {
    if (!nonEmptyText(ref.run_id) || !nonEmptyText(ref.call_id)) throw invalid();
    return "command_receipt";
  }
  throw invalid();
}

/** Rejects malformed acceptance rows before they can enter SQLite or crash `store.rows()` JSON parsing (EVD-43). */
function validateRow(table: Table, row: Row): void {
  if (table === "requirements") {
    if (!nonEmptyText(row.requirement_id) || !positiveInt(row.version) || !nonEmptyText(row.statement)
      || !(row.expected === null || typeof row.expected === "string") || !(row.part === null || typeof row.part === "string")
      || !bitFlag(row.requires_person) || !bitFlag(row.withdrawn) || !(typeof row.position === "number" && Number.isInteger(row.position) && row.position >= 0)
      || !bitFlag(row.by_person) || !nonEmptyText(row.actor_id) || !nonEmptyText(row.created_at)) throw invalid();
    return;
  }
  if (table === "deliveries") {
    if (!positiveInt(row.round) || !nonEmptyText(row.version) || !(row.summary === null || typeof row.summary === "string")
      || !(row.made_in_session === null || nonEmptyText(row.made_in_session)) || !(row.made_in_run === null || nonEmptyText(row.made_in_run))
      || !nonEmptyText(row.actor_id) || !nonEmptyText(row.delivered_at)) throw invalid();
    if (row.touches_json !== null) {
      const touches = parseJson(row.touches_json);
      if (!Array.isArray(touches) || !touches.every(nonEmptyText)) throw invalid();
    }
    return;
  }
  if (table === "checks") {
    if (!nonEmptyText(row.check_id) || !positiveInt(row.clock) || !nonEmptyText(row.requirement_id)
      || !positiveInt(row.requirement_version) || !positiveInt(row.round)
      || !nonEmptyText(row.kind)
      || typeof row.verdict !== "string" || !CHECK_VERDICTS.has(row.verdict)
      || !(row.gap === null || (typeof row.gap === "string" && CHECK_GAPS.has(row.gap)))
      || !nonEmptyText(row.checked_version) || !nonEmptyText(row.method) || !nonEmptyText(row.observed)
      || !(row.reporter_session === null || nonEmptyText(row.reporter_session))
      || !nonEmptyText(row.actor_id) || !nonEmptyText(row.reported_at)) throw invalid();
    const evidence = parseJson(row.evidence_json);
    if (!Array.isArray(evidence)) throw invalid();
    evidence.map(validateEvidenceRef);
    return;
  }
  if (table === "evidence") {
    if (!isUuid(row.evidence_id) || !nonEmptyText(row.requirement_id) || !positiveInt(row.requirement_version)
      || !(row.round === 0 || positiveInt(row.round)) || !isUuid(row.version_uuid) || !nonEmptyText(row.title) || !bitFlag(row.withdrawn)
      || !nonEmptyText(row.actor_id) || !nonEmptyText(row.recorded_at)) throw invalid();
    return;
  }
  if (!nonEmptyText(row.decision_id) || !positiveInt(row.clock) || !nonEmptyText(row.requirement_id)
    || !positiveInt(row.requirement_version) || !positiveInt(row.stands_round) || !nonEmptyText(row.version)
    || typeof row.decision !== "string" || !DECISIONS.has(row.decision)
    || !(row.note === null || typeof row.note === "string")
    || row.origin !== "trusted_decision" || row.origin_ref !== row.decision_id || !nonEmptyText(row.actor_id) || !nonEmptyText(row.decided_at)) throw invalid();
}

interface StoredAcceptanceExtras {
  readonly envelope?: Record<string, unknown>;
  readonly rows?: Partial<Record<Table, Record<string, Record<string, unknown>>>>;
}

const ENVELOPE_FIELDS = ["space_id", "project_id", "created_at", "requirements", "deliveries", "checks", "decisions", "evidence"] as const;
function rowKeyOf(table: Table, row: Row): string {
  if (table === "requirements") return requirementKey(row);
  if (table === "deliveries") return String(row.round);
  if (table === "checks") return String(row.check_id);
  if (table === "evidence") return evidenceKey(row);
  return `${row.decision_id}\u0000${row.requirement_id}`;
}

function rowsOf(table: Table, input: unknown, columns: readonly string[]): { rows: Row[]; rowExtras: Record<string, Record<string, unknown>> } {
  if (!Array.isArray(input)) throw invalid();
  const rowExtras: Record<string, Record<string, unknown>> = {};
  const rows = input.map(value => {
    const { fields, rest } = splitFields(value, columns, () => { throw invalid(); });
    if (!columns.every(column => Object.hasOwn(fields, column))) throw invalid();
    const row: Row = {};
    for (const column of columns) {
      const cell = fields[column];
      if (!(cell === null || typeof cell === "string" || (typeof cell === "number" && Number.isFinite(cell)))) throw invalid();
      row[column] = cell;
    }
    validateRow(table, row);
    if (Object.keys(rest).length > 0) rowExtras[rowKeyOf(table, row)] = rest;
    return row;
  });
  return { rows, rowExtras };
}

function compactAcceptanceExtras(
  envelope: Record<string, unknown> | undefined,
  rows: Partial<Record<Table, Record<string, Record<string, unknown>>>> | undefined,
): StoredAcceptanceExtras | undefined {
  const cleanEnv = envelope && Object.keys(envelope).length > 0 ? envelope : undefined;
  const cleanRows: Partial<Record<Table, Record<string, Record<string, unknown>>>> = {};
  if (rows) {
    for (const table of Object.keys(TABLES) as Table[]) {
      const tableMap = rows[table];
      if (tableMap && Object.keys(tableMap).length > 0) cleanRows[table] = tableMap;
    }
  }
  const hasRows = Object.keys(cleanRows).length > 0;
  return cleanEnv || hasRows ? { ...(cleanEnv ? { envelope: cleanEnv } : {}), ...(hasRows ? { rows: cleanRows } : {}) } : undefined;
}

function mergeAcceptanceExtras(
  existing: StoredAcceptanceExtras | undefined,
  incoming: StoredAcceptanceExtras | undefined,
): StoredAcceptanceExtras | undefined {
  if (!existing && !incoming) return undefined;
  const envelope = { ...(existing?.envelope ?? {}), ...(incoming?.envelope ?? {}) };
  const rows: Partial<Record<Table, Record<string, Record<string, unknown>>>> = {};
  for (const table of Object.keys(TABLES) as Table[]) {
    const merged = { ...(existing?.rows?.[table] ?? {}), ...(incoming?.rows?.[table] ?? {}) };
    if (Object.keys(merged).length > 0) rows[table] = merged;
  }
  return compactAcceptanceExtras(envelope, rows);
}

function attachRowExtras(table: Table, rows: Row[], extras: StoredAcceptanceExtras | undefined) {
  return mergeRowExtras(rows, row => rowKeyOf(table, row), extras?.rows?.[table]);
}

function buildEnvelope(spaceId: string, projectId: string, createdAt: unknown, tables: Record<Table, Row[]>, extras: StoredAcceptanceExtras | undefined) {
  return mergeOwnFields(extras?.envelope, {
    space_id: spaceId,
    project_id: projectId,
    created_at: createdAt,
    requirements: attachRowExtras("requirements", tables.requirements, extras),
    deliveries: attachRowExtras("deliveries", tables.deliveries, extras),
    checks: attachRowExtras("checks", tables.checks, extras),
    decisions: attachRowExtras("decisions", tables.decisions, extras),
    evidence: attachRowExtras("evidence", tables.evidence, extras),
  });
}

/** Reads one project's subjects and merges another device's without rewriting a log, except when the person takes the other copy. */
export function acceptanceReplica(db: ReplicaDatabase, projectId: string, spaceId: string, authorize: () => void) {
  const decode = (key: string) => {
    let parts: unknown;
    try { parts = JSON.parse(key); } catch { throw invalid(); }
    if (!Array.isArray(parts) || parts.length !== 5 || parts[0] !== projectId || parts[1] !== ACCEPTANCE_JOURNAL || !parts.slice(2).every(part => typeof part === "string" && part)) throw invalid();
    return { provider_id: parts[2] as string, kind: parts[3] as string, id: parts[4] as string };
  };
  const subjectNo = (key: string, create: string | null): number | null => {
    const subject = decode(key);
    const find = () => db.prepare("SELECT subject_no FROM acceptance_subjects WHERE project_id=? AND provider_id=? AND subject_kind=? AND subject_id=?").get(projectId, subject.provider_id, subject.kind, subject.id);
    const found = find();
    if (found) return Number(found.subject_no);
    if (create === null) return null;
    db.prepare("INSERT INTO acceptance_subjects (project_id, provider_id, subject_kind, subject_id, created_at) VALUES (?,?,?,?,?)").run(projectId, subject.provider_id, subject.kind, subject.id, create);
    return Number(find()!.subject_no);
  };
  const local = (no: number, table: Table) => db.prepare(`SELECT * FROM acceptance_${table} WHERE subject_no=? ORDER BY ${ORDER[table]}`).all(no).map(row => pick(row, TABLES[table]));
  const insert = (no: number, table: Table, row: Row) => {
    const columns = TABLES[table];
    db.prepare(`INSERT INTO acceptance_${table} (subject_no, ${columns.join(",")}) VALUES (?, ${sqlPlaceholders(columns.length)})`).run(no, ...columns.map(column => row[column]!));
  };
  const replicaDb = namespacedReplicaDatabase(db, ACCEPTANCE_JOURNAL);
  const read = (key: string) => {
    const no = subjectNo(key, null);
    if (no === null) return null;
    const created = db.prepare("SELECT created_at FROM acceptance_subjects WHERE subject_no=?").get(no)!.created_at;
    const extras = readReplicaExtras(replicaDb, key) as StoredAcceptanceExtras | undefined;
    return buildEnvelope(spaceId, projectId, created, {
      requirements: local(no, "requirements"),
      deliveries: local(no, "deliveries"),
      checks: local(no, "checks"),
      decisions: local(no, "decisions"),
      evidence: local(no, "evidence"),
    }, extras);
  };
  const parse = (input: unknown) => {
    const { fields, rest } = splitFields(input, ENVELOPE_FIELDS, () => { throw invalid(); });
    if (fields.space_id !== spaceId || fields.project_id !== projectId || typeof fields.created_at !== "string") throw invalid();
    const tables = {} as Record<Table, Row[]>;
    const rowExtras: Partial<Record<Table, Record<string, Record<string, unknown>>>> = {};
    for (const table of Object.keys(TABLES) as Table[]) {
      const parsed = rowsOf(table, fields[table], TABLES[table]);
      tables[table] = parsed.rows;
      if (Object.keys(parsed.rowExtras).length > 0) rowExtras[table] = parsed.rowExtras;
    }
    return {
      created_at: fields.created_at,
      ...tables,
      extras: compactAcceptanceExtras(rest, rowExtras),
    };
  };
  /** Requirements and deliveries: one copy must be the other's beginning. */
  const forward = (no: number, table: "requirements" | "deliveries", incoming: Row[]) => {
    const mine = local(no, table), shared = Math.min(mine.length, incoming.length);
    for (let index = 0; index < shared; index += 1) if (!same(mine[index], incoming[index])) throw collision();
    for (const row of incoming.slice(mine.length)) insert(no, table, row);
  };
  /** Checks, decisions and the person's evidence: every one this copy lacks, as long as what it names is here. */
  const union = (no: number, table: "checks" | "decisions" | "evidence", incoming: Row[], identity: (row: Row) => string) => {
    const mine = new Map(local(no, table).map(row => [identity(row), row]));
    const requirements = new Set(local(no, "requirements").map(requirementKey));
    const rounds = deliveryVersions(local(no, "deliveries"));
    for (const row of incoming) {
      const existing = mine.get(identity(row));
      if (existing) { if (!same(existing, row)) throw collision(); continue; }
      if (!refExists(requirements, rounds, row, table)) throw collision();
      insert(no, table, row);
    }
  };
  const merge = (key: string, input: unknown) => {
    const value = parse(input), no = subjectNo(key, value.created_at)!;
    forward(no, "requirements", value.requirements);
    forward(no, "deliveries", value.deliveries);
    union(no, "checks", value.checks, row => String(row.check_id));
    union(no, "decisions", value.decisions, row => `${row.decision_id}\u0000${row.requirement_id}`);
    union(no, "evidence", value.evidence, evidenceKey);
    if (!paired(local(no, "evidence"))) throw invalid();
    const mergedExtras = mergeAcceptanceExtras(readReplicaExtras(replicaDb, key) as StoredAcceptanceExtras | undefined, value.extras);
    writeReplicaExtras(replicaDb, key, mergedExtras as Record<string, unknown> | undefined);
  };
  const scoped = (key: string) => { authorize(); decode(key); };
  return createSqliteReplica(replicaDb, {
    // Checks and decisions are a union and requirements and deliveries only move forward, so a copy that meets a local change not yet
    // sent is merged; `merge` refuses (a conflict) only where both devices went on with the requirements or deliveries (§10.5).
    authorize, authorizeKey: scoped, conflictState: createSyncConflictState, mergesConcurrent: true,
    belongsToProject: (candidate, id) => { try { return id === projectId && decode(candidate) !== null; } catch { return false; } },
    read(key) { scoped(key); return read(key); },
    readReceived(key, input) {
      scoped(key);
      const value = parse(input);
      return buildEnvelope(spaceId, projectId, value.created_at, value, value.extras);
    },
    apply(key, input) { scoped(key); merge(key, input); authorize(); },
    // The person took the other device's copy (§10.5): the logs give way only inside this marker, which nothing else writes.
    replace(key, input) {
      scoped(key);
      const value = parse(input), no = subjectNo(key, value.created_at)!;
      const requirements = new Set(value.requirements.map(requirementKey));
      const rounds = deliveryVersions(value.deliveries);
      for (const row of value.checks) if (!refExists(requirements, rounds, row, "checks")) throw invalid();
      for (const row of value.decisions) if (!refExists(requirements, rounds, row, "decisions")) throw invalid();
      for (const row of value.evidence) if (!refExists(requirements, rounds, row, "evidence")) throw invalid();
      if (!paired(value.evidence)) throw invalid();
      db.exec("INSERT INTO acceptance_sync_resolving (marker) VALUES (1)");
      try {
        for (const table of Object.keys(TABLES) as Table[]) db.prepare(`DELETE FROM acceptance_${table} WHERE subject_no=?`).run(no);
        for (const table of Object.keys(TABLES) as Table[]) for (const row of value[table]) insert(no, table, row);
        writeReplicaExtras(replicaDb, key, value.extras as Record<string, unknown> | undefined);
      } finally { db.exec("DELETE FROM acceptance_sync_resolving"); }
      authorize();
    },
  });
}
