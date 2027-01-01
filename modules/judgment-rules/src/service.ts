import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { homeSqlitePath, openHomeBlockDatabase, runImmediateTransaction, withHomeDatabase } from "@molis-ai/molis-work-storage";
import {
  AGENT_MCP_DESTINATION_ID, filterSuggestedOptionIds, functionOutputKeys, mapJudgmentChoice,
  type JudgmentRecord, type JudgmentRuleDescribe, type JudgmentRuleInvokeResult, type JudgmentRuleOutcome,
  type JudgmentRulePreviewRecord, type JudgmentRuleRecord, type JudgmentRuleOptionMap,
  type JudgmentRuleSummary, type JudgmentEvaluateResult, type JudgmentProvider,
} from "@molis-ai/molis-work-contracts/modules/functions";
import { declarerOf, functionsErrors } from "./keys.js";
import { assertReadyToEvaluate, isReadyToEvaluate, type FreshRule, type JudgmentRuleDraftPatch, type RuleAsCreated, type RuleContent, type SampleInput } from "./records.js";
import { getJudgmentSlot, latestJudgment, latestUseJudgments, listJudgments, recordJudgment, setJudgmentSlot, type RecordJudgmentInput, type StoredJudgmentSlot } from "./judgments.js";
import {
  addRuleSample, createRule, createRuleFrom, deleteRule, getRule, getRuleByKey, listRules, planCreateRuleFrom,
  planUpdateRule, removeRuleSample, requireOwnRule, requireRule, saveRulePreview, seedDeclaredRules,
  inOwnWords, listReplacements, restoreReplacement, setReplacement, updateRule, type DeclaredRuleSubject, type DeclaredUseRule, type ReplacementChange,
} from "./store.js";
import { FUNCTIONS_HOME_TABLES } from "./store-schema.js";

export interface FunctionsServiceOptions {
  /** The Home whose Functions library the service opens, and closes with `close()`. */
  readonly home: string;
  /** Asks whichever model the person has judgments made by; the Host knows which. */
  readonly provider: JudgmentProvider;
  /** The same effective definition the host offers in this project's action directory. */
  readonly projectRules?: (projectId: string) => (record: JudgmentRuleRecord) => JudgmentRuleRecord | null;
  /** What the person reads a declared rule as, in their language: one of theirs with that name counts as its namesake. */
  readonly declaredTitle?: (record: JudgmentRuleRecord) => string | undefined;
  /** Only for display, after the pair has been chosen by its actual title. */
  readonly distinguishTitle?: (record: JudgmentRuleRecord, title: string) => string;
}

/** A declared rule and one of the person's own that has its name. */
export interface NamesakeRules {
  readonly function_key: string;
  readonly name: string;
  readonly own_id: string;
  /** What the person chose; `undecided` until they do, and the declared one is in use. */
  readonly choice: "undecided" | "declared" | "own";
}

/** A library row owns the samples and mappings. A trial belongs only to the wording and choices that ran. */
function makeRuleView(options: FunctionsServiceOptions, projectId?: string) {
  const project = projectId && options.projectRules?.(projectId);
  return (stored: JudgmentRuleRecord) => {
    const row = project && stored.declared_by ? project(stored) : stored;
    return row?.last_preview && row.last_preview.config_hash !== row.config_hash ? { ...row, last_preview: null } : row;
  };
}

function activeRule(options: FunctionsServiceOptions, record: JudgmentRuleRecord, projectId?: string): JudgmentRuleRecord {
  const rule = makeRuleView(options, projectId)(record);
  if (!rule) throw functionsErrors.provider_failed("Project rule instructions unavailable", { key: "common.error.upstream" });
  return rule;
}

/** A declared rule as it is asked: in the person's own words where they chose theirs and it still fits, else as declared. */
function ownWords(db: DatabaseSync) {
  let chosen: ReadonlyMap<string, string> | undefined;
  return (record: JudgmentRuleRecord): JudgmentRuleRecord => {
    if (record.declared_by === null) return record;
    chosen ??= new Map(listReplacements(db).filter(row => row.in_use).map(row => [row.function_key, row.own_id]));
    const ownId = chosen.get(record.function_key), own = ownId === undefined ? null : getRule(db, ownId);
    return own && inOwnWords(record, own) || record;
  };
}

