import { objectSchema as closed } from "../platform/shared-helpers.js";
import type { ActionDefinition, ActionSchema } from "../platform/actions.js";
import { inputSchemaFor } from "../platform/action-types-meta.js";
import type { PluginUuid } from "../platform/plugin-identity.js";
import { UUID_PATTERN } from "../platform/uuid.js";
import type { SkillSelection } from "./agent-definitions.js";
import type { SkillState } from "./skills.js";

export const AUTOMATION_CATEGORIES = ["hooks", "skills", "connections", "roles", "commands"] as const;
export type AutomationCategory = typeof AUTOMATION_CATEGORIES[number];
/** What in a project matched a service's declared hint: a Git remote host, a file or folder at the root, or a declared dependency. */
export type AutomationHintKind = "git_host" | "file" | "dependency";
/**
 * A service's declared `project_hints` entry that this file matched (§7): the service, which kind of hint, and the hint exactly as the
 * service declared it — a Git host, a project path, a package name. Never a remote address, a version or other text from the file.
 */
export interface AutomationHint {
  readonly service_id: string;
  readonly kind: AutomationHintKind;
  readonly hint: string;
}
export interface AutomationEvidence {
  readonly workspace_id: string;
  readonly workspace: string;
  readonly path: string;
  readonly fingerprint?: string;
  /** The services whose declared hints this file matched; absent when none did. */
  readonly hints?: readonly AutomationHint[];
}
export type AutomationNext =
  | { readonly kind: "skill"; readonly ref: SkillSelection }
  | { readonly kind: "connection"; readonly service_id: string }
  | { readonly kind: "role"; readonly owner_id: string; readonly role_id: string }
  /** The settings page the person's checks and hooks stand on: this plugin's. They read the command there and add it themselves. */
  | { readonly kind: "check"; readonly plugin_id: string; readonly workspace_id: string };
export interface AutomationSuggestion {
  readonly id: string;
  readonly category: AutomationCategory;
  readonly title: string;
  readonly reason: string;
  readonly effect: string;
  readonly requirements: readonly string[];
  readonly risk: string;
  readonly confidence: "high" | "medium";
  readonly evidence: readonly AutomationEvidence[];
  readonly next: AutomationNext;
}
export type AutomationPreferenceChoice = "ignored" | "already-have" | "hidden";
export interface AutomationPreference {
  readonly id: string;
  readonly title: string;
  readonly choice: AutomationPreferenceChoice;
}
export interface AutomationPreferences { readonly revision: string; readonly choices: readonly AutomationPreference[] }
export interface AutomationGap {
  /** `judgment-unavailable`: whether this category's candidates fit the project is the text model's call, and none answered this time. */
  readonly code: "no-workspace" | "budget" | "unreadable" | "document-buffer" | "directory-unavailable" | "preferences-unavailable" | "judgment-unavailable";
  readonly workspace?: string;
  readonly path?: string;
  readonly category?: AutomationCategory;
  readonly max_bytes?: number;
}
export interface AutomationReport {
  readonly groups: readonly { category: AutomationCategory; suggestions: readonly AutomationSuggestion[] }[];
  readonly evidence: readonly AutomationEvidence[];
  readonly gaps: readonly AutomationGap[];
  readonly preferences: AutomationPreferences | null;
  readonly save_token: string;
}
export interface AutomationPreferenceInput {
  readonly save_token: string;
  readonly suggestion_id: string;
  readonly choice: AutomationPreferenceChoice | "show";
}

export const AUTOMATION_PROVIDER_ID = "system.automation-recommendations";
const uuid = { type: "string", pattern: UUID_PATTERN } as const;

