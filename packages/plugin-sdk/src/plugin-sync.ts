import type { SyncAggregateDeclaration, SyncAggregateDefinition, SyncTrackedTable, SyncKeyPart, SyncSectionDefinition, SyncSectionTable, SyncSectionsDefinition, SyncSectionsDeclaration, SyncApprovalOutcomeDeclaration, SyncSubjectDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { syncError } from "./sync-errors.js";
import type { ProjectReplicaDefinition } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { PluginSyncDeclaration, PluginSyncCollection } from "@molis-ai/molis-work-contracts/platform/plugin";

function failSchema(): never { throw syncError('invalid', 'sync.schema_declaration_invalid'); }

const id = (v: unknown) => typeof v === 'string' && /^[a-z][a-z0-9_]*$/u.test(v);

function row(v: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !keys.includes(k))) failSchema();
  return v as Record<string, unknown>;
}

function list(v: unknown): unknown[] { if (!Array.isArray(v) || !v.length || v.length > 100) failSchema(); return v; }

function ids(v: unknown): void { if (list(v).some(x => !id(x))) failSchema(); }

export function parseSyncTracking(value: unknown): readonly SyncTrackedTable[] {
  for (const input of list(value)) {
    const entry = row(input,['table','key','lookup','where','revision','updateAny','existsAny']); if (!id(entry.table)) failSchema();
    for (const inputPart of list(entry.key)) {
      const part = row(inputPart,['column','literal','scope','first']); if (Object.keys(part).length !== 1) failSchema();
      if ('first' in part) { ids(part.first); continue; }
      if ('column' in part ? !id(part.column) : 'scope' in part ? part.scope !== 'projectId' : !(part.literal === null || typeof part.literal === 'string' || typeof part.literal === 'number' && Number.isFinite(part.literal))) failSchema();
    }
    if(entry.existsAny!==undefined)for(const inputRelation of list(entry.existsAny)){
      const relation=row(inputRelation,['table','match']);if(!id(relation.table))failSchema();
      // An empty match is any row of that table: the platform allows it only where neither table has a partition column (batch 109-1).
      if(!Array.isArray(relation.match)||relation.match.length>100)failSchema();
      for(const inputPair of relation.match){const pair=row(inputPair,['column','rowColumn']);if(!id(pair.column)||!id(pair.rowColumn))failSchema();}
    }
    if (entry.lookup !== undefined) {
      const lookup = row(entry.lookup,['table','match']); if (!id(lookup.table)) failSchema();
      for (const inputPair of list(lookup.match)) { const pair = row(inputPair,['column','rowColumn']); if (!id(pair.column) || !id(pair.rowColumn)) failSchema(); }
    }
    if (entry.where !== undefined) for (const inputFilter of list(entry.where)) {
      const filter = row(inputFilter,['column','op','value']); if (!id(filter.column) || typeof filter.op !== 'string' || !['eq','gt'].includes(filter.op)) failSchema();
      const value = filter.value;
      if (!(value === null || typeof value === 'string' || typeof value === 'number' && Number.isFinite(value) || typeof value === 'object' && value !== null && row(value,['actorId']).actorId === true)) failSchema();
    }
    if (entry.updateAny !== undefined) for (const inputBranch of list(entry.updateAny)) {
      const branch=row(inputBranch,['changed','where']); ids(branch.changed);
      if(branch.where!==undefined)for(const inputFilter of list(branch.where)){
        const filter=row(inputFilter,['column','op','values']);if(!id(filter.column)||typeof filter.op!=='string'||!['in','not-null'].includes(filter.op))failSchema();
        if(filter.op==='in'){if(list(filter.values).some(value=>typeof value!=='string'||value.length>200))failSchema();}
        else if(filter.values!==undefined)failSchema();
      }
    }
    if (entry.revision !== undefined) {
      const revision = row(entry.revision,['table','key','column','rowColumn']); if (!id(revision.table) || !id(revision.column) || !id(revision.rowColumn)) failSchema();
      for (const inputPair of list(revision.key)) { const pair = row(inputPair,['column','rowColumn']); if (!id(pair.column) || !id(pair.rowColumn)) failSchema(); }
    }
  }
  return structuredClone(value) as readonly SyncTrackedTable[];
}

