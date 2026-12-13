import { objectSchema as object, createActionDefinition, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { bindActionHandler, defineSubjectContextAction, type ActionDefinition, type ActionHandlerBinding, type ActionSchema, type EffectClass, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginModelClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { CreatedIssue, Issue, IssueListResult, IssueStore } from "./store.js";
import { captureInput, createInput, creationToken, cursor, deleteInput, description, discardInput, draftInput, id, images, listInput, namingInput, text, title, type, updateInput, version,
  type IssueNamingInput } from "./action-schema.js";
import { IssueCaptures, type IssueNamed } from "./capture.js";
import { ISSUE_IMAGE_LIMIT, validateIssueImages } from "./images.js";
import { nameIssue, type IssueNaming } from "./naming.js";
import { issueError } from "./errors.js";

export const ISSUES_PLUGIN_ID = "1af96624-4c5a-46a1-a53e-e5e5c6fdb973";

const properties = { id, title, type, description, image_count: { type: "integer", minimum: 0, maximum: ISSUE_IMAGE_LIMIT }, submitter_id: text, entered_via: { enum: ["manual", "assistant", "mcp"] },
  created_at: text, updated_at: text, version,
  context: object({ recorded_at: text, page: { anyOf: [{ type: "null" }, object({ url: { type: ["string", "null"] }, title: { type: ["string", "null"] }, provenance: { enum: ["host_snapshot", "client_reported"] } })] },
    caller: object({ actor_id: text, audience: text }) }),
};
const issue = object({ ...properties, images });
const createdIssue = object({ ...properties, images, creation_token: creationToken }, [...Object.keys(properties), "images"]);
const rules = "当前分区（个人空间或项目）的问题记录。保留用户原话与追问答复，不润色、分析或给解决办法；按描述和截图起简洁标题，类型为 Bug、体验问题或功能需求。新记录可撤销，之后可在详情里修改。只在用户明确要求时修改或删除；先读取当前版本。取消、冲突或提交结果未知时不自动重复写入。";
const action = <Output>() => <const S extends ActionSchema>(name: string, label: string, effect: EffectClass, input_schema: S, output_schema: ActionSchema,
  audiences: ActionDefinition["action"]["audiences"] = ["user", "agent", "mcp"], extra: Partial<ActionDefinition["action"]> = {}) =>
  createActionDefinition<InferActionInput<S>, Output>(`issues.${name}`, effect === "read" ? "query" : effect, { kind: effect === "read" ? "query" : "operation", scope: "project", audiences, subject_kinds: ["issue"], title: label, description: rules,
      permissions: [effect === "read" ? "issues:read" : "issues:write"], input_schema, output_schema, ...extra });
// A new record can be taken back while unchanged using the one-time creation_token this call issues (Decision 88 / Ruling 28 D1, C-08).
const undo = { capability_id: "issues.discard", input: { id: "id", creation_token: "creation_token" } };
const prepare = action<{ draft_id: string }>()("prepare", "准备问题草稿", "local_write", draftInput, object({ draft_id: id }), ["user"]);
const cancel = action<{ saved_id: string | null }>()("cancel_capture", "取消问题草稿", "local_write", object({ draft_id: id }), object({ saved_id: { type: ["string", "null"] } }), ["user"]);
// The page's own naming (ISSUE-50, ISSUE-51): one bounded call to the Host's text model, made inside the action.
const naming = (permission: string) => ({ permissions: [permission, "model:invoke"], scheduling: "concurrent" as const, execution: { cost: "metered" as const } });
const question = object({ status: { const: "needs_input" }, question: { type: "string", minLength: 1 } });
const structureInvalid = object({ kept: { const: "structure_invalid" }, raw_text: { type: "string" } });
const issueResult = { id: "id", revision: "version" };
const subjectReader = defineSubjectContextAction("issues.subject.read", "issue", "问题", ["issues:read"]);
const subject: typeof subjectReader = { ...subjectReader, action: { ...subjectReader.action, audiences: ["user"], execution: { cost: "none" } } };
const nameDraft = action<IssueNamed>()("name_draft", "整理并保存录入的问题", "local_write", object({ draft_id: id }), { anyOf: [object({ status: { const: "saved" }, issue: createdIssue }), question, object({ status: { const: "needs_type" }, title }), structureInvalid] }, ["user"], { ...naming("issues:write"), result_subject: { id: "issue.id", revision: "issue.version" }, description: "按 Issue 的规则给页面录入的草稿起标题、判类型，并一次存成新记录（可撤销）；依据不足时只返回一句追问，不写入；认不出类型时只给标题，由本人选类型后保存。调用当前文字模型。" });
// Writes nothing, but a metered model call is not a query that may be replayed or run where no cost is allowed: a command whose effect is read, as pages.ai is.
const asCommand = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, operation: "command", action: { ...definition.action, kind: "operation" } });
const suggestName = asCommand(action<IssueNaming>()("suggest_name", "重新整理标题和类型", "read", namingInput, { anyOf: [object({ status: { const: "named" }, title, type: { anyOf: [type, { type: "null" }] } }), question, structureInvalid] }, ["user"], { ...naming("issues:read"), description: "按 Issue 的规则给编辑中的问题描述和截图建议标题与类型，不写入；依据不足时只返回一句追问；认不出类型时类型留空，由本人选择。调用当前文字模型。" }));

