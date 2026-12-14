import { methodBody } from "./native-markdown.js";
import { BUSINESS_HOST_TOOLS, type AgentManifest, type PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

export const TODO_ORGANIZER_ROLE = "organizer";

/**
 * 待办整理师: an optional specialist the Assistant can hand organizing to, or the person can pick. A business role: no
 * directory, only the unified actions it is given; every write still goes through the person's review.
 */
export const todoAgentManifest: AgentManifest = {
  roles: [
    { role_id: TODO_ORGANIZER_ROLE, name: "待办整理师", execution: "operate", workspace: "business",
      prompts: ["todo-organizer"], host_tools: [...BUSINESS_HOST_TOOLS] },
  ],
};

/**
 * Methods Todo offers to other Agents (the Assistant, 待办整理师 as a Character) for business work. Each is declared in
 * the Manifest's `methods` with the same id, version, name, summary, tools, description, when_to_use, when_not_to_use and
 * applies_to; the Host registers the body from here. `applies_to` is "assistant" because both methods work through the business
 * tools (read-capability, change-capability), which Coding's roles do not have and a method's tools never widen.
 */
export const todoSkills: readonly PluginMethodDefinition[] = [
  {
    skill_id: "todo-organize", name: "Organize todos",
    summary: "Use when the user wants tasks extracted from mail, files, meeting notes, web pages, or current content, checks for missed tasks, or asks how an email affects plans. Present candidates for confirmation first.",
    tools: ["find-capabilities", "read-capability", "change-capability", "ask-user"],
    description: "Use when the user wants tasks extracted from mail, files, meeting notes, web pages, or current content, checks for missed tasks, or asks how an email affects plans. Present candidates for confirmation first.",
    when_to_use: "There is material to turn into tasks, recent incoming material to check for omissions, or an email whose effect on plans needs review.",
    when_not_to_use: "Don’t use to advance an existing task (use Advance a todo), or simply to add, list, or update a todo.",
    applies_to: "assistant",
    body: methodBody("todo-organize"),
  },
  {
    skill_id: "todo-advance", name: "Advance a todo",
    summary: "Use when the user asks to move a specific todo forward. Clarify the next step and blockers, draft useful outputs, and propose status changes without applying them unasked.",
    tools: ["find-capabilities", "read-capability", "change-capability", "ask-user"],
    description: "Use when the user asks to move a specific todo forward. Clarify the next step and blockers, draft useful outputs, and propose status changes without applying them unasked.",
    when_to_use: "The user has a specific todo and wants help drafting messages, preparing questions, writing a brief, or arranging time and reminders.",
    when_not_to_use: "Don’t use to extract new tasks from material (use Organize todos), or merely to list todos or change status.",
    applies_to: "assistant",
    body: methodBody("todo-advance"),
  },
];
