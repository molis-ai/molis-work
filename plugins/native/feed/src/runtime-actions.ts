import { sourcePublication, rulePublication } from "./publication.js";
import { feedInformationPlanAction } from "./information-plan.js";
import { feedRunsActions } from "./missed-pulls.js";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { feedArtifactPreview } from "./artifact-preview.js";
import { feedContentActions, feedDirectoryListAction, feedSearchEntriesAction, feedSourceSubjectAction, feedSubjectAction } from "./content-actions.js";
import { feedPresentationActions } from "./presentation.js";
import { feedWorkEventsAction } from "./work-events.js";
import { FEED_INBOX_ACTIONS, feedInboxActions } from "./inbox-actions.js";
import { feedItemActions } from "./item-actions.js";
import { FEED_NOTIFICATION_ACTIONS, feedNotificationActions } from "./notification-actions.js";
import { feedQueryActions } from "./query-actions.js";
import { feedRuleActions } from "./rule-actions.js";
import { feedWakeAction } from "./runtime-wake.js";
import { feedRuntimeCaptureScene } from "./scenes.js";
import { feedSourceActions } from "./source-actions.js";

const FEED_PULL = "sources:pull_public_feed", QUERY_PULL = "sources:pull_query", REPOSITORY_READ = "sources:read_repository";
const CONNECTIONS = "connections:use", CONNECTOR_PULL = "sources:pull_connector", EVIDENCE = "evidence:read", EVIDENCE_COLLECT = "evidence:collect";
/**
 * Every pull a source can make on the clock, as Feed, with the account the person bound to it (`runtime-wake.ts`). Setting a source up changes
 * what and when those pulls take, so it declares them all: another plugin that changes it must hold them itself (batch 113 P3, row 22).
 */
const PULLS = [FEED_PULL, QUERY_PULL, REPOSITORY_READ, CONNECTOR_PULL];
/** An action whose new or judged items the capture rules match keeps what they capture as a fixed version, after Feed's own commit (RAC-510). */
const CAPTURE = "artifact:write";
/** What the capture scene declares beyond Feed's own: a caller is offered a judgment, or has one run, only if it holds the scene's permissions. */
const SCENE = ["attention:write", "judgments:write"];

/**
 * The permissions an action's calls need of the platform beyond Feed's own: the platform lets a call use a service only when its action
 * declares the permission. Describing a source uses its declaration, a sync pulls (a web query
 * has its own permission).
 */
const PLATFORM_NEEDS: ReadonlyMap<ActionDefinition, readonly string[]> = new Map<ActionDefinition, readonly string[]>([
  [feedSourceActions.register, PULLS], [feedSourceActions.update, PULLS], [feedSourceActions.schedule, PULLS], [feedSourceActions.enabled, PULLS],
  [feedSourceActions.add_account, [CONNECTOR_PULL]],
  // Removing a source removes its items, with their Inbox entries and their links to Goals; an account source's binding is taken off it (T-121);
  // deleting its local history gives its evidence holds back and deletes the bodies nobody else holds (`services.evidence`, S-98).
  [feedSourceActions.delete, [FEED_PULL, "attention:write", "context-ledger:write", CONNECTIONS, EVIDENCE_COLLECT]],
  // An account source is pulled with the account the person bound to it (`sources:pull_connector`), whose state it asks (`connections:use`),
  // and one whose account needs the person is recorded in the Inbox (`attention:write`).
  // New items are judged as the sync ends, which reads their retained bodies (`evidence:read`) for the capture rules.
  [feedSourceActions.sync, [FEED_PULL, QUERY_PULL, REPOSITORY_READ, CONNECTIONS, CONNECTOR_PULL, "attention:write", EVIDENCE_COLLECT, EVIDENCE, CAPTURE]],
  // Sync and tick reclaim bodies left by interrupted pulls before fetching again (S-98).
  [feedSourceActions.tick, [FEED_PULL, QUERY_PULL, REPOSITORY_READ, "attention:write", CONNECTIONS, CONNECTOR_PULL, EVIDENCE_COLLECT, EVIDENCE, CAPTURE]],
  // Disconnecting an account source takes the person's binding off it.
  [feedSourceActions.disconnect, [CONNECTIONS]],
  // Reading an item's material asks whether its source's account still works. Whether the Home has an account at all (the status) is a pure
  // read, asked as one, so it names nothing (总规范 §5.9 统筹口径二十四).
  [feedInboxActions.material, [CONNECTIONS, EVIDENCE]],
  // The actions that give an item's retained text decrypt its bodies through the platform (`evidence.read`), which the action must declare and the caller hold (4e-2f decision).
  [feedQueryActions.snapshot, [EVIDENCE]], [feedQueryActions.item, [EVIDENCE]], [feedInboxActions.content, [EVIDENCE]], [feedRuleActions.previewJudgment, [EVIDENCE, ...SCENE]],
  [feedRuleActions.preview, [EVIDENCE]], [feedContentActions.read, [EVIDENCE]], [feedSubjectAction, [EVIDENCE]], [feedWorkEventsAction, [EVIDENCE]],
  // A Goal's linked material is the item's text, and a capture recommendation holds only while the judged text is unchanged, so both read the bodies (FI-C-03).
  [feedQueryActions.linkedContext, [EVIDENCE]], [feedRuleActions.recommendations, [EVIDENCE]],
  // A notification the platform delivers is admitted to the Inbox as it is received, and judged by the capture rules.
  // The Inbox's next-step judgment of that entry is asked as the same caller, which then holds what the judgment needs (inbox:read, model:invoke, the rule's functions:invoke, judgments:write).
  [feedNotificationActions.receive, ["attention:write", EVIDENCE, "inbox:read", "model:invoke", "functions:invoke", "judgments:write", CAPTURE]],
  // What a call hands in or has judged again is judged by the capture rules, which read the retained bodies; a rule that admits without a
  // judgment opens the item's Inbox entry in the hand-in's own commit (FI-C-08).
  [feedContentActions.receive, [EVIDENCE, "attention:write", CAPTURE]], [feedRuleActions.evaluate, [EVIDENCE, ...SCENE, CAPTURE]],
  // Saving a rule that names a judgment asks whether the caller may use the scene for it.
  [feedRuleActions.create, SCENE], [feedRuleActions.update, SCENE],
  // Admitting an item opens its Inbox entry, and saving, ignoring, restoring or undoing an ignore settles or reopens the entries it has.
  [feedInboxActions.admit, ["attention:write"]], [feedItemActions.inbox, ["attention:write"]],
  [feedItemActions.disposition, ["attention:write"]], [feedItemActions.restore, ["attention:write"]], [feedItemActions.undoIgnore, ["attention:write"]],
  // A promotion links the item to its Goal (an edge in the Context Ledger) and settles the Inbox entries the item has; the Goal's input is the item's text (FI-C-03).
  [feedItemActions.promote, ["attention:write", "context-ledger:write", EVIDENCE]],
]);
/** Actions that commit for themselves, because what they write comes after something they must wait for. */
export const SELF_COMMITTING: ReadonlySet<ActionDefinition> = new Set<ActionDefinition>([feedSourceActions.register, feedSourceActions.update, feedSourceActions.add_account, feedSourceActions.sync, feedSourceActions.delete, feedSourceActions.tick, feedRuleActions.create, feedRuleActions.update,
  // A promotion writes after Goals has answered, and Goals is asked through the caller's own directory.
  feedItemActions.promote]);
