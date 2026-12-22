import type { ActionDefinition, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDueClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ScheduleWakeupInput, ScheduleWakeupReply } from "@molis-ai/molis-work-contracts/services/scheduler";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import type { FeedApplication } from "./application.js";
import { feedArtifactPreview, feedContentActions, feedDirectoryListAction, feedSearchEntriesAction, feedSourceSubjectAction, feedSubjectAction, feedWorkEventsAction } from "./content-actions.js";
import { sourceDeletedAt } from "./contract/sources.js";
import { FEED_INBOX_ACTIONS, feedInboxActions } from "./inbox-actions.js";
import { feedInformationPlanAction } from "./information-plan.js";
import { feedItemActions } from "./item-actions.js";
import { FEED_NOTIFICATION_ACTIONS, feedNotificationActions, feedPresentationActions, feedRunsActions, rulePublication, sourcePublication } from "./platform-actions.js";
import { feedQueryActions } from "./query-actions.js";
import { feedRuleActions } from "./rule-actions.js";
import { feedRuntimeCaptureScene } from "./scenes.js";
import { feedSourceActions } from "./source-actions.js";

const wakeText = { type: "string", minLength: 1 } as const;
const wakeInput = { type: "object", properties: { job_id: wakeText, plugin_id: wakeText, capability_id: wakeText, object_ref: wakeText, due_at: wakeText }, required: ["job_id", "plugin_id", "capability_id", "object_ref", "due_at"] } as const;
export const FEED_WAKE_OBJECT = "sources";

export function feedWakeAction(tick: ActionDefinition) {
  return createActionDefinition<InferActionInput<typeof wakeInput>, ScheduleWakeupReply>("feed.sources.wake", "local_write", {
    title: "拉取到期来源", description: "平台的定时器叫醒 Feed：拉取已到期的来源，并更新各来源的下次拉取时间",
    audiences: ["plugin"], scheduling: "concurrent", invalidates: [], permissions: tick.action.permissions,
    ...(tick.action.explicit_plugin_permissions ? { explicit_plugin_permissions: tick.action.explicit_plugin_permissions } : {}),
    subject_kinds: [], input_schema: wakeInput,
    output_schema: { type: "object", properties: { status: { enum: ["ok", "failed", "plugin_unavailable"] }, detail: { type: "string" } } },
  });
}

function earliestFeedWakeAt(feed: Pick<FeedApplication, "sources">, projectId: string): string | null {
  let earliestMs = Number.POSITIVE_INFINITY;
  for (const source of feed.sources.list(projectId)) {
    if (sourceDeletedAt(source) !== null || !source.enabled || source.status === "paused" || source.status === "disconnected") continue;
    const schedule = source.schedule;
    if (schedule.mode !== "interval" || !schedule.enabled || !schedule.next_pull_at) continue;
    const parsed = Date.parse(schedule.next_pull_at);
    if (Number.isFinite(parsed) && parsed < earliestMs) earliestMs = parsed;
  }
  return Number.isFinite(earliestMs) ? new Date(earliestMs).toISOString() : null;
}

export function wakeTimeForInput(input: ScheduleWakeupInput, now: () => Date = () => new Date()): Date {
  const current = now(), dueMs = Date.parse(input.due_at);
  return Number.isFinite(dueMs) && dueMs > current.getTime() ? new Date(dueMs) : current;
}

export function syncFeedDue(due: PluginDueClient | undefined, feed: Pick<FeedApplication, "sources">, projectId: string): void {
  if (!due) return;
  const dueAt = earliestFeedWakeAt(feed, projectId);
  if (dueAt !== null) due.register({ entry_key: FEED_WAKE_OBJECT, due_at: dueAt });
  else due.cancel(FEED_WAKE_OBJECT);
}

const FEED_PULL = "sources:pull_public_feed", QUERY_PULL = "sources:pull_query", REPOSITORY_READ = "sources:read_repository";
const CONNECTIONS = "connections:use", CONNECTOR_PULL = "sources:pull_connector", EVIDENCE = "evidence:read", EVIDENCE_COLLECT = "evidence:collect";
const PULLS = [FEED_PULL, QUERY_PULL, REPOSITORY_READ, CONNECTOR_PULL];
const CAPTURE = "artifact:write";
const SCENE = ["attention:write", "judgments:write"];