export function parseSyncAggregates(value: unknown): readonly SyncAggregateDeclaration[] {
  for (const input of list(value)) {
    const entry = row(input,['kind','table','columns','children','versionColumn','timestampVersionColumn','busyColumn']);
    if (!id(entry.kind) || !id(entry.table)) failSchema(); ids(entry.columns);
    for (const key of ['versionColumn','timestampVersionColumn','busyColumn']) if (entry[key] !== undefined && !id(entry[key])) failSchema();
    if (!Array.isArray(entry.children) || entry.children.length > 100) failSchema();
    for (const inputChild of entry.children) {
      const child = row(inputChild,['table','parent','columns','orderBy','identityColumns']); if (!id(child.table) || !id(child.parent) || typeof child.orderBy !== 'string' || !child.orderBy.split(',').every(term => /^\s*[a-z][a-z0-9_]*(?:\s+(?:ASC|DESC))?\s*$/iu.test(term))) failSchema();
      ids(child.columns); if (child.identityColumns !== undefined) ids(child.identityColumns);
    }
  }
  return structuredClone(value) as readonly SyncAggregateDeclaration[];
}

/** Strip executable callbacks; the declaration is serialized into the Manifest before any library opens. */
export function syncAggregateDeclaration(definitions: readonly SyncAggregateDefinition[]): readonly SyncAggregateDeclaration[] {
  return parseSyncAggregates(definitions.map(({validate: _validate, dependencies: _dependencies, copy: _copy, ...declaration}) => declaration));
}

/** Convert an owner's row projection into data-only relations; arbitrary predicates never enter the public service. */
export function syncSection(definition: ProjectReplicaDefinition): SyncSectionDefinition {
  const tables: SyncSectionTable[] = definition.tables.map(table => {
    let parent: SyncSectionTable['parent'] = table.parent;
    if (table.where) {
      const match = /^([a-z_]+) IN \(SELECT ([a-z_]+) FROM ([a-z_]+) WHERE project_id=\?\)$/u.exec(table.where);
      if (!match) throw syncError('invalid', 'sync.section_ownership_missing');
      parent = { column: match[1]!, key: match[2]!, table: match[3]! };
    }
    return { name: table.name, columns: [...table.columns], keys: [...table.keys], ...(table.keepRoot ? {keepRoot:true} : {}),
      ...(table.projectColumn ? { projectColumn: table.projectColumn } : {}), ...(parent ? {parent} : {}), ...(table.record ? {record:[...table.record]} : {}) };
  });
  return { id: definition.id, tables, journalTypes: [...definition.journalTypes], receiptOperations: [...definition.receiptOperations], sequenceFields: [...definition.sequenceFields],
    validate: definition.validate, ...(definition.beforeClear ? {beforeClear:definition.beforeClear} : {}), ...(definition.project ? {project:definition.project} : {}), ...(definition.restore ? {restore:definition.restore} : {}), ...(definition.merge ? {merge:definition.merge} : {}), ...(definition.contentRefs ? {contentRefs:definition.contentRefs} : {}) };
}

export function syncSectionsDeclaration(definition: SyncSectionsDefinition): SyncSectionsDeclaration {
  return {kind:definition.kind, platform:[...definition.platform], journal:definition.journal, ...(definition.per_record?{per_record:true as const}:{}), ...(definition.journalIgnoredTypes?{journalIgnoredTypes:[...definition.journalIgnoredTypes]}:{}),
    business:definition.business.map(({validate:_validate,project:_project,restore:_restore,merge:_merge,contentRefs:_refs,beforeClear:_clear,...declaration}) => structuredClone(declaration))};
}

export function syncSectionsTracking(definition: SyncSectionsDeclaration): readonly SyncTrackedTable[] {
  if (definition.per_record) return recordSectionsTracking(definition);
  return definition.business.flatMap(owner => owner.tables.map(table => {
    const column = table.parent?.projectColumn ?? table.projectColumn ?? 'project_id';
    // A table without a partition column holds only its library's partition (U3); the platform binds it.
    const partition: SyncKeyPart = table.parent || table.columns.includes(column) ? {column} : {scope:'projectId'};
    const ownProject = table.projectColumn ?? 'project_id';
    return {table:table.name, key:[partition,{literal:definition.kind},partition],
      ...(table.parent ? { lookup: {table:table.parent.table, match:[{column:table.parent.key,rowColumn:table.parent.column},
        ...(table.columns.includes(ownProject) ? [{column, rowColumn:ownProject}] : [])]} } : {})};
  }));
}

