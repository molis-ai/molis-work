import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { internalPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { JudgmentUseDefaultRule } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  ruleFunctionKey, type JudgmentRulePreviewRecord,
  type JudgmentRuleRecord, type JudgmentRuleSample, type JudgmentRuleOptionMap,
} from "@molis-ai/molis-work-contracts/modules/functions";
import { homeSqlitePath, openExistingHomeBlockDatabase, openHomeBlockDatabase, runImmediateTransaction } from "@molis-ai/molis-work-storage";
import { assertFunctionKey, declaredRuleId, declaredRuleIdPrefix, declarerOf, functionsErrors, hashFunctionConfig, suggestFunctionKey } from "./keys.js";
import {
  assertAvailableKey, assertUseReference, buildRecord, defaultCriteria, fromRow, insertRuleRow,
  normalizeActionMap, normalizeCriteria, normalizeSampleInput, normalizeSampleLabel, normalizeUseId,
  normalizeOptionMap, normalizeSubjectKinds, pruneOptionMap, readRuleDefinitionWithExtras, uniqueKey,
  updateRuleRow, type FreshRule, type FunctionRow, type JudgmentRuleDraftPatch, type RuleAsCreated, type RuleContent, type SampleInput,
} from "./records.js";
import { FUNCTIONS_HOME_TABLES } from "./store-schema.js";
import { sqliteTableExists } from "@molis-ai/molis-work-plugin-sdk";

/** A use's declared rule with the use it is for: what the Host passes when a use is registered. */
export interface DeclaredUseRule {
  /** Who declared the use: the plugin's id, or the Host provider's own id for a use the Host declares. The rule row records it. */
  readonly declarer: string;
  readonly use_id: string;
  /** Set when the use's answers are the offers other plugins declare, whose targets only the composition root can name. */
  readonly option_source?: "subject-offers";
  /** The owner assembles this rule's options and kinds from the currently effective declarations. */
  readonly joined?: boolean;
  readonly rule: JudgmentUseDefaultRule;
}

/** What a declared rule is about, for the composition root to resolve its option targets from. */
export interface DeclaredRuleSubject {
  readonly function_key: string;
  readonly use_id: string;
  readonly option_source?: "subject-offers";
  readonly subject_kinds: readonly string[];
  readonly option_keys: readonly string[];
}

/** What leaving a declarer behind removed: the rules it declared, those kept because another installation or project's slot still uses them, and the slots emptied. */
export interface ForgottenDeclaredRules {
  readonly removed: readonly string[];
  readonly kept: readonly string[];
  readonly slots: number;
}

export const HOME_DOCK_INSTRUCTIONS = internalPrompt("system:judgment-rules", "home.dock",
  "Use the original event text and currently available actions to recommend completing or dismissing it. Leave execution to the person.");

/** The next `updated_at`: always later, even within one millisecond. It moves only when the definition changes. */
const laterThan = (previous: string) => new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString();
const hasFunctionsTable = (db: DatabaseSync) => sqliteTableExists(db, "judgment_rules");

function runImmediate<T>(db: DatabaseSync, operation: () => T): T {
  return runImmediateTransaction(db, operation, { savepointPrefix: "_fn_tx" });
}

function withExistingFunctions<T>(homeDirectory: string, run: (db: DatabaseSync) => T): T | undefined {
  if (!existsSync(homeSqlitePath(homeDirectory, FUNCTIONS_HOME_TABLES.block))) return undefined;
  const db = openHomeBlockDatabase(homeDirectory, FUNCTIONS_HOME_TABLES);
  try { return runImmediate(db, () => run(db)); } finally { db.close(); }
}

export function listRules(db: DatabaseSync): JudgmentRuleRecord[] {
  const rows = db.prepare("SELECT * FROM judgment_rules ORDER BY updated_at DESC, rowid DESC").all() as unknown as FunctionRow[];
  return rows.map(fromRow);
}

