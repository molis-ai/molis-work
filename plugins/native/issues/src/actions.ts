import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { bindDirectoryListHandler, collectPagesSync, objectSchema as object, createActionDefinition, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, bindActionHandler, defineSubjectContextAction, type ActionDefinition, type ActionHandlerBinding, type ActionSchema, type EffectClass, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginModelClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { CreatedIssue, Issue, IssueListResult, IssuePage, IssueStore } from "./store.js";
import { captureInput, createInput, creationToken, cursor, deleteInput, description, discardInput, draftInput, id, images, listInput, namingInput, text, title, type, updateInput, version,
  type IssueNamingInput } from "./action-schema.js";
import { IssueCaptures, type IssueNamed } from "./capture.js";
import { ISSUE_IMAGE_LIMIT, validateIssueImages } from "./images.js";
import { nameIssue, type IssueNaming } from "./naming.js";

export const ISSUES_PLUGIN_ID = "1af96624-4c5a-46a1-a53e-e5e5c6fdb973";

const properties = { id, title, type, description, image_count: { type: "integer", minimum: 0, maximum: ISSUE_IMAGE_LIMIT }, submitter_id: text, entered_via: { enum: ["manual", "assistant", "mcp"] },
  created_at: text, updated_at: text, version,
  context: object({ recorded_at: text, page: { anyOf: [{ type: "null" }, object({ url: { type: ["string", "null"] }, title: { type: ["string", "null"] }, provenance: { enum: ["host_snapshot", "client_reported"] } })] },
    caller: object({ actor_id: text, audience: text }) }),
};
const issue = object({ ...properties, images });
const createdIssue = object({ ...properties, images, creation_token: creationToken }, [...Object.keys(properties), "images"]);
const action = <Output>() => <const S extends ActionSchema>(name: string, label: string, description: string, effect: EffectClass, input_schema: S, output_schema: ActionSchema,
  audiences: ActionDefinition["action"]["audiences"] = ["user", "agent", "mcp"], extra: Partial<ActionDefinition["action"]> = {}) =>
  createActionDefinition<InferActionInput<S>, Output>(`issues.${name}`, effect === "read" ? "query" : effect, { kind: effect === "read" ? "query" : "operation", scope: "project", audiences, subject_kinds: ["issue"], title: label, description,
      permissions: [effect === "read" ? "issues:read" : "issues:write"], input_schema, output_schema, ...extra });
// A new record can be taken back while unchanged using the one-time creation_token this call issues (Decision 88 / Ruling 28 D1, C-08).
const undo = { capability_id: "issues.discard", input: { id: "id", creation_token: "creation_token" } };
const prepare = action<{ draft_id: string }>()("prepare", "准备问题草稿", "Prepare a draft in the current space with the person's original words, screenshots and reported page.", "local_write", draftInput, object({ draft_id: id }), ["user"]);
const cancel = action<{ saved_id: string | null }>()("cancel_capture", "取消问题草稿", "Cancel an unsaved draft and discard its temporary screenshots. If already saved, return the issue ID.", "local_write", object({ draft_id: id }), object({ saved_id: { type: ["string", "null"] } }), ["user"]);
// The page's own naming (ISSUE-50, ISSUE-51): one bounded call to the Host's text model, made inside the action.
const naming = (permission: string) => ({ permissions: [permission, "model:invoke"], scheduling: "concurrent" as const, execution: { cost: "metered" as const } });
const question = object({ status: { const: "needs_input" }, question: { type: "string", minLength: 1 } });
const issueResult = { id: "id", revision: "version" };
const subjectReader = defineSubjectContextAction("issues.subject.read", "issue", "issue", ["issues:read"]);
const subject: typeof subjectReader = { ...subjectReader, action: { ...subjectReader.action, audiences: ["user"], execution: { cost: "none" } } };
const nameDraft = action<IssueNamed>()("name_draft", "整理并保存录入的问题", "Use the configured text model to name and classify a draft. Save once when both are available. Otherwise return a follow-up question or a title for the person to classify.", "local_write", object({ draft_id: id }), { anyOf: [object({ status: { const: "saved" }, issue: createdIssue }), question, object({ status: { const: "needs_type" }, title })] }, ["user"], { ...naming("issues:write"), result_subject: { id: "issue.id", revision: "issue.version" } });
// Writes nothing; execution cost ("metered") and model:invoke keep it out of auto-run read queries without mislabeling it a command (Decision 107 #26).
const suggestName = action<IssueNaming>()("suggest_name", "重新整理标题和类型", "Use the configured text model to suggest a title and type for an edit. Return a question if necessary or a null type for the person to choose. This does not save the issue.", "read", namingInput, { anyOf: [object({ status: { const: "named" }, title, type: { anyOf: [type, { type: "null" }] } }), question] }, ["user"], { ...naming("issues:read") });

export const issuesActions = {
  prepare, cancel, nameDraft, suggestName, subject,
  directoryList: defineDirectoryListAction("issues.directory.list", ["issues:read"]),
  // Saves a page's draft as a new record named by the person on that page.
  capture: action<CreatedIssue>()("capture", "保存录入的问题", "Save a prepared draft under the title and type chosen by the person. A new record can be undone.", "local_write", captureInput, createdIssue, ["user"], { undo, result_subject: issueResult }),
  // Taking a new record back requires the one-time creation_token returned by issues.create / issues.capture and deletes only while unchanged (Decision 88 / Ruling 28 D1, C-08).
  discard: action<{ id: string; discarded: true }>()("discard", "撤销记录", "Undo a new issue using the one-time creation_token returned when it was saved. Only an unchanged issue can be removed this way.", "local_write", discardInput, object({ id, discarded: { const: true } }), ["user", "agent"]),
  list: action<IssueListResult>()("list", "查看问题列表", "List the person's issues in the current space. Filter by type or ID and pass next_cursor as cursor to continue. Each row includes an image count.", "read", listInput, object({ items: { type: "array", items: object(properties) }, next_cursor: cursor })),
  read: action<Issue>()("read", "查看问题详情", "Read the person's issue in this space, including its full description, screenshots and current version.", "read", object({ id }), issue),
  create: action<CreatedIssue>()("create", "记录问题", "Record an issue in the current space with the person's exact words and follow-up answers, a short title and a type. A new record can be undone.", "local_write", createInput, createdIssue, undefined, { undo, result_subject: issueResult }),
  update: action<Issue>()("update", "修改问题", "Update only the requested fields of an issue. Supplied fields replace the latest values, even after an intervening edit. Omitted fields are kept. An empty images list removes all screenshots.", "local_write", updateInput, issue, undefined, { result_subject: issueResult }),
  delete: action<{ id: string; deleted: true }>()("delete", "删除问题", "Permanently delete the person's issue and its screenshots, including any changes since the last read.", "destructive", deleteInput, object({ id, deleted: { const: true } })),
};
export const ISSUES_ACTIONS = Object.values(issuesActions);
/** Words and screenshots being edited on a saved record, checked as a capture's are; nothing about them is kept. */
function editing(input: IssueNamingInput): IssueNamingInput {
  if (!input.description.trim() && !input.images?.length) throw new ActionError("actions.input_invalid", "Issue naming needs a description or an image", { text_key: "issues.error.describe-or-image" });
  validateIssueImages(input.images ?? []);
  return input;
}
/** `currentPage` reads which page the person is on for the call being answered; null when there is none, or they keep it from Issues. */
export function issueActionHandlers(store: IssueStore, currentPage: () => Promise<IssuePage | null>, model?: PluginModelClient): ActionHandlerBinding[] {
  const captures = new IssueCaptures(store, currentPage);
  return [
    bindActionHandler(issuesActions.prepare, (input, caller) => captures.prepare(input, caller)),
    bindActionHandler(issuesActions.cancel, ({ draft_id }, caller) => captures.cancel(draft_id, caller)),
    bindActionHandler(issuesActions.nameDraft, ({ draft_id }, caller) => captures.name(draft_id, caller, model)),
    bindActionHandler(issuesActions.suggestName, async (input, caller) => (await nameIssue(model, "issue-edit", editing(input), caller.signal)).naming),
    bindActionHandler(issuesActions.capture, (input, caller) => captures.capture(input, caller)),
    bindActionHandler(issuesActions.discard, (input, caller) => store.discard(input, caller)),
    bindActionHandler(issuesActions.list, input => store.list(input)),
    // Issues has no closed state. The owner's list contains every remaining issue.
    bindDirectoryListHandler(issuesActions.directoryList, () => [{
      rows: collectPagesSync(cursor => store.list({ cursor })).map(({ id, title }) => ({ id, title })),
    }]),
    bindActionHandler(issuesActions.subject, (input, caller) => {
      const [issue] = store.list({ id: input.subject_id }).items;
      if (!issue) throw new ActionError("actions.subject_unavailable", "Issue subject not found", { text_key: "issues.error.issue-missing" });
      return subjectContextPage({ subject: { kind: "issue", id: issue.id }, revision: String(issue.version),
        title: issue.title, content: issue.description, open: { surface: ISSUES_PLUGIN_ID, id: issue.id } }, input, caller);
    }),
    bindActionHandler(issuesActions.read, input => store.read(input.id)),
    bindActionHandler(issuesActions.create, async (input, caller) => store.create(input, caller, await currentPage())),
    bindActionHandler(issuesActions.update, (input, caller) => store.update(input, caller)),
    bindActionHandler(issuesActions.delete, (input, caller) => store.delete(input, caller)),
  ];
}
