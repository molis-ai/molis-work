import { pluginPageRequest } from "./plugin-page-authority.js";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { directoryForHome } from "./plugin-directory-service.js";
import { perPartitionPlugins } from "./partition-plugin-host.js";
import { readLocalWebBody, sendLocalWebRefusal, sendLocalWebJson } from "./web-http.js";
import type { WebRequestContext } from "./web-route-table.js";

const GRANTS = "/api/host/directory-grants";

/** No filesystem path or trusted identity comes from the page. The OS chooser is the person's authorization. */
export async function handleDirectoryGrantHttp(context: WebRequestContext, project?: LocalHostProjectReference): Promise<boolean> {
  const { request, response, url } = context;
  if (url.pathname === GRANTS && request.method === "POST") { await selectDirectory(context, project); return true; }
  // Settings › 本机目录 is the platform's page, on the Home's own address: no plugin page and no project page lists or takes back grants.
  if (!project && (url.pathname === GRANTS && request.method === "GET" || url.pathname.startsWith(GRANTS + "/") && request.method === "DELETE")) {
    try {
      if (!context.serverOptions.homeDirectory) throw new ActionError("actions.unavailable", "Directory grant management requires a Home", { text_key: "common.error.unavailable" });
      if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot inspect or revoke directory grants", { text_key: "common.error.forbidden" });
      const service = directoryForHome(context.serverOptions.homeDirectory);
      if (request.method === "GET") { sendLocalWebJson(response, 200, { grants: await listGrants(context, await service.list()) }); return true; }
      const [kind, id] = url.pathname.slice(GRANTS.length + 1).split("/").map(decodeURIComponent);
      if (!id || !["grant", "plugin"].includes(kind!)) throw new ActionError("actions.input_invalid", "Invalid directory grant revocation target", { text_key: "common.error.invalid" });
      sendLocalWebJson(response, 200, { revoked: service.revoke(kind === "grant" ? { grant_id: id } : { plugin_id: id },
        { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }) });
    } catch (error) {
      sendLocalWebRefusal(response, error);
    }
    return true;
  }
  return false;
}

/**
 * Each grant as the person reads it: which plugin, which folder, in which project, and what read it lately. `every_space`: a grant of a
 * plugin that runs in each partition, which is the person's and serves it in every space (batch 108); a Home-level plugin's grant holds no
 * project either, but serves only calls outside one.
 */
async function listGrants(context: WebRequestContext, grants: Awaited<ReturnType<ReturnType<typeof directoryForHome>["list"]>>) {
  const names = grants.some(grant => grant.project_id) ? new Map(await context.composition.withCatalog({ homeDirectory: context.serverOptions.homeDirectory },
    catalog => catalog.listPartitions().map(project => [project.project_id, project.display_name] as const))) : new Map<string, string>();
  const perPartition = perPartitionPlugins(context.serverOptions.homeDirectory!);
  return grants.map(({ actor_id: _actor, ...grant }) => ({ ...grant,
    project_name: grant.project_id ? names.get(grant.project_id) ?? grant.project_id : null, every_space: grant.project_id === null && perPartition.has(grant.plugin_id) }));
}

async function selectDirectory(context: WebRequestContext, project?: LocalHostProjectReference): Promise<void> {
  const { request, response, serverOptions, localHost } = context;
  const controller = new AbortController(), cancel = () => controller.abort(new ActionError("actions.cancelled", "Directory selection was cancelled", { text_key: "common.error.cancelled" }));
  const disconnected = () => { if (!response.writableEnded) cancel(); };
  request.once("aborted", cancel); response.once("close", disconnected);
  try {
    if (!serverOptions.homeDirectory) throw new ActionError("actions.unavailable", "Directory authorization requires a Home", { text_key: "common.error.unavailable" });
    const body = await readLocalWebBody(request);
    if (!body || Object.keys(body).some(key => key !== "plugin_id") || !isPluginUuid(body.plugin_id))
      throw new ActionError("actions.input_invalid", "Invalid plugin directory picker request", { text_key: "common.error.invalid" });
    const page = pluginPageRequest(request);
    if (page && (page.plugin_id !== body.plugin_id || page.project_id !== (project?.project_id ?? null))) throw new ActionError("actions.forbidden", "Page requested a directory for another plugin or project", { text_key: "common.error.forbidden" });
    await localHost.shelf?.ready();
    if (project) await localHost.withProject(project, async () => {});
    const grant = await directoryForHome(serverOptions.homeDirectory).select({ plugin_id: body.plugin_id,
      project_id: project?.project_id ?? null, actor_id: LOCAL_PERSON_ACTOR_ID }, serverOptions.chooseDirectory, page ? AbortSignal.any([controller.signal, page.signal]) : controller.signal);
    sendLocalWebJson(response, 200, grant ? { status: "picked", ...grant } : { status: "cancelled" });
  } catch (error) {
    sendLocalWebRefusal(response, error);
  } finally { request.off("aborted", cancel); response.off("close", disconnected); }
}
