import {
  RELATION_EDGES_REPLICA_ID,
  type ContextEdge,
  type ContextHistoryReplication,
  type ContextScope,
  type ObjectRef,
} from "@molis-ai/molis-work-contracts/modules/context-ledger";
import type { ProjectReplicaDefinition, ProjectReplicaRows } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { isNonBlankText, isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { ContextLedgerRepository, ledgerErrors, sameRef, type ContextLedgerDatabase } from "./repository.js";

// ── replication.ts ──

const VALID_MODULES = new Set(['artifacts', 'private-work-context', 'projects', 'assistant', 'plugins', 'agent-host']);
const VALID_STATES = new Set(['active', 'removed']);

const validTimestamp = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));

function parseRef(raw: unknown): ObjectRef {
  if (typeof raw !== 'string') invalid();
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { invalid(); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) invalid();
  return parsed as ObjectRef;
}

const quoted = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const ownedBy = (row: string, column: "source_json" | "target_json", pluginId: string) =>
  `(json_extract(${row}${column},'$.module')='plugins' AND json_extract(${row}${column},'$.plugin_id')=${quoted(pluginId)})`;

/**
 * The relations that touch one plugin's own objects (`relation-edges` in that plugin's sync sections, batch 44 C6): an edge either end of
 * which is an object of `pluginId`, carried by its collection `kind`. Relations among other plugins' objects, or of private execution
 * context, stay with their owners.
 */
export function relationEdgesReplicationDefinition(kind: string, pluginId: string): ProjectReplicaDefinition {
  const touches = (row: string) => `(${ownedBy(row, 'source_json', pluginId)} OR ${ownedBy(row, 'target_json', pluginId)})`;
  return {
    id: RELATION_EDGES_REPLICA_ID,
    assetKind: kind,
    tables: [{ name: 'context_edges', columns: ['scope_kind', 'scope_id', 'edge_key', 'revision', 'relation_type', 'source_json', 'target_json', 'actor_id', 'cause', 'recorded_at', 'state'],
      keys: ['scope_kind', 'scope_id', 'edge_key', 'revision'], projectColumn: 'scope_id',
      journalCondition: `$row.scope_kind='personal' AND ${touches('$row.')}`,
      where: `scope_kind='personal' AND scope_id=? AND ${touches('')}` }],
    journalTypes: [], receiptOperations: [], sequenceFields: [], validate: (rows, projectId) => validateEdges(rows, projectId, pluginId),
  };
}

/** A trigger condition on `context_edges` (`NEW` or `OLD`) for the same edges, as a plugin's sync baseline marks them. */
export function relationEdgesTriggerCondition(row: 'NEW' | 'OLD', pluginId: string): string {
  return `${row}.scope_kind='personal' AND (${ownedBy(row + '.', 'source_json', pluginId)} OR ${ownedBy(row + '.', 'target_json', pluginId)})`;
}

/** The same edges by each end that is an object of `pluginId`: what one of its things is given, and what it hands over. */
export function relationEdgesByObject(db: Pick<ContextLedgerDatabase, 'prepare'>, pluginId: string): readonly { readonly object: ObjectRef; readonly edge: Readonly<Record<string, unknown>> }[] {
  const edges = db.prepare(`SELECT edge_key, revision, relation_type, source_json, target_json, state FROM context_edges
    WHERE scope_kind='personal' AND (${ownedBy('', 'source_json', pluginId)} OR ${ownedBy('', 'target_json', pluginId)})`).all() as Record<string, unknown>[];
  return edges.flatMap(edge => [edge.source_json, edge.target_json].map(parseRef).filter(({ module, plugin_id }) => module === 'plugins' && plugin_id === pluginId).map(object => ({ object, edge })));
}

function validateEdges(rows: ProjectReplicaRows, projectId: string, pluginId: string): void {
  const seen = new Map<string, { revision: number; relationType: string; source: ObjectRef }>();
  for (const row of rows.context_edges!) {
    if (row.scope_kind !== 'personal' || row.scope_id !== projectId
      || !isNonBlankText(row.edge_key) || !isNonBlankText(row.relation_type) || !isNonBlankText(row.actor_id) || !isNonBlankText(row.cause)
      || typeof row.state !== 'string' || !VALID_STATES.has(row.state) || !validTimestamp(row.recorded_at)) invalid();
    const source = parseRef(row.source_json);
    const target = parseRef(row.target_json);
    const refs = [source, target];
    if (!refs.some(ref => ref.module === 'plugins' && ref.plugin_id === pluginId)) invalid();
    for (const ref of refs) {
      if (!VALID_MODULES.has(ref.module)
        || typeof ref.id !== 'string' || !ref.id.trim() || ref.scope?.kind !== 'personal' || ref.scope.id !== projectId
        || (ref.project_id != null && ref.project_id !== projectId)
        || (ref.plugin_id !== undefined && (ref.module !== 'plugins' || typeof ref.plugin_id !== 'string' || !ref.plugin_id.trim()))
        || (ref.version !== null && (!Number.isSafeInteger(ref.version) || ref.version < 1))
        || (ref.module === 'artifacts' && (ref.version !== null || !isUuid(ref.id)))) invalid();
    }
    const edgeKey = row.edge_key;
    const previous = seen.get(edgeKey);
    const last = previous?.revision ?? 0;
    if (!Number.isSafeInteger(row.revision) || row.revision !== last + 1) invalid();
    if (previous && (row.relation_type !== previous.relationType || !sameRef(source, previous.source))) invalid();
    seen.set(edgeKey, { revision: Number(row.revision), relationType: row.relation_type, source });
  }
}

function invalid(): never {
  throw ledgerErrors.replica_invalid('Invalid scope or version in a replicated relation', { key: 'common.error.invalid' });
}

