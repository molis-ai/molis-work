/** The provider every saved rule is registered under (D-16: a rule is live once saved), and the prefix of its capability id: the one place a rule's key is read from a reference. */
export const FUNCTIONS_PROVIDER_ID = "system.functions";
export const RULE_FUNCTION_PREFIX = "functions.rule.";
/** The Functions rule a judgment reference names, if it names one; judgments of a use are filed under that rule's key. */
export function ruleFunctionKey(reference: { readonly provider_id?: string; readonly capability_id: string }): string | null {
  return reference.provider_id === FUNCTIONS_PROVIDER_ID && reference.capability_id.startsWith(RULE_FUNCTION_PREFIX)
    ? reference.capability_id.slice(RULE_FUNCTION_PREFIX.length) : null;
}
// A plugin's own uses and options (Feed's capture, Inbox's next step) are declared and exported by that plugin (M9); this contract
// keeps the platform's use (Home) and the general shapes.
export const HOME_DOCK_USE_ID = "home.dock";
export const HOME_CONTINUE_OPTION_ID = "home.continue";
export const HOME_ASK_OPTION_ID = "home.ask";
export const SYSTEM_HOME_DOCK_FUNCTION_KEY = "system_pick_home_dock";
export const AGENT_MCP_DESTINATION_ID = "agent.mcp";
export const NOUL_TRUE_MAP_KEY = "true";
export const NOUL_FALSE_MAP_KEY = "false";

export type JudgmentRulePrimitive = "noul" | "choice" | "score";
export type JudgmentRuleOutcome = "ok" | "needs_review";

export interface ChoiceCriterion {
  readonly key: string;
  readonly description: string;
}

export interface NoulCriteria {
  readonly true_description: string;
  readonly false_description: string;
}

/** R8: D6 A3-31 defines stable score endpoints, distinct from person-authored descriptions. */
export type ScoreEndpoint = { readonly endpoint: "low" | "high" };
export type ScoreCriteria = readonly (string | ScoreEndpoint)[];
export const SCORE_LEVEL_SCHEMA = { anyOf: [{ type: "string" }, { type: "object", properties: { endpoint: { enum: ["low", "high"] } }, required: ["endpoint"], additionalProperties: false }] } as const;
export function isScoreEndpoint(value: unknown): value is ScoreEndpoint {
  return typeof value === "object" && value !== null && "endpoint" in value && (value.endpoint === "low" || value.endpoint === "high");
}

export type JudgmentRuleCriteria = readonly ChoiceCriterion[] | NoulCriteria | ScoreCriteria;

export type JudgmentRuleOptionMap = Readonly<Record<string, string>>;

export interface JudgmentRuleSample {
  readonly id: string;
  readonly label: string;
  readonly input: string;
}

export interface JudgmentRulePreviewRecord {
  readonly input: string;
  readonly outcome: JudgmentRuleOutcome;
  readonly primitive: JudgmentRulePrimitive;
  readonly choice: string | null;
  /** A yes/no answer. `probability` is present only when the model that answered computes one (124-3a); it is never made up. */
  readonly holds: boolean | null;
  readonly probability: number | null;
  readonly score: number | null;
  readonly legend: ScoreCriteria | null;
  readonly probabilities: Readonly<Record<string, number>>;
  readonly confidence: number | null;
  readonly model: string;
  readonly config_hash: string;
  readonly at: string;
}