function effectiveRule(db: DatabaseSync, options: FunctionsServiceOptions, functionKey: string, projectId?: string): JudgmentRuleRecord {
  const stored = getRuleByKey(db, functionKey);
  if (!stored) throw functionsErrors.not_found("Function not found", { key: "common.error.not-found" });
  const record = ownWords(db)(activeRule(options, stored, projectId));
  if (!isReadyToEvaluate(record)) throw functionsErrors.not_found("Function is not ready for evaluation", { key: "common.error.not-found" });
  return record;
}

async function evaluateRule(provider: JudgmentProvider, record: JudgmentRuleRecord, input: string, signal?: AbortSignal, projectId?: string) {
  signal?.throwIfAborted();
  const state = input.trim();
  if (!state) throw functionsErrors.invalid("Trial input is empty", { key: "common.error.invalid" });
  assertReadyToEvaluate(record);
  const result = await provider.evaluate(record, state, signal, projectId);
  signal?.throwIfAborted();
  return result;
}

function outcomeOf(result: JudgmentEvaluateResult): JudgmentRuleOutcome {
  return result.primitive === "choice" && !result.choice ? "needs_review" : "ok";
}

function invokeData(result: JudgmentEvaluateResult): JudgmentRuleInvokeResult["data"] {
  if (result.primitive === "noul") return { holds: result.holds === true, ...(result.probability === null ? {} : { probability: result.probability }) };
  if (result.primitive === "score") return { score: result.score ?? 0, legend: result.legend ?? [] };
  return { choice: result.choice };
}

export class FunctionsService {
  private readonly db: DatabaseSync;
  private readonly provider: JudgmentProvider;

  constructor(private readonly options: FunctionsServiceOptions) {
    this.db = openHomeBlockDatabase(options.home, FUNCTIONS_HOME_TABLES);
    this.provider = options.provider;
  }

  /** Releases the library. The service is not usable afterwards. */
  close(): void { this.db.close(); }

  /**
   * Writes the rules uses declare for themselves, each once (the first declaration of a function key wins). `optionMap` gives a rule's
   * option targets that only the composition root can resolve, asked for a rule only when it is first written.
   */
  seedDeclaredRules(rules: readonly DeclaredUseRule[], optionMap?: (rule: DeclaredRuleSubject) => JudgmentRuleOptionMap): void {
    seedDeclaredRules(this.db, rules, optionMap);
  }

  list(projectId?: string): JudgmentRuleRecord[] {
    const view = makeRuleView(this.options, projectId);
    return listRules(this.db).map(view).filter(row => row !== null);
  }

  /** The record under a function key in this caller's partition. */
  getByKey(functionKey: string, projectId?: string): JudgmentRuleRecord | null {
    const record = getRuleByKey(this.db, functionKey);
    return record && makeRuleView(this.options, projectId)(record);
  }

  /** The rules as they are asked: every saved rule that says what it decides (`isReadyToEvaluate`), a declared one in the person's own words where they chose theirs. */
  inEffect(projectId?: string): JudgmentRuleRecord[] { return this.list(projectId).map(ownWords(this.db)).filter(isReadyToEvaluate); }

  /** One rule as it is asked, for a caller that already holds the record it was read from. */
  asAsked(record: JudgmentRuleRecord): JudgmentRuleRecord { return ownWords(this.db)(record); }

  summaries(projectId?: string): JudgmentRuleSummary[] {
    return this.inEffect(projectId).map(({ function_key, name, primitive }) => ({ function_key, name, primitive }));
  }

  /** Declared rules that share their name with one of the person's own which could stand in for them. */
  namesakes(): NamesakeRules[] {
    return namesakesIn(this.db, this.options.declaredTitle, this.options.distinguishTitle);
  }

  /** Whether this rule stands in for a declared one and, saved like this, no longer could. */
  breaksStandIn(next: JudgmentRuleRecord): boolean {
    return listReplacements(this.db).some(({ function_key, own_id, in_use }) => {
      const declared = in_use && own_id === next.id && getRuleByKey(this.db, function_key);
      return !!declared && !inOwnWords(declared, next);
    });
  }

