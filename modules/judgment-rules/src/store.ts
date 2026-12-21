import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { internalPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { ActionSceneBinding, ActionSceneDefaultRule } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  FUNCTIONS_DEFAULT_MODEL, ruleFunctionKey, type JudgmentRulePreviewRecord,
  type JudgmentRuleRecord, type JudgmentRuleSample, type JudgmentRuleSceneMap,
} from "@molis-ai/molis-work-contracts/modules/functions";
import { homeSqlitePath, openExistingHomeBlockDatabase, openHomeBlockDatabase, rollbackPreservingError } from "@molis-ai/molis-work-storage";
import { assertFunctionKey, declaredRuleId, declaredRuleIdPrefix, declarerOf, functionsErrors, hashFunctionConfig, suggestFunctionKey } from "./keys.js";
import {
  assertAvailableKey, assertSceneReference, buildRecord, defaultCriteria, fromRow, insertRuleRow,
  normalizeActionMap, normalizeCriteria, normalizeSampleInput, normalizeSampleLabel, normalizeSceneId,
  normalizeSceneMap, normalizeSubjectKinds, pruneSceneMap, readRuleDefinitionWithExtras, uniqueKey,
  updateRuleRow, type FreshRule, type FunctionRow, type JudgmentRuleDraftPatch, type RuleContent, type SampleInput,
} from "./records.js";
import { FUNCTIONS_HOME_TABLES } from "./store-schema.js";

/** A scene's declared rule with the scene it is for: what the Host passes when a scene is registered. */
export interface DeclaredSceneRule {
  /** Who declared the scene: the plugin's id, or the Host provider's own id for a scene the Host declares. The rule row records it. */
  readonly declarer: string;
  readonly scene_id: string;
  /** Set when the scene's recommendations are the offers other plugins declare, whose targets only the composition root can name. */
  readonly recommendation_source?: "subject-offers";
  /** The owner assembles this rule's options and kinds from the currently effective scene declarations. */
  readonly joined?: boolean;
  readonly rule: ActionSceneDefaultRule;
}

/** What a declared rule is about, for the composition root to resolve its option targets from. */
export interface DeclaredRuleSubject {
  readonly function_key: string;
  readonly scene_id: string;
  readonly recommendation_source?: "subject-offers";
  readonly subject_kinds: readonly string[];
  readonly option_keys: readonly string[];
}

/** What leaving a declarer behind removed: the rules it declared, those kept because another installation or project's binding still uses them, and the bindings removed. */
export interface ForgottenDeclaredRules {
  readonly removed: readonly string[];
  readonly kept: readonly string[];
  readonly bindings: number;
}

export const HOME_DOCK_INSTRUCTIONS = internalPrompt("system:judgment-rules", "home.dock",
  "Use the original event text and currently available actions to recommend completing or dismissing it. Leave execution to the person.");

/** The next `updated_at`: always later, even within one millisecond. It moves only when the definition changes. */
const laterThan = (previous: string) => new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString();
const hasFunctionsTable = (db: DatabaseSync) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'functions'").get());
const savepointDepth = new WeakMap<DatabaseSync, number>();

function runImmediate<T>(db: DatabaseSync, operation: () => T): T {
  const nested = db.isTransaction;
  const depth = savepointDepth.get(db) ?? 0;
  const name = `_fn_tx_${depth + 1}`;
  db.exec(nested ? `SAVEPOINT ${name}` : "BEGIN IMMEDIATE");
  savepointDepth.set(db, depth + 1);
  try {
    const result = operation();
    db.exec(nested ? `RELEASE ${name}` : "COMMIT");
    return result;
  } catch (error) {
    rollbackPreservingError(error, () => {
      if (db.isTransaction) db.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : "ROLLBACK");
    });
    throw error;
  } finally {
    savepointDepth.set(db, depth);
  }
}

function withExistingFunctions<T>(homeDirectory: string, run: (db: DatabaseSync) => T): T | undefined {
  if (!existsSync(homeSqlitePath(homeDirectory, FUNCTIONS_HOME_TABLES.block))) return undefined;
  const db = openHomeBlockDatabase(homeDirectory, FUNCTIONS_HOME_TABLES);
  try { return runImmediate(db, () => run(db)); } finally { db.close(); }
}

export function listRules(db: DatabaseSync): JudgmentRuleRecord[] {
  const rows = db.prepare("SELECT * FROM functions ORDER BY datetime(updated_at) DESC, name COLLATE NOCASE").all() as unknown as FunctionRow[];
  return rows.map(fromRow);
}

