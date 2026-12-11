import { parseSyncSections } from "./sync-sections.js";
import { parseSyncTracking, parseSyncAggregates } from './sync-schema.js';
import type { PluginSyncDeclaration, PluginSyncCollection } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SyncApprovalOutcomeDeclaration, SyncSectionsDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { syncError } from "./sync-errors.js";

/** The declaration's fields. Anything else is ignored at install and named by `manifestAdvisories`. */
export const SYNC_DECLARATION_FIELDS = { protocol_version: true, collections: true } satisfies Record<keyof PluginSyncDeclaration, true>;
export const SYNC_COLLECTION_FIELDS = { id: true, title: true, schema_version: true, requires: true, tracking: true,
  sections: true, aggregates: true, approval_outcomes: true, adapter: true, owner_document: true, private_document: true } satisfies Record<keyof PluginSyncCollection, true>;

/** The author's declaration with unknown keys removed at the top level and in each collection; known values are kept as written. */
export function knownPluginSyncFields(value: PluginSyncDeclaration): PluginSyncDeclaration {
  return { ...pick(value, SYNC_DECLARATION_FIELDS), collections: value.collections.map(row => pick(row, SYNC_COLLECTION_FIELDS)) };
}
function pick<T extends object>(row: T, fields: Record<keyof T, true>): T {
  const kept: Partial<T> = {};
  for (const key of Object.keys(fields) as (keyof T)[]) if (Object.hasOwn(row, key)) kept[key] = row[key];
  return kept as T;
}

/**
 * Reads the declaration's known fields and ignores any other key at the top level or in a collection (decision 70: no
 * strict-key lock, no install refusal on non-safety grounds). Malformed known fields still refuse, since they decide
 * whether sync is correct. Unknown keys are not copied into the result; `manifestAdvisories` names them for the author.
 */
export function parsePluginSyncDeclaration(value: unknown): PluginSyncDeclaration {
  const object = syncRecord(value);
  if (object.protocol_version !== 1 || !Array.isArray(object.collections)
    || !object.collections.length || object.collections.length > 100) fail("sync.collection_count_invalid");
  const ids = new Set<string>();
  const collections = object.collections.map((item): PluginSyncCollection => {
    const row = syncRecord(item);
    if (typeof row.id !== "string" || !/^[a-z][a-z0-9._-]{0,79}$/.test(row.id)
      || ids.has(row.id) || typeof row.title !== "string" || !row.title.trim() || row.title.length > 100
      || !Number.isSafeInteger(row.schema_version) || Number(row.schema_version) < 1
      || !Array.isArray(row.requires) || row.requires.length > 100
      || row.requires.some(id => typeof id !== "string") || new Set(row.requires).size !== row.requires.length) {
      fail("sync.collection_declaration_invalid");
    }
    ids.add(row.id);
    const sections = row.sections !== undefined ? parseSyncSections(row.sections) : undefined;
    const adapter = row.adapter === undefined ? undefined : parseAdapter(row.adapter);
    const document = row.private_document === undefined ? undefined : syncRecord(row.private_document);
    if (document && (typeof document.storage_key !== "string" || !document.storage_key || typeof document.records !== "string" || !document.records
      || adapter?.projection !== "owner" || adapter.availability !== "active" || adapter.local_copy || adapter.location
      || row.aggregates || sections || row.tracking)) fail("sync.collection_declaration_invalid");
    if (row.owner_document !== undefined) {
      if (typeof row.owner_document !== "string" || !row.owner_document || adapter?.projection !== "owner"
        || document || row.aggregates || sections || row.tracking || adapter.local_copy || adapter.location || adapter.availability)
        fail("sync.collection_declaration_invalid");
    } else if (adapter && !document && !(row.aggregates || sections || (adapter.projection === "owner" && row.tracking))) {
      fail("sync.collection_declaration_invalid");
    }
    return Object.freeze({
      id: row.id, title: row.title, schema_version: Number(row.schema_version), requires: Object.freeze([...row.requires]) as readonly string[],
      ...(adapter ? {adapter} : {}),
      ...(document ? {private_document: Object.freeze({storage_key: String(document.storage_key), records: String(document.records)})} : {}),
      ...(typeof row.owner_document === "string" ? {owner_document: row.owner_document} : {}),
      ...(sections ? {sections} : {}),
      ...(row.tracking !== undefined ? {tracking: parseSyncTracking(row.tracking)} : {}),
      ...(row.aggregates !== undefined ? {aggregates: parseSyncAggregates(row.aggregates)} : {}),
      ...(row.approval_outcomes !== undefined ? {approval_outcomes: parseApprovalOutcomes(row.approval_outcomes, sections)} : {}),
    });
  });
  const result = Object.freeze({ protocol_version: 1, collections: Object.freeze(collections) });
  // Validate every node, including currently unselected collections.
  expand(result, [...ids]);
  return result;
}

