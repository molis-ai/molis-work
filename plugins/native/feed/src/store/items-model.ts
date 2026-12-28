import type {
  AttentionEntryRecord, AttentionStatus, AttentionSubjectType, CreateAttentionEntryInput,
} from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { ContextEdge, ContextEdgeInput, ContextEdgeQuery, ContextScope, ObjectRef } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import type { ProjectReplicaDefinition, ProjectReplicaRow, ProjectReplicaRows } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { parseJson } from "@molis-ai/molis-work-plugin-sdk";
import {
  FEED_CONTENT_REPLICA_ID, FEED_ITEM_PROVIDERS, feedErrors,
  type FeedAttentionReason, type FeedItemDisposition, type FeedItemPage, type FeedItemProvider,
  type FeedAttachmentRecord, type FeedItemRecord, type FeedMaterialRecord,
} from "../contract/feed.js";
import { FEED_PLUGIN_ID, GOALS_PLUGIN_ID } from "../constants.js";
import { cursorPair } from "../page-schema.js";
import { FEED_ATTACHMENTS_SCHEMA_SQL } from "./attachments.js";

export type Row = Record<string, unknown>;
export type { FeedItemPage };

export function asText(value: unknown): string {
  return value == null ? "" : String(value);
}

export function optionalText(value: unknown): string | null {
  const valueText = asText(value);
  return valueText || null;
}

/**
 * The Inbox entries Feed writes and reads about its own subjects (`feed_item`, `source_fault`).
 */
export interface FeedAttentionPort {
  readonly query: {
    list(projectId: string): AttentionEntryRecord[];
    get(projectId: string, entryId: string): AttentionEntryRecord;
    findForSubject(projectId: string, subjectType: AttentionSubjectType, subjectId: string): AttentionEntryRecord[];
    seenForSubject(projectId: string, subjectType: AttentionSubjectType, subjectId: string): AttentionEntryRecord[];
  };
  readonly commands: {
    create(input: Omit<CreateAttentionEntryInput, "owner_plugin_uuid">): { entry: AttentionEntryRecord; created: boolean };
    setStatus(projectId: string, entryId: string, status: AttentionStatus): AttentionEntryRecord;
    deleteSubject(projectId: string, subjectType: AttentionSubjectType, subjectId: string): number;
    ensureFeedItem(projectId: string, itemId: string, reason: FeedAttentionReason, detail?: Record<string, unknown>): { entry: AttentionEntryRecord; created: boolean };
  };
}

/** One Inbox entry that ignoring an item closed (`feed_items.ignored_attention_json`). */
export interface FeedIgnoredAttention {
  entry_id: string;
  reason: AttentionEntryRecord["reason"];
  status: "open" | "in_progress";
  detail: Record<string, unknown>;
}

/** The project journal's record of an item change; the journal keeps its own event names. */
export interface FeedJournalEvent {
  project_id: string;
  item_id: string;
  type: string;
  reason: string;
  payload: Record<string, unknown>;
  at: string;
}

/** Feed's edges in the project's Context Ledger (`feed.goal`: an item and the Goal made from it). */
export interface FeedLedgerPort {
  get(projectId: string, key: string): ContextEdge | null;
  list(projectId: string, query?: ContextEdgeQuery): ContextEdge[];
  put(projectId: string, input: ContextEdgeInput): ContextEdge;
  remove(projectId: string, key: string, cause: string, recordedAt?: string): ContextEdge | null;
}

export interface FeedModuleOptions {
  ledger: FeedLedgerPort;
  now?: () => Date;
  eventSink?: (event: FeedJournalEvent) => void;
}

