import {
  ActionError, assertRunsWindow, bindActionHandler, defineRunsOverviewAction, objectOrMissing,
  PERSONAL_SPACE_PROJECT_ID, retainActionAuthority, withinRunsWindow,
  type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSubject,
  type InferActionInput, type RunsOverview, type RunsWindow, type ScheduledRun,
} from "@molis-ai/molis-work-contracts/platform/actions";
import {
  PLUGIN_NOTIFICATION_DELIVERY_ACTOR, PLUGIN_NOTIFICATION_DELIVERY_INPUT_SCHEMA, PLUGIN_NOTIFICATION_DELIVERY_RECEIPT_SCHEMA,
  type PluginNotificationDeliveryReceipt, type PluginOverviewRows,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import {
  bindPresentationValuesHandler, definePresentationOverviewAction, definePresentationValuesAction,
  type PresentationDeclaration, type PresentationHeldIn, type PresentationValueItem,
} from "@molis-ai/molis-work-contracts/platform/presentation";
import { bindPresentationOverviewHandler, definePublishedKind } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FeedApplication } from "./application.js";
import { FEED_PLUGIN_ID, isHandInSource } from "./constants.js";
import { sourceDeletedAt, type SourceQuery, type SourceRecord } from "./contract/sources.js";
import { feedDisplayTitle } from "./helpers.js";
import type { FeedOutRuleRecord, FeedSourceRecord } from "./projection.js";
import type { FeedWriter } from "./runtime-writes.js";
import type { feedPresentationRecords } from "./store/presentation.js";

// --- Presentation ---
const presentationValues = definePresentationValuesAction("feed.presentation.values", ["feed_item", "source"], "Feed 显示字段", ["feed:read"]);
const presentationOverview = definePresentationOverviewAction("feed.presentation.overview", "Feed 首页概况", ["feed:read"]);
export const feedPresentationActions = [presentationValues, presentationOverview];

const PRESENTATION_FIELDS = [
  { key: "title", role: "title" }, { key: "status", role: "status" }, { key: "updated_at", role: "updated_at" },
  { key: "origin", role: "origin" }, { key: "held_in", role: "held_in" },
] as const;
const DISPLAY_FIELDS = ["title", "status", "updated_at", "origin", "held_in"] as const;
const PRESENTATION_FORMS = { chip: { fields: ["title"] }, row: { fields: DISPLAY_FIELDS }, card: { fields: DISPLAY_FIELDS } } as const;
export const feedPresentation = {
  objects: [
    { kind: "feed_item", fields: PRESENTATION_FIELDS, forms: PRESENTATION_FORMS, status: { field: "status", map: { read: { ring: "read" }, unread: { ring: "unread" } } } },
    { kind: "source", fields: PRESENTATION_FIELDS, forms: PRESENTATION_FORMS, status: { field: "status", map: { active: { ring: "connected" }, paused: { ring: "paused" }, error: { ring: "failed", attention: "failed" }, disconnected: { ring: "disconnected" } } } },
  ],
  overview: { capability_id: presentationOverview.capability_id, note: { key: "feed.presentation.note" } },
} as const satisfies PresentationDeclaration;

const heldIn = (source: SourceRecord): PresentationHeldIn => source.project_id === PERSONAL_SPACE_PROJECT_ID ? "personal" : "project";
const gone = (subject: ActionSubject): PresentationValueItem => ({ subject, revision: "0", state: "deleted" });

export function createFeedPresentationHandlers(projectId: string, items: ReturnType<typeof feedPresentationRecords>, sources: SourceQuery) {
  return [
    bindPresentationValuesHandler(presentationValues, async input => {
      const wantsSource = input.fields.includes("held_in") || input.fields.includes("origin");
      const feedItemIds = input.subjects.filter(subject => subject.kind === "feed_item").map(subject => subject.id);
      const itemMap = feedItemIds.length ? items.items(feedItemIds) : new Map();
      const hasSourceSubject = input.subjects.some(subject => subject.kind === "source");
      const needsSources = hasSourceSubject || (wantsSource && [...itemMap.values()].some(item => Boolean(item.source_id)));
      const sourceMap = needsSources
        ? new Map(sources.list(projectId).filter(source => source.project_id === projectId && !sourceDeletedAt(source)).map(source => [source.source_id, source]))
        : undefined;
      return {
        items: input.subjects.flatMap((subject): PresentationValueItem[] => {
          if (subject.kind === "source") {
            const source = sourceMap?.get(subject.id);
            return [source ? { subject, revision: source.updated_at, state: "ok", values: { title: source.name, status: source.status, updated_at: source.updated_at, held_in: heldIn(source) } } : gone(subject)];
          }
          if (subject.kind !== "feed_item") return [];
          const item = itemMap.get(subject.id);
          if (!item) return [gone(subject)];
          const source = item.source_id && wantsSource ? sourceMap?.get(item.source_id) : undefined;
          return [{
            subject, revision: source ? `${item.revision}:${source.updated_at}` : String(item.revision), state: "ok",
            values: { title: feedDisplayTitle(item), status: item.read_at ? "read" : "unread", updated_at: item.updated_at, origin: source?.name ?? item.source_label, ...(source ? { held_in: heldIn(source) } : {}) },
          }];
        }),
      };
    }),
    bindPresentationOverviewHandler(presentationOverview, 50, async () => {
      const limit = 5;
      const faults = sources.list(projectId).filter(source => source.status === "error" || source.status === "disconnected").slice(0, limit).map(source => ({ kind: "source", id: source.source_id }));
      const subjects = [...faults, ...items.recent(limit - faults.length).map(item => ({ kind: "feed_item", id: item.item_id }))];
      return { summary: { key: subjects.length ? "feed.presentation.summary" : "feed.presentation.empty" }, subjects, start: [] };
    }),
  ];
}

