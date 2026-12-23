import { createHash } from "node:crypto";
import { ActionError, SUBJECT_OFFERS_INPUT_TYPE, SUBJECT_OFFERS_OUTPUT_TYPE,
  judgmentMismatchTextKey, type ActionAvailability, type JudgmentMismatch, type ActionReference, type ActionView, type ActionDefinition, type SubjectOfferChoice } from "@molis-ai/molis-work-contracts/platform/actions";

/** Finite output choices are required so binding can validate every possible recommendation. */
export function judgmentRecommendationKeys(definition: ActionDefinition): string[] | null {
  const properties = definition.action.output_schema?.properties as Record<string, { items?: { enum?: unknown } }> | undefined;
  const choices = properties?.suggested_behavior_ids?.items?.enum;
  return Array.isArray(choices) && choices.length > 0 && choices.every(choice => typeof choice === "string") ? [...new Set(choices)] : null;
}

/** Why a judgment's recommendations do not all name a subject offer the caller may use now; `undefined` when they do. */
export function subjectOfferMismatch(definition: ActionDefinition, directory: readonly ActionView[]): JudgmentMismatch | undefined {
  const keys = judgmentRecommendationKeys(definition);
  if (!keys) return { code: "choices_undeclared" };
  const choices = subjectOfferChoices(directory);
  for (const key of keys) {
    const choice = choices.find(choice => choice.key === key);
    if (!choice) return { code: "choice_missing" };
    if (!choice.availability.available) return { code: "choice_unavailable", choice: choice.title };
    if (definition.action.subject_kinds.length && !choice.subject_kinds.some(kind => definition.action.subject_kinds.includes(kind))) return { code: "choice_subjects", choice: choice.title };
  }
  return undefined;
}

/** A judgment that cannot serve a use, as a refusal under `code`: `reason` for logs, the shared words (`common.judgment-mismatch.*`) for the person. */
export function judgmentMismatchUnavailable(code: string, mismatch: JudgmentMismatch): ActionAvailability {
  return { available: false, code, reason: `judgment mismatch: ${mismatch.code}`, text_key: judgmentMismatchTextKey(mismatch), ...(mismatch.choice ? { text_args: { choice: mismatch.choice } } : {}) };
}

export interface SubjectOfferChoiceView extends SubjectOfferChoice {
  readonly key: string;
  readonly source: ActionReference;
  readonly action: ActionReference;
  readonly provider_title: string;
  readonly subject_kinds: readonly string[];
  readonly availability: ActionAvailability;
}

/** Fixed identity fits a rule's 64-character option key; titles and current object inputs are not identity. */
export function subjectOfferChoiceKey(source: ActionReference, choice: SubjectOfferChoice): string {
  if (!source.provider_id) throw new ActionError("actions.offer_invalid", "Offer choice lacks a provider ID", { text_key: "common.error.conflict" });
  return "offer." + createHash("sha256").update(JSON.stringify([source.provider_id, source.capability_id,
    choice.offer_id, choice.action.capability_id])).digest("hex").slice(0, 58);
}

/** Derive from one authorized directory snapshot. This does not invoke queries or prove object input is ready. */
export function subjectOfferChoices(directory: readonly ActionView[], subjectKind?: string): SubjectOfferChoiceView[] {
  const targets = new Map(directory.map(view => [JSON.stringify([view.provider.provider_id, view.capability_id]), view]));
  return directory.filter(view => view.action.input_type === SUBJECT_OFFERS_INPUT_TYPE && view.action.output_type === SUBJECT_OFFERS_OUTPUT_TYPE
    && (!subjectKind || view.action.subject_kinds.includes(subjectKind))).flatMap(view => {
    const source = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    return (view.action.subject_offer_choices ?? []).filter(choice => !subjectKind || (choice.subject_kinds ?? view.action.subject_kinds).includes(subjectKind)).map(choice => {
      const action = { ...choice.action, provider_id: source.provider_id };
      const target = targets.get(JSON.stringify([source.provider_id, action.capability_id]));
      const kinds = choice.subject_kinds ?? view.action.subject_kinds;
      const availability: ActionAvailability = !view.availability.available ? view.availability : !target
        ? { available: false, code: "actions.missing", reason: "Offer action missing or inaccessible", text_key: "common.error.not-found" }
        : target.action.subject_kinds.length && kinds.some(kind => !target.action.subject_kinds.includes(kind))
          ? { available: false, code: "actions.subject_incompatible", reason: "Offer action does not support the subject kind", text_key: "common.error.invalid" } : target.availability;
      return { ...choice, key: subjectOfferChoiceKey(source, choice), source, action, provider_title: view.provider.title,
        subject_kinds: kinds, availability };
    });
  });
}
