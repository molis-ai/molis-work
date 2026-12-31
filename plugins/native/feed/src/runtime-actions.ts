import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDueClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { collectPagesSync } from "@molis-ai/molis-work-plugin-sdk";
import type { FeedApplication } from "./application.js";
import { feedAttachmentActions } from "./attachments.js";
import { feedArtifactPreview, feedContentActions, feedDirectoryListAction, feedRunningAction, feedSearchEntriesAction, feedSourceSubjectAction, feedSubjectAction, feedWorkEventsAction } from "./content-actions.js";
import { pullSchedule } from "./source-plan.js";
import { FEED_INBOX_ACTIONS, feedInboxActions } from "./inbox-actions.js";
import { feedInformationPlanAction } from "./information-plan.js";
import { feedItemActions } from "./item-actions.js";
import { feedPresentationActions, rulePublication, sourcePublication } from "./platform-actions.js";
import { feedQueryActions } from "./query-actions.js";
import { feedRuleActions } from "./rule-actions.js";
import { feedSourceActions } from "./source-actions.js";

const DUE_SOURCE = "source:";
/** The source a due entry is for, or null when it is for something else. */
export const dueSourceId = (entryKey: string): string | null => entryKey.startsWith(DUE_SOURCE) ? entryKey.slice(DUE_SOURCE.length) : null;

/** One entry in the platform's due registry for each source that is pulled on its own; the platform repeats it by the source's interval. */
export function syncFeedDue(due: PluginDueClient | undefined, feed: Pick<FeedApplication, "sources">, projectId: string): void {
  if (!due) return;
  const wanted = new Set<string>();
  for (const source of feed.sources.list(projectId)) {
    const schedule = pullSchedule(source), key = DUE_SOURCE + source.source_id;
    if (!schedule) continue;
    wanted.add(key);
    due.repeat(key, { every_minutes: schedule.interval_minutes, from: schedule.next_pull_at });
  }
  for (const { entry_key } of collectPagesSync(cursor => due.list({ cursor }))) if (!wanted.has(entry_key)) due.cancel(entry_key);
}

const FEED_PULL = "sources:pull_public_feed", QUERY_PULL = "sources:pull_query", REPOSITORY_READ = "sources:read_repository";
const CONNECTIONS = "connections:use", CONNECTOR_PULL = "sources:pull_connector", EVIDENCE = "evidence:read", EVIDENCE_COLLECT = "evidence:collect";
const PULLS = [FEED_PULL, QUERY_PULL, REPOSITORY_READ, CONNECTOR_PULL];
const CAPTURE = "artifact:write";
const JUDGE = ["attention:write", "judgments:write"];

const PLATFORM_NEEDS: ReadonlyMap<ActionDefinition, readonly string[]> = new Map<ActionDefinition, readonly string[]>([
  [feedSourceActions.register, PULLS], [feedSourceActions.update, PULLS], [feedSourceActions.schedule, PULLS], [feedSourceActions.enabled, PULLS],
  [feedSourceActions.add_account, [CONNECTOR_PULL]], [feedSourceActions.restore, PULLS],
  [feedSourceActions.discard, [FEED_PULL, "attention:write", CONNECTIONS]],
  [feedSourceActions.delete, [FEED_PULL, "attention:write", "context-ledger:write", CONNECTIONS, EVIDENCE_COLLECT]],
  [feedSourceActions.sync, [FEED_PULL, QUERY_PULL, REPOSITORY_READ, CONNECTIONS, CONNECTOR_PULL, ...JUDGE, EVIDENCE_COLLECT, EVIDENCE, CAPTURE]],
  [feedSourceActions.retry, [CONNECTIONS, CONNECTOR_PULL, ...JUDGE, EVIDENCE, CAPTURE]],
  [feedSourceActions.wake, [FEED_PULL, QUERY_PULL, REPOSITORY_READ, ...JUDGE, CONNECTIONS, CONNECTOR_PULL, EVIDENCE_COLLECT, EVIDENCE, CAPTURE, "notifications:write"]],
  [feedSourceActions.disconnect, [CONNECTIONS]],
  [feedInboxActions.material, [CONNECTIONS, EVIDENCE]],
  [feedQueryActions.snapshot, [EVIDENCE]], [feedQueryActions.item, [EVIDENCE]], [feedInboxActions.content, [EVIDENCE]], [feedRuleActions.previewJudgment, [EVIDENCE, ...JUDGE]],
  [feedRuleActions.preview, [EVIDENCE]], [feedContentActions.read, [EVIDENCE]], [feedSubjectAction, [EVIDENCE]], [feedWorkEventsAction, [EVIDENCE]],
  [feedQueryActions.linkedContext, [EVIDENCE]], [feedRuleActions.recommendations, [EVIDENCE]],
  [feedContentActions.receive, [EVIDENCE, ...JUDGE, CAPTURE]], [feedRuleActions.evaluate, [EVIDENCE, ...JUDGE, CAPTURE]],
  [feedInboxActions.admit, ["attention:write"]], [feedItemActions.inbox, ["attention:write"]],
  [feedItemActions.disposition, ["attention:write"]], [feedItemActions.restore, ["attention:write"]], [feedItemActions.undoIgnore, ["attention:write"]],
  [feedItemActions.leaveInbox, ["attention:write"]], [feedItemActions.putBack, ["attention:write"]],
  [feedItemActions.promote, ["attention:write", "context-ledger:write"]],
]);

export const SELF_COMMITTING: ReadonlySet<ActionDefinition> = new Set<ActionDefinition>([
  feedSourceActions.register, feedSourceActions.update, feedSourceActions.add_account, feedSourceActions.sync, feedSourceActions.retry,
  feedSourceActions.delete, feedSourceActions.discard, feedSourceActions.restore, feedSourceActions.wake, feedRuleActions.create, feedRuleActions.update, feedRuleActions.restore, feedRuleActions.changeSlot, feedItemActions.promote, feedAttachmentActions.save,
]);
const CONCURRENT: ReadonlySet<ActionDefinition> = new Set<ActionDefinition>([
  ...SELF_COMMITTING, feedContentActions.receive, feedRuleActions.evaluate,
  feedItemActions.disposition, feedItemActions.restore, feedItemActions.undoIgnore, feedItemActions.leaveInbox, feedItemActions.putBack,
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

export const GOAL_CONTRACT = { capability_id: "goals.contract.read" };

export const FEED_PROJECT_ACTIONS: ActionDefinition[] = [
  ...[
    feedArtifactPreview, ...Object.values(feedContentActions), ...Object.values(feedQueryActions), ...Object.values(feedRuleActions),
    ...Object.values(feedItemActions), ...Object.values(feedSourceActions), ...FEED_INBOX_ACTIONS,
    feedSubjectAction, feedSourceSubjectAction, feedSearchEntriesAction, feedDirectoryListAction, feedRunningAction,
    feedWorkEventsAction, feedInformationPlanAction, ...feedPresentationActions, ...Object.values(feedAttachmentActions),
  ].map(runtimeAction),
];

export const FEED_ACTIONS: ActionDefinition[] = [
  ...FEED_PROJECT_ACTIONS, ...sourcePublication.actions.map(runtimeAction), ...rulePublication.actions.map(runtimeAction),
];

export const FEED_ACTION_PERMISSIONS: string[] = [...new Set(FEED_ACTIONS.flatMap(definition => definition.action.permissions))];