export function getRule(db: DatabaseSync, id: string): JudgmentRuleRecord | null {
  const row = db.prepare("SELECT * FROM judgment_rules WHERE id = ?").get(id) as FunctionRow | undefined;
  return row ? fromRow(row) : null;
}

export function getRuleByKey(db: DatabaseSync, functionKey: string): JudgmentRuleRecord | null {
  const row = db.prepare("SELECT * FROM judgment_rules WHERE function_key = ?").get(functionKey) as FunctionRow | undefined;
  return row ? fromRow(row) : null;
}

export function requireRule(db: DatabaseSync, id: string): JudgmentRuleRecord {
  const record = getRule(db, id);
  if (!record) throw functionsErrors.not_found("Function not found", { key: "common.error.not-found" });
  return record;
}

/** A rule someone wrote, which can be changed or deleted; a rule a plugin declared for its use stays as declared. */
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
  const record = buildRecord({ id: crypto.randomUUID(), name, function_key, primitive,
    instructions: "", criteria: defaultCriteria(primitive), use_id: null, subject_kinds: [], option_map: {},
    last_preview: null, samples: [], created_at: now, updated_at: now });
  insertRuleRow(db, record);
  return record;
}

/** The rule `createRuleFrom` would write, without writing it: what a caller checks before saving it. */
export function planCreateRuleFrom(db: DatabaseSync, input: RuleContent): JudgmentRuleRecord {
  const now = new Date().toISOString();
  const { definition } = readRuleDefinitionWithExtras({ ...input.definition, created_at: now });
  const samples = (input.samples ?? []).map(sample => ({
    id: sample.id, label: normalizeSampleLabel(sample.label), input: normalizeSampleInput(sample.input),
  }));
  if (new Set(samples.map(sample => sample.id)).size !== samples.length) throw functionsErrors.invalid("Duplicate sample id", { key: "common.error.invalid" });
  if (getRuleByKey(db, definition.function_key)) throw functionsErrors.key_conflict("Function key already in use", { key: "common.error.invalid" });
  return buildRecord({ ...definition, id: crypto.randomUUID(), updated_at: now, last_preview: null, samples });
}

/**
 * Creates a rule from its full content under exactly the key it names (a new id; no trial yet). A key in use is refused as on any save,
 * never given a suffix: the slots that name that key are what this reconnects.
 */
export function createRuleFrom(db: DatabaseSync, input: RuleContent): JudgmentRuleRecord {
  return runImmediate(db, () => {
    const record = planCreateRuleFrom(db, input);
    insertRuleRow(db, record);
    return record;
  });
}