/**
 * The platform lets a call write its ledgers, and wait for a scene's judgment, only from a concurrent action: a self-committing action is one,
 * and so is each that judges what it just wrote (its write is still one commit, made before the judgment starts).
 */
export const CONCURRENT: ReadonlySet<ActionDefinition> = new Set<ActionDefinition>([...SELF_COMMITTING, feedContentActions.receive, feedNotificationActions.receive, feedRuleActions.evaluate,
  feedItemActions.disposition, feedItemActions.restore, feedItemActions.undoIgnore]);
export const runtimeAction = (definition: ActionDefinition): ActionDefinition => {
  const needs = PLATFORM_NEEDS.get(definition) ?? [], concurrent = CONCURRENT.has(definition);
  const permissions = [...definition.action.permissions, ...needs];
  // User A2 U-01 rollback: Feed items may originate from the person's connected private external accounts, so reading Feed items does NOT
  // pass via `scope_default`; another plugin calling as itself must explicitly declare and hold `feed:read`.
  const explicitFeedRead = permissions.includes("feed:read");
  return needs.length === 0 && !concurrent && definition.operation !== "command" && !explicitFeedRead ? definition
    : { ...definition, action: { ...definition.action, ...(definition.operation === "command" && !definition.action.invalidates ? { invalidates: [] } : {}),
      permissions, ...(explicitFeedRead ? { explicit_plugin_permissions: ["feed:read"] as const } : {}),
      ...(concurrent ? { scheduling: "concurrent" as const } : {}) } };
};
/** What the platform's clock wakes: a tick, for the plugin audience, with the wakeup's input. */
export const WAKE = feedWakeAction(runtimeAction(feedSourceActions.tick));
export const GOAL_CONTRACT = { capability_id: "goals.contract.read" };

/** What each project's half answers: the actions as the Plugin Runtime needs them declared, and the clock's wakeup. */
export const FEED_PROJECT_ACTIONS: ActionDefinition[] = [
  ...[feedArtifactPreview, ...Object.values(feedContentActions), ...Object.values(feedQueryActions), ...Object.values(feedRuleActions), ...Object.values(feedItemActions),
    ...Object.values(feedSourceActions), ...FEED_INBOX_ACTIONS, ...FEED_NOTIFICATION_ACTIONS, feedSubjectAction, feedSourceSubjectAction, feedSearchEntriesAction, feedDirectoryListAction,
    feedWorkEventsAction, ...Object.values(feedRunsActions), feedInformationPlanAction, ...feedPresentationActions].map(runtimeAction),
  WAKE,
];

/** Every action of Feed's Manifest: what each partition's instance answers. */
export const FEED_ACTIONS: ActionDefinition[] = [
  ...FEED_PROJECT_ACTIONS, ...sourcePublication.actions.map(runtimeAction), ...rulePublication.actions.map(runtimeAction),
];

/** Every permission a caller needs to use all of Feed: its actions' (with what they ask of the platform) and the capture scene's. */
export const FEED_ACTION_PERMISSIONS: string[] = [...new Set([...FEED_ACTIONS.flatMap(definition => definition.action.permissions), ...feedRuntimeCaptureScene.permissions])];