export function getRule(db: DatabaseSync, id: string): JudgmentRuleRecord | null {
  const row = db.prepare("SELECT * FROM functions WHERE id = ?").get(id) as FunctionRow | undefined;
  return row ? fromRow(row) : null;
}

export function getRuleByKey(db: DatabaseSync, functionKey: string): JudgmentRuleRecord | null {
  const row = db.prepare("SELECT * FROM functions WHERE function_key = ?").get(functionKey) as FunctionRow | undefined;
  return row ? fromRow(row) : null;
}

export function requireRule(db: DatabaseSync, id: string): JudgmentRuleRecord {
  const record = getRule(db, id);
  if (!record) throw functionsErrors.not_found("Function not found", { key: "common.error.not-found" });
  return record;
}

/** A rule someone wrote, which can be changed or deleted; a rule a plugin declared for its scene stays as declared. */
export function requireOwnRule(db: DatabaseSync, id: string): JudgmentRuleRecord {
  const record = requireRule(db, id);
  if (record.declared_by !== null) throw functionsErrors.declared_fixed("Plugin-declared rules are read-only", { key: "common.error.invalid" });
  return record;
}

export function createRule(db: DatabaseSync, input: FreshRule = {}): JudgmentRuleRecord {
  const primitive = input.primitive ?? "choice";
  const now = new Date().toISOString();
  const name = (input.name ?? "").trim();
  const function_key = uniqueKey(key => getRuleByKey(db, key),
    input.function_key ? assertFunctionKey(input.function_key) : suggestFunctionKey(name, primitive));
  const record = buildRecord({ id: crypto.randomUUID(), name, function_key, primitive, model: FUNCTIONS_DEFAULT_MODEL,
    instructions: "", criteria: defaultCriteria(primitive), scene_id: null, subject_kinds: [], scene_map: {},
    last_preview: null, samples: [], created_at: now, updated_at: now });
  insertRuleRow(db, record);
  return record;
}

/** The rule `createRuleFrom` would write, without writing it: what a caller checks before saving it. */
export function planCreateRuleFrom(db: DatabaseSync, input: RuleContent): JudgmentRuleRecord {
  const now = new Date().toISOString();
  const { definition } = readRuleDefinitionWithExtras({ ...input.definition, created_at: now });
  const samples = (input.samples ?? []).map((sample, index) => ({
    id: sample.id, label: normalizeSampleLabel(sample.label, index), input: normalizeSampleInput(sample.input),
  }));
  if (getRuleByKey(db, definition.function_key)) throw functionsErrors.key_conflict("Function key already in use", { key: "common.error.invalid" });
  return buildRecord({ ...definition, id: crypto.randomUUID(), updated_at: now, last_preview: null, samples });
}

/**
 * Creates a rule from its full content under exactly the key it names (a new id; no trial yet). A key in use is refused as on any save,
 * never given a suffix: the bindings that name that key are what this reconnects.
 */
export function createRuleFrom(db: DatabaseSync, input: RuleContent): JudgmentRuleRecord {
  return runImmediate(db, () => {
    const record = planCreateRuleFrom(db, input);
    insertRuleRow(db, record);
    return record;
  });
}

/**
 * The rule as a save of `patch` would leave it, without writing: what a caller checks before saving (the scene it names, whether a rule
 * that evaluates now still does). `next` is `current` itself when the save changes nothing.
 */