/**
 * The rule as a save of `patch` would leave it, without writing: what a caller checks before saving (the use it names, whether a rule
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
  const config_hash = hashFunctionConfig({ primitive: current.primitive, instructions, criteria });
  const last_preview = current.last_preview?.config_hash === config_hash ? current.last_preview : null;
  const use_id = patch.use_id === undefined ? current.use_id : normalizeUseId(patch.use_id, current.primitive);
  const use_owner = patch.use_owner === undefined ? use_id === current.use_id ? current.use_owner : null : patch.use_owner;
  assertUseReference(use_id, use_owner);
  const subject_kinds = patch.subject_kinds === undefined ? current.subject_kinds : normalizeSubjectKinds(patch.subject_kinds);
  const option_map = patch.option_map === undefined
    ? pruneOptionMap(current.option_map, current.primitive, criteria, use_id)
    : normalizeOptionMap(patch.option_map, current.primitive, criteria, use_id);
  const action_map = normalizeActionMap(patch.action_map === undefined ? current.action_map ?? {} : patch.action_map, use_id, current.primitive, criteria);
  // Saved as it already is: nothing to write, and `updated_at` stays.
  if (isDeepStrictEqual(
    { name, function_key, instructions, criteria, use_id, use_owner, subject_kinds, option_map, action_map },
    { name: current.name, function_key: current.function_key, instructions: current.instructions, criteria: current.criteria, use_id: current.use_id,
      use_owner: current.use_owner, subject_kinds: current.subject_kinds, option_map: current.option_map, action_map: current.action_map ?? {} },
  )) return { current, next: current };
  // `criteria` was normalized for `current.primitive`, so the record keeps its primitive's criteria shape.
  const next = { ...current, name, function_key, instructions, criteria, use_id, use_owner,
    subject_kinds, option_map, action_map, config_hash, last_preview, updated_at: laterThan(current.updated_at) } as JudgmentRuleRecord;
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
    updateRuleRow(db, next, current.function_key);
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
  db.prepare("UPDATE judgment_rules SET last_preview_json = ? WHERE id = ? AND config_hash = ?").run(JSON.stringify(preview), id, storedHash);
  return requireRule(db, id);
}

function writeSamples(db: DatabaseSync, current: JudgmentRuleRecord, samples: readonly JudgmentRuleSample[]): JudgmentRuleRecord {
  // Inside the caller's IMMEDIATE transaction: a sample edit never moves `updated_at`, which tracks the definition only.
  db.prepare("UPDATE judgment_rules SET samples_json = ? WHERE id = ?").run(JSON.stringify(samples), current.id);
  return { ...current, samples };
}

export function addRuleSample(db: DatabaseSync, id: string, input: SampleInput, view: (row: JudgmentRuleRecord) => JudgmentRuleRecord): JudgmentRuleRecord {
  return runImmediate(db, () => {
    const current = view(requireRule(db, id));
    const sample: JudgmentRuleSample = { id: crypto.randomUUID(), label: normalizeSampleLabel(input.label), input: normalizeSampleInput(input.input) };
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
 * Deletes a rule and returns it whole, so the page can offer to save it again under the same key (`createRuleFrom`). Slots and
 * actions find a rule by its key, so they say it was deleted until a rule under that key is saved again. `created` undoes a creation: a rule
 * that is no longer as it was created stays.
 */
export function deleteRule(db: DatabaseSync, id: string, created?: RuleAsCreated): JudgmentRuleRecord {
  return runImmediate(db, () => {
    const current = requireOwnRule(db, id);
    if (created && (current.updated_at !== created.updated_at || !isDeepStrictEqual(current.samples, created.samples))) {
      throw functionsErrors.conflict("Rule changed after its creation", { key: "common.error.conflict" });
    }
    db.prepare("DELETE FROM judgment_rules WHERE id = ?").run(id);
    return current;
  });
}

/**
 * Refuses rules whose key another declarer already holds, before anything is written: a key belongs to the first plugin that declared it.
 * A key held by a rule nobody declared (the person's own, or an older built-in row) is not another declarer's, so it is left as it is.
 */
function admitDeclaredRules(db: DatabaseSync | null, rules: readonly DeclaredUseRule[]): void {
  const pending = new Map<string, string>();
  for (const { declarer, rule } of rules) {
    const row = db?.prepare("SELECT id FROM judgment_rules WHERE function_key = ?").get(rule.function_key) as { id: string } | undefined;
    const holder = row ? declarerOf(row.id, rule.function_key) : pending.get(rule.function_key) ?? null;
    pending.set(rule.function_key, declarer);
    if (holder !== null && holder !== declarer) throw functionsErrors.rule_key_taken("Another plugin already declared this default rule key", { key: "common.error.conflict" });
  }
}

/**
 * Writes the rules uses declare for themselves, each once: a function key that is already in the library keeps what it has, so
 * the first declaration of a key wins and a user's edit to a rule is never written over. `optionMap` gives a rule's option targets that
 * only the composition root can name, asked for a rule only when it is first written.
 */
