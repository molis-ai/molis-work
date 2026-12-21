import type { HostActionClients, HostPersonEntry } from "./project-host-ports.js";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { observationActions, type ObservationReportInput } from "@molis-ai/molis-work-contracts/services/observation";
import { retentionActions } from "@molis-ai/molis-work-service-observation";
import { LOCAL_OWNER_PERMISSIONS, bindLocalWebActions } from "./local-web-actions.js";
import { dispatchNativePluginJsonHttp, readNativePluginJsonBody } from "./native-plugin-http.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { webEntryDoor } from "./web-entry-actions.js";
import { sendLocalWebJson as json, sendLocalWebRefusal, sendMethodNotAllowed } from "./web-http.js";

// ---- Shell UI stage reporting door ----

/**
 * The shell's only way to report its UI stages (specs/observation-collection/contract-design.md §4): the workbench's own route issues one
 * entry credential per request, and `observation.report@1` serves a `user` call only with it (`S-observation-records`).
 */
export const observationShellDoor = webEntryDoor<null>("observation:ui");

const UI_REPORT_ROUTE = "/api/observation/ui";
const MAX_UI_REPORT_BYTES = 1_200_000;

export async function handleObservationShellHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostActionClients, reference?: LocalHostProjectReference): Promise<boolean> {
  if (url.pathname !== UI_REPORT_ROUTE) return false;
  if (request.method !== "POST") { sendMethodNotAllowed(response, ["POST"]); return true; }
  try {
    const body = await readNativePluginJsonBody(request, MAX_UI_REPORT_BYTES), input = { facts: body.facts } as ObservationReportInput;
    json(response, 200, await observationShellDoor.invoke({ host, request, entry: null, ...(reference ? { reference } : {}) }, observationActions.report, input));
  } catch (error) {
    sendLocalWebRefusal(response, error);
  }
  return true;
}

// ---- Personal observation management HTTP routes ----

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

export async function handleObservationHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  host: HostPersonEntry,
  project?: LocalHostProjectReference,
): Promise<boolean> {
  if (!url.pathname.startsWith("/api/observation/") || url.pathname === UI_REPORT_ROUTE) return false;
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
