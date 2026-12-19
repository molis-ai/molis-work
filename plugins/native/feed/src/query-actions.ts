import { safeExternalHref, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { feedSourceUiKind } from "./source-presentation.js";
import { feedDisplayTitle } from "./display-title.js";
import { feedItemBody } from "./item-hydration.js";
import { OWNED_TEXT_REF_SCHEMA, type UiFrameReading, type UiStageProjection } from "@molis-ai/molis-work-contracts/platform/ui";
import { earlierRunsInput, feedPageInput, routePage } from "./page-input.js";
import { feedPageSchema, linkedContextInput, stageInput, stagePageFields, type FeedPageRequest, type LinkedContextInput } from "./action-schema.js";
import { cursorSchema } from "./pagination.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { bindActionHandler, PERSONAL_SPACE_PROJECT_ID, type ActionExecutionContext, type ActionHandlerBinding, type InferActionInput, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedApplication } from "./application.js";
import { FEED_PLUGIN_ID, INBOX_PLUGIN_ID, GOALS_PLUGIN_ID } from "./identity.js";
import type { ConnectorAuthStatus } from "./connector-auth-status.js";
import type { AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { FeedRuleJudgmentSelection } from "./rule-actions.js";
import type { FeedItemRecord, FeedSnapshot, FeedSourceCatalogView } from "./projection.js";
import type { FeedHydrate } from "./item-hydration.js";
import type { SourcePresentation } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";

const empty = { type: "object", properties: {} } as const;
const item = { type: "object", required: ["item_id", "revision", "materials", "title"] };
const rows = (required: string[]) => ({ type: "array", items: { type: "object", required } });
const define = <O>() => <const S extends ActionSchema>(id: string, title: string, description: string, input: S, output: ActionSchema, permissions: readonly string[] = ["feed:read"]) => {
  return createActionDefinition<InferActionInput<S>, O>(id, "query", { title, description,
    // This is the existing local panel projection, including source configuration and receipt metadata.
    // Shared content consumers use feed.content.list/read, which expose their narrower content contract.
    audiences: ["user"], permissions: [...permissions], subject_kinds: ["feed_item"], input_schema: input, output_schema: output });
};

/** `run_cursors`: where each listed source's earlier runs continue (`null` once its history is all shown). */
export type FeedDirectorySnapshot = Pick<FeedSnapshot, "sources" | "runs" | "out_rules"> & Page<FeedItemRecord> & { facets: { source_id: string; label: string; count: number; ignored: number }[];
  run_cursors: Record<string, string | null> };
/** Data for Feed's own stage; Inbox's attention facts arrive through its public read. */
export interface FeedStageData extends UiStageProjection {
  readonly snapshot: FeedDirectorySnapshot;
  readonly source_messages: Readonly<Record<string, readonly string[]>>;
  readonly source_catalog: readonly FeedSourceCatalogView[];
  readonly connector_auth: ConnectorAuthStatus;
  readonly attention_entries: readonly AttentionEntryRecord[];
  readonly source_presentations: Readonly<Record<string, SourcePresentation>>;
  /** Whether rules that judge by a description are written in this space: the person's judgment rules live in the personal space (统筹 12-05 ruling 2). */
  readonly rule_authoring_here: boolean;
}
export interface FeedReaderData {
  readonly frame_reading: UiFrameReading;
  readonly materials: Page<FeedItemRecord["materials"][number]>;
  readonly item: Omit<FeedItemRecord, "materials">;
  readonly inbox_active: boolean;
  readonly promote_available: boolean;
}
// Inbox is pinned by its plugin_uuid: another plugin registering inbox.list@1 must neither take this read nor make it ambiguous.
export const FEED_STAGE_INBOX_READ = { capability_id: "inbox.list", provider_id: INBOX_PLUGIN_ID } as const;
const snapshotSchema = { type: "object", properties: { sources: rows(["source_id"]), items: { type: "array", items: item },
  facets: rows(["source_id", "label", "count", "ignored"]), next_cursor: cursorSchema, runs: rows(["run_id"]), run_cursors: { type: "object", additionalProperties: cursorSchema },
  out_rules: rows(["rule_id"]) }, required: ["sources", "items", "runs", "run_cursors", "out_rules", "next_cursor", "facets"] };
const connectionsSchema = { type: "object", properties: {
  github: { type: "object", properties: { bound: { type: "boolean" } }, required: ["bound"] },
  gmail: { type: "object", properties: { bound: { type: "boolean" } }, required: ["bound"] },
  others: { type: "array", items: { type: "object", properties: { plugin_id: { type: "string" }, label_ref: OWNED_TEXT_REF_SCHEMA, service_id: { type: "string" }, integration_id: { type: "string" }, bound: { type: "boolean" } }, required: ["plugin_id", "label_ref", "service_id", "integration_id"] } } },
  required: ["github", "gmail"] };

const linkedContext = define<{ source_context: string } | null>()("feed.goals.context", "读取 Goal 关联材料",
  "只读取 Context Ledger 中仍与指定 Goal 关联的 Feed 原文；不能通过材料 ID 注入未关联内容",
  linkedContextInput,
  { anyOf: [{ type: "object", properties: { source_context: { type: "string" } }, required: ["source_context"] }, { type: "null" }] });

export const feedQueryActions = {
  stage: define<FeedStageData>()("feed.stage.read", "读取 Feed 舞台", "分页读取本实例的来源目录、消息、捕捉建议、连接与 Inbox 活跃事实", stageInput,
    { type: "object", properties: { frame_assets: { type: "object" }, connection_slots: rows(["slot_id", "record_key"]), snapshot: snapshotSchema, source_catalog: rows(["id", "name"]),
      source_messages: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } }, connector_auth: connectionsSchema, attention_entries: rows(["entry_id", "subject_type", "subject_id", "status"]), source_presentations: { type: "object" },
      rule_authoring_here: { type: "boolean" } },
      required: ["snapshot", "source_messages", "source_catalog", "connector_auth", "attention_entries", "source_presentations", "rule_authoring_here"] },
    // The stage only reads: whether an account is connected and the source catalog are pure reads of the platform, asked as reads
    // (总规范 §5.9 统筹口径二十四), so it names no pull permission and opens even while the person has pulling turned off.
    ["feed:read", "inbox:read", "evidence:read"]),
  reader: define<FeedReaderData>()("feed.items.reader", "读取 Feed 阅读器", "读取一条消息的正文、材料页、有效捕捉建议及当前可用的处置",
    { ...empty, properties: { ...stagePageFields, object_id: { type: "string", minLength: 1, maxLength: 200 } }, required: ["object_id"] },
    { type: "object", properties: { frame_reading: { type: "object", required: ["body", "source", "time", "empty"] }, materials: { type: "object", properties: { items: rows(["material_id"]), next_cursor: cursorSchema }, required: ["items", "next_cursor"] },
      item: { type: "object", required: ["item_id", "revision", "title"] }, inbox_active: { type: "boolean" }, promote_available: { type: "boolean" } },
      required: ["item", "inbox_active", "promote_available", "materials", "frame_reading"] }, ["feed:read", "inbox:read", "evidence:read"]),
  linkedContext: { ...linkedContext, action: { ...linkedContext.action, permissions: ["feed:read", "goals:read"],
    required_actions: [{ capability_id: "goals.contract.read", provider_id: GOALS_PLUGIN_ID }] } },
  snapshot: define<FeedDirectorySnapshot>()("feed.snapshot", "读取 Feed 面板",
    "分页读取当前项目的消息元数据；正文与材料经单项读取，Inbox 事项由 Inbox 自己授权读取",
    feedPageSchema,
    snapshotSchema),
  item: define<{ item: FeedItemRecord }>()("feed.items.get", "读取 Feed 消息",
    "读取一条消息的当前内容，包含仍可读取的原始材料正文",
    { ...empty, properties: { item_id: { type: "string", minLength: 1, maxLength: 200 } }, required: ["item_id"] },
    { type: "object", properties: { item }, required: ["item"] }),
  connections: define<ConnectorAuthStatus>()("feed.connections.status", "Feed 连接状态",
    "列出目录中的账号来源，以及本插件可见的连接状态", empty,
    connectionsSchema),
} as const;

