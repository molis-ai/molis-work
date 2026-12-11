import { objectSchema as closed, createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { feedErrors } from "./contract/feed.js";
import { FEED_PLUGIN_ID } from "./identity.js";
import { isAccountConnectorSyncKind } from "./contract/sources.js";
import { ActionError, retainActionAuthority, type ActionAudience, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type ActionSchema, type EffectClass } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedApplication } from "./application.js";
import type { FeedConnectorSync } from "./connector-sync.js";
import type { FeedSourceRecord, SourceHistoryDecision } from "./projection.js";
import { sourceRegistrationInput } from "./route-input.js";
import { type AddFeedAccountSourceInput, type ConfigureFeedSourceScheduleInput, type FeedSourceSyncResult, type UpdateFeedSourceInput } from "./source-ports.js";
import { removeFeedSource } from "./source-removal.js";
import type { FeedSourceService } from "./source-service.js";
import type { ScheduleWakeupInput, ScheduleWakeupReply } from "@molis-ai/molis-work-contracts/services/scheduler";
import { FeedSourceScheduler, type FeedSourceSchedulerResult } from "./source-scheduler.js";

const id = { type: "string", minLength: 1, maxLength: 200 };
const text = { type: "string" };
const source = { type: "object", properties: { source_id: { type: "string" }, name: { type: "string" }, status: { type: "string" } }, required: ["source_id"] };
const sourceResult: ActionSchema = { type: "object", properties: { source }, required: ["source"] };
const SHARED: readonly ActionAudience[] = ["user", "agent", "mcp"];
/** Disconnecting removes an account's credentials: only the person at this computer does that. */
const LOCAL: readonly ActionAudience[] = ["user"];
/**
 * A source is pulled on the clock as Feed, with the account the person bound to it (`runtime-wake.ts`). Each action declares the pulls it
 * makes or changes (`runtime-actions.ts`), and another plugin reaches it only while it holds those itself (batch 113 P3, the Host's held rule).
 */
function define<Input, Output>(suffix: string, title: string, description: string, effect: EffectClass, input: ActionSchema, output: ActionSchema,
  audiences: readonly ActionAudience[] = SHARED, permissions: readonly string[] = ["feed:read", "feed:write"], scheduling?: "concurrent", execution?: ActionDefinition["action"]["execution"]): ActionDefinition<Input, Output> {
  return createActionDefinition<Input, Output>(`feed.sources.${suffix}`, effect, { title, description, ...(execution ? { execution } : {}),
    audiences, permissions, subject_kinds: ["source"], input_schema: input, output_schema: output, ...((scheduling ?? (suffix === "sync" ? "concurrent" : undefined)) ? { scheduling: scheduling ?? "concurrent" } : {}) });
}

