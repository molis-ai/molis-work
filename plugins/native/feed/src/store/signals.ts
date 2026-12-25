import { createHash, randomUUID } from "node:crypto";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectReplicaDefinition, ProjectReplicaRow, ProjectReplicaRows } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { canonicalJsonText, isRecord as isObject, parseJson } from "@molis-ai/molis-work-plugin-sdk";
import {
  SIGNAL_CONTENT_REPLICA_ID,
  type SignalDraft,
  type SignalEvent,
  type SignalPage,
  type SignalReceipt,
  type SignalRecord,
  type SignalsApi,
} from "../contract/signals.js";
import { asText, optionalText, type Row } from "./items-model.js";
import type { FeedSql } from "./sql.js";

const signalErrors = defineErrorCodes("signals", { not_found: "invalid" });
const replicaErrors = defineErrorCodes("feed", { signal_invalid_draft: "invalid", signal_replica_invalid: "invalid" });

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");
const stableSignalJson = (value: unknown): string => canonicalJsonText(value, "literal")!;

function assertSignalDraft(draft: SignalDraft): void {
  const required = [draft.project_id, draft.source_id, draft.provider_dedupe_id, draft.kind, draft.observed_at, draft.raw_event_id, draft.adapter.plugin_id];
  if (required.some(value => typeof value !== "string" || !value.trim())
    || (draft.occurred_at !== null && (typeof draft.occurred_at !== "string" || !Number.isFinite(Date.parse(draft.occurred_at))))
    || !Number.isFinite(Date.parse(draft.observed_at)) || !isObject(draft.payload) || !isObject(draft.provenance)) {
    throw replicaErrors.signal_invalid_draft("Signal draft has invalid identity, timestamps or payload", { key: "common.error.invalid" });
  }
}

/** What the event says. Which pull brought it (`listener_operation_id`, `raw_event_id`) is this device's own record: the same mail pulled on two devices is one content. */
function signalContentHash(draft: SignalDraft): string {
  const { listener_operation_id: _pull, raw_event_id: _raw, ...provenance } = draft.provenance;
  return sha256(stableSignalJson({
    kind: draft.kind,
    occurred_at: draft.occurred_at,
    payload: draft.payload,
    content_refs: draft.content_refs ?? [],
    adapter: { plugin_id: draft.adapter.plugin_id },
    provenance,
  }));
}

/** The signal tables, as one current schema; the host composes them into the project database baseline. */
export const SIGNALS_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS signals (
      signal_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      provider_dedupe_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      occurred_at TEXT,
      observed_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      content_refs_json TEXT NOT NULL DEFAULT '[]',
      raw_event_id TEXT NOT NULL,
      adapter_plugin_id TEXT NOT NULL,
      provenance_json TEXT NOT NULL,
      revision INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      validation TEXT NOT NULL CHECK (validation = 'accepted'),
      superseded_by TEXT,
      withdrawn_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (signal_id),
      UNIQUE (source_id, provider_dedupe_id)
    );
    CREATE INDEX IF NOT EXISTS signals_project_source_observed_idx
      ON signals(source_id, observed_at DESC, signal_id);

    CREATE TABLE IF NOT EXISTS signal_revisions (
      signal_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      draft_json TEXT NOT NULL,
      accepted_at TEXT NOT NULL,
      PRIMARY KEY (signal_id, revision)
    );

    CREATE TABLE IF NOT EXISTS signal_events (
      event_id TEXT PRIMARY KEY,
      signal_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('signal.accepted', 'signal.changed')),
      revision INTEGER NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS signal_events_project_source_idx
      ON signal_events(source_id, at, event_id);
