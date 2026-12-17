import { feedErrors } from "./contract/feed.js";
import { requireParam } from "./route-input.js";
import type { FeedPluginRouteHandler } from "./routes.js";
import type { FeedRouteHandlerPorts } from "./route-handler-ports.js";
import { feedSourceActions } from "./source-actions.js";

const SOURCE_ACTIONS = new Set(["pause", "resume", "sync", "disconnect"]);

export function createFeedSourceRouteHandlers(options: FeedRouteHandlerPorts): Record<string, FeedPluginRouteHandler> {
  return {
    // Source routes translate the URLs; every caller manages sources through the same registered Feed actions.
    "feed.sources.create": async ({ request }) => {
      const result = await options.actions.invoke(feedSourceActions.register, request.body);
      return { status: result.registered ? 201 : 200, body: result };
    },
    "feed.sources.add-account": async ({ request }) => {
      const result = await options.actions.invoke(feedSourceActions.add_account, { service: request.body.service,
        ...(request.body.integration_id === undefined ? {} : { integration_id: request.body.integration_id }), name: String(request.body.name ?? "") });
      return { status: result.registered ? 201 : 200, body: result };
    },
    "feed.sources.update": async ({ params, request }) => {
      const result = await options.actions.invoke(feedSourceActions.update, { source_id: requireParam(params.source_id, "source_id"),
        ...Object.fromEntries(["name", "description", "scope", "values"].flatMap(key => request.body[key] !== undefined ? [[key, request.body[key]]] : [])) });
      return { status: 200, body: result };
    },
    "feed.sources.delete": async ({ params, request }) => {
      const historyDecision = request.body.history_decision;
      if (historyDecision !== "retain_history" && historyDecision !== "delete_local_history") throw feedErrors.request_invalid("Source deletion needs a history decision", { key: "feed.ui.choose-what-do-local-history-either-option-stops" });
      const result = await options.actions.invoke(feedSourceActions.delete, { source_id: requireParam(params.source_id, "source_id"), history_decision: historyDecision });
      return { status: 200, body: result };
    },
    "feed.sources.schedule": async ({ params, request }) => {
      const input: Record<string, unknown> = { ...request.body, source_id: requireParam(params.source_id, "source_id") };
      const result = await options.actions.invoke(feedSourceActions.schedule, input);
      return { status: 200, body: result };
    },
    "feed.sources.action": async ({ params, request }) => {
      const sourceId = requireParam(params.source_id, "source_id");
      const action = params.action ?? "";
      if (!SOURCE_ACTIONS.has(action)) throw feedErrors.request_invalid("Unknown Feed source action", { key: "common.error.invalid" });
      const result = action === "pause" || action === "resume" ? await options.actions.invoke(feedSourceActions.enabled, { source_id: sourceId, enabled: action === "resume" })
        : action === "disconnect" ? await options.actions.invoke(feedSourceActions.disconnect, { source_id: sourceId })
        : await options.actions.invoke(feedSourceActions.sync, { source_id: sourceId,
          ...(typeof request.body.idempotency_key === "string" ? { idempotency_key: request.body.idempotency_key } : {}),
          ...(request.body.mode === "rebuild_cursor" ? { mode: "rebuild_cursor" as const } : {}) });
      return { status: 200, body: result };
    },
  };
}
