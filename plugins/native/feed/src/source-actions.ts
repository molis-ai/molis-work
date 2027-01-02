import { objectSchema as closed, createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { feedErrors } from "./contract/feed.js";
import { FEED_PLUGIN_ID } from "./constants.js";
import { isAccountConnectorSyncKind } from "./contract/sources.js";
import { ActionError, bindActionHandler, retainActionAuthority, type ActionAudience, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type InferActionInput, type ActionSchema, type EffectClass } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedApplication } from "./application.js";
import type { FeedConnectorSync } from "./connector-sync.js";
import type { FeedSourceRecord, SourceHistoryDecision } from "./projection.js";
import { addAccountInput, registerInput, scheduleInput, sourceBefore as beforeSchema, sourceId as id, sourceMade, updateSourceInput, type FeedSourceBefore, type FeedSourceMade } from "./page-schema.js";
import type { FeedRetryResult, FeedSourceSyncResult } from "./source-sync-support.js";
import { removeFeedSource } from "./source-history.js";
import { sourceBefore, type FeedSourceService } from "./source-service.js";
import { pullDueSource, type FeedDuePullOutcome } from "./source-scheduler.js";

const syncInput = closed({ source_id: id, idempotency_key: { type: "string", maxLength: 200 }, mode: { enum: ["normal", "rebuild_cursor"] }, retry_set_aside: { type: "boolean" } }, ["source_id"]);
const source = { type: "object", properties: { source_id: { type: "string" }, name: { type: "string" }, status: { type: "string" } }, required: ["source_id"] };
const sourceResult: ActionSchema = { type: "object", properties: { source }, required: ["source"] };
const updatedSource = { type: "object", properties: { source_id: { type: "string" }, updated_at: { type: "string" }, name: { type: "string" }, status: { type: "string" } }, required: ["source_id", "updated_at"] };
const changedResult: ActionSchema = { type: "object", properties: { source: updatedSource, before: beforeSchema }, required: ["source", "before"] };
/** `made` is what adding made; a source already here has none. */
const addedResult: ActionSchema = { type: "object", properties: { source, registered: { type: "boolean" }, made: sourceMade }, required: ["source", "registered"] };
const undoable = <I, O>(definition: ActionDefinition<I, O>, undo: Pick<ActionDefinition["action"], "undo" | "nothing_to_undo">): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, ...undo } });
const discardUndo = { undo: { capability_id: "feed.sources.discard", input: { source_id: "source.source_id", made: "made" } } } as const;
const restoreUndo = { undo: { capability_id: "feed.sources.restore", input: { source_id: "source.source_id", updated_at: "source.updated_at", before: "before" } } } as const;
/** Seeing which sources are fetched and how often, and stopping that. Never what came from one: that is `feed:read`. */
export const FEED_SOURCES_PERMISSION = "feed:sources";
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
    audiences, permissions, subject_kinds: ["source"], input_schema: input, output_schema: output,
    // Adding one answers with the source; every other names it. No version is told: a source goes on by its own pulls. A deleted one is no result to open.
    ...(suffix === "register" || suffix === "add_account" ? { result_subject: { id: "source.source_id" } }
      : { input_subject: { id: "source_id" }, ...(suffix === "delete" || suffix === "discard" ? { result_subject: false as const } : {}) }), ...((scheduling ?? (suffix === "sync" ? "concurrent" : undefined)) ? { scheduling: scheduling ?? "concurrent" } : {}) });
};

