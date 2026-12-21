import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { trustedReviewActions } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { withCallId } from "@molis-ai/molis-work-kernel";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { actionGatewayHomeId } from "./action-gateway.js";
import { catalogManagementProject } from "./management-action-client.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { recordedCallIdField } from "./call-id-response.js";
import { requestAbortSignal, sendLocalGatewayJson as sendJson } from "./web-http.js";
import { invokeProjectReviewManagement } from "./project-review-entry.js";

/** The gateway's `management.invoke`, reached only after the resident service's Origin/token/one-time-key gate. */
export async function serveManagementAction(request: IncomingMessage, response: ServerResponse, body: Record<string, unknown>,
  home: string, host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, accountCurrent?: () => void): Promise<void> {
  const disconnected = requestAbortSignal(request, response, new ActionError("actions.cancelled", "Management connection closed", { text_key: "common.error.cancelled" }));
  try {
    const fields = ["operation", "home_id", "database_path", "project_id", "call_id", "capability", "input", "evidence"];
    if (Object.keys(body).some(key => !fields.includes(key))
      || typeof body.database_path !== "string" || typeof body.project_id !== "string" || !body.project_id.trim()
      || !isUuid(body.call_id)) throw new ActionError("actions.input_invalid", "Invalid management transport arguments", { text_key: "common.error.invalid" });
    if (body.home_id !== actionGatewayHomeId(home)) throw new ActionError("actions.home_mismatch", "Management call belongs to another Home", { text_key: "common.error.forbidden" });
    const capability = body.capability;
    if (!capability || typeof capability !== "object" || Array.isArray(capability) || Object.keys(capability).some(key => !["capability_id"].includes(key))
      || !("capability_id" in capability) || typeof capability.capability_id !== "string") throw new ActionError("actions.input_invalid", "Invalid management capability reference", { text_key: "common.error.invalid" });
    // Only the platform's protected review operations (44B: no plugin declares management actions).
    const review = (Object.keys(trustedReviewActions) as Array<keyof typeof trustedReviewActions>).find(name =>
      trustedReviewActions[name].capability_id === capability.capability_id);
    if (!review) throw new ActionError("actions.missing", "Management action or version unavailable", { text_key: "common.error.not-found" });
    const project = catalogManagementProject(home, body.database_path);
    if (!project || project.project_id !== body.project_id) throw new ActionError("actions.scope_mismatch", "Project database does not belong to this Home", { text_key: "common.error.forbidden" });
    const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
    await withCallId(body.call_id, async () => {
      try {
        if (body.evidence !== undefined) throw new ActionError("actions.input_invalid", "Management supplies decision evidence", { text_key: "common.error.invalid" });
        const result = await invokeProjectReviewManagement(host, reference, review, body.input, String(body.call_id), disconnected.signal, accountCurrent);
        if (!response.destroyed) sendJson(response, 200, { result, ...recordedCallIdField() });
        else if (!response.writableEnded) {
          response.statusCode = 200;
          response.end();
        }
      }
      catch (error) { const refused = actionErrorResponse(error); if (!response.destroyed) sendJson(response, refused.status, { ...refused.body, ...recordedCallIdField() }); }
    });
  } catch (error) { const refused = actionErrorResponse(error); if (!response.destroyed) sendJson(response, refused.status, refused.body); }
  finally { disconnected.dispose(); }
}