// ── history-replication.ts ──

export interface ContextHistoryReplicationOptions {
  scope: ContextScope;
  sourceModule: ObjectRef['module'];
  /** Trusted semantic owner chooses the only relations and target kinds which may cross devices. */
  relations: Readonly<Record<string, { sourceType?: string; targetModule: ObjectRef['module']; targetType?: string }>>;
  authorize(): void;
}

const HISTORY_VALID_MODULES = new Set(['artifacts', 'private-work-context', 'projects', 'assistant', 'plugins']);

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) {
    throw ledgerErrors.invalid_reference('Invalid fields in a synced reference', { key: 'common.error.invalid' });
  }
  const known: Record<string, unknown> = {};
  for (const key of keys) if (Object.hasOwn(value, key)) known[key] = value[key];
  return known;
}

const historyText = (value: unknown): value is string => isNonBlankText(value) && value.length <= 1000;

function reference(input: unknown, scope: ContextScope): ObjectRef {
  const ref = record(input, ['module', 'id', 'version', 'revision', 'scope', 'project_id', 'object_type', 'plugin_id']);
  const s = record(ref.scope, ['kind', 'id']);
  if (!HISTORY_VALID_MODULES.has(String(ref.module)) || !historyText(ref.id)
    || (ref.plugin_id !== undefined && (ref.module !== 'plugins' || !historyText(ref.plugin_id)))
    || s.kind !== scope.kind || s.id !== scope.id || (ref.version !== null && (!Number.isSafeInteger(ref.version) || Number(ref.version) < 1))
    || (ref.module === 'artifacts' && (ref.version !== null || !isUuid(ref.id))) || (ref.revision !== undefined && !historyText(ref.revision))
    || (ref.project_id !== undefined && ref.project_id !== null && !historyText(ref.project_id)) || (ref.object_type !== undefined && !historyText(ref.object_type))) {
    throw ledgerErrors.invalid_reference('Invalid scope or version in a synced reference', { key: 'common.error.invalid' });
  }
  return input as ObjectRef;
}

/** Sole Ledger writer for passive replicated histories. No normal command replay, no inferred references. */
export function createContextHistoryReplication(db: ContextLedgerDatabase, options: ContextHistoryReplicationOptions): ContextHistoryReplication {
  const repository = new ContextLedgerRepository(db);
  const types = Object.keys(options.relations);
  if (!types.length || types.some(type => !historyText(type))) {
    throw ledgerErrors.invalid_reference('No trusted relation types for reference sync', { key: 'common.error.invalid' });
  }
  const source = (value: ObjectRef) => {
    const ref = reference(value, options.scope);
    if (ref.module !== options.sourceModule) {
      throw ledgerErrors.scope_mismatch('Synced reference source module mismatch', { key: 'common.error.invalid' });
    }
    return ref;
  };
  const read = (value: ObjectRef): ContextEdge[] => {
    options.authorize();
    const ref = source(value);
    const result = repository.list(options.scope, { source: ref, include_removed: true })
      .filter(edge => Object.hasOwn(options.relations, edge.type) && sameRef(edge.source, ref))
      .flatMap(edge => repository.history(options.scope, edge.key));
    options.authorize();
    return validate(ref, result);
  };
  const validate = (value: ObjectRef, input: unknown): ContextEdge[] => {
    options.authorize();
    const ref = source(value);
    if (!Array.isArray(input) || input.length > 100000) {
      throw ledgerErrors.invalid_reference('Invalid synced reference history', { key: 'common.error.invalid' });
    }
    const revisions = new Map<string, number>();
    const relationTypes = new Map<string, string>();
    for (const item of input) {
      const edge = record(item, ['key', 'revision', 'type', 'source', 'target', 'actor_id', 'cause', 'recorded_at', 'state']);
      const rule = typeof edge.type === 'string' && Object.hasOwn(options.relations, edge.type) ? options.relations[edge.type] : undefined;
      const from = reference(edge.source, options.scope);
      const to = reference(edge.target, options.scope);
      if (!rule || !sameRef(from, ref) || from.object_type !== rule.sourceType || to.module !== rule.targetModule || to.object_type !== rule.targetType
        || !historyText(edge.key) || !historyText(edge.actor_id) || !historyText(edge.cause) || !historyText(edge.recorded_at) || !Number.isFinite(Date.parse(String(edge.recorded_at)))
        || !VALID_STATES.has(String(edge.state)) || edge.revision !== (revisions.get(String(edge.key)) ?? 0) + 1
        || (relationTypes.has(String(edge.key)) && relationTypes.get(String(edge.key)) !== edge.type)) {
        throw ledgerErrors.invalid_reference('Invalid source, type or order in synced reference history', { key: 'common.error.invalid' });
      }
      revisions.set(edge.key, Number(edge.revision));
      relationTypes.set(edge.key, String(edge.type));
    }
    options.authorize();
    return structuredClone(input) as ContextEdge[];
  };
  return {
    read,
    validate,
    replace(value, input) {
      options.authorize();
      const ref = source(value);
      const rows = validate(ref, input);
      db.transaction(() => {
        options.authorize();
        for (const row of rows) {
          const previous = repository.history(options.scope, row.key);
          if (previous.some(edge => !sameRef(edge.source, ref) || edge.type !== row.type)) {
            throw ledgerErrors.key_conflict('Synced relation key belongs to another source or type', { key: 'common.error.invalid' });
          }
        }
        const existing = read(ref);
        for (const key of new Set(existing.map(edge => edge.key))) {
          db.prepare('DELETE FROM context_edges WHERE scope_kind=? AND scope_id=? AND edge_key=?').run(options.scope.kind, options.scope.id, key);
        }
        for (const row of rows) repository.insert(options.scope, row);
        options.authorize();
      }).immediate();
    },
  };
}
