import { randomUUID } from "node:crypto";
import type {
  BindRuntimeWorkContextInput,
  MolisWorkRuntimeContextResolution,
  MolisWorkRuntimeContextSuggestionRejectionResult,
  MolisWorkRuntimeContextUnbindResult,
  NormalizedRuntimeWorkContext,
  NormalizedRuntimeWorkspaceContext,
  RejectRuntimeContextSuggestionInput,
  RuntimeContextBindingEventRecord as MolisWorkRuntimeContextBindingEvent,
  RuntimeContextBindingPage,
  RuntimeContextBindingRecord as MolisWorkRuntimeContextBinding,
  RuntimeWorkContext,
  UnbindRuntimeWorkContextInput,
} from "@molis-ai/molis-work-contracts/modules/private-work-context";
import { projectCatalogErrors, type ProjectsQueryApi, type ProjectWorkspaceMembership as MolisWorkWorkspaceMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { RuntimeContextBindingRepository } from "./context-bindings.js";
import { bindingErrors, personRelationKept, type RuntimeProjectBindingValidation } from "./project-binding-validation.js";
import { boundResolution, type RuntimeProjectResolution } from "./project-resolution.js";

// ── runtime-binding-records.ts ──

/** What the binding commands read and write around a binding: its ledger rows, the workspace membership beside it, the setup replay record. */
export class RuntimeBindingRecords {
  constructor(
    private readonly workContexts: RuntimeContextBindingRepository,
    private readonly projects: RuntimeProjectBindingPorts,
    private readonly validation: RuntimeProjectBindingValidation,
  ) {}

  listRuntimeContextBindingEvents(context?: RuntimeWorkContext, page?: RuntimeContextBindingPage): MolisWorkRuntimeContextBindingEvent[] {
    const normalized = context ? this.validation.normalizeRuntimeWorkContext(context) : null;
    if (normalized && !normalized.stable_work_context_id) return [];
    const filter = normalized ? { runtime_id: normalized.runtime_id, stable_work_context_id: normalized.stable_work_context_id! } : undefined;
    return page ? this.workContexts.listEvents(filter, page) : allPages(p => this.workContexts.listEvents(filter, p));
  }

  listRuntimeContextBindings(page?: RuntimeContextBindingPage): MolisWorkRuntimeContextBinding[] {
    return page ? this.workContexts.list(page) : allPages(p => this.workContexts.list(p));
  }

  /** The project's link to the folder at this path: its row is found by the path (§3 「路径到行」), and a path with no row has none. */
  findWorkspaceMembershipAt(canonicalPath: string, projectId: string): MolisWorkWorkspaceMembership | null {
    const workspaceId = this.projects.query.workspaceIdAt(canonicalPath);
    if (!workspaceId) return null;
    return this.projects.query.listWorkspaceMemberships().find(
      (membership) => membership.workspace_id === workspaceId && membership.project_id === projectId,
    ) ?? null;
  }

  removeSessionBinding(binding: MolisWorkRuntimeContextBinding, actorId: string): void {
    const now = new Date().toISOString();
    this.workContexts.remove(binding.binding_id, actorId, now);
    this.appendRuntimeContextBindingEvent({
      binding,
      type: "context.unbound",
      previousProjectId: binding.project_id,
      actorId,
      createdAt: now,
    });
    this.projects.lifecycle.appendEvent(binding.project_id, "project.runtime_context_unbound", actorId, {
      binding_id: binding.binding_id,
      runtime_id: binding.runtime_id,
      stable_work_context_id: binding.stable_work_context_id,
    });
  }

  findRuntimeContextSetupRequest(
    context: NormalizedRuntimeWorkContext,
    idempotencyKey: string,
  ): { request_fingerprint: string; project_id: string } | null {
    const persistenceId = this.validation.runtimeContextPersistenceId(context);
    return this.workContexts.findSetupRequest(context.runtime_id, persistenceId, idempotencyKey);
  }

  appendRuntimeContextBindingEvent(input: {
    binding: MolisWorkRuntimeContextBinding;
    type: MolisWorkRuntimeContextBindingEvent["type"];
    previousProjectId: string | null;
    actorId: string;
    createdAt: string;
  }): void {
    this.workContexts.appendEvent({
      binding: input.binding,
      type: input.type,
      previous_project_id: input.previousProjectId,
      actor_id: input.actorId,
      created_at: input.createdAt,
    });
  }
}

/** D0253: complete maintenance callers explicitly traverse bounded owner queries. */
function allPages<T>(read: (page: RuntimeContextBindingPage) => T[]): T[] {
  const result: T[] = [];
  for (let offset = 0; ; offset += 200) {
    const page = read({ limit: 200, offset });
    result.push(...page);
    if (page.length < 200) return result;
  }
}

// ── project-binding-commands.ts ──

export interface RuntimeProjectBindingPorts {
  query: Pick<ProjectsQueryApi, "getProject" | "listWorkspaceMemberships" | "workspaceIdAt">;
  lifecycle: {
    upsertWorkspaceMembership(workspace: NormalizedRuntimeWorkspaceContext, projectId: string, actorId: string): void;
    /** Only `unlinked` changed anything; the default directory stays (SSC-17), and so does a relation the person made, which Projects judges. */
    unlinkWorkspaceMembership(workspaceId: string, projectId: string, actorId: string): "unlinked" | "absent" | "default_kept" | "person_kept";
    appendEvent(projectId: string, type: string, actorId: string, payload: Record<string, string | null>): void;
  };
}

/** Session binding commands keep mutation and journal updates in the existing transaction. */
export class RuntimeProjectBindingCommands {
  constructor(
    private readonly workContexts: RuntimeContextBindingRepository,
    private readonly contextResolution: RuntimeProjectResolution,
    private readonly projects: RuntimeProjectBindingPorts,
    private readonly validation: RuntimeProjectBindingValidation,
    private readonly transaction: <T>(operation: () => T) => T,
    private readonly records: RuntimeBindingRecords,
  ) {}

  resolveRuntimeContext(context: RuntimeWorkContext): MolisWorkRuntimeContextResolution {
    return this.contextResolution.resolveRuntimeContext(this.validation.normalizeRuntimeWorkContext(context));
  }

  rejectRuntimeContextSuggestion(
    input: RejectRuntimeContextSuggestionInput,
  ): MolisWorkRuntimeContextSuggestionRejectionResult {
    const normalized = this.validation.requireStableRuntimeWorkContext(input.context);
    const actorId = this.validation.requiredActorId(input.actor_id);
    const projectId = this.validation.requiredProjectId(input.project_id);

    return this.transaction(() => {
      const current = this.contextResolution.resolveRuntimeContext(normalized, true);
      const suggestion = current.status === "suggested" && current.suggested_projects.find(candidate => candidate.project_id === projectId);
      if (!suggestion) {
        throw bindingErrors.suggestion_not_available("Project is not a suggestion for this session", { key: "workbench.private-work-context.error.suggestion-unavailable" });
      }
      const changed = this.workContexts.rejectSuggestion({
        runtime_id: normalized.runtime_id,
        stable_work_context_id: normalized.stable_work_context_id!,
        project_id: projectId,
        actor_id: actorId,
        created_at: new Date().toISOString(),
      });
      if (changed) {
        this.projects.lifecycle.appendEvent(projectId, "project.runtime_context_suggestion_rejected", actorId, {
          runtime_id: normalized.runtime_id,
          stable_work_context_id: normalized.stable_work_context_id,
        });
      }
      return {
        resolution: this.resolveRuntimeContext(input.context),
        rejected_project: {
          project_id: suggestion.project_id,
          display_name: suggestion.display_name,
        },
        changed,
      };
    });
  }

  bindRuntimeContext(input: BindRuntimeWorkContextInput, authorizeProject?: (projectId: string) => void): MolisWorkRuntimeContextResolution {
    const projectId = input.project_id.trim();
    const normalized = projectId === PERSONAL_SPACE_PROJECT_ID ? this.validation.normalizeRuntimeWorkContext(input.context)
      : this.validation.requireRoutableRuntimeWorkContext(input.context);
    const actorId = this.validation.requiredActorId(input.actor_id);
    if (!projectId) {
      throw projectCatalogErrors.project_not_found("No project selected for binding", { key: "workbench.project-navigation.choose-molis-work-project-first" });
    }
    if (projectId !== PERSONAL_SPACE_PROJECT_ID && input.binding_scope === "workspace_default" && !normalized.workspace) {
      throw bindingErrors.workspace_required("A folder default requires a workspace", { key: "workbench.private-work-context.error.workspace-required" });
    }

    return this.transaction(() => {
      return this.bindRuntimeContextInTransaction({
        normalized,
        projectId,
        actorId,
        bindingScope: input.binding_scope,
      }, authorizeProject);
    });
  }

  unbindRuntimeContext(input: UnbindRuntimeWorkContextInput): MolisWorkRuntimeContextUnbindResult {
    const normalized = this.validation.requireRoutableRuntimeWorkContext(input.context);
    const actorId = this.validation.requiredActorId(input.actor_id);

    return this.transaction(() => {
      if (input.binding_scope === "workspace_default") {
        if (!normalized.workspace) {
          throw bindingErrors.workspace_required("Unbinding a folder requires a workspace", { key: "workbench.private-work-context.error.workspace-required" });
        }
        const projectId = this.validation.requiredProjectId(input.project_id ?? "");
        const removedDefault = this.workContexts.removeWorkspaceDefault(normalized.workspace.canonical_path, projectId);
        if (removedDefault) {
          this.projects.lifecycle.appendEvent(projectId, "project.workspace_default_unbound", actorId, {
            canonical_path: normalized.workspace.canonical_path,
          });
        }
        const membership = this.records.findWorkspaceMembershipAt(normalized.workspace.canonical_path, projectId);
        // The project's output folder keeps offering it (SSC-17), and a relation the person made stays theirs: nothing is unlinked there.
        const outcome = membership ? this.projects.lifecycle.unlinkWorkspaceMembership(membership.workspace_id, projectId, actorId) : "absent";
        if (outcome !== "unlinked" && !removedDefault) {
          return {
            resolution: this.resolveRuntimeContext(input.context),
            unbound_project: null,
            changed: false,
            ...(outcome === "person_kept" ? { kept: personRelationKept() } : {}),
          };
        }
        const project = this.projects.query.getProject(projectId);
        return {
          resolution: this.resolveRuntimeContext(input.context),
          unbound_project: { project_id: project.project_id, display_name: project.display_name },
          changed: true,
          ...(outcome === "person_kept" ? { kept: personRelationKept() } : {}),
        };
      }
      const current = this.contextResolution.findRuntimeContextBinding(normalized);
      if (!current) {
        return {
          resolution: this.resolveRuntimeContext(input.context),
          unbound_project: null,
          changed: false,
        };
      }
      const project = this.projects.query.getProject(current.project_id);
      this.records.removeSessionBinding(current, actorId);
      return {
        resolution: this.resolveRuntimeContext(input.context),
        unbound_project: { project_id: project.project_id, display_name: project.display_name },
        changed: true,
      };
    });
  }

  bindRuntimeContextInTransaction(input: {
    normalized: NormalizedRuntimeWorkContext;
    projectId: string;
    actorId: string;
    bindingScope?: BindRuntimeWorkContextInput["binding_scope"];
  }, authorizeProject?: (projectId: string) => void): MolisWorkRuntimeContextResolution {
    const project = this.projects.query.getProject(input.projectId);
    if (project.project_id === PERSONAL_SPACE_PROJECT_ID && (input.bindingScope === "workspace_default" || !input.normalized.stable_work_context_id)) {
      throw bindingErrors.personal_session_only("Personal space cannot be the default for a folder", { key: "workbench.private-work-context.error.personal-session-only" });
    }
    // MCP checks its client against the resolved partition after validation and before the first binding or membership write.
    authorizeProject?.(project.project_id);
    if (input.bindingScope === "workspace_default") {
      if (!input.normalized.workspace) {
        throw bindingErrors.workspace_required("A folder default requires a workspace", { key: "workbench.private-work-context.error.workspace-required" });
      }
      // Directory membership uses the existing tool-bound path (stays read-only per SUP-03 until the person toggles it in project settings).
      this.projects.lifecycle.upsertWorkspaceMembership(input.normalized.workspace, project.project_id, input.actorId);
      const now = new Date().toISOString();
      const { previous_project_id } = this.workContexts.upsertWorkspaceDefault({
        canonical_path: input.normalized.workspace.canonical_path,
        project_id: project.project_id,
        bound_by: input.actorId,
        now,
      });
      this.projects.lifecycle.appendEvent(project.project_id, "project.workspace_default_bound", input.actorId, {
        canonical_path: input.normalized.workspace.canonical_path,
        previous_project_id,
      });
      if (!input.normalized.stable_work_context_id) {
        return boundResolution(input.normalized, project);
      }
      return this.bindSessionInTransaction(input.normalized, project, input.actorId);
    }
    if (!input.bindingScope && !input.normalized.stable_work_context_id) {
      // Both entries ran requireRoutableRuntimeWorkContext: a context without a Session id has a workspace.
      this.projects.lifecycle.upsertWorkspaceMembership(input.normalized.workspace!, project.project_id, input.actorId);
      return boundResolution(input.normalized, project);
    }

    if (!input.normalized.stable_work_context_id) {
      throw bindingErrors.stable_identity_required("Session binding requires a stable session ID", { key: "workbench.private-work-context.error.session-required" });
    }
    // Only an omitted scope also links the folder. Personal space never does (S-mcp-personal-binding).
    if (!input.bindingScope && input.normalized.workspace && project.project_id !== PERSONAL_SPACE_PROJECT_ID) {
      this.projects.lifecycle.upsertWorkspaceMembership(input.normalized.workspace, project.project_id, input.actorId);
    }
    return this.bindSessionInTransaction(input.normalized, project, input.actorId);
  }

  private bindSessionInTransaction(
    normalized: NormalizedRuntimeWorkContext,
    project: ReturnType<ProjectsQueryApi["getProject"]>,
    actorId: string,
  ): MolisWorkRuntimeContextResolution {
    const current = this.contextResolution.findRuntimeContextBinding(normalized);
    if (!current) {
      const now = new Date().toISOString();
      const binding: MolisWorkRuntimeContextBinding = {
        binding_id: `context-binding-${randomUUID()}`,
        runtime_id: normalized.runtime_id,
        stable_work_context_id: normalized.stable_work_context_id!,
        project_id: project.project_id,
        bound_by: actorId,
        created_at: now,
        updated_at: now,
      };
      this.workContexts.insert(binding);
      this.records.appendRuntimeContextBindingEvent({
        binding,
        type: "context.bound",
        previousProjectId: null,
        actorId,
        createdAt: now,
      });
      this.projects.lifecycle.appendEvent(project.project_id, "project.runtime_context_bound", actorId, {
        binding_id: binding.binding_id,
        runtime_id: binding.runtime_id,
        stable_work_context_id: binding.stable_work_context_id,
      });
      return boundResolution(normalized, project);
    }

    if (current.project_id === project.project_id) {
      return boundResolution(normalized, project);
    }
    const now = new Date().toISOString();
    this.workContexts.updateProject(current.binding_id, project.project_id, actorId, now);
    const rebound: MolisWorkRuntimeContextBinding = {
      ...current,
      project_id: project.project_id,
      bound_by: actorId,
      updated_at: now,
    };
    this.records.appendRuntimeContextBindingEvent({
      binding: rebound,
      type: "context.rebound",
      previousProjectId: current.project_id,
      actorId,
      createdAt: now,
    });
    this.projects.lifecycle.appendEvent(current.project_id, "project.runtime_context_rebound_from", actorId, {
      binding_id: current.binding_id,
      runtime_id: current.runtime_id,
      stable_work_context_id: current.stable_work_context_id,
      next_project_id: project.project_id,
    });
    this.projects.lifecycle.appendEvent(project.project_id, "project.runtime_context_rebound_to", actorId, {
      binding_id: current.binding_id,
      runtime_id: current.runtime_id,
      stable_work_context_id: current.stable_work_context_id,
      previous_project_id: current.project_id,
    });
    return boundResolution(normalized, project);
  }
}
