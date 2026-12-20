import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import {
  AGENT_MCP_DESTINATION_ID,
  isJudgmentRuleDestinationId,
  functionOutputKeys,
  isScoreEndpoint, type ScoreCriteria,
  type ChoiceCriterion,
  type JudgmentRuleActionMap,
  type JudgmentRuleCriteria,
  type JudgmentRuleRecord,
  type JudgmentRuleSceneMap,
  type JudgmentRulePrimitive,
  type NoulCriteria,
} from "@molis-ai/molis-work-contracts/modules/functions";
import { functionsErrors, assertOptionKey } from "./keys.js";

const DEFAULT_CHOICE: readonly ChoiceCriterion[] = [
  { key: "yes", description: "" },
  { key: "no", description: "" },
];
const DEFAULT_NOUL: NoulCriteria = { true_description: "", false_description: "" };

export function assertReadyToEvaluate(record: JudgmentRuleRecord): void {
  normalizeInstructions(record.instructions);
  normalizeCriteria(record.primitive, record.criteria, true);
}

/**
 * D-16: a saved rule takes effect as soon as it says what it decides (instructions and every option described). Until then it is kept
 * as written and edited like any other, but there is nothing to offer callers yet, so it is not a callable judgment.
 */
export function isReadyToEvaluate(record: JudgmentRuleRecord): boolean {
  try { assertReadyToEvaluate(record); return true; } catch { return false; }
}

export function defaultCriteria(primitive: JudgmentRulePrimitive): JudgmentRuleCriteria {
  if (primitive === "noul") return DEFAULT_NOUL;
  if (primitive === "score") return [{ endpoint: "low" }, { endpoint: "high" }];
  return [...DEFAULT_CHOICE];
}

export function assertPrimitive(value: string): JudgmentRulePrimitive {
  if (value === "noul" || value === "choice" || value === "score") return value;
  throw functionsErrors.invalid("Unknown judgment kind", { key: "common.error.invalid" });
}

export function assertSceneReference(sceneId: string | null, version: number | null, providerId: string | null): void {
  if (version === null && providerId === null) return;
  if (!sceneId || sceneId === AGENT_MCP_DESTINATION_ID || !Number.isSafeInteger(version) || (version ?? 0) < 1 || typeof providerId !== "string" || !providerId.trim() || providerId !== providerId.trim()) {
    throw functionsErrors.invalid("Scene binding lacks a valid version or provider", { key: "common.error.invalid" });
  }
}

export function normalizeSceneId(value: string | null, primitive: JudgmentRulePrimitive): string | null {
  if (value == null || value === "") return null;
  if (!isJudgmentRuleDestinationId(value)) {
    throw functionsErrors.invalid("Unsupported rule usage", { key: "common.error.invalid" });
  }
  if (primitive === "score" && value !== AGENT_MCP_DESTINATION_ID) {
    throw functionsErrors.invalid("Score cannot be bound to a page", { key: "common.error.invalid" });
  }
  return value;
}

export function normalizeSubjectKinds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const kinds: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const kind = item.trim();
    if (!kind || seen.has(kind)) continue;
    seen.add(kind);
    kinds.push(kind);
  }
  return kinds;
}

export function normalizeActionMap(value: JudgmentRuleActionMap, sceneId: string | null, primitive: JudgmentRulePrimitive, criteria: JudgmentRuleCriteria): JudgmentRuleActionMap {
  if (sceneId !== AGENT_MCP_DESTINATION_ID) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw functionsErrors.invalid("Invalid recommendation map", { key: "common.error.invalid" });
  const keys = new Set(functionOutputKeys({ primitive, criteria }));
  const result: Record<string, JudgmentRuleActionMap[string]> = {};
  for (const [key, reference] of Object.entries(value)) {
    if (!keys.has(key)) continue;
    if (!reference || typeof reference !== "object" || typeof reference.capability_id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/u.test(reference.capability_id)
      || typeof reference.provider_id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/u.test(reference.provider_id)) {
      throw functionsErrors.invalid("Recommendation lacks an exact action or provider", { key: "common.error.invalid" });
    }
    result[key] = { capability_id: reference.capability_id, provider_id: reference.provider_id };
  }
  return result;
}

export function normalizeSceneMap(
  value: unknown,
  primitive?: JudgmentRulePrimitive,
  criteria?: JudgmentRuleCriteria,
  sceneId?: string | null,
): JudgmentRuleSceneMap {
  if (value == null) return {};
  if (!isRecord(value) || Array.isArray(value)) {
    throw functionsErrors.invalid("Invalid rule mapping", { key: "common.error.invalid" });
  }
  const allowed = primitive && criteria
    ? new Set(functionOutputKeys({ primitive, criteria }))
    : null;
  const mapped: Record<string, string> = {};
  for (const [rawKey, rawTarget] of Object.entries(value)) {
    const key = rawKey.trim();
    const target = typeof rawTarget === "string" ? rawTarget.trim() : "";
    if (!key || !target) continue;
    if (allowed && !allowed.has(key)) continue;
    mapped[key] = target;
  }
  return pruneSceneMap(mapped, primitive, criteria, sceneId);
}