function action<I, O>(name: string, title: string, operation: "query" | "command", input_schema: ActionSchema, output_schema: ActionSchema = { type: "object" }): ActionDefinition<I, O> {
  return { capability_id: name, provider_id: AUTOMATION_PROVIDER_ID, operation,
    action: { title, description: title, scope: "project", kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write",
      scheduling: "concurrent", audiences: ["user"], permissions: [], subject_kinds: [], input_schema, output_schema } };
}
/** Where a saved report went: the document the keeping plugin made, and where it opens (that plugin's own `open`). */
export interface AutomationSavedReport {
  readonly document_id: string;
  readonly open: { readonly surface: string; readonly id: string; readonly title: string };
}
/** With several document plugins, the person chooses one and submits the same report token again. */
export type AutomationReportSaveResult = AutomationSavedReport | {
  readonly status: "selection_required";
  readonly candidates: readonly { readonly plugin_uuid: PluginUuid; readonly name: string }[];
};
export const automationRecommendationActions = {
  scan: action<Record<string, never>, AutomationReport>("automation.recommendations.scan",
    "Review project automation suggestions", "query", inputSchemaFor<Record<string, never>>()(closed({}))),
  preference: action<AutomationPreferenceInput, AutomationPreferences>("automation.recommendations.preferences.set",
    "Save project suggestion preferences", "command", inputSchemaFor<AutomationPreferenceInput>()(closed({ save_token: uuid, suggestion_id: { type: "string", pattern: "^[a-f0-9]{64}$" },
      choice: { enum: ["ignored", "already-have", "hidden", "show"] } }))),
  save: action<{ save_token: string; plugin_uuid?: PluginUuid }, AutomationReportSaveResult>("automation.recommendations.report.save",
    "Save project suggestions as a document", "command", inputSchemaFor<{ save_token: string; plugin_uuid?: PluginUuid }>()({ type: "object", properties: { save_token: uuid, plugin_uuid: uuid }, required: ["save_token"] }), { anyOf: [
      closed({ document_id: { type: "string" }, open: closed({ surface: { type: "string" }, id: { type: "string" }, title: { type: "string" } }) }),
      closed({ status: { const: "selection_required" }, candidates: { type: "array", items: closed({ plugin_uuid: uuid, name: { type: "string" } }) } }),
    ] }),
  /**
   * Look at the project for the Assistant (§7): when it finds suggestions it has not said before, it puts a card listing the most worth
   * having in the project's conversation for them and lights the Dock; with nothing new, no folder, or the person's switch off, it says
   * nothing. Asked as the person opens the project; a look within the last minutes is not repeated.
   */
  offer: action<Record<string, never>, AutomationOfferResult>("automation.recommendations.offer",
    "Ask the assistant what's new for this project", "command", inputSchemaFor<Record<string, never>>()(closed({}))),
  offers: action<Record<string, never>, AutomationOffersSetting>("automation.recommendations.offers.get",
    "Check proactive project suggestions", "query", inputSchemaFor<Record<string, never>>()(closed({}))),
  setOffers: action<AutomationOffersSetting, AutomationOffersSetting>("automation.recommendations.offers.set",
    "Set proactive project suggestions", "command", inputSchemaFor<AutomationOffersSetting>()(closed({ enabled: { type: "boolean" } }))),
};
/** Why the Assistant said nothing this time: switched off, looked recently, no folder, nothing it has not said, or no Assistant here. */
export const AUTOMATION_QUIET_REASONS = ["off", "recent", "no-workspace", "nothing-new", "no-assistant"] as const;
export type AutomationQuietReason = (typeof AUTOMATION_QUIET_REASONS)[number];
/** What a look found: a card placed in a work, or why nothing was said. */
export type AutomationOfferResult =
  | { readonly offered: true; readonly work_id: string; readonly count: number }
  | { readonly offered: false; readonly reason: AutomationQuietReason };
/** Whether the Assistant brings up new project suggestions by itself, for this person in every project. */
export interface AutomationOffersSetting { readonly enabled: boolean }

/**
 * Adopting suggestions (specs/automation-recommender §7, AUT-06, AUT-08): what the Assistant's card offered in a project, turned on as the
 * person confirms it in the card. The Host accepts the person's own decision on the current card in their project's work.
 * A skill is turned on in the project in the chosen way; a connection is prepared and
 * finished in the card's own connection card; undo turns back exactly what this adoption turned on and nothing else.
 */
