import { feedPageSchema, feedPageInput, routePage, stagePageFields, type FeedPageRequest } from "./page-input.js";
import { cursorSchema } from "./pagination.js";
import { FEED_SOURCE_RUN_PAGE_SIZE } from "./contract/feed-page.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { sourceDeletedAt } from "./contract/sources.js";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, bindActionHandler as bind, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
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

/** `run_cursors`: where each listed source's earlier runs continue (`null` once its history is all shown). */
export type FeedDirectorySnapshot = Pick<FeedSnapshot, "sources" | "runs" | "out_rules"> & Page<FeedItemRecord> & { facets: { source_id: string; label: string; count: number }[];
  run_cursors: Record<string, string | null> };
type StageRequest = Omit<FeedPageRequest, "page_size"> & { page_size?: number | string; part?: string; run_cursor?: string | null };
/** Data for Feed's own stage; Inbox's attention facts arrive through its public read. */
export interface FeedStageData {
  readonly source_panel?: boolean;
  readonly order?: { items: readonly string[]; sources: readonly string[]; other_count: number };
  readonly snapshot: FeedDirectorySnapshot;
  readonly source_messages: Readonly<Record<string, readonly string[]>>;
  readonly source_catalog: readonly FeedSourceCatalogView[];
  readonly connector_auth: ConnectorAuthStatus;
  readonly attention_entries: readonly AttentionEntryRecord[];
  readonly source_presentations: Readonly<Record<string, SourcePresentation>>;
}
export interface FeedReaderData {
  readonly materials: Page<FeedItemRecord["materials"][number]>;
  readonly item: Omit<FeedItemRecord, "materials">;
  readonly inbox_active: boolean;
  readonly promote_available: boolean;
}
// Inbox is pinned by its plugin_uuid: another plugin registering inbox.list@1 must neither take this read nor make it ambiguous.
export const FEED_STAGE_INBOX_READ = { capability_id: "inbox.list", version: 1, provider_id: INBOX_PLUGIN_ID } as const;
const snapshotSchema = { type: "object", properties: { sources: rows(["source_id"]), items: { type: "array", items: item },
  facets: rows(["source_id", "label", "count"]), next_cursor: cursorSchema, runs: rows(["run_id"]), run_cursors: { type: "object", additionalProperties: cursorSchema },
  out_rules: rows(["rule_id"]) }, required: ["sources", "items", "runs", "run_cursors", "out_rules", "next_cursor", "facets"] };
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
  stage: define<StageRequest, FeedStageData>("feed.stage.read", 1, "读取 Feed 舞台", "分页读取本实例的来源目录、消息、捕捉建议、连接与 Inbox 活跃事实", { type: "object", properties: { ...feedPageSchema.properties, ...stagePageFields, part: { type: "string" }, run_cursor: cursorSchema } },
    { type: "object", properties: { snapshot: snapshotSchema, order: { type: "object" }, source_panel: { type: "boolean" }, source_catalog: rows(["id", "name", "feed_url", "category", "category_label", "limitations"]),
      source_messages: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } }, connector_auth: connectionsSchema, attention_entries: rows(["entry_id", "subject_type", "subject_id", "status"]), source_presentations: { type: "object" } },
      required: ["snapshot", "source_messages", "source_catalog", "connector_auth", "attention_entries", "source_presentations"] },
    ["feed:read", "inbox:read", "evidence:read", "sources:pull_public_feed", "sources:pull_connector"]),
  reader: define<StageRequest & { object_id: string }, FeedReaderData>("feed.items.reader", 1, "读取 Feed 阅读器", "读取一条消息的正文、材料页、有效捕捉建议及当前可用的处置",
    { ...empty, properties: { ...stagePageFields, object_id: { type: "string", minLength: 1, maxLength: 200 } }, required: ["object_id"] },
    { type: "object", properties: { materials: { type: "object", properties: { items: rows(["material_id"]), next_cursor: cursorSchema }, required: ["items", "next_cursor"] },
      item: { type: "object", required: ["item_id", "revision", "title"] }, inbox_active: { type: "boolean" }, promote_available: { type: "boolean" } },
      required: ["item", "inbox_active", "promote_available", "materials"] }, ["feed:read", "inbox:read", "evidence:read"]),
  linkedContext: { ...linkedContext, action: { ...linkedContext.action, permissions: ["feed:read", "goals:read"],
    required_actions: [{ capability_id: "goals.contract.read", version: 1, provider_id: GOALS_PLUGIN_ID }] } },
  snapshot: define<FeedPageRequest, FeedDirectorySnapshot>("feed.snapshot", 1, "读取 Feed 面板",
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
  const snapshot = (input: FeedPageRequest): FeedDirectorySnapshot => ({ ...feed.directory(projectId, feedPageInput(input)), facets: feed.reads.facets() });
  return [
    bind(feedQueryActions.stage, async (input, caller) => {
      const request = routePage({ ...input, filter: input.filter ?? JSON.stringify({ status: "active" }) });
      const page = feedPageInput(request);
      const current: FeedDirectorySnapshot = input.part ? { items: [], next_cursor: null, sources: [], runs: [], run_cursors: {}, out_rules: [], facets: [] } : snapshot(request);
      let order: FeedStageData["order"], messages: Page<FeedItemRecord> = current;
      const sourcePanel = input.part?.startsWith("source-panel:");
      if (input.part === "index") {
        const window = feed.reads.window(page);
        const sources = feed.sources.ids(), active = new Set(sources);
        current.facets = feed.reads.facets();
        order = { items: window.items, sources, other_count: current.facets.reduce((sum, row) => sum + (active.has(row.source_id) ? 0 : row.count), 0) };
        messages = { items: [], next_cursor: window.next_cursor };
      } else if (input.part === "messages" || input.part?.startsWith("item:")) {
        messages = feed.reads.messagePage(projectId, input.part === "messages" ? page : { ...page, item_id: input.part.slice(5), cursor: null });
      } else if (input.part && (sourcePanel || input.part.startsWith("source:"))) {
        const id = input.part.slice(input.part.indexOf(":") + 1);
        try {
          const source = feed.sources.get(projectId, id);
          if (!sourceDeletedAt(source)) {
            current.sources.push(source);
            const runs = feed.runPage(projectId, { cursor: input.run_cursor ?? null, page_size: FEED_SOURCE_RUN_PAGE_SIZE }, id);
            current.runs = [...runs.items];
            current.run_cursors = { [id]: runs.next_cursor };
            current.out_rules = feed.outRules.forSource(projectId, id);
            current.facets = [{ source_id: id, label: source.name, count: source.item_count }];
          }
        } catch (error) { if (!(error instanceof ActionError) || error.code !== "feed.source_not_found") throw error; }
      }
      const source_catalog = !input.part || current.sources.some(source => source.kind === "rss") ? ports.stage.sourceCatalog() : [];
      const [connector_auth, { recommendations }, attention_entries] = await Promise.all([
        input.part ? { github: { bound: false }, gmail: { bound: false } } : ports.authStatus(),
        messages.items.length || !input.part ? ports.stage.recommendations(caller, new Set(messages.items.map(row => row.item_id))) : { recommendations: [] },
        input.part ? [] : ports.stage.inboxEntries(caller),
      ]);
      const source_presentations = current.sources.length ? await ports.stage.sourcePresentations?.(current.sources) ?? {} : {};
      await caller.beforeEffect();
      const suggested = new Map(recommendations.map(row => [row.item_id, row.suggested_behavior_ids]));
      return { ...(order && { order }), ...(sourcePanel && { source_panel: true }), snapshot: { ...current, next_cursor: messages.next_cursor, items: messages.items.map(entry => ({ ...entry, suggested_behavior_ids: suggested.get(entry.item_id) ?? [] })) },
        source_messages: Object.fromEntries(current.sources.map(source => [source.source_id, feed.reads.page(projectId, { source_id: source.source_id, limit: 3, offset: 0, sort: "newest" }).map(item => item.title)])),
        source_catalog, connector_auth, attention_entries, source_presentations };
    }),
    bind(feedQueryActions.reader, async (input, caller) => {
      const detail = feed.reads.detail(projectId, input.object_id, routePage(input));
      const [hydrated, { recommendations }, entries, promote_available] = await Promise.all([
        ports.hydrate(detail.item), ports.stage.recommendations(caller, new Set([input.object_id])), ports.stage.inboxEntries(caller), ports.stage.promoteAvailable(caller),
      ]);
      await caller.beforeEffect();
      const { materials, ...item } = hydrated;
      return { materials: { items: materials, next_cursor: detail.next_cursor }, item: { ...item, suggested_behavior_ids: recommendations.find(row => row.item_id === item.item_id)?.suggested_behavior_ids ?? [] },
        inbox_active: entries.some(entry => entry.subject_type === "feed_item" && entry.subject_id === item.item_id && (entry.status === "open" || entry.status === "in_progress")), promote_available };
    }),
    bind(feedQueryActions.linkedContext, (input, caller) => ports.linkedContext(input, caller)),
    bind(feedQueryActions.snapshot, input => snapshot(input)),
    bind(feedQueryActions.item, async input => ({ item: await ports.hydrate(feed.getFeedItem(projectId, input.item_id)) })),
    bind(feedQueryActions.connections, () => ports.authStatus()),
  ];
}
