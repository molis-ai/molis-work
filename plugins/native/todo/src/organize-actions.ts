import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageFields, pageOutput } from "./pagination.js";
import { subjectContextPage, actionErrorKind, createActionDefinition, nullableSchema as nullable, objectSchema as object, arraySchema, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindActionHandler as bind, ActionError, defineSubjectContextAction, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { TODO_PROJECT_PLUGIN_ID, type TodoBatch, type TodoMaterialFailure, type TodoRawReply } from "./contract.js";
import { TODO_BATCH_SUBJECT_KIND } from "./batch-kind.js";
import { keepDecisions, onboardingDraftBatch, todoOnboardingActions } from "./onboarding-drafts.js";
import { localDate } from "./dates.js";
import { todoErrors } from "./error.js";
import { TODO_ORGANIZE_DATA_MAX_CHARS, organizeParts, organizePrompt, organizeCandidates, type TodoCandidateDraft, type TodoOrganizeMaterial } from "./organize-model.js";
import { TODO_ORGANIZE_REPLY_SCHEMA, type TodoModelCall, type TodoOrganizeReply } from "./model-replies.js";
import { TodoOrganizer, validEdits, type TodoApplyResult, type TodoCandidateDecision } from "./organize.js";
import type { TodoAccess, TodoStores } from "./store.js";

export { TODO_BATCH_SUBJECT_KIND };

const text = { type: "string" };
const id = { ...text, minLength: 1, maxLength: 200 };
const array = (items: unknown, extra: Record<string, unknown> = {}) => ({ ...arraySchema(items), ...extra });
const date = { ...text, pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
const time = { ...text, pattern: "^(?:[01]\\d|2[0-3]):[0-5]\\d$" };
const choices = (entries: readonly (readonly [string, string])[], title?: string) => ({ oneOf: entries.map(([value, name]) => ({ const: value, title: name })), ...(title ? { title } : {}) });
const subject = object({ kind: { ...id, maxLength: 80 }, id });
const open = object({ surface: { ...text, pattern: "^[a-z0-9_-]{1,40}$" }, id });
const changeValues = object(Object.fromEntries(["title", "due_date", "due_time", "planned_date", "notes"].map(key => [key, nullable(text)])), []);
const candidateFields = {
  candidate_id: id, kind: { enum: ["request", "commitment", "waiting", "suggestion"] }, title: text, why: text,
  owner: object({ value: text, stated: { type: "boolean" } }), due_date: nullable(date), due_time: nullable(time), due_phrase: nullable(text),
  suggested_date: nullable(date), topic: nullable(text), waiting: nullable(object({ who: text, what: text })),
  evidence: array(object({ material: { type: "integer", minimum: 1 }, excerpt: text })), uncertain: array(text), depends_on: array(id),
  existing: nullable(object({ item_id: id, title: text, relation: { enum: ["same", "update", "conflict", "maybe_done", "reopen"] }, changes: changeValues,
    protected: array(object({ field: { enum: ["title", "due_date", "due_time", "planned_date", "notes"] }, value: nullable(text) })), reason: text })),
  selected: { type: "boolean" },
  decision: nullable(object({ action: { enum: ["added", "merged", "updated", "ignored"] }, item_id: nullable(id), reason: text, at: text })),
};
const candidate = object({ ...candidateFields, unverified: { type: "boolean" } }, Object.keys(candidateFields));
const material = object({ index: { type: "integer", minimum: 1 }, title: text, subject: nullable(subject), open: nullable(open), received_at: nullable(text),
  read: { enum: ["read", "truncated", "failed"] }, note: text, failure: nullable({ enum: ["quota", "permission", "other"] }) });
const batch = object({ batch_id: id, title: text, origin: { enum: ["assistant", "onboarding", "manual"] }, method: text,
  materials: array(material), candidates: array(candidate), reference_only: array(object({ summary: text, material: { type: "integer", minimum: 1 } })),
  notes: array(text), raw_replies: array(object({ materials: array({ type: "integer", minimum: 1 }), text })),
  status: { enum: ["open", "done"] }, created_at: text, updated_at: text, revision: { type: "integer", minimum: 1 } },
  ["batch_id", "title", "origin", "method", "materials", "candidates", "reference_only", "notes", "status", "created_at", "updated_at", "revision"]);
const materialInput = object({ title: { ...text, minLength: 1, title: "材料名称（邮件主题、文件名）" }, text: { ...text, minLength: 1, title: "材料正文" },
  subject: nullable(subject), open: nullable(open), received_at: nullable({ ...text, maxLength: 40, title: "材料的发出或收到时间" }),
  read: { enum: ["read", "truncated", "failed"], title: "读成了多少：全文、只读了一部分、没读成" }, note: { ...text, maxLength: 200, title: "没读全时说明缺了什么" } }, ["title", "text"]);
const decision = object({ candidate_id: id, action: choices([["add", "加入待办"], ["merge", "合并到已有待办"], ["update", "更新已有待办"], ["complete", "把已有待办标为完成"], ["reopen", "重新打开已有待办"], ["ignore", "忽略"]], "怎么处理"),
  edits: object({ title: { ...text, minLength: 1 }, due_date: nullable(date), due_time: nullable(time), planned_date: nullable(date), notes: text }, []),
  accept_protected: array({ enum: ["title", "due_date", "due_time", "planned_date", "notes"] }), ignore_reason: text }, ["candidate_id", "action"]);

function define<I, O>(name: string, title: string, description: string, operation: ActionShape, input: ActionSchema, output: ActionSchema,
  permissions: readonly string[], extra: Partial<ActionDefinition["action"]> = {}): ActionDefinition<I, O> {
  return createActionDefinition<I, O>(`todo.${name}`, operation, { title, description, scope: "project",
    audiences: ["user", "agent", "workflow", "mcp"], permissions: [...permissions], subject_kinds: [TODO_BATCH_SUBJECT_KIND], input_schema: input, output_schema: output, ...extra });
}
const READ = ["todo:read"], WRITE = ["todo:read", "todo:write"];

const batchReader = defineSubjectContextAction("todo.batch.subject.read", TODO_BATCH_SUBJECT_KIND, "整理结果", ["todo:read"]);

export const todoOrganizeActions = {
  extract: define<{ materials: TodoOrganizeMaterial[]; title?: string; request?: string; request_id?: string; origin?: "onboarding"; me?: string[]; method?: "basic" | "organizer" }, { batch: TodoBatch; replayed: boolean }>(
    "organize.extract", "整理材料里的待办", "读给定材料，找出要你处理的事、你的承诺、在等别人的事和可考虑的建议，与已有待办比对，存成一份待你确认的整理结果；不直接新建或修改待办。材料正文由调用方先读好传入", "local_write",
    object({ materials: { ...array(materialInput), minItems: 1, maxItems: 50 }, title: text, request: { ...text, title: "用户这次的要求" }, request_id: id,
      origin: { enum: ["onboarding"], title: "由开始使用时的整理发起" },
      me: { ...array({ ...text, minLength: 1, maxLength: 40 }), maxItems: 8, title: "用户本人在材料里的称呼（名字、昵称）" },
      method: choices([["basic", "基本整理"], ["organizer", "待办整理师的方法"]], "整理方法") }, ["materials"]),
    object({ batch, replayed: { type: "boolean" } }), [...WRITE, "model:invoke"],
    // Organizing only saves a result to confirm; taking it back puts that result away (nothing was added to Todo).
    { invalidates: [], execution: { cost: "metered" }, scheduling: "concurrent", result_subject: { id: "batch.batch_id", revision: "batch.revision" }, result_view: { summary: "整理结果已保存，等你确认", title_pointer: "/batch/title" },
      undo: { capability_id: "todo.organize.close", input: { id: "batch.batch_id" } } }),
  list: define<PageRequest & { status?: "open" | "all" }, Page<TodoBatch>>("organize.list", "列出整理结果", "按页读取等你确认的整理结果，也可以查看所有批次", "query",
    object({ ...pageFields, status: choices([["open", "等你确认的"], ["all", "全部"]], "列哪些") }, []), pageOutput(batch), READ),
  get: define<{ id: string }, { batch: TodoBatch }>("organize.get", "读取整理结果", "读取一份整理结果：候选、依据、与已有待办的关系、未列入的参考信息", "query",
    object({ id }), object({ batch }), READ),
  apply: define<{ id: string; decisions: TodoCandidateDecision[] }, TodoApplyResult>("organize.apply", "采用整理结果", "按用户的选择处理候选：加入待办、合并到已有、更新已有、标为完成、重新打开或忽略；全部成功或全部不改，可凭 change_batch_id 整批撤销", "local_write",
    object({ id, decisions: { ...array(decision), minItems: 1 } }, ["id", "decisions"]),
    object({ batch, change_batch_id: id, results: array(object({ candidate_id: id, action: text, item_id: nullable(id) })) }), WRITE,
    { invalidates: [], result_subject: { id: "batch.batch_id", revision: "batch.revision" }, undo: { capability_id: "todo.changes.revert", input: { batch_id: "change_batch_id" } } }),
  close: define<{ id: string }, { batch: TodoBatch }>("organize.close", "收起整理结果", "把这份整理结果收起来；没处理的候选原样留下，之后仍可打开查看", "local_write",
    object({ id }), object({ batch }), WRITE, { invalidates: [], result_subject: { id: "batch.batch_id", revision: "batch.revision" } }),
  subject: { ...batchReader, action: { ...batchReader.action, execution: { cost: "none" as const } } },
};

export interface TodoOrganizePorts extends TodoStores {
  modelAvailability(): ActionAvailability;
  complete?: TodoModelCall;
  today?(): string;
  access(caller: ActionCallContext): TodoAccess;
}

const KIND: Record<string, string> = { request: "要你处理", commitment: "你的承诺", waiting: "在等别人", suggestion: "建议" };

/** Plain text of a batch for readers (the Assistant's work view, search): candidates with their evidence and state. */
export function batchText(batch: TodoBatch): string {
  const lines = [`状态：${batch.status === "open" ? "等你确认" : "已处理完"}`, ...batch.notes.map(note => `说明：${note}`)];
  for (const candidate of batch.candidates) {
    const state = candidate.decision ? `（${{ added: "已加入", merged: "已合并", updated: "已更新", ignored: "已忽略" }[candidate.decision.action]}）` : "";
    lines.push(`- [${KIND[candidate.kind]}] ${candidate.title}${state}${candidate.due_date ? `，截止 ${candidate.due_date}` : ""}${candidate.existing ? `，与已有「${candidate.existing.title}」：${candidate.existing.relation}` : ""}`);
    for (const entry of candidate.evidence) lines.push(`  依据（${batch.materials[entry.material - 1]?.title ?? "材料"}${candidate.unverified ? "，原文里没找到这段，未核实" : ""}）：${entry.excerpt}`);
  }
  const listSeparator = tryUiText("common.list.separator") ?? "、";
  for (const reply of batch.raw_replies ?? []) lines.push(`模型对材料 ${reply.materials.join(listSeparator)} 的回答没能读成整理结果，原文如下：`, reply.text);
  return lines.join("\n");
}

/** Why a model call failed, as the page names it: a used-up quota, a model this caller may not use, or anything else. */
function materialFailure(error: unknown): TodoMaterialFailure {
  const kind = actionErrorKind(error);
  return kind === "rate_limited" ? "quota" : kind === "forbidden" ? "permission" : "other";
}

export function createTodoOrganizeHandlers(ports: TodoOrganizePorts): ActionHandlerBinding[] {
  const reading = <T>(run: (value: TodoOrganizer) => T) => ports.read(store => run(new TodoOrganizer(store)));
  const writing = <T>(caller: ActionExecutionContext, run: (value: TodoOrganizer) => T) => ports.write(caller, store => run(new TodoOrganizer(store)));
  type ExtractInput = typeof todoOrganizeActions.extract extends ActionDefinition<infer I, unknown> ? I : never;
  const extract = async (input: ExtractInput, caller: ActionExecutionContext): Promise<{ batch: TodoBatch; replayed: boolean }> => {
      const access = ports.access(caller);
      const replay = input.request_id ? reading(value => value.byRequest(input.request_id!, access)) : null;
      if (replay) return { batch: replay, replayed: true };
      if (!ports.complete) throw new ActionError("actions.connection_required", "请先配置可用的文字模型");
      const existing = ports.read(store => store.list(access).filter(item => item.archived_at === null));
      const byId = new Map(existing.map(item => [item.id, item]));
      const today = ports.today?.() ?? localDate();
      const drafts: TodoCandidateDraft[] = [];
      const reference: TodoBatch["reference_only"][number][] = [];
      const rawReplies: TodoRawReply[] = [];
      // The specialist works by the basic rules and then its own: the rules go first, in the person's version when they edited them.
      const basic = "todo.organize.basic", organizer = input.method === "organizer", method = organizer ? "todo.organize.organizer" : basic;
      const parts = organizeParts(input.materials);
      const prompts = parts.map(pieces => organizePrompt(method, { materials: input.materials, pieces, existing, today, request: input.request, me: input.me }));
      // One organizing call's data (its part of the materials, the existing todos, the request) over the data position would be refused by the
      // Host only after dispatch, as a model failure; refuse it here, before any model call or batch record, saying how much over it is.
      // Materials are split into parts (a long one into pieces) by organizeParts, so a large batch still works unless one part's data cannot fit.
      for (const prompt of prompts) {
        const chars = [...prompt.data].length;
        if (chars > TODO_ORGANIZE_DATA_MAX_CHARS) throw todoErrors.invalid(`这批材料与已有待办转成提示后 ${chars} 字，超过数据位 ${TODO_ORGANIZE_DATA_MAX_CHARS} 字，多 ${chars - TODO_ORGANIZE_DATA_MAX_CHARS} 个字；请减少材料，或先整理、归档一些已有待办后重试`);
      }
      // Materials of a part whose replies stayed unusable: the parts that worked are kept (paid for), these are marked, with why, to organize again (Q4).
      const unorganized = new Map<number, TodoMaterialFailure>();
      let failure: unknown;
      for (const [part] of parts.entries()) {
        caller.signal?.throwIfAborted();
        caller.on_progress?.({ stage: "organizing", progress: part / Math.max(parts.length, 1) });
        let parsed, reason: TodoMaterialFailure = "other", unread: string | undefined;
        // One model call per part (113-6 ③ C12): a reply that is not the requested JSON is not paid for twice. It is kept as it came
        // and this part is marked; a model call that fails (not a cancel) marks this part too, so the parts already organized are kept.
        try {
          const reply = await ports.complete(prompts[part]!, { signal: caller.signal, ...(organizer ? { system: basic } : {}), output: { schema: TODO_ORGANIZE_REPLY_SCHEMA, name: "todo_organize" } });
          if (reply.json_invalid) unread = reply.text;
          else parsed = organizeCandidates(reply.value as TodoOrganizeReply, input.materials, byId, today);
        } catch (error) {
          caller.signal?.throwIfAborted();
          failure = error;
          reason = materialFailure(error);
        }
        if (!parsed) {
          const indexes = [...new Set(parts[part]!.map(piece => piece.index))];
          for (const index of indexes) unorganized.set(index, reason);
          // BP todo raw reply kept: an answer that could not be read is paid for; the person sees it as it came, next to the mark.
          if (unread !== undefined) rawReplies.push({ materials: indexes.map(index => index + 1), text: unread });
          continue;
        }
        drafts.push(...parsed.candidates.map(draft => ({ ...draft, ref: `p${part}-${draft.ref}`, depends_on: draft.depends_on.map(ref => `p${part}-${ref}`) })));
        reference.push(...parsed.reference_only);
      }
      // Nothing at all came back to keep (every model call failed): that is still a failure, with no batch.
      if (!rawReplies.length && unorganized.size && parts.every(pieces => pieces.every(piece => unorganized.has(piece.index)))) throw failure ?? todoErrors.model_invalid("模型没有给出可用的整理结果，请再试一次");
      const materials = input.materials.map((material, index) => unorganized.has(index) ? { ...material, read: "failed" as const, failure: unorganized.get(index)! } : material);
      return writing(caller, value => value.create({ title: input.title ?? "", origin: input.origin === "onboarding" ? "onboarding" : caller.audience === "agent" ? "assistant" : "manual", method,
        materials, candidates: drafts, reference_only: reference, raw_replies: rawReplies, request_id: input.request_id }, access));
  };
  return [
    bind(todoOrganizeActions.extract, extract, { availability: () => ports.modelAvailability() }),
    // Onboarding's drafts (contract-design §2.5): the same organizer and request key, in the platform's shape.
    bind(todoOnboardingActions.draft, async (input, caller) => ({ batch: onboardingDraftBatch((await extract({ origin: "onboarding", title: input.title, request_id: input.request_id,
      materials: input.materials.map(material => ({ title: material.title, text: material.text })) }, caller)).batch) }), { availability: () => ports.modelAvailability() }),
    bind(todoOnboardingActions.get, (input, caller) => reading(value => ({ batches: input.ids.map(id => onboardingDraftBatch(value.get(id, ports.access(caller)))) }))),
    bind(todoOnboardingActions.keep, (input, caller) => writing(caller, value => {
      const access = ports.access(caller), batch = value.get(input.id, access);
      const decisions = keepDecisions(batch, input.keep);
      return { batch: onboardingDraftBatch(decisions.length ? value.apply(input.id, decisions, access).batch : batch) };
    })),
    bind(todoOrganizeActions.list, (input, caller) => reading(value => value.list(ports.access(caller), input.status ?? "open", input))),
    bind(todoOrganizeActions.get, (input, caller) => reading(value => ({ batch: value.get(input.id, ports.access(caller)) }))),
    bind(todoOrganizeActions.apply, (input, caller) => writing(caller, value => {
      if (!input.decisions.every(entry => validEdits(entry.edits))) throw todoErrors.invalid("日期或时间写法不对");
      return value.apply(input.id, input.decisions, ports.access(caller));
    })),
    bind(todoOrganizeActions.close, (input, caller) => writing(caller, value => ({ batch: value.close(input.id, ports.access(caller)) }))),
    bind(todoOrganizeActions.subject, (input, caller) => reading(value => {
      const found = value.get(input.subject_id, ports.access(caller));
      return subjectContextPage({ subject: { kind: TODO_BATCH_SUBJECT_KIND, id: found.batch_id }, revision: String(found.revision), title: found.title, content: batchText(found),
        open: { surface: TODO_PROJECT_PLUGIN_ID, id: "batch:" + found.batch_id } }, input, caller);
    })),
  ];
}
