import type { ActionDefinition, InferActionInput } from "../platform/actions.js";

const text = { type: "string", minLength: 1, pattern: "\\S" } as const;
const pluginId = { type: "string", minLength: 1, description: "The plugin that takes work, as assistant.scheduled.takers names it." } as const;
const folder = { type: "string", minLength: 1, description: "Which of its folders, by its ID. Needed where it has several." } as const;
/** One schedule of the plugin that keeps it, by that plugin's own name for it: every time of it is of the same line. */
const line = { type: "string", minLength: 1, maxLength: 200, description: "Your own ID of the schedule." } as const;
const runInput = { type: "object", properties: {
  request_id: { type: "string", minLength: 1, maxLength: 200, description: "The same for the same due time: a repeated call answers the conversation already opened." },
  title: { ...text, description: "The conversation's name, as the person named the schedule." },
  text: { ...text, description: "What the person wrote to be done, unchanged." },
  about: { type: "object", properties: { kind: { type: "string", minLength: 1 }, id: { type: "string", minLength: 1 } }, required: ["kind", "id"], additionalProperties: false,
    description: "The object the words are about. It is read from its owner as the conversation's own, and grants nothing." },
  tell: { type: "object", properties: { done: { type: "string", minLength: 1 }, failed: { type: "string", minLength: 1 } }, required: ["done", "failed"], additionalProperties: false,
    description: "Under which of your own declared notification kinds the person is told how this round ended, instead of under the platform's." },
  line: { ...line, description: "The schedule this time belongs to, where whom the person chose for its changes is kept (assistant.scheduled.arrange)." },
}, required: ["request_id", "title", "text"], additionalProperties: false } as const;
const handTo = { type: "object", properties: { plugin_id: pluginId, folder }, required: ["plugin_id"], additionalProperties: false } as const;
const arrangeInput = { type: "object", properties: { line, text: { ...text, description: "What the person wrote to be done, unchanged. A time that comes with other words is not handed on." }, hand_to: { anyOf: [handTo, { type: "null" }] } },
  required: ["line", "text", "hand_to"], additionalProperties: false } as const;
const letInput = { type: "object", properties: { line, title: { ...text, description: "What the person calls the schedule." } }, required: ["line", "title"], additionalProperties: false } as const;
const readInput = { type: "object", properties: {
  work_ids: { type: "array", items: { type: "string", minLength: 1 }, uniqueItems: true }, with_reply: { type: "boolean", description: "Also answer what each one's own round replied, whole." },
  lines: { type: "array", items: { type: "string", minLength: 1 }, uniqueItems: true, description: "Schedules of yours: also answer whom the person chose to make the changes of each." },
}, required: ["work_ids"], additionalProperties: false } as const;

export type AssistantScheduledRunInput = InferActionInput<typeof runInput>;
export type AssistantScheduledArrangeInput = InferActionInput<typeof arrangeInput>;
export type AssistantScheduledLetInput = InferActionInput<typeof letInput>;
/** Whom the person chose to make the changes of one schedule, and in which of its folders where it has several. */
export type AssistantScheduledHand = InferActionInput<typeof handTo>;

/** A plugin work can go to at a time. `lets`: the person lets the Assistant's work go there for good, in this project. `problem`: why it can take none now. */
export interface AssistantScheduledTaker { plugin_id: string; title: string; folders: Array<{ workspace_id: string; name: string }>; lets: boolean; problem?: string }

/** How the round a schedule opened a conversation with went. `waiting`: it stopped for the person. `gone`: deleted, or not one this plugin's times opened in this project. */
export interface AssistantScheduledWork { work_id: string; state: "running" | "waiting" | "succeeded" | "failed" | "gone"; reply: string | null }

/** `arranged`: of the schedules asked about, those the person chose somebody for. */
export interface AssistantScheduledRead { works: AssistantScheduledWork[]; arranged: Array<{ line: string; hand_to: AssistantScheduledHand }> }

const shared = { scope: "project", scheduling: "concurrent", audiences: ["plugin"], subject_kinds: [] } as const;
/**
 * How a plugin that keeps times for the person has the Assistant do something then (`system.assistant.rules`, batch 125): each time is an
 * ordinary conversation of its own, whose unattended first round only reads. What has to be changed goes to the plugin the person chose for that schedule
 * (`arrange`; decision 129 ⑨), while they let the Assistant's work go there for good (`let`). Who that is stays with the Assistant, and only a call the
 * person or their Assistant set off chooses it: a plugin cannot have work handed on in their name. The keeper gets the conversation's id and later its state;
 * the conversation, its task board and its cost are the Assistant's as any other's.
 */