export interface FeedSourceRegistered { source: FeedSourceRecord; registered: boolean; made?: FeedSourceMade }
export interface FeedSourceChanged { source: FeedSourceRecord; before: FeedSourceBefore }
/** Source management: the Feed page and every other caller change sources through these, never the store directly. */
export const feedSourceActions = {
  register: undoable(define<FeedSourceRegistered>()("register", "添加来源", "Subscribe to a source: a feed by its address, a web query, or an entry of the catalog. Return the existing source if already subscribed. A new source has no items until it is fetched, and is fetched only on request until a schedule is set.", "local_write",
    registerInput, addedResult), discardUndo),
  add_account: undoable(define<FeedSourceRegistered>()("add_account", "添加账号来源", "Add a source for an account-based service. Use its integration catalog ID for service. Reuse a source with the same service and name. Fetching requires the person to choose an account in source settings.", "local_write",
    addAccountInput, addedResult), discardUndo),
  discard: define<{ source: FeedSourceRecord }>()("discard", "撤销添加来源", "Undo adding a source with the made value that call returned. Refused if the source was fetched or changed, or got a capture rule, since.", "local_write",
    closed({ source_id: id, made: sourceMade }), sourceResult),
  // The account is not a field of the source: it is the person's binding on the platform.
  update: undoable(define<FeedSourceChanged>()("update", "修改来源", "Change a source's name, description, scope or subscription URL.", "local_write",
    updateSourceInput, changedResult), restoreUndo),
  restore: define<{ source: FeedSourceRecord }>()("restore", "撤销来源改动", "Undo one change of a source's settings, schedule or pause with the updated_at and before that call returned. Refused if the source was fetched or changed since.", "local_write",
    closed({ source_id: id, updated_at: { type: "string", minLength: 1 }, before: beforeSchema }), sourceResult),
  delete: define<{ source: FeedSourceRecord; history_decision: SourceHistoryDecision }>()("delete", "删除来源",
    "Delete a source. Specify retain_history to keep downloaded items or delete_local_history to remove them from this device.", "destructive",
    closed({ source_id: id, history_decision: { enum: ["retain_history", "delete_local_history"] } }, ["source_id", "history_decision"]),
    { type: "object", properties: { source, history_decision: { type: "string" } }, required: ["source", "history_decision"] }),
  schedule: undoable(define<FeedSourceChanged>()("schedule", "设置拉取计划", "Set the source to manual fetching only or set an automatic interval in minutes.", "local_write",
    scheduleInput, changedResult), restoreUndo),
  enabled: undoable(define<FeedSourceChanged>()("enabled", "暂停或恢复来源", "Pause or resume fetching from a source. Pausing keeps all items already received.", "local_write",
    closed({ source_id: id, enabled: { type: "boolean" } }, ["source_id", "enabled"]), changedResult), restoreUndo),
  // What the one page of things that run by themselves stops a source with. It answers nothing of the source, so it asks for no reading of Feed (U-01).
  stop: undoable(define<{ stopped: true }>()("stop", "暂停来源", "Pause scheduled and manual pulls for this source. Existing messages remain available. Resume the source in Feed to pull again.", "local_write",
    closed({ source_id: id }, ["source_id"]), closed({ stopped: { const: true } }, ["stopped"]), [...SHARED, "workflow"], [FEED_SOURCES_PERMISSION]), { nothing_to_undo: true }),
  disconnect: define<{ source: FeedSourceRecord }>()("disconnect", "断开来源账号", "断开账号型来源所用的账号；公开来源请暂停或删除", "local_write",
    closed({ source_id: id }, ["source_id"]), sourceResult, LOCAL),
  sync: undoable(define<FeedSourceSyncResult>()("sync", "立即拉取", "Fetch new items from the source now and apply current capture rules. Retrying with the same idempotency_key does not fetch again, and items already received are not duplicated. A message of an account source that keeps failing to be read in is set aside and later ones still arrive; retry_set_aside also tries those again.", "local_write",
    syncInput, { type: "object" }, undefined, undefined, "concurrent", { cost: "metered" }), { nothing_to_undo: true }),
  retry: undoable(define<FeedRetryResult>()("retry", "重试补收消息", "Retry local messages left pending by an interrupted account pull. Verify the original account and range first. Do not fetch from the provider.", "local_write",
    closed({ source_id: id }, ["source_id"]), closed({ recovered: { type: "integer" }, blocked: { type: "integer" }, conflicts: { type: "integer" }, set_aside: { type: "integer" } },
      ["recovered", "blocked", "conflicts", "set_aside"]), LOCAL, undefined, "concurrent", { cost: "metered" }), { nothing_to_undo: true }),
  // Each source records its own failure, so a wake that got as far as pulling is over whatever came of it.
  wake: define<{ outcome: FeedDuePullOutcome }>()("wake", "拉取到期来源", "平台到点叫醒 Feed 时拉取这一个来源，并把它的下一次往后排", "local_write",
    closed({ source_id: id, due_at: { type: "string", minLength: 1 } }, ["source_id", "due_at"]), closed({ outcome: { enum: ["completed", "failed", "skipped"] } }, ["outcome"]), ["plugin"], ["feed:read", "feed:write"], "concurrent", { cost: "metered" }),
} as const;
export const FEED_SOURCE_ACTIONS: readonly ActionDefinition[] = Object.values(feedSourceActions);

/** Services are built per call so capture judgments started by a sync run with that caller's authority. */
export interface FeedSourceActionPorts {
  feed(): FeedApplication;
  sources(caller: ActionExecutionContext): FeedSourceService;
  connectorSync(caller: ActionExecutionContext): Pick<FeedConnectorSync, "sync" | "retry">;
  accountSources?: Pick<import("@molis-ai/molis-work-contracts/platform/plugin-source-pull").PluginConnectorSourceClient, "catalog">;
  /** Wraps the commit of a deletion with what releasing its history found; the Runtime Feed hands it to the history port. */
  retire?: Parameters<typeof removeFeedSource>[3];
  /** Registers each source's next time again once a wake finished. */
  afterWake?: () => void;
  /** Tells the person what a wake that began at `from` brought in. A pull somebody asks for tells nobody: they are looking at what came. */
  tellNewMail?: (sourceId: string, from: string, caller: ActionExecutionContext) => Promise<void>;
}

