import { objectSchema, createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { cursorSchema, keyedPage, pageFields } from "./pagination.js";
import { feedCaptureContent } from "./scenes.js";
import { bindActionHandler as bind, retainActionAuthority, ActionError, type ActionCallContext, type ActionExecutionContext, type ActionReference, type ActionSceneUsage, type ActionDefinition, type ActionHandlerBinding, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedApplication } from "./application.js";
import type { FeedOutRuleRecord } from "./projection.js";
import type { FeedHydrate } from "./item-hydration.js";
import { feedErrors } from "./contract/feed.js";
import { feedOutRuleMatches, type FeedOutRuleWrite } from "./out-rules.js";

const text = { type: "string" };
const id = { type: "string", minLength: 1 };
const match = { type: "object", properties: { contains: { type: "string" }, source_id: text, source_kind: text } };
const reference = { type: "object", properties: { capability_id: id, version: { type: "integer", minimum: 1 }, provider_id: id }, required: ["capability_id", "version", "provider_id"] };
const fields = { name: { type: "string", minLength: 1 }, match, enabled: { type: "boolean" },
  judgment: { anyOf: [reference, { type: "null" }] }, admission: { enum: ["suggest", "inbox"] } };
const rule = { type: "object", properties: { ...fields, project_id: id, rule_id: id, created_at: text, updated_at: text, revision: id },
  required: ["project_id", "rule_id", "name", "match", "enabled", "judgment", "admission", "revision", "created_at", "updated_at"] };
const object = (properties: Record<string, unknown>, required: string[] = []): ActionSchema => objectSchema(properties, required);
const result = { type: "object", properties: { rule }, required: ["rule"] };
function define<I, O>(suffix: string, version: number, title: string, description: string, input_schema: ActionSchema, output_schema: ActionSchema, shape: ActionShape = "query", permissions?: string[], execution?: ActionDefinition["action"]["execution"]): ActionDefinition<I, O> {
  return createActionDefinition<I, O>(`feed.rules.${suffix}`, shape, {
    title, description, ...(execution ? { execution } : {}), kind: shape === "query" ? "query" : "operation", audiences: ["user", "agent", "workflow", "mcp"],
    permissions: permissions ?? (shape === "query" ? ["feed:read"] : ["feed:read", "feed:write"]), subject_kinds: ["feed_item", "source"], input_schema, output_schema,
    ...(["evaluate", "preview-judgment"].includes(suffix) ? { scheduling: "concurrent" as const } : {}),
  }, version);
}
export interface FeedJudgmentChoice { reference: ActionReference; title: string; available: boolean; reason?: string }
export interface FeedJudgmentCatalog { choices: FeedJudgmentChoice[]; usages: readonly ActionSceneUsage[] }
interface FeedCaptureRecommendations { recommendations: { item_id: string; suggested_behavior_ids: string[] }[] }
export interface FeedRulePreview { samples: { item_id: string; title: string; matched: boolean; input: string }[] }
export const feedRuleActions = {
  recommendations: define<PageRequest & { item_ids?: readonly string[] }, Page<FeedCaptureRecommendations["recommendations"][number]>>("recommendations", 1, "查看捕捉建议", "分页返回当前仍然有效的捕捉建议", object({ ...pageFields, item_ids: { type: "array", items: id } }), object({ items: { type: "array", items: object({ item_id: id, suggested_behavior_ids: { type: "array", items: text } }, ["item_id", "suggested_behavior_ids"]) }, next_cursor: cursorSchema }, ["items", "next_cursor"])),
  judgments: define<PageRequest, Page<FeedJudgmentChoice> & Pick<FeedJudgmentCatalog, "usages">>("judgments", 1, "查看捕捉判断能力", "分页读取当前授权目录中的判断能力，并附带场景的绑定。", object(pageFields), { type: "object", properties: {
    items: { type: "array", items: object({ reference, title: text, available: { type: "boolean" }, reason: text }, ["reference", "title", "available"]) }, next_cursor: cursorSchema, usages: { type: "array", items: { type: "object" } },
  }, required: ["items", "next_cursor", "usages"] }),
  previewJudgment: define<{ judgment: ActionReference; item_id: string }, { status: "ok" | "needs_review"; suggested_behavior_ids: string[] }>("preview-judgment", 1, "预览捕捉判断", "对一条原消息试跑兼容判断能力，不保存捕捉结果或加入 Inbox。", object({ judgment: reference, item_id: id }, ["judgment", "item_id"]),
    { type: "object", properties: { status: { enum: ["ok", "needs_review"] }, suggested_behavior_ids: { type: "array", items: text } }, required: ["status", "suggested_behavior_ids"] }, "local_write", ["feed:read", "model:invoke"], { cost: "metered" }),
  list: define<PageRequest, Page<FeedOutRuleRecord>>("list", 1, "查看捕捉规则", "分页读取当前项目的 Feed 捕捉规则与原函数引用。", object(pageFields), object({ items: { type: "array", items: rule }, next_cursor: cursorSchema }, ["items", "next_cursor"])),
  create: define<FeedOutRuleWrite, { rule: FeedOutRuleRecord }>("create", 1, "创建捕捉规则", "保存当前项目的捕捉条件；不会处理已经存在的消息。", object(fields, ["name", "match"]), result, "local_write"),
  update: define<{ rule_id: string; patch: Partial<FeedOutRuleWrite> }, { rule: FeedOutRuleRecord }>("update", 1, "修改捕捉规则", "修改当前项目的原规则；不复制规则或自动重新处理消息。", object({ rule_id: id, patch: object(fields) }, ["rule_id", "patch"]), result, "local_write"),
  delete: define<{ rule_id: string }, { rule: FeedOutRuleRecord }>("delete", 1, "删除捕捉规则", "删除当前项目指定规则及其绑定；保留已捕捉材料和判断历史。", object({ rule_id: id }, ["rule_id"]), result, "local_write"),
  evaluate: define<{ item_ids: string[] }, { evaluated: number }>("evaluate", 1, "处理已有消息", "按当前捕捉规则处理指定消息并保存真实判断结果。", object({ item_ids: { type: "array", minItems: 1, maxItems: 20, items: id } }, ["item_ids"]), object({ evaluated: { type: "integer", minimum: 0 } }, ["evaluated"]), "local_write", ["feed:read", "feed:write", "inbox:write", "model:invoke"], { cost: "metered" }),
  preview: define<{ source_id: string; contains?: string }, FeedRulePreview>("preview", 1, "预览关键词命中", "只读取当前来源最近五条消息，展示关键词是否命中及原文；不会运行模型、写入 Inbox 或生成成果。", object({ source_id: id, contains: { type: "string" } }, ["source_id"]), {
    type: "object", properties: { samples: { type: "array", items: { type: "object", properties: { item_id: id, title: text, matched: { type: "boolean" }, input: text }, required: ["item_id", "title", "matched", "input"] } } }, required: ["samples"],
  }),
} as const;

export interface FeedRuleJudgmentSelection {
  validate(reference: ActionReference, caller: ActionCallContext): Promise<ActionReference>;
  catalog(caller: ActionCallContext): Promise<FeedJudgmentCatalog>;
  recommendations(caller: ActionCallContext, itemIds?: ReadonlySet<string>): Promise<FeedCaptureRecommendations>;
  preview(reference: ActionReference, content: string, caller: ActionCallContext): Promise<{ status: "ok" | "needs_review"; suggested_behavior_ids: string[] }>;
}
/**
 * A rule is saved after its judgment has been chosen, which waits (for the scene and the action directory). A Runtime Feed writes that as a
 * commit of the call's own, made after the wait; the Host's write is the transaction it is already in, so it only asks the caller again.
 */
export type FeedRuleCommit = <T>(caller: ActionExecutionContext, body: () => T) => Promise<T>;

export function createFeedRuleHandlers(feed: FeedApplication, projectId: string, hydrate: FeedHydrate, judgments?: FeedRuleJudgmentSelection, commit?: FeedRuleCommit): ActionHandlerBinding[] {
  // Automatic admission writes to Inbox, so a save that makes or keeps it on through a change of its own needs `inbox:write`.
  const checkAdmission = (next: FeedOutRuleRecord, patch: Partial<FeedOutRuleWrite>, caller: ActionCallContext, current?: FeedOutRuleRecord) => {
    if (next.enabled && next.admission === "inbox" && (!current || "judgment" in patch || "match" in patch || "admission" in patch || patch.enabled === true)
      && !caller.permissions.includes("inbox:write")) throw new ActionError("actions.forbidden", "启用自动入箱需要 Inbox 写入权限");
  };
  // A judgment is checked against the action directory when it is given, and when a rule using it is turned on.
  const needsCheck = (next: FeedOutRuleRecord, patch: Partial<FeedOutRuleWrite>, current?: FeedOutRuleRecord) =>
    Boolean(next.judgment) && ("judgment" in patch || (next.enabled && !current?.enabled));
  const select = async (next: FeedOutRuleRecord, patch: Partial<FeedOutRuleWrite>, caller: ActionCallContext, current?: FeedOutRuleRecord) => {
    checkAdmission(next, patch, caller, current);
    if (needsCheck(next, patch, current)) {
      if (!judgments) throw new ActionError("actions.binding_invalid", "判断能力不可用，请重新选择");
      next.judgment = await judgments.validate(next.judgment!, caller);
    }
    return next;
  };
  const write = async <T>(caller: ActionExecutionContext, body: () => T): Promise<T> => {
    if (commit) return commit(caller, body);
    await caller.beforeEffect();
    return body();
  };
  const checkSource = (sourceId?: string) => {
    if (sourceId?.trim() && !feed.sources.list(projectId).some(source => source.source_id === sourceId.trim())) {
      throw feedErrors.invalid_transition("请选择当前项目的来源");
    }
  };
  return [
    bind(feedRuleActions.recommendations, async (request, caller) => {
      const current = await judgments?.recommendations(caller, request.item_ids && new Set(request.item_ids));
      return keyedPage(current?.recommendations ?? [], request, row => row.item_id);
    }),
    bind(feedRuleActions.judgments, async (request, caller) => {
      const catalog = await judgments?.catalog(caller);
      return { ...keyedPage(catalog?.choices ?? [], request, ({ reference: ref }) => JSON.stringify([ref.provider_id, ref.capability_id, ref.version])), usages: catalog?.usages ?? [] };
    }),
    // Not `async`: precondition checks and read run synchronously before awaiting hydration and preview.
    bind(feedRuleActions.previewJudgment, (args, caller) => {
      if (!judgments) throw new ActionError("actions.scene_missing", "捕捉判断服务未连接");
      const item = feed.getFeedItem(projectId, args.item_id);
      return Promise.resolve(hydrate(item)).then(hydrated => judgments.preview(args.judgment, feedCaptureContent(hydrated), caller));
    }),
    bind(feedRuleActions.list, request => feed.outRules.page(projectId, request)),
    bind(feedRuleActions.create, async (args, caller) => {
      checkSource(args.match.source_id);
      const next = await select(feed.outRules.prepareCreate(projectId, args), args, caller);
      return { rule: await write(caller, () => feed.outRules.saveCreate(next)) };
    }),
    bind(feedRuleActions.update, async (args, caller) => {
      checkSource(args.patch.match?.source_id);
      const read = () => feed.outRules.list(projectId).find(rule => rule.rule_id === args.rule_id);
      const before = feed.outRules.prepareUpdate(projectId, args.rule_id, args.patch);
      const asked = before.judgment, first = read(), checkedAsked = needsCheck(before, args.patch, first);
      const checked = await select(before, args.patch, caller, first);
      // On this machine the last save wins (spec slimming §5.8), and only for the fields this save gives: the rule is read again after the
      // judgment was checked, so a field edited elsewhere during that wait is kept, not overwritten by the copy read before it. What is
      // written is checked again as written: automatic admission still needs `inbox:write`, and a judgment that is turned on is the one
      // checked above (a different one put on the rule meanwhile is not turned on unchecked).
      return { rule: await write(caller, () => {
        const current = read(), next = feed.outRules.prepareUpdate(projectId, args.rule_id, args.patch);
        checkAdmission(next, args.patch, caller, current);
        if ("judgment" in args.patch) next.judgment = checked.judgment;
        else if (needsCheck(next, args.patch, current)) {
          if (!checkedAsked || JSON.stringify(next.judgment) !== JSON.stringify(asked)) throw new ActionError("actions.binding_changed", "捕捉判断在保存期间被改了，请再启用一次");
          next.judgment = checked.judgment;
        }
        return feed.outRules.saveUpdate(next);
      }) };
    }),
    bind(feedRuleActions.delete, args => ({ rule: feed.outRules.delete(projectId, args.rule_id) })),
    bind(feedRuleActions.evaluate, (args, caller) => feed.evaluateItems(projectId, args.item_ids, retainActionAuthority(caller, feedRuleActions.evaluate, caller.beforeEffect))),
    bind(feedRuleActions.preview, async args => {
      if (!feed.sources.list(projectId).some(source => source.source_id === args.source_id)) throw feedErrors.invalid_transition("请选择当前项目的来源");
      const rule: FeedOutRuleRecord = { project_id: projectId, rule_id: "preview", name: "preview", enabled: true,
        match: { source_id: args.source_id, contains: args.contains?.trim() ?? "" }, judgment: null, revision: "preview", admission: "suggest", created_at: "", updated_at: "" };
      return { samples: await Promise.all(feed.reads.page(projectId, { source_id: args.source_id, limit: 5, offset: 0 }).map(async item => {
          const original = await hydrate(feed.getFeedItem(projectId, item.item_id));
          return { item_id: original.item_id, title: original.title, matched: feedOutRuleMatches(rule, original),
            input: [original.title, original.summary, original.body ?? ""].filter(Boolean).join("\n") };
        })) };
    }),
  ];
}
