import type { DatabaseSync } from "node:sqlite";
import {
  FUNCTIONS_DEFAULT_MODEL,
  type ChoiceCriterion,
  type JudgmentRuleActionMap,
  type JudgmentRuleCriteria,
  type JudgmentRuleRecord,
  type JudgmentRuleSample,
  type JudgmentRuleSceneMap,
  type JudgmentRulePreviewRecord,
  type JudgmentRulePrimitive,
  isJudgmentRuleDestinationId,
  isScoreEndpoint, type ScoreCriteria,
  type NoulCriteria,
} from "@molis-ai/molis-work-contracts/modules/functions";
import { isDeepStrictEqual } from "node:util";
import { hashFunctionConfig } from "./hash.js";
import { isRecord, splitFields } from "@molis-ai/molis-work-plugin-sdk";
import { assertFunctionKey, declarerOf, functionsErrors, isPinnedJevModel } from "./keys.js";
import {
  assertPrimitive, assertSceneReference, defaultCriteria, normalizeActionMap, normalizeCriteria, normalizeDraftInstructions,
  normalizeSceneId, normalizeSceneMap, normalizeSubjectKinds,
} from "./record-rules.js";

export interface FunctionRow {
  id: string;
  name: string;
  function_key: string;
  primitive: string;
  model: string;
  instructions: string;
  criteria_json: string;
  scene_id: string | null;
  scene_version: number | null;
  scene_provider_id: string | null;
  subject_kinds_json: string | null;
  scene_map_json: string | null;
  action_map_json: string | null;
  config_hash: string;
  last_preview_json: string | null;
  samples_json: string | null;
  created_at: string;
  updated_at: string;
}

