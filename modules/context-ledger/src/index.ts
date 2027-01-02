import type {
  ContextAccess,
  ContextEdge,
  ContextEdgeInput,
  ContextEdgeQuery,
  ContextLedgerApi,
  ContextLedgerRelationReader,
  ContextMaterializationApi,
  ContextMaterializedNode,
  ContextObjectRead,
  ContextRebuildRequest,
  ObjectRef,
} from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { ContextLedgerRepository, ledgerErrors, sameRef, sameScope, type ContextLedgerDatabase } from "./repository.js";

export { CONTEXT_LEDGER_HOME_TABLES, CONTEXT_LEDGER_SCHEMA, createContextLedgerSchema, type ContextLedgerDatabase } from "./repository.js";
export { createContextHistoryReplication, relationEdgesByObject, relationEdgesReplicationDefinition, relationEdgesTriggerCondition, type ContextHistoryReplicationOptions } from "./replication.js";

// ── service.ts ──

export interface ContextLedgerOptions {
  authorize(access: ContextAccess, operation: "read" | "write"): boolean;
  now?: () => Date;
  changed?(edge: ContextEdge): void;
}

/** Shared owner validation before a caller namespaces keys or issues SQL. */
export function contextEdgeQueryKeys(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 200 || value.some(key => typeof key !== "string" || !key)) throw ledgerErrors.invalid_reference("Expected at most 200 nonempty reference keys", { key: "common.error.invalid" });
  return value;
}

/** Knows reference integrity, not the business meaning of a Feed or Session transition. */
class ContextLedgerService implements ContextLedgerApi, ContextLedgerRelationReader {
  readonly query = {
    get: (access: ContextAccess, key: string) => {
      this.checkAccess(access, "read");
      const value = this.repository.latest(access.scope, key);
      return value?.state === "active" ? value : null;
    },
    list: (access: ContextAccess, query: ContextEdgeQuery = {}) => {
      this.checkAccess(access, "read");
      contextEdgeQueryKeys(query.keys);
      if (query.source) this.checkRef(access, query.source);
      if (query.target) this.checkRef(access, query.target);
      return this.repository.list(access.scope, query).filter((value) =>
        (!query.type || query.type === value.type)
        && (!query.source || sameRef(query.source, value.source))
        && (!query.target || sameRef(query.target, value.target)));
    },
    history: (access: ContextAccess, key: string) => {
      this.checkAccess(access, "read");
      return this.repository.history(access.scope, key);
    },
  };

  readonly commands = {
    put: (access: ContextAccess, input: ContextEdgeInput) => this.put(access, input),
    remove: (access: ContextAccess, key: string, cause: string, recordedAt?: string) => {
      this.checkAccess(access, "write");
      if (!key.trim() || !cause.trim()) throw ledgerErrors.invalid_reference("A relation requires a key and a cause", { key: "common.error.invalid" });
      return this.revise(access, key, previous => {
        if (!previous || previous.state === "removed") return previous;
        return { ...previous, revision: previous.revision + 1, state: "removed" as const,
          actor_id: access.actor_id, cause, recorded_at: recordedAt ?? this.now() };
      });
    },
  };

  constructor(private readonly repository: ContextLedgerRepository, private readonly options: ContextLedgerOptions) {}

  activeBetween(access: ContextAccess, candidates: readonly ObjectRef[], types: readonly string[]): ContextEdge[] {
    this.checkAccess(access, "read");
    for (const ref of candidates) this.checkRef(access, ref);
    if (!candidates.length || !types.length) return [];
    return this.repository.between(access.scope, candidates, types).filter(edge =>
      candidates.some(ref => sameRef(ref, edge.source)) && candidates.some(ref => sameRef(ref, edge.target)));
  }

  private put(access: ContextAccess, input: ContextEdgeInput): ContextEdge {
    this.checkAccess(access, "write");
    this.checkRef(access, input.source);
    this.checkRef(access, input.target);
    if (!input.key.trim() || !input.type.trim() || !input.cause.trim()) {
      throw ledgerErrors.invalid_reference("A relation requires a key, type and cause", { key: "common.error.invalid" });
    }
    return this.revise(access, input.key, previous => {
      if (previous && (!sameRef(previous.source, input.source) || previous.type !== input.type)) {
        throw ledgerErrors.key_conflict("Relation key belongs to another source or type", { key: "common.error.invalid" });
      }
      if (previous?.state === "active" && sameRef(previous.target, input.target)) return previous;
      return { ...input, revision: (previous?.revision ?? 0) + 1,
        state: "active" as const, actor_id: access.actor_id, recorded_at: input.recorded_at ?? this.now() };
    });
  }

