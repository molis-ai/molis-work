import path from "node:path";
import type { ProjectSelection, ProjectsQueryApi } from "@molis-ai/molis-work-contracts/modules/projects";

/**
 * The projects of the nearest linked folder that holds this path: the path itself, then each parent up to the root. A folder belongs to
 * the projects it is linked to, and so does everything inside it; the deepest linked folder wins. Project names play no part (F2): a
 * renamed or generically named project is found by its folder, and a path under no linked folder decides nothing.
 */
export function projectsOfNearestLinkedFolder(
  canonicalPath: string,
  projects: Pick<ProjectsQueryApi, "workspaceIdAt" | "workspaceProjectSelections">,
): { projects: ProjectSelection[]; exact: boolean } | null {
  for (let current = canonicalPath; ; current = path.dirname(current)) {
    const workspaceId = projects.workspaceIdAt(current);
    const linked = workspaceId ? projects.workspaceProjectSelections(workspaceId) : [];
    if (linked.length > 0) return { projects: linked, exact: current === canonicalPath };
    if (path.dirname(current) === current) return null;
  }
}
