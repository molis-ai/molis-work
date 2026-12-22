import { type ActionCallContext, type ActionClient, ActionError, type ActionReference, intakeMaterial, platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_NOTIFICATION_DELIVERY_ACTOR, type PluginInstanceRecord, type PluginManifest, type PluginNotificationClient, type PluginNotificationDelivery, type PluginNotificationDeliveryReceipt, type PluginNotificationInput, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, pluginInvocationReadOnly, PluginNotificationQueue, type PluginNotificationRow, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import { effectivePluginManifests } from "./effective-plugin-manifests.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { type InstallationDirectoryClient, installedPluginManifest } from "./installed-stage-identity.js";
import { NOTIFICATIONS_WRITE_PERMISSION } from "./plugin-callers.js";
import { pluginInstallRecords } from "./plugin-install-records.js";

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

/** A plugin of the project that declares `notifications.receive`, with the permissions its receiving action asks for. */
export interface NotificationReceiver {
  readonly plugin_id: string;
  readonly reference: ActionReference;
  readonly permissions: readonly string[];
}

export interface NotificationDeliveryPorts {
  readonly project_id: string;
  readonly queue: PluginNotificationQueue;
  readonly client: ActionClient;
  /** The plugins the project has now that declare they take notifications, in the order they are offered one. */
  readonly receivers: () => readonly NotificationReceiver[];
  /** The sender's name as its Manifest gives it. */
  readonly senderName: (pluginId: string) => string;
  readonly signal?: AbortSignal;
}

/** The receiver is not there for this call (not registered, disabled, or missing what it needs): the notification waits, it did not fail. */
const UNAVAILABLE = new Set(["actions.missing", "actions.plugin_disabled", "actions.dependency_missing", "actions.unavailable"]);
const ERROR_CODE_SHAPE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

/** The receivers a set of Manifests declares: each plugin's action whose intake accepts `notification` (contract-design §2.3). */
export function declaredNotificationReceivers(manifests: Iterable<PluginManifest>): NotificationReceiver[] {
  const receivers: NotificationReceiver[] = [];
  for (const manifest of manifests) {
    const definition = manifest.actions?.find(item => intakeMaterial(item.action.intake, "notification"));
    if (definition) receivers.push({ plugin_id: manifest.plugin_uuid, reference: { capability_id: definition.capability_id, provider_id: manifest.plugin_uuid }, permissions: definition.action.permissions });
  }
  return receivers;
}

/** The Manifests a project has now: effective declarations for the partition plus active installations in its library. */
export function projectNotificationSources(db: PluginRuntimeDatabase, projectId?: string, home?: string): Pick<NotificationDeliveryPorts, "receivers" | "senderName"> {
  const manifests = (): Map<string, PluginManifest> => {
    const byId = new Map<string, PluginManifest>(effectivePluginManifests(projectId, home).map(manifest => [manifest.plugin_uuid, manifest] as const));
    for (const record of pluginInstallRecords(db).list()) {
      if (record.state === "uninstalled" || record.state === "disabled" || byId.has(record.plugin_id)) continue;
      const installed = installedPluginManifest(db, record.install_id);
      if (installed) byId.set(record.plugin_id, installed.manifest);
    }
    return byId;
  };
  return {
    receivers: () => declaredNotificationReceivers(manifests().values()),
    senderName: pluginId => manifests().get(pluginId)?.name ?? installedPluginManifest(db, pluginId)?.manifest.name ?? pluginId,
  };
}

/**
 * Hands the queued notifications of one project to the receiver its plugins declare (D6-2). The platform calls the receiving action as
 * itself (the workflow audience under `PLUGIN_NOTIFICATION_DELIVERY_ACTOR`) with only the permissions that action declares; a receiver
 * keeps the content, the queue keeps the record that a key was used. With no receiver that can take it now a notification stays queued
 * and is offered again at the next flush; one that fails stays queued with the code of the failure. One the receiver kept but could not
 * judge afterwards is delivered, and its receipt's code is logged. Flushes of a project run one after another, so a notification is never
 * offered twice at once.
 */
export function createNotificationDelivery(ports: NotificationDeliveryPorts) {
  let chain: Promise<void> = Promise.resolve();
  const deliver = async (row: PluginNotificationRow): Promise<void> => {
    const delivery: PluginNotificationDelivery = { notification_id: row.notification_id, sender_plugin_id: row.sender_plugin_id, sender_name: ports.senderName(row.sender_plugin_id),
      sender_install_id: row.sender_install_id, sender_generation: row.sender_generation, key: row.key, title: row.title, summary: row.summary, body: row.body,
      open_plugin_id: row.open_plugin_id, created_at: row.created_at };
    for (const receiver of ports.receivers()) {
      const caller: ActionCallContext = { actor_id: PLUGIN_NOTIFICATION_DELIVERY_ACTOR, project_id: ports.project_id, audience: "workflow", principal: { kind: "system" },
        permissions: [...receiver.permissions], ...(ports.signal ? { signal: ports.signal } : {}) };
      try {
        const receipt = await ports.client.invoke(caller, receiver.reference, delivery) as PluginNotificationDeliveryReceipt;
        ports.signal?.throwIfAborted();
        if (typeof receipt?.item_id !== "string") throw new ActionError("actions.output_invalid", "Notification receiver returned no valid receipt", { text_key: "common.error.internal" });
        ports.queue.delivered(row.notification_id, receipt.item_id, new Date().toISOString());
        // The receiver kept the item and judging it failed afterwards (D4-d): delivered all the same, and logged by its code alone. The code
        // is the receiver's to give, so only one shaped like a code (`<owner>.<reason>`) is written to the log, never other text it sent.
        if (receipt.judgment_error_code !== undefined) {
          const code = typeof receipt.judgment_error_code === "string" && ERROR_CODE_SHAPE.test(receipt.judgment_error_code) ? { error_code: receipt.judgment_error_code } : {};
          hostLog.warn("plugin_notifications", "judgment_failed", undefined, { project_id: ports.project_id, notification_id: row.notification_id, receiver: receiver.plugin_id, ...code });
        }
        return;
      } catch (error) {
        ports.signal?.throwIfAborted();
        if (error instanceof ActionError && UNAVAILABLE.has(error.code)) continue;
        if (error instanceof ActionError && ["cancelled", "forbidden"].includes(error.kind ?? platformErrorKind(error.code) ?? "")) throw error;
        ports.queue.failed(row.notification_id, error instanceof ActionError ? error.code : "plugin.notification_delivery_failed");
        hostLog.warn("plugin_notifications", "delivery_failed", error, { project_id: ports.project_id, notification_id: row.notification_id, receiver: receiver.plugin_id });
        return;
      }
    }
  };
  const flush = (): Promise<void> => {
    const run = chain.then(async () => {
      const through = ports.queue.pendingThrough(ports.project_id);
      if (!through) return;
      let batch = 0;
      let after: { created_at: string; notification_id: string } | undefined;
      for (;;) {
        ports.signal?.throwIfAborted();
        const rows = ports.queue.pending(ports.project_id, after, through);
        if (!rows.length) break;
        if (++batch === 2) hostLog.warn("plugin_notifications", "batched_delivery", undefined, { project_id: ports.project_id, batch_size: rows.length });
        for (const row of rows) { ports.signal?.throwIfAborted(); await deliver(row); }
        after = rows.at(-1)!;
      }
    });
    chain = run.catch(() => undefined);
    return run;
  };
  return Object.freeze({ flush });
}

export type NotificationDelivery = ReturnType<typeof createNotificationDelivery>;

/**
 * A project's notifications as its runtime opens, after its providers are registered: the delivery is bound to its database, and what
 * was queued while no receiver could take it (or before this Host stopped) is offered again. The judgments a delivered item starts are
 * the receiver's own (Feed's, in its action); a failed one comes back as the receipt's `judgment_error_code`.
 */
export function bindProjectNotifications(db: SqliteDatabase, projectId: string, client: ActionClient, home?: string): void {
  const delivery = createNotificationDelivery({ project_id: projectId, queue: new PluginNotificationQueue(db), client, ...projectNotificationSources(db, projectId, home) });
  bindPluginNotificationDelivery(db, delivery);
  void delivery.flush().catch(error => hostLog.warn("plugin_notifications", "flush_failed", error, { project_id: projectId }));
}