export function createFeedSourceHandlers(board: string, ports: FeedSourceActionPorts): ActionHandlerBinding[] {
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
  /** A change made whole inside the action's own transaction. */
  const changing = (sourceId: string, change: () => FeedSourceRecord): FeedSourceChanged => {
    const before = sourceBefore(ports.feed().sources.get(board, sourceId));
    return { source: change(), before };
  };
  const sync = async (input: InferActionInput<typeof syncInput>, caller: ActionExecutionContext, explicitKey?: string, beforeEffect = caller.beforeEffect) => {
    const idempotencyKey = explicitKey ?? (input.idempotency_key?.trim() || crypto.randomUUID());
    const current = ports.feed().sources.get(board, input.source_id);
    if (current.sync_kind === "public_source") {
      return await ports.sources(caller).sync(input.source_id, { idempotencyKey, beforeEffect, signal: caller.signal });
    }
    if (isAccountConnectorSyncKind(current.sync_kind)) {
      return await ports.connectorSync(caller).sync(input.source_id, { idempotencyKey, beforeEffect, signal: caller.signal,
        mode: input.mode === "rebuild_cursor" ? "rebuild_cursor" : "normal", retry_set_aside: input.retry_set_aside });
    }
    throw feedErrors.source_not_syncable("Source does not support pulling", { key: "feed.error.source-not-syncable" });
  };
  return [
    bindWaiting(a.register, (input, caller) => ports.sources(caller).register(input)),
    bindWaiting(a.add_account, async (input, caller) => {
      const sources = (await ports.accountSources?.catalog())?.filter(entry => !entry.setup && entry.service_id === input.service);
      const entry = input.integration_id === undefined && sources?.length === 1 ? sources[0]
        : sources?.find(entry => entry.integration_id === (input.integration_id ?? input.service));
      if (!entry) throw feedErrors.source_invalid_configuration("Account source not found in the service catalog", { key: "feed.error.account-source-required" });
      return ports.sources(caller).addAccount({ ...input, integration_id: entry.integration_id });
    }),
    bindWaiting(a.update, async (input, caller) => {
      const { source_id, ...patch } = input;
      let before!: FeedSourceBefore;
      const updated = await ports.sources(caller).update(source_id, patch, was => { before = was; });
      return { source: updated, before };
    }),
    bindWaiting(a.discard, async (input, caller) => ({ source: await ports.sources(caller).discard(input.source_id, input.made) })),
    bindWaiting(a.restore, async (input, caller) => ({ source: await ports.sources(caller).restore(input.source_id, input.updated_at, input.before) })),
    bindWaiting(a.delete, async (input, caller) => ({ source: await removeFeedSource(ports.sources(caller), input.source_id, input.history_decision, ports.retire), history_decision: input.history_decision })),
    bindSource(a.schedule, (input, caller) => changing(input.source_id, () => ports.sources(caller).configureSchedule(input.source_id, input))),
    bindSource(a.enabled, (input, caller) => changing(input.source_id, () => ports.sources(caller).setEnabled(input.source_id, input.enabled))),
    bindSource(a.stop, (input, caller) => { ports.sources(caller).setEnabled(input.source_id, false); return { stopped: true as const }; }),
    bindSource(a.disconnect, (input, caller) => {
      if (!isAccountConnectorSyncKind(ports.feed().sources.get(board, input.source_id).sync_kind)) {
        throw feedErrors.source_invalid_state("Cannot disconnect a public source", { key: "feed.error.public-source-disconnect" });
      }
      return { source: ports.sources(caller).disconnect(input.source_id) };
    }),
    bindWaiting(a.sync, sync),
    bindWaiting(a.retry, (input, caller) => ports.connectorSync(caller).retry(input.source_id, { signal: caller.signal, beforeEffect: caller.beforeEffect })),
    bindWaiting(a.wake, async (input, caller) => {
      // Only Feed itself, woken by the platform for this source, pulls it on its plan: another plugin is refused before anything is read.
      if (caller.principal?.kind !== "plugin" || caller.principal.plugin_uuid !== FEED_PLUGIN_ID) throw new ActionError("actions.forbidden", "Only Feed can wake its source pulls", { text_key: "common.error.forbidden" });
      // What a source's first pull finds was there before the person followed it.
      const from = new Date().toISOString(), followed = ports.feed().sources.stored(board).some(source => source.source_id === input.source_id && source.last_sync_at !== null);
      let outcome: FeedDuePullOutcome;
      try {
        // The plan's guard holds the pull's own writes only: what the pull brought in is judged after it, when the source has moved on.
        outcome = await pullDueSource(ports.sources(caller), (source, key, authority) => sync({ source_id: source.source_id }, caller, key, authority.beforeEffect), input.source_id, input.due_at, caller);
      } finally { ports.afterWake?.(); }
      // The pull is over whatever comes of telling it: its messages are in Feed, and the next ones are told as usual.
      if (followed) await ports.tellNewMail?.(input.source_id, from, caller).catch(() => undefined);
      return { outcome };
    }),
  ];
}
