import { createHash } from "node:crypto";
import { compareCodeUnits, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  FUNCTIONS_DEFAULT_MODEL, type ChoiceCriterion, type JudgmentRuleCriteria,
  type JudgmentRulePrimitive, type NoulCriteria, type ScoreCriteria,
} from "@molis-ai/molis-work-contracts/modules/functions";

/**
 * Functions' own error codes, every one `functions.<reason>`. The kind is the sort of failure; the Host's edge turns it into the
 * status (SDK `actionHttpStatus`), so Functions keeps no status table of its own. Every status is the one the Functions route
 * answered before, except a rejected provider key, which was 401: the provider refused the key we hold, so the failure is upstream's.
 */
export const functionsErrors = defineErrorCodes("functions", {
  /** The input, a key or the function's state does not allow this; the caller changes something and asks again. */
  invalid: "invalid",
  key_conflict: "invalid",
  /** A plugin declared a default rule under a key another plugin already declared; its registration is refused. */
  rule_key_taken: "conflict",
  /** A rule a plugin declared for its scene is kept as declared: it is not changed or deleted; a person saves a rule of their own instead. */
  declared_fixed: "invalid",
  /** The rule can evaluate now and this save would leave it unable to; the last saved content stays in effect. */
  would_become_incomplete: "invalid",
  /** Only the person changes or deletes a saved rule, and anyone they allowed; this caller was not allowed, so nothing changed. */
  edit_not_allowed: "forbidden",
  not_found: "not_found",
  /** The rule is there; the sample the caller named is not. A page treats this differently: the rule did not go away. */
  sample_not_found: "not_found",
  /** What the rule is for changed while it was being checked; loading the latest is not enough, it has to be checked again. */
  conflict: "conflict",
  /** The rule changed since the binding read its `config_hash`; the binding is confirmed again. */
  version_conflict: "conflict",
  provider_not_configured: "conflict",
  /** TypeSafe refused the key we hold, did not answer in time, or failed. */
  provider_unauthorized: "upstream",
  provider_failed: "upstream",
  provider_timeout: "timeout",
});

const FUNCTION_KEY_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
const OPTION_KEY_PATTERN = /^[a-z][a-z0-9_.]{0,63}$/;
const PINNED_JEV_MODEL = /^jev-\d+\.\d+\.\d+$/;
const DECLARED_ID_PREFIX = "declared:";

export function suggestFunctionKey(name: string, primitive: string = "choice"): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64);
  if (FUNCTION_KEY_PATTERN.test(slug)) return slug;
  // A name that gives no key of its own (Chinese, a lone digit) would give every device the same one, and two synced rules cannot share it.
  const kind = primitive === "noul" || primitive === "score" ? primitive : "choice";
  return `fn_${slug.slice(0, 52) || kind}_${crypto.randomUUID().slice(0, 8)}`;
}

export function assertFunctionKey(value: string): string {
  if (!FUNCTION_KEY_PATTERN.test(value)) throw functionsErrors.invalid("Invalid function key syntax or length", { key: "common.error.invalid" });
  return value;
}

export function assertOptionKey(value: string): string {
  if (!OPTION_KEY_PATTERN.test(value)) throw functionsErrors.invalid("Invalid option key syntax or length", { key: "common.error.invalid" });
  return value;
}

export function isPinnedJevModel(value: string): boolean { return PINNED_JEV_MODEL.test(value); }

/** The id of the row a declarer's rule is written under: it names the declarer, so the library records who declared a rule without a column of its own. */
export const declaredRuleId = (declarer: string, functionKey: string): string => `${DECLARED_ID_PREFIX}${declarer}:${functionKey}`;

/** Every declared rule's id starts with this, so a query can pick them out. */
export const declaredRuleIdPrefix = DECLARED_ID_PREFIX;

/** Who declared the rule a row holds; null for a rule nobody declared (the person's own). */
export function declarerOf(id: string, functionKey: string): string | null {
  return id.startsWith(DECLARED_ID_PREFIX) && id.endsWith(`:${functionKey}`) ? id.slice(DECLARED_ID_PREFIX.length, id.length - functionKey.length - 1) : null;
}

export function hashFunctionConfig(input: { readonly primitive: JudgmentRulePrimitive; readonly instructions: string; readonly criteria: JudgmentRuleCriteria; readonly model?: string }): string {
  const payload = JSON.stringify({
    primitive: input.primitive, instructions: input.instructions,
    criteria: canonicalizeCriteria(input.primitive, input.criteria), model: input.model ?? FUNCTIONS_DEFAULT_MODEL,
  });
  return createHash("sha256").update(payload).digest("hex");
}

export function hashChoiceConfig(input: { readonly instructions: string; readonly criteria: readonly ChoiceCriterion[]; readonly model?: string }): string {
  return hashFunctionConfig({ primitive: "choice", instructions: input.instructions, criteria: input.criteria, model: input.model });
}

function canonicalizeCriteria(primitive: JudgmentRulePrimitive, criteria: JudgmentRuleCriteria): unknown {
  if (primitive === "choice") {
    return [...(criteria as readonly ChoiceCriterion[])].sort((left, right) => compareCodeUnits(left.key, right.key)).map(item => ({ key: item.key, description: item.description }));
  }
  if (primitive === "noul") {
    const noul = criteria as NoulCriteria;
    return { true_description: noul.true_description, false_description: noul.false_description };
  }
  return [...(criteria as ScoreCriteria)];
}

export function numberRecord(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === "number"));
}