/** The Feed tables, as one current schema; the host composes them into the project database baseline. */
export const FEED_ITEMS_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS feed_items (
      item_id TEXT NOT NULL,
      source_id TEXT,
      signal_id TEXT,
      signal_revision INTEGER,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      body TEXT,
      source_kind TEXT NOT NULL,
      source_label TEXT NOT NULL,
      provider TEXT NOT NULL CHECK (provider IN (${FEED_ITEM_PROVIDERS.map(provider => `'${provider}'`).join(", ")})),
      external_id TEXT,
      url TEXT,
      origin_status TEXT NOT NULL,
      priority TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      author TEXT,
      disposition TEXT NOT NULL CHECK (disposition IN ('inbox', 'saved', 'promoted', 'archived')),
      ignored_from TEXT CHECK (ignored_from IN ('inbox', 'saved', 'promoted')),
      ignored_attention_json TEXT NOT NULL DEFAULT '[]',
      body_omitted INTEGER NOT NULL DEFAULT 0 CHECK (body_omitted IN (0, 1)),
      read_at TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      source_created_at TEXT,
      source_updated_at TEXT,
      imported_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (item_id),
      CHECK (disposition = 'archived' OR (ignored_from IS NULL AND ignored_attention_json = '[]'))
    );
    CREATE INDEX IF NOT EXISTS feed_items_project_updated_idx
      ON feed_items(disposition, source_updated_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS feed_items_project_source_external_idx
      ON feed_items(source_id, external_id)
      WHERE source_id IS NOT NULL AND external_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS feed_materials (
      material_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      canonical_url TEXT,
      title TEXT NOT NULL,
      source_name TEXT NOT NULL,
      published_at TEXT,
      preview TEXT NOT NULL DEFAULT '',
      content_hash TEXT,
      content_ref TEXT,
      content_available INTEGER NOT NULL DEFAULT 0,
      content_type TEXT,
      character_count INTEGER,
      captured_at TEXT,
      provenance_json TEXT NOT NULL DEFAULT '{}',
      imported_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (material_id),
      FOREIGN KEY (item_id) REFERENCES feed_items(item_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS feed_materials_project_item_idx
      ON feed_materials(item_id, updated_at DESC, material_id);

    CREATE TABLE IF NOT EXISTS feed_item_events (
      event_id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL,
      type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS feed_item_events_project_item_idx
      ON feed_item_events(item_id, at, event_id);

    CREATE UNIQUE INDEX IF NOT EXISTS feed_items_project_signal_idx
      ON feed_items(signal_id) WHERE signal_id IS NOT NULL;
${FEED_ATTACHMENTS_SCHEMA_SQL}`;

export function mapFeedMaterial(row: Row, projectId: string): FeedMaterialRecord {
  return {
    project_id: projectId,
    material_id: asText(row.material_id),
    item_id: asText(row.item_id),
    canonical_url: optionalText(row.canonical_url),
    title: asText(row.title),
    source_name: asText(row.source_name),
    published_at: optionalText(row.published_at),
    preview: asText(row.preview),
    content_hash: optionalText(row.content_hash),
    content_ref: optionalText(row.content_ref),
    content_available: Number(row.content_available ?? 0) === 1,
    content_type: optionalText(row.content_type),
    character_count: row.character_count == null ? null : Number(row.character_count),
    captured_at: optionalText(row.captured_at),
    provenance: parseJson<Record<string, unknown>>(row.provenance_json, {}),
    imported_at: asText(row.imported_at),
    updated_at: asText(row.updated_at),
  };
}

export function mapFeedItem(row: Row, projectId: string, materials: FeedMaterialRecord[], linkedGoalId: string | null = null, attachments: FeedAttachmentRecord[] = []): FeedItemRecord {
  return {
    project_id: projectId,
    item_id: asText(row.item_id),
    source_id: optionalText(row.source_id),
    signal_id: optionalText(row.signal_id),
    signal_revision: row.signal_revision == null ? null : Number(row.signal_revision),
    kind: asText(row.kind),
    title: asText(row.title),
    summary: asText(row.summary),
    body: optionalText(row.body),
    source_kind: asText(row.source_kind),
    source_label: asText(row.source_label),
    provider: row.provider as FeedItemRecord["provider"],
    external_id: optionalText(row.external_id),
    url: optionalText(row.url),
    origin_status: asText(row.origin_status),
    priority: asText(row.priority),
    tags: parseJson<string[]>(row.tags_json, []),
    author: optionalText(row.author),
    disposition: asText(row.disposition) as FeedItemDisposition,
    linked_goal_id: linkedGoalId,
    read_at: optionalText(row.read_at),
    revision: Number(row.revision ?? 0),
    source_created_at: optionalText(row.source_created_at),
    source_updated_at: optionalText(row.source_updated_at),
    imported_at: asText(row.imported_at),
    updated_at: asText(row.updated_at),
    body_omitted: Number(row.body_omitted ?? 0) === 1,
    attachments,
    materials,
  };
}

export const feedSortColumn = { newest: "source_updated_at", oldest: "source_updated_at", title: "title", source: "source_label", id: "item_id" } as const;

export function feedPageSelection(page: FeedItemPage, keepInUnread?: string): { where: string; values: (string | number)[]; order: string } {
  const clauses: string[] = [], values: (string | number)[] = [];
  const add = (sql: string, value: string | number) => { clauses.push(sql); values.push(value); };
  if (page.item_id) add("item_id = ?", page.item_id);
  if (page.source_id === "other") clauses.push("(source_id IS NULL OR source_id NOT IN (SELECT source_id FROM feed_sources WHERE COALESCE(json_extract(config_json, '$._molis_work_lifecycle.deleted_at'), '') = ''))");
  else if (page.source_id) add("source_id = ?", page.source_id);
  if (page.after_id) add("item_id > ?", page.after_id);
  if (page.status === "active") add("disposition <> ?", "archived");
  else if (page.status && page.status !== "all") add("disposition = ?", page.status);
  if (page.unread && keepInUnread) add("(read_at IS NULL OR item_id = ?)", keepInUnread);
  else if (page.unread === true) clauses.push("read_at IS NULL");
  else if (page.unread === false) clauses.push("read_at IS NOT NULL");
  if (page.since) add("coalesce(source_updated_at, source_created_at, imported_at) >= ?", new Date(page.since).toISOString());
  if (page.provider) add("provider = ?", page.provider);
  if (page.source_label) add("COALESCE(NULLIF(source_label, ''), source_kind) = ?", page.source_label);
  if (page.search) {
    const matches = "instr(lower(title || ' ' || summary || ' ' || source_label), lower(?)) > 0";
    if (page.matchingSourceIds?.length) {
      clauses.push("(" + matches + " OR source_id IN (SELECT value FROM json_each(?)))");
      values.push(page.search, JSON.stringify(page.matchingSourceIds));
    } else add(matches, page.search);
  }
  const sort = page.sort ?? "newest", key = feedSortColumn[sort];
  const column = key === "source_updated_at" ? "coalesce(source_updated_at, source_created_at, imported_at)" : key;
  if (page.cursor != null) {
    const [value, id] = cursorPair(page.cursor);
    clauses.push(`(${column} ${sort === "newest" ? "<" : ">"} ? OR (${column} = ? AND item_id > ?))`);
    values.push(value, value, id);
  }
  return { where: clauses.length ? " WHERE " + clauses.join(" AND ") : "", values, order: `${column}${sort === "newest" ? " DESC" : ""}, item_id` };
}

function goalScope(projectId: string): ContextScope {
  return { kind: "personal", id: projectId };
}

function goalRef(projectId: string, kind: "feed_item" | "goal", id: string): ObjectRef {
  return { module: "plugins", plugin_id: kind === "feed_item" ? FEED_PLUGIN_ID : GOALS_PLUGIN_ID, object_type: kind, id, version: null, scope: goalScope(projectId) };
}

export function createGoalLinks(ledger: FeedLedgerPort) {
  const key = (itemId: string) => `feed.goal:${itemId}`;
  const list = (projectId: string, itemIds?: readonly string[]): Map<string, string> => {
    // Context Ledger accepts up to 200 exact keys per read.
    if (itemIds && itemIds.length > 200) {
      const links = new Map<string, string>();
      for (let start = 0; start < itemIds.length; start += 200) {
        for (const [id, goal] of list(projectId, itemIds.slice(start, start + 200))) links.set(id, goal);
      }
      return links;
    }
    return new Map(ledger.list(projectId, { type: "feed.goal", ...(itemIds ? { keys: itemIds.map(key) } : {}) })
      .map((edge) => [edge.source.id, edge.target.id]));
  };
  return {
    get: (projectId: string, itemId: string): string | null => ledger.get(projectId, key(itemId))?.target.id ?? null,
    list,
    find: (projectId: string, goalId: string): string[] =>
      ledger.list(projectId, { type: "feed.goal", target: goalRef(projectId, "goal", goalId) }).map((edge) => edge.source.id),
    set: (projectId: string, itemId: string, goalId: string, at: string): void => {
      ledger.put(projectId, {
        key: key(itemId), type: "feed.goal", source: goalRef(projectId, "feed_item", itemId),
        target: goalRef(projectId, "goal", goalId), cause: "feed.link_goal", recorded_at: at,
      });
    },
    remove: (projectId: string, itemId: string): void => {
      ledger.remove(projectId, key(itemId), "feed.item_deleted");
    },
  };
}
export type FeedGoalLinks = ReturnType<typeof createGoalLinks>;

const REPLICA_DISPOSITIONS = ["inbox", "saved", "promoted", "archived"];
const REPLICA_EVIDENCE = /^molis-work-evidence\/sha256\/[a-f0-9]{64}$/;
const REPLICA_RESEARCH_REF = /^research:\S+$/;
const ITEM_COLUMNS = "item_id source_id signal_id signal_revision kind title summary body source_kind source_label provider external_id url origin_status priority tags_json author disposition ignored_from ignored_attention_json body_omitted read_at revision source_created_at source_updated_at imported_at updated_at".split(" ");
const MATERIAL_COLUMNS = "material_id item_id canonical_url title source_name published_at preview content_hash content_ref content_available content_type character_count captured_at provenance_json imported_at updated_at".split(" ");
const ATTACHMENT_COLUMNS = "item_id attachment_id position name media_type byte_length".split(" ");
const isReplicaDate = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v));
const isReplicaId = (v: unknown) => typeof v === "string" && !!v.trim();
const isNullableText = (v: unknown) => v === null || typeof v === "string";
const validContentRef = (ref: string) => REPLICA_EVIDENCE.test(ref) || REPLICA_RESEARCH_REF.test(ref);

function invalidReplica(): never {
  throw feedErrors.request_invalid("Invalid replicated Feed item, material, state or history", { key: "common.error.invalid" });
}
function assertJsonObject(value: unknown): void {
  const parsed = JSON.parse(String(value));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) invalidReplica();
}
function assertStringFields(row: ProjectReplicaRow, keys: readonly string[]): void {
  if (keys.some(k => typeof row[k] !== "string")) invalidReplica();
}
function assertIgnoredShape(row: ProjectReplicaRow): void {
  if (row.disposition !== "archived") return;
  if (row.ignored_from !== null && !["inbox", "saved", "promoted"].includes(String(row.ignored_from))) invalidReplica();
  const kept: unknown = JSON.parse(String(row.ignored_attention_json));
  if (!Array.isArray(kept)) invalidReplica();
  for (const entry of kept) {
    const obj = entry as Record<string, unknown>;
    if (!obj || typeof obj !== "object" || Array.isArray(obj) || !isReplicaId(obj.entry_id) || !isReplicaId(obj.reason) || !["open", "in_progress"].includes(String(obj.status)) || !obj.detail || typeof obj.detail !== "object" || Array.isArray(obj.detail)) invalidReplica();
  }
}
function validateFeedReplica(rows: ProjectReplicaRows): void {
  const items = new Map<string, ProjectReplicaRow>(), dedupe = new Set<string>(), signals = new Set<string>();
  for (const row of rows.feed_items!) {
    assertStringFields(row, ["kind", "title", "summary", "source_kind", "source_label", "origin_status", "priority"]);
    if (!FEED_ITEM_PROVIDERS.includes(row.provider as FeedItemProvider)) invalidReplica();
    if (!isReplicaId(row.item_id) || items.has(String(row.item_id)) || !REPLICA_DISPOSITIONS.includes(String(row.disposition)) || !Number.isSafeInteger(row.revision) || Number(row.revision) < 1
      || ![0, 1].includes(row.body_omitted as number) || ["source_id", "signal_id", "body", "external_id", "url", "author"].some(k => !isNullableText(row[k]))
      || ["source_created_at", "source_updated_at"].some(k => row[k] !== null && !isReplicaDate(row[k]))
      || ["imported_at", "updated_at"].some(k => !isReplicaDate(row[k])) || (row.read_at !== null && !isReplicaDate(row.read_at))) invalidReplica();
    if (row.signal_id === null ? row.signal_revision !== null : !Number.isSafeInteger(row.signal_revision) || Number(row.signal_revision) < 1) invalidReplica();
    const tags: unknown = JSON.parse(String(row.tags_json));
    if (!Array.isArray(tags) || tags.some(v => typeof v !== "string")) invalidReplica();
    assertIgnoredShape(row);
    if (row.source_id !== null && row.external_id !== null) {
      const key = JSON.stringify([row.source_id, row.external_id]);
      if (dedupe.has(key)) invalidReplica();
      dedupe.add(key);
    }
    if (row.signal_id !== null) {
      if (signals.has(String(row.signal_id))) invalidReplica();
      signals.add(String(row.signal_id));
    }
    items.set(String(row.item_id), row);
  }
  for (const row of rows.feed_materials!) {
    assertStringFields(row, ["title", "source_name", "preview"]);
    if (!isReplicaId(row.material_id) || !items.has(String(row.item_id)) || ["canonical_url", "content_hash", "content_ref", "content_type"].some(k => !isNullableText(row[k]))
      || !isReplicaDate(row.imported_at) || !isReplicaDate(row.updated_at) || ["published_at", "captured_at"].some(k => row[k] !== null && !isReplicaDate(row[k]))
      || ![0, 1].includes(row.content_available as number) || (row.character_count !== null && (!Number.isSafeInteger(row.character_count) || Number(row.character_count) < 0))) invalidReplica();
    if ((row.content_ref !== null && !validContentRef(String(row.content_ref))) || (row.content_available === 1 && row.content_ref === null)) invalidReplica();
    assertJsonObject(row.provenance_json);
  }
  for (const row of rows.feed_attachments!) {
    if (!items.has(String(row.item_id)) || !isReplicaId(row.attachment_id) || !isReplicaId(row.name) || !isReplicaId(row.media_type) || !Number.isSafeInteger(row.position)
      || (row.byte_length !== null && (!Number.isSafeInteger(row.byte_length) || Number(row.byte_length) < 0))) invalidReplica();
  }
  const events = ["created", "updated", "read", "restored", "saved", "promoted", "archived", "inbox", "deleted"].map(v => `feed_item.${v}`);
  for (const row of rows.feed_item_events!) {
    if (!isReplicaId(row.event_id) || !isReplicaId(row.item_id) || !events.includes(String(row.type)) || !isReplicaDate(row.at)) invalidReplica();
    assertJsonObject(row.payload_json);
  }
}

/** A message is one record: with the signal it came from when it has one, so both keep the same key as the pull that brought them. */
const OF_ITEM = { table: "feed_items", column: "item_id", key: "item_id" };
/** What the person did with a message; the other events only say it was fetched or looked at. */
const DECIDED = new Set(["saved", "promoted", "archived", "inbox", "restored"].map(type => `feed_item.${type}`));
const DECISION_COLUMNS = ["disposition", "ignored_from", "ignored_attention_json"] as const;
const text = (value: unknown) => String(value ?? "");
const earliest = (...values: ProjectReplicaRow[string][]) => values.filter(value => value !== null).sort()[0] ?? null;

/**
 * One message changed on two devices before either heard of the other. Each one's events say what it did that the other has not seen: both
 * pulled it, or one read it while the other saved it, and nothing is lost by joining them. Where both decided and not alike, the person
 * chooses. Neither side is "mine" in here: the two devices have to come to the same rows.
 */
function mergeFeedRecord(a: ProjectReplicaRows, b: ProjectReplicaRows): ProjectReplicaRows | null {
  const left = a.feed_items![0], right = b.feed_items![0];
  if (!left || !right) return left ? a : b;
  if (left.item_id !== right.item_id) return null;
  const eventsOf = (rows: ProjectReplicaRows) => new Map(rows.feed_item_events!.map(row => [row.event_id, row]));
  const [seenA, seenB] = [eventsOf(a), eventsOf(b)];
  const decided = (events: typeof seenA, other: typeof seenA) => [...events.values()].some(row => !other.has(row.event_id) && DECIDED.has(text(row.type)));
  const byA = decided(seenA, seenB), byB = decided(seenB, seenA);
  if (left.disposition !== right.disposition && byA === byB) return null;
  // Decided alike, what was there before (`ignored_*`) may still differ: either will do, as long as both devices take the same.
  const before = (row: ProjectReplicaRow) => JSON.stringify(DECISION_COLUMNS.map(column => row[column]));
  const decision = byA === byB ? before(left) <= before(right) ? left : right : byA ? left : right;
  // The words are the latest fetched: the newer signal revision, then the later import or update.
  const fetched = (row: ProjectReplicaRow, events: typeof seenA) => [text(Number(row.signal_revision ?? 0)).padStart(16, "0"),
    text([...events.values()].filter(event => event.type === "feed_item.updated" || event.type === "feed_item.created").map(event => event.at).sort().at(-1)),
    JSON.stringify(ITEM_COLUMNS.map(column => row[column]))].join("\u0000");
  const latest = fetched(left, seenA) >= fetched(right, seenB) ? a : b, words = latest.feed_items![0]!;
  const item: ProjectReplicaRow = { ...words, ...Object.fromEntries(DECISION_COLUMNS.map(column => [column, decision[column]!])),
    read_at: earliest(left.read_at!, right.read_at!), revision: Math.max(Number(left.revision), Number(right.revision)),
    imported_at: earliest(left.imported_at!, right.imported_at!), updated_at: [text(left.updated_at), text(right.updated_at)].sort()[1]! };
  const materials = new Map<unknown, ProjectReplicaRow>();
  for (const row of [...a.feed_materials!, ...b.feed_materials!]) {
    const held = materials.get(row.material_id);
    if (!held) { materials.set(row.material_id, row); continue; }
    const [older, newer] = [held, row].sort((x, y) => text(x.updated_at).localeCompare(text(y.updated_at)) || JSON.stringify(x).localeCompare(JSON.stringify(y))) as [ProjectReplicaRow, ProjectReplicaRow];
    // As when a pull refreshes it: an original that was kept once stays.
    materials.set(row.material_id, newer.content_available === 1 || older.content_available !== 1 ? newer : { ...newer, content_available: 1, content_ref: older.content_ref! });
  }
  const created = [...seenA.values(), ...seenB.values()].filter(row => row.type === "feed_item.created").sort((x, y) => text(x.at).localeCompare(text(y.at)) || text(x.event_id).localeCompare(text(y.event_id)))[0];
  const events = [...new Map([...seenA, ...seenB]).values()].filter(row => row.type !== "feed_item.created" || row.event_id === created!.event_id);
  return { feed_items: [item], feed_materials: [...materials.values()], feed_attachments: latest.feed_attachments!, feed_item_events: events };
}

/** Only saved messages/materials/dispositions and fixed history. */
export function feedContentReplicationDefinition(): ProjectReplicaDefinition {
  return {
    id: FEED_CONTENT_REPLICA_ID,
    assetKind: "project_feed",
    tables: [
      { name: "feed_items", columns: ITEM_COLUMNS, keys: ["item_id"], record: ["signal_id", "item_id"] },
      { name: "feed_materials", columns: MATERIAL_COLUMNS, keys: ["material_id"], parent: OF_ITEM },
      { name: "feed_attachments", columns: ATTACHMENT_COLUMNS, keys: ["item_id", "attachment_id"], parent: OF_ITEM },
      { name: "feed_item_events", columns: "event_id item_id type payload_json at".split(" "), keys: ["event_id"], parent: OF_ITEM },
    ],
    journalTypes: [],
    receiptOperations: [],
    sequenceFields: [],
    validate: validateFeedReplica,
    merge: mergeFeedRecord,
    contentRefs(rows) {
      return [...new Set(rows.feed_materials!.flatMap(r => typeof r.content_ref === "string" && REPLICA_EVIDENCE.test(r.content_ref) ? [r.content_ref] : []))].sort();
    },
    restore(rows, local) {
      const previous = new Map(local.feed_items!.map(r => [r.item_id, r]));
      return {
        ...rows,
        feed_items: rows.feed_items!
          .map(r => r.disposition === "archived" ? r : { ...r, ignored_from: null, ignored_attention_json: "[]" })
          .map(r => {
            const old = previous.get(r.item_id);
            if (!old) return r;
            const revision = Math.max(Number(r.revision), Number(old.revision) + 1);
            if (!Number.isSafeInteger(revision)) invalidReplica();
            return { ...r, revision };
          }),
      };
    },
  };
}
