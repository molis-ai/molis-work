import type { ActionDefinition, InferActionInput } from "../platform/actions.js";
import type { OwnedTextRef } from "../platform/ui.js";

const text = { type: "string", minLength: 1, pattern: "\\S" } as const;
const pluginId = { type: "string", minLength: 1, description: "The plugin that takes work, as assistant.scheduled.takers names it." } as const;
const folder = { type: "string", minLength: 1, description: "Which of its folders, by its ID. Needed where it has several." } as const;
/** One schedule of the plugin that keeps it, by that plugin's own name for it: every time of it is of the same line. */
const line = { type: "string", minLength: 1, maxLength: 200, description: "Your own ID of the schedule." } as const;
const runInput = { type: "object", properties: {
  request_id: { type: "string", minLength: 1, maxLength: 200, description: "The same for the same due time: a repeated call answers the conversation already opened." },
  title: { ...text, description: "The conversation's name, as the person named the schedule." },
  text: { ...text, description: "What the person wrote to be done, unchanged." },
  about: { type: "object", properties: { kind: { type: "string", minLength: 1 }, id: { type: "string", minLength: 1 }, title: text }, required: ["kind", "id"], additionalProperties: false,
    description: "The object the words are about. It is read from its owner as the conversation's own, and grants nothing. `title` says what it is there, where that is not the conversation's own title." },
  tell: { type: "object", properties: { done: { type: "string", minLength: 1 }, failed: { type: "string", minLength: 1 },
    open: { type: "object", properties: { id: { type: "string", minLength: 1 }, title: text }, required: ["id", "title"], additionalProperties: false, description: "What of yours a press on it opens, instead of the conversation." } }, required: ["done", "failed"], additionalProperties: false,
    description: "Under which of your own declared notification kinds the person is told how this round ended, instead of under the platform's." },
  line: { ...line, description: "The schedule this time belongs to, where whom the person chose for its changes is kept (assistant.scheduled.arrange). A round that hands in with report hands nothing on." },
  skills: { type: "array", uniqueItems: true, items: { type: "object", properties: {
    source: { type: "object", properties: { kind: { const: "plugin" }, plugin_id: { type: "string", minLength: 1 } }, required: ["kind", "plugin_id"], additionalProperties: false },
    skill_id: { type: "string", minLength: 1 } }, required: ["source", "skill_id"], additionalProperties: false },
    description: "Skills the round is to work by, put before it whole. Only ones the Assistant may open here by itself: one the person turned off, keeps for when they name it, or does not have is left out." },
  report: { type: "object", properties: { action: { type: "string", minLength: 1 }, input: { type: "object" } }, required: ["action"], additionalProperties: false,
    description: "The one command of your own the round hands its result in with, beside what it may read. It has to be a local_write of this project, open to Agents, that writes your own data and nothing else. `input` goes with every call and is not shown to the model, which cannot name another target. What comes of the round goes to the other plugins behind this call as well, so it reads only what each of them may read too." },
  without: { type: "array", uniqueItems: true, items: { type: "string", minLength: 1 }, description: "Permissions of your own by which nothing is read in this conversation, as if you did not hold them: what the person told you to leave alone." },
  for_plugins: { type: "array", uniqueItems: true, items: { type: "string", minLength: 1 }, description: "With `report`: the plugins, as assistant.scheduled.behind named them, that asked for this earlier and are given what comes of it. It reads only what each of them may read too, and is given none of the person's memories." },
}, required: ["request_id", "title", "text"], additionalProperties: false } as const;
const behindInput = { type: "object", properties: { plugins: { type: "array", uniqueItems: true, items: { type: "string", minLength: 1 }, description: "Those kept from an earlier call, to be named again as they are called now." } }, additionalProperties: false } as const;
const handTo = { type: "object", properties: { plugin_id: pluginId, folder }, required: ["plugin_id"], additionalProperties: false } as const;
const arrangeInput = { type: "object", properties: { line, text: { ...text, description: "What the person wrote to be done, unchanged. A time that comes with other words is not handed on." }, hand_to: { anyOf: [handTo, { type: "null" }] } },
  required: ["line", "text", "hand_to"], additionalProperties: false } as const;
const letInput = { type: "object", properties: { line, title: { ...text, description: "What the person calls the schedule." } }, required: ["line", "title"], additionalProperties: false } as const;
const readInput = { type: "object", properties: {
  work_ids: { type: "array", items: { type: "string", minLength: 1 }, uniqueItems: true }, with_reply: { type: "boolean", description: "Also answer what each one's own round replied, whole." },
  lines: { type: "array", items: { type: "string", minLength: 1 }, uniqueItems: true, description: "Schedules of yours: also answer whom the person chose to make the changes of each." },
  with_reads: { type: "boolean", description: "Also answer whose records each one's own round has looked up so far, as the platform recorded its steps." },
}, required: ["work_ids"], additionalProperties: false } as const;

