import { feedPageSchema, feedPageInput, feedPageOffset } from "./page-input.js";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { bindActionHandler as bind, PERSONAL_SPACE_PROJECT_ID, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedApplication } from "./application.js";
import { INBOX_PLUGIN_ID, GOALS_PLUGIN_ID } from "./identity.js";
import type { ConnectorAuthStatus } from "./connector-auth-status.js";
import type { AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { FeedRuleJudgmentSelection } from "./rule-actions.js";
import type { FeedItemRecord, FeedSnapshot, FeedSourceCatalogView } from "./projection.js";
import type { FeedHydrate } from "./item-hydration.js";
import type { SourcePresentation } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";

const empty = { type: "object", properties: {} };
const item = { type: "object", required: ["item_id", "revision", "materials", "title"] };
const rows = (required: string[]) => ({ type: "array", items: { type: "object", required } });
function define<I, O>(id: string, version: number, title: string, description: string, input: ActionSchema, output: ActionSchema, permissions: readonly string[] = ["feed:read"]): ActionDefinition<I, O> {
  return createActionDefinition<I, O>(id, "query", { title, description,
    // This is the existing local panel projection, including source configuration and receipt metadata.
    // Shared content consumers use feed.content.list/read, which expose their narrower content contract.
    audiences: ["user"], permissions: [...permissions], subject_kinds: ["feed_item"], input_schema: input, output_schema: output }, version);
}

export type FeedDirectorySnapshot = Omit<FeedSnapshot, "attention_entries"> & { offset: number; next_offset: number | null; facets: { source_id: string; label: string; count: number }[] };
/** Data for Feed's own stage; Inbox's attention facts arrive through its public read. */
export interface FeedStageData {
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
  readonly material_offset: number;
  readonly material_next_offset: number | null;
  readonly item: FeedItemRecord;
  readonly inbox_active: boolean;
  readonly promote_available: boolean;
}
// Inbox is pinned by its plugin_uuid: another plugin registering inbox.list@1 must neither take this read nor make it ambiguous.
export const FEED_STAGE_INBOX_READ = { capability_id: "inbox.list", version: 1, provider_id: INBOX_PLUGIN_ID } as const;
const snapshotSchema = { type: "object", properties: { sources: rows(["source_id"]), feed_items: { type: "array", items: item },
  facets: rows(["source_id", "label", "count"]), offset: { type: "integer", minimum: 0 }, next_offset: { type: ["integer", "null"], minimum: 0 }, runs: rows(["run_id"]), out_rules: rows(["rule_id"]) }, required: ["sources", "feed_items", "runs", "out_rules", "offset", "next_offset", "facets"] };
const connectionsSchema = { type: "object", properties: {
  github: { type: "object", properties: { bound: { type: "boolean" } }, required: ["bound"] },
  gmail: { type: "object", properties: { bound: { type: "boolean" } }, required: ["bound"] },
  others: { type: "array", maxItems: 64, items: { type: "object", properties: { service_id: { type: "string" }, title: { type: "string" }, bound: { type: "boolean" } }, required: ["service_id", "title", "bound"] } } },
  required: ["github", "gmail"] };

const linkedContext = define<{ goal_id: string; item_id?: string }, { source_context: string } | null>("feed.goals.context", 1, "读取 Goal 关联材料",
  "只读取 Context Ledger 中仍与指定 Goal 关联的 Feed 原文；不能通过材料 ID 注入未关联内容",
  { ...empty, properties: { goal_id: { type: "string", minLength: 1 }, item_id: { type: "string", minLength: 1 } }, required: ["goal_id"] },
  { anyOf: [{ type: "object", properties: { source_context: { type: "string" } }, required: ["source_context"] }, { type: "null" }] });

export const feedQueryActions = {
  stage: define<Record<string, string>, FeedStageData>("feed.stage.read", 1, "读取 Feed 舞台", "分页读取本实例的来源目录、消息、捕捉建议、连接与 Inbox 活跃事实", feedPageSchema,
    { type: "object", properties: { snapshot: snapshotSchema, source_catalog: rows(["id", "name", "feed_url", "category", "category_label", "limitations"]),
      source_messages: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } }, connector_auth: connectionsSchema, attention_entries: rows(["entry_id", "subject_type", "subject_id", "status"]), source_presentations: { type: "object" },
      rule_authoring_here: { type: "boolean" } },
      required: ["snapshot", "source_messages", "source_catalog", "connector_auth", "attention_entries", "source_presentations", "rule_authoring_here"] },
    // The stage only reads: whether an account is connected and the public-feed vocabulary are pure reads of the platform, asked as reads
    // (总规范 §5.9 统筹口径二十四), so it names no pull permission and opens even while the person has pulling turned off.
    ["feed:read", "inbox:read", "evidence:read"]),
  reader: define<{ object_id: string; material_offset?: string }, FeedReaderData>("feed.items.reader", 1, "读取 Feed 阅读器", "读取一条消息的正文、有效捕捉建议及当前可用的处置",
    { ...empty, properties: { material_offset: { type: "string", pattern: "^(0|[1-9][0-9]*)$" }, object_id: { type: "string", minLength: 1, maxLength: 200 } }, required: ["object_id"] },
    { type: "object", properties: { material_offset: { type: "integer" }, material_next_offset: { type: ["integer", "null"] }, item, inbox_active: { type: "boolean" }, promote_available: { type: "boolean" } },
      required: ["item", "inbox_active", "promote_available", "material_offset", "material_next_offset"] }, ["feed:read", "inbox:read", "evidence:read"]),
  linkedContext: { ...linkedContext, action: { ...linkedContext.action, permissions: ["feed:read", "goals:read"],
    required_actions: [{ capability_id: "goals.contract.read", version: 1, provider_id: GOALS_PLUGIN_ID }] } },
  snapshot: define<Record<string, string>, FeedDirectorySnapshot>("feed.snapshot", 1, "读取 Feed 面板",
    "分页读取当前项目的消息元数据；正文与材料经单项读取，Inbox 事项由 Inbox 自己授权读取",
    feedPageSchema,
    snapshotSchema),
  item: define<{ item_id: string }, { item: FeedItemRecord }>("feed.items.get", 1, "读取 Feed 消息",
    "读取一条消息的当前内容，包含仍可读取的原始材料正文",
    { ...empty, properties: { item_id: { type: "string", minLength: 1, maxLength: 200 } }, required: ["item_id"] },
    { type: "object", properties: { item }, required: ["item"] }),
  connections: define<Record<string, never>, ConnectorAuthStatus>("feed.connections.status", 1, "Feed 连接状态",
    "读取本机是否已连上 GitHub、Gmail 账号，不包含令牌", empty,
    connectionsSchema),
} as const;

