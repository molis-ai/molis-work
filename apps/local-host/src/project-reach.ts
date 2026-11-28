import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionClient, type ActionRegistryPort, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference, LocalHostStatus } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { capabilityCatalog, type ProjectActions } from "./installed-plugin-catalog.js";

interface ProjectReachActions {
  actionRegistry(reference: LocalHostProjectReference): ActionRegistryPort;
  actionClient(reference: LocalHostProjectReference): ActionClient;
  inspectActions(caller: ActionCallContext, reference: LocalHostProjectReference): Promise<readonly ActionView[]> | readonly ActionView[];
  homeActionClient(): ActionClient;
  projectPluginReach(projectId: string): Promise<(pluginId: string) => boolean | undefined>;
}

interface ProjectReachHome {
  projects(): LocalHostStatus["projects"];
  actionRegistry(): ActionRegistryPort;
  inspectActions(caller: ActionCallContext): Promise<readonly ActionView[]> | readonly ActionView[];
}

type ProjectReference = (input: { projectId: string; databasePath: string }) => LocalHostProjectReference;

/** Resolve a Home package's triggering project only while that project still reaches this plugin. */
export async function homePackageProjectActions(projectId: string, pluginId: string, homeDirectory: string | undefined,
  catalog: LocalWebCatalogRunner | undefined, actions: ProjectReachActions, homeHost: ProjectReachHome, projectReference: ProjectReference): Promise<ProjectActions> {
  if (!catalog) throw new ActionError("actions.unavailable", "项目目录尚未就绪");
  const project = await catalog({ homeDirectory }, catalog => catalog.getProject(projectId));
  if (homeHost.projects().some(item => item.project_id === projectId && item.state === "closing") || !(await actions.projectPluginReach(projectId))(pluginId)) {
    throw new ActionError("actions.forbidden", "项目已关闭或不再启用这个 Home 插件");
  }
  const reference = projectReference({ projectId, databasePath: project.database_path });
  return { project_id: projectId, registry: actions.actionRegistry(reference), client: actions.actionClient(reference), inspect: caller => actions.inspectActions(caller, reference) };
}

/** The person's consent view combines Home actions with the project's distinct capabilities. */
export async function projectReachDetails(projectId: string, homeDirectory: string | undefined, catalog: LocalWebCatalogRunner | undefined,
  actions: ProjectReachActions, homeHost: ProjectReachHome, projectReference: ProjectReference) {
  if (!catalog) throw new ActionError("actions.unavailable", "项目目录尚未就绪");
  const project = await catalog({ homeDirectory }, catalog => catalog.getProject(projectId));
  const reference = projectReference({ projectId, databasePath: project.database_path });
  const [home, scoped] = await Promise.all([
    capabilityCatalog({ project_id: null, registry: homeHost.actionRegistry(), client: actions.homeActionClient(), inspect: caller => homeHost.inspectActions(caller) }, LOCAL_PERSON_ACTOR_ID),
    capabilityCatalog({ project_id: projectId, registry: actions.actionRegistry(reference), client: actions.actionClient(reference), inspect: caller => actions.inspectActions(caller, reference) }, LOCAL_PERSON_ACTOR_ID),
  ]);
  return { project_name: project.display_name, capabilities: [...home, ...scoped.filter(entry => entry.scope === "project" && !home.some(item => item.id === entry.id))] };
}