export const AUTOMATION_ADOPTION_PROVIDER_ID = "system.automation-adoption";
/** At most this many suggestions are offered in one card, and adopted in one call. */
export const AUTOMATION_OFFER_LIMIT = 3;
export const AUTOMATION_OFFER_INTERVAL_MS = 30_000;
export interface AutomationAdoptInput {
  /** Suggestions to turn on: ids the project's latest offer listed. */
  readonly adopt: readonly string[];
  /** Suggestions not to bring up again in this project (AUT-07 「以后别再提」). */
  readonly never: readonly string[];
  /** How a skill turned on here is used (第 41 批): picked by the Assistant when it applies, or only when named. */
  readonly skill_state: Exclude<SkillState, "off">;
}
export interface AutomationAdoptResult {
  /** Only when this call turned skills on: what undo takes back. Hiding or preparing a connection alone leaves nothing to undo. */
  readonly adoption_id?: string;
  /** The capability pack section to inspect after a skill setting was applied. */
  readonly kit_section?: "kit";
  /** What is now on, as the person reads it. */
  readonly summary: string;
  readonly enabled: readonly { readonly id: string; readonly title: string }[];
  readonly hidden: readonly { readonly id: string; readonly title: string }[];
  /** A connection the person still finishes in the card (`result_view.pending_connection`). */
  readonly authorization_id?: string;
}
export interface AutomationUndoResult {
  readonly adoption_id: string;
  readonly summary: string;
  readonly restored: readonly string[];
  /** Changed by someone else since, so left as it is now, with why. */
  readonly kept: readonly { readonly title: string; readonly reason: string }[];
}
const suggestionIds = { type: "array", maxItems: AUTOMATION_OFFER_LIMIT, uniqueItems: true, items: { type: "string", pattern: "^[a-f0-9]{64}$" } } as const;
const named = { type: "array", items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" } }, required: ["id", "title"] } } as const;
const adoption = (name: string, title: string, description: string, input_schema: ActionSchema, output_schema: ActionSchema,
  extra: Partial<ActionDefinition["action"]>): ActionDefinition => ({
  capability_id: name, provider_id: AUTOMATION_ADOPTION_PROVIDER_ID, operation: "command",
  action: { title, description, scope: "project", kind: "operation", effect: "local_write", scheduling: "concurrent", audiences: ["user"], permissions: [], subject_kinds: [],
    input_schema, output_schema, ...extra },
});
export const automationAdoptionActions = {
  adopt: adoption("automation.adoption.adopt", "Enable selected suggestions",
    "Apply only the latest suggestions shown to the person in this project. Enable selected skills in the chosen mode, connect accounts from the card once ready, and suppress items the person dismissed permanently.",
    inputSchemaFor<AutomationAdoptInput>()({ type: "object", properties: {
      adopt: { ...suggestionIds, title: "Enable these" }, never: { ...suggestionIds, title: "Do not suggest again" },
      skill_state: { title: "Skill activation", oneOf: [{ const: "auto", title: "Use automatically when applicable" }, { const: "manual", title: "Only when requested by name" }] },
    }, required: ["adopt", "never", "skill_state"] }),
    { type: "object", properties: { adoption_id: { type: "string", format: "uuid" }, kit_section: { const: "kit" }, summary: { type: "string" }, enabled: named, hidden: named,
      authorization_id: { type: "string", format: "uuid" } }, required: ["summary", "enabled", "hidden"] },
    { undo: { capability_id: "automation.adoption.undo", input: { adoption_id: "adoption_id" } },
      result_view: { summary: "Selected suggestions applied", summary_text: { owner: "workbench", key: "workbench.action-result.automation-applied" }, text_pointer: "/summary",
        link: { label: "View in Settings", label_text: { owner: "workbench", key: "workbench.automation-adoption.open-kit" }, href_template: "/settings/{/kit_section}?project={project_id}" },
        pending_connection: { authorization_pointer: "/authorization_id" } } }) as ActionDefinition<AutomationAdoptInput, AutomationAdoptResult>,
  undo: adoption("automation.adoption.undo", "Undo adopted suggestions",
    "Undo the person's selection by restoring the previous skill settings. Preserve and report later edits by others.",
    inputSchemaFor<{ adoption_id: string }>()({ type: "object", properties: { adoption_id: uuid }, required: ["adoption_id"] }),
    { type: "object", properties: { adoption_id: { type: "string" }, summary: { type: "string" }, restored: { type: "array", items: { type: "string" } },
      kept: { type: "array", items: { type: "object", properties: { title: { type: "string" }, reason: { type: "string" } }, required: ["title", "reason"] } } },
      required: ["adoption_id", "summary", "restored", "kept"] },
    { result_view: { summary: "Changes undone", summary_text: { owner: "workbench", key: "workbench.action-result.automation-undone" }, text_pointer: "/summary" } }) as ActionDefinition<{ adoption_id: string }, AutomationUndoResult>,
};
