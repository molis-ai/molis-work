import { arraySchema as array, nullableSchema as nullable, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelRequest, PluginModelResult, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";

export type TodoModelCall = (prompt: PromptCall, options: Pick<PluginModelRequest, "signal" | "system" | "text_materials"> & { output: PluginModelSchemaOutput }) =>
  Promise<Pick<PluginModelResult, "value" | "text" | "json_invalid" | "truncated"> & Partial<Pick<PluginModelResult, "validateResult">>>;

export function replyFlags({ json_invalid, truncated }: Pick<PluginModelResult, "json_invalid" | "truncated">) {
  return { ...(json_invalid ? { json_invalid } : {}), ...(truncated ? { truncated } : {}) };
}

const text = { type: "string" } as const;
const bool = { type: "boolean" } as const;
const clock = { type: "string", pattern: "^(?:[01]\\d|2[0-3]):[0-5]\\d$" } as const;
const time = nullable(clock);
const date = nullable({ type: "string", format: "date" });
const offset = { type: "integer" } as const;
const weekday = { type: "integer", minimum: 1, maximum: 7 } as const;
const day = { type: "integer", minimum: 1, maximum: 31 } as const;
const material = { type: "integer", minimum: 1 } as const;

/** How the words locate a day. Quick entry and the organizer count from different anchors. */
const when = { anyOf: [
  object({ kind: { enum: ["date"] }, year: nullable({ type: "integer", minimum: 1900, maximum: 2999 }), month: { type: "integer", minimum: 1, maximum: 12 }, day, time }, ["kind", "month", "day"]),
  object({ kind: { enum: ["days"] }, offset, time }, ["kind", "offset"]),
  object({ kind: { enum: ["week"] }, offset, weekday, time }, ["kind", "offset", "weekday"]),
  object({ kind: { enum: ["weekday"] }, weekday, time }, ["kind", "weekday"]),
  object({ kind: { enum: ["month"] }, offset, day: { anyOf: [day, { enum: ["last"] }] }, time }, ["kind", "offset", "day"]),
  object({ kind: { enum: ["month_day"] }, day, time }, ["kind", "day"]),
  object({ kind: { enum: ["time"] }, time: clock }),
] } as const;

export const TODO_DATES_REPLY_SCHEMA = object({ dates: array(object({
  phrase: text, when, by: bool, remind: bool, ambiguity: nullable(text),
}, ["phrase", "when"])) });
export type TodoDatesReply = InferActionInput<typeof TODO_DATES_REPLY_SCHEMA>;

const changes = object({ title: nullable(text), due_date: date, due_time: time, planned_date: date, notes: nullable(text) }, []);
const candidate = object({
  ref: text, kind: { enum: ["request", "commitment", "waiting", "suggestion"] }, title: { ...text, pattern: "\\S" }, why: text,
  owner: object({ who: text, stated: bool }), due: object({ phrase: nullable(text), date, time, when: nullable(when), ambiguity: nullable(text) }, []),
  suggested_date: date, topic: nullable(text), waiting: nullable(object({ who: text, what: text })),
  evidence: array(object({ material, excerpt: text })), uncertain: array(text), depends_on: array(text),
  existing: nullable(object({ id: text, relation: { enum: ["same", "update", "conflict", "maybe_done"] }, changes, reason: text }, ["id", "relation"])),
}, ["kind", "title"]);

export const TODO_ORGANIZE_REPLY_SCHEMA = object({ candidates: array(candidate), reference_only: array(object({ material, summary: text })) });
export type TodoOrganizeReply = InferActionInput<typeof TODO_ORGANIZE_REPLY_SCHEMA>;