export type FeedSourceRegistration = Record<string, unknown> & { kind: string };
export interface FeedSourceRegistered { source: FeedSourceRecord; registered: boolean }
/** Source management: the Feed page and every other caller change sources through these, never the store directly. */
export const feedSourceActions = {
  register: define<FeedSourceRegistration, FeedSourceRegistered>("register", "添加来源", "添加研究库、RSS、网页查询、YouTube 频道或自定义 RSS 来源；已有同一来源时返回原来源", "local_write",
    { type: "object", properties: { kind: { enum: ["research_library", "rss", "web_query", "youtube_channel", "custom_rss"] }, name: text, repository: text, research_source: text,
      definition_id: text, query: text, channel_id: text, feed_url: text }, required: ["kind"] },
    { type: "object", properties: { source, registered: { type: "boolean" } }, required: ["source", "registered"] }),
  add_account: define<AddFeedAccountSourceInput, FeedSourceRegistered>("add_account", "添加账号来源", "为一个服务添加账号来源（service 是集成目录中可按账号拉取的服务 id）；同一服务同名时返回原来源。账号由本人在来源设置里选，选好之前不能拉取", "local_write",
    closed({ service: { type: "string", minLength: 1 }, integration_id: { type: "string", minLength: 1 }, name: { type: "string", minLength: 1 } }, ["service", "name"]),
    { type: "object", properties: { source, registered: { type: "boolean" } }, required: ["source", "registered"] }),
  // The account is not a field of the source: it is the person's binding on the platform.
  update: define<{ source_id: string; name?: string; description?: string; scope?: string; feed_url?: string }, { source: FeedSourceRecord }>("update", "修改来源", "修改来源名称、说明、范围或订阅地址", "local_write",
    closed({ source_id: id, name: text, description: text, scope: text, feed_url: text }, ["source_id"]), sourceResult),
  delete: define<{ source_id: string; history_decision: SourceHistoryDecision }, { source: FeedSourceRecord; history_decision: SourceHistoryDecision }>("delete", "删除来源",
    "删除来源；必须说明保留（retain_history）还是删除（delete_local_history）本地已收到的消息", "destructive",
    closed({ source_id: id, history_decision: { enum: ["retain_history", "delete_local_history"] } }, ["source_id", "history_decision"]),
    { type: "object", properties: { source, history_decision: { type: "string" } }, required: ["source", "history_decision"] }),
  schedule: define<ConfigureFeedSourceScheduleInput & { source_id: string }, { source: FeedSourceRecord }>("schedule", "设置拉取计划", "设为仅手动拉取，或按固定分钟间隔自动拉取", "local_write",
    { type: "object", properties: { source_id: id, mode: { enum: ["manual", "interval"] }, enabled: { type: "boolean" }, interval_minutes: { type: "integer", minimum: 1 } },
      required: ["source_id", "mode"] }, sourceResult),
  enabled: define<{ source_id: string; enabled: boolean }, { source: FeedSourceRecord }>("enabled", "暂停或恢复来源", "暂停后不再拉取新消息，已收到的消息保留", "local_write",
    closed({ source_id: id, enabled: { type: "boolean" } }, ["source_id", "enabled"]), sourceResult),
  disconnect: define<{ source_id: string }, { source: FeedSourceRecord }>("disconnect", "断开来源账号", "断开账号型来源所用的账号；公开来源请暂停或删除", "local_write",
    closed({ source_id: id }, ["source_id"]), sourceResult, LOCAL),
  sync: define<{ source_id: string; idempotency_key?: string; mode?: "normal" | "rebuild_cursor" }, FeedSourceSyncResult>("sync", "立即拉取", "立即从来源拉取新消息，并按当前捕捉规则处理；同一幂等键重试不会重复拉取", "local_write",
    closed({ source_id: id, idempotency_key: { type: "string", maxLength: 200 }, mode: { enum: ["normal", "rebuild_cursor"] } }, ["source_id"]), { type: "object" }, undefined, undefined, "concurrent", { cost: "metered" }),
  tick: define<Record<string, never>, FeedSourceSchedulerResult>("tick", "执行到期拉取", "执行已启用来源的到期拉取计划，并更新下次拉取时间", "local_write",
    closed({}, []), closed({ due: { type: "integer" }, completed: { type: "integer" }, failed: { type: "integer" }, skipped: { type: "integer" } }, ["due", "completed", "failed", "skipped"]), LOCAL, ["feed:read", "feed:write"], "concurrent", { cost: "metered" }),
} as const;
export const FEED_SOURCE_ACTIONS: readonly ActionDefinition[] = Object.values(feedSourceActions);

/** Services are built per call so capture judgments started by a sync run with that caller's authority. */
export interface FeedSourceActionPorts {
  feed(): FeedApplication;
  sources(caller: ActionExecutionContext): FeedSourceService;
  connectorSync(caller: ActionExecutionContext): Pick<FeedConnectorSync, "sync">;
  accountSources?: Pick<import("@molis-ai/molis-work-contracts/platform/plugin-source-pull").PluginConnectorSourceClient, "catalog">;
  /** Wraps the commit of a deletion with what releasing its history found; the Runtime Feed hands it to the history port. */
  retire?: Parameters<typeof removeFeedSource>[3];
  /** The command the platform's clock wakes (Runtime Feed only): it does what a tick does, as the plugin. */
  wake?: ActionDefinition<ScheduleWakeupInput, ScheduleWakeupReply>;
  /** Effective clock for one wakeup invocation, derived from the executing scheduler job. */
  wakeAt?: (input: ScheduleWakeupInput) => Date;
  /** Arms or clears the next wake registration once a wakeup finishes its due pulls. */
  afterWake?: (caller: ActionExecutionContext, jobId: string) => Promise<void>;
}

