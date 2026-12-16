import { functionsErrors } from "./errors.js";

export { functionsErrors };

const FUNCTION_KEY_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
const OPTION_KEY_PATTERN = /^[a-z][a-z0-9_.]{0,63}$/;
const PINNED_JEV_MODEL = /^jev-\d+\.\d+\.\d+$/;

export function suggestFunctionKey(name: string, primitive: string = "choice"): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  if (FUNCTION_KEY_PATTERN.test(slug)) return slug;
  const fallback = slug.replace(/[^a-z0-9_]/g, "").slice(0, 61);
  const kind = primitive === "noul" || primitive === "score" ? primitive : "choice";
  return `fn_${fallback || kind}`;
}

export function assertFunctionKey(value: string): string {
  if (!FUNCTION_KEY_PATTERN.test(value)) {
    throw functionsErrors.invalid("Invalid function key syntax or length", { key: "common.error.invalid" });
  }
  return value;
}

export function assertOptionKey(value: string): string {
  if (!OPTION_KEY_PATTERN.test(value)) {
    throw functionsErrors.invalid("Invalid option key syntax or length", { key: "common.error.invalid" });
  }
  return value;
}

export function isPinnedJevModel(value: string): boolean {
  return PINNED_JEV_MODEL.test(value);
}

const DECLARED_ID_PREFIX = "declared:";

/** The id of the row a declarer's rule is written under: it names the declarer, so the library records who declared a rule without a column of its own. */
export const declaredRuleId = (declarer: string, functionKey: string): string => `${DECLARED_ID_PREFIX}${declarer}:${functionKey}`;

/** Every declared rule's id starts with this, so a query can pick them out. */
export const declaredRuleIdPrefix = DECLARED_ID_PREFIX;

/** Who declared the rule a row holds; null for a rule nobody declared (the person's own). */
export function declarerOf(id: string, functionKey: string): string | null {
  return id.startsWith(DECLARED_ID_PREFIX) && id.endsWith(`:${functionKey}`) ? id.slice(DECLARED_ID_PREFIX.length, id.length - functionKey.length - 1) : null;
}
