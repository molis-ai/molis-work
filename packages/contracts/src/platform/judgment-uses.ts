import type { ActionAvailability, ActionDefinition, ActionMetadata, ActionReference, ActionSchema, ExactActionReference } from "./actions.js";
import type { TextRef } from "./ui.js";

/**
 * Where a plugin uses a judgment (124-3a): a declaration, nothing that runs. The plugin's own actions keep which rule each place uses
 * (`JudgmentSlot`), ask it through `services.judgments` and store what comes of it, like any other work they do. The platform reads the
 * declaration to seed the rule it ships, to offer the use where rules are written, and to refuse a plugin every use it did not declare (S-89).
 */
export interface JudgmentUse {
  readonly use_id: string;
  /** The name, the moment it is asked, and what the answer does: in English, for models. A person reads each `*_text` from the owner's dictionary. */
  readonly title: string;
  readonly title_text?: TextRef;
  readonly trigger: string;
  readonly trigger_text?: TextRef;
  readonly description: string;
  readonly description_text?: TextRef;
  /** The object kinds judged here; empty when they come from the options. */
  readonly subject_kinds: readonly string[];
  /** Everything a rule may answer here. Left out with `option_source`. */
  readonly options?: readonly JudgmentUseOption[];
  /** The answers are the subject offers plugins declare, whichever the caller may use now. */
  readonly option_source?: "subject-offers";
  /** The rule the Host seeds for this use when it is registered; the owner declares it, nothing else names it. */
  readonly default_rule?: JudgmentUseDefaultRule;
}

export interface JudgmentUseOption {
  readonly key: string;
  readonly title: string;
  readonly title_text?: TextRef;
}

/**
 * The rule a use's owner ships. The Host writes it once into the Home's rules when the use is registered (built in or installed alike);
 * a rule that is already there under the same `function_key` keeps what it has.
 */
export interface JudgmentUseDefaultRule {
  /** The rule's stable key; the first declaration of a key wins, a later one never replaces it. */
  readonly function_key: string;
  readonly name: string;
  /** Directory words for the untouched default. Never substitute these into the judgment. */
  readonly name_text?: TextRef;
  readonly description_text?: TextRef;
  readonly instructions: string;
  /** The finite set the rule chooses from, each with the description the model reads; keys are symbolic (an option or an offer id). */
  readonly options: readonly { readonly key: string; readonly description: string }[];
  /** The object kinds the rule judges; the use's own `subject_kinds` can be empty when the rule's kinds come from its choice. */
  readonly subject_kinds: readonly string[];
  /** Platform uses (e.g. `home.dock`) whose default rule takes in this rule's `subject_kinds` and `options`. */
  readonly joins?: readonly string[];
}

/** One declared use and whose it is: a plugin's UUID, or the platform provider's id. Plugins may declare the same id, each its own. */
export interface JudgmentUseReference {
  readonly use_id: string;
  readonly owner: string;
}

/**
 * Why a judgment cannot serve a use, as a code and never as text (batch 113, #2585 follow-up): a page words it through `t()` with the
 * shared key `common.judgment-mismatch.<code>`, and `choice` names the subject offer the `choice_*` codes are about.
 */
export const JUDGMENT_MISMATCHES = [
  "judgment_missing", "judgment_deleted", "judgment_provider_changed", "not_judgment", "other_use", "subject_kinds", "input", "result",
  "choices_undeclared", "choice_missing", "choice_unavailable", "choice_subjects",
] as const;
type JudgmentMismatchCode = (typeof JUDGMENT_MISMATCHES)[number];
export interface JudgmentMismatch {
  readonly code: JudgmentMismatchCode;
  readonly choice?: string;
}
const JUDGMENT_MISMATCH_KEYS = {
  judgment_missing: "common.judgment-mismatch.judgment_missing",
  judgment_deleted: "common.judgment-mismatch.judgment_deleted",
  judgment_provider_changed: "common.judgment-mismatch.judgment_provider_changed",
  not_judgment: "common.judgment-mismatch.not_judgment",
  other_use: "common.judgment-mismatch.other_use",
  subject_kinds: "common.judgment-mismatch.subject_kinds",
  input: "common.judgment-mismatch.input",
  result: "common.judgment-mismatch.result",
  choices_undeclared: "common.judgment-mismatch.choices_undeclared",
  choice_missing: "common.judgment-mismatch.choice_missing",
  choice_unavailable: "common.judgment-mismatch.choice_unavailable",
  choice_subjects: "common.judgment-mismatch.choice_subjects",
} as const satisfies Record<JudgmentMismatchCode, string>;
export const judgmentMismatchTextKey = (mismatch: JudgmentMismatch): string => JUDGMENT_MISMATCH_KEYS[mismatch.code];

/** What a judgment for a use answers: the options that fit, or that a person has to look. */
export interface JudgmentUseResult {
  readonly status: "ok" | "needs_review";
  readonly suggested_behavior_ids: readonly string[];
}
export const JUDGMENT_RESULT_TYPE = "molis.behavior-recommendation.v1";

