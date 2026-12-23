import { randomUUID } from "node:crypto";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { assertOrdinaryPartition, projectDatabasePath } from "./project-paths.js";
import { withTransaction, type ProjectsSqliteDatabase } from "./sqlite.js";

const errors = defineErrorCodes("catalog", { recycle_invalid: "invalid", recycle_changed: "conflict", recycle_missing: "not_found" });

export interface ProjectRecycleInput {
  project_id: string;
  actor_id: string;
  operation_id: string;
  recycled: boolean;
}

export interface ProjectRecycleObservation {
  project_id: string;
  display_name: string;
  database_path: string;
  recycled: boolean;
  generation: number;
  /** A fingerprint of the project's facts. Sync admission compares it across its asynchronous wait; a person's recycle does not. */
  state: string;
}

/** Projects retains its original facts. Local observation time never authorizes 30-day expiry. */
export function createProjectRecycleSchema(db: ProjectsSqliteDatabase): void {
  db.exec(`CREATE TABLE project_recycle (
    project_id TEXT PRIMARY KEY,
    recycled INTEGER NOT NULL CHECK(recycled IN (0,1)), generation INTEGER NOT NULL,
    observed_at TEXT NOT NULL
  );
  CREATE TABLE project_recycle_receipts (
    actor_id TEXT NOT NULL, operation_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
    result_json TEXT NOT NULL, PRIMARY KEY(actor_id,operation_id)
  );`);
}

const recycleFingerprint = (input: ProjectRecycleInput) => JSON.stringify([input.project_id, input.recycled]);

/** Lifecycle commands run inside the catalog transaction after the Host has released execution. */
export class ProjectRecycle {
  constructor(private readonly db: ProjectsSqliteDatabase, private readonly now: () => string, private readonly projectsDirectory: string) {}

  inspect(projectId: string): ProjectRecycleObservation {
    assertOrdinaryPartition(projectId, "recycle");
    const project = this.db.prepare("SELECT * FROM projects WHERE project_id=?").get(projectId) as Record<string, unknown> | undefined;
    if (!project || project.data_class !== "user") throw errors.recycle_missing("No recyclable project found", { key: "workbench.projects.error.recycle-missing" });
    const lifecycle = this.db.prepare("SELECT recycled,generation FROM project_recycle WHERE project_id=?").get(projectId) as { recycled: number; generation: number } | undefined;
    const facts = [
      project,
      lifecycle ?? null,
      this.db.prepare("SELECT * FROM partition_plugins WHERE partition_id=? ORDER BY plugin_id").all(projectId),
      this.db.prepare("SELECT * FROM partition_enablement WHERE partition_id=? ORDER BY plugin_id").all(projectId),
      this.db.prepare("SELECT * FROM workspace_project_memberships WHERE project_id=? ORDER BY membership_id").all(projectId),
    ];
    return {
      project_id: projectId,
      display_name: String(project.display_name),
      database_path: projectDatabasePath(this.projectsDirectory, projectId),
      recycled: lifecycle?.recycled === 1,
      generation: lifecycle?.generation ?? 0,
      state: sha256Json(facts),
    };
  }

  hasPortablePlugins(projectId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM partition_enablement WHERE partition_id=? AND enabled=1 LIMIT 1").get(projectId);
  }

  isRecycled(projectId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM project_recycle WHERE project_id=? AND recycled=1").get(projectId);
  }

  /** True while a copy-staged project has never been published or explicitly recycled by a person. */
  isStagedCopy(projectId: string): boolean {
    if (!this.isRecycled(projectId)) return false;
    if (!this.db.prepare("SELECT 1 FROM project_events WHERE project_id=? AND type='project.copy_staged' LIMIT 1").get(projectId)) return false;
    return !this.db.prepare("SELECT 1 FROM project_events WHERE project_id=? AND type IN ('project.recycled','project.restored') LIMIT 1").get(projectId);
  }

  /** Mark a newly staged project hidden inside its creation transaction so incomplete copies never surface. */
  stageHidden(projectId: string): void {
    assertOrdinaryPartition(projectId, "copy");
    this.db.prepare(`INSERT INTO project_recycle(project_id,recycled,generation,observed_at) VALUES(?,1,1,?)
      ON CONFLICT(project_id) DO UPDATE SET recycled=1,observed_at=excluded.observed_at`).run(projectId, this.now());
  }

  /** Clear recycle metadata inside a single physical-deletion transaction without emitting a restore event. */
  clear(projectId: string): void {
    this.db.prepare("DELETE FROM project_recycle WHERE project_id=?").run(projectId);
  }

  list(): ProjectRecycleObservation[] {
    return (this.db.prepare("SELECT project_id FROM project_recycle WHERE recycled=1 AND EXISTS(SELECT 1 FROM projects WHERE projects.project_id=project_recycle.project_id) ORDER BY project_id").all() as { project_id: string }[])
      .map(row => this.inspect(row.project_id));
  }

  /** Validate before runtime release. Only a persisted receipt proves this operation already completed. */
  check(input: ProjectRecycleInput): ProjectRecycleObservation | null {
    if (
      typeof input.recycled !== "boolean"
      || ![input.project_id, input.actor_id, input.operation_id].every(value => typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 200)
    ) {
      throw errors.recycle_invalid("Invalid project recycle request", { key: "common.error.invalid" });
    }
    assertOrdinaryPartition(input.project_id, "recycle");
    const receipt = this.db.prepare("SELECT fingerprint,result_json FROM project_recycle_receipts WHERE actor_id=? AND operation_id=?")
      .get(input.actor_id, input.operation_id) as { fingerprint: string; result_json: string } | undefined;
    if (receipt) {
      if (receipt.fingerprint !== recycleFingerprint(input)) {
        throw errors.recycle_changed("Project recycle operation ID reused for a different request", { key: "common.error.conflict" });
      }
      return JSON.parse(receipt.result_json) as ProjectRecycleObservation;
    }
    return null;
  }

  change(input: ProjectRecycleInput, beforeEffect: () => void): ProjectRecycleObservation {
    const request = { ...input };
    return withTransaction(this.db, () => {
      beforeEffect();
      const replay = this.check(request);
      if (replay) return replay;
      const current = this.inspect(request.project_id);
      if (current.recycled !== request.recycled) this.setRecycled(request, current.generation + 1);
      // A successful no-op must replay this observation even if the person later reverses it.
      const result = this.inspect(request.project_id);
      this.db.prepare("INSERT INTO project_recycle_receipts VALUES(?,?,?,?)")
        .run(request.actor_id, request.operation_id, recycleFingerprint(request), JSON.stringify(result));
      beforeEffect();
      return result;
    });
  }

  private setRecycled(input: ProjectRecycleInput, generation: number): void {
    const at = this.now();
    this.db.prepare(`INSERT INTO project_recycle VALUES(?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET
      recycled=excluded.recycled,generation=excluded.generation,observed_at=excluded.observed_at`)
      .run(input.project_id, input.recycled ? 1 : 0, generation, at);
    this.db.prepare("INSERT INTO project_events(event_id,project_id,type,actor_id,payload_json,created_at) VALUES(?,?,?,?,?,?)")
      .run(`event-${randomUUID()}`, input.project_id, input.recycled ? "project.recycled" : "project.restored", input.actor_id, "{}", at);
  }
}
