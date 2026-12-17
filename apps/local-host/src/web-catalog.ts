import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WebProjectNavigation } from "@molis-ai/molis-work-app-workbench";
import type { AgentRuntimeDescriptor } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MolisWorkLocalHost } from "./project-host.js";
import type { RuntimeIntegrationService } from "./installer/runtime-integration.js";
import type { MolisWorkWebServiceManager } from "./installer/web-service.js";
import type { WebServerOptions } from "./web-types.js";
import type { LocalWebComposition } from "./web-composition.js";
import type { ProjectDeletionPorts } from "./project-deletion-service.js";
import { sendLocalWebRefusal } from "./web-http.js";
import { dispatchCatalogRoutes } from "./web-catalog-routes.js";

/** The catalog's pages and settings: what the Host answers with no project open. The addresses are `CATALOG_ROUTES`, tried in order. */
export async function handleLocalCatalogWebRequest(
  request: IncomingMessage, response: ServerResponse, url: URL, serverOptions: WebServerOptions,
  runtimeIntegrations: RuntimeIntegrationService, webService: MolisWorkWebServiceManager, controlToken: string,
  localHost: MolisWorkLocalHost, projects: WebProjectNavigation[], projectCount: number, composition: LocalWebComposition,
  deletionPorts: ProjectDeletionPorts,
  agentRuntimes: () => Promise<readonly AgentRuntimeDescriptor[]> = async () => [],
): Promise<void> {
  if (await dispatchCatalogRoutes({ request, response, url, serverOptions, runtimeIntegrations, webService, controlToken, localHost, projects, projectCount, composition, deletionPorts, agentRuntimes })) return;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    sendLocalWebRefusal(response, new ActionError("actions.project_required", "Project selection required", { text_key: "workbench.project-navigation.choose-molis-work-project-first" }));
    return;
  }
  sendLocalWebRefusal(response, new ActionError("actions.missing", "Page not found", { text_key: "workbench.project-navigation.page-not-found" }));
}