export function planUpdateRule(db: DatabaseSync, id: string, patch: JudgmentRuleDraftPatch): { current: JudgmentRuleRecord; next: JudgmentRuleRecord } {
  const current = requireOwnRule(db, id);
  const name = patch.name === undefined ? current.name : patch.name.trim();
  const function_key = patch.function_key === undefined
    ? current.function_key
    : assertAvailableKey(key => getRuleByKey(db, key), assertFunctionKey(patch.function_key), current.id);
  const instructions = patch.instructions === undefined ? current.instructions : patch.instructions.trim();
  const criteria = patch.criteria === undefined ? current.criteria : normalizeCriteria(current.primitive, patch.criteria, false);
  const config_hash = hashFunctionConfig({ primitive: current.primitive, instructions, criteria, model: current.model });
  const last_preview = current.last_preview?.config_hash === config_hash ? current.last_preview : null;
  const scene_id = patch.scene_id === undefined ? current.scene_id : normalizeSceneId(patch.scene_id, current.primitive);
  const changedScene = scene_id !== current.scene_id;
  const scene_version = patch.scene_version === undefined ? changedScene ? null : current.scene_version ?? null : patch.scene_version;
  const scene_provider_id = patch.scene_provider_id === undefined ? changedScene ? null : current.scene_provider_id ?? null : patch.scene_provider_id;
  assertSceneReference(scene_id, scene_version, scene_provider_id);
  const subject_kinds = patch.subject_kinds === undefined ? current.subject_kinds : normalizeSubjectKinds(patch.subject_kinds);
  const scene_map = patch.scene_map === undefined
    ? pruneSceneMap(current.scene_map, current.primitive, criteria, scene_id)
    : normalizeSceneMap(patch.scene_map, current.primitive, criteria, scene_id);
  const action_map = normalizeActionMap(patch.action_map === undefined ? current.action_map ?? {} : patch.action_map, scene_id, current.primitive, criteria);
  // Saved as it already is: nothing to write, and `updated_at` stays.
  if (isDeepStrictEqual(
    { name, function_key, instructions, criteria, scene_id, scene_version, scene_provider_id, subject_kinds, scene_map, action_map },
    { name: current.name, function_key: current.function_key, instructions: current.instructions, criteria: current.criteria, scene_id: current.scene_id,
      scene_version: current.scene_version ?? null, scene_provider_id: current.scene_provider_id ?? null, subject_kinds: current.subject_kinds, scene_map: current.scene_map, action_map: current.action_map ?? {} },
  )) return { current, next: current };
  // `criteria` was normalized for `current.primitive`, so the record keeps its primitive's criteria shape.
  const next = { ...current, name, function_key, instructions, criteria, scene_id, scene_version, scene_provider_id,
    subject_kinds, scene_map, action_map, config_hash, last_preview, updated_at: laterThan(current.updated_at) } as JudgmentRuleRecord;
  return { current, next };
}

/**
 * Saves a change to a rule; it is live once saved (D-16). The last save wins: a person editing alone is never refused over a version.
 * `check` sees the rule as stored and as it would be saved, inside the write's transaction, and refuses by throwing.
 */
export function updateRule(db: DatabaseSync, id: string, patch: JudgmentRuleDraftPatch, check?: (current: JudgmentRuleRecord, next: JudgmentRuleRecord) => void): JudgmentRuleRecord {
  return runImmediate(db, () => {
    const { current, next } = planUpdateRule(db, id, patch);
    if (next === current) return current;
    check?.(current, next);
    updateRuleRow(db, next);
    return requireRule(db, id);
  });
}

/**
 * Keeps a trial's result on the rule when it was run on the rule as it now is; a trial of a definition changed meanwhile is returned to
 * its caller but not kept (the page shows that the current rule has not been tried).
 */
export function saveRulePreview(db: DatabaseSync, id: string, preview: JudgmentRulePreviewRecord, storedHash: string): JudgmentRuleRecord {
  // The effective hash in the result can belong to a different installation of this declaration.
  // Compare and swap against the library row we actually read, never overwrite an intervening edit.
  db.prepare("UPDATE functions SET last_preview_json = ? WHERE id = ? AND config_hash = ?").run(JSON.stringify(preview), id, storedHash);
  return requireRule(db, id);
}

function writeSamples(db: DatabaseSync, current: JudgmentRuleRecord, samples: readonly JudgmentRuleSample[]): JudgmentRuleRecord {
  // Inside the caller's IMMEDIATE transaction: a sample edit never moves `updated_at`, which tracks the definition only.
  db.prepare("UPDATE functions SET samples_json = ? WHERE id = ?").run(JSON.stringify(samples), current.id);
  return { ...current, samples };
}

export function addRuleSample(db: DatabaseSync, id: string, input: SampleInput, view: (row: JudgmentRuleRecord) => JudgmentRuleRecord): JudgmentRuleRecord {
  return runImmediate(db, () => {
    const current = view(requireRule(db, id));
    const sample: JudgmentRuleSample = { id: crypto.randomUUID(), label: normalizeSampleLabel(input.label, current.samples.length), input: normalizeSampleInput(input.input) };
    return writeSamples(db, current, [...current.samples, sample]);
  });
}

