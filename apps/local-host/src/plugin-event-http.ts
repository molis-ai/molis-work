import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PluginEventError, type PluginEventRecoveryInput } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginEventBus } from "@molis-ai/molis-work-plugin-runtime";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";

export function isPluginEventManagementPath(pathname: string): boolean {
  return pathname === "/api/plugins/runtime/events" || pathname === "/api/plugins/runtime/events/recover";
}

/** Called only after the local-user control and project guards, like Runtime upgrade/restart. */
export async function handlePluginEventHttp(request: IncomingMessage, response: ServerResponse, url: URL,
  input: { events: PluginEventBus; eventsFor?(pluginId: string): PluginEventBus | undefined; projectId: string; actorId: string }): Promise<void> {
  if (url.pathname === "/api/plugins/runtime/events" && request.method === "GET") {
    const pending = input.events.recoveries(input.projectId).map(view => {
      const owner = input.eventsFor?.(view.cursor.subscriber_plugin_id);
      const owned = owner && owner !== input.events
        ? owner.recoveries(input.projectId).find(row =>
            row.cursor.subscriber_plugin_id === view.cursor.subscriber_plugin_id
            && row.cursor.subscriber_install_id === view.cursor.subscriber_install_id
            && row.cursor.subscriber_generation === view.cursor.subscriber_generation
            && row.cursor.source_plugin_id === view.cursor.source_plugin_id
            && row.cursor.event_type_id === view.cursor.event_type_id
            && row.cursor.type_version === view.cursor.type_version) ?? view
        : view;
      if (owned.source_name !== owned.cursor.source_plugin_id) return owned;
      const sourceOwner = input.eventsFor?.(owned.cursor.source_plugin_id);
      const sourceRow = sourceOwner && sourceOwner !== owner
        ? sourceOwner.recoveries(input.projectId).find(row => row.cursor.source_plugin_id === owned.cursor.source_plugin_id)
        : undefined;
      return sourceRow && sourceRow.source_name !== owned.cursor.source_plugin_id ? { ...owned, source_name: sourceRow.source_name } : owned;
    });
    sendLocalWebJson(response, 200, { pending, history: input.events.recoveryHistory(input.projectId) });
    return;
  }
  if (url.pathname !== "/api/plugins/runtime/events/recover" || request.method !== "POST") {
    sendLocalWebJson(response, 405, { error: "Method not allowed" });
    return;
  }
  try {
    const body = await readLocalWebBody(request) as unknown as PluginEventRecoveryInput;
    const target = typeof body?.subscriber_plugin_id === "string" ? input.eventsFor?.(body.subscriber_plugin_id) ?? input.events : input.events;
    const resolution = target.recover(input.projectId, input.actorId, body);
    sendLocalWebJson(response, 200, { resolution });
  } catch (error) {
    if (!(error instanceof PluginEventError)) throw error;
    sendLocalWebRefusal(response, error.code === "plugin.event_recovery_invalid"
      ? new ActionError(error.code, "Invalid event recovery decision", { kind: "invalid", text_key: "common.error.invalid" })
      : new ActionError(error.code, "Event recovery target changed", {
        kind: "conflict", text_key: "workbench.plugin-event-recovery.notification-has-been-handled-no-longer-available-close",
      }));
  }
}