export function seedDeclaredRules(db: DatabaseSync, rules: readonly DeclaredUseRule[], optionMap: (rule: DeclaredRuleSubject) => JudgmentRuleOptionMap = () => ({})): void {
  runImmediate(db, () => {
    admitDeclaredRules(db, rules);
    insertDeclaredRules(db, rules, optionMap);
  });
}

function insertDeclaredRules(db: DatabaseSync, rules: readonly DeclaredUseRule[], optionMap: (rule: DeclaredRuleSubject) => JudgmentRuleOptionMap): void {
  for (const { declarer, use_id, option_source, rule } of rules) {
    if (db.prepare("SELECT id FROM judgment_rules WHERE function_key = ?").get(rule.function_key)) continue;
    const criteria = rule.options.map(option => ({ key: option.key, description: option.description }));
    const now = new Date().toISOString();
    const subject: DeclaredRuleSubject = { function_key: rule.function_key, use_id, subject_kinds: rule.subject_kinds,
      option_keys: criteria.map(criterion => criterion.key), ...(option_source ? { option_source } : {}) };
    insertRuleRow(db, buildRecord({ id: declaredRuleId(declarer, rule.function_key), name: rule.name, function_key: rule.function_key,
      primitive: "choice", instructions: rule.instructions, criteria, use_id, use_owner: declarer,
      subject_kinds: rule.subject_kinds, option_map: optionMap(subject), last_preview: null, samples: [], created_at: now, updated_at: now }));
  }
}

/** Throws `functions.rule_key_taken` when another declarer already holds one of the rules' keys; nothing is written. */
export function admitDeclaredRulesIn(homeDirectory: string, rules: readonly DeclaredUseRule[]): void {
  const db = openExistingHomeBlockDatabase(homeDirectory, FUNCTIONS_HOME_TABLES);
  try { admitDeclaredRules(db && hasFunctionsTable(db) ? db : null, rules); } finally { db?.close(); }
}

