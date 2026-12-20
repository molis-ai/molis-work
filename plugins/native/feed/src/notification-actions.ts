import { ActionError, bindActionHandler, retainActionAuthority, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PLUGIN_NOTIFICATION_DELIVERY_ACTOR, PLUGIN_NOTIFICATION_DELIVERY_INPUT_SCHEMA, PLUGIN_NOTIFICATION_DELIVERY_RECEIPT_SCHEMA, type PluginNotificationDeliveryReceipt } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { FeedApplication } from "./application.js";

/**
 * Feed takes the platform's notifications (D6-2, specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md §4): a plugin that
 * sends one writes it to the platform's queue, and the platform hands it to the receiver: an intake that accepts `notification`.
 * This action is that receiver. It is not a person's or a workflow's action: only the platform's notification service calls it (the
 * workflow audience with `PLUGIN_NOTIFICATION_DELIVERY_ACTOR`), and any other caller is refused.
 */
export const feedNotificationActions = {
  receive: { capability_id: "feed.notifications.receive", operation: "command", action: {
    title: "接收平台通知", description: "把插件发给平台的通知收进 Feed 的「插件发送的通知」来源，并按当前规则判断；判断失败时消息照样留下，回执只带失败的码；只由平台的通知服务调用",
    kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["workflow"], permissions: ["feed:read", "feed:write", "inbox:write"], subject_kinds: [],
    // The capture rules and the Inbox's next-step judgment of what it keeps may ask a model.
    execution: { cost: "metered" },
    input_schema: PLUGIN_NOTIFICATION_DELIVERY_INPUT_SCHEMA, output_schema: PLUGIN_NOTIFICATION_DELIVERY_RECEIPT_SCHEMA,
    intake: { intake_id: "notification", item_kind: "feed_item", accepts: [{ kind: "notification" }] },
  } } as ActionDefinition<InferActionInput<typeof PLUGIN_NOTIFICATION_DELIVERY_INPUT_SCHEMA>, PluginNotificationDeliveryReceipt>,
} as const;
export const FEED_NOTIFICATION_ACTIONS: readonly ActionDefinition[] = Object.values(feedNotificationActions);

export interface FeedNotificationPorts {
  /** The Feed application a delivery writes through, its judgments run under the delivering call's authority. */
  feed(caller: ActionExecutionContext): FeedApplication;
}

export function createFeedNotificationHandlers(projectId: string, ports: FeedNotificationPorts): ActionHandlerBinding[] {
  // Not an `async` function: what it writes happens before its first wait, so a Runtime's writer commits it as one write, and a failure there
  // (the wrong caller, a cancelled call) is thrown, not returned, and rolls the whole write back.
  return [bindActionHandler(feedNotificationActions.receive, (input, caller) => {
    if (caller.actor_id !== PLUGIN_NOTIFICATION_DELIVERY_ACTOR || caller.audience !== "workflow") {
      throw new ActionError("actions.forbidden", "Only the platform notification service may deliver to Feed", { text_key: "common.error.forbidden" });
    }
    const feed = ports.feed(caller);
    const sourceId = "plugin-notifications:" + input.sender_plugin_id;
    const source = feed.sources.list(projectId).find(item => item.source_id === sourceId) ?? feed.sources.upsert({
      project_id: projectId, source_id: sourceId, kind: "plugin", definition_id: null, sync_kind: "manual", name: input.sender_name,
      description: tryUiText("feed.notification.source-description") ?? "Notifications sent by plugins", status: "active", enabled: true, origin: "molis_work", config: {}, schedule: { mode: "manual" },
      credential_ref: null, account_label: null, last_sync_at: null, last_outcome: null, last_error_code: null,
      imported_at: input.created_at, updated_at: input.created_at, item_count: 0, cursor: null,
    });
    let receipt!: PluginNotificationDeliveryReceipt;
    const deliveryCaller = retainActionAuthority(caller, feedNotificationActions.receive);
    // Concurrent delivery judges only the item and Inbox entry it ingested, under its own authority, never draining other producers' queue.
    const judged = feed.ingestItemJudged(
      {
        source,
        externalId: JSON.stringify([input.sender_install_id, input.sender_generation, input.key]),
        title: input.title,
        summary: input.summary,
        body: input.body,
        url: `/projects/${encodeURIComponent(projectId)}/plugins/${encodeURIComponent(input.open_plugin_id)}`,
        occurredAt: input.created_at,
        attention: { reason: "source_rule", detail: { plugin: input.sender_plugin_id, installation: input.sender_install_id } },
      },
      deliveryCaller,
      result => {
        caller.signal?.throwIfAborted();
        receipt = { item_id: result.item.item_id, created: result.created };
      },
    );
    // The item is kept when judging it fails afterwards (D4-d): the receipt says so with the failure's code, which the platform logs.
    return judged.then(() => receipt, (error: unknown): PluginNotificationDeliveryReceipt => {
      caller.assert_authority_current?.();
      return { ...receipt, judgment_error_code: error instanceof ActionError ? error.code : "actions.judgment_failed" };
    });
  })];
}
