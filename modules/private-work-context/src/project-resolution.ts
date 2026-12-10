import type { ProjectRecord as MolisWorkProjectRecord, ProjectSelection as MolisWorkProjectSelection, ProjectsQueryApi } from "@molis-ai/molis-work-contracts/modules/projects";
import type { NormalizedRuntimeWorkContext, NormalizedRuntimeWorkspaceContext, MolisWorkProjectSuggestion, MolisWorkRuntimeContextResolution, RuntimeContextBindingRecord as MolisWorkRuntimeContextBinding } from "@molis-ai/molis-work-contracts/modules/private-work-context";
import type { RuntimeContextBindingRepository } from "./context-bindings.js";
import { projectsOfNearestLinkedFolder } from "./project-suggestions.js";

/** Resolve confirmed Session and workspace facts before offering non-authoritative suggestions. Never writes a binding. */
export class RuntimeProjectResolution {
  constructor(
    private readonly projects: Pick<ProjectsQueryApi, "getProject" | "listProjects" | "selections" | "workspaceIdAt" | "workspaceProjectSelections">,
    private readonly workContexts: Pick<RuntimeContextBindingRepository, "find" | "findWorkspaceDefault" | "rejectedProjectIds" | "hasUnboundEvent" | "confirmedProjectIdsForOtherSessions">,
  ) {}
resolveRuntimeContext(normalized: NormalizedRuntimeWorkContext): MolisWorkRuntimeContextResolution {
    const availableProjects = this.projectSelections();
    if (!normalized.stable_work_context_id && !normalized.workspace) {
      return unboundResolution(normalized, "missing_stable_context", availableProjects);
    }
    const binding = this.findRuntimeContextBinding(normalized);
    if (binding) {
      return boundResolution(normalized, this.projects.getProject(binding.project_id));
    }
    const workspaceDefault = this.findWorkspaceDefaultProject(normalized);
    if (workspaceDefault) {
      return boundResolution(normalized, workspaceDefault);
    }
    const workspaceSuggestions = this.workspaceMemberSuggestions(normalized.workspace);
    if (workspaceSuggestions.length > 0) {
      return suggestedResolution(normalized, workspaceSuggestions, availableProjects);
    }
    const suggestedProjects = this.runtimeContextSuggestions(normalized);
    if (suggestedProjects.length > 0) {
      return suggestedResolution(normalized, suggestedProjects, availableProjects);
    }
    // Nothing structural decides: the Runtime's own model gets every project and asks the person, or picks one through the bind tool.
    return unboundResolution(normalized, "unknown_context", availableProjects);
  }

private projectSelections(): MolisWorkProjectSelection[] {
    return this.projects.selections();
  }

private workspaceMemberSuggestions(
    workspace: NormalizedRuntimeWorkspaceContext | undefined,
  ): MolisWorkProjectSuggestion[] {
    // A folder's row is found by its path (§3 「路径到行」), and a path inside a linked folder belongs to that folder's projects.
    const linked = workspace ? projectsOfNearestLinkedFolder(workspace.canonical_path, this.projects) : null;
    if (!linked) return [];
    const reason = linked.exact ? "这个项目已经与当前目录精确关联" : "当前目录在这个项目关联的文件夹里";
    return linked.projects.map((project) => ({
      project_id: project.project_id,
      display_name: project.display_name,
      reasons: [reason],
    }));
  }

  /** The project this Runtime's other Sessions were last confirmed to: an exact id from the binding history, never a name match. */
runtimeContextSuggestions(
    context: NormalizedRuntimeWorkContext,
    includeRejected = false,
  ): MolisWorkProjectSuggestion[] {
    if (!context.stable_work_context_id) return [];
    // An explicit unbind means “stop using Molis Work in this current Session”.
    // Do not immediately turn a prior Session's history into another prompt.
    if (this.hasRuntimeContextUnboundEvent(context)) return [];
    const recent = this.latestConfirmedProjectForOtherSession(context);
    if (!recent || (!includeRejected && this.rejectedSuggestionProjectIds(context).has(recent.project_id))) return [];
    return [{ project_id: recent.project_id, display_name: recent.display_name, reasons: ["这个 Runtime 的其他会话最近确认过这个项目"] }];
  }

private rejectedSuggestionProjectIds(context: NormalizedRuntimeWorkContext): Set<string> {
    if (!context.stable_work_context_id) return new Set<string>();
    return this.workContexts.rejectedProjectIds(context.runtime_id, context.stable_work_context_id);
  }

private hasRuntimeContextUnboundEvent(context: NormalizedRuntimeWorkContext): boolean {
    if (!context.stable_work_context_id) return false;
    return this.workContexts.hasUnboundEvent(context.runtime_id, context.stable_work_context_id);
  }

private latestConfirmedProjectForOtherSession(context: NormalizedRuntimeWorkContext): MolisWorkProjectRecord | null {
    if (!context.stable_work_context_id) return null;
    const projectIds = this.workContexts.confirmedProjectIdsForOtherSessions(
      context.runtime_id,
      context.stable_work_context_id,
    );
    const currentProjects = new Map(this.projects.listProjects().map((project) => [project.project_id, project]));
    const projectId = projectIds.find((id) => currentProjects.has(id));
    return projectId ? currentProjects.get(projectId)! : null;
  }

  private findWorkspaceDefaultProject(context: NormalizedRuntimeWorkContext): MolisWorkProjectRecord | null {
    if (!context.workspace) return null;
    // An explicit session unbind ("stop using Molis Work in this current Session") stays unbound instead of falling back to the directory default.
    if (this.hasRuntimeContextUnboundEvent(context)) return null;
    const saved = this.workContexts.findWorkspaceDefault(context.workspace.canonical_path);
    if (!saved) return null;
    return this.projects.listProjects().find((project) => project.project_id === saved.project_id) ?? null;
  }

  findRuntimeContextBinding(
    context: NormalizedRuntimeWorkContext,
  ): MolisWorkRuntimeContextBinding | null {
    if (!context.stable_work_context_id) return null;
    return this.workContexts.find(context.runtime_id, context.stable_work_context_id);
  }
}

export function boundResolution(
  context: NormalizedRuntimeWorkContext,
  project: MolisWorkProjectRecord,
): MolisWorkRuntimeContextResolution {
  return {
    status: "bound",
    reason: null,
    next_action: "continue",
    context,
    project: { project_id: project.project_id, display_name: project.display_name },
    connection: {
      project_id: project.project_id,
      database_path: project.database_path,
    },
    suggested_projects: [],
    available_projects: [],
  };
}

function suggestedResolution(
  context: NormalizedRuntimeWorkContext,
  suggestedProjects: MolisWorkProjectSuggestion[],
  availableProjects: MolisWorkProjectSelection[],
): MolisWorkRuntimeContextResolution {
  return {
    status: "suggested",
    reason: null,
    next_action: "use_explicit_existing_selection_or_ask_user_to_confirm_suggestion",
    context,
    project: null,
    connection: null,
    suggested_projects: suggestedProjects,
    available_projects: availableProjects,
  };
}

function unboundResolution(
  context: NormalizedRuntimeWorkContext,
  reason: "missing_stable_context" | "unknown_context",
  availableProjects: MolisWorkProjectSelection[],
): MolisWorkRuntimeContextResolution {
  return {
    status: "unbound",
    reason,
    next_action: "use_explicit_existing_selection_or_ask_user_to_select_or_create",
    context,
    project: null,
    connection: null,
    suggested_projects: [],
    available_projects: availableProjects,
  };
}