  private revise<T extends ContextEdge | null>(access: ContextAccess, key: string, next: (previous: ContextEdge | null) => T): T {
    const { edge, changed } = this.repository.transaction(() => {
      const previous = this.repository.latest(access.scope, key);
      const edge = next(previous);
      if (edge && edge !== previous) this.repository.insert(access.scope, edge);
      return { edge, changed: edge !== previous };
    });
    if (edge && changed) this.options.changed?.(edge);
    return edge;
  }

  private now(): string { return (this.options.now?.() ?? new Date()).toISOString(); }

  private checkAccess(access: ContextAccess, operation: "read" | "write"): void {
    if (!access.actor_id.trim() || !access.scope.id.trim() || !this.options.authorize(access, operation)) {
      throw ledgerErrors.access_denied("Access to the relation partition denied", { key: "common.error.invalid" });
    }
  }

  private checkRef(access: ContextAccess, ref: ObjectRef): void {
    if (!sameScope(access.scope, ref.scope)) throw ledgerErrors.scope_mismatch("Relation references span multiple partitions", { key: "common.error.invalid" });
    if (!ref.id.trim() || (ref.version !== null && (!Number.isSafeInteger(ref.version) || ref.version < 1))
      || (ref.module === "artifacts" && (ref.version !== null || !isUuid(ref.id))) || (ref.plugin_id !== undefined && (ref.module !== "plugins" || !ref.plugin_id.trim()))) {
      throw ledgerErrors.invalid_reference("Invalid object identity or missing artifact version", { key: "common.error.invalid" });
    }
  }
}

export function createContextLedger(db: ContextLedgerDatabase, options: ContextLedgerOptions): ContextLedgerApi & ContextLedgerRelationReader {
  return new ContextLedgerService(new ContextLedgerRepository(db), options);
}

// ── materialization.ts ──

function identity(ref: ObjectRef): string {
  return JSON.stringify([ref.scope.kind, ref.scope.id, ref.module, ref.plugin_id ?? null, ref.object_type ?? null,
    ref.project_id ?? null, ref.id, ref.version, ref.revision ?? null]);
}

/** No content store or durable cache: every attempt reads the current authorized owners. */
export function createContextMaterializer(ledger: ContextLedgerApi): ContextMaterializationApi {
  return {
    rebuild<T>(access: ContextAccess, request: ContextRebuildRequest,
      read: (ref: ObjectRef, access: ContextAccess) => ContextObjectRead<T>) {
      if (!Number.isSafeInteger(request.max_depth) || request.max_depth < 0
        || !Number.isSafeInteger(request.max_nodes) || request.max_nodes < 1) {
        throw ledgerErrors.invalid_reference("Invalid depth or object limit for context traversal", { key: "common.error.invalid" });
      }
      // Validate every root before calling any content owner, including mixed-scope requests.
      for (const root of request.roots) ledger.query.list(access, { source: root });
      if (!request.roots.length) ledger.query.list(access);
      const pending = request.roots.map((ref) => ({ ref, depth: 0 }));
      const visited = new Set<string>();
      const nodes: ContextMaterializedNode<T>[] = [];
      const edges = new Map<string, ContextEdge>();
      let truncated = false;
      for (let index = 0; index < pending.length; index++) {
        const { ref, depth } = pending[index]!;
        const key = identity(ref);
        if (visited.has(key)) continue;
        if (nodes.length >= request.max_nodes) { truncated = true; break; }
        visited.add(key);
        const result = read(ref, access);
        if (result.state !== "resolved") {
          nodes.push({ requested: ref, ...result });
          continue;
        }
        // Identity references allow the current owner version; exact references never silently upgrade.
        if (!sameRef({ ...ref, version: result.ref.version }, result.ref)
          || (ref.version !== null && result.ref.version !== ref.version)
          || (result.ref.version !== null && (!Number.isSafeInteger(result.ref.version) || result.ref.version < 1))) {
          nodes.push({ requested: ref, state: "stale" });
          continue;
        }
        nodes.push({ requested: ref, ...result });
        if (depth >= request.max_depth) continue;
        const adjacent = [
          ...(request.direction === "outgoing" || request.direction === "both"
            ? ledger.query.list(access, { source: ref }) : []),
          ...(request.direction === "incoming" || request.direction === "both"
            ? ledger.query.list(access, { target: ref }) : []),
        ].filter((edge) => request.relation_types.includes(edge.type));
        for (const edge of adjacent) {
          edges.set(edge.key, edge);
          const next = sameRef(edge.source, ref) ? edge.target : edge.source;
          if (!visited.has(identity(next))) pending.push({ ref: next, depth: depth + 1 });
        }
      }
      return { nodes, edges: [...edges.values()], truncated };
    },
  };
}
