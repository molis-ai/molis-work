import path from "node:path";
import type { MolisWorkProjectSuggestion } from "@molis-ai/molis-work-contracts/modules/private-work-context";
import type { ProjectsQueryApi } from "@molis-ai/molis-work-contracts/modules/projects";

/**
 * Every project linked to this path or to a folder above it, nearest folder first (F2): the path itself, then each parent up to the root.
 * A project linked at two levels counts once, at the nearer one. Project names play no part: a renamed or generically named project is
 * found by its folder, and a path under no linked folder yields none.
 */
export function projectsOfLinkedFolders(
  canonicalPath: string,
  projects: Pick<ProjectsQueryApi, "workspaceIdAt" | "workspaceProjectSelections">,
): MolisWorkProjectSuggestion[] {
  const found = new Map<string, MolisWorkProjectSuggestion>();
  for (let current = canonicalPath; ; current = path.dirname(current)) {
    const workspaceId = projects.workspaceIdAt(current);
    for (const project of workspaceId ? projects.workspaceProjectSelections(workspaceId) : []) {
      if (found.has(project.project_id)) continue;
      found.set(project.project_id, { project_id: project.project_id, display_name: project.display_name,
        reason_code: current === canonicalPath ? "linked_exact" : "linked_ancestor" });
    }
    if (path.dirname(current) === current) return [...found.values()];
  }
}