interface JudgmentRuleRecordBase {
  readonly id: string;
  readonly name: string;
  readonly function_key: string;
  readonly instructions: string;
  /** The declared use this rule was written for (or `agent.mcp`), and whose it is; a rule for any use names none. */
  readonly use_id: string | null;
  readonly use_owner: string | null;
  readonly subject_kinds: readonly string[];
  readonly option_map: JudgmentRuleOptionMap;
  readonly action_map?: JudgmentRuleActionMap;
  readonly config_hash: string;
  readonly last_preview: JudgmentRulePreviewRecord | null;
  readonly samples: readonly JudgmentRuleSample[];
  /**
   * The plugin (or the Host's own provider) that declared this rule for its use; null for a rule someone wrote. A declared rule is kept
   * as declared: it is neither changed nor deleted (`functions.declared_fixed`), and a person who wants it different saves a rule of their own.
   */
  readonly declared_by: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export type JudgmentRuleDefinition =
  | { readonly primitive: "choice"; readonly criteria: readonly ChoiceCriterion[] }
  | { readonly primitive: "noul"; readonly criteria: NoulCriteria }
  | { readonly primitive: "score"; readonly criteria: ScoreCriteria };

export type JudgmentRuleRecord = JudgmentRuleRecordBase & JudgmentRuleDefinition;

export type JudgmentRuleActionMap = Readonly<Record<string, import("../platform/actions.js").ActionReference & { readonly provider_id: string }>>;

export type JudgmentRuleAuthoringDestinationKind = "event" | "mcp";

export interface JudgmentRuleAuthoringSubject {
  readonly subject_kind: string;
  readonly title: string;
}

export interface JudgmentRuleAuthoringDestination {
  readonly destination_id: string;
  readonly kind: JudgmentRuleAuthoringDestinationKind;
  readonly title: string;
  readonly when: string;
  readonly configure_at: string;
  readonly effect: string;
  readonly subject_kinds: readonly string[];
  readonly option_ids: readonly string[];
  readonly provider_id?: string;
  /** Whose use it is: the plugin's UUID, or the platform provider's id. */
  readonly owner?: string;
  /** The title of the plugin that declared the use, shown beside a destination another plugin offers under the same name. */
  readonly plugin_title?: string;
  readonly availability?: import("../platform/actions.js").ActionAvailability;
}

export interface JudgmentRuleAuthoringOption {
  readonly option_id: string;
  readonly title: string;
  readonly hint?: string;
  /** The offered action's effect; absent when that action is not in the directory (the option is then unavailable). */
  readonly effect?: import("../platform/permissions.js").EffectClass;
  readonly source: "system" | "plugin" | "mcp";
  /** The owning plugin's id (`provider.plugin_id`, else the provider id of a Host-assembled provider), never an installation id. */
  readonly plugin_id: string;
  readonly plugin_title: string;
  readonly subject_kinds: readonly string[];
  readonly clickable: boolean;
  readonly availability?: import("../platform/actions.js").ActionAvailability;
  /** Consumer output symbols are scoped to their use, not global action names. */
  readonly destination_id?: string;
  readonly provider_id?: string;
  readonly action_ref?: import("../platform/actions.js").ActionReference & { readonly provider_id: string };
}

export interface JudgmentRuleAuthoringCatalog {
  readonly subjects: readonly JudgmentRuleAuthoringSubject[];
  readonly destinations: readonly JudgmentRuleAuthoringDestination[];
  readonly options: readonly JudgmentRuleAuthoringOption[];
}

/** One place a rule can be used, as the owner of the use lists it, and what is used there now. */
export interface JudgmentRulePlace {
  readonly use_id: string;
  readonly use_title: string;
  /** The provider whose use it is, and its name: uses of different plugins may read alike. */
  readonly provider_id: string;
  readonly provider_title: string;
  readonly slot_id: string;
  readonly title: string;
  readonly href?: string;
  /** Whether this rule is used there: on, on but paused, another rule is, or none is. */
  readonly state: "on" | "off" | "other" | "none";
  /** Whether this rule can be turned on there now. One that is on can always be turned off. */
  readonly availability: import("../platform/actions.js").ActionAvailability;
}

export interface JudgmentRuleSummary {
  readonly function_key: string;
  readonly name: string;
  readonly primitive: JudgmentRulePrimitive;
}

export interface JudgmentRuleDescribe extends JudgmentRuleSummary {
  readonly instructions: string;
  readonly input: { readonly content: "string" };
  readonly criteria: JudgmentRuleCriteria;
}

export interface JudgmentRuleInvokeResult {
  readonly recommended_actions?: readonly (import("../platform/actions.js").ActionReference & { readonly provider_id: string })[];
  readonly suggested_behavior_ids?: readonly string[];
  readonly status: JudgmentRuleOutcome;
  readonly function_key: string;
  readonly model: string;
  readonly config_hash: string;
  readonly primitive: JudgmentRulePrimitive;
  readonly data: {
    readonly choice?: string | null;
    readonly holds?: boolean;
    /** Only from a model that computes probabilities. */
    readonly probability?: number;
    readonly score?: number;
    readonly legend?: ScoreCriteria;
  };
  readonly probabilities: Readonly<Record<string, number>>;
  readonly confidence: number | null;
}

/** One model the person may have judgments made by: any text model they connected, or a service that only judges (TypeSafe). */
export interface JudgmentModelOption {
  readonly provider_id: string;
  readonly model_id: string;
  readonly label: string;
  /** It computes how likely each answer is, so a yes/no answer comes with a percentage. */
  readonly probabilities: boolean;
}

/** Which model judges now, for the sentence in settings. The rules, the selection bar and every consumer read this same choice. */
export interface JudgmentModelStatus {
  /** The model that answers; null when there is none to ask. */
  readonly current: JudgmentModelOption | null;
  /** It is the person's default model, not one picked for judgments. */
  readonly follows_default: boolean;
  /** Their default text model, to name the choice that follows it; null when there is none. */
  readonly default_label: string | null;
  /** The model picked for judgments that cannot be used now; `current` stands in for it. */
  readonly unavailable?: { readonly label: string };
}

/** Plugin-owned subject kinds are open; access is resolved through registered context readers. */
export type JudgmentSubjectKind = string;

export interface JudgmentSubject {
  readonly kind: JudgmentSubjectKind;
  readonly id: string;
  readonly project_id?: string;
}

export interface JudgmentRecord {
  readonly recommended_actions?: JudgmentRuleInvokeResult["recommended_actions"];
  readonly judgment_id: string;
  readonly function_key: string;
  /** The judging rule's `config_hash` when it judged, so a later look can tell which content it used; null for a judgment action that is not a rule. */
  readonly function_config_hash: string | null;
  readonly subject: JudgmentSubject;
  readonly use_id: string | null;
  readonly outcome: JudgmentRuleOutcome;
  readonly suggested_behavior_ids: readonly string[];
  readonly error_code: string | null;
  readonly created_at: string;
  /** Present when a declared use asked; a rule called by itself has none. */
  readonly provenance?: {
    readonly slot_id: string;
    readonly slot_revision: string;
    readonly function: import("../platform/actions.js").ActionReference;
    readonly subject_revision: string;
    /** Preparation identity and digest let Home recheck original offer parameters without storing their content. */
    readonly offer_request_id?: string;
    readonly offer_revision?: string;
  };
}

/** What a rule's model answered. The same shape whichever model it was. */
export interface JudgmentEvaluateResult {
  readonly primitive: JudgmentRulePrimitive;
  readonly choice: string | null;
  readonly holds: boolean | null;
  readonly probability: number | null;
  readonly score: number | null;
  readonly legend: ScoreCriteria | null;
  readonly probabilities: Readonly<Record<string, number>>;
  readonly confidence: number | null;
  readonly model: string;
}

export interface JudgmentProvider {
  /** Whether there is a model to ask now. Asks nothing of a model. */
  available(): boolean;
  /** A declared rule uses the calling project's active installation. Authored rules keep the stored text. */
  evaluate(record: JudgmentRuleRecord, state: string, signal?: AbortSignal, projectId?: string): Promise<JudgmentEvaluateResult & {
    /** Recheck the installation after the caller's last asynchronous permission check. Never serialized. */
    assertCurrent?(): void;
  }>;
}

export function filterSuggestedOptionIds(
  offered: readonly string[],
  allowed: readonly string[],
  choice: string | null | undefined,
): string[] {
  const offeredSet = new Set(offered);
  const allowedSet = new Set(allowed);
  if (!choice || !offeredSet.has(choice) || !allowedSet.has(choice)) {
    return [];
  }
  return [choice];
}

export function isJudgmentRuleDestinationId(value: string): boolean {
  // Registration and live compatibility belong to the Host. Drafts
  // retain valid identities even if their original provider is currently absent.
  return /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/u.test(value);
}

/** The kinds of object the platform itself judges; a plugin's kinds are titled by its own declarations (its search sources, M9). */
export const JUDGMENT_RULE_AUTHORING_SUBJECTS: readonly (JudgmentRuleAuthoringSubject & { readonly title_text: { readonly key: string } })[] = [
  { subject_kind: "home_event", title: "Home item", title_text: { key: "workbench.capabilities.home-item" } },
  { subject_kind: "mcp_invoke", title: "Agent", title_text: { key: "workbench.object-kind.agent" } },
];

export function choiceCriteriaFollowContext(
  keys: readonly string[],
  catalogOptionIds: readonly string[],
): boolean {
  if (keys.length === 0) return true;
  if (keys.length === 2 && keys[0] === "yes" && keys[1] === "no") return true;
  const ids = new Set(catalogOptionIds);
  return keys.every((key) => ids.has(key));
}

export function functionOutputKeys(record: {
  readonly primitive: JudgmentRulePrimitive;
  readonly criteria: JudgmentRuleCriteria;
}): string[] {
  if (record.primitive === "noul") return [NOUL_TRUE_MAP_KEY, NOUL_FALSE_MAP_KEY];
  if (record.primitive !== "choice" || !Array.isArray(record.criteria)) return [];
  const keys: string[] = [];
  for (const row of record.criteria) {
    if (!row || typeof row !== "object" || !("key" in row) || typeof (row as ChoiceCriterion).key !== "string") continue;
    keys.push((row as ChoiceCriterion).key);
  }
  return keys;
}

export function mapJudgmentChoice(
  record: {
    readonly primitive: JudgmentRulePrimitive;
    readonly criteria: JudgmentRuleCriteria;
    readonly option_map?: JudgmentRuleOptionMap | null;
  },
  result: { readonly choice?: string | null; readonly holds?: boolean | null },
): string | null {
  const map = record.option_map ?? {};
  if (record.primitive === "noul") {
    const key = result.holds ? NOUL_TRUE_MAP_KEY : NOUL_FALSE_MAP_KEY;
    return map[key] ?? null;
  }
  if (record.primitive !== "choice" || !result.choice) return null;
  return map[result.choice] ?? result.choice;
}