function parseAdapter(input: unknown): NonNullable<PluginSyncCollection["adapter"]> {
  const row = syncRecord(input);
  if (row.projection !== "declared" && row.projection !== "owner" || row.conflict !== "keep-both"
    || row.availability !== undefined && row.availability !== "active" && row.availability !== "passive"
    || row.local_copy !== undefined && row.local_copy !== true) fail("sync.collection_declaration_invalid");
  const location = row.location === undefined ? undefined : syncRecord(row.location);
  if (location && (typeof location.surface !== "string" || !location.surface || typeof location.project !== "boolean"
    || location.record !== undefined && (!Number.isSafeInteger(location.record) || Number(location.record) < 0)
    || location.item !== undefined && location.item !== true)) fail("sync.collection_declaration_invalid");
  return Object.freeze({ projection: row.projection, conflict: row.conflict, ...(row.availability ? {availability: row.availability} : {}),
    ...(row.local_copy ? {local_copy: true} : {}), ...(location ? {location: Object.freeze({surface: String(location.surface), project: location.project as boolean,
      ...(location.record !== undefined ? {record: Number(location.record)} : {}), ...(location.item ? {item: true as const} : {})})} : {}) });
}

/**
 * Approval outcomes name tables and columns of this collection's own business sections, one subject kind each, and the subjects' table
 * (44B). The platform reads and digests those rows itself.
 */
function parseApprovalOutcomes(value: unknown, sections: SyncSectionsDeclaration | undefined): readonly SyncApprovalOutcomeDeclaration[] {
  const invalid = () => fail("sync.approval_declaration_invalid");
  if (!sections || !Array.isArray(value) || !value.length || value.length > 20) invalid();
  const column = (section: unknown, table: unknown, name: unknown) => {
    const found = sections!.business.find(row => row.id === section)?.tables.find(row => row.name === table);
    if (typeof name !== "string" || !found?.columns.includes(name)) invalid();
    return found!;
  };
  const kinds = new Set<string>();
  return Object.freeze((value as unknown[]).map(item => {
    const row = syncRecord(item);
    exactKeys(row, ["subject_kind", "section", "table", "decision_column", "subject_column", "subjects"]);
    const subjects = syncRecord(row.subjects);
    exactKeys(subjects, ["section", "table", "column"]);
    if (typeof row.subject_kind !== "string" || !/^[a-z][a-z0-9-]{0,79}$/u.test(row.subject_kind) || kinds.has(row.subject_kind)) invalid();
    kinds.add(row.subject_kind as string);
    // No partition column is required: in a partition's own main database the platform reads the partition from `project_root` (batch 109-1).
    for (const name of [row.decision_column, row.subject_column]) column(row.section, row.table, name);
    column(subjects.section, subjects.table, subjects.column);
    return Object.freeze({ subject_kind: row.subject_kind as string, section: row.section as string, table: row.table as string,
      decision_column: row.decision_column as string, subject_column: row.subject_column as string,
      subjects: Object.freeze({ section: subjects.section as string, table: subjects.table as string, column: subjects.column as string }) });
  }));
}

/** Dependency closure only; never grants authority and never selects a new optional collection. */
export function expandPluginSyncSelection(declaration: PluginSyncDeclaration, selected: readonly string[]): readonly string[] {
  return expand(parsePluginSyncDeclaration(declaration), selected);
}

function expand(declaration: PluginSyncDeclaration, selected: readonly string[]): readonly string[] {
  const byId = new Map(declaration.collections.map(item => [item.id, item]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visit = (id: string) => {
    const item = byId.get(id);
    if (!item) fail("sync.collection_unknown", {collection_id:id});
    if (visiting.has(id)) fail("sync.dependency_cycle", {collection_id:id});
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of item.requires) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of selected) visit(id);
  return Object.freeze([...visited]);
}

function syncRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("sync.declaration_object_required");
  return value as Record<string, unknown>;
}
function exactKeys(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) fail("sync.declaration_field_unknown");
}
function fail(reason: `sync.${string}`, details?: {collection_id: string}): never { throw syncError("invalid", reason, details); }
