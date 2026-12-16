import { randomUUID } from "node:crypto";
import {
  type PluginEventCursorRecord,
  type PluginEventRecoveryInput,
  type PluginEventRecoveryView,
  type PluginEventResolutionRecord,
  type PluginEventsRepository,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { eventRefusal } from "./event-contract.js";
import type { PluginHostLifecycle } from "./lifecycle.js";

interface RecoveryPorts {
  projectId: string;
  lifecycle: PluginHostLifecycle;
  repository: PluginEventsRepository;
  closed: boolean;
}

function recoveryView(ports: RecoveryPorts, cursor: PluginEventCursorRecord) {
  const event = ports.repository.list(ports.projectId, {
    source_plugin_id: cursor.source_plugin_id, event_type_id: cursor.event_type_id,
    type_version: cursor.type_version, since_sequence: cursor.delivered_sequence, limit: 1,
  })[0] ?? null;
  const current = ports.lifecycle.installation(cursor.subscriber_plugin_id);
  const subscribed = ports.lifecycle.contract(cursor.subscriber_plugin_id)?.subscribes.some(subscription =>
    subscription.event_type_id === cursor.event_type_id && subscription.type_version === cursor.type_version
      && subscription.from_plugin_ids.has(cursor.source_plugin_id));
  const refusal = ports.closed ? { text_key: "common.error.service-stopping" }
    : !current?.running ? { text_key: "common.error.plugin-unavailable" }
    : current.install_id !== cursor.subscriber_install_id || current.installation_generation !== cursor.subscriber_generation
      ? { text_key: "workbench.plugin-runtime.error.notification-reinstalled" }
    : !subscribed ? { text_key: "workbench.plugin-runtime.error.notification-unsubscribed" }
    : !event ? { text_key: "workbench.plugin-runtime.error.notification-missing" } : null;
  return {
    cursor, event, subscriber_name: ports.lifecycle.manifest(cursor.subscriber_plugin_id)?.name ?? cursor.subscriber_plugin_id,
    source_name: ports.lifecycle.manifest(cursor.source_plugin_id)?.name ?? cursor.source_plugin_id,
    subscriber_manifest_digest: current?.manifest_digest ?? null, can_recover: refusal === null, ...refusal,
  };
}

export function readEventRecoveries(ports: RecoveryPorts): PluginEventRecoveryView[] {
  return ports.repository.listCursors(ports.projectId).filter(cursor => cursor.state === "quarantined")
    .map(cursor => {
      const view = recoveryView(ports, cursor);
      return { ...view, unavailable_reason: view.text_key ? tryUiText(view.text_key) ?? null : null };
    });
}

/**
 * Host-only decision. The expected installation, manifest and event name what the person looked at: a reinstall, a changed plugin or
 * another event is refused. The cursor's own revision is not asked for (D6, last decision wins): a cursor still held on the same event
 * takes the decision, and one already settled elsewhere has nothing left to decide. Authority stays in the Host.
 */
export function resolveEventRecovery(ports: RecoveryPorts & { now(): Date; busy(pluginId: string, sourceId: string): boolean },
  actorId: string, input: PluginEventRecoveryInput): PluginEventResolutionRecord {
  if (!input || typeof input !== "object" || !["retry", "skip"].includes(input.decision)
    || (input.reason !== undefined && (typeof input.reason !== "string" || !input.reason.trim())) || !actorId.trim()
    || !Number.isSafeInteger(input.type_version) || input.type_version < 1
    || [input.subscriber_plugin_id, input.source_plugin_id, input.event_type_id, input.event_id,
      input.expected_install_id, input.expected_generation, input.expected_manifest_digest].some(value => typeof value !== "string" || !value)) {
    throw eventRefusal("plugin.event_recovery_invalid", "Invalid event recovery decision", { text_key: "workbench.plugin-runtime.error.review-notification" });
  }
  const previous = ports.repository.cursor(ports.projectId, input.subscriber_plugin_id, input,
    { install_id: input.expected_install_id, installation_generation: input.expected_generation });
  if (!previous || previous.state !== "quarantined") {
    throw eventRefusal("plugin.event_recovery_changed", "Event is no longer pending review", { text_key: "workbench.plugin-event-recovery.notification-has-been-handled-no-longer-available-close" });
  }
  const view = recoveryView(ports, previous);
  if (!view.can_recover || view.subscriber_manifest_digest !== input.expected_manifest_digest || view.event?.event_id !== input.event_id
    || ports.busy(input.subscriber_plugin_id, input.source_plugin_id)) {
    throw eventRefusal("plugin.event_recovery_changed", "Event or subscriber changed during review",
      { text_key: view.text_key ?? "workbench.plugin-runtime.error.review-notification" });
  }
  const at = ports.now().toISOString();
  const resolution: PluginEventResolutionRecord = {
    project_id: ports.projectId, subscriber_plugin_id: previous.subscriber_plugin_id,
    subscriber_install_id: previous.subscriber_install_id, subscriber_generation: previous.subscriber_generation,
    source_plugin_id: previous.source_plugin_id, event_type_id: previous.event_type_id, type_version: previous.type_version,
    event_id: view.event!.event_id, cursor_revision: previous.revision,
    decision: input.decision, ...(input.reason !== undefined ? { reason: input.reason } : {}), actor_id: actorId, resolved_at: at,
  };
  const next: PluginEventCursorRecord = {
    ...previous, revision: randomUUID(), state: "idle", retry_at: null, last_error_code: null, updated_at: at,
    delivered_sequence: input.decision === "skip" ? view.event!.sequence : previous.delivered_sequence,
  };
  if (!ports.repository.resolveCursor(previous, next, resolution)) {
    throw eventRefusal("plugin.event_recovery_changed", "Event recovery was already resolved", { text_key: "workbench.plugin-event-recovery.notification-has-been-handled-no-longer-available-close" });
  }
  return resolution;
}
