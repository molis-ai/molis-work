import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { isRecord, objectSchema, splitFields, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_REFERENCE_SCHEMA, type DeepReadonly } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  AGENT_MCP_DESTINATION_ID, FUNCTIONS_DEFAULT_MODEL, SCORE_LEVEL_SCHEMA, functionOutputKeys, isJudgmentRuleDestinationId,
  isScoreEndpoint, type ChoiceCriterion, type JudgmentRuleActionMap, type JudgmentRuleCriteria,
  type JudgmentRulePreviewRecord, type JudgmentRulePrimitive, type JudgmentRuleRecord,
  type JudgmentRuleSample, type JudgmentRuleSceneMap, type NoulCriteria, type ScoreCriteria,
} from "@molis-ai/molis-work-contracts/modules/functions";
import { assertFunctionKey, assertOptionKey, declarerOf, functionsErrors, hashFunctionConfig, isPinnedJevModel, numberRecord } from "./keys.js";

export const text = { type: "string" } as const;
export const id = { type: "string", minLength: 1 } as const;
export const nullableText = { type: ["string", "null"] } as const;
export const primitive = { enum: ["choice", "noul", "score"] } as const;
const strings = { type: "array", items: text } as const;
const criteriaSchema = { oneOf: [
  { type: "array", minItems: 2, items: SCORE_LEVEL_SCHEMA },
  { type: "array", minItems: 2, items: { type: "object", properties: { key: text, description: text }, required: ["key", "description"] } },
  { type: "object", properties: { true_description: text, false_description: text }, required: ["true_description", "false_description"] },
] } as const;
export const patchSchema = { type: "object", properties: {
  name: text, function_key: text, instructions: text, criteria: criteriaSchema, scene_id: nullableText,
  scene_version: { type: ["integer", "null"], minimum: 1 }, scene_provider_id: nullableText,
  subject_kinds: strings, scene_map: { type: "object", additionalProperties: text },
  action_map: { type: "object", additionalProperties: { ...ACTION_REFERENCE_SCHEMA, required: ["capability_id", "provider_id"] } },
} } as const;
export type JudgmentRuleDraftPatch = InferActionInput<typeof patchSchema>;

/**
 * A rule's full content, as a delete returns it: creating from it saves the rule again under exactly that key (undo of a delete), checked
 * field by field like any save. The id, times and trial are new.
 */
const definitionSchema = { type: "object", properties: { ...patchSchema.properties, primitive, model: text },
  required: ["name", "function_key", "primitive", "model", "instructions", "criteria", "scene_id", "scene_version", "scene_provider_id", "subject_kinds", "scene_map", "action_map"] } as const;
export const samplesSchema = { type: "array", items: { type: "object", properties: { id, label: text, input: text }, required: ["id", "label", "input"] } } as const;
/** A new rule from its fields, or (undoing a delete) from a deleted rule's full content and samples: one or the other, never both. */
const freshInput = objectSchema({ primitive, name: text, function_key: text }, []);
const contentInput = objectSchema({ definition: definitionSchema, samples: samplesSchema }, ["definition"]);
export const createInput = { type: "object", oneOf: [freshInput, contentInput] } as const;
export type FreshRule = DeepReadonly<InferActionInput<typeof freshInput>>;
/** A rule created from its full content (undoing a delete saves it again this way): its definition and samples; the id, hash and times are the store's. */
export type RuleContent = DeepReadonly<InferActionInput<typeof contentInput>>;
export const addSampleInput = objectSchema({ id, input: text, label: text }, ["id", "input"]);
export type SampleInput = Omit<InferActionInput<typeof addSampleInput>, "id">;

const DEFAULT_CHOICE: readonly ChoiceCriterion[] = [{ key: "yes", description: "" }, { key: "no", description: "" }];
const DEFAULT_NOUL: NoulCriteria = { true_description: "", false_description: "" };

export function assertReadyToEvaluate(record: JudgmentRuleRecord): void {
  if (!record.instructions.trim()) throw functionsErrors.invalid("Rule instructions are empty", { key: "common.error.invalid" });
  normalizeCriteria(record.primitive, record.criteria, true);
}

/**
 * D-16: a saved rule takes effect as soon as it says what it decides (instructions and every option described). Until then it is kept
 * as written and edited like any other, but there is nothing to offer callers yet, so it is not a callable judgment.
 */
export function isReadyToEvaluate(record: JudgmentRuleRecord): boolean {
  try { assertReadyToEvaluate(record); return true; } catch { return false; }
}