const PLATFORM_NEEDS: ReadonlyMap<ActionDefinition, readonly string[]> = new Map<ActionDefinition, readonly string[]>([
  [feedSourceActions.register, PULLS], [feedSourceActions.update, PULLS], [feedSourceActions.schedule, PULLS], [feedSourceActions.enabled, PULLS],
  [feedSourceActions.add_account, [CONNECTOR_PULL]],
  [feedSourceActions.delete, [FEED_PULL, "attention:write", "context-ledger:write", CONNECTIONS, EVIDENCE_COLLECT]],
  [feedSourceActions.sync, [FEED_PULL, QUERY_PULL, REPOSITORY_READ, CONNECTIONS, CONNECTOR_PULL, "attention:write", EVIDENCE_COLLECT, EVIDENCE, CAPTURE]],
  [feedSourceActions.tick, [FEED_PULL, QUERY_PULL, REPOSITORY_READ, "attention:write", CONNECTIONS, CONNECTOR_PULL, EVIDENCE_COLLECT, EVIDENCE, CAPTURE]],
  [feedSourceActions.disconnect, [CONNECTIONS]],
  [feedInboxActions.material, [CONNECTIONS, EVIDENCE]],
  [feedQueryActions.snapshot, [EVIDENCE]], [feedQueryActions.item, [EVIDENCE]], [feedInboxActions.content, [EVIDENCE]], [feedRuleActions.previewJudgment, [EVIDENCE, ...SCENE]],
  [feedRuleActions.preview, [EVIDENCE]], [feedContentActions.read, [EVIDENCE]], [feedSubjectAction, [EVIDENCE]], [feedWorkEventsAction, [EVIDENCE]],
  [feedQueryActions.linkedContext, [EVIDENCE]], [feedRuleActions.recommendations, [EVIDENCE]],
  [feedNotificationActions.receive, ["attention:write", EVIDENCE, "inbox:read", "model:invoke", "functions:invoke", "judgments:write", CAPTURE]],
  [feedContentActions.receive, [EVIDENCE, "attention:write", CAPTURE]], [feedRuleActions.evaluate, [EVIDENCE, ...SCENE, CAPTURE]],
  [feedRuleActions.create, SCENE], [feedRuleActions.update, SCENE],
  [feedInboxActions.admit, ["attention:write"]], [feedItemActions.inbox, ["attention:write"]],
  [feedItemActions.disposition, ["attention:write"]], [feedItemActions.restore, ["attention:write"]], [feedItemActions.undoIgnore, ["attention:write"]],
  [feedItemActions.promote, ["attention:write", "context-ledger:write", EVIDENCE]],
]);

export const SELF_COMMITTING: ReadonlySet<ActionDefinition> = new Set<ActionDefinition>([
  feedSourceActions.register, feedSourceActions.update, feedSourceActions.add_account, feedSourceActions.sync,
  feedSourceActions.delete, feedSourceActions.tick, feedRuleActions.create, feedRuleActions.update, feedItemActions.promote,
]);
const CONCURRENT: ReadonlySet<ActionDefinition> = new Set<ActionDefinition>([
  ...SELF_COMMITTING, feedContentActions.receive, feedNotificationActions.receive, feedRuleActions.evaluate,
  feedItemActions.disposition, feedItemActions.restore, feedItemActions.undoIgnore,
]);

const runtimeAction = (definition: ActionDefinition): ActionDefinition => {
  const needs = PLATFORM_NEEDS.get(definition) ?? [], concurrent = CONCURRENT.has(definition);
  const permissions = [...definition.action.permissions, ...needs];
  const explicitFeedRead = permissions.includes("feed:read");
  return needs.length === 0 && !concurrent && definition.operation !== "command" && !explicitFeedRead ? definition
    : {
      ...definition,
      action: {
        ...definition.action,
        ...(definition.operation === "command" && !definition.action.invalidates ? { invalidates: [] } : {}),
        permissions,
        ...(explicitFeedRead ? { explicit_plugin_permissions: ["feed:read"] as const } : {}),
        ...(concurrent ? { scheduling: "concurrent" as const } : {}),
      },
    };
};

export const WAKE = feedWakeAction(runtimeAction(feedSourceActions.tick));
export const GOAL_CONTRACT = { capability_id: "goals.contract.read" };

export const FEED_PROJECT_ACTIONS: ActionDefinition[] = [
  ...[
    feedArtifactPreview, ...Object.values(feedContentActions), ...Object.values(feedQueryActions), ...Object.values(feedRuleActions),
    ...Object.values(feedItemActions), ...Object.values(feedSourceActions), ...FEED_INBOX_ACTIONS, ...FEED_NOTIFICATION_ACTIONS,
    feedSubjectAction, feedSourceSubjectAction, feedSearchEntriesAction, feedDirectoryListAction,
    feedWorkEventsAction, ...Object.values(feedRunsActions), feedInformationPlanAction, ...feedPresentationActions,
  ].map(runtimeAction),
  WAKE,
];

export const FEED_ACTIONS: ActionDefinition[] = [
  ...FEED_PROJECT_ACTIONS, ...sourcePublication.actions.map(runtimeAction), ...rulePublication.actions.map(runtimeAction),
];

export const FEED_ACTION_PERMISSIONS: string[] = [...new Set([...FEED_ACTIONS.flatMap(definition => definition.action.permissions), ...feedRuntimeCaptureScene.permissions])];