export type AssistantScheduledRunInput = InferActionInput<typeof runInput>;
export type AssistantScheduledArrangeInput = InferActionInput<typeof arrangeInput>;
export type AssistantScheduledLetInput = InferActionInput<typeof letInput>;
/** Whom the person chose to make the changes of one schedule, and in which of its folders where it has several. */
export type AssistantScheduledHand = InferActionInput<typeof handTo>;

/** A plugin work can go to at a time. `lets`: the person lets the Assistant's work go there for good, in this project. `problem`: why it can take none now. */
export interface AssistantScheduledTaker { plugin_id: string; title: string; folders: Array<{ workspace_id: string; name: string }>; lets: boolean; problem?: string }

/** How the round a schedule opened a conversation with went. `waiting`: it stopped for the person. `gone`: deleted, or not one this plugin's times opened in this project. */
export interface AssistantScheduledWork { work_id: string; state: "running" | "waiting" | "succeeded" | "failed" | "gone"; reply: string | null; /** Something the round read by was taken back from the plugin since it was asked for: it `failed`, its reply is not given, and what it handed in before that is not to be kept either (C-09). */ taken_back?: true; /** With `failed`: why, where the platform has words for it. */ problem?: OwnedTextRef; /** With `with_reads`, in the order they were first asked. */ reads?: readonly AssistantScheduledRead[]; /** The person's own content nothing was read of there, as permissions of the asker's: what it said to leave alone, and what another plugin it is for may not read. */ without?: readonly string[] }
/** A plugin what comes of a time goes to; `name` null for one that is not there any more. */
export interface AssistantScheduledFor { plugin_id: string; name: string | null }
/** One source the round looked something up at, by its recorded steps and not by what it says: `failed` where every look-up there did not come through, `refused` where it may not be read; one that named something wrong does not count. */
export interface AssistantScheduledRead { provider_id: string; plugin_id?: string; name: OwnedTextRef; state: "reading" | "read" | "failed" | "refused" }
/** What such a conversation is to `services.due.watch`: an object of the plugin whose time opened it, that changes as `state` does. */
export const ASSISTANT_SCHEDULED_KIND = "assistant_scheduled_work";

/** `arranged`: of the schedules asked about, those the person chose somebody for. */
export interface AssistantScheduledAnswer { works: AssistantScheduledWork[]; arranged: Array<{ line: string; hand_to: AssistantScheduledHand }> }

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
    title: "Open a scheduled conversation", description: "Open one conversation with the Assistant in this project and have it carry out the person's standing words once. That unattended round only reads, and hands in with `report` where you name it, or else gives what has to be changed to the plugin the person chose for this schedule, if they did. Answers as soon as it has started.",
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
    output_schema: { type: "object", properties: { works: { type: "array", items: { type: "object", properties: { work_id: { type: "string" }, state: { enum: ["running", "waiting", "succeeded", "failed", "gone"] }, reply: { type: ["string", "null"] }, taken_back: { const: true }, without: { type: "array", items: { type: "string" } }, problem: { type: "object" }, reads: { type: "array", items: { type: "object" } } },
      required: ["work_id", "state", "reply"] } }, arranged: { type: "array", items: { type: "object", properties: { line: { type: "string" }, hand_to: handTo }, required: ["line", "hand_to"] } } }, required: ["works", "arranged"] } } } as ActionDefinition<InferActionInput<typeof readInput>, AssistantScheduledAnswer>,
  behind: { capability_id: "assistant.scheduled.behind", provider_id: "system.assistant.rules", operation: "query", action: { ...shared,
    title: "Read who a time is set for", description: "Read which other plugins stand behind this call: one that sets a time of yours, or has the Assistant or another plugin set it, will be given what comes of it. Keep their ids with the time and give them as `for_plugins` when it comes.",
    title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-behind.title" }, description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-behind.description" },
    kind: "query", effect: "read", permissions: ["agent:run"], input_schema: behindInput,
    output_schema: { type: "object", properties: { plugins: { type: "array", items: { type: "object", properties: { plugin_id: { type: "string" }, name: { type: ["string", "null"] } }, required: ["plugin_id", "name"] } } }, required: ["plugins"] } } } as ActionDefinition<InferActionInput<typeof behindInput>, { plugins: AssistantScheduledFor[] }>,
  stop: { capability_id: "assistant.scheduled.stop", provider_id: "system.assistant.rules", operation: "command", action: { ...shared,
    title: "Stop a scheduled conversation", description: "Stop the round this plugin opened with assistant.scheduled.run, while it is still at that or stands still for the person. What the person went on to say there is theirs and goes on. One that is over or gone stays as it is.",
    title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-stop.title" }, description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-scheduled-stop.description" },
    kind: "operation", effect: "local_write", permissions: ["agent:run"], execution: { cost: "none" }, input_schema: { type: "object", properties: { work_id: { type: "string", minLength: 1 } }, required: ["work_id"], additionalProperties: false },
    output_schema: { type: "object", properties: { stopped: { type: "boolean" } }, required: ["stopped"] } } } as ActionDefinition<{ work_id: string }, { stopped: boolean }>,
};