export function createFeedQueryHandlers(feed: FeedApplication, projectId: string, ports: {
  hydrate: FeedHydrate;
  stage: {
    sourceCatalog(): readonly FeedSourceCatalogView[];
    sourcePresentations?(sources: FeedDirectorySnapshot["sources"]): Promise<Readonly<Record<string, SourcePresentation>>>;
    recommendations: FeedRuleJudgmentSelection["recommendations"];
    inboxEntries(caller: ActionExecutionContext): Promise<readonly AttentionEntryRecord[]>;
    promoteAvailable(caller: ActionExecutionContext): Promise<boolean>;
  };
  authStatus(): ConnectorAuthStatus | Promise<ConnectorAuthStatus>;
  linkedContext(input: { goal_id: string; item_id?: string }, caller: ActionExecutionContext): Promise<{ source_context: string } | null>;
}): ActionHandlerBinding[] {
  const snapshot = (input: Readonly<Record<string, string>>): FeedDirectorySnapshot => {
    const page = feedPageInput(input);
    const current = feed.directory(projectId, page);
    return { ...current, facets: feed.reads.facets(), offset: page.offset, next_offset: current.feed_items.length === page.limit ? page.offset + page.limit : null };
  };
  return [
    bind(feedQueryActions.stage, async (input, caller) => {
      const source_catalog = ports.stage.sourceCatalog();
      const [current, connector_auth, { recommendations }, attention_entries] = await Promise.all([
        snapshot({ filter: JSON.stringify({ status: "active" }), ...input }), ports.authStatus(), ports.stage.recommendations(caller), ports.stage.inboxEntries(caller),
      ]);
      const source_presentations = await ports.stage.sourcePresentations?.(current.sources) ?? {};
      await caller.beforeEffect();
      const suggested = new Map(recommendations.map(row => [row.item_id, row.suggested_behavior_ids]));
      return { snapshot: { ...current, feed_items: current.feed_items.map(entry => ({ ...entry, suggested_behavior_ids: suggested.get(entry.item_id) ?? [] })) },
        source_messages: Object.fromEntries(current.sources.map(source => [source.source_id, feed.reads.page(projectId, { source_id: source.source_id, limit: 3, offset: 0, sort: "newest" }).map(item => item.title)])),
        source_catalog, connector_auth, attention_entries, source_presentations, rule_authoring_here: projectId === PERSONAL_SPACE_PROJECT_ID };
    }),
    bind(feedQueryActions.reader, async (input, caller) => {
      const material_offset = feedPageOffset(input.material_offset);
      const [item, { recommendations }, entries, promote_available] = await Promise.all([
        ports.hydrate(feed.reads.detail(projectId, input.object_id, material_offset)), ports.stage.recommendations(caller), ports.stage.inboxEntries(caller), ports.stage.promoteAvailable(caller),
      ]);
      await caller.beforeEffect();
      return { material_offset, material_next_offset: item.materials.length === 200 ? material_offset + 200 : null, item: { ...item, suggested_behavior_ids: recommendations.find(row => row.item_id === item.item_id)?.suggested_behavior_ids ?? [] },
        inbox_active: entries.some(entry => entry.subject_type === "feed_item" && entry.subject_id === item.item_id && (entry.status === "open" || entry.status === "in_progress")), promote_available };
    }),
    bind(feedQueryActions.linkedContext, (input, caller) => ports.linkedContext(input, caller)),
    bind(feedQueryActions.snapshot, input => snapshot(input)),
    bind(feedQueryActions.item, async input => ({ item: await ports.hydrate(feed.getFeedItem(projectId, input.item_id)) })),
    bind(feedQueryActions.connections, () => ports.authStatus()),
  ];
}