// --- Publication ---
function sourceSnapshot(source: FeedSourceRecord) {
  if (sourceDeletedAt(source) || isHandInSource(source.source_id)) return null;
  const { name, description, kind, definition_id, sync_kind } = source;
  const config: Record<string, unknown> = {};
  if (sync_kind === "public_source") {
    if (source.config.input) Object.assign(config, { input: source.config.input, values: source.config.values });
    for (const field of ["preset_id", "query"]) if (typeof source.config[field] === "string") config[field] = source.config[field];
  }
  return { title: name, description, kind, definition_id, sync_kind, config };
}

function ruleSnapshot({ name, match, admission }: FeedOutRuleRecord) {
  const { contains, source_kind, source_id } = match;
  return { title: name, admission, match: { ...(contains ? { contains } : {}), ...(source_kind ? { source_kind } : {}) }, links: source_id ? [{ kind: "source", id: source_id }] : [] };
}

const PUB_PERMISSIONS = { read: ["feed:read"], write: ["feed:write"] };
export const sourcePublication = definePublishedKind<NonNullable<ReturnType<typeof sourceSnapshot>>>({
  ...PUB_PERMISSIONS, kind: "source", artifact_type_id: "feed.source", title: "订阅来源", title_text: { key: "feed.source.artifact" },
});
export const rulePublication = definePublishedKind<ReturnType<typeof ruleSnapshot>>({
  ...PUB_PERMISSIONS, kind: "feed_rule", artifact_type_id: "feed.rule", title: "捕捉规则", title_text: { key: "feed.rule.artifact" },
});

export function feedPublicationHandlers(projectId: string, feed: FeedApplication, writer: FeedWriter, versions: PluginFixedVersionsClient) {
  return [
    ...sourcePublication.bind(versions, {
      snapshot: id => sourceSnapshot(feed.sources.get(projectId, id)),
      preview: ({ title, description, kind, config }) => ({ media_type: "text/plain", text: [title, description, kind, ...Object.values(config.input ?? {}), config.preset_id, config.query].filter(Boolean).join("\n") }),
      save: ({ title, description, kind, definition_id, sync_kind, config }, caller, id) => writer.commit(caller, () => {
        const prior = objectOrMissing(() => feed.sources.get(projectId, id));
        const now = new Date().toISOString();
        const source = prior ?? feed.sources.upsert({
          project_id: projectId, source_id: id, name: title, description, kind, definition_id, sync_kind,
          config, status: "paused", enabled: false, origin: "molis_work", schedule: { mode: "manual" }, cursor: {}, item_count: 0,
          credential_ref: null, account_label: null, last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: now, updated_at: now,
        });
        return { surface: FEED_PLUGIN_ID, id, title: source.name };
      }),
    }),
    ...rulePublication.bind(versions, {
      snapshot: id => ruleSnapshot(feed.outRules.get(projectId, id)),
      preview: ({ title, admission, match }) => ({ media_type: "text/plain", text: [title, match.contains, match.source_kind, admission].filter(Boolean).join("\n") }),
      save: ({ title, admission, match }, caller, id) => writer.commit(caller, () => {
        const prior = objectOrMissing(() => feed.outRules.get(projectId, id));
        const rule = prior ?? feed.outRules.create(projectId, { name: title, admission, match }, id);
        return { surface: FEED_PLUGIN_ID, id, title: rule.name };
      }),
    }),
  ];
}

// --- Runs overview ---
export const missedPullRunId = (sourceId: string, plannedAt: string) => `pull:${sourceId}:${plannedAt}`;

export const feedRunsActions = {
  overview: defineRunsOverviewAction("feed.runs.overview", "Feed 来源的拉取概况", ["feed:read"], "project"),
};

export function feedRunsOverview(feed: FeedApplication, projectId: string, window: RunsWindow): RunsOverview {
  assertRunsWindow(window);
  const upcoming: ScheduledRun[] = feed.sources.list(projectId)
    .flatMap(source => source.enabled && source.status !== "paused" && source.status !== "disconnected" && source.schedule.mode === "interval"
      && source.schedule.enabled && source.schedule.next_pull_at && withinRunsWindow(source.schedule.next_pull_at, window)
      ? [{
        run_id: missedPullRunId(source.source_id, source.schedule.next_pull_at), title: source.name || source.source_id,
        due_at: source.schedule.next_pull_at, project_id: projectId, open: { surface: FEED_PLUGIN_ID, id: source.source_id }, needs: ["network" as const],
      }] : [])
    .sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at));
  let title = "Feed 来源";
  try { const word = uiText.text("feed.runs.source-title"); if (word !== "feed.runs.source-title") title = word; } catch { /* direct call has no text context */ }
  return { source: { surface: FEED_PLUGIN_ID, title }, upcoming, missed: [], expired: 0 };
}

