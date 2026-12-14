import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { TODO_PLUGIN_ID } from "./contract.js";

/** Both organizing instructions follow the same method, the one the Todo organizer and the Assistant read as a Skill. */
const FIND_WORK = [{ source: { kind: "plugin" as const, plugin_id: TODO_PLUGIN_ID }, skill_id: "todo-find-work" }];

/** Everything Todo tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const todoPrompts: readonly PromptDeclaration[] = [
  // All organizing paths share the same editable basic method, including the specialist.
  { prompt_id: "todo.organize.basic", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "todo.agent-prompt.todo-organize-basic.title" }, purpose: { key: "todo.agent-prompt.todo-organize-basic.purpose" },
    used_by: [{ key: "todo.agent-prompt.todo-organize-basic.used-by-1" }, { key: "todo.agent-prompt.todo-organize-basic.used-by-2" }, { key: "todo.agent-prompt.todo-organize-organizer.used-by-1" }],
    skills: FIND_WORK },
  // What the specialist's method adds, used when the person chose the Todo organizer: sent after `todo.organize.basic`, so an edit of the basic rules holds here too.
  { prompt_id: "todo.organize.organizer", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "todo.agent-prompt.todo-organize-organizer.title" }, purpose: { key: "todo.agent-prompt.todo-organize-organizer.purpose" },
    used_by: [{ key: "todo.agent-prompt.todo-organize-organizer.used-by-1" }], skills: FIND_WORK },
  // Quick entry's date reading: the model describes what the date words of a one-line todo mean, in any language; Todo counts the day.
  { prompt_id: "todo.dates.read", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "todo.agent-prompt.todo-dates-read.title" }, purpose: { key: "todo.agent-prompt.todo-dates-read.purpose" },
    used_by: [{ key: "todo.agent-prompt.todo-dates-read.used-by-1" }] },
  { prompt_id: "todo-organizer", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "todo.agent-prompt.todo-organizer.title" }, purpose: { key: "todo.agent-prompt.todo-organizer.purpose" },
    used_by: [{ key: "todo.agent-prompt.todo-organize-organizer.used-by-1" }] },
];
