import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionGatewayHomeId } from "./action-gateway.js";
import { pluginInstallActions } from "./plugin-install-actions.js";
import type { PluginInstallPreviewResult } from "./plugin-install-service.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { projectOrNull } from "./catalog-lookup.js";
import { localWebActionContext } from "./local-web-actions.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { requestAbortSignal, sendLocalWebJson as sendJson, sendLocalWebRefusal } from "./web-http.js";

const ref = (action: { capability_id: string }): ActionReference => ({ capability_id: action.capability_id });

/**
 * The command line's way to install a package: the person's own act at this computer, made to the resident Host (the one process
 * that runs this Home's plugins), never in the command's own process. It is the same two actions the interface uses, in one call: the
 * Host previews and confirms what it previewed, so what was confirmed is what was checked (the command is the person's own act).
 The gateway's `plugin.install`, reached only after the resident service's Origin/token/one-time-key gate.
 */
export async function servePluginInstall(request: IncomingMessage, response: ServerResponse, body: Record<string, unknown>, home: string,
  host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, withCatalog: LocalWebCatalogRunner, accountCurrent?: () => void): Promise<void> {
  const disconnected = requestAbortSignal(request, response, new ActionError("actions.cancelled", "Plugin install request disconnected", { text_key: "common.error.cancelled" }));
  try {
    const fields = ["operation", "home_id", "project_id", "bundle"];
    if (Object.keys(body).some(key => !fields.includes(key))
      || typeof body.project_id !== "string" || !body.project_id.trim() || typeof body.bundle !== "object" || body.bundle === null) {
      throw new ActionError("actions.input_invalid", "Invalid plugin installation request", { text_key: "common.error.invalid" });
    }
    if (body.home_id !== actionGatewayHomeId(home)) throw new ActionError("actions.home_mismatch", "Plugin install request belongs to another Home", { text_key: "common.error.forbidden" });
    const projectId = body.project_id;
    const project = await withCatalog({ homeDirectory: home }, catalog => projectOrNull(catalog, projectId));
    if (!project) throw new ActionError("actions.scope_mismatch", "Install project not found in this Home", { text_key: "workbench.plugin-slots.error.project-not-found" });
    const reference = molisWorkHostProjectReference({ projectId, databasePath: project.database_path });
    const client = host.actionClient(reference, false);
    // The person at this computer, by the command they ran: the Host fixes who acts and where it came from. One context serves the
    // whole call (N42); the steps differ only in the provenance stamped on each, and every call still checks the authority it holds.
    const context = await localWebActionContext(host, reference, LOCAL_OWNER_PERMISSIONS, disconnected.signal, { assertCurrent: accountCurrent });
    const person = (step: string) => ({ ...context,
      user_action: { source: "management" as const, conversation_ref: `management:${reference.project_id}`, message_ref: `management:plugin-install:${step}` } });
    const preview = await client.invoke(person("preview"), ref(pluginInstallActions.preview), { bundle: body.bundle }) as PluginInstallPreviewResult;
    if (preview.already_installed_here) {
      sendJson(response, 200, { preview, installed: { plugin_id: preview.preview.plugin_id } });
      return;
    }
    if (preview.auth_pins?.length && !preview.already_installed) {
      throw new ActionError("plugin.consent_required", "Connector authorization origins require approval in the workbench", { text_key: "workbench.plugin-install.error.confirm-addresses" });
    }
    const installed = await client.invoke(person("confirm"), ref(pluginInstallActions.confirm),
      { preview_id: preview.preview_id, consent: true });
    sendJson(response, 200, { preview, installed });
  } catch (error) { if (!response.destroyed) sendLocalWebRefusal(response, error); }
  finally { disconnected.dispose(); }
}