export function defaultCriteria(kind: JudgmentRulePrimitive): JudgmentRuleCriteria {
  if (kind === "noul") return DEFAULT_NOUL;
  if (kind === "score") return [{ endpoint: "low" }, { endpoint: "high" }];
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

export function normalizeSceneId(value: string | null, kind: JudgmentRulePrimitive): string | null {
  if (value == null || value === "") return null;
  if (!isJudgmentRuleDestinationId(value)) throw functionsErrors.invalid("Unsupported rule usage", { key: "common.error.invalid" });
  if (kind === "score" && value !== AGENT_MCP_DESTINATION_ID) throw functionsErrors.invalid("Score cannot be bound to a page", { key: "common.error.invalid" });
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

export function normalizeActionMap(value: JudgmentRuleActionMap, sceneId: string | null, kind: JudgmentRulePrimitive, criteria: JudgmentRuleCriteria): JudgmentRuleActionMap {
  if (sceneId !== AGENT_MCP_DESTINATION_ID) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw functionsErrors.invalid("Invalid recommendation map", { key: "common.error.invalid" });
  const keys = new Set(functionOutputKeys({ primitive: kind, criteria }));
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

export function normalizeSceneMap(value: unknown, kind?: JudgmentRulePrimitive, criteria?: JudgmentRuleCriteria, sceneId?: string | null): JudgmentRuleSceneMap {
  if (value == null) return {};
  if (!isRecord(value) || Array.isArray(value)) throw functionsErrors.invalid("Invalid rule mapping", { key: "common.error.invalid" });
  if (sceneId === AGENT_MCP_DESTINATION_ID || sceneId === "" || sceneId === null) return {};
  const allowed = kind && criteria ? new Set(functionOutputKeys({ primitive: kind, criteria })) : null;
  const mapped: Record<string, string> = {};
  for (const [rawKey, rawTarget] of Object.entries(value)) {
    const key = rawKey.trim();
    const target = typeof rawTarget === "string" ? rawTarget.trim() : "";
    if (!key || !target || (allowed && !allowed.has(key))) continue;
    mapped[key] = target;
  }
  return mapped;
}

export function pruneSceneMap(value: JudgmentRuleSceneMap, kind?: JudgmentRulePrimitive, criteria?: JudgmentRuleCriteria, sceneId?: string | null): JudgmentRuleSceneMap {
  if (sceneId === AGENT_MCP_DESTINATION_ID || sceneId === "" || sceneId === null) return {};
  if (sceneId === undefined || !kind || !criteria) return { ...value };
  const allowed = new Set(functionOutputKeys({ primitive: kind, criteria }));
  return Object.fromEntries(Object.entries(value).filter(([key, target]) => allowed.has(key) && Boolean(target)));
}

export function normalizeSampleLabel(value: string | undefined, index: number): string {
  return (value ?? "").trim() || `Sample ${index + 1}`;
}

export function normalizeSampleInput(value: string): string {
  const input = value.trim();
  if (!input) throw functionsErrors.invalid("Sample input is empty", { key: "common.error.invalid" });
  return input;
}

export function normalizeCriteria(kind: JudgmentRulePrimitive, value: JudgmentRuleCriteria, requireComplete: boolean): JudgmentRuleCriteria {
  if (kind === "noul") return normalizeNoul(value);
  if (kind === "score") return normalizeScore(value, requireComplete);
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
    if (requireDescriptions && !description) throw functionsErrors.invalid("Missing choice description", { key: "common.error.invalid" });
    return { key, description };
  });
  if (criteria.length < 2) throw functionsErrors.invalid("Choice requires at least two options", { key: "common.error.invalid" });
  return criteria;
}

function normalizeNoul(value: JudgmentRuleCriteria): NoulCriteria {
  // Noul criteria are optional at TypeSafe; instructions already required.
  const row = !Array.isArray(value) && value && typeof value === "object"
    ? value as { true_description?: unknown; false_description?: unknown } : {};
  return { true_description: String(row.true_description ?? "").trim(), false_description: String(row.false_description ?? "").trim() };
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
  if (!requireComplete && levels.length < 2) throw functionsErrors.invalid("Score requires at least two levels", { key: "common.error.invalid" });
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

export interface FunctionRow {
  id: string; name: string; function_key: string; primitive: string; model: string; instructions: string;
  criteria_json: string; scene_id: string | null; scene_version: number | null; scene_provider_id: string | null;
  subject_kinds_json: string | null; scene_map_json: string | null; action_map_json: string | null;
  config_hash: string; last_preview_json: string | null; samples_json: string | null; created_at: string; updated_at: string;
}

export type RuleDefinition = {
  readonly name: string; readonly function_key: string; readonly primitive: JudgmentRulePrimitive; readonly model: string;
  readonly instructions: string; readonly criteria: JudgmentRuleCriteria; readonly scene_id: string | null;
  readonly scene_version: number | null; readonly scene_provider_id: string | null; readonly subject_kinds: readonly string[];
  readonly scene_map: JudgmentRuleSceneMap; readonly action_map: JudgmentRuleActionMap; readonly created_at: string;
};

/** The fields that define a rule, as a synced copy carries them and as a rule is created from its full content: no id, hash, trial or samples. */
export const RULE_DEFINITION_FIELDS = ["name", "function_key", "primitive", "model", "instructions", "criteria", "scene_id", "scene_version",
  "scene_provider_id", "subject_kinds", "scene_map", "action_map", "created_at"] as const;

const isIsoDate = (value: unknown): value is string => typeof value === "string" && value.length <= 32 && Number.isFinite(Date.parse(value));

const mutableRuleColumns = (record: JudgmentRuleRecord, lastPreviewJson: string | null) => [
  record.name, record.function_key, record.primitive, record.model, record.instructions, JSON.stringify(record.criteria),
  record.scene_id, record.scene_version ?? null, record.scene_provider_id ?? null, JSON.stringify(record.subject_kinds),
  JSON.stringify(record.scene_map), JSON.stringify(record.action_map ?? {}), record.config_hash, lastPreviewJson,
  record.created_at, record.updated_at,
];

export function insertRuleRow(db: DatabaseSync, record: JudgmentRuleRecord): void {
  const previewJson = record.last_preview ? JSON.stringify(record.last_preview) : null;
  db.prepare(`INSERT INTO functions (
      id, name, function_key, primitive, model, instructions, criteria_json, scene_id, scene_version, scene_provider_id,
      subject_kinds_json, scene_map_json, action_map_json, config_hash, last_preview_json, created_at, updated_at, samples_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(record.id, ...mutableRuleColumns(record, previewJson), JSON.stringify(record.samples));
}

export function updateRuleRow(db: DatabaseSync, record: JudgmentRuleRecord, lastPreviewJson: string | null = record.last_preview ? JSON.stringify(record.last_preview) : null): void {
  db.prepare(`UPDATE functions SET
      name = ?, function_key = ?, primitive = ?, model = ?, instructions = ?, criteria_json = ?, scene_id = ?, scene_version = ?,
      scene_provider_id = ?, subject_kinds_json = ?, scene_map_json = ?, action_map_json = ?, config_hash = ?, last_preview_json = ?,
      created_at = ?, updated_at = ?
    WHERE id = ?`).run(...mutableRuleColumns(record, lastPreviewJson), record.id);
}

/**
 * Postel tolerant read of a rule definition (P1-09 / Decision 105): validates all known fields with the same rules
 * a save applies and separates unknown future fields into `extras` so sync owners can keep them in `replica_extras`.
 */
export function readRuleDefinitionWithExtras(input: unknown): { definition: RuleDefinition; extras: Record<string, unknown> } {
  const invalid = () => functionsErrors.invalid("Invalid judgment rule definition", { key: "common.error.invalid" });
  const { fields: row, rest } = splitFields(input, RULE_DEFINITION_FIELDS, () => { throw invalid(); });
  for (const field of RULE_DEFINITION_FIELDS) if (!Object.hasOwn(row, field)) throw invalid();
  if (typeof row.name !== "string" || typeof row.function_key !== "string" || typeof row.primitive !== "string"
    || typeof row.model !== "string" || typeof row.instructions !== "string"
    || !(row.scene_id === null || typeof row.scene_id === "string") || !(row.scene_provider_id === null || typeof row.scene_provider_id === "string")
    || !(row.scene_version === null || Number.isSafeInteger(row.scene_version) && Number(row.scene_version) > 0)
    || !isIsoDate(row.created_at) || !(row.model === FUNCTIONS_DEFAULT_MODEL || isPinnedJevModel(row.model))) throw invalid();
  const kind = assertPrimitive(row.primitive);
  const sceneId = normalizeSceneId(row.scene_id, kind);
  const criteria = normalizeCriteria(kind, row.criteria as JudgmentRuleCriteria, false);
  const sceneVersion = row.scene_version as number | null;
  assertSceneReference(sceneId, sceneVersion, row.scene_provider_id);
  const definition = {
    name: row.name.trim(), function_key: assertFunctionKey(row.function_key), primitive: kind, model: row.model,
    instructions: row.instructions.trim(), criteria, scene_id: sceneId, scene_version: sceneVersion,
    scene_provider_id: row.scene_provider_id, subject_kinds: normalizeSubjectKinds(row.subject_kinds),
    scene_map: normalizeSceneMap(row.scene_map, kind, criteria, sceneId),
    action_map: normalizeActionMap(row.action_map as JudgmentRuleActionMap, sceneId, kind, criteria), created_at: row.created_at,
  } as const;
  if (!isDeepStrictEqual(definition, row)) throw invalid();
  return { definition, extras: rest };
}

export function fromRow(row: FunctionRow): JudgmentRuleRecord {
  const kind = parsePrimitive(row.primitive);
  return buildRecord({
    id: row.id, name: row.name, function_key: row.function_key, primitive: kind, model: row.model,
    scene_id: row.scene_id && isJudgmentRuleDestinationId(row.scene_id) ? row.scene_id : null,
    scene_version: row.scene_version ?? null, scene_provider_id: row.scene_provider_id ?? null,
    subject_kinds: parseSubjectKinds(row.subject_kinds_json), scene_map: parseSceneMap(row.scene_map_json),
    action_map: row.action_map_json ? JSON.parse(row.action_map_json) as JudgmentRuleActionMap : {},
    instructions: row.instructions, criteria: parseCriteria(kind, row.criteria_json, declarerOf(row.id, row.function_key) !== null),
    last_preview: parsePreview(row.last_preview_json, kind), samples: parseSamples(row.samples_json),
    created_at: row.created_at, updated_at: row.updated_at,
  });
}

export function buildRecord(input: {
  id: string; name: string; function_key: string; primitive: JudgmentRulePrimitive; model: string; instructions: string;
  criteria: JudgmentRuleCriteria; scene_id: string | null; scene_version?: number | null; scene_provider_id?: string | null;
  subject_kinds: readonly string[]; scene_map: JudgmentRuleSceneMap; action_map?: JudgmentRuleActionMap;
  last_preview: JudgmentRulePreviewRecord | null; samples: readonly JudgmentRuleSample[]; created_at: string; updated_at: string;
}): JudgmentRuleRecord {
  const base = {
    id: input.id, name: input.name, function_key: input.function_key, model: input.model, instructions: input.instructions,
    scene_id: input.scene_id, scene_version: input.scene_version ?? null, scene_provider_id: input.scene_provider_id ?? null,
    subject_kinds: input.subject_kinds, scene_map: input.scene_map, action_map: input.action_map ?? {},
    config_hash: hashFunctionConfig({ primitive: input.primitive, instructions: input.instructions, criteria: input.criteria, model: input.model }),
    last_preview: input.last_preview, samples: input.samples, declared_by: declarerOf(input.id, input.function_key),
    created_at: input.created_at, updated_at: input.updated_at,
  };
  if (input.primitive === "noul") return { ...base, primitive: "noul", criteria: input.criteria as NoulCriteria };
  if (input.primitive === "score") return { ...base, primitive: "score", criteria: input.criteria as ScoreCriteria };
  return { ...base, primitive: "choice", criteria: input.criteria as readonly ChoiceCriterion[] };
}

function parsePrimitive(value: string): JudgmentRulePrimitive {
  return value === "noul" || value === "score" ? value : "choice";
}

function parseCriteria(kind: JudgmentRulePrimitive, raw: string, declared: boolean): JudgmentRuleCriteria {
  try {
    const criteria = JSON.parse(raw) as JudgmentRuleCriteria;
    // A joined declaration keeps its row and samples when its last contributor leaves.
    if (declared && kind === "choice" && Array.isArray(criteria) && !criteria.length) return [];
    return normalizeCriteria(kind, criteria, false);
  } catch {
    return defaultCriteria(kind);
  }
}

function parsePreview(raw: string | null, kind: JudgmentRulePrimitive): JudgmentRulePreviewRecord | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    return {
      input: typeof value.input === "string" ? value.input : "", outcome: value.outcome === "needs_review" ? "needs_review" : "ok",
      primitive: parsePrimitive(typeof value.primitive === "string" ? value.primitive : kind),
      choice: typeof value.choice === "string" ? value.choice : null, noul: typeof value.noul === "number" ? value.noul : null,
      score: typeof value.score === "number" ? value.score : null,
      legend: Array.isArray(value.legend) ? value.legend.filter(item => typeof item === "string" || isScoreEndpoint(item)) : null,
      probabilities: numberRecord(value.probabilities), confidence: typeof value.confidence === "number" ? value.confidence : null,
      model: typeof value.model === "string" ? value.model : "", config_hash: typeof value.config_hash === "string" ? value.config_hash : "",
      at: typeof value.at === "string" ? value.at : "",
    };
  } catch {
    return null;
  }
}

function parseSamples(raw: string | null): JudgmentRuleSample[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const row = item as Record<string, unknown>;
      if (typeof row.id !== "string" || typeof row.input !== "string") return [];
      return [{ id: row.id, label: typeof row.label === "string" ? row.label : "", input: row.input }];
    });
  } catch {
    return [];
  }
}

function parseSubjectKinds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try { return normalizeSubjectKinds(JSON.parse(raw) as unknown); } catch { return []; }
}

function parseSceneMap(raw: string | null | undefined): JudgmentRuleSceneMap {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return isRecord(value) && !Array.isArray(value) ? normalizeSceneMap(value) : {};
  } catch {
    return {};
  }
}