/** Adds the targets the declared rules still lack; the keys of the rules that changed, none when there is no library. */
export function completeDeclaredRuleTargetsIn(homeDirectory: string, rules: readonly DeclaredUseRule[], optionMap: (rule: DeclaredRuleSubject) => JudgmentRuleOptionMap): string[] {
  return withExistingFunctions(homeDirectory, (db) => {
    if (!hasFunctionsTable(db)) return [];
    const changed: string[] = [];
    for (const { declarer, use_id, option_source, joined, rule } of rules) {
      const id = declaredRuleId(declarer, rule.function_key);
      const row = db.prepare("SELECT criteria_json, subject_kinds_json, option_map_json, instructions FROM judgment_rules WHERE id = ? AND function_key = ?").get(id, rule.function_key) as
        { criteria_json: string; subject_kinds_json: string; option_map_json: string | null; instructions: string } | undefined;
      if (!row) continue;
      const criteria = joined ? rule.options : JSON.parse(row.criteria_json) as JudgmentUseDefaultRule["options"];
      const subject_kinds = joined ? rule.subject_kinds : JSON.parse(row.subject_kinds_json) as string[];
      const option_keys = criteria.map(criterion => criterion.key);
      const current = (row.option_map_json ? JSON.parse(row.option_map_json) : {}) as Record<string, string>;
      const subject: DeclaredRuleSubject = { function_key: rule.function_key, use_id, subject_kinds, option_keys, ...(option_source ? { option_source } : {}) };
      const added = Object.entries(optionMap(subject)).filter(([key]) => option_keys.includes(key) && !Object.hasOwn(current, key));
      const definitionChanged = joined && (JSON.stringify(criteria) !== row.criteria_json || JSON.stringify(subject_kinds) !== row.subject_kinds_json);
      if (!definitionChanged && !added.length) continue;
      const now = new Date().toISOString();
      if (definitionChanged) {
        const retained = Object.entries(current).filter(([key]) => option_keys.includes(key));
        const hash = hashFunctionConfig({ primitive: "choice", criteria, instructions: row.instructions });
        db.prepare(`UPDATE judgment_rules SET criteria_json = ?, subject_kinds_json = ?, option_map_json = ?,
          last_preview_json = CASE WHEN config_hash = ? THEN last_preview_json END, config_hash = ?, updated_at = ? WHERE id = ?`)
          .run(JSON.stringify(criteria), JSON.stringify(subject_kinds), JSON.stringify(Object.fromEntries([...retained, ...added])), hash, hash, now, id);
      } else {
        db.prepare("UPDATE judgment_rules SET option_map_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify({ ...current, ...Object.fromEntries(added) }), now, id);
      }
      changed.push(rule.function_key);
    }
    return changed;
  }) ?? [];
}

/**
 * A plugin is uninstalled without keeping its data, or reinstalled discarding it: the platform slots that name the rules it declared go, and
 * the rules with them unless `keepRules` (another installation still holds the plugin). Undefined when there is no library.
 */
export function forgetDeclaredRulesIn(homeDirectory: string, declarer: string, projectId: string | null, keepRules = false): ForgottenDeclaredRules | undefined {
  return withExistingFunctions(homeDirectory, (db) => {
    const keys = new Set((db.prepare("SELECT id, function_key FROM judgment_rules WHERE substr(id, 1, ?) = ?").all(declaredRuleIdPrefix.length, declaredRuleIdPrefix) as Array<{ id: string; function_key: string }>)
      .filter(row => declarerOf(row.id, row.function_key) === declarer).map(row => row.function_key));
    if (!keys.size) return { removed: [], kept: [], slots: 0 };
    const slots = (db.prepare("SELECT use_id, project_id, capability_id, provider_id FROM judgment_slots").all() as Array<{ use_id: string; project_id: string; capability_id: string; provider_id: string }>)
      .flatMap(row => { const key = ruleFunctionKey(row); return key && keys.has(key) ? [{ ...row, key }] : []; });
    const mine = slots.filter(row => projectId === null || row.project_id === projectId);
    for (const row of mine) db.prepare("DELETE FROM judgment_slots WHERE use_id = ? AND project_id = ?").run(row.use_id, row.project_id);
    const stillUsed = new Set(slots.filter(row => !mine.includes(row)).map(row => row.key));
    const kept = [...keys].filter(key => keepRules || stillUsed.has(key));
    const removed = [...keys].filter(key => !kept.includes(key));
    for (const key of removed) {
      db.prepare("DELETE FROM judgment_rules WHERE function_key = ?").run(key);
      db.prepare("DELETE FROM judgment_rule_replacements WHERE function_key = ?").run(key);
    }
    return { removed, kept, slots: mine.length };
  });
}

/**
 * A plugin installation's judgments in one project go when the installation's data goes (uninstalled without keeping its data, or kept
 * data discarded): the ones it recorded through `services.judgments`. Nothing happens when there is no library yet.
 */
export function forgetInstallJudgmentsIn(homeDirectory: string, installId: string, projectId: string): number | undefined {
  return withExistingFunctions(homeDirectory, (db) => {
    const removed = db.prepare("DELETE FROM judgment_records WHERE install_id = ? AND project_id = ?").run(installId, projectId);
    return Number(removed.changes);
  });
}

// ---- the person's own rule in place of a declared one ----

/** What the person decided about a declared rule and one of their own that has its name: theirs is used instead, or it is left as it is. */
export interface RuleReplacement { readonly function_key: string; readonly own_id: string; readonly in_use: boolean }

export function listReplacements(db: DatabaseSync): RuleReplacement[] {
  // Kept by the own rule's key, as slots keep theirs: a rule deleted and saved again under it stands in again.
  return (db.prepare(`SELECT replacement.function_key, own.id AS own_id, replacement.in_use FROM judgment_rule_replacements replacement
    JOIN judgment_rules own ON own.function_key = replacement.own_key`).all() as Array<{ function_key: string; own_id: string; in_use: number }>)
    .map(row => ({ function_key: row.function_key, own_id: row.own_id, in_use: row.in_use === 1 }));
}

/** The stored choice itself, by the own rule's key; `before` is null where nothing had been chosen. */
export interface ReplacementChoice { readonly own_key: string; readonly in_use: boolean }
export interface ReplacementChange extends ReplacementChoice { readonly function_key: string; readonly before: ReplacementChoice | null }

function readChoice(db: DatabaseSync, functionKey: string): ReplacementChoice | null {
  const row = db.prepare("SELECT own_key, in_use FROM judgment_rule_replacements WHERE function_key = ?").get(functionKey) as { own_key: string; in_use: number } | undefined;
  return row ? { own_key: row.own_key, in_use: row.in_use === 1 } : null;
}
function writeChoice(db: DatabaseSync, functionKey: string, { own_key, in_use }: ReplacementChoice): void {
  db.prepare(`INSERT INTO judgment_rule_replacements (function_key, own_key, in_use, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(function_key) DO UPDATE SET own_key = excluded.own_key, in_use = excluded.in_use, updated_at = excluded.updated_at`)
    .run(functionKey, own_key, in_use ? 1 : 0, new Date().toISOString());
}

export function setReplacement(db: DatabaseSync, { function_key, own_id, in_use }: RuleReplacement): ReplacementChange {
  return runImmediate(db, () => {
    const before = readChoice(db, function_key), choice = { own_key: requireRule(db, own_id).function_key, in_use };
    writeChoice(db, function_key, choice);
    return { function_key, ...choice, before };
  });
}

/** Undoes one choice while it is still the one in effect. */
export function restoreReplacement(db: DatabaseSync, { function_key, own_key, in_use, before }: ReplacementChange): void {
  runImmediate(db, () => {
    if (!isDeepStrictEqual(readChoice(db, function_key), { own_key, in_use })) throw functionsErrors.conflict("Another choice was made since", { key: "common.error.conflict" });
    if (before) writeChoice(db, function_key, before);
    else db.prepare("DELETE FROM judgment_rule_replacements WHERE function_key = ?").run(function_key);
  });
}

/** The answers a rule gives, by what they stand for where the rule is used: its option keys are its own, their targets are shared. */
const answersOf = (rule: JudgmentRuleRecord) => rule.primitive === "choice" ? rule.criteria.map(({ key, description }) => ({ key, description, target: Object.hasOwn(rule.option_map, key) ? rule.option_map[key]! : key })) : [];

/**
 * A declared rule asked in the person's own words: their instructions and options under the declared rule's key, so every place that uses
 * it is served without being pointed elsewhere. Null when theirs cannot stand in, because it answers something the declared one never does
 * or judges other kinds of things; the declared rule is then asked as it is.
 */
export function inOwnWords(declared: JudgmentRuleRecord, own: JudgmentRuleRecord): JudgmentRuleRecord | null {
  if (declared.primitive !== "choice" || own.primitive !== "choice" || own.declared_by !== null) return null;
  if (own.subject_kinds.length && declared.subject_kinds.some(kind => !own.subject_kinds.includes(kind))) return null;
  const allowed = new Set(answersOf(declared).map(answer => answer.target)), answers = answersOf(own);
  if (answers.length < 2 || !own.instructions.trim() || answers.some(answer => !answer.description.trim() || !allowed.has(answer.target))) return null;
  const criteria = answers.map(({ key, description }) => ({ key, description }));
  // Theirs now: the declaring plugin's text is not looked up for it, and it serves every use the declared one does.
  return { ...declared, name: own.name, declared_by: null, use_owner: null, instructions: own.instructions, criteria, option_map: Object.fromEntries(answers.map(({ key, target }) => [key, target])),
    config_hash: hashFunctionConfig({ primitive: "choice", instructions: own.instructions, criteria }) };
}
