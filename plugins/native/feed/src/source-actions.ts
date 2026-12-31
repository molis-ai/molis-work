import { errorCode, isRecord, objectSchema as closed, createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { feedErrors } from "./contract/feed.js";
import { FEED_PLUGIN_ID } from "./constants.js";
import { isAccountConnectorSyncKind } from "./contract/sources.js";
import { ActionError, bindActionHandler, retainActionAuthority, type ActionAudience, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type InferActionInput, type ActionSchema, type EffectClass } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedApplication } from "./application.js";
import type { FeedConnectorSync } from "./connector-sync.js";
import type { FeedSourceRecord, SourceHistoryDecision } from "./projection.js";
import { addAccountInput, registerInput, scheduleInput, sourceId as id, updateSourceInput } from "./page-schema.js";
import type { FeedSourceSyncResult } from "./source-sync-support.js";
import { followedSourceLabels } from "./helpers.js";
import { removeFeedSource } from "./source-history.js";
import type { FeedSourceService } from "./source-service.js";
import { pullDueSource, type FeedDuePullOutcome } from "./source-scheduler.js";

const syncInput = closed({ source_id: id, idempotency_key: { type: "string", maxLength: 200 }, mode: { enum: ["normal", "rebuild_cursor"] }, retry_set_aside: { type: "boolean" } }, ["source_id"]);
/** The person's one card says these words, so a source goes by its label, never by a bare id. A label is refused unless exactly one source has it now. */
const syncManyInput = closed({ sources: { type: "array", minItems: 1, uniqueItems: true, title: "Sources", title_text: { key: "feed.ui.source" }, description: "The label of each source, exactly as feed.sources.list gives it. Not its source_id.",
  items: { type: "string", minLength: 1, pattern: "^(?![0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$)" } },
  mode: { enum: ["normal", "rebuild_cursor"] }, retry_set_aside: { type: "boolean" } }, ["sources"]);
export interface FeedSourceFetched { readonly source_id: string; readonly name: string; readonly outcome: string; readonly created: number; readonly error: string | null }
/** Fetched at once. Each source waits mostly on its own service. */
const SYNCS_AT_ONCE = 3;
const source = { type: "object", properties: { source_id: { type: "string" }, name: { type: "string" }, status: { type: "string" } }, required: ["source_id"] };
const sourceResult: ActionSchema = { type: "object", properties: { source }, required: ["source"] };
/** Seeing which sources are fetched and how often, and stopping that. Never what came from one: that is `feed:read`. */
export const FEED_SOURCES_PERMISSION = "feed:sources";
const SHARED: readonly ActionAudience[] = ["user", "agent", "mcp"];
/** An AI fetches through `sync_many`: each call is a card of its own, and one card for each source is what the person should not have to press through. */
const NOT_AI: readonly ActionAudience[] = ["user", "mcp", "plugin"];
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
    // One that fetches several names none of them as its own object. A yes to it is for this list this once: a name kept for good could come to mean another source.
    ...(suffix === "sync_many" ? { result_subject: false as const, delegation: "confirmation-only" as const } : suffix === "register" || suffix === "add_account" ? { result_subject: { id: "source.source_id" } }
      : { input_subject: { id: "source_id" }, ...(suffix === "delete" ? { result_subject: false as const } : {}) }), ...((scheduling ?? (suffix === "sync" ? "concurrent" : undefined)) ? { scheduling: scheduling ?? "concurrent" } : {}) });
};

