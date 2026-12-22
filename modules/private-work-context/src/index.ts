import type { ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import type { CreateAndBindRuntimeContextInput, MolisWorkRuntimeContextResolution } from "@molis-ai/molis-work-contracts/modules/private-work-context";
import type { ProjectRecord, ProjectsQueryApi } from "@molis-ai/molis-work-contracts/modules/projects";
import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import { RuntimeContextBindingRepository } from "./context-bindings.js";
import { RuntimeBindingRecords, RuntimeProjectBindingCommands, type RuntimeProjectBindingPorts } from "./project-binding-commands.js";
import { bindingErrors, type RuntimeProjectBindingValidation } from "./project-binding-validation.js";
import { boundResolution, RuntimeProjectResolution } from "./project-resolution.js";

export * from "@molis-ai/molis-work-contracts/modules/private-work-context";
export {
  createRuntimeContextBindingTables,
  createRuntimeContextSetupRequestTable,
  createRuntimeContextSuggestionRejectionTable,
  type RuntimeContextSetupRequestRecord,
} from "./context-bindings.js";
export { RuntimeProjectResolution, boundResolution } from "./project-resolution.js";
export { createRuntimeProjectBindingValidation, type RuntimeProjectBindingValidation } from "./project-binding-validation.js";
export { RuntimeProjectBindingCommands, type RuntimeProjectBindingPorts } from "./project-binding-commands.js";

// ── project-setup.ts ──

export interface RuntimeProjectSetupPorts {
  bindings: Pick<RuntimeProjectBindingCommands, "resolveRuntimeContext" | "bindRuntimeContextInTransaction">;
  records: Pick<RuntimeBindingRecords, "findRuntimeContextSetupRequest" | "findWorkspaceMembershipAt">;
  validation: RuntimeProjectBindingValidation;
  getProject(projectId: string): ProjectRecord;
  registerProject(record: ProjectRecord, eventType: "project.created", actorId: string): void;
  insertSetupRequest: RuntimeContextBindingRepository["insertSetupRequest"];
  transaction<T>(operation: () => T): T;
  provisionCreatedProject<T>(input: { displayName: string; actorId: string }, commit: (record: ProjectRecord) => T): Promise<T>;
}

/** Apply replay rules around a Host-owned recoverable project provision. */
export function createRuntimeProjectSetup(ports: RuntimeProjectSetupPorts) {
  return async function createProjectAndBindRuntimeContext(
    input: CreateAndBindRuntimeContextInput,
  ): Promise<MolisWorkRuntimeContextResolution> {
    const normalized = ports.validation.requireRoutableRuntimeWorkContext(input.context);
    const actorId = ports.validation.requiredActorId(input.actor_id);
    const displayName = ports.validation.requiredName(input.display_name);
    if (input.binding_scope === "workspace_default" && !normalized.workspace) {
      throw bindingErrors.workspace_required("A folder default requires a workspace", { key: "workbench.private-work-context.error.workspace-required" });
    }
    const idempotencyKey = ports.validation.requiredContextIdempotencyKey(input.idempotency_key);
    const requestFingerprint = JSON.stringify({
      display_name: displayName,
      actor_id: actorId,
      binding_scope: input.binding_scope ?? null,
    });
    const replay = ports.records.findRuntimeContextSetupRequest(normalized, idempotencyKey);
    if (replay) {
      if (replay.request_fingerprint !== requestFingerprint) {
        throw bindingErrors.idempotency_conflict("Project creation key reused for another name or actor", { key: "common.error.invalid" });
      }
      const current = ports.bindings.resolveRuntimeContext(input.context);
      const replayMembership = !normalized.stable_work_context_id && normalized.workspace
        ? ports.records.findWorkspaceMembershipAt(normalized.workspace.canonical_path, replay.project_id)
        : null;
      if (
        (current.status === "bound" && current.project?.project_id !== replay.project_id)
        || (current.status !== "bound" && !replayMembership)
      ) {
        throw bindingErrors.idempotency_conflict("A later project switch superseded this creation request", { key: "workbench.private-work-context.error.project-changed" });
      }
      return boundResolution(normalized, ports.getProject(replay.project_id));
    }

    return ports.provisionCreatedProject({ displayName, actorId }, (record) =>
      ports.transaction(() => {
        const racedReplay = ports.records.findRuntimeContextSetupRequest(normalized, idempotencyKey);
        if (racedReplay) {
          throw bindingErrors.idempotency_conflict("Another call claimed this project creation request", { key: "workbench.private-work-context.error.creation-pending" });
        }
        ports.registerProject(record, "project.created", actorId);
        const resolution = ports.bindings.bindRuntimeContextInTransaction({
          normalized,
          projectId: record.project_id,
          actorId,
          bindingScope: input.binding_scope,
        });
        ports.insertSetupRequest({
          runtime_id: normalized.runtime_id,
          persistence_id: ports.validation.runtimeContextPersistenceId(normalized),
          idempotency_key: idempotencyKey,
          request_fingerprint: requestFingerprint,
          project_id: record.project_id,
          created_at: new Date().toISOString(),
        });
        return resolution;
      }),
    );
  };
}

// ── runtime-context-module.ts ──

export interface RuntimeContextModuleOptions {
  db: SqliteDatabase;
  ledger: ContextLedgerApi;
  projects: RuntimeProjectBindingPorts & { query: ProjectsQueryApi };
  validation: RuntimeProjectBindingValidation;
}

/** The owner composes binding facts and commands; the Host supplies project provisioning and its compensation. */
export function createRuntimeContextModule({ db, ledger, projects, validation }: RuntimeContextModuleOptions) {
  const repository = new RuntimeContextBindingRepository(db, {
    ledger, assertProject: projectId => { projects.query.getProject(projectId); },
  });
  const resolution = new RuntimeProjectResolution(projects.query, repository);
  const transaction = <T>(operation: () => T): T => db.transaction(operation).immediate();
  const records = new RuntimeBindingRecords(repository, projects, validation);
  const commands = new RuntimeProjectBindingCommands(repository, resolution, projects, validation, transaction, records);
  return {
    commands,
    records,
    removeProjectFacts: (projectId: string, actorId: string, at: string) => repository.removeProjectFacts(projectId, actorId, at),
    createProjectAndBindRuntimeContext: (input: CreateAndBindRuntimeContextInput,
      provision: Pick<RuntimeProjectSetupPorts, "registerProject" | "provisionCreatedProject">) => createRuntimeProjectSetup({
      bindings: commands, records, validation, transaction,
      getProject: projectId => projects.query.getProject(projectId),
      registerProject: provision.registerProject,
      provisionCreatedProject: provision.provisionCreatedProject,
      insertSetupRequest: request => repository.insertSetupRequest(request),
    })(input),
  };
}
