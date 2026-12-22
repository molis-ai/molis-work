import { methodBody } from "./native-markdown.js";
import type { AgentSkillDefinition, PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { autoCatalog, ownMethodText } from "./words.js";
import { CODING_PLUGIN_ID } from "./contract.js";
import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { UiContributionDeclaration, UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginActionClient, PluginExecutionControl, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { SKILL_EXCERPT_CHARS, skillCatalogActions, type SkillUnavailableReason } from "@molis-ai/molis-work-contracts/services/skills";
import type { CodingActivation } from "./route-activation.js";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";

/** Authored product methods; Skills are versionless and always use the latest copy. */
export const codingSkills: readonly AgentSkillDefinition[] = [
  { skill_id: "coding-review-change", name: "Review changes", summary: "Find problems against the actual code and requirements, separating confirmed risks from items still to verify.", tools: ["read-file", "search"],
    body: methodBody("coding-review-change") },
  { skill_id: "coding-diagnose-fix", name: "Find and fix a problem", summary: "Find a reproducible cause first, then make the smallest fix and check both failure and recovery.", tools: ["read-file", "search", "edit-file", "run-command"],
    body: methodBody("coding-diagnose-fix") },
  { skill_id: "coding-implement-change", name: "Implement a requirement", summary: "Connect the whole user path along the existing structure, checking the differences and when it is done.", tools: ["read-file", "search", "write", "edit-file", "run-command"],
    body: methodBody("coding-implement-change") },
  { skill_id: "coding-git-delivery", name: "Prepare delivery", summary: "Check the branch, changes and evidence from checks, and prepare the commit and delivery within the access already granted.", tools: ["read-file", "run-command"],
    body: methodBody("coding-git-delivery") },
];

/**
 * Methods Coding offers through its Manifest's `methods`, for the roles that carry them (`AgentRoleDeclaration.skills`): the builder reads
 * how to run and wait on background commands when its task needs one, instead of carrying it in every round's prompt.
 */
export const codingMethods: readonly PluginMethodDefinition[] = [
  { skill_id: "background-commands", name: "Background commands and checkers",
    summary: "Run long commands in the background and wait on them, or on an outside result, without model calls.",
    description: "Start a long test run, build or service in the background, wait for it without polling, and wait on a result file or a query's state with a checker. Use it when a command or an outside result takes long enough to end the round.",
    when_to_use: "A test run, build or service takes long, or the step depends on a file or state another program produces.",
    when_not_to_use: "A command that finishes quickly; waiting on a person's decision or a subjective judgement.",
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
  { prompt_id: "coding-writer", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-writer.title" } },
  { prompt_id: "coding-reviewer", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-reviewer.title" } },
  { prompt_id: "coding-builder", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-builder.title" } },
  { prompt_id: "coding-coordinator", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-coordinator.title" } },
  { prompt_id: "coding-writers", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-writers.title" } },
  { prompt_id: "coding-compaction", kind: "agent", class: "editable", reply_language: "none",
    title: { key: "coding.agent-prompt.coding-compaction.title" }, purpose: { key: "coding.agent-prompt.coding-compaction.purpose" } },
  { prompt_id: "coding.commit-draft", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-commit-draft.title" }, purpose: { key: "coding.agent-prompt.coding-commit-draft.purpose" },
    used_by: [{ key: "coding.agent-prompt.coding-commit-draft.used-by-1" }],
    skills: [{ source: { kind: "plugin", plugin_id: CODING_PLUGIN_ID }, skill_id: "commit-messages" }] },
  // Follows the language of the conversation it summarizes.
  { prompt_id: "coding.history-summary", kind: "instruction", class: "editable", reply_language: "none",
    title: { key: "coding.agent-prompt.coding-history-summary.title" }, purpose: { key: "coding.agent-prompt.coding-history-summary.purpose" },
    used_by: [{ key: "coding.agent-prompt.coding-history-summary.used-by-1" }] },
  // A name for a conversation, written by the model: the person's first request stays whole and is never cut into a title (decision 91).
  { prompt_id: "coding.session-title", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "coding.agent-prompt.coding-session-title.title" }, purpose: { key: "coding.agent-prompt.coding-session-title.purpose" },
    used_by: [{ key: "coding.agent-prompt.coding-session-title.used-by-1" }] },
  { prompt_id: autoCatalog.prompt_id, kind: "instruction", class: "editable", reply_language: "none",
    title: autoCatalog.title, purpose: { key: "coding.agent-prompt.coding-auto-skill-catalog.purpose" },
    used_by: [{ key: "coding.agent-prompt.coding-auto-skill-catalog.used-by-1" }] },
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

/**
 * Coding's own Skills (its Agent Manifest's `skills`) as a `SkillSelection` names them: from this installation, which the Host checks against
 * its record when a round starts (specs/capability-pack/contract-design.md §3.1). They are not in the catalog's three states.
 */
export function ownSkillRefs(context: Pick<PluginStartContext, "plugin_id" | "install_id">): Array<{ ref: SkillSelection; skill: (typeof codingSkills)[number] }> {
  const source = { kind: "plugin" as const, plugin_id: context.plugin_id };
  return codingSkills.map(skill => ({ skill, ref: { source, skill_id: skill.skill_id, install_id: context.install_id } }));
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

/**
 * The Skills the method menu lists: Coding's own, then the catalog's for Coding (an Assistant-only one is not among them, SKP-03) that
 * are on in this scope, read as this installation with its own `skills:read`. A host without the catalog lists only Coding's own.
 */
export async function codingSkillChoices(a: CodingActivation, actions: PluginActionClient): Promise<CodingSkillChoice[]> {
  const own = ownSkillRefs(a.context).map(({ ref, skill }) => ({
    ref,
    name: ownMethodText(skill.skill_id, "name", skill.name),
    description: ownMethodText(skill.skill_id, "description", skill.summary),
    excerpt: [...skill.body].slice(0, SKILL_EXCERPT_CHARS).join(""),
    available: true,
    assistant_only: false,
  }));
  const listed = await displayCatalog(actions);
  return [...own, ...listed.map(entry => ({ ref: entry.ref, name: entry.name, description: entry.description, excerpt: entry.excerpt,
    available: entry.availability.available, ...(entry.availability.available ? {} : { reason: entry.availability.reason }),
    assistant_only: entry.state === "manual" && entry.ref.install_id !== a.context.install_id }))];
}
