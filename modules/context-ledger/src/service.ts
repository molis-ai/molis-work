import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type {
  ContextAccess, ContextEdge, ContextEdgeInput, ContextEdgeQuery, ContextLedgerApi, ContextLedgerRelationReader, ContextScope, ObjectRef,
} from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { ContextLedgerRepository } from "./repository.js";
import { ledgerErrors } from "./errors.js";

export interface ContextLedgerOptions {
  authorize(access: ContextAccess, operation: "read" | "write"): boolean;
  now?: () => Date;
  changed?(edge: ContextEdge): void;
}

function sameScope(a: ContextScope, b: ContextScope): boolean { return a.kind === b.kind && a.id === b.id; }
export function sameRef(a: ObjectRef, b: ObjectRef): boolean {
  return a.module === b.module && a.id === b.id && a.version === b.version && (a.revision ?? null) === (b.revision ?? null) && sameScope(a.scope, b.scope)
    && (a.project_id ?? null) === (b.project_id ?? null) && a.object_type === b.object_type && (a.plugin_id ?? null) === (b.plugin_id ?? null);
}

/** Shared owner validation before a caller namespaces keys or issues SQL. */
export function contextEdgeQueryKeys(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 200 || value.some(key => typeof key !== "string" || !key)) throw ledgerErrors.invalid_reference("引用键必须是不超过 200 个的非空字符串");
  return value;
}

/** Knows reference integrity, not the business meaning of a Feed or Session transition. */
export class ContextLedgerService implements ContextLedgerApi, ContextLedgerRelationReader {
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
      if (!key.trim() || !cause.trim()) throw ledgerErrors.invalid_reference("关系 key 和 cause 不能为空");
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
      throw ledgerErrors.invalid_reference("关系 key、type 和 cause 不能为空");
    }
    return this.revise(access, input.key, previous => {
      if (previous && (!sameRef(previous.source, input.source) || previous.type !== input.type)) {
        throw ledgerErrors.key_conflict("关系 key 已属于另一个来源或关系类型");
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
      throw ledgerErrors.access_denied("无权访问这个关系分区");
    }
  }

  private checkRef(access: ContextAccess, ref: ObjectRef): void {
    if (!sameScope(access.scope, ref.scope)) throw ledgerErrors.scope_mismatch("跨分区引用不能进入同一关系记录");
    if (!ref.id.trim() || (ref.version !== null && (!Number.isSafeInteger(ref.version) || ref.version < 1))
      || (ref.module === "artifacts" && (ref.version !== null || !isUuid(ref.id))) || (ref.plugin_id !== undefined && (ref.module !== "plugins" || !ref.plugin_id.trim()))) {
      throw ledgerErrors.invalid_reference("对象引用必须具有有效身份；成果必须指定精确版本");
    }
  }
}