/** Every row marks the one record it belongs to; a child whose parent went with it is marked by the parent's own row. */
function recordSectionsTracking(definition: SyncSectionsDeclaration): readonly SyncTrackedTable[] {
  const tables = definition.business.flatMap(owner => owner.tables), rooted = new Map(tables.map(table => [table.name, table.record]));
  const key = (record: readonly string[] | undefined): readonly SyncKeyPart[] => [{scope:'projectId'},{literal:definition.kind},{first:record ?? failSchema()}];
  return tables.map(table => table.parent
    ? {table:table.name, key:key(rooted.get(table.parent.table)), lookup:{table:table.parent.table, match:[{column:table.parent.key,rowColumn:table.parent.column}]}}
    : {table:table.name, key:key(table.record)});
}

const JOURNAL_TYPE_PATTERN = /^[a-z][a-z0-9_.]*%?$/u;

const RECEIPT_OPERATION_PATTERN = /^[a-z][a-z0-9_.]*$/u;

const SEQUENCE_FIELD_PATTERN = /^[a-z][a-z0-9_]*$/u;

const JOURNAL_IGNORED_PATTERN = /^[a-z][a-z0-9_.]*$/u;

export function parseSyncSections(input: unknown): SyncSectionsDeclaration {
  function fail(): never { throw syncError('invalid','sync.section_declaration_invalid'); }
  const object=(value:unknown,keys:readonly string[]):Record<string,unknown>=>{if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))fail();return value as Record<string,unknown>;};
  const list=(value:unknown):unknown[]=>{if(!Array.isArray(value))fail();return value;};
  const names=(value:unknown)=>{for(const name of list(value))if(typeof name!=='string'||!name||name.length>200)fail();};
  const matching=(value:unknown,pattern:RegExp)=>{for(const name of list(value))if(typeof name!=='string'||!name||name.length>200||!pattern.test(name))fail();};
  const value=object(input,['kind','business','platform','journal','journalIgnoredTypes','per_record']);
  if(typeof value.kind!=='string'||!/^[a-z][a-z0-9_]*$/u.test(value.kind)||typeof value.journal!=='boolean')fail();
  if(list(value.platform).some(p=>p!=='relation-edges'))fail();
  if(value.journalIgnoredTypes!==undefined)matching(value.journalIgnoredTypes,JOURNAL_IGNORED_PATTERN);
  if(value.per_record!==undefined&&value.per_record!==true)fail();
  const business=list(value.business);if(!business.length&&!list(value.platform).length)fail();
  for(const item of business){const section=object(item,['id','tables','journalTypes','receiptOperations','sequenceFields']);if(typeof section.id!=='string')fail();
    matching(section.journalTypes,JOURNAL_TYPE_PATTERN);
    matching(section.receiptOperations,RECEIPT_OPERATION_PATTERN);
    matching(section.sequenceFields,SEQUENCE_FIELD_PATTERN);
    for(const item of list(section.tables)){const table=object(item,['name','columns','keys','keepRoot','projectColumn','parent','record']);if(typeof table.name!=='string')fail();names(table.columns);names(table.keys);
      if(table.keepRoot!==undefined&&typeof table.keepRoot!=='boolean')fail();if(table.projectColumn!==undefined&&typeof table.projectColumn!=='string')fail();
      if(table.record!==undefined){names(table.record);if(!list(table.record).length)fail();}
      if(table.parent!==undefined){const parent=object(table.parent,['table','column','key','projectColumn']);for(const key of ['table','column','key'])if(typeof parent[key]!=='string')fail();}
    }
  }
  return structuredClone(input) as SyncSectionsDeclaration;
}