export interface FeedSourceRegistered { source: FeedSourceRecord; registered: boolean }
/** Source management: the Feed page and every other caller change sources through these, never the store directly. */
export const feedSourceActions = {
  register: define<FeedSourceRegistered>()("register", "添加来源", "Subscribe to a source: a feed by its address, a web query, or an entry of the catalog. Return the existing source if already subscribed. A new source has no items until it is fetched, and is fetched only on request until a schedule is set.", "local_write",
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
    scheduleInput, sourceResult),
  enabled: define<{ source: FeedSourceRecord }>()("enabled", "暂停或恢复来源", "Pause or resume fetching from a source. Pausing keeps all items already received.", "local_write",
    closed({ source_id: id, enabled: { type: "boolean" } }, ["source_id", "enabled"]), sourceResult),
  // What the one page of things that run by themselves stops a source with. It answers nothing of the source, so it asks for no reading of Feed (U-01).
  stop: define<{ stopped: true }>()("stop", "停下自动拉取", "Stop fetching from a source by itself. It keeps everything already received and is resumed in Feed.", "local_write",
    closed({ source_id: id }, ["source_id"]), closed({ stopped: { const: true } }, ["stopped"]), [...SHARED, "workflow"], [FEED_SOURCES_PERMISSION]),
  disconnect: define<{ source: FeedSourceRecord }>()("disconnect", "断开来源账号", "断开账号型来源所用的账号；公开来源请暂停或删除", "local_write",
    closed({ source_id: id }, ["source_id"]), sourceResult, LOCAL),
  sync: define<FeedSourceSyncResult>()("sync", "立即拉取", "Fetch new items from the source now and apply current capture rules. Retrying with the same idempotency_key does not fetch again, and items already received are not duplicated. A message of an account source that keeps failing to be read in is set aside and later ones still arrive; retry_set_aside also tries those again.", "local_write",
    syncInput, { type: "object" }, NOT_AI, undefined, "concurrent", { cost: "metered" }),
  sync_many: define<{ sources: FeedSourceFetched[] }>()("sync_many", "拉取多个来源", "Fetch new items from one or more sources now and apply current capture rules. Put every source to fetch in one call: the person approves the list once. Items already received are not duplicated. Each source answers for itself, so one that fails does not stop the others. retry_set_aside also tries again the messages of an account source that could not be read in.", "local_write",
    syncManyInput, closed({ sources: { type: "array", items: closed({ source_id: { type: "string" }, name: { type: "string" }, outcome: { type: "string", description: "completed, partial, or how it fell short." },
      created: { type: "integer", description: "How many items are new." }, error: { type: ["string", "null"], description: "Error code of what went wrong. Beside a completed outcome, the items came in and judging them by the capture rules did not finish." } }) } }), ["user", "agent"], undefined, "concurrent", { cost: "metered" }),
  // Each source records its own failure, so a wake that got as far as pulling is over whatever came of it.
  wake: define<{ outcome: FeedDuePullOutcome }>()("wake", "拉取到期来源", "平台到点叫醒 Feed 时拉取这一个来源，并把它的下一次往后排", "local_write",
    closed({ source_id: id, due_at: { type: "string", minLength: 1 } }, ["source_id", "due_at"]), closed({ outcome: { enum: ["completed", "failed", "skipped"] } }, ["outcome"]), ["plugin"], ["feed:read", "feed:write"], "concurrent", { cost: "metered" }),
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
  const fail = (label: string): never => { throw feedErrors.source_not_found(`No single source has the label ${JSON.stringify(label)} now; read feed.sources.list again. Nothing was fetched.`, { key: "feed.error.source-not-found" }); };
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
      return { source: await ports.sources(caller).update(source_id, patch) };
    }),
    bindWaiting(a.delete, async (input, caller) => ({ source: await removeFeedSource(ports.sources(caller), input.source_id, input.history_decision, ports.retire), history_decision: input.history_decision })),
    bindSource(a.schedule, (input, caller) => ({ source: ports.sources(caller).configureSchedule(input.source_id, input) })),
    bindSource(a.enabled, (input, caller) => ({ source: ports.sources(caller).setEnabled(input.source_id, input.enabled) })),
    bindSource(a.stop, (input, caller) => { ports.sources(caller).setEnabled(input.source_id, false); return { stopped: true as const }; }),
    bindSource(a.disconnect, (input, caller) => {
      if (!isAccountConnectorSyncKind(ports.feed().sources.get(board, input.source_id).sync_kind)) {
        throw feedErrors.source_invalid_state("Cannot disconnect a public source", { key: "feed.error.public-source-disconnect" });
      }
      return { source: ports.sources(caller).disconnect(input.source_id) };
    }),
    bindWaiting(a.sync, sync),
    bindWaiting(a.sync_many, async ({ sources, ...options }, caller) => {
      const followed = followedSourceLabels(ports.feed().sources.stored(board));
      // All of them are found before any is fetched: what was approved is this list, not the part of it that still makes sense.
      const asked = sources.map(label => followed.get(label) ?? fail(label));
      const fetched = new Array<FeedSourceFetched>(asked.length);
      let next = 0;
      // All of them come to rest before the call answers, also when it is refused: nothing of it goes on behind it.
      const settled = await Promise.allSettled(Array.from({ length: Math.min(SYNCS_AT_ONCE, asked.length) }, async () => {
        while (next < asked.length) {
          const index = next++, { source_id, name } = asked[index]!;
          await caller.beforeEffect();
          const before = ports.feed().sources.get(board, source_id);
          try {
            const { run, created } = await sync({ source_id, ...options }, caller);
            fetched[index] = { source_id, name, outcome: run.outcome ?? run.phase, created, error: run.error_code };
          } catch (error) {
            // The call itself, asked again, says whether it was refused, which ends it for every source. Anything else is this source's own answer,
            // a "forbidden" of its rule included, and what it had already brought in stays.
            caller.signal?.throwIfAborted();
            await caller.beforeEffect();
            const { error_code } = (error instanceof ActionError && isRecord(error.details) ? error.details : {}) as { error_code?: unknown };
            // Judging what waits comes after the fetch, and may meet another source's message: that one was fetched all the same.
            const now = ports.feed().sources.list(board).find(row => row.source_id === source_id), went = now && now.last_sync_at !== before.last_sync_at;
            fetched[index] = { source_id, name, outcome: went && now.last_outcome || "failed", created: now ? Math.max(0, now.item_count - before.item_count) : 0,
              error: typeof error_code === "string" ? error_code : errorCode(error) ?? "feed.source_sync_interrupted" };
          }
        }
      }));
      for (const one of settled) if (one.status === "rejected") throw one.reason;
      return { sources: fetched };
    }),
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
