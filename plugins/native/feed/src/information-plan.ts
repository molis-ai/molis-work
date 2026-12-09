import { randomBytes } from "node:crypto";
import { objectSchema, redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutCharacters, cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { ActionError, bindActionHandler, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials, instructed } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type { FeedApplication } from "./application.js";
import { FEED_PLUGIN_ID } from "./identity.js";
import { FEED_INFORMATION_PLAN } from "./prompts.js";
import { FEED_STAGE_INBOX_READ } from "./query-actions.js";

/** The data the prompt describes stays bounded: at most this many sources, recent items and open Inbox entries. */
const SOURCE_LIMIT = 20, ITEM_LIMIT = 20, INBOX_LIMIT = 20;
const ACTIVE = new Set(["open", "in_progress"]);
const text = { type: "string" };

interface PlanInput { prompt: string; selected_item_id?: string }
export type FeedInformationPlanAction =
  | { kind: "configure_filter"; source_id: string; sample_item_id: string; name: string; instructions: string }
  | { kind: "draft_pages"; entry_keys: string[]; title: string; instructions: string };
export interface FeedInformationPlan {
  message: string;
  action: FeedInformationPlanAction | null;
  context: { project_id: string; items: number; inbox: number };
}

/**
 * One confirmable proposal over this project's Feed and Inbox: a filtering rule for a source, or writing requirements for Inbox
 * entries (BL-b44-information-plan-to-feed). It only proposes; the page runs the confirmed action through Feed's and the
 * receiving plugin's own actions. It was the Host's `information.plan` (`system.information`), which named Feed's and Inbox's
 * actions and took Feed's shapes; Feed owns those shapes, so the plan is Feed's. Inbox is read through its public action.
 */
export const feedInformationPlanAction: ActionDefinition<PlanInput, FeedInformationPlan> = {
  capability_id: "feed.information.plan", operation: "query", action: {
    title: "起草信息处理方案", description: "根据当前项目的 Feed 与 Inbox 提出筛选或写作方案；不会执行方案中的操作",
    kind: "query", effect: "read", scope: "project", scheduling: "concurrent", execution: { cost: "metered" }, audiences: ["user"], permissions: ["feed:read", "inbox:read", "model:invoke"], subject_kinds: [],
    required_actions: [FEED_STAGE_INBOX_READ],
    input_schema: { type: "object", properties: { prompt: { type: "string", minLength: 1, maxLength: 4000 }, selected_item_id: { type: "string", maxLength: 200 } }, required: ["prompt"] },
    output_schema: objectSchema({ message: text, action: { anyOf: [{ type: "null" },
      objectSchema({ kind: { const: "configure_filter" }, source_id: text, sample_item_id: text, name: text, instructions: text }),
      objectSchema({ kind: { const: "draft_pages" }, entry_keys: { type: "array", items: text }, title: text, instructions: text }),
    ] }, context: objectSchema({ project_id: text, items: { type: "integer", minimum: 0 }, inbox: { type: "integer", minimum: 0 } }) }),
  },
};

export interface FeedInformationPlanPorts {
  readonly model: PluginModelClient | undefined;
  /** Inbox's entries of this project, read through its public action as the caller. */
  inboxEntries(caller: ActionExecutionContext): Promise<readonly AttentionEntryRecord[]>;
  /** The action directory's `check`, as the caller: would the target take this input (its own schema, its reach), without running it. */
  checkTarget?(reference: ActionReference, input: unknown): Promise<void>;
}

/** The action a `draft_pages` proposal is run through when the person confirms it; the proposal is checked against its own input. */
export const FEED_PLAN_DRAFT_TARGET: ActionReference = { capability_id: "inbox.pages.generate" };
/** A stand-in for the request id the page makes when it runs the proposal; only the rest of the input is being checked. */
const DRAFT_CHECK_REQUEST_ID = "feed-information-plan-check";

/** What the plan reads of this project: its sources, its most recent items, Inbox's entries, and an item's title by id. */
export interface FeedInformationPlanState {
  readonly sources: ReadonlyArray<{ readonly source_id: string; readonly name: string; readonly enabled: boolean }>;
  readonly items: ReadonlyArray<{ readonly item_id: string; readonly source_id?: string | null; readonly title: string; readonly summary?: string | null }>;
  readonly attention_entries: readonly Pick<AttentionEntryRecord, "entry_id" | "subject_type" | "subject_id" | "status">[];
  /** An open entry's item may be older than the recent ones; one that is gone has no title. */
  titleOf(itemId: string): string | undefined;
}

/**
 * The person's request and this project's state, bounded, as the data after Feed's registered instruction: at most 20 enabled
 * sources, 20 recent items and 20 open Inbox entries, with titles and source names cut to 200 whole characters (a cut never keeps half
 * of a two-unit character) and summaries to 1,000.
 */
export function feedInformationPlanContext(state: FeedInformationPlanState, projectId: string, input: PlanInput) {
  const recent = state.items.slice(0, ITEM_LIMIT);
  const open = state.attention_entries.filter(entry => entry.subject_type === "feed_item" && ACTIVE.has(entry.status)).slice(0, INBOX_LIMIT);
  const titleOf = (itemId: string) => recent.find(item => item.item_id === itemId)?.title ?? state.titleOf(itemId) ?? "";
  const items = recent.map(item => ({ id: item.item_id, source_id: item.source_id ?? "", title: cutCharacters(redactSecrets(item.title), 200), summary: cutHead(redactSecrets(item.summary ?? ""), 1000) }));
  // Feed's own entries, named by Inbox's key for them: that is what Inbox's writing action takes.
  const inbox = open.map(entry => ({ entry_key: attentionEntryKey({ owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: entry.entry_id }), item_id: entry.subject_id, title: cutCharacters(redactSecrets(titleOf(entry.subject_id)), 200) }));
  return { project_id: projectId, selected_item_id: items.some(item => item.id === input.selected_item_id) ? input.selected_item_id : null,
    sources: state.sources.filter(source => source.enabled).slice(0, SOURCE_LIMIT).map(source => ({ source_id: source.source_id, name: cutCharacters(redactSecrets(source.name), 200) })), items, inbox };
}

/** The instruction's data: the bounded state fenced as untrusted data, then the person's words. */
export const feedInformationPlanData = (context: ReturnType<typeof feedInformationPlanContext>, prompt: string): string =>
  [fencedMaterials(context, randomBytes(8).toString("hex")), `用户请求：${redactSecrets(prompt)}`].join("\n\n");

/**
 * The model's answer, held to what this project has. The answer is paid for, so it is never thrown away (spec slimming §5.4): what the
 * model said is shown, and only an action that is complete and names this project's own source, sample and open Inbox entries is offered
 * to run; any other action is dropped, and the person is told there is nothing to run directly.
 */
export function checkedFeedInformationPlan(reply: unknown, context: ReturnType<typeof feedInformationPlanContext>): FeedInformationPlan {
  const summary = { project_id: context.project_id, items: context.items.length, inbox: context.inbox.length };
  const parsed = reply !== null && typeof reply === "object" && !Array.isArray(reply) ? reply as { message?: unknown; action?: Record<string, unknown> | null } : {};
  const said = typeof parsed.message === "string" && parsed.message.trim() ? parsed.message : typeof reply === "string" && reply.trim() ? reply : "";
  const action = parsed.action;
  if (action == null && said) return { message: said, action: null, context: summary };
  const field = (key: string) => {
    const value = action?.[key];
    return typeof value === "string" && value.trim() ? value.trim() : null;
  };
  if (action?.kind === "configure_filter") {
    const source_id = field("source_id"), sample_item_id = field("sample_item_id"), name = field("name"), instructions = field("instructions");
    if (source_id && sample_item_id && name && instructions && context.sources.some(source => source.source_id === source_id)
      && context.items.some(item => item.id === sample_item_id && item.source_id === source_id)) {
      return { message: uiText.text("feed.information-plan.rule-ready"), action: { kind: "configure_filter", source_id, sample_item_id, name, instructions }, context: summary };
    }
  }
  if (action?.kind === "draft_pages") {
    const entry_keys = Array.isArray(action.entry_keys) ? [...new Set(action.entry_keys)] : [];
    const title = field("title"), instructions = field("instructions");
    if (title && instructions && entry_keys.length && entry_keys.every(key => typeof key === "string" && context.inbox.some(entry => entry.entry_key === key))) {
      return { message: uiText.text("feed.information-plan.writing-ready"), action: { kind: "draft_pages", entry_keys: entry_keys as string[], title, instructions }, context: summary };
    }
  }
  const nothing = uiText.text("feed.information-plan.no-runnable-action");
  return { message: said ? `${said}\n\n${nothing}` : nothing, action: null, context: summary };
}

export function createFeedInformationPlanHandler(feed: FeedApplication, projectId: string, ports: FeedInformationPlanPorts): ActionHandlerBinding {
  return bindActionHandler(feedInformationPlanAction, async (input, caller) => {
    const model = ports.model, state = model?.availability();
    if (!model || !state?.available) throw new ActionError("actions.connection_required", state && !state.available ? state.reason : uiText.text("feed.information-plan.connect-text-model"));
    const prompt = input.prompt.trim();
    if (!prompt) throw new ActionError("actions.input_invalid", uiText.text("feed.information-plan.prompt-required"));
    const attention_entries = await ports.inboxEntries(caller);
    const page = (extra: { limit: number; item_id?: string }) => feed.reads.page(projectId, { offset: 0, sort: "newest", status: "all", unread: false, ...extra });
    const context = feedInformationPlanContext({ sources: feed.sources.list(projectId), items: page({ limit: ITEM_LIMIT }), attention_entries,
      titleOf: item_id => page({ limit: 1, item_id })[0]?.title }, projectId, { ...input, prompt });
    const reply = await model.complete(instructed(FEED_INFORMATION_PLAN, feedInformationPlanData(context, prompt)), { output: "json", signal: caller.signal });
    await caller.beforeEffect();
    reply.validateResult();
    const plan = checkedFeedInformationPlan(reply.json_invalid ? reply.text : reply.value, context);
    // A writing proposal is offered to run only if Inbox's generation would take it as it is (a title or requirements longer than that
    // action allows, say); otherwise what the model said is still shown, with nothing to run directly. Its limits are Inbox's, not copied.
    if (plan.action?.kind === "draft_pages" && ports.checkTarget) {
      const { kind: _kind, ...draft } = plan.action;
      try { await ports.checkTarget(FEED_PLAN_DRAFT_TARGET, { request_id: DRAFT_CHECK_REQUEST_ID, ...draft }); }
      catch (error) {
        if (!(error instanceof ActionError)) throw error;
        return checkedFeedInformationPlan({ ...(reply.value as object), action: { kind: "not_runnable" } }, context);
      }
    }
    return plan;
  }, { availability: () => ports.model?.availability() ?? { available: false, code: "actions.connection_required", reason: uiText.text("feed.information-plan.connect-text-model") } });
}
