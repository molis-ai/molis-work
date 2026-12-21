import type { IncomingMessage, ServerResponse } from "node:http";
import type { ActionDefinition, BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { pluginRouteControl } from "./plugin-route-control.js";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { readLocalWebBody as readBody, requestAbortSignal, sendLocalWebJson as sendJson, writeLocalJson } from "./web-http.js";

const ROUTES: Readonly<Record<string, ActionDefinition<unknown, unknown>>> = {
  "/api/publishing/preview": publishingActions.preview,
  "/api/publishing/publish": publishingActions.publish,
  "/api/publishing/resume": publishingActions.resume,
  "/api/publishing/targets": publishingActions.targets,
  "/api/publishing/published": publishingActions.published,
  "/api/publishing/withdraw": publishingActions.withdraw,
  "/api/publishing/references": publishingActions.references,
  "/api/publishing/reference": publishingActions.reference,
  "/api/publishing/open": publishingActions.open,
  "/api/publishing/choose": publishingActions.choose,
  "/api/publishing/save-copy": publishingActions.saveCopy,
};

/** Workbench transport for publishing and references: each body is the action's own input, checked by its schema, with the local person's authority. */
export async function handlePublishingHttp(request: IncomingMessage, response: ServerResponse, url: URL, actions: () => BoundActionClient): Promise<boolean> {
  const action = Object.hasOwn(ROUTES, url.pathname) ? ROUTES[url.pathname] : undefined;
  if (!action) return false;
  if (request.method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
  const disconnected = requestAbortSignal(request, response);
  try {
    // A page that goes away stops what it was reading. A write goes on: it is recorded, and the page that comes back reads what happened.
    const control = action.operation === "query" ? pluginRouteControl(disconnected.signal, () => {}) : undefined;
    sendJson(response, 200, await actions().invoke(action, await readBody(request), control));
  } catch (error) {
    const failure = localizeActionErrorResponse(error);
    writeLocalJson(response, failure.status, failure.body);
  } finally { disconnected.dispose(); }
  return true;
}
