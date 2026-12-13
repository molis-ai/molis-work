import { objectSchema as closed, createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { feedErrors } from "./contract/feed.js";
import { FEED_PLUGIN_ID } from "./identity.js";
import { isAccountConnectorSyncKind } from "./contract/sources.js";
import { ActionError, bindActionHandler, retainActionAuthority, type ActionAudience, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type InferActionInput, type ActionSchema, type EffectClass } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedApplication } from "./application.js";
import type { FeedConnectorSync } from "./connector-sync.js";
import type { FeedSourceRecord, SourceHistoryDecision } from "./projection.js";
import { sourceRegistrationInput } from "./route-input.js";
import { addAccountInput, registerInput, sourceId as id, updateSourceInput } from "./action-schema.js";
import type { ConfigureFeedSourceScheduleInput, FeedSourceSyncResult } from "./source-ports.js";
import { removeFeedSource } from "./source-removal.js";
import type { FeedSourceService } from "./source-service.js";
import type { feedWakeAction } from "./runtime-wake.js";
import type { ScheduleWakeupInput } from "@molis-ai/molis-work-contracts/services/scheduler";
import { FeedSourceScheduler, type FeedSourceSchedulerResult } from "./source-scheduler.js";

const syncInput = closed({ source_id: id, idempotency_key: { type: "string", maxLength: 200 }, mode: { enum: ["normal", "rebuild_cursor"] } }, ["source_id"]);
const source = { type: "object", properties: { source_id: { type: "string" }, name: { type: "string" }, status: { type: "string" } }, required: ["source_id"] };
const sourceResult: ActionSchema = { type: "object", properties: { source }, required: ["source"] };
const SHARED: readonly ActionAudience[] = ["user", "agent", "mcp"];
/** Disconnecting removes an account's credentials: only the person at this computer does that. */
const LOCAL: readonly ActionAudience[] = ["user"];
/**
 * A source is pulled on the clock as Feed, with the account the person bound to it (`runtime-wake.ts`). Each action declares the pulls it
 * makes or changes (`runtime-actions.ts`), and another plugin reaches it only while it holds those itself (batch 113 P3, the Host's held rule).
 */
const define = <O>() => <const S extends ActionSchema>(suffix: string, title: string, description: string, effect: EffectClass, input: S, output: ActionSchema,
  audiences: readonly ActionAudience[] = SHARED, permissions: readonly string[] = ["feed:read", "feed:write"], scheduling?: "concurrent", execution?: ActionDefinition["action"]["execution"]) => {
  return createActionDefinition<InferActionInput<S>, O>(`feed.sources.${suffix}`, effect, { title, description, ...(execution ? { execution } : {}),
    audiences, permissions, subject_kinds: ["source"], input_schema: input, output_schema: output, ...((scheduling ?? (suffix === "sync" ? "concurrent" : undefined)) ? { scheduling: scheduling ?? "concurrent" } : {}) });
};

export interface FeedSourceRegistered { source: FeedSourceRecord; registered: boolean }
/** Source management: the Feed page and every other caller change sources through these, never the store directly. */
export const feedSourceActions = {
  register: define<FeedSourceRegistered>()("register", "添加来源", "Add a research library, RSS feed, web query, YouTube channel or custom RSS source. Return the existing source for the same subscription.", "local_write",
    registerInput,
    { type: "object", properties: { source, registered: { type: "boolean" } }, required: ["source", "registered"] }),
  add_account: define<FeedSourceRegistered>()("add_account", "添加账号来源", "Add a source for an account-based service. Use its integration catalog ID for service. Reuse a source with the same service and name. Fetching requires the person to choose an account in source settings.", "local_write",
    addAccountInput,
    { type: "object", properties: { source, registered: { type: "boolean" } }, required: ["source", "registered"] }),
  // The account is not a field of the source: it is the person's binding on the platform.
  update: define<{ source: FeedSourceRecord }>()("update", "修改来源", "Change a source's name, description, scope or subscription URL.", "local_write",
    updateSourceInput, sourceResult),
  delete: define<{ source: FeedSourceRecord; history_decision: SourceHistoryDecision }>()("delete", "删除来源",
    "Delete a source. Specify retain_history to keep downloaded items or delete_local_history to remove them from this device.", "destructive",
    closed({ source_id: id, history_decision: { enum: ["retain_history", "delete_local_history"] } }, ["source_id", "history_decision"]),
    { type: "object", properties: { source, history_decision: { type: "string" } }, required: ["source", "history_decision"] }),
  schedule: define<{ source: FeedSourceRecord }>()("schedule", "设置拉取计划", "Set the source to manual fetching only or set an automatic interval in minutes.", "local_write",
    { type: "object", properties: { source_id: id, mode: { enum: ["manual", "interval"] }, enabled: { type: "boolean" }, interval_minutes: { type: "integer", minimum: 1 } },
      required: ["source_id", "mode"] }, sourceResult),
  enabled: define<{ source: FeedSourceRecord }>()("enabled", "暂停或恢复来源", "Pause or resume fetching from a source. Pausing keeps all items already received.", "local_write",
    closed({ source_id: id, enabled: { type: "boolean" } }, ["source_id", "enabled"]), sourceResult),
  disconnect: define<{ source: FeedSourceRecord }>()("disconnect", "断开来源账号", "断开账号型来源所用的账号；公开来源请暂停或删除", "local_write",
    closed({ source_id: id }, ["source_id"]), sourceResult, LOCAL),
  sync: define<FeedSourceSyncResult>()("sync", "立即拉取", "Fetch new items from the source now and apply current capture rules. Items already received are not duplicated.", "local_write",
    syncInput, { type: "object" }, undefined, undefined, "concurrent", { cost: "metered" }),
  tick: define<FeedSourceSchedulerResult>()("tick", "执行到期拉取", "执行已启用来源的到期拉取计划，并更新下次拉取时间", "local_write",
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
  wake?: ReturnType<typeof feedWakeAction>;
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
  const bindSource = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext) => O) =>
    bindActionHandler(definition, (input, caller) => handle(input, retainActionAuthority(caller, definition, caller.beforeEffect)));
  const bindWaiting = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext) => Promise<O>) =>
    bindActionHandler(definition, async (input, caller) => {
      await caller.beforeEffect();
      return await handle(input, retainActionAuthority(caller, definition, caller.beforeEffect));
    });
  const a = feedSourceActions;
  const sync = async (input: InferActionInput<typeof syncInput>, caller: ActionExecutionContext) => {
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
    bindSource(a.register, (input, caller) => {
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
    bindSource(a.update, (input, caller) => {
      const { source_id, ...patch } = input;
      return { source: ports.sources(caller).update(source_id, patch) };
    }),
    bindWaiting(a.delete, async (input, caller) => ({ source: await removeFeedSource(ports.sources(caller), input.source_id, input.history_decision, ports.retire), history_decision: input.history_decision })),
    bindSource(a.schedule, (input, caller) => {
      const schedule: ConfigureFeedSourceScheduleInput | null = input.mode === "manual" ? { mode: "manual" }
        : input.enabled !== undefined && input.interval_minutes !== undefined
          ? { mode: "interval", enabled: input.enabled, interval_minutes: input.interval_minutes } : null;
      if (!schedule) throw new ActionError("actions.input_invalid", "拉取计划参数无效");
      return { source: ports.sources(caller).configureSchedule(input.source_id, schedule) };
    }),
    bindSource(a.enabled, (input, caller) => ({ source: ports.sources(caller).setEnabled(input.source_id, input.enabled) })),
    bindSource(a.disconnect, (input, caller) => {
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
