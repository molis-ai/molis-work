import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "../project-host-ports.js";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { evaluationActions } from "@molis-ai/molis-work-contracts/services/evaluation";
import { LOCAL_OWNER_PERMISSIONS } from "../local-owner-permissions.js";
import { bindLocalWebActions } from "../local-web-actions.js";
import { dispatchNativePluginJsonHttp } from "../native-plugin-http.js";
import { pluginPageRequest } from "../plugin-page-authority.js";

/** What 设置 › 评测 calls, each by the last part of its address. All are the person's own, and all are POST. */
const ROUTES: Readonly<Record<string, ActionDefinition>> = {
  "rounds/start": evaluationActions.roundsStart, "rounds/stop": evaluationActions.roundsStop, "rounds/resume": evaluationActions.roundsResume,
  "rounds/get": evaluationActions.roundsGet, "rounds/list": evaluationActions.roundsList,
  "samples/put": evaluationActions.samplesPut, "samples/list": evaluationActions.samplesList, "samples/remove": evaluationActions.samplesRemove,
  "samples/draft": evaluationActions.samplesDraft, "runs/get": evaluationActions.runsGet, "runs/list": evaluationActions.runsList, "reviews/record": evaluationActions.reviewsRecord,
  "experiments/list": evaluationActions.experimentsList,
} as Readonly<Record<string, ActionDefinition>>;

/**
 * The person's local Web transport for 设置 › 评测 (`/api/evaluation/*`). It mounts the evaluation first: an ordinary Home has none until its page
 * is used (BLIND-26). Isolated plugin pages are refused, as the actions' own audience (`user`, not delegated) would refuse their callers too.
 */
export async function handleEvaluationHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects): Promise<boolean> {
  if (!url.pathname.startsWith("/api/evaluation/")) return false;
  const controller = new AbortController();
  const cancel = () => controller.abort(new ActionError("actions.cancelled", "Evaluation request closed", { text_key: "common.error.cancelled" }));
  const disconnected = () => { if (!response.writableEnded) cancel(); };
  request.once("aborted", cancel);
  response.once("close", disconnected);
  try {
    return await dispatchNativePluginJsonHttp(request, response, url, {
      prefix: "/api/evaluation",
      maxBodyBytes: 2_000_000,
      async handle({ method, pathname, body }) {
        const definition = method === "POST" ? ROUTES[pathname.slice("/api/evaluation/".length)] : undefined;
        if (!definition) return null;
        if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot use the evaluation", { text_key: "common.error.forbidden" });
        host.mountEvaluation();
        const actions = bindLocalWebActions(host, undefined, LOCAL_OWNER_PERMISSIONS, {
          signal: controller.signal,
          user_action: () => ({ source: "web", conversation_ref: "web:evaluation", message_ref: `web:${randomUUID()}` }),
        });
        return { status: 200, body: await actions.invoke(definition, body) };
      },
    });
  } finally {
    request.off("aborted", cancel);
    response.off("close", disconnected);
  }
}