export function insert(db: DatabaseSync, record: JudgmentRuleRecord): void {
  db.prepare(`
    INSERT INTO functions (
      id, name, function_key, primitive, model, instructions, criteria_json,
      scene_id, scene_version, scene_provider_id, subject_kinds_json, scene_map_json, action_map_json, config_hash, last_preview_json, samples_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    record.id,
    record.name,
    record.function_key,
    record.primitive,
    record.model,
    record.instructions,
    JSON.stringify(record.criteria),
    record.scene_id,
    record.scene_version ?? null,
    record.scene_provider_id ?? null,
    JSON.stringify(record.subject_kinds),
    JSON.stringify(record.scene_map),
    JSON.stringify(record.action_map ?? {}),
    record.config_hash,
    record.last_preview ? JSON.stringify(record.last_preview) : null,
    JSON.stringify(record.samples),
    record.created_at,
    record.updated_at,
  );
}

/** The fields that define a rule, as a synced copy carries them and as a rule is created from its full content: no id, hash, trial or samples. */
export const RULE_DEFINITION_FIELDS = ["name", "function_key", "primitive", "model", "instructions", "criteria", "scene_id", "scene_version",
  "scene_provider_id", "subject_kinds", "scene_map", "action_map", "created_at"] as const;

const date = (value: unknown): value is string => typeof value === "string" && value.length <= 32 && Number.isFinite(Date.parse(value));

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
    || !date(row.created_at) || !(row.model === FUNCTIONS_DEFAULT_MODEL || isPinnedJevModel(row.model))) throw invalid();
  const primitive = assertPrimitive(row.primitive);
  const sceneId = normalizeSceneId(row.scene_id, primitive);
  const criteria = normalizeCriteria(primitive, row.criteria as JudgmentRuleCriteria, false);
  const sceneVersion = row.scene_version as number | null;
  assertSceneReference(sceneId, sceneVersion, row.scene_provider_id);
  const result = {
    name: row.name.trim(), function_key: assertFunctionKey(row.function_key), primitive, model: row.model,
    instructions: normalizeDraftInstructions(row.instructions), criteria, scene_id: sceneId, scene_version: sceneVersion,
    scene_provider_id: row.scene_provider_id, subject_kinds: normalizeSubjectKinds(row.subject_kinds),
    scene_map: normalizeSceneMap(row.scene_map, primitive, criteria, sceneId),
    action_map: normalizeActionMap(row.action_map as JudgmentRuleActionMap, sceneId, primitive, criteria), created_at: row.created_at,
  } as const;
  if (!isDeepStrictEqual(result, row)) throw invalid();
  return { definition: result, extras: rest };
}

export function readRuleDefinition(input: unknown) {
  return readRuleDefinitionWithExtras(input).definition;
}

export type RuleDefinition = {
  readonly name: string;
  readonly function_key: string;
  readonly primitive: JudgmentRulePrimitive;
  readonly model: string;
  readonly instructions: string;
  readonly criteria: JudgmentRuleCriteria;
  readonly scene_id: string | null;
  readonly scene_version: number | null;
  readonly scene_provider_id: string | null;
  readonly subject_kinds: readonly string[];
  readonly scene_map: JudgmentRuleSceneMap;
  readonly action_map: JudgmentRuleActionMap;
  readonly created_at: string;
};

export function fromRow(row: FunctionRow): JudgmentRuleRecord {
  const primitive = parsePrimitive(row.primitive);
  const criteria = parseCriteria(primitive, row.criteria_json, declarerOf(row.id, row.function_key) !== null);
  return buildRecord({
    id: row.id,
    name: row.name,
    function_key: row.function_key,
    primitive,
    model: row.model,
    scene_id: parseSceneId(row.scene_id),
    scene_version: row.scene_version ?? null,
    scene_provider_id: row.scene_provider_id ?? null,
    subject_kinds: parseSubjectKinds(row.subject_kinds_json),
    scene_map: parseSceneMap(row.scene_map_json),
    action_map: row.action_map_json ? JSON.parse(row.action_map_json) as JudgmentRuleActionMap : {},
    instructions: row.instructions,
    criteria,
    last_preview: parsePreview(row.last_preview_json, primitive),
    samples: parseSamples(row.samples_json),
    created_at: row.created_at,
    updated_at: row.updated_at,
  });
}

export function buildRecord(input: {
  id: string;
  name: string;
  function_key: string;
  primitive: JudgmentRulePrimitive;
  model: string;
  instructions: string;
  criteria: JudgmentRuleCriteria;
  scene_id: string | null;
  scene_version?: number | null;
  scene_provider_id?: string | null;
  subject_kinds: readonly string[];
  scene_map: JudgmentRuleSceneMap;
  action_map?: JudgmentRuleActionMap;
  last_preview: JudgmentRulePreviewRecord | null;
  samples: readonly JudgmentRuleSample[];
  created_at: string;
  updated_at: string;
}): JudgmentRuleRecord {
  const base = {
    id: input.id,
    name: input.name,
    function_key: input.function_key,
    model: input.model,
    instructions: input.instructions,
    scene_id: input.scene_id,
    scene_version: input.scene_version ?? null,
    scene_provider_id: input.scene_provider_id ?? null,
    subject_kinds: input.subject_kinds,
    scene_map: input.scene_map,
    action_map: input.action_map ?? {},
    config_hash: hashFunctionConfig({
      primitive: input.primitive,
      instructions: input.instructions,
      criteria: input.criteria,
      model: input.model,
    }),
    last_preview: input.last_preview,
    samples: input.samples,
    declared_by: declarerOf(input.id, input.function_key),
    created_at: input.created_at,
    updated_at: input.updated_at,
  };
  if (input.primitive === "noul") {
    return { ...base, primitive: "noul", criteria: input.criteria as NoulCriteria };
  }
  if (input.primitive === "score") {
    return { ...base, primitive: "score", criteria: input.criteria as ScoreCriteria };
  }
  return { ...base, primitive: "choice", criteria: input.criteria as readonly ChoiceCriterion[] };
}

function parsePrimitive(value: string): JudgmentRulePrimitive {
  if (value === "noul" || value === "score") return value;
  return "choice";
}

function parseCriteria(primitive: JudgmentRulePrimitive, raw: string, declared: boolean): JudgmentRuleCriteria {
  try {
    const criteria = JSON.parse(raw) as JudgmentRuleCriteria;
    // A joined declaration keeps its row and samples when its last contributor leaves.
    if (declared && primitive === "choice" && Array.isArray(criteria) && !criteria.length) return [];
    return normalizeCriteria(primitive, criteria, false);
  } catch {
    return defaultCriteria(primitive);
  }
}

function parsePreview(raw: string | null, primitive: JudgmentRulePrimitive): JudgmentRulePreviewRecord | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const outcome = value.outcome === "needs_review" ? "needs_review" : "ok";
    return {
      input: typeof value.input === "string" ? value.input : "",
      outcome,
      primitive: parsePrimitive(typeof value.primitive === "string" ? value.primitive : primitive),
      choice: typeof value.choice === "string" ? value.choice : null,
      noul: typeof value.noul === "number" ? value.noul : null,
      score: typeof value.score === "number" ? value.score : null,
      legend: Array.isArray(value.legend) ? value.legend.filter(item => typeof item === "string" || isScoreEndpoint(item)) : null,
      probabilities: isRecord(value.probabilities)
        ? Object.fromEntries(Object.entries(value.probabilities).filter((entry): entry is [string, number] => typeof entry[1] === "number"))
        : {},
      confidence: typeof value.confidence === "number" ? value.confidence : null,
      model: typeof value.model === "string" ? value.model : "",
      config_hash: typeof value.config_hash === "string" ? value.config_hash : "",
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
      return [{
        id: row.id,
        label: typeof row.label === "string" ? row.label : "",
        input: row.input,
      }];
    });
  } catch {
    return [];
  }
}

function parseSceneId(value: string | null | undefined): string | null {
  if (!value || !isJudgmentRuleDestinationId(value)) return null;
  return value;
}

function parseSubjectKinds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    return normalizeSubjectKinds(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

function parseSceneMap(raw: string | null | undefined): JudgmentRuleSceneMap {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    if (!isRecord(value)) return {};
    const mapped: Record<string, string> = {};
    for (const [rawKey, rawTarget] of Object.entries(value)) {
      const key = rawKey.trim();
      const target = typeof rawTarget === "string" ? rawTarget.trim() : "";
      if (!key || !target) continue;
      mapped[key] = target;
    }
    return mapped;
  } catch {
    return {};
  }
}