function parseSyncSubjects(value: unknown): readonly SyncSubjectDeclaration[] {
  return Object.freeze(list(value).map(input => {
    const subject = row(input, ["kind", "table", "id", "record", "state", "revision", "gone", "parts"]);
    if (typeof subject.kind !== "string" || !subject.kind || subject.kind.length > 200 || !id(subject.table) || !id(subject.id) || subject.revision !== undefined && !id(subject.revision)) failSchema();
    if (subject.state !== undefined && !id(subject.state)) { const { table, of, column } = row(subject.state, ["table", "of", "column"]); if (!id(table) || !id(of) || !id(column)) failSchema(); }
    if (subject.gone !== undefined) {
      const { column, is, at } = row(subject.gone, ["column", "is", "at"]);
      if (!id(column) || is !== undefined && (at !== undefined || list(is).some(word => typeof word !== "string" || !word)) || at !== undefined && !(typeof at === "string" && /^(?:\/[^/]{1,200})+$/u.test(at))) failSchema();
    }
    if (subject.record !== undefined && subject.record !== "all") ids(subject.record);
    if (subject.parts !== undefined) for (const part of list(subject.parts)) { const { table, of } = row(part, ["table", "of"]); if (!id(table) || !id(of)) failSchema(); }
    return Object.freeze(structuredClone(subject)) as unknown as SyncSubjectDeclaration;
  }));
}

/** The declaration's fields. Anything else is ignored at install and named by `manifestAdvisories`. */
export const SYNC_DECLARATION_FIELDS = { protocol_version: true, collections: true } satisfies Record<keyof PluginSyncDeclaration, true>;

export const SYNC_COLLECTION_FIELDS = { id: true, title: true, history_preview: true, schema_version: true, requires: true, tracking: true,
  sections: true, aggregates: true, approval_outcomes: true, subjects: true, adapter: true, owner_document: true, private_document: true } satisfies Record<keyof PluginSyncCollection, true>;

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
    || !object.collections.length) fail("sync.collection_count_invalid");
  const ids = new Set<string>();
  const collections = object.collections.map((item): PluginSyncCollection => {
    const row = syncRecord(item);
    if (typeof row.id !== "string" || !/^[a-z][a-z0-9._-]{0,79}$/.test(row.id)
      || ids.has(row.id) || typeof row.title !== "string" || !row.title.trim() || row.title.length > 100
      || !Number.isSafeInteger(row.schema_version) || Number(row.schema_version) < 1
      || !Array.isArray(row.requires)
      || row.requires.some(id => typeof id !== "string") || new Set(row.requires).size !== row.requires.length) {
      fail("sync.collection_declaration_invalid");
    }
    if (row.history_preview !== undefined && row.history_preview !== "document" && row.history_preview !== "slides")
      fail("sync.collection_declaration_invalid");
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
      ...(row.history_preview ? { history_preview: row.history_preview } : {}),
      ...(adapter ? {adapter} : {}),
      ...(document ? {private_document: Object.freeze({storage_key: String(document.storage_key), records: String(document.records)})} : {}),
      ...(typeof row.owner_document === "string" ? {owner_document: row.owner_document} : {}),
      ...(sections ? {sections} : {}),
      ...(row.tracking !== undefined ? {tracking: parseSyncTracking(row.tracking)} : {}),
      ...(row.aggregates !== undefined ? {aggregates: parseSyncAggregates(row.aggregates)} : {}),
      ...(row.approval_outcomes !== undefined ? {approval_outcomes: parseApprovalOutcomes(row.approval_outcomes, sections)} : {}),
      ...(row.subjects !== undefined ? {subjects: parseSyncSubjects(row.subjects)} : {}),
    });
  });
  const result = Object.freeze({ protocol_version: 1, collections: Object.freeze(collections) });
  // Validate every node, including currently unselected collections.
  assertDependencies(result.collections);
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

function assertDependencies(collections: PluginSyncDeclaration["collections"]): void {
  const byId = new Map(collections.map(item => [item.id, item]));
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
  for (const { id } of collections) visit(id);
}

function syncRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("sync.declaration_object_required");
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) fail("sync.declaration_field_unknown");
}

function fail(reason: `sync.${string}`, details?: {collection_id: string}): never { throw syncError("invalid", reason, details); }
