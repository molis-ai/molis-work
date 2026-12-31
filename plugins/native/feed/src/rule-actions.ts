import { objectSchema as object, createActionDefinition, type ActionShape, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginRequestReader, PluginRequestWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { cursorSchema, keyedPage, pageFields, createRuleInput, id, reference, ruleFields, text, type FeedOutRuleWrite } from "./page-schema.js";
import { FEED_CAPTURE_USE_ID } from "./constants.js";
import { feedCaptureContent } from "./judgments.js";
import { bindActionHandler, defineJudgmentSlotActions, type JudgmentSlotChange, type JudgmentSlots, type JudgmentUseResult, retainActionAuthority, ActionError, type ActionCallContext, type ActionExecutionContext, type ActionReference, type ActionDefinition, type ActionHandlerBinding, type InferActionInput, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedApplication } from "./application.js";
import type { FeedOutRuleRecord } from "./projection.js";
import type { FeedHydrate } from "./helpers.js";
import { feedErrors } from "./contract/feed.js";
import { feedOutRuleMatches } from "./out-rules.js";

const rule = { type: "object", properties: { ...ruleFields, project_id: id, rule_id: id, created_at: text, updated_at: text, revision: id },
  required: ["project_id", "rule_id", "name", "match", "enabled", "judgment", "admission", "revision", "created_at", "updated_at"] };
const result = { type: "object", properties: { rule }, required: ["rule"] };
type RuleUndo = Pick<ActionDefinition["action"], "undo" | "nothing_to_undo">;
/** Takes the rule as it was, and the revision the change made (none where it deleted the rule). */
const RESTORE = "feed.rules.restore";
const define = <O>() => <const S extends ActionSchema>(suffix: string, title: string, description: string, input_schema: S, output_schema: ActionSchema, shape: ActionShape = "query", permissions?: string[], execution?: ActionDefinition["action"]["execution"], undo: RuleUndo = {}) => {
  return createActionDefinition<InferActionInput<S>, O>(`feed.rules.${suffix}`, shape, {
    title, description, ...(execution ? { execution } : {}), ...undo, kind: shape === "query" ? "query" : "operation", audiences: ["user", "agent", "workflow", "mcp"],
    permissions: permissions ?? (shape === "query" ? ["feed:read"] : ["feed:read", "feed:write"]), subject_kinds: ["feed_item", "source"], input_schema, output_schema,
    // They keep or try a rule, which is neither an item nor a source. `evaluate` goes through several items at once.
    ...(shape === "query" ? {} : { result_subject: false as const }),
    ...(["evaluate", "preview-judgment"].includes(suffix) ? { scheduling: "concurrent" as const } : {}),
  });
};
export interface FeedJudgmentChoice { reference: ActionReference; title: string; available: boolean; reason?: string }
/** A capture rule that judges, and whether its judgment can answer now. */
export interface FeedRuleJudgmentState { rule_id: string; enabled: boolean; available: boolean; code: string | null; text_key?: string; text_args?: TextArgs }
export interface FeedJudgmentCatalog { choices: FeedJudgmentChoice[]; uses: readonly FeedRuleJudgmentState[] }
interface FeedCaptureRecommendations { recommendations: { item_id: string; suggested_behavior_ids: string[] }[] }
/** The slots after a change, the rule as it was before, and the revision the change made. */
export interface FeedSlotChanged extends JudgmentSlots { readonly before: FeedOutRuleRecord; readonly revision: string }
export interface FeedRulePreview { samples: { item_id: string; title: string; matched: boolean; input: string }[] }
/** Where Feed uses a judgment, for the page where rules are written: every capture rule is one place. */
const slotActions = defineJudgmentSlotActions({ use_id: FEED_CAPTURE_USE_ID, subject_kinds: ["feed_item"] },
  { capability_id: "feed.rules.slots", title: "捕捉规则用判断的地方", description: "List this project's capture rules and the judgment rule each one uses.", permissions: ["feed:read"] },
  { capability_id: "feed.rules.slots.change", title: "捕捉规则用哪条判断规则", description: "Use a judgment rule in a capture rule, or turn that capture rule off. Existing messages are not judged again.", permissions: ["feed:read", "feed:write"], scheduling: "concurrent" });

export const feedRuleActions = {
  recommendations: define<Page<FeedCaptureRecommendations["recommendations"][number]>>()("recommendations", "查看捕捉建议", "List currently valid capture suggestions, one page at a time.", object({ ...pageFields, item_ids: { type: "array", items: id } }, []), object({ items: { type: "array", items: object({ item_id: id, suggested_behavior_ids: { type: "array", items: text } }, ["item_id", "suggested_behavior_ids"]) }, next_cursor: cursorSchema }, ["items", "next_cursor"])),
  judgments: define<Page<FeedJudgmentChoice> & Pick<FeedJudgmentCatalog, "uses">>()("judgments", "查看捕捉判断能力", "List the judgment rules a capture rule can use and the state of the ones in use, one page at a time.", object(pageFields, []), { type: "object", properties: {
    items: { type: "array", items: object({ reference, title: text, available: { type: "boolean" }, reason: text }, ["reference", "title", "available"]) }, next_cursor: cursorSchema, uses: { type: "array", items: { type: "object" } },
  }, required: ["items", "next_cursor", "uses"] }),
  previewJudgment: define<JudgmentUseResult>()("preview-judgment", "预览捕捉判断", "Try a compatible judgment function on one original item. Do not save the result or add anything to Inbox.", object({ judgment: reference, item_id: id }, ["judgment", "item_id"]),
    { type: "object", properties: { status: { enum: ["ok", "needs_review"] }, suggested_behavior_ids: { type: "array", items: text } }, required: ["status", "suggested_behavior_ids"] }, "local_write", ["feed:read", "model:invoke"], { cost: "metered" }, { nothing_to_undo: true }),
  list: withResultItems(define<Page<FeedOutRuleRecord>>()("list", "查看捕捉规则", "List capture rules with original function references, or check your save by request_id.", object({ ...pageFields, request_id: id }, []), object({ items: { type: "array", items: rule }, next_cursor: cursorSchema }, ["items", "next_cursor"])), { list: "items", id: "rule_id", title: "name" }),
  create: define<{ rule: FeedOutRuleRecord }>()("create", "创建捕捉规则", "Save a capture rule for this project. Existing items are not processed. Reuse request_id only to retry the same submission.", createRuleInput, result, "local_write", undefined, undefined,
    { undo: { capability_id: "feed.rules.delete", input: { rule_id: "rule.rule_id", revision: "rule.revision" } } }),
  update: define<{ rule: FeedOutRuleRecord; before: FeedOutRuleRecord }>()("update", "修改捕捉规则", "Change the existing rule in this project without copying it or reprocessing items.", object({ rule_id: id, patch: object(ruleFields, []) }, ["rule_id", "patch"]),
    { type: "object", properties: { rule, before: rule }, required: ["rule", "before"] }, "local_write", undefined, undefined, { undo: { capability_id: RESTORE, input: { rule: "before", revision: "rule.revision" } } }),
  delete: define<{ rule: FeedOutRuleRecord }>()("delete", "删除捕捉规则", "Delete this project's rule and its binding. Keep captured material and past judgments. With revision, refuse a rule that has changed since that revision.", object({ rule_id: id, revision: id }, ["rule_id"]), result, "local_write", undefined, undefined,
    { undo: { capability_id: RESTORE, input: { rule: "rule" } } }),
  restore: define<{ rule: FeedOutRuleRecord }>()("restore", "撤销规则改动", "Undo one change of a capture rule. Pass the rule as it was and the revision the change made, or no revision for a deleted rule. Existing items are not processed. Refused if the rule changed since.", object({ rule, revision: id }, ["rule"]), result, "local_write"),
  evaluate: define<{ evaluated: number }>()("evaluate", "处理已有消息", "Apply enabled capture rules to the selected messages and save the results. This may call a paid model or add messages to Inbox.", object({ item_ids: { type: "array", minItems: 1, items: id } }, ["item_ids"]), object({ evaluated: { type: "integer", minimum: 0 } }, ["evaluated"]), "local_write", ["feed:read", "feed:write", "inbox:write", "model:invoke"], { cost: "metered" }),
  preview: define<FeedRulePreview>()("preview", "预览关键词命中", "Check keyword matches for the five newest messages from this source and return their judgment inputs with secrets redacted. No model calls, Inbox writes or saved artifacts.", object({ source_id: id, contains: { type: "string" } }, ["source_id"]), {
    type: "object", properties: { samples: { type: "array", items: { type: "object", properties: { item_id: id, title: text, matched: { type: "boolean" }, input: text }, required: ["item_id", "title", "matched", "input"] } } }, required: ["samples"],
  }),
  slots: slotActions.slots,
  changeSlot: { ...slotActions.change, action: { ...slotActions.change.action, undo: { capability_id: RESTORE, input: { rule: "before", revision: "revision" } },
    output_schema: { ...slotActions.change.action.output_schema, properties: { ...slotActions.change.action.output_schema!.properties as object, before: rule, revision: id } } } },
} as const;

export interface FeedRuleJudgmentSelection {
  validate(reference: ActionReference): Promise<ActionReference>;
  catalog(caller: ActionCallContext): Promise<FeedJudgmentCatalog>;
  recommendations(itemIds?: ReadonlySet<string>): Promise<FeedCaptureRecommendations>;
  preview(reference: ActionReference, content: string): Promise<JudgmentUseResult>;
  slots(caller: ActionCallContext): JudgmentSlots;
  changeSlot(change: JudgmentSlotChange, caller: ActionExecutionContext): Promise<FeedSlotChanged>;
}
const CREATE_RULE = "feed.rules.create";
const receiptKey = (caller: ActionCallContext, id: string) => JSON.stringify([caller.actor_id, id]);
type RuleReceipt = Pick<FeedOutRuleRecord, "rule_id" | "revision">;

/**
 * A rule is saved after its judgment has been chosen, which waits (for the judgment directory). A Runtime Feed writes that as a
 * commit of the call's own, made after the wait; the Host's write is the transaction it is already in, so it only asks the caller again.
 */
type FeedRuleCommit = <T>(caller: ActionExecutionContext, body: (requests?: PluginRequestWriter) => T) => Promise<T>;

export function createFeedRuleHandlers(feed: FeedApplication, projectId: string, hydrate: FeedHydrate, judgments?: FeedRuleJudgmentSelection, commit?: FeedRuleCommit, journal?: PluginRequestReader): ActionHandlerBinding[] {
  const recordedRule = ({ rule_id, revision }: RuleReceipt) => {
    const saved = feed.outRules.get(projectId, rule_id);
    if (saved.revision !== revision) throw feedErrors.revision_conflict("Capture rule changed after creation", { key: "feed.error.rule-changed" });
    return saved;
  };
  const unavailable = () => new ActionError("actions.service_unavailable", "Missing capture request journal", { text_key: "common.error.unavailable" });
  // Automatic admission writes to Inbox, so a save that makes or keeps it on through a change of its own needs `inbox:write`.
  const checkAdmission = (next: FeedOutRuleRecord, patch: Partial<FeedOutRuleWrite>, caller: ActionCallContext, current?: FeedOutRuleRecord) => {
    if (next.enabled && next.admission === "inbox" && (!current || "judgment" in patch || "match" in patch || "admission" in patch || patch.enabled === true)
      && !caller.permissions.includes("inbox:write")) throw new ActionError("actions.forbidden", "Automatic admission requires inbox:write", { text_key: "feed.error.admission-permission" });
  };
  // A judgment is checked against the action directory when it is given, and when a rule using it is turned on.
  const needsCheck = (next: FeedOutRuleRecord, patch: Partial<FeedOutRuleWrite>, current?: FeedOutRuleRecord) =>
    Boolean(next.judgment) && ("judgment" in patch || (next.enabled && !current?.enabled));
  const select = async (next: FeedOutRuleRecord, patch: Partial<FeedOutRuleWrite>, caller: ActionCallContext, current?: FeedOutRuleRecord) => {
    checkAdmission(next, patch, caller, current);
    if (needsCheck(next, patch, current)) {
      if (!judgments) throw new ActionError("actions.binding_invalid", "Judgment selection is unavailable", { text_key: "feed.rule-authoring.original-judgment-capability-unavailable-choose-again" });
      next.judgment = await judgments.validate(next.judgment!);
    }
    return next;
  };
  const write = async <T>(caller: ActionExecutionContext, body: (requests?: PluginRequestWriter) => T): Promise<T> => {
    if (commit) return commit(caller, body);
    await caller.beforeEffect();
    return body();
  };
  const checkSource = (sourceId?: string) => {
    if (sourceId?.trim() && !feed.sources.list(projectId).some(source => source.source_id === sourceId.trim())) {
      throw feedErrors.invalid_transition("Capture rule source is outside this project", { key: "feed.error.rule-project-source" });
    }
  };
  return [
    bindActionHandler(feedRuleActions.recommendations, async (request) => {
      const current = await judgments?.recommendations(request.item_ids && new Set(request.item_ids));
      return keyedPage(current?.recommendations ?? [], request, row => row.item_id);
    }),
    bindActionHandler(feedRuleActions.judgments, async (request, caller) => {
      const catalog = await judgments?.catalog(caller);
      return { ...keyedPage(catalog?.choices ?? [], request, ({ reference: ref }) => JSON.stringify([ref.provider_id, ref.capability_id])), uses: catalog?.uses ?? [] };
    }),
    // Not `async`: precondition checks and read run synchronously before awaiting hydration and preview.
    bindActionHandler(feedRuleActions.previewJudgment, args => {
      if (!judgments) throw new ActionError("actions.service_unavailable", "Capture judgment service is missing", { text_key: "common.error.not-found" });
      const item = feed.getFeedItem(projectId, args.item_id);
      return Promise.resolve(hydrate(item)).then(hydrated => judgments.preview(args.judgment, feedCaptureContent(hydrated)));
    }),
    bindActionHandler(feedRuleActions.list, (request, caller) => {
      if (!request.request_id) return feed.outRules.page(projectId, request);
      if (!journal) throw unavailable();
      const receipt = journal.done<RuleReceipt>(CREATE_RULE, receiptKey(caller, request.request_id));
      return keyedPage(receipt ? [recordedRule(receipt.value)] : [], request, row => row.rule_id);
    }),
    bindActionHandler(feedRuleActions.create, async (args, caller) => {
      checkSource(args.match.source_id);
      const next = await select(feed.outRules.prepareCreate(projectId, args), args, caller);
      return { rule: await write(caller, requests => {
        if (!args.request_id) return feed.outRules.saveCreate(next);
        if (!requests) throw unavailable();
        const { value, again } = requests.once({ operation: CREATE_RULE, key: receiptKey(caller, args.request_id), input: args }, () => {
          const { rule_id, revision } = feed.outRules.saveCreate(next);
          return { rule_id, revision };
        });
        return again ? recordedRule(value) : next;
      }) };
    }),
    bindActionHandler(feedRuleActions.update, async (args, caller) => {
      checkSource(args.patch.match?.source_id);
      const read = () => feed.outRules.list(projectId).find(rule => rule.rule_id === args.rule_id);
      const before = feed.outRules.prepareUpdate(projectId, args.rule_id, args.patch);
      const asked = before.judgment, first = read(), checkedAsked = needsCheck(before, args.patch, first);
      const checked = await select(before, args.patch, caller, first);
      // On this machine the last save wins (spec slimming §5.8), and only for the fields this save gives: the rule is read again after the
      // judgment was checked, so a field edited elsewhere during that wait is kept, not overwritten by the copy read before it. What is
      // written is checked again as written: automatic admission still needs `inbox:write`, and a judgment that is turned on is the one
      // checked above (a different one put on the rule meanwhile is not turned on unchecked).
      return await write(caller, () => {
        const current = feed.outRules.get(projectId, args.rule_id), next = feed.outRules.prepareUpdate(projectId, args.rule_id, args.patch);
        checkAdmission(next, args.patch, caller, current);
        if ("judgment" in args.patch) next.judgment = checked.judgment;
        else if (needsCheck(next, args.patch, current)) {
          if (!checkedAsked || JSON.stringify(next.judgment) !== JSON.stringify(asked)) throw new ActionError("actions.binding_changed", "Capture judgment changed during save", { text_key: "feed.error.judgment-changed" });
          next.judgment = checked.judgment;
        }
        return { rule: feed.outRules.saveUpdate(next), before: current };
      });
    }),
    bindActionHandler(feedRuleActions.slots, (_input, caller) => judgments?.slots(caller) ?? { use_id: FEED_CAPTURE_USE_ID, slots: [] }),
    bindActionHandler(feedRuleActions.changeSlot, async (change, caller) => {
      if (!judgments) throw new ActionError("actions.service_unavailable", "Capture judgment service is missing", { text_key: "common.error.unavailable" });
      return judgments.changeSlot(change, caller);
    }),
    bindActionHandler(feedRuleActions.delete, args => ({ rule: feed.outRules.delete(projectId, args.rule_id, args.revision) })),
    bindActionHandler(feedRuleActions.restore, async (args, caller) => {
      const before = await select({ ...args.rule as FeedOutRuleRecord, project_id: projectId }, {}, caller);
      return { rule: await write(caller, () => feed.outRules.restore(before, args.revision)) };
    }),
    bindActionHandler(feedRuleActions.evaluate, (args, caller) => feed.evaluateItems(projectId, args.item_ids, retainActionAuthority(caller, feedRuleActions.evaluate, caller.beforeEffect))),
    bindActionHandler(feedRuleActions.preview, async args => {
      if (!feed.sources.list(projectId).some(source => source.source_id === args.source_id)) throw feedErrors.invalid_transition("Capture rule source is outside this project", { key: "feed.error.rule-project-source" });
      const rule: FeedOutRuleRecord = { project_id: projectId, rule_id: "preview", name: "preview", enabled: true,
        match: { source_id: args.source_id, contains: args.contains?.trim() ?? "" }, judgment: null, revision: "preview", admission: "suggest", created_at: "", updated_at: "" };
      return { samples: await Promise.all(feed.reads.page(projectId, { source_id: args.source_id, limit: 5, offset: 0 }).map(async item => {
          const original = await hydrate(feed.getFeedItem(projectId, item.item_id));
          return { item_id: original.item_id, title: original.title, matched: feedOutRuleMatches(rule, original),
            input: feedCaptureContent(original) };
        })) };
    }),
  ];
}