  /** Uses the person's own rule wherever the declared one is used, or the declared one again. Nothing that uses it is changed. */
  chooseNamesake(functionKey: string, ownId: string, useOwn: boolean): ReplacementChange {
    return runImmediateTransaction(this.db, () => {
      const declared = getRuleByKey(this.db, functionKey), own = requireRule(this.db, ownId);
      if (!declared || declared.declared_by === null) throw functionsErrors.not_found("Declared rule not found", { key: "common.error.not-found" });
      if (useOwn && !inOwnWords(declared, own)) throw functionsErrors.invalid("This rule cannot stand in for the declared one", { key: "common.error.invalid" });
      if (!this.namesakes().some(row => row.function_key === functionKey && row.own_id === ownId)) {
        throw functionsErrors.conflict("The pair of rules changed", { key: "common.error.conflict" });
      }
      return setReplacement(this.db, { function_key: functionKey, own_id: ownId, in_use: useOwn });
    });
  }

  /** Puts back what one choice replaced; refused if another was made since. */
  restoreNamesake(change: ReplacementChange): void { restoreReplacement(this.db, change); }

  get(id: string, projectId?: string): JudgmentRuleRecord {
    return activeRule(this.options, requireRule(this.db, id), projectId);
  }

  describe(functionKey: string, projectId?: string): JudgmentRuleDescribe {
    const record = effectiveRule(this.db, this.options, functionKey, projectId);
    return { function_key: record.function_key, name: record.name, primitive: record.primitive,
      instructions: record.instructions, input: { content: "string" }, criteria: record.criteria };
  }

  create(input?: FreshRule): JudgmentRuleRecord { return createRule(this.db, input); }

  /** A rule from its full content under the key it names, such as one just deleted and saved again. */
  createFrom(input: RuleContent): JudgmentRuleRecord { return createRuleFrom(this.db, input); }

  /** The rule `createFrom` would write, checked but not written. */
  planCreateFrom(input: RuleContent): JudgmentRuleRecord { return planCreateRuleFrom(this.db, input); }

  createChoice(input?: Omit<FreshRule, "primitive">): JudgmentRuleRecord { return createRule(this.db, { ...input, primitive: "choice" }); }

  /** A rule someone wrote, which can be changed or deleted; a rule a plugin declared for its use is refused (`declared_fixed`). */
  requireOwn(id: string): JudgmentRuleRecord { return requireOwnRule(this.db, id); }

  /** The rule as a save of `patch` would leave it, without writing (`next` is `current` when nothing changes). */
  planUpdate(id: string, patch: JudgmentRuleDraftPatch): { current: JudgmentRuleRecord; next: JudgmentRuleRecord } { return planUpdateRule(this.db, id, patch); }

  /** Saves a change; `check` sees the stored and the saved rule inside the write and refuses by throwing. */
  update(id: string, patch: JudgmentRuleDraftPatch, check?: (current: JudgmentRuleRecord, next: JudgmentRuleRecord) => void): JudgmentRuleRecord { return updateRule(this.db, id, patch, check); }

  addSample(id: string, input: SampleInput, projectId?: string): JudgmentRuleRecord { return addRuleSample(this.db, id, input, row => activeRule(this.options, row, projectId)); }

  removeSample(id: string, sampleId: string, projectId?: string): JudgmentRuleRecord { return removeRuleSample(this.db, id, sampleId, row => activeRule(this.options, row, projectId)); }

  delete(id: string, created?: RuleAsCreated): JudgmentRuleRecord { return deleteRule(this.db, id, created); }

