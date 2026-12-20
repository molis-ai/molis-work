import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest, PluginNotificationClient, PluginNotificationInput, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InstallationDirectoryClient } from "./plugin-installation-directory.js";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, PluginNotificationQueue, pluginInvocationReadOnly } from "@molis-ai/molis-work-plugin-runtime";
import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import type { NotificationDelivery } from "./plugin-notification-delivery.js";
import { NOTIFICATIONS_WRITE_PERMISSION } from "./plugin-service-permissions.js";

const deliveries = new WeakMap<object, NotificationDelivery>();

/** Project composition supplies the delivery that hands the project's queued notifications to the receiver its plugins declare (D6-2). */
export function bindPluginNotificationDelivery(db: object, delivery: NotificationDelivery): void {
  deliveries.set(db, delivery);
}

export function pluginNotificationsFor(manifest: PluginManifest, context: PluginStartContext,
  connection: object | undefined, projectId: string, assertActive: () => void, record: () => PluginInstanceRecord | null, installations?: InstallationDirectoryClient): PluginNotificationClient | undefined {
  if (!connection || !("transaction" in connection) || typeof connection.transaction !== "function") return undefined;
  const db = connection as SqliteDatabase, generation = record()?.installation_generation;
  const check = (scope: ReturnType<typeof currentPluginInvocation>) => {
    assertActive(); context.requireGrant(NOTIFICATIONS_WRITE_PERMISSION);
    const current = record();
    if (!generation || current?.installation_generation !== generation || current.state !== "running") {
      throw new ActionError("actions.forbidden", "Notification sender stopped or lost permission", { text_key: "common.error.forbidden" });
    }
    if (!scope || scope.caller.project_id !== projectId || pluginInvocationReadOnly(scope)) {
      throw new ActionError("actions.forbidden", "Notifications require a writable call in the current project", { text_key: "common.error.forbidden" });
    }
    assertCapturedPluginActionCurrent(scope, context);
    if ("scene" in scope || "definition" in scope && (scope.definition.action.scheduling !== "concurrent" || !scope.definition.action.permissions.includes(NOTIFICATIONS_WRITE_PERMISSION))
      || "job" in scope && !scope.caller.permissions.includes(NOTIFICATIONS_WRITE_PERMISSION)) throw new ActionError("actions.forbidden", "Notification sender lacks a concurrent action or job with write permission", { text_key: "common.error.forbidden" });
  };
  const validateTarget = (input: PluginNotificationInput): string => {
    for (const field of ["key", "title", "summary", "body"] as const) {
      if (typeof input[field] !== "string" || (field !== "summary" && !input[field].trim())) {
        throw new ActionError("actions.input_invalid", `Invalid notification field: ${field}`, { text_key: "common.error.invalid" });
      }
    }
    const target = input.open_plugin_id ?? manifest.plugin_uuid;
    if (typeof target !== "string" || target !== manifest.plugin_uuid && !installations?.list().some(item => item.plugin_id === target)) {
      throw new ActionError("actions.input_invalid", "Notification target is not installed in this project", { text_key: "workbench.plugin-notification.error.target-missing" });
    }
    return target;
  };
  return Object.freeze<PluginNotificationClient>({
    send: async input => {
      const scope = currentPluginInvocation();
      check(scope);
      const target = validateTarget(input);
      if (scope && "definition" in scope) await scope.caller.beforeEffect();
      check(scope);
      const queued = db.transaction(() => {
        check(scope);
        const result = new PluginNotificationQueue(db).enqueue({ project_id: projectId, sender_plugin_id: manifest.plugin_uuid,
          sender_install_id: context.install_id, sender_generation: String(generation), key: input.key, title: input.title, summary: input.summary, body: input.body,
          open_plugin_id: target, created_at: new Date().toISOString() });
        check(scope);
        return result;
      }).immediate();
      await (deliveries.get(db)?.flush() ?? Promise.resolve());
      return Object.freeze({ notification_id: queued.notification_id, created: queued.created });
    },
  });
}
