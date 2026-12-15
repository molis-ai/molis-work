import { objectSchema, redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { actionAvailabilityForCaller, ActionError, bindActionHandler, type ActionDefinition, type InferActionInput, type ActionExecutionContext, type ActionHandlerBinding, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type { FeedApplication } from "./application.js";
import { FEED_PAGE_SIZE } from "./contract/feed-page.js";
import { FEED_PLUGIN_ID } from "./identity.js";
import { FEED_STAGE_INBOX_READ } from "./query-actions.js";

const ACTIVE = new Set(["open", "in_progress"]);
const text = { type: "string" };

const planInput = { type: "object", properties: { prompt: { type: "string", minLength: 1 }, selected_item_id: { type: "string", maxLength: 200 } }, required: ["prompt"] } as const;
export type FeedInformationPlanAction =
  | { kind: "configure_filter"; source_id: string; sample_item_id: string; name: string; instructions: string }
  | { kind: "draft_pages"; entry_keys: string[]; title: string; instructions: string };
export interface FeedInformationPlan {
  message: string;
  action: FeedInformationPlanAction | null;
  json_invalid?: true;
  truncated?: true;
  notice?: string;
  context: { project_id: string; items: number; inbox: number };
}
type PlanReply = Pick<FeedInformationPlan, "message" | "action">;
const replyFields = { message: text, action: { anyOf: [
  { type: "null" },
  objectSchema({ kind: { enum: ["configure_filter"] }, source_id: text, sample_item_id: text, name: text, instructions: text }),
  objectSchema({ kind: { enum: ["draft_pages"] }, entry_keys: { type: "array", items: text }, title: text, instructions: text }),
] } };
const FEED_INFORMATION_PLAN_REPLY_SCHEMA = objectSchema(replyFields);

/**
 * One confirmable proposal over this project's Feed and Inbox: a filtering rule for a source, or writing requirements for Inbox
 * entries (BL-b44-information-plan-to-feed). It only proposes; the page runs the confirmed action through Feed's and the
 * receiving plugin's own actions. It was the Host's `information.plan` (`system.information`), which named Feed's and Inbox's
 * actions and took Feed's shapes; Feed owns those shapes, so the plan is Feed's. Inbox is read through its public action.
 */
export const feedInformationPlanAction: ActionDefinition<InferActionInput<typeof planInput>, FeedInformationPlan> = {
  capability_id: "feed.information.plan", operation: "query", action: {
    title: "起草信息处理方案", description: "根据当前项目的 Feed 与 Inbox 提出筛选或写作方案；不会执行方案中的操作",
    kind: "query", effect: "read", scope: "project", scheduling: "concurrent", execution: { cost: "metered" }, audiences: ["user"], permissions: ["feed:read", "inbox:read", "model:invoke"], subject_kinds: [],
    required_actions: [FEED_STAGE_INBOX_READ],
    input_schema: planInput,
    output_schema: objectSchema({ ...replyFields, json_invalid: { const: true }, truncated: { const: true }, notice: text,
      context: objectSchema({ project_id: text, items: { type: "integer", minimum: 0 }, inbox: { type: "integer", minimum: 0 } }) }, ["message", "action", "context"]),
    result_view: { summary: "Feed", title_pointer: "/notice", text_pointer: "/message", truncated_pointer: "/truncated" },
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

/** Feed sources, items in newest-first order, and this project’s Inbox entries. */
export interface FeedInformationPlanState {
  readonly sources: ReadonlyArray<{ readonly source_id: string; readonly name: string; readonly enabled: boolean }>;
  readonly items: ReadonlyArray<{ readonly item_id: string; readonly source_id?: string | null; readonly title: string; readonly summary?: string | null }>;
  readonly attention_entries: readonly Pick<AttentionEntryRecord, "entry_id" | "subject_type" | "subject_id" | "status">[];
}

/**
 * The person's request and this project's state as the data after Feed's registered instruction: enabled sources, items and open Inbox entries, each title, summary and source name whole (secrets redacted, C-02).
 */
export function feedInformationPlanContext(state: FeedInformationPlanState, projectId: string, input: InferActionInput<typeof planInput>) {
  const open = state.attention_entries.filter(entry => entry.subject_type === "feed_item" && ACTIVE.has(entry.status));
  const titles = new Map(state.items.map(item => [item.item_id, item.title]));
  const items = state.items.map(item => ({ id: item.item_id, source_id: item.source_id ?? "", title: redactSecrets(item.title), summary: redactSecrets(item.summary ?? "") }));
  // Feed's own entries, named by Inbox's key for them: that is what Inbox's writing action takes.
  const inbox = open.map(entry => ({ entry_key: attentionEntryKey({ owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: entry.entry_id }), item_id: entry.subject_id, title: redactSecrets(titles.get(entry.subject_id) ?? "") }));
  return { project_id: projectId, selected_item_id: items.some(item => item.id === input.selected_item_id) ? input.selected_item_id : null,
    sources: state.sources.filter(source => source.enabled).map(source => ({ source_id: source.source_id, name: redactSecrets(source.name) })), items, inbox };
}

/** The host fences project content separately from the person's request. */
export function feedInformationPlanPrompt(context: ReturnType<typeof feedInformationPlanContext>, prompt: string): PromptCall {
  return { prompt_id: "feed.information-plan", data: redactSecrets(prompt), materials: { source: "feed.information-plan", ...context } };
}

function planSummary(context: ReturnType<typeof feedInformationPlanContext>): FeedInformationPlan["context"] {
  return { project_id: context.project_id, items: context.items.length, inbox: context.inbox.length };
}

function noRunnableAction(message: string, context: FeedInformationPlan["context"]): FeedInformationPlan {
  const notice = uiText.text("feed.information-plan.no-runnable-action");
  return { message: message ? `${message}\n\n${notice}` : notice, action: null, context };
}

/**
 * The model's answer, held to what this project has. The answer is paid for, so it is never thrown away (spec slimming §5.4): what the
 * model said is shown, and only an action that is complete and names this project's own source, sample and open Inbox entries is offered
 * to run; any other action is dropped, and the person is told there is nothing to run directly.
 */
export function checkedFeedInformationPlan({ message, action }: PlanReply, context: ReturnType<typeof feedInformationPlanContext>): FeedInformationPlan {
  const summary = planSummary(context);
  if (action === null && message.trim()) return { message, action, context: summary };
  if (action?.kind === "configure_filter") {
    const source_id = action.source_id.trim(), sample_item_id = action.sample_item_id.trim(), name = action.name.trim(), instructions = action.instructions.trim();
    if (source_id && sample_item_id && name && instructions && context.sources.some(source => source.source_id === source_id)
      && context.items.some(item => item.id === sample_item_id && item.source_id === source_id)) {
      return { message: message.trim() ? message : uiText.text("feed.information-plan.rule-ready"), action: { kind: "configure_filter", source_id, sample_item_id, name, instructions }, context: summary };
    }
  }
  if (action?.kind === "draft_pages") {
    const entry_keys = [...new Set(action.entry_keys)];
    const title = action.title.trim(), instructions = action.instructions.trim();
    if (instructions && entry_keys.length && entry_keys.every(key => context.inbox.some(entry => entry.entry_key === key))) {
      return { message: message.trim() ? message : uiText.text("feed.information-plan.writing-ready"), action: { kind: "draft_pages", entry_keys, title, instructions }, context: summary };
    }
  }
  return noRunnableAction(message, summary);
}

export function createFeedInformationPlanHandler(feed: FeedApplication, projectId: string, ports: FeedInformationPlanPorts): ActionHandlerBinding {
  return bindActionHandler(feedInformationPlanAction, async (input, caller) => {
    const model = ports.model, state = model?.availability();
    if (!model || !state?.available) throw new ActionError("actions.connection_required", state && !state.available ? state.reason : uiText.text("feed.information-plan.connect-text-model"));
    const prompt = input.prompt.trim();
    if (!prompt) throw new ActionError("actions.input_invalid", uiText.text("feed.information-plan.prompt-required"));
    const attention_entries = await ports.inboxEntries(caller);
    const items = [];
    let cursor: string | null = null;
    do {
      const page = feed.reads.messagePage(projectId, { limit: FEED_PAGE_SIZE, offset: 0, sort: "newest", cursor });
      items.push(...page.items);
      cursor = page.next_cursor;
    } while (cursor);
    const context = feedInformationPlanContext({ sources: feed.sources.list(projectId), items, attention_entries }, projectId, { ...input, prompt });
    const reply = await model.complete(feedInformationPlanPrompt(context, prompt), {
      output: { schema: FEED_INFORMATION_PLAN_REPLY_SCHEMA, name: "feed_information_plan" }, signal: caller.signal,
    });
    await caller.beforeEffect();
    reply.validateResult();
    if (reply.json_invalid || reply.truncated) {
      // The platform supplies the cut-short note. Keep the format explanation separate from the paid text.
      return { message: reply.text, action: null, context: planSummary(context),
        ...(reply.json_invalid ? { json_invalid: reply.json_invalid } : {}),
        ...(reply.truncated ? { truncated: reply.truncated } : { notice: uiText.text("feed.information-plan.invalid-structure") }) };
    }
    const answer = reply.value as PlanReply;
    let plan = checkedFeedInformationPlan(answer, context);
    // A writing proposal is offered to run only if Inbox's generation would take it as it is (the directory refuses a target this caller
    // cannot reach or an input its schema rejects); otherwise what the model said is still shown, with nothing to run directly. Its rules
    // are Inbox's, not copied.
    if (plan.action?.kind === "draft_pages" && ports.checkTarget) {
      const { kind: _kind, ...draft } = plan.action;
      try { await ports.checkTarget(FEED_PLAN_DRAFT_TARGET, { request_id: DRAFT_CHECK_REQUEST_ID, ...draft }); }
      catch (error) {
        if (!(error instanceof ActionError)) throw error;
        plan = noRunnableAction(answer.message, plan.context);
      }
      // A directory check can outlive the call or its model binding, even when the target refuses it.
      caller.signal?.throwIfAborted();
      await caller.beforeEffect();
      reply.validateResult();
    }
    return plan;
  }, { availability: caller => actionAvailabilityForCaller(caller, ports.model?.availability() ?? { available: false, code: "actions.connection_required", reason: uiText.text("feed.information-plan.connect-text-model") }) });
}