  async preview(id: string, input: string, context: {
    expected_updated_at?: string; signal?: AbortSignal; before_save?: () => Promise<void>; project_id?: string;
  } = {}): Promise<JudgmentRuleRecord> {
    const { signal, before_save: beforeSave, project_id: projectId, expected_updated_at } = context;
    const stored = requireRule(this.db, id);
    const current = activeRule(this.options, stored, projectId);
    if (expected_updated_at !== undefined && current.updated_at !== expected_updated_at) {
      throw functionsErrors.version_conflict("Rule changed before preview", { key: "common.error.conflict" });
    }
    const result = await evaluateRule(this.provider, current, input, signal, projectId);
    const preview: JudgmentRulePreviewRecord = {
      input: input.trim(), outcome: outcomeOf(result), primitive: result.primitive, choice: result.choice, holds: result.holds, probability: result.probability,
      score: result.score, legend: result.legend, probabilities: result.probabilities, confidence: result.confidence,
      model: result.model, config_hash: current.config_hash, at: new Date().toISOString(),
    };
    await beforeSave?.();
    signal?.throwIfAborted();
    result.assertCurrent?.();
    return activeRule(this.options, saveRulePreview(this.db, id, preview, stored.config_hash), projectId);
  }

  async invoke(functionKey: string, input: string, context: { config_hash?: string; project_id?: string; signal?: AbortSignal; record_history?: boolean; require_current?: boolean;
    before_evaluate?: (record: JudgmentRuleRecord) => void | Promise<void>; before_result?: (record: JudgmentRuleRecord) => void | Promise<void> } = {}): Promise<JudgmentRuleInvokeResult> {
    const current = effectiveRule(this.db, this.options, functionKey, context.project_id);
    if (context.config_hash !== undefined && context.config_hash !== current.config_hash) {
      throw functionsErrors.version_conflict("Bound rule version changed", { key: "common.error.conflict" });
    }
    await context.before_evaluate?.(current);
    if (context.require_current) this.assertAsAsked(current, context.project_id);
    const result = await evaluateRule(this.provider, current, input, context.signal, context.project_id);
    if (context.require_current) this.assertAsAsked(current, context.project_id);
    const outcome = outcomeOf(result);
    // A rule returns its authored symbols; only the consumer can decide
    // whether a referenced business action is currently authorized and prepared.
    const targets = functionOutputKeys(current).map(key => Object.hasOwn(current.option_map, key) ? current.option_map[key]! : key);
    const suggested = outcome === "ok" && current.use_id !== AGENT_MCP_DESTINATION_ID && (current.use_id || Object.keys(current.option_map).length)
      ? filterSuggestedOptionIds(targets, targets, mapJudgmentChoice(current, result)) : [];
    const outputKey = current.primitive === "choice" ? result.choice : current.primitive === "noul" && result.holds !== null ? result.holds ? "true" : "false" : null;
    const action = outcome === "ok" && outputKey && current.action_map && Object.hasOwn(current.action_map, outputKey) ? current.action_map[outputKey] : undefined;
    const recommended_actions = action ? [{ ...action }] : [];
    await context.before_result?.(current);
    context.signal?.throwIfAborted();
    result.assertCurrent?.();
    // Authority and recommendation checks can wait long enough for a save or a different binding.
    if (context.require_current) this.assertAsAsked(current, context.project_id);
    if (context.record_history !== false) recordJudgment(this.db, {
      function_key: current.function_key, function_config_hash: current.config_hash,
      subject: { kind: "mcp_invoke", id: current.function_key, ...(context.project_id ? { project_id: context.project_id } : {}) },
      use_id: null, outcome, suggested_behavior_ids: suggested, recommended_actions, error_code: null,
    });
    return {
      status: outcome, suggested_behavior_ids: suggested, recommended_actions, function_key: current.function_key,
      model: result.model, config_hash: current.config_hash, primitive: current.primitive,
      data: invokeData(result), probabilities: result.probabilities, confidence: result.confidence,
    };
  }

  /** Refuses the answer a rule gave for a use when the rule was edited, swapped or deleted meanwhile (C-09): nobody asked what it says now. */
  assertAsAsked(asked: JudgmentRuleRecord, projectId?: string): void {
    const stored = this.getByKey(asked.function_key, projectId);
    if (!stored) throw new ActionError("actions.judgment_deleted", "Rule deleted while it answered", { text_key: "common.judgment-mismatch.judgment_deleted" });
    const binding = (record: JudgmentRuleRecord) => [record.id, record.declared_by, record.config_hash, record.use_id, record.use_owner, record.subject_kinds, record.option_map, record.action_map];
    if (!isDeepStrictEqual(binding(this.asAsked(stored)), binding(asked))) throw new ActionError("actions.provider_changed", "Rule changed while it answered", { text_key: "common.error.conflict" });
  }

