import type { DeepReadonly } from "@molis-ai/molis-work-contracts/platform/actions";
import { OWNED_TEXT_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/ui";
import { OFFSET_TIMESTAMP_FORMAT, nullableSchema as nullable, objectSchema as object, arraySchema as array, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";

export const text = { type: "string" } as const;
// R8 identifier/timestamp protocol bounds.
export const id = { ...text, minLength: 1, maxLength: 200 } as const;
export const date = { ...text, pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const;
export const time = { ...text, pattern: "^(?:[01]\\d|2[0-3]):[0-5]\\d$" } as const;
export const instant = { ...text, minLength: 10, maxLength: 40 } as const;
export const revision = { type: "integer", minimum: 1 } as const;
/** A choice each value of which has the name a person reads (cards show the name and send the value). */
export const choices = <const V extends string>(entries: readonly (readonly [V, string])[], title?: string) => ({ oneOf: entries.map(([value, name]) => ({ const: value, title: name })), ...(title ? { title } : {}) });
export const status = choices([["open", "待处理"], ["doing", "进行中"], ["waiting", "等待他人"], ["done", "已完成"], ["cancelled", "已取消"]], "状态");
export const subject = object({ kind: { ...id, maxLength: 80 }, id });
export const open = object({ surface: { ...text, pattern: "^[a-z0-9_-]{1,40}$" }, id });
export const waiting = object({ who: text, what: text, follow_up_on: nullable(date) });
export const provenance = { plugin_id: id, label_ref: OWNED_TEXT_REF_SCHEMA } as const;
export const linkKind = choices([["goal", "Goal"], ["material", "材料"], ["todo", "另一件待办"], ["outcome", "产出"], ["work", "助理工作"]], "关联的种类");
export const relation = choices([["blocked_by", "要等它先完成"], ["blocks", "它在等这件"], ["split_from", "拆分自"], ["merged", "合并自"], ["related", "相关"]], "关系");
export const outcome = choices([["draft", "草稿"], ["done", "已完成的动作"]], "产出状态");

/** Editable fields as an agent, a workflow or the page may send them; `important` stays the person's own. */
const fieldInput = {
  title: { ...text, minLength: 1, title: "要做什么" },
  notes: { ...text, title: "说明" },
  // The standard formats let a card offer a date or a date-and-time picker; the page already sends these exact forms.
  due_date: { ...nullable({ ...date, format: "date" }), title: "截止日期（YYYY-MM-DD）" },
  due_time: { ...nullable(time), title: "截止时间（HH:MM）" },
  planned_date: { ...nullable({ ...date, format: "date" }), title: "计划处理日期（YYYY-MM-DD）" },
  remind_at: { ...nullable({ ...instant, format: "date-time" }), title: "提醒时间（带时区）", description: `${OFFSET_TIMESTAMP_FORMAT}. Use the offset in this turn’s time zone at the target date and time.` },
  important: { type: "boolean", title: "重要（只能由本人设置）", description: "Only the person may set this field. Omit it when acting as an agent." },
  waiting: { ...nullable(waiting), title: "在等谁、等什么、何时跟进" },
} as const;
const sourceInput = object({ ...provenance, title: text, excerpt: text, reason: text,
  subject: nullable(subject), open: nullable(open) }, ["plugin_id", "label_ref", "title"]);
const linkInput = object({ kind: linkKind, subject, title: text, relation: nullable(relation), outcome: nullable(outcome), open: nullable(open) }, ["kind", "subject", "title"]);

export const batchChange = {
  oneOf: [
    object({ status }), object({ planned_date: nullable(date) }), object({ due_date: nullable(date) }),
    object({ shift_days: { type: "integer", minimum: -366, maximum: 366 } }), object({ archive: { type: "boolean" } }),
  ],
} as const;
export type TodoBatchChange = InferActionInput<typeof batchChange>;

export const createInput = object({ ...fieldInput, status: { ...status, title: "状态" }, sources: { ...array(sourceInput), title: "来源与形成原因" }, request_id: { ...text, minLength: 1, title: "请求号" } }, ["title"]);
export type TodoCreateInput = DeepReadonly<InferActionInput<typeof createInput>>;
/** `read_*` is what the caller read before editing: title and notes written from an older reading merge with what changed since (roadmap item 75). */
export const updateInput = object({ id, read_revision: revision, read_title: text, read_notes: text, ...fieldInput }, ["id"]);
export type TodoFields = Omit<InferActionInput<typeof updateInput>, "id" | "read_revision" | "read_title" | "read_notes">;
export const revertInput = { ...object({ change_id: id, batch_id: id }, []), oneOf: [{ required: ["change_id"] }, { required: ["batch_id"] }] } as const;
export type TodoRevertInput = InferActionInput<typeof revertInput>;
export const linkChangeInput = { ...object({ id, add: linkInput, remove_link_id: id }, ["id"]), oneOf: [{ required: ["add"] }, { required: ["remove_link_id"] }] } as const;
export type TodoLinkChange = Omit<InferActionInput<typeof linkChangeInput>, "id">;
export type TodoLinkInput = InferActionInput<typeof linkInput>;

export const materialInput = object({ title: { ...text, minLength: 1, title: "材料名称（邮件主题、文件名）" }, text: { ...text, minLength: 1, title: "材料正文" },
  // R8 metadata timestamp and short truncation-note bounds; full material `text` is unbounded.
  subject: nullable(subject), open: nullable(open), received_at: nullable({ ...text, maxLength: 40, title: "材料的发出或收到时间" }),
  read: { enum: ["read", "truncated", "failed"], title: "读成了多少：全文、只读了一部分、没读成" }, note: { ...text, maxLength: 200, title: "没读全时说明缺了什么" } }, ["title", "text"]);
/** What the person chose for one candidate in the review; `accept_protected` names the protected fields to take from the material anyway. */
export const decision = object({ candidate_id: id, action: choices([["add", "加入待办"], ["merge", "合并到已有待办"], ["update", "更新已有待办"], ["complete", "把已有待办标为完成"], ["reopen", "重新打开已有待办"], ["ignore", "忽略"]], "怎么处理"),
  edits: object({ title: { ...text, minLength: 1 }, due_date: nullable(date), due_time: nullable(time), planned_date: nullable(date), notes: text }, []),
  accept_protected: array({ enum: ["title", "due_date", "due_time", "planned_date", "notes"] }), ignore_reason: text }, ["candidate_id", "action"]);
export type TodoMaterialInput = InferActionInput<typeof materialInput>;
export type TodoCandidateDecision = InferActionInput<typeof decision>;
