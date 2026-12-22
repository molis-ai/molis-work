import type { ActionDefinition, InferActionInput } from "../platform/actions.js";

const text = { type: "string", minLength: 1, pattern: "\\S" } as const;
const runInput = { type: "object", properties: {
  request_id: { type: "string", minLength: 1, maxLength: 200, description: "The same for the same due time: a repeated call answers the conversation already opened." },
  title: { ...text, description: "The conversation's name, as the person named the schedule." },
  text: { ...text, description: "What the person wrote to be done, unchanged." },
  folder_id: { type: "string", minLength: 1, description: "A directory of this project to read files in. Omit to read none." },
  about: { type: "object", properties: { kind: { type: "string", minLength: 1 }, id: { type: "string", minLength: 1 } }, required: ["kind", "id"], additionalProperties: false,
    description: "The object the words are about. It is read from its owner as the conversation's own, and grants nothing." },
}, required: ["request_id", "title", "text"], additionalProperties: false } as const;
const readInput = { type: "object", properties: {
  work_ids: { type: "array", items: { type: "string", minLength: 1 }, uniqueItems: true }, with_reply: { type: "boolean", description: "Also answer the last reply of each, whole." },
}, required: ["work_ids"], additionalProperties: false } as const;

export type AssistantScheduledRunInput = InferActionInput<typeof runInput>;

/** One conversation a schedule opened. `waiting`: it stopped for the person. `gone`: deleted, or not this project's. */
export interface AssistantScheduledWork { work_id: string; state: "running" | "waiting" | "succeeded" | "failed" | "gone"; reply: string | null }

const shared = { scope: "project", scheduling: "concurrent", audiences: ["plugin"], subject_kinds: [] } as const;
/**
 * How a plugin that keeps times for the person has the Assistant do something then (`system.assistant.rules`, batch 125): each time is an
 * ordinary conversation of its own, whose unattended first round only reads. The plugin gets the conversation's id and later its state;
 * the conversation, its task board and its cost are the Assistant's as any other's.
 */
export const assistantScheduledActions = {
  run: { capability_id: "assistant.scheduled.run", provider_id: "system.assistant.rules", operation: "command", action: { ...shared,
    title: "Open a scheduled conversation", description: "Open one conversation with the Assistant in this project and have it carry out the person's standing words once. That unattended round only reads. Answers as soon as it has started.",
    title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-run.title" }, description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-run.description" },
    kind: "operation", effect: "local_write", permissions: ["agent:run"], execution: { cost: "metered" }, input_schema: runInput,
    output_schema: { type: "object", properties: { work_id: { type: "string" } }, required: ["work_id"] } } } as ActionDefinition<AssistantScheduledRunInput, { work_id: string }>,
  read: { capability_id: "assistant.scheduled.read", provider_id: "system.assistant.rules", operation: "query", action: { ...shared,
    title: "Read scheduled conversations", description: "Read how conversations opened by assistant.scheduled.run stand, and their last reply when asked for.",
    title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-read.title" }, description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-read.description" },
    kind: "query", effect: "read", permissions: ["agent:run"], input_schema: readInput,
    output_schema: { type: "object", properties: { works: { type: "array", items: { type: "object", properties: { work_id: { type: "string" }, state: { enum: ["running", "waiting", "succeeded", "failed", "gone"] }, reply: { type: ["string", "null"] } },
      required: ["work_id", "state", "reply"] } } }, required: ["works"] } } } as ActionDefinition<InferActionInput<typeof readInput>, { works: AssistantScheduledWork[] }>,
};