export function pruneSceneMap(
  value: JudgmentRuleSceneMap,
  primitive?: JudgmentRulePrimitive,
  criteria?: JudgmentRuleCriteria,
  sceneId?: string | null,
): JudgmentRuleSceneMap {
  if (sceneId === AGENT_MCP_DESTINATION_ID || sceneId === "") return {};
  if (sceneId === null) return {};
  if (sceneId === undefined) return { ...value };
  if (!primitive || !criteria) return { ...value };
  const allowed = new Set(functionOutputKeys({ primitive, criteria }));
  const mapped: Record<string, string> = {};
  for (const [key, target] of Object.entries(value)) {
    if (!allowed.has(key) || !target) continue;
    mapped[key] = target;
  }
  return mapped;
}

export function normalizeDraftInstructions(value: string): string {
  return value.trim();
}

function normalizeInstructions(value: string): string {
  const instructions = normalizeDraftInstructions(value);
  if (!instructions) throw functionsErrors.invalid("Rule instructions are empty", { key: "common.error.invalid" });
  return instructions;
}

export function normalizeSampleLabel(value: string | undefined, index: number): string {
  return (value ?? "").trim() || `Sample ${index + 1}`;
}

export function normalizeSampleInput(value: string): string {
  const input = value.trim();
  if (!input) throw functionsErrors.invalid("Sample input is empty", { key: "common.error.invalid" });
  return input;
}

export function normalizeCriteria(primitive: JudgmentRulePrimitive, value: JudgmentRuleCriteria, requireComplete: boolean): JudgmentRuleCriteria {
  if (primitive === "noul") return normalizeNoul(value, requireComplete);
  if (primitive === "score") return normalizeScore(value, requireComplete);
  return normalizeChoice(value, requireComplete);
}

function normalizeChoice(value: JudgmentRuleCriteria, requireDescriptions: boolean): ChoiceCriterion[] {
  if (!Array.isArray(value) || value.some((item) => !item || typeof item !== "object" || Array.isArray(item) || !("key" in item))) {
    throw functionsErrors.invalid("Choice options must be an array", { key: "common.error.invalid" });
  }
  const seen = new Set<string>();
  const criteria = (value as readonly ChoiceCriterion[]).map((item) => {
    const key = assertOptionKey(String(item.key ?? "").trim());
    if (seen.has(key)) throw functionsErrors.invalid("Duplicate choice key", { key: "common.error.invalid" });
    seen.add(key);
    const description = String(item.description ?? "").trim();
    if (requireDescriptions && !description) {
      throw functionsErrors.invalid("Missing choice description", { key: "common.error.invalid" });
    }
    return { key, description };
  });
  if (criteria.length < 2) throw functionsErrors.invalid("Choice requires at least two options", { key: "common.error.invalid" });
  return criteria;
}

function normalizeNoul(value: JudgmentRuleCriteria, requireComplete: boolean): NoulCriteria {
  const row = !Array.isArray(value) && value && typeof value === "object"
    ? value as { true_description?: unknown; false_description?: unknown }
    : {};
  const true_description = String(row.true_description ?? "").trim();
  const false_description = String(row.false_description ?? "").trim();
  if (requireComplete && !true_description && !false_description) {
    // Noul criteria are optional at TypeSafe; instructions already required.
  }
  return { true_description, false_description };
}

function normalizeScore(value: JudgmentRuleCriteria, requireComplete: boolean): ScoreCriteria {
  if (!Array.isArray(value)) throw functionsErrors.invalid("Score levels must be an array", { key: "common.error.invalid" });
  const levels = value.map(item => {
    if (typeof item === "string") return item.trim();
    if (isScoreEndpoint(item)) return { endpoint: item.endpoint };
    throw functionsErrors.invalid("Score requires descriptions or default endpoints", { key: "common.error.invalid" });
  });
  if (requireComplete && (levels.length < 2 || levels.some(item => item === ""))) {
    throw functionsErrors.invalid("Score requires at least two described levels", { key: "common.error.invalid" });
  }
  if (!requireComplete && levels.length < 2) {
    throw functionsErrors.invalid("Score requires at least two levels", { key: "common.error.invalid" });
  }
  return levels;
}

/** A function key not yet taken: `key`, or `key_2`, `key_3`… when it is. */
export function uniqueKey(lookup: (key: string) => { id: string } | null, key: string, exceptId?: string): string {
  let candidate = key;
  let n = 2;
  while (keyTaken(lookup, candidate, exceptId)) {
    const suffix = `_${n}`;
    candidate = `${key.slice(0, Math.max(2, 64 - suffix.length))}${suffix}`;
    n += 1;
    if (n > 99) throw functionsErrors.key_conflict("Function key already in use", { key: "common.error.invalid" });
  }
  return candidate;
}

export function assertAvailableKey(lookup: (key: string) => { id: string } | null, key: string, exceptId?: string): string {
  if (keyTaken(lookup, key, exceptId)) throw functionsErrors.key_conflict("Function key already in use", { key: "common.error.invalid" });
  return key;
}

function keyTaken(lookup: (key: string) => { id: string } | null, key: string, exceptId?: string): boolean {
  const row = lookup(key);
  return Boolean(row && row.id !== exceptId);
}