export function removeRuleSample(db: DatabaseSync, id: string, sampleId: string, view: (row: JudgmentRuleRecord) => JudgmentRuleRecord): JudgmentRuleRecord {
  return runImmediate(db, () => {
    const current = view(requireRule(db, id));
    const samples = current.samples.filter((item) => item.id !== sampleId);
    if (samples.length === current.samples.length) throw functionsErrors.sample_not_found("Rule sample not found", { key: "common.error.not-found" });
    return writeSamples(db, current, samples);
  });
}

/**
 * Deletes a rule and returns it whole, so the page can offer to save it again under the same key (`createRuleFrom`). Scene bindings and
 * actions find a rule by its key, so they say it was deleted until a rule under that key is saved again.
 */
export function deleteRule(db: DatabaseSync, id: string): JudgmentRuleRecord {
  return runImmediate(db, () => {
    const current = requireOwnRule(db, id);
    db.prepare("DELETE FROM functions WHERE id = ?").run(id);
    return current;
  });
}

/**
 * Refuses rules whose key another declarer already holds, before anything is written: a key belongs to the first plugin that declared it.
 * A key held by a rule nobody declared (the person's own, or an older built-in row) is not another declarer's, so it is left as it is.
 */
function admitDeclaredRules(db: DatabaseSync, rules: readonly DeclaredSceneRule[]): void {
  for (const { declarer, rule } of rules) {
    const row = db.prepare("SELECT id FROM functions WHERE function_key = ?").get(rule.function_key) as { id: string } | undefined;
    const holder = row ? declarerOf(row.id, rule.function_key) : null;
    if (holder !== null && holder !== declarer) throw functionsErrors.rule_key_taken("Another plugin already declared this default rule key", { key: "common.error.conflict" });
  }
}

/**
 * Writes the rules scenes declare for themselves, each once: a function key that is already in the library keeps what it has, so
 * the first declaration of a key wins and a user's edit to a rule is never written over. `sceneMap` gives a rule's option targets that
 * only the composition root can name, asked for a rule only when it is first written.
 */
export function seedDeclaredRules(db: DatabaseSync, rules: readonly DeclaredSceneRule[], sceneMap: (rule: DeclaredRuleSubject) => JudgmentRuleSceneMap = () => ({})): void {
  admitDeclaredRules(db, rules);
  for (const { declarer, scene_id, recommendation_source, rule } of rules) {
    if (db.prepare("SELECT id FROM functions WHERE function_key = ?").get(rule.function_key)) continue;
    const criteria = rule.options.map(option => ({ key: option.key, description: option.description }));
    const now = new Date().toISOString();
    const subject: DeclaredRuleSubject = { function_key: rule.function_key, scene_id, subject_kinds: rule.subject_kinds,
      option_keys: criteria.map(criterion => criterion.key), ...(recommendation_source ? { recommendation_source } : {}) };
    insertRuleRow(db, buildRecord({ id: declaredRuleId(declarer, rule.function_key), name: rule.name, function_key: rule.function_key,
      primitive: "choice", model: FUNCTIONS_DEFAULT_MODEL, instructions: rule.instructions, criteria, scene_id,
      subject_kinds: rule.subject_kinds, scene_map: sceneMap(subject), last_preview: null, samples: [], created_at: now, updated_at: now }));
  }
}

/** Throws `functions.rule_key_taken` when another declarer already holds one of the rules' keys; nothing is written. */
export function admitDeclaredRulesIn(homeDirectory: string, rules: readonly DeclaredSceneRule[]): void {
  const db = openExistingHomeBlockDatabase(homeDirectory, FUNCTIONS_HOME_TABLES);
  if (!db) return;
  try { if (hasFunctionsTable(db)) admitDeclaredRules(db, rules); } finally { db.close(); }
}

