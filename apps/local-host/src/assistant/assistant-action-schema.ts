import { UUID_PATTERN } from "@molis-ai/molis-work-contracts/platform/uuid";
import { ACTION_FIELD_CHOICE_KEYS, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { OFFSET_TIMESTAMP_FORMAT, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";

export const decideInput = { type: "object", properties: { work_id: { type: "string", minLength: 1, maxLength: 200 }, review_id: { type: "string", minLength: 1, maxLength: 200 },
  version: { type: "string", minLength: 1, maxLength: 200 }, decision: { enum: ["approve", "reject"] }, note: { type: "string", minLength: 1 } }, required: ["work_id", "review_id", "version", "decision"] } as const;
export type ReviewDecision = Omit<InferActionInput<typeof decideInput>, "work_id">;

const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength } as const);
export const relatedInput = { type: "object", properties: { kind: text(120), id: text(256) }, required: ["kind", "id"] } as const;
export type RelatedInput = InferActionInput<typeof relatedInput>;

export const roleInput = { type: "object", required: ["plugin_id", "role_id"], properties: { plugin_id: { type: "string", title: "插件", pattern: UUID_PATTERN }, role_id: { type: "string", title: "角色", minLength: 1, maxLength: 71 } } } as const;
export type RoleInput = InferActionInput<typeof roleInput>;

/** Keep the option value literal for InferActionInput. Both title and $comment are standard JSON Schema annotations. */
const option = <const T extends keyof typeof ACTION_FIELD_CHOICE_KEYS>(value: T, title: string) => ({ const: value, title,
  $comment: "i18n:" + ACTION_FIELD_CHOICE_KEYS[value] } as const);
const KINDS = [["failed", "turn failed"], ["needs-decision", "confirmation or answer required"], ["completed", "completed in your absence"], ["result", "plugin result"], ["material", "new material relevant to the work"], ["reminder", "reminder due"], ["connection", "connection needs attention (sign-in, denied credentials or repeated failures)"], ["plugin", "a plugin is no longer included with the app"]] as const;
export const addRuleInput = { type: "object", required: ["kind", "label"], properties: {
  kind: { type: "string", title: "规则类型", oneOf: [option("quiet", "在某些页面不提醒"), option("pause", "暂停提醒到某时")], description: "quiet mutes selected pages. pause mutes until the specified time." },
  surfaces: { type: "array", title: "在哪些页面", maxItems: 20, items: { type: "string", pattern: "^(?:[a-z0-9][a-z0-9-]{0,80}|system\\.[a-z][a-z0-9-]{0,73})$" },
    description: "Page IDs. Use home for project home and the sidebar surface ID for an installed plugin. Unknown pages are refused with the current list." },
  except: { type: "array", title: "仍然提醒的情况", items: { type: "string", oneOf: KINDS.map(([id, name]) => option(id, name)) }, description: KINDS.map(([id, name]) => `${id}=${name}`).join(", ") },
  until: { type: "string", format: "date-time", title: "到什么时候", description: "Must be in the future. Required for pause. Omit to keep a quiet rule indefinitely." },
  label: { type: "string", title: "规则说法", description: "Exact words, for example “Mute reminders while writing, except failures.”" },
}, anyOf: [{ properties: { kind: { const: "quiet" } } }, { required: ["until"] }] } as const;

/**
 * A rule as the person's settings page saves it: the action's own fields, and whether it is on. Its words are optional there, and it may
 * name every page installed, however many.
 */
export const saveRuleInput = { type: "object", required: ["rule"], properties: {
  rule: { type: "object", required: ["kind"], properties: { ...addRuleInput.properties,
    surfaces: { type: "array", items: addRuleInput.properties.surfaces.items }, enabled: { type: "boolean" } } },
  rule_id: { type: "string", minLength: 1, maxLength: 200 },
} } as const;

export const addFollowUpInput = { type: "object", required: ["text", "at", "label"], properties: {
  text: { type: "string", title: "到时要做的事", pattern: "\\S" },
  at: { type: "string", format: "date-time", title: "第一次的时间", description: `${OFFSET_TIMESTAMP_FORMAT} in the future, using the offset at the target time in this turn’s time zone.` },
  repeat: { type: "string", title: "重复", oneOf: [option("none", "一次"), option("daily", "每天"), option("weekly", "每周")], description: "none runs once. daily and weekly repeat at the same time." },
  label: { type: "string", title: "定时说法", pattern: "\\S" },
} } as const;
export type AddFollowUpInput = InferActionInput<typeof addFollowUpInput>;

export const threadId = { type: "string", minLength: 1, maxLength: 160 } as const;
export const threadTarget = object({ provider_id: threadId, subject_kind: threadId, subject_id: threadId, thread_id: threadId });
export const startThreadInput = object({ target: threadTarget, message_id: threadId,
  draft: object({ text: { type: "string" }, revision: threadId }) }, ["target", "message_id"]);
export type StartThreadReply = InferActionInput<typeof startThreadInput>;
