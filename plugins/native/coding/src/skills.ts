import { methodBody } from "./native-markdown.js";
import type { PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { CHECK_PAGE_SKILL, CODING_PLUGIN_ID } from "./contract.js";
import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { UiContributionDeclaration, UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginActionClient, PluginExecutionControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { skillCatalogActions, type SkillUnavailableReason } from "@molis-ai/molis-work-contracts/services/skills";
import type { CodingActivation } from "./route-activation.js";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";

/**
 * Coding's Skills (its Manifest's `methods`), in the shared catalog like any plugin's: a round reads one when its task needs it, and the person picks one,
 * turns it off or tries it. The builder's role carries how to run and wait on background commands (`AgentRoleDeclaration.skills`).
 */
export const codingMethods: readonly PluginMethodDefinition[] = [
  { skill_id: "coding-review-change", name: "Review changes",
    summary: "Find problems against the actual code and requirements, separating confirmed risks from items still to verify.",
    description: "Use when asked to review code or a set of changes. Reads the implementation, its callers and the tests, and reports only problems with evidence, without changing files.",
    when_to_use: "The person asks for a review of code, a diff, a branch or a pull request.",
    when_not_to_use: "The person wants the problems fixed as well (use Find and fix a problem).",
    applies_to: "coding", tools: [], body: methodBody("coding-review-change") },
  { skill_id: "coding-diagnose-fix", name: "Find and fix a problem",
    summary: "Find a reproducible cause first, then make the smallest fix and check both failure and recovery.",
    description: "Use when something is broken and the cause is not known yet. Reproduces it, tells the hypotheses apart, changes only the relevant code and checks the failure and the recovery.",
    when_to_use: "A bug, a failing test or a behavior that differs from what is expected.",
    when_not_to_use: "New behavior is to be built (use Implement a requirement).",
    applies_to: "coding", tools: [], body: methodBody("coding-diagnose-fix") },
  { skill_id: "coding-implement-change", name: "Implement a requirement",
    summary: "Connect the whole user path along the existing structure, checking the differences and when it is done.",
    description: "Use when a requirement is to be built across several places. Follows the dependency order, reuses what exists and checks the whole path against what counts as done.",
    when_to_use: "A feature or a change in behavior that touches more than one part of the code.",
    when_not_to_use: "A single small edit, or a problem whose cause is still to be found (use Find and fix a problem).",
    applies_to: "coding", tools: [], body: methodBody("coding-implement-change") },
  { skill_id: CHECK_PAGE_SKILL, name: "Check the changed page",
    summary: "Open the page you changed, use it at desktop and phone width, and fix what is wrong before calling it done.",
    description: "Use after changing what a page shows or does. Runs the project, opens the page in the side-panel browser, follows the changed path at the widths that matter, takes screenshots, and fixes and looks again.",
    when_to_use: "A change affects what a person sees or does on a page, before the work is reported as done.",
    when_not_to_use: "Nothing on a page changed, or the page can only be reached by paying, sending or deleting something real.",
    applies_to: "coding", tools: [], body: methodBody("coding-check-page") },
  { skill_id: "coding-git-delivery", name: "Prepare delivery",
    summary: "Check the branch, changes and evidence from checks, and prepare the commit and delivery within the access already granted.",
    description: "Use when finished work is to be committed, pushed or handed over. Checks the branch, the unrelated changes and the evidence, and does only what the task authorizes.",
    when_to_use: "The person asks to commit, push, open a pull request or prepare the work for delivery.",
    when_not_to_use: "Only a commit message is needed (use Commit messages).",
    applies_to: "coding", tools: [], body: methodBody("coding-git-delivery") },
  { skill_id: "background-commands", name: "Background commands and checkers",
    summary: "Run long commands in the background and wait on them, or on an outside result, without model calls.",
    description: "Start a long test run, build or service in the background, wait for it without polling, and wait on a result file or a query's state with a checker. Use it when a command or an outside result takes long enough to end the round.",
    when_to_use: "A test run, build or service takes long, or the step depends on a file or state another program produces.",
    when_not_to_use: "A command that finishes quickly; waiting on a person's decision or a subjective judgment.",
    applies_to: "coding", tools: [], body: methodBody("background-commands") },
  { skill_id: "commit-messages", name: "Commit messages",
    summary: "Write a Git commit message: a concise title and bullets on what changed and why.",
    description: "Use when writing or reviewing a Git commit message for a set of changes, so the title says what the change does and the bullets say what changed and why.",
    when_to_use: "A commit message is to be written or reviewed.",
    when_not_to_use: "Deciding whether to commit, push or merge (use Prepare delivery).",
    applies_to: "coding", tools: [], body: methodBody("commit-messages") },
];

// Merged from prompts.ts
/** Everything Coding tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const codingPrompts: readonly PromptDeclaration[] = [
  // The product's own constraints, shared by every role. Its own layer so a role's wording cannot quietly replace it.
  { prompt_id: "coding-base", kind: "agent", class: "editable", reply_language: "follow", layer: "base",
    title: { key: "coding.agent-prompt.coding-base.title" } },
  { prompt_id: "coding-planner", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-planner.title" } },
  { prompt_id: "coding-reader", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-reader.title" } },
  { prompt_id: "coding-reviewer", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-reviewer.title" } },
  { prompt_id: "coding-builder", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-builder.title" } },
  { prompt_id: "coding-compaction", kind: "agent", class: "editable", reply_language: "none",
    title: { key: "coding.agent-prompt.coding-compaction.title" }, purpose: { key: "coding.agent-prompt.coding-compaction.purpose" } },
  { prompt_id: "coding.rerun-check", kind: "instruction", class: "internal", reply_language: "none", person_words: false,
    title: { key: "coding.agent-prompt.rerun-check.title" }, purpose: { key: "coding.agent-prompt.rerun-check.purpose" } },
  { prompt_id: "coding.board-go-on", kind: "instruction", class: "internal", reply_language: "none", person_words: false,
    title: { key: "coding.agent-prompt.board-go-on.title" }, purpose: { key: "coding.agent-prompt.board-go-on.purpose" } },
  { prompt_id: "coding.answered-go-on", kind: "instruction", class: "internal", reply_language: "none", person_words: false,
    title: { key: "coding.agent-prompt.answered-go-on.title" }, purpose: { key: "coding.agent-prompt.answered-go-on.purpose" } },
  { prompt_id: "coding.commit-draft", kind: "instruction", class: "editable", reply_language: "follow", person_words: false,
    title: { key: "coding.agent-prompt.coding-commit-draft.title" }, purpose: { key: "coding.agent-prompt.coding-commit-draft.purpose" },
    used_by: [{ key: "coding.agent-prompt.coding-commit-draft.used-by-1" }],
    skills: [{ source: { kind: "plugin", plugin_id: CODING_PLUGIN_ID }, skill_id: "commit-messages" }] },
  // A name for a conversation, written by the model: the person's first request stays whole and is never cut into a title (decision 91).
  { prompt_id: "coding.session-title", kind: "instruction", class: "editable", reply_language: "follow", person_words: false,
    title: { key: "coding.agent-prompt.coding-session-title.title" }, purpose: { key: "coding.agent-prompt.coding-session-title.purpose" },
    used_by: [{ key: "coding.agent-prompt.coding-session-title.used-by-1" }],
    memory_cards: [{ provider_id: "system.assistant", category_id: "conversation", card_id: "naming", reason: "Follows your naming preferences when titling conversations", reason_text: { key: "coding.agent-prompt.coding-session-title.naming-reason" } }] },
];

// Merged from ui.ts
export const CODING_UI_CONTRIBUTION_ID = "io.molis.work.native.coding.ui.v1";
export const CODING_SETTINGS_UI_CONTRIBUTION_ID = "io.molis.work.native.coding.settings.v1";

export const codingUiContribution: UiPageContribution = definePrimaryPageContribution(CODING_UI_CONTRIBUTION_ID, "Coding", {
  surfaces: [
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    { surface_id: "tasks", target_slot_id: "workbench.side", format: "declarative-html" },
  ],
});

export const codingUiDescriptor: UiContributionDeclaration = codingUiContribution.descriptor;

export const codingSettingsDescriptor: UiContributionDeclaration = {
  contribution_id: CODING_SETTINGS_UI_CONTRIBUTION_ID,
  kind: "settings-page",
  label: "Coding",
  surfaces: [
    { surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" },
  ],
  slots: [],
};

export const codingSettingsContribution: UiPageContribution = { descriptor: codingSettingsDescriptor };

// Merged from skill-choices.ts
/** One Skill the method menu offers: Coding's own, or one of the shared catalog (`skills.catalog.list@1`); never its body. */
export interface CodingSkillChoice {
  ref: SkillSelection;
  name: string;
  description: string;
  /** The body's opening, shown when the person asks to look at a Skill. */
  excerpt: string;
  available: boolean;
  reason?: SkillUnavailableReason;
  /**
   * A `manual` Skill of another plugin: only the Assistant can name it (D-1), so the menu shows it and does not keep it for the session;
   * a round that asks for it anyway is refused `not_named`.
   */
  assistant_only: boolean;
}

/** The UI view of the catalog, under the same installation and request as the method menu. A revoked catalog
 * must not prevent the person from viewing completed work. Cancellation still cancels the read. */
export async function displayCatalog(actions: PluginActionClient | undefined, control?: PluginExecutionControl) {
  if (!actions) return [];
  try {
    return (await actions.invoke(skillCatalogActions.list, { applies_to: "coding", states: ["auto", "manual"] }, control)).skills;
  } catch (error) {
    const failure = error as { code?: string; kind?: string } | undefined;
    if (!control?.signal?.aborted && (failure?.kind === "forbidden" || failure?.kind === "unavailable"
      || failure?.code === "actions.dependency_missing" || failure?.code === "actions.forbidden" || failure?.code === "actions.plugin_permission")) return [];
    throw error;
  }
}

/** The Skills the method menu lists: the catalog's that are on in this scope, those written for Coding first (SKP-03), read as this installation with its own `skills:read`. */
export async function codingSkillChoices(a: CodingActivation, actions: PluginActionClient): Promise<CodingSkillChoice[]> {
  const listed = await displayCatalog(actions);
  return listed.map(entry => ({ ref: entry.ref, name: entry.name, description: entry.description, excerpt: entry.excerpt,
    available: entry.availability.available, ...(entry.availability.available ? {} : { reason: entry.availability.reason }),
    assistant_only: entry.state === "manual" && entry.ref.install_id !== a.context.install_id }));
}
