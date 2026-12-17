import { bindingErrors } from "./binding-errors.js";
import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import type { ContextAccess, ContextLedgerApi, ObjectRef } from "@molis-ai/molis-work-contracts/modules/context-ledger";

const scope = { kind: "personal", id: "private-work-context" } as const;
const access = (actor = "module:private-work-context"): ContextAccess => ({ actor_id: actor, scope });
const target = (id: string): ObjectRef => ({ module: "projects", object_type: "project", id, version: null, scope, project_id: id });

export class RuntimeContextProjectReferences {
  constructor(private readonly ledger: ContextLedgerApi) {}

  get(bindingId: string): string {
    const edge = this.ledger.query.get(access(), `work.binding_project:${bindingId}`);
    if (!edge || edge.target.module !== "projects") {
      throw bindingErrors.project_relation_missing("Work entry lacks its project relation", { key: "common.error.internal" });
    }
    return edge.target.id;
  }

  set(bindingId: string, projectId: string, actor: string, at: string): void {
    this.ledger.commands.put(access(actor), { key: `work.binding_project:${bindingId}`, type: "work.binding_project",
      source: { module: "private-work-context", object_type: "runtime-context", id: bindingId, version: null, scope },
      target: target(projectId), cause: "work.context_bound", recorded_at: at });
  }

  remove(bindingId: string, actor: string, at: string): void {
    this.ledger.commands.remove(access(actor), `work.binding_project:${bindingId}`, "work.context_unbound", at);
  }

  forProject(projectId: string): string[] {
    return this.ledger.query.list(access(), { type: "work.binding_project", target: target(projectId) })
      .map((edge) => edge.source.id);
  }
}

const BINDING_METADATA_SCHEMA = `CREATE TABLE runtime_context_bindings (
  binding_id TEXT PRIMARY KEY, runtime_id TEXT NOT NULL, stable_work_context_id TEXT NOT NULL,
  bound_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(runtime_id, stable_work_context_id)
);`;

export function createRuntimeContextBindingMetadata(db: SqliteDatabase): void { db.exec(BINDING_METADATA_SCHEMA); }