`;

const signalPageParams = (page: SignalPage): [number, number] => [
  Math.min(200, Math.max(1, Math.floor(page.limit ?? 100))),
  Math.max(0, Math.floor(page.offset ?? 0)),
];

export class SignalsModule implements SignalsApi {
  readonly query = {
    get: (projectId: string, signalId: string) => this.get(projectId, signalId),
    list: (projectId: string, sourceId?: string, page?: SignalPage) => this.list(projectId, sourceId, page),
  };

  readonly commands = {
    submitDraft: (draft: SignalDraft) => this.submitDraft(draft),
    deleteBySource: (sourceId: string) => this.deleteBySource(sourceId),
  };

  readonly events = {
    list: (projectId: string, sourceId?: string, page?: SignalPage) => this.listEvents(projectId, sourceId, page),
  };

  constructor(
    private readonly db: FeedSql,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** D0117: revisions contain the old payloads too; remove all three tables in the caller's history transaction. */
  private deleteBySource(sourceId: string): void {
    this.db.transaction(() => {
      this.db.run("DELETE FROM signal_revisions WHERE signal_id IN (SELECT signal_id FROM signals WHERE source_id = ?)", sourceId);
      this.db.run("DELETE FROM signal_events WHERE source_id = ?", sourceId);
      this.db.run("DELETE FROM signals WHERE source_id = ?", sourceId);
    });
  }

  private get(projectId: string, signalId: string): SignalRecord {
    const row = this.db.get("SELECT * FROM signals WHERE signal_id = ?", signalId) as Row | undefined;
    if (!row) throw signalErrors.not_found("Signal not found", { key: "common.error.invalid" });
    return mapSignal(row, projectId);
  }

  private list(projectId: string, sourceId?: string, page: SignalPage = {}): SignalRecord[] {
    const [limit, offset] = signalPageParams(page);
    const rows = sourceId == null
      ? this.db.all("SELECT * FROM signals ORDER BY observed_at DESC, signal_id LIMIT ? OFFSET ?", limit, offset)
      : this.db.all("SELECT * FROM signals WHERE source_id = ? ORDER BY observed_at DESC, signal_id LIMIT ? OFFSET ?", sourceId, limit, offset);
    return (rows as Row[]).map(row => mapSignal(row, projectId));
  }

  private submitDraft(draft: SignalDraft): SignalReceipt {
    assertSignalDraft(draft);
    const normalized: SignalDraft = { ...structuredClone(draft), adapter: { plugin_id: draft.adapter.plugin_id } };
    const contentHash = signalContentHash(normalized);
    return this.db.transaction(() => {
      const existingRow = this.db.get("SELECT * FROM signals WHERE source_id = ? AND provider_dedupe_id = ?", normalized.source_id, normalized.provider_dedupe_id) as Row | undefined;
      const acceptedAt = this.now().toISOString();
      if (existingRow) {
        const existing = mapSignal(existingRow, normalized.project_id);
        if (existing.content_hash === contentHash) {
          return { signal: existing, created: false, changed: false, deduped: true };
        }
        const revision = existing.revision + 1;
        this.db.run(`
          UPDATE signals SET
            kind = ?, occurred_at = ?, observed_at = ?, payload_json = ?,
            content_refs_json = ?, raw_event_id = ?, adapter_plugin_id = ?,
            provenance_json = ?, revision = ?, content_hash = ?, updated_at = ?
          WHERE signal_id = ?
        `, normalized.kind, normalized.occurred_at, normalized.observed_at, JSON.stringify(normalized.payload), JSON.stringify(normalized.content_refs ?? []), normalized.raw_event_id, normalized.adapter.plugin_id, JSON.stringify(normalized.provenance), revision, contentHash, acceptedAt, existing.signal_id);
        this.insertRevision(existing.signal_id, revision, contentHash, normalized, acceptedAt);
        this.insertEvent(existing.signal_id, normalized.source_id, revision, "signal.changed", acceptedAt);
        return { signal: this.get(normalized.project_id, existing.signal_id), created: false, changed: true, deduped: false };
      }

      const signalId = `signal-${sha256(`${normalized.project_id}\u0000${normalized.source_id}\u0000${normalized.provider_dedupe_id}`).slice(0, 32)}`;
      this.db.run(`
        INSERT INTO signals (
          signal_id, source_id, provider_dedupe_id, kind,
          occurred_at, observed_at, payload_json, content_refs_json,
          raw_event_id, adapter_plugin_id, provenance_json,
          revision, content_hash, validation, superseded_by, withdrawn_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'accepted', NULL, NULL, ?, ?)
      `, signalId, normalized.source_id, normalized.provider_dedupe_id, normalized.kind, normalized.occurred_at, normalized.observed_at, JSON.stringify(normalized.payload), JSON.stringify(normalized.content_refs ?? []), normalized.raw_event_id, normalized.adapter.plugin_id, JSON.stringify(normalized.provenance), contentHash, acceptedAt, acceptedAt);
      this.insertRevision(signalId, 1, contentHash, normalized, acceptedAt);
      this.insertEvent(signalId, normalized.source_id, 1, "signal.accepted", acceptedAt);
      return { signal: this.get(normalized.project_id, signalId), created: true, changed: false, deduped: false };
    });
  }

  private insertRevision(signalId: string, revision: number, contentHash: string, draft: SignalDraft, acceptedAt: string): void {
    this.db.run("INSERT INTO signal_revisions (signal_id, revision, content_hash, draft_json, accepted_at) VALUES (?, ?, ?, ?, ?)",
      signalId, revision, contentHash, JSON.stringify(draft), acceptedAt);
  }

  private listEvents(projectId: string, sourceId?: string, page: SignalPage = {}): SignalEvent[] {
    const [limit, offset] = signalPageParams(page);
    const rows = sourceId == null
      ? this.db.all("SELECT * FROM signal_events ORDER BY at, event_id LIMIT ? OFFSET ?", limit, offset)
      : this.db.all("SELECT * FROM signal_events WHERE source_id = ? ORDER BY at, event_id LIMIT ? OFFSET ?", sourceId, limit, offset);
    return (rows as Row[]).map((row) => ({
      event_id: asText(row.event_id),
      project_id: projectId,
      signal_id: asText(row.signal_id),
      source_id: asText(row.source_id),
      type: asText(row.type) as SignalEvent["type"],
      revision: Number(row.revision),
      at: asText(row.at),
    }));
  }

  private insertEvent(signalId: string, sourceId: string, revision: number, type: SignalEvent["type"], at: string): void {
    this.db.run("INSERT INTO signal_events (event_id, signal_id, source_id, type, revision, at) VALUES (?, ?, ?, ?, ?, ?)",
      `signal-event-${randomUUID()}`, signalId, sourceId, type, revision, at);
  }
}

function mapSignal(row: Row, projectId: string): SignalRecord {
  return {
    project_id: projectId,
    signal_id: asText(row.signal_id),
    source_id: asText(row.source_id),
    provider_dedupe_id: asText(row.provider_dedupe_id),
    kind: asText(row.kind),
    occurred_at: row.occurred_at === null ? null : asText(row.occurred_at),
    observed_at: asText(row.observed_at),
    payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
    content_refs: parseJson<string[]>(row.content_refs_json, []),
    raw_event_id: asText(row.raw_event_id),
    adapter: { plugin_id: asText(row.adapter_plugin_id) },
    provenance: parseJson<Record<string, unknown>>(row.provenance_json, {}),
    revision: Number(row.revision),
    content_hash: asText(row.content_hash),
    validation: "accepted",
    superseded_by: optionalText(row.superseded_by),
    withdrawn_at: optionalText(row.withdrawn_at),
    created_at: asText(row.created_at),
    updated_at: asText(row.updated_at),
  };
}

const SIGNAL_FIELDS = "signal_id source_id provider_dedupe_id kind occurred_at observed_at payload_json content_refs_json raw_event_id adapter_plugin_id provenance_json revision content_hash validation superseded_by withdrawn_at created_at updated_at".split(" ");
const isReplicaDate = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v));
const isReplicaId = (v: unknown) => typeof v === "string" && !!v.trim();
const isRevision = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 1;
function invalidSignalReplica(): never {
  throw replicaErrors.signal_replica_invalid("Invalid replicated signal identity, version, digest or history", { key: "common.error.invalid" });
}
function replicaObject(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) invalidSignalReplica();
  return v as Record<string, unknown>;
}
function parseSignalDraft(input: unknown, projectId: string): SignalDraft {
  const value = replicaObject(JSON.parse(String(input)));
  const keys = ["project_id", "source_id", "provider_dedupe_id", "kind", "occurred_at", "observed_at", "payload", "content_refs", "raw_event_id", "adapter", "provenance"];
  if (Object.keys(value).some(k => !keys.includes(k)) || value.project_id !== projectId) invalidSignalReplica();
  const adapter = replicaObject(value.adapter);
  if (Object.keys(adapter).sort().join(",") !== "plugin_id") invalidSignalReplica();
  if (value.content_refs !== undefined && (!Array.isArray(value.content_refs) || value.content_refs.some(ref => typeof ref !== "string" || !/^molis-work-evidence\/sha256\/[a-f0-9]{64}$/.test(ref)))) invalidSignalReplica();
  const draft: SignalDraft = {
    project_id: value.project_id as string, source_id: value.source_id as string, provider_dedupe_id: value.provider_dedupe_id as string,
    kind: value.kind as string, occurred_at: value.occurred_at as string | null, observed_at: value.observed_at as string,
    payload: replicaObject(value.payload), content_refs: (value.content_refs ?? []) as string[],
    raw_event_id: value.raw_event_id as string, adapter: { plugin_id: adapter.plugin_id as string }, provenance: replicaObject(value.provenance),
  };
  assertSignalDraft(draft);
  return draft;
}
function signalDraftFromRow(row: ProjectReplicaRow, projectId: string): SignalDraft {
  return parseSignalDraft(JSON.stringify({
    project_id: projectId, source_id: row.source_id, provider_dedupe_id: row.provider_dedupe_id, kind: row.kind,
    occurred_at: row.occurred_at, observed_at: row.observed_at, payload: JSON.parse(String(row.payload_json)),
    content_refs: JSON.parse(String(row.content_refs_json)), raw_event_id: row.raw_event_id,
    adapter: { plugin_id: row.adapter_plugin_id }, provenance: JSON.parse(String(row.provenance_json)),
  }), projectId);
}
function validateSignalsReplica(rows: ProjectReplicaRows, projectId: string): void {
  const current = new Map<string, ProjectReplicaRow>(), history = new Map<string, Map<number, SignalDraft>>(), dedupe = new Set<string>();
  for (const row of rows.signals!) {
    const draft = signalDraftFromRow(row, projectId);
    const expected = `signal-${sha256(`${projectId}\0${draft.source_id}\0${draft.provider_dedupe_id}`).slice(0, 32)}`;
    if (row.signal_id !== expected || current.has(expected) || !isRevision(row.revision) || row.validation !== "accepted"
      || row.superseded_by !== null || row.withdrawn_at !== null || !isReplicaDate(row.created_at) || !isReplicaDate(row.updated_at)
      || row.content_hash !== signalContentHash(draft)) invalidSignalReplica();
    const key = JSON.stringify([draft.source_id, draft.provider_dedupe_id]);
    if (dedupe.has(key)) invalidSignalReplica();
    dedupe.add(key);
    current.set(expected, row);
  }
  for (const row of rows.signal_revisions!) {
    if (!isReplicaId(row.signal_id) || !isRevision(row.revision) || !isReplicaDate(row.accepted_at)) invalidSignalReplica();
    const head = current.get(String(row.signal_id));
    if (!head || Number(row.revision) > Number(head.revision)) invalidSignalReplica();
    const draft = parseSignalDraft(row.draft_json, projectId);
    if (draft.source_id !== head.source_id || draft.provider_dedupe_id !== head.provider_dedupe_id || row.content_hash !== signalContentHash(draft)) invalidSignalReplica();
    const list = history.get(String(row.signal_id)) ?? new Map<number, SignalDraft>();
    if (list.has(Number(row.revision))) invalidSignalReplica();
    list.set(Number(row.revision), draft);
    history.set(String(row.signal_id), list);
  }
  for (const [signalId, head] of current) {
    const list = history.get(signalId);
    if (!list || list.size !== Number(head.revision) || Array.from({ length: list.size }, (_, n) => n + 1).some(n => !list.has(n))
      || stableSignalJson(list.get(Number(head.revision))) !== stableSignalJson(signalDraftFromRow(head, projectId))) invalidSignalReplica();
  }
  for (const row of rows.signal_events!) {
    const head = current.get(String(row.signal_id));
    if (!isReplicaId(row.event_id) || !head || row.source_id !== head.source_id || !isRevision(row.revision)
      || !history.get(String(row.signal_id))?.has(Number(row.revision)) || !isReplicaDate(row.at)
      || row.type !== (row.revision === 1 ? "signal.accepted" : "signal.changed")) invalidSignalReplica();
  }
}

/**
 * The same source event accepted on two devices. Nobody decided anything in it, so the person is never asked: the longer history stands
 * whole, and of two as long the one read from the service last. When a device first saw it differs and is not content: the first of the
 * two is kept.
 */
function mergeSignalRecord(a: ProjectReplicaRows, b: ProjectReplicaRows): ProjectReplicaRows {
  const left = a.signals![0], right = b.signals![0];
  if (!left || !right) return left ? a : b;
  const order = (row: ProjectReplicaRow) => [String(row.revision).padStart(16, "0"), String(row.observed_at), JSON.stringify(SIGNAL_FIELDS.map(field => row[field]))].join("\u0000");
  const longer = order(left) >= order(right) ? a : b, head = longer.signals![0]!;
  const events = new Map<unknown, ProjectReplicaRow>();
  for (const row of [...a.signal_events!, ...b.signal_events!].sort((x, y) => String(x.at).localeCompare(String(y.at)) || String(x.event_id).localeCompare(String(y.event_id)))) {
    if (!events.has(row.revision)) events.set(row.revision, row);
  }
  return { signals: [{ ...head, created_at: [String(left.created_at), String(right.created_at)].sort()[0]! }], signal_revisions: longer.signal_revisions!, signal_events: [...events.values()] };
}

/** Saved accepted facts and exact revision history, never raw listener deliveries/checkpoints/leases. */
export function signalContentReplicationDefinition(): ProjectReplicaDefinition {
  return {
    id: SIGNAL_CONTENT_REPLICA_ID,
    assetKind: "project_feed",
    tables: [
      { name: "signals", columns: SIGNAL_FIELDS, keys: ["signal_id"], record: ["signal_id"] },
      { name: "signal_revisions", columns: "signal_id revision content_hash draft_json accepted_at".split(" "), keys: ["signal_id", "revision"], record: ["signal_id"] },
      { name: "signal_events", columns: "event_id signal_id source_id type revision at".split(" "), keys: ["event_id"], record: ["signal_id"] },
    ],
    journalTypes: [],
    receiptOperations: [],
    sequenceFields: [],
    validate: validateSignalsReplica,
    merge: mergeSignalRecord,
    contentRefs(rows, projectId) {
      const refs = new Set<string>();
      for (const row of rows.signal_revisions!) {
        if (typeof row.draft_json !== "string") continue;
        const draft = parseSignalDraft(row.draft_json, projectId);
        if (Object.hasOwn(row, "content_hash") && row.content_hash !== signalContentHash(draft)) invalidSignalReplica();
        for (const ref of draft.content_refs ?? []) refs.add(ref);
      }
      return [...refs].sort();
    },
  };
}
