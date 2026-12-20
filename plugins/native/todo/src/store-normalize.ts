import { OFFSET_TIMESTAMP_FORMAT } from "@molis-ai/molis-work-plugin-sdk";
import type { TodoEditableField, TodoItem, TodoSource } from "./contract.js";
import { storedTextRefOf } from "@molis-ai/molis-work-plugin-sdk/ui";
import { TODO_PLUGIN_ID, todoSourceRef } from "./contract.js";
import { isTodoDate, isTodoInstant, isTodoTime } from "./dates.js";
import { todoErrors } from "./error.js";
import { text } from "./store-support.js";
import type { TodoAccess } from "./store-types.js";
import type { TodoCreateInput, TodoFields, TodoLinkInput } from "./action-schema.js";
import { showsText } from "./visible-text.js";

export const EDITABLE: readonly TodoEditableField[] = ["title", "notes", "due_date", "due_time", "planned_date", "remind_at", "important", "waiting"];

type NormalizedFields = Partial<TodoItem>;

export function normalizeFields(patch: TodoFields, current: TodoItem | null, access: TodoAccess): NormalizedFields {
  const out: { -readonly [K in keyof NormalizedFields]: NormalizedFields[K] } = {};
  if (patch.title !== undefined) {
    const title = String(patch.title).trim();
    if (!showsText(title)) throw todoErrors.invalid("A to-do needs a title", { key: "todo.error.title-empty" });
    out.title = title;
  }
  if (patch.notes !== undefined) {
    out.notes = String(patch.notes);
  }
  for (const field of ["due_date", "planned_date"] as const) {
    const value = patch[field];
    if (value === undefined) continue;
    if (value !== null && !isTodoDate(value)) throw field === "due_date"
      ? todoErrors.invalid("Invalid due date", { key: "todo.error.due-date-invalid" })
      : todoErrors.invalid("Invalid planned date", { key: "todo.error.planned-date-invalid" });
    out[field] = value;
  }
  if (patch.due_time !== undefined) {
    if (patch.due_time !== null && !isTodoTime(patch.due_time)) throw todoErrors.invalid("Invalid due time", { key: "todo.error.due-time-invalid" });
    out.due_time = patch.due_time;
  }
  if (patch.due_date === null && patch.due_time === undefined && current?.due_time) out.due_time = null;
  if (patch.remind_at !== undefined) {
    if (patch.remind_at !== null && !isTodoInstant(patch.remind_at)) throw todoErrors.invalid("Invalid reminder timestamp",
      { key: "todo.error.reminder-time-invalid", args: { format: OFFSET_TIMESTAMP_FORMAT } });
    out.remind_at = patch.remind_at === null ? null : new Date(patch.remind_at).toISOString();
  }
  if (patch.important !== undefined) {
    if (access.actor !== "user" && patch.important !== (current?.important ?? false)) throw todoErrors.forbidden("Only the user can change importance", { key: "todo.error.importance-user-only" });
    out.important = patch.important;
  }
  if (patch.waiting !== undefined) {
    if (patch.waiting === null) out.waiting = null;
    else {
      const who = String(patch.waiting.who ?? "").trim(), what = String(patch.waiting.what ?? "").trim();
      const follow = patch.waiting.follow_up_on ?? null;
      if (follow !== null && !isTodoDate(follow)) throw todoErrors.invalid("Invalid follow-up date", { key: "todo.error.follow-up-date-invalid" });
      out.waiting = { who, what, follow_up_on: follow };
    }
  }
  return out;
}

export function normalizeSources(input: TodoCreateInput["sources"], access: TodoAccess, at: string): TodoSource[] {
  const manual: TodoSource = { source_id: crypto.randomUUID(), ...todoSourceRef(access.actor === "assistant" ? "todo.source.assistant" : "todo.source.manual"),
    manually_entered: access.actor !== "assistant",
    title: "", excerpt: "", reason: "", subject: null, open: null, added_at: at };
  if (!input?.length) return [manual];
  return input.map(source => {
    const { plugin_id } = source;
    const label_ref = storedTextRefOf(source.label_ref, plugin_id);
    if (!plugin_id?.trim() || !label_ref) throw todoErrors.invalid("Invalid source plugin or label reference", { key: "common.error.invalid" });
    const title = String(source.title ?? "").trim();
    const builtinSource = plugin_id === TODO_PLUGIN_ID && "key" in label_ref
      && (label_ref.key === "todo.source.manual" || label_ref.key === "todo.source.assistant");
    if (!title && !builtinSource) throw todoErrors.invalid("A source needs a title", { key: "todo.error.source-title-required" });
    const excerpt = String(source.excerpt ?? ""), reason = String(source.reason ?? "");
    const subject = source.subject ? { kind: String(source.subject.kind), id: String(source.subject.id) } : null;
    if (subject && (!text(subject.kind, 80) || !text(subject.id, 200))) throw todoErrors.invalid("Invalid source subject", { key: "common.error.invalid" });
    return { source_id: crypto.randomUUID(), plugin_id, label_ref, manually_entered: false, title, excerpt, reason, subject, open: normalizeOpen(source.open), added_at: at };
  });
}

export function normalizeOpen(value: TodoLinkInput["open"]): { surface: string; id: string } | null {
  if (!value) return null;
  if (!/^[a-z0-9_-]{1,40}$/u.test(String(value.surface)) || !text(value.id, 200)) throw todoErrors.invalid("Invalid open target", { key: "common.error.invalid" });
  return { surface: value.surface, id: value.id };
}