/** Adds the targets the declared rules still lack; the keys of the rules that changed, none when there is no library. */
export function completeDeclaredRuleTargetsIn(homeDirectory: string, rules: readonly DeclaredSceneRule[], sceneMap: (rule: DeclaredRuleSubject) => JudgmentRuleSceneMap): string[] {
  return withExistingFunctions(homeDirectory, (db) => {
    if (!hasFunctionsTable(db)) return [];
    const changed: string[] = [];
    for (const { declarer, scene_id, recommendation_source, joined, rule } of rules) {
      const id = declaredRuleId(declarer, rule.function_key);
      const row = db.prepare("SELECT criteria_json, subject_kinds_json, scene_map_json, model, instructions FROM functions WHERE id = ? AND function_key = ?").get(id, rule.function_key) as
        { criteria_json: string; subject_kinds_json: string; scene_map_json: string | null; model: string; instructions: string } | undefined;
      if (!row) continue;
      const criteria = joined ? rule.options : JSON.parse(row.criteria_json) as ActionSceneDefaultRule["options"];
      const subject_kinds = joined ? rule.subject_kinds : JSON.parse(row.subject_kinds_json) as string[];
      const option_keys = criteria.map(criterion => criterion.key);
      const current = (row.scene_map_json ? JSON.parse(row.scene_map_json) : {}) as Record<string, string>;
      const subject: DeclaredRuleSubject = { function_key: rule.function_key, scene_id, subject_kinds, option_keys, ...(recommendation_source ? { recommendation_source } : {}) };
      const added = Object.entries(sceneMap(subject)).filter(([key]) => option_keys.includes(key) && !Object.hasOwn(current, key));
      const definitionChanged = joined && (JSON.stringify(criteria) !== row.criteria_json || JSON.stringify(subject_kinds) !== row.subject_kinds_json);
      if (!definitionChanged && !added.length) continue;
      const now = new Date().toISOString();
      if (definitionChanged) {
        const retained = Object.entries(current).filter(([key]) => option_keys.includes(key));
        const hash = hashFunctionConfig({ primitive: "choice", criteria, model: row.model, instructions: row.instructions });
        db.prepare(`UPDATE functions SET criteria_json = ?, subject_kinds_json = ?, scene_map_json = ?,
          last_preview_json = CASE WHEN config_hash = ? THEN last_preview_json END, config_hash = ?, updated_at = ? WHERE id = ?`)
          .run(JSON.stringify(criteria), JSON.stringify(subject_kinds), JSON.stringify(Object.fromEntries([...retained, ...added])), hash, hash, now, id);
      } else {
        db.prepare("UPDATE functions SET scene_map_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify({ ...current, ...Object.fromEntries(added) }), now, id);
      }
      changed.push(rule.function_key);
    }
    return changed;
  }) ?? [];
}

/**
 * A plugin is uninstalled without keeping its data, or reinstalled discarding it: the bindings that name the rules it declared go, and the
 * rules with them unless `keepRules` (another installation still holds the plugin). Undefined when there is no library.
 */
export function forgetDeclaredRulesIn(homeDirectory: string, declarer: string, projectId: string | null, keepRules = false): ForgottenDeclaredRules | undefined {
  return withExistingFunctions(homeDirectory, (db) => {
    const keys = new Set((db.prepare("SELECT id, function_key FROM functions WHERE substr(id, 1, ?) = ?").all(declaredRuleIdPrefix.length, declaredRuleIdPrefix) as Array<{ id: string; function_key: string }>)
      .filter(row => declarerOf(row.id, row.function_key) === declarer).map(row => row.function_key));
    if (!keys.size) return { removed: [], kept: [], bindings: 0 };
    const bindings = (db.prepare("SELECT scene_id, project_id, action_binding_json FROM function_scene_bindings").all() as Array<{ scene_id: string; project_id: string; action_binding_json: string }>)
      .flatMap(row => { const key = ruleFunctionKey((JSON.parse(row.action_binding_json) as ActionSceneBinding).function); return key && keys.has(key) ? [{ ...row, key }] : []; });
    const mine = bindings.filter(row => projectId === null || row.project_id === projectId);
    for (const row of mine) db.prepare("DELETE FROM function_scene_bindings WHERE scene_id = ? AND project_id = ?").run(row.scene_id, row.project_id);
    const stillUsed = new Set(bindings.filter(row => !mine.includes(row)).map(row => row.key));
    const kept = [...keys].filter(key => keepRules || stillUsed.has(key));
    const removed = [...keys].filter(key => !kept.includes(key));
    for (const key of removed) db.prepare("DELETE FROM functions WHERE function_key = ?").run(key);
    return { removed, kept, bindings: mine.length };
  });
}

/**
 * A plugin installation's judgments in one project go when the installation's data goes (uninstalled without keeping its data, or kept
 * data discarded): the ones it recorded through `services.judgments`. Nothing happens when there is no library yet.
 */
export function forgetInstallJudgmentsIn(homeDirectory: string, installId: string, projectId: string): number | undefined {
  return withExistingFunctions(homeDirectory, (db) => {
    const removed = db.prepare("DELETE FROM function_judgments WHERE install_id = ? AND project_id = ?").run(installId, projectId);
    return Number(removed.changes);
  });
}