/** One place the owner of a use asks a judgment from, and which rule it uses there. The owner stores it; everyone else asks for it. */
export interface JudgmentSlot {
  readonly slot_id: string;
  readonly title: string;
  readonly href?: string;
  readonly rule: ExactActionReference | null;
  readonly enabled: boolean;
  /** Moves with every change of the slot, so an answer can be told from one made for what the slot was before. */
  readonly revision: string | null;
  /** Why this caller cannot turn a rule on here; turning one off stays possible. */
  readonly availability?: ActionAvailability;
}

/**
 * The two actions the owner of a use offers for its slots, found by these types: where the rules are written, a rule is put to use, or
 * taken out of use, through them, and no plugin is named.
 */
export const JUDGMENT_SLOTS_OUTPUT_TYPE = "molis.judgment-slots.v1";
export const JUDGMENT_SLOT_INPUT_TYPE = "molis.judgment-slot.v1";
export interface JudgmentSlots { readonly use_id: string; readonly slots: readonly JudgmentSlot[] }
export interface JudgmentSlotChange {
  readonly use_id: string;
  readonly slot_id: string;
  /** The rule to use there; left out, the slot keeps the one it has. */
  readonly rule?: ExactActionReference;
  readonly enabled: boolean;
}

const text = { type: "string", minLength: 1 } as const;
const ruleReference = { type: "object", properties: { capability_id: text, provider_id: text }, required: ["capability_id", "provider_id"] } as const;
const slotsSchema = (useId: string): ActionSchema => ({ type: "object", required: ["use_id", "slots"], properties: { use_id: { const: useId }, slots: { type: "array", items: {
  type: "object", required: ["slot_id", "title", "rule", "enabled", "revision"],
  properties: { slot_id: text, title: { type: "string" }, href: { type: "string" }, rule: { anyOf: [ruleReference, { type: "null" }] }, enabled: { type: "boolean" },
    revision: { type: ["string", "null"] }, availability: { type: "object", properties: { available: { type: "boolean" } }, required: ["available"] } },
} } } });
const slotChangeSchema = (useId: string): ActionSchema => ({ type: "object", required: ["use_id", "slot_id", "enabled"], properties: { use_id: { const: useId }, slot_id: text, rule: ruleReference, enabled: { type: "boolean" } } });

type SlotAction = { readonly capability_id: string } & Pick<ActionMetadata, "title" | "description" | "permissions"> & Partial<Pick<ActionMetadata, "title_text" | "description_text" | "scheduling" | "required_actions">>;

/** The shapes of the two actions of one use; its owner names them, words them and says what they need. */
export function defineJudgmentSlotActions(use: Pick<JudgmentUse, "use_id" | "subject_kinds">, slots: SlotAction, change: SlotAction): {
  readonly slots: ActionDefinition<Record<string, never>, JudgmentSlots>;
  readonly change: ActionDefinition<JudgmentSlotChange, JudgmentSlots>;
} {
  const shared = { scope: "project", audiences: ["user", "agent", "workflow", "mcp", "plugin"], subject_kinds: use.subject_kinds, output_schema: slotsSchema(use.use_id), output_type: JUDGMENT_SLOTS_OUTPUT_TYPE } as const;
  const { capability_id: slotsId, ...slotsWords } = slots, { capability_id: changeId, ...changeWords } = change;
  return {
    slots: { capability_id: slotsId, operation: "query", action: { ...shared, kind: "query", effect: "read", input_schema: { type: "object", properties: {} }, ...slotsWords } },
    // A place is given another rule: nothing of the kinds judged there changes.
    change: { capability_id: changeId, operation: "command", action: { ...shared, kind: "operation", effect: "local_write", result_subject: false, input_type: JUDGMENT_SLOT_INPUT_TYPE, input_schema: slotChangeSchema(use.use_id), ...changeWords } },
  };
}
/** The use whose slots this action lists or changes, from its declaration; undefined for any other action. */
export function judgmentSlotUse({ operation, action }: Pick<ActionDefinition, "operation" | "action">, part: "slots" | "change"): string | undefined {
  const fits = part === "slots" ? operation === "query" : operation === "command" && action.input_type === JUDGMENT_SLOT_INPUT_TYPE;
  const field = (action.output_schema?.properties as { use_id?: { const?: unknown } } | undefined)?.use_id?.const;
  return fits && action.output_type === JUDGMENT_SLOTS_OUTPUT_TYPE && typeof field === "string" ? field : undefined;
}

/** The slot no longer asks the judgment that was made: turned off, given another rule, or gone. An edit that keeps both leaves the answer its own (decision 70, D-34). */
export const sameSlotRule = (slot: Pick<JudgmentSlot, "rule" | "enabled"> | null | undefined, rule: ActionReference): boolean =>
  !!slot?.enabled && slot.rule?.capability_id === rule.capability_id && slot.rule.provider_id === rule.provider_id;