export function createFeedQueryHandlers(feed: FeedApplication, projectId: string, ports: {
  hydrate: FeedHydrate;
  stage: {
    sourceCatalog(): Promise<readonly FeedSourceCatalogView[]>;
    sourcePresentations?(sources: FeedDirectorySnapshot["sources"], catalog: readonly FeedSourceCatalogView[]): Promise<Readonly<Record<string, SourcePresentation>>>;
    sourceMessages?(sourceIds: readonly string[]): Readonly<Record<string, readonly string[]>>;
    recommendations: FeedRuleJudgmentSelection["recommendations"];
    inboxEntries(caller: ActionExecutionContext): Promise<readonly AttentionEntryRecord[]>;
    promoteAvailable(caller: ActionExecutionContext): Promise<boolean>;
  };
  authStatus(): ConnectorAuthStatus | Promise<ConnectorAuthStatus>;
  linkedContext(input: LinkedContextInput, caller: ActionExecutionContext): Promise<{ source_context: string } | null>;
}): ActionHandlerBinding[] {
  const snapshot = (input: FeedPageRequest, earlierRuns?: { source_id: string; cursor: string }): FeedDirectorySnapshot =>
    ({ ...feed.directory(projectId, feedPageInput(input), earlierRuns), facets: feed.reads.facets() });
  return [
    bindActionHandler(feedQueryActions.stage, async (input, caller) => {
      const current = snapshot(routePage({ ...input, filter: input.filter ?? JSON.stringify({ status: "active" }) }), earlierRunsInput(input.runs));
      const source_catalog = await ports.stage.sourceCatalog();
      const [connector_auth, { recommendations }, attention_entries, source_presentations] = await Promise.all([
        ports.authStatus(),
        ports.stage.recommendations(caller, new Set(current.items.map(row => row.item_id))),
        ports.stage.inboxEntries(caller),
        current.sources.length && ports.stage.sourcePresentations ? ports.stage.sourcePresentations(current.sources, source_catalog) : Promise.resolve({}),
      ]);
      await caller.beforeEffect();
      const suggested = new Map(recommendations.map(row => [row.item_id, row.suggested_behavior_ids]));
      const source_messages = ports.stage.sourceMessages
        ? ports.stage.sourceMessages(current.sources.map(source => source.source_id))
        : Object.fromEntries(current.sources.map(source => [source.source_id, feed.reads.page(projectId, { source_id: source.source_id, limit: 3, offset: 0, sort: "newest" }).map(item => item.title)]));
      const connection_slots = current.sources.flatMap(source => {
        const kind = feedSourceUiKind(source);
        return kind === "github" || kind === "gmail" || kind === "connector"
          ? [{ slot_id: kind === "connector" ? source.kind : kind, record_key: source.source_id }] : [];
      });
      const frame_assets = {
        items: current.items.map(item => ({
          kind: "feed", id: item.item_id, title: feedDisplayTitle(item), caption: item.summary || "",
          readingSurface: FEED_PLUGIN_ID, readingObject: item.item_id, reference: { kind: "feed_item", id: item.item_id },
          reading: { reason: "", relation: "", next: "", status: "" },
        })),
        ...(current.next_cursor ? { next_input: { cursor: current.next_cursor, filter: JSON.stringify({ status: "all" }) } } : {}),
      };
      return { connection_slots, frame_assets, snapshot: { ...current, items: current.items.map(entry => ({ ...entry, suggested_behavior_ids: suggested.get(entry.item_id) ?? [] })) },
        source_messages,
        source_catalog, connector_auth, attention_entries, source_presentations, rule_authoring_here: projectId === PERSONAL_SPACE_PROJECT_ID };
    }),
    bindActionHandler(feedQueryActions.reader, async (input, caller) => {
      const detail = feed.reads.detail(projectId, input.object_id, routePage(input));
      const [hydrated, { recommendations }, entries, promote_available] = await Promise.all([
        ports.hydrate(detail.item), ports.stage.recommendations(caller, new Set([input.object_id])), ports.stage.inboxEntries(caller), ports.stage.promoteAvailable(caller),
      ]);
      await caller.beforeEffect();
      const { materials, ...item } = hydrated;
      const href = safeExternalHref(item.url);
      const frame_reading: UiFrameReading = {
        body: feedItemBody(hydrated), source: item.source_label || item.source_kind, time: item.source_updated_at ?? item.source_created_at ?? "",
        empty: uiText.text("feed.ui.message-has-no-displayable-body"),
        ...(href ? { original: { href, label: uiText.text("feed.ui.open-original") } } : {}),
      };
      return { frame_reading, materials: { items: materials, next_cursor: detail.next_cursor }, item: { ...item, suggested_behavior_ids: recommendations.find(row => row.item_id === item.item_id)?.suggested_behavior_ids ?? [] },
        inbox_active: entries.some(entry => entry.subject_type === "feed_item" && entry.subject_id === item.item_id && (entry.status === "open" || entry.status === "in_progress")), promote_available };
    }),
    bindActionHandler(feedQueryActions.linkedContext, (input, caller) => ports.linkedContext(input, caller)),
    bindActionHandler(feedQueryActions.snapshot, input => snapshot(input)),
    bindActionHandler(feedQueryActions.item, async input => ({ item: await ports.hydrate(feed.getFeedItem(projectId, input.item_id)) })),
    bindActionHandler(feedQueryActions.connections, () => ports.authStatus()),
  ];
}
