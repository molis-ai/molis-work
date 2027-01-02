import path from "node:path";
import type {
  MolisWorkProjectSuggestion,
  MolisWorkRuntimeContextResolution,
  NormalizedRuntimeWorkContext,
  RuntimeContextBindingRecord as MolisWorkRuntimeContextBinding,
} from "@molis-ai/molis-work-contracts/modules/private-work-context";
import type {
  ProjectRecord as MolisWorkProjectRecord,
  ProjectSelection as MolisWorkProjectSelection,
  ProjectsQueryApi,
} from "@molis-ai/molis-work-contracts/modules/projects";
import type { RuntimeContextBindingRepository } from "./context-bindings.js";

// ── project-suggestions.ts ──

/**
 * Every project linked to this path or to a folder above it, nearest folder first (F2): the path itself, then each parent up to the root.
 * A project linked at two levels counts once, at the nearer one. Project names play no part: a renamed or generically named project is
 * found by its folder, and a path under no linked folder yields none.
 */
function projectsOfLinkedFolders(
  canonicalPath: string,
  projects: Pick<ProjectsQueryApi, "workspaceIdAt" | "workspaceProjectSelections">,
): MolisWorkProjectSuggestion[] {
  const found = new Map<string, MolisWorkProjectSuggestion>();
  for (let current = canonicalPath; ; current = path.dirname(current)) {
    const workspaceId = projects.workspaceIdAt(current);
    for (const project of workspaceId ? projects.workspaceProjectSelections(workspaceId) : []) {
      if (found.has(project.project_id)) continue;
      found.set(project.project_id, {
        project_id: project.project_id,
        display_name: project.display_name,
        reason_code: current === canonicalPath ? "linked_exact" : "linked_ancestor",
      });
    }
    if (path.dirname(current) === current) return [...found.values()];
  }
}

// ── project-resolution.ts ──

/** Resolve confirmed Session and workspace facts before offering non-authoritative suggestions. Never writes a binding. */
export class RuntimeProjectResolution {
  constructor(
    private readonly projects: Pick<ProjectsQueryApi, "getProject" | "listProjects" | "selections" | "workspaceIdAt" | "workspaceProjectSelections">,
    private readonly workContexts: Pick<RuntimeContextBindingRepository, "find" | "findWorkspaceDefault" | "rejectedProjectIds" | "hasUnboundEvent" | "confirmedProjectIdsForOtherSessions">,
  ) {}

  resolveRuntimeContext(normalized: NormalizedRuntimeWorkContext, includeRejected = false): MolisWorkRuntimeContextResolution {
    if (!normalized.stable_work_context_id && !normalized.workspace) {
      return nonBoundResolution("unbound", "missing_stable_context", "use_explicit_existing_selection_or_ask_user_to_select_or_create", normalized, [], this.projects.selections());
    }
    const binding = this.findRuntimeContextBinding(normalized);
    if (binding) return boundResolution(normalized, this.projects.getProject(binding.project_id));
    const unbound = this.hasRuntimeContextUnboundEvent(normalized);
    // A folder's row is found by its path (§3 「路径到行」); the folder and every folder above it count (user decision 2026-12-10).
    const linked = normalized.workspace ? projectsOfLinkedFolders(normalized.workspace.canonical_path, this.projects) : [];
    const workspaceDefault = !unbound && this.findWorkspaceDefaultProject(normalized, linked);
    if (workspaceDefault) return boundResolution(normalized, workspaceDefault);
    if (linked.length === 1 && !unbound) return boundResolution(normalized, this.projects.getProject(linked[0]!.project_id));

    const availableProjects = this.projects.selections();
    // Two or more projects are linked to this folder or a folder above it: nothing connects until the person picks one.
    if (linked.length > 1) {
      return nonBoundResolution("choose", null, "ask_user_to_choose_one_linked_project", normalized, linked, availableProjects);
    }

    // An unbound session can decline its linked project, but never gets a new suggestion from history.
    const recent = !linked.length && !unbound ? this.latestConfirmedProjectForOtherSession(normalized, availableProjects) : null;
    const suggestion: MolisWorkProjectSuggestion | undefined = recent
      ? { project_id: recent.project_id, display_name: recent.display_name, reason_code: "confirmed_history" }
      : linked[0];
    if (suggestion && (includeRejected || !this.rejectedSuggestionProjectIds(normalized).has(suggestion.project_id))) {
      return nonBoundResolution("suggested", null, "use_explicit_existing_selection_or_ask_user_to_confirm_suggestion", normalized, [suggestion], availableProjects);
    }
    return nonBoundResolution("unbound", "unknown_context", "use_explicit_existing_selection_or_ask_user_to_select_or_create", normalized, [], availableProjects);
  }

  private rejectedSuggestionProjectIds(context: NormalizedRuntimeWorkContext): Set<string> {
    if (!context.stable_work_context_id) return new Set<string>();
    return this.workContexts.rejectedProjectIds(context.runtime_id, context.stable_work_context_id);
  }

  private hasRuntimeContextUnboundEvent(context: NormalizedRuntimeWorkContext): boolean {
    if (!context.stable_work_context_id) return false;
    return this.workContexts.hasUnboundEvent(context.runtime_id, context.stable_work_context_id);
  }

  private latestConfirmedProjectForOtherSession(context: NormalizedRuntimeWorkContext, available: MolisWorkProjectSelection[]): MolisWorkProjectSelection | null {
    if (!context.stable_work_context_id) return null;
    const projectIds = this.workContexts.confirmedProjectIdsForOtherSessions(
      context.runtime_id,
      context.stable_work_context_id,
    );
    const currentProjects = new Map(available.map((project) => [project.project_id, project]));
    const projectId = projectIds.find((id) => currentProjects.has(id));
    return projectId ? currentProjects.get(projectId)! : null;
  }

  private findWorkspaceDefaultProject(
    context: NormalizedRuntimeWorkContext,
    linked: readonly MolisWorkProjectSuggestion[],
  ): MolisWorkProjectRecord | null {
    if (!context.workspace) return null;
    const saved = this.workContexts.findWorkspaceDefault(context.workspace.canonical_path);
    if (!saved) return null;
    // Ignore stale workspace_default once the workspace directory has been removed from that project.
    if (!linked.some((project) => project.project_id === saved.project_id && project.reason_code === "linked_exact")) return null;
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

function nonBoundResolution(
  status: "suggested" | "choose" | "unbound",
  reason: "missing_stable_context" | "unknown_context" | null,
  nextAction: MolisWorkRuntimeContextResolution["next_action"],
  context: NormalizedRuntimeWorkContext,
  suggestedProjects: MolisWorkProjectSuggestion[],
  availableProjects: MolisWorkProjectSelection[],
): MolisWorkRuntimeContextResolution {
  return {
    status,
    reason,
    next_action: nextAction,
    context,
    project: null,
    connection: null,
    suggested_projects: suggestedProjects,
    available_projects: availableProjects,
  };
}