export const issuesActions = {
  prepare, cancel, nameDraft, suggestName, subject,
  // Saves a page's draft as a new record named by the person on that page.
  capture: action<CreatedIssue>()("capture", "保存录入的问题", "local_write", captureInput, createdIssue, ["user"], { undo, result_subject: issueResult }),
  // Taking a new record back requires the one-time creation_token returned by issues.create / issues.capture and deletes only while unchanged (Decision 88 / Ruling 28 D1, C-08).
  discard: action<{ id: string; discarded: true }>()("discard", "撤销记录", "local_write", discardInput, object({ id, discarded: { const: true } }), ["user", "agent"], { description: "撤回刚记录的 Issue：必须携带本次新建返回的一次性 creation_token，且只在记录后没有改过时删除；改过、凭据无效或已使用就不删并说明。" }),
  list: action<IssueListResult>()("list", "查看问题列表", "read", listInput, object({ items: { type: "array", items: object(properties) }, next_cursor: cursor })),
  read: action<Issue>()("read", "查看问题详情", "read", object({ id }), issue),
  create: action<CreatedIssue>()("create", "记录问题", "local_write", createInput, createdIssue, undefined, { undo, result_subject: issueResult }),
  update: action<Issue>()("update", "修改问题", "local_write", updateInput, issue, undefined, { result_subject: issueResult }),
  delete: action<{ id: string; deleted: true }>()("delete", "删除问题", "destructive", deleteInput, object({ id, deleted: { const: true } })),
};
export const ISSUES_ACTIONS = Object.values(issuesActions);
/** Words and screenshots being edited on a saved record, checked as a capture's are; nothing about them is kept. */
function editing(input: IssueNamingInput): IssueNamingInput {
  if (!input.description.trim() && !input.images?.length) throw issueError("actions.input_invalid", "issues.error.describe-or-image");
  validateIssueImages(input.images ?? []);
  return input;
}
export function issueActionHandlers(store: IssueStore, model?: PluginModelClient): ActionHandlerBinding[] {
  const captures = new IssueCaptures(store);
  return [
    bindActionHandler(issuesActions.prepare, (input, caller) => captures.prepare(input, caller)),
    bindActionHandler(issuesActions.cancel, ({ draft_id }, caller) => captures.cancel(draft_id, caller)),
    bindActionHandler(issuesActions.nameDraft, ({ draft_id }, caller) => captures.name(draft_id, caller, model)),
    bindActionHandler(issuesActions.suggestName, async (input, caller) => (await nameIssue(model, editing(input), caller.signal)).naming),
    bindActionHandler(issuesActions.capture, (input, caller) => captures.capture(input, caller)),
    bindActionHandler(issuesActions.discard, (input, caller) => store.discard(input, caller)),
    bindActionHandler(issuesActions.list, input => store.list(input)),
    bindActionHandler(issuesActions.subject, (input, caller) => {
      const [issue] = store.list({ id: input.subject_id }).items;
      if (!issue) throw issueError("actions.subject_unavailable", "issues.error.issue-missing");
      return subjectContextPage({ subject: { kind: "issue", id: issue.id }, revision: String(issue.version),
        title: issue.title, content: issue.description, open: { surface: ISSUES_PLUGIN_ID, id: issue.id } }, input, caller);
    }),
    bindActionHandler(issuesActions.read, input => store.read(input.id)),
    bindActionHandler(issuesActions.create, (input, caller) => store.create(input, caller)),
    bindActionHandler(issuesActions.update, (input, caller) => store.update(input, caller)),
    bindActionHandler(issuesActions.delete, (input, caller) => store.delete(input, caller)),
  ];
}
