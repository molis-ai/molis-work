import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { retentionActions } from "@molis-ai/molis-work-service-observation";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { bindLocalWebActions } from "./local-web-actions.js";
import { dispatchNativePluginJsonHttp } from "./native-plugin-http.js";
import { pluginPageRequest } from "./plugin-page-authority.js";

function routeDefinition(method: "GET" | "POST", pathname: string): ActionDefinition | undefined {
  switch (pathname) {
    case "/api/observation/preferences/read":
      return retentionActions.read;
    case "/api/observation/preferences/write":
      return method === "POST" ? retentionActions.write : undefined;
    case "/api/observation/settings":
      return observationActions.settingsGet as ActionDefinition;
    case "/api/observation/space":
      return observationActions.spaceGet as ActionDefinition;
    case "/api/observation/settings/set":
      return method === "POST" ? observationActions.settingsSet as ActionDefinition : undefined;
    case "/api/observation/coverage":
      return method === "POST" ? observationActions.coverageGet as ActionDefinition : undefined;
    case "/api/observation/records":
      return method === "POST" ? observationActions.recordsQuery as ActionDefinition : undefined;
    // 设置 › 用量与费用 (75-A) counts with the platform's one summary, as the person, under its own consent (`use: "statistics"`).
    case "/api/observation/summary":
      return method === "POST" ? observationActions.recordsSummarize as ActionDefinition : undefined;
    case "/api/observation/evidence":
      return method === "POST" ? observationActions.evidenceGet as ActionDefinition : undefined;
    case "/api/observation/cleanup/preview":
      return method === "POST" ? observationActions.cleanupPreview as ActionDefinition : undefined;
    case "/api/observation/cleanup/apply":
      return method === "POST" ? observationActions.cleanupApply as ActionDefinition : undefined;
    default:
      return undefined;
  }
}

/**
 * The person's local Web transport for reading and managing work records (`/api/observation/*`, except `/api/observation/ui`
 * which stays behind `observationShellDoor`). Isolated plugin pages are refused (`S-observation-records` 10).
 */
export async function handleObservationHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects,
  project?: LocalHostProjectReference,
): Promise<boolean> {
  if (!url.pathname.startsWith("/api/observation/") || url.pathname === "/api/observation/ui") return false;
  const controller = new AbortController();
  const cancel = () => controller.abort(new ActionError("actions.cancelled", "Observation request closed", { text_key: "common.error.cancelled" }));
  const disconnected = () => { if (!response.writableEnded) cancel(); };
  request.once("aborted", cancel);
  response.once("close", disconnected);
  try {
    return await dispatchNativePluginJsonHttp(request, response, url, {
      prefix: "/api/observation",
      maxBodyBytes: 64_000,
      async handle({ method, pathname, body }) {
        const definition = routeDefinition(method, pathname);
        if (!definition) return null;
        if (pluginPageRequest(request)) {
          throw new ActionError("actions.forbidden", "Plugin pages cannot manage personal observations", { text_key: "common.error.forbidden" });
        }
        // The panel can never use the person's always-on lookback or the evaluation switch.
        if (pathname === "/api/observation/summary" &&
          (!body || body.use !== "statistics" || !body.since || !body.until || body.include_simulated || body.source_classes || body.replay_id)) {
          throw new ActionError("actions.input_invalid", "Usage requires its own consent, a window and real records", { text_key: "common.error.invalid" });
        }
        const actions = bindLocalWebActions(host, project, LOCAL_OWNER_PERMISSIONS, {
          signal: controller.signal,
          user_action: () => ({
            source: "web",
            conversation_ref: `web:${project?.project_id ?? "home"}`,
            message_ref: `web:${randomUUID()}`,
          }),
        });
        const answer = await actions.invoke(definition, body);
        return { status: 200, body: answer };
      },
    });
  } finally {
    request.off("aborted", cancel);
    response.off("close", disconnected);
  }
}
