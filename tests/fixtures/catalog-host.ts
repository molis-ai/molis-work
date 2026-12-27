import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, recordProjectEnabledConsentAtHome } from "@molis-ai/molis-work-app-local-host/testing";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";

type CatalogRunner = ReturnType<MolisWorkLocalHost["configurePersonalPlanning"]>;

/**
 * A project the Home catalog keeps, the way the product makes one: its plugins enabled and, when given, a folder as its output. Plugins that
 * read the project's folders do so through `projects.directories.get`, which only the catalog answers, so a Host without it has no folders.
 */
export async function catalogProject(home: string, options: { name?: string; plugins?: readonly string[]; output?: string } = {}) {
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  try {
    const project = await catalog.createProject({ display_name: options.name ?? "Fixture", actor_id: "web-user" });
    for (const plugin_id of options.plugins ?? []) catalog.addProjectPlugin({ project_id: project.project_id, plugin_id, actor_id: "web-user" });
    // The person turned these plugins on, as the product's own entries record it (决定 70 行为即授权; batch 113 P3): their agreement to the services those plugins use only on a stored allow.
    await recordProjectEnabledConsentAtHome(home, project.project_id, options.plugins ?? []);
    if (options.output) catalog.changeDirectories({ project_id: project.project_id, actor_id: "web-user",
      change: { kind: "set_default", target: { workspace_path: options.output } }, expected_revision: catalog.projectDirectories(project.project_id).revision });
    const output = catalog.listWorkspaceDirectory(project.project_id).find(item => options.output ? item.canonical_path === options.output : true);
    return { project, projectId: project.project_id, reference: molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }),
      workspace: output as ProjectWorkspaceRef };
  } finally { catalog.close(); }
}

/**
 * The Host's folder ports read from the catalog it is bound to: pass `ports` to the Host, then `attach(host)`. The Host holds the Home, so the
 * catalog is reached through the runner the Host hands back, as the web server does.
 */
export function catalogPorts(home: string) {
  let run: CatalogRunner | undefined;
  const runner = (): CatalogRunner => { if (!run) throw new Error("attach the catalog to the Host first"); return run; };
  return {
    ports: { workspacesFor: async (projectId: string) => runner()({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(projectId)) },
    attach(host: MolisWorkLocalHost) { run = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog); },
  };
}

/**
 * The folders a Host without a catalog is handed to read (`directoriesFor`): the first is the default directory, the rest read-only. Such a Host answers
 * `projects.directories.get` from them and changes none.
 */
export function directoriesOf(workspaces: readonly ProjectWorkspaceRef[]) {
  return (projectId: string) => ({ project_id: projectId, source_links: [], instructions: { off: false, trusted: false }, revision: "fixture",
    directories: workspaces.map((workspace, index) => ({ ...workspace, access: index === 0 ? "read_write" as const : "read" as const, default: index === 0, state: "ok" as const })) });
}