export function createFeedSourceHandlers(board: string, ports: FeedSourceActionPorts): ActionHandlerBinding[] {
  // Retain the scheduler's existing overlap guard across tick invocations, without holding the project's command queue during network waits.
  const scheduledSources = new Set<string>();
  // Judgments a source change starts keep this call's authority, pinned to the Feed action that started them. A change that only writes
  // answers synchronously, so the Runtime's transaction can hold it whole; one that waits (a pull) re-checks its caller first.
  const bind = <Input, Output>(definition: ActionDefinition<Input, Output>, handle: (input: Input, caller: ActionExecutionContext) => Output): ActionHandlerBinding => ({
    capability_id: definition.capability_id, 
    handle: (caller, input) => handle(input as Input, retainActionAuthority(caller, definition, caller.beforeEffect)),
  });
  const bindWaiting = <Input, Output>(definition: ActionDefinition<Input, Output>, handle: (input: Input, caller: ActionExecutionContext) => Promise<Output>): ActionHandlerBinding => ({
    capability_id: definition.capability_id, 
    handle: async (caller, input) => {
      await caller.beforeEffect();
      return await handle(input as Input, retainActionAuthority(caller, definition, caller.beforeEffect));
    },
  });
  const a = feedSourceActions;
  const sync = async (input: { source_id: string; idempotency_key?: string; mode?: "normal" | "rebuild_cursor" }, caller: ActionExecutionContext) => {
    const current = ports.feed().sources.get(board, input.source_id);
    const idempotencyKey = input.idempotency_key ?? "";
    if (current.sync_kind === "public_source") {
      // Feed sets no wall clock of its own: the platform's pull ends a request that never answers. A public feed or web query ends at the
      // search layer's per-pull deadline, and the caller's signal (the person leaving, the plugin turned off) stops its request too. A
      // research library ends by git's own timeout on each command; the caller's signal is checked only before and after its snapshot.
      return await ports.sources(caller).sync(input.source_id, { idempotencyKey, beforeEffect: caller.beforeEffect, signal: caller.signal });
    }
    if (isAccountConnectorSyncKind(current.sync_kind)) {
      return await ports.connectorSync(caller).sync(input.source_id, { idempotencyKey, beforeEffect: caller.beforeEffect, signal: caller.signal,
        mode: input.mode === "rebuild_cursor" ? "rebuild_cursor" : "normal" });
    }
    throw feedErrors.source_not_syncable("这个来源没有同步能力");
  };
  const tick = (caller: ActionExecutionContext, at: Date = new Date()) => new FeedSourceScheduler(board, () => ports.sources(caller),
    (source, key, authority) => sync({ source_id: source.source_id, idempotency_key: key }, { ...caller, beforeEffect: authority.beforeEffect }), undefined, scheduledSources)
    .tick(at, caller);
  return [
    bind(a.register, (input, caller) => {
      const registration = sourceRegistrationInput(input);
      if (!registration) throw new ActionError("actions.input_invalid", "来源参数无效");
      return ports.sources(caller).register(registration);
    }),
    bindWaiting(a.add_account, async (input, caller) => {
      const sources = (await ports.accountSources?.catalog())?.filter(entry => entry.service_id === input.service);
      const entry = input.integration_id === undefined && sources?.length === 1 ? sources[0]
        : sources?.find(entry => entry.integration_id === (input.integration_id ?? input.service));
      if (!entry) throw feedErrors.source_invalid_configuration("请选择该服务在目录中登记的账号来源");
      return ports.sources(caller).addAccount({ ...input, integration_id: entry.integration_id });
    }),
    bind(a.update, (input, caller) => {
      const { source_id, ...patch } = input;
      return { source: ports.sources(caller).update(source_id, patch as UpdateFeedSourceInput) };
    }),
    bindWaiting(a.delete, async (input, caller) => ({ source: await removeFeedSource(ports.sources(caller), input.source_id, input.history_decision, ports.retire), history_decision: input.history_decision })),
    bind(a.schedule, (input, caller) => {
      const schedule: ConfigureFeedSourceScheduleInput | null = input.mode === "manual" ? { mode: "manual" }
        : input.mode === "interval" && typeof input.enabled === "boolean" && Number.isInteger(input.interval_minutes)
          ? { mode: "interval", enabled: input.enabled, interval_minutes: Number(input.interval_minutes) } : null;
      if (!schedule) throw new ActionError("actions.input_invalid", "拉取计划参数无效");
      return { source: ports.sources(caller).configureSchedule(input.source_id, schedule) };
    }),
    bind(a.enabled, (input, caller) => ({ source: ports.sources(caller).setEnabled(input.source_id, input.enabled) })),
    bind(a.disconnect, (input, caller) => {
      if (!isAccountConnectorSyncKind(ports.feed().sources.get(board, input.source_id).sync_kind)) {
        throw feedErrors.source_invalid_state("公开来源不需要断开账号；可以暂停或删除");
      }
      return { source: ports.sources(caller).disconnect(input.source_id) };
    }),
    bindWaiting(a.sync, sync),
    bindWaiting(a.tick, (_, caller) => tick(caller)),
    // Each source records its own failure, so a wakeup that got as far as pulling is `ok`.
    ...(ports.wake ? [bindWaiting(ports.wake, async (input, caller) => {
      // Only the platform's clock, which wakes Feed as Feed itself, or Feed itself wakes its sources (12-05 review): another plugin is refused
      // before anything is pulled.
      if (caller.principal?.kind !== "plugin" || caller.principal.plugin_uuid !== FEED_PLUGIN_ID) throw new ActionError("actions.forbidden", "只有平台的定时器或 Feed 自己能叫醒 Feed 拉取来源");
      const at = ports.wakeAt ? ports.wakeAt(input) : new Date();
      try {
        const result = await tick(caller, at);
        await ports.afterWake?.(caller, input.job_id);
        return { status: "ok" as const, detail: `到期 ${result.due}，完成 ${result.completed}，失败 ${result.failed}，跳过 ${result.skipped}` };
      } catch (error) {
        await ports.afterWake?.(caller, input.job_id).catch(() => undefined);
        throw error;
      }
    })] : []),
  ];
}