  recordUseJudgment(input: RecordJudgmentInput): JudgmentRecord {
    const stored = input.function_config_hash === undefined ? this.getByKey(input.function_key, input.subject.project_id) : null;
    return recordJudgment(this.db, { ...input, function_config_hash: input.function_config_hash ?? (stored ? this.asAsked(stored).config_hash : undefined) });
  }

  /** The slot of one of the platform's own uses; a plugin keeps its slots itself. */
  judgmentSlot(useId: string, projectId: string): StoredJudgmentSlot | null { return getJudgmentSlot(this.db, useId, projectId); }

  saveJudgmentSlot(useId: string, projectId: string, slot: Omit<StoredJudgmentSlot, "revision">): StoredJudgmentSlot { return setJudgmentSlot(this.db, useId, projectId, slot); }

  listJudgments(): JudgmentRecord[] { return listJudgments(this.db); }

  /** The judgments one recorder made for a use: a plugin installation, or the Host itself (`null`). */
  latestUseJudgments(projectId: string, useId: string, installId: string | null): JudgmentRecord[] { return latestUseJudgments(this.db, projectId, useId, installId); }

  latestJudgment(kind: JudgmentRecord["subject"]["kind"], id: string, projectId?: string, useId?: string | null): JudgmentRecord | null { return latestJudgment(this.db, kind, id, projectId, useId); }
}

function namesakesIn(db: DatabaseSync, declaredTitle?: FunctionsServiceOptions["declaredTitle"], distinguishTitle?: FunctionsServiceOptions["distinguishTitle"]): NamesakeRules[] {
  // A rule already in use remains selectable even when its name was cleared.
  const named = db.prepare(`SELECT id, function_key FROM judgment_rules WHERE name != ''
    OR function_key IN (SELECT own_key FROM judgment_rule_replacements WHERE in_use = 1)`).all() as Array<{ id: string; function_key: string }>;
  if (!named.some(row => declarerOf(row.id, row.function_key) === null)) return [];
  const rules = listRules(db);
  const own = rules.filter(rule => rule.declared_by === null);
  const decided = new Map(listReplacements(db).map(row => [row.function_key, row]));
  const pairs = rules.flatMap(declared => {
    if (declared.declared_by === null) return [];
    const title = declaredTitle?.(declared) ?? declared.name, choice = decided.get(declared.function_key);
    // One in use is shown until they switch back, whatever it is called by now or in the language of this page.
    const fits = own.filter(rule => (rule.name && (rule.name === title || rule.name === declared.name) || choice?.in_use && rule.id === choice.own_id) && inOwnWords(declared, rule));
    // The one they chose, else the one they saved last (`list` gives the newest first).
    const match = fits.find(rule => rule.id === choice?.own_id) ?? fits[0];
    if (!match) return [];
    return [{ declared, function_key: declared.function_key, name: title, own_id: match.id,
      choice: choice?.own_id !== match.id ? "undecided" as const : choice.in_use ? "own" as const : "declared" as const }];
  });
  return pairs.map(({ declared, ...pair }) => {
    if (distinguishTitle && pairs.some(other => other.name === pair.name && other.declared !== declared)) {
      pair.name = distinguishTitle(declared, pair.name);
    }
    return pair;
  });
}

/** Read-only namesake check for settings rendering: borrows the shared Home connection without creating an absent database. */
export function readJudgmentNamesakes(home: string, declaredTitle?: FunctionsServiceOptions["declaredTitle"], distinguishTitle?: FunctionsServiceOptions["distinguishTitle"]): NamesakeRules[] {
  if (!existsSync(homeSqlitePath(home, FUNCTIONS_HOME_TABLES.block))) return [];
  return withHomeDatabase(home, FUNCTIONS_HOME_TABLES, ({ reader }) => namesakesIn(reader, declaredTitle, distinguishTitle));
}

export function createFunctionsService(options: FunctionsServiceOptions): FunctionsService {
  return new FunctionsService(options);
}