export const assistantScheduledActions = {
  run: { capability_id: "assistant.scheduled.run", provider_id: "system.assistant.rules", operation: "command", action: { ...shared,
    title: "Open a scheduled conversation", description: "Open one conversation with the Assistant in this project and have it carry out the person's standing words once. That unattended round only reads, and gives what has to be changed to the plugin the person chose for this schedule, if they did. Answers as soon as it has started.",
    title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-run.title" }, description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-run.description" },
    kind: "operation", effect: "local_write", permissions: ["agent:run"], execution: { cost: "metered" }, input_schema: runInput,
    output_schema: { type: "object", properties: { work_id: { type: "string" } }, required: ["work_id"] } } } as ActionDefinition<AssistantScheduledRunInput, { work_id: string }>,
  takers: { capability_id: "assistant.scheduled.takers", provider_id: "system.assistant.rules", operation: "query", action: { ...shared,
    title: "List who can take scheduled work", description: "List the plugins that can make the changes a schedule needs in this project, with their folders and whether the person lets the Assistant's work go there for good.",
    title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-takers.title" }, description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-takers.description" },
    kind: "query", effect: "read", permissions: ["agent:run"], input_schema: { type: "object", properties: {}, additionalProperties: false },
    output_schema: { type: "object", properties: { takers: { type: "array", items: { type: "object", properties: { plugin_id: { type: "string" }, title: { type: "string" }, lets: { type: "boolean" }, problem: { type: "string" },
      folders: { type: "array", items: { type: "object", properties: { workspace_id: { type: "string" }, name: { type: "string" } }, required: ["workspace_id", "name"] } } }, required: ["plugin_id", "title", "folders", "lets"] } } }, required: ["takers"] } } } as ActionDefinition<Record<string, never>, { takers: AssistantScheduledTaker[] }>,
  arrange: { capability_id: "assistant.scheduled.arrange", provider_id: "system.assistant.rules", operation: "command", action: { ...shared,
    title: "Choose who makes the changes of a schedule", description: "Keep whom the person chose to make the changes one of your schedules needs, or take it back with null. Choosing takes a call the person or their Assistant set off. Answers whether the person already lets the Assistant's work go there for good: until they do (assistant.scheduled.let), its times only read.",
    title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-arrange.title" }, description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-arrange.description" },
    kind: "operation", effect: "local_write", permissions: ["agent:run"], input_schema: arrangeInput,
    output_schema: { type: "object", properties: { lets: { type: "boolean" } }, required: ["lets"] } } } as ActionDefinition<AssistantScheduledArrangeInput, { lets: boolean }>,
  let: { capability_id: "assistant.scheduled.let", provider_id: "system.assistant.rules", operation: "command", action: { ...shared,
    title: "Ask to let scheduled work go to a plugin", description: "Ask the person to let the Assistant's work go for good to the plugin chosen for this schedule, as nobody is there when its time comes. Nothing is asked while they already do. The card stands in the conversation this was asked for in, else on your page, and the call waits for the answer.",
    title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-let.title" }, description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-let.description" },
    kind: "operation", effect: "local_write", permissions: ["agent:run"], input_schema: letInput,
    output_schema: { type: "object", properties: { lets: { type: "boolean" } }, required: ["lets"] } } } as ActionDefinition<AssistantScheduledLetInput, { lets: boolean }>,
  read: { capability_id: "assistant.scheduled.read", provider_id: "system.assistant.rules", operation: "query", action: { ...shared,
    title: "Read scheduled conversations", description: "Read how the rounds this plugin opened with assistant.scheduled.run went, and what they replied when asked for, unless another plugin's call stands behind this one. What the person said there afterwards is not told.",
    title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-read.title" }, description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-read.description" },
    kind: "query", effect: "read", permissions: ["agent:run"], input_schema: readInput,
    output_schema: { type: "object", properties: { works: { type: "array", items: { type: "object", properties: { work_id: { type: "string" }, state: { enum: ["running", "waiting", "succeeded", "failed", "gone"] }, reply: { type: ["string", "null"] } },
      required: ["work_id", "state", "reply"] } }, arranged: { type: "array", items: { type: "object", properties: { line: { type: "string" }, hand_to: handTo }, required: ["line", "hand_to"] } } }, required: ["works", "arranged"] } } } as ActionDefinition<InferActionInput<typeof readInput>, AssistantScheduledRead>,
};