export function createFeedRunsHandlers(projectId: string, ports: { feed(): FeedApplication }): ActionHandlerBinding[] {
  return [
    bindActionHandler(feedRunsActions.overview, (input, caller) => {
      if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Scheduled pull belongs to another project", { text_key: "common.error.forbidden" });
      return feedRunsOverview(ports.feed(), projectId, input);
    }),
  ];
}

const OPEN_PART = /^[A-Za-z0-9._:-]+$/;
export function writeFeedRunRows(rows: PluginOverviewRows, feed: FeedApplication, projectId: string, now: number): void {
  rows.removePrefix("scheduled_run", "pull:");
  const at = new Date(now).toISOString();
  const open = (sourceId: string) => OPEN_PART.test(sourceId) ? { open: { surface: FEED_PLUGIN_ID, id: sourceId } } : {};
  const upcoming = feed.sources.stored(projectId).flatMap(source => {
    const due = source.schedule.mode === "interval" && source.schedule.enabled && source.schedule.next_pull_at;
    return source.enabled && source.status !== "paused" && source.status !== "disconnected" && due && Date.parse(due) > now
      ? [{ row_id: missedPullRunId(source.source_id, due), title: source.name.trim() || source.source_id, due_at: due, updated_at: at, ...open(source.source_id) }] : [];
  });
  const distance = (due: string) => Math.abs(Date.parse(due) - now);
  for (const entry of [...upcoming].sort((a, b) => distance(a.due_at) - distance(b.due_at) || a.row_id.localeCompare(b.row_id))) {
    rows.upsert("scheduled_run", { ...entry, needs: ["network"] });
  }
}

// --- Notifications ---
export const feedNotificationActions = {
  receive: {
    capability_id: "feed.notifications.receive", operation: "command",
    action: {
      title: "接收平台通知",
      description: "把插件发给平台的通知收进 Feed 的「插件发送的通知」来源，并按当前规则判断；判断失败时消息照样留下，回执只带失败的码；只由平台的通知服务调用",
      kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["workflow"],
      permissions: ["feed:read", "feed:write", "inbox:write"], subject_kinds: [], execution: { cost: "metered" },
      input_schema: PLUGIN_NOTIFICATION_DELIVERY_INPUT_SCHEMA, output_schema: PLUGIN_NOTIFICATION_DELIVERY_RECEIPT_SCHEMA,
      intake: { intake_id: "notification", item_kind: "feed_item", accepts: [{ kind: "notification" }] },
    },
  } as ActionDefinition<InferActionInput<typeof PLUGIN_NOTIFICATION_DELIVERY_INPUT_SCHEMA>, PluginNotificationDeliveryReceipt>,
} as const;
export const FEED_NOTIFICATION_ACTIONS: readonly ActionDefinition[] = Object.values(feedNotificationActions);

export interface FeedNotificationPorts {
  feed(caller: ActionExecutionContext): FeedApplication;
}

export function createFeedNotificationHandlers(projectId: string, ports: FeedNotificationPorts): ActionHandlerBinding[] {
  return [bindActionHandler(feedNotificationActions.receive, (input, caller) => {
    if (caller.actor_id !== PLUGIN_NOTIFICATION_DELIVERY_ACTOR || caller.audience !== "workflow") {
      throw new ActionError("actions.forbidden", "Only the platform notification service may deliver to Feed", { text_key: "common.error.forbidden" });
    }
    const feed = ports.feed(caller);
    const sourceId = `plugin-notifications:${input.sender_plugin_id}`;
    const source = feed.sources.list(projectId).find(item => item.source_id === sourceId) ?? feed.sources.upsert({
      project_id: projectId, source_id: sourceId, kind: "plugin", definition_id: null, sync_kind: "manual", name: input.sender_name,
      description: tryUiText("feed.notification.source-description") ?? "Notifications sent by plugins", status: "active", enabled: true,
      origin: "molis_work", config: {}, schedule: { mode: "manual" }, credential_ref: null, account_label: null,
      last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: input.created_at, updated_at: input.created_at, item_count: 0, cursor: null,
    });
    let receipt!: PluginNotificationDeliveryReceipt;
    const deliveryCaller = retainActionAuthority(caller, feedNotificationActions.receive);
    const judged = feed.ingestItemJudged(
      {
        source, externalId: JSON.stringify([input.sender_install_id, input.sender_generation, input.key]),
        title: input.title, summary: input.summary, body: input.body,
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
    return judged.then(() => receipt, (error: unknown): PluginNotificationDeliveryReceipt => {
      caller.assert_authority_current?.();
      return { ...receipt, judgment_error_code: error instanceof ActionError ? error.code : "actions.judgment_failed" };
    });
  })];
}
