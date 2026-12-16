import type { FreshRule, JudgmentRuleDraftPatch, RuleContent, SampleInput } from "./action-schema.js";
import {
  AGENT_MCP_DESTINATION_ID,
  NOUL_POSITIVE_THRESHOLD,
  filterSuggestedOptionIds,
  functionOutputKeys,
  mapJudgmentChoice,
  type JudgmentRuleDescribe,
  type JudgmentRuleInvokeResult,
  type JudgmentRuleRecord,
  type JudgmentRuleSceneMap,
  type JudgmentRuleSummary,
  type JudgmentRuleOutcome,
  type JudgmentRulePreviewRecord,
  type JudgmentRecord,
  type TypeSafeEvaluateResult,
  type TypeSafeProvider,
} from "@molis-ai/molis-work-contracts/modules/functions";
import { functionsErrors } from "./errors.js";
import type { DeclaredRuleSubject, DeclaredSceneRule } from "./declared-rules.js";
import type { RecordJudgmentInput } from "./judgments.js";
import { assertReadyToEvaluate, isReadyToEvaluate } from "./record-rules.js";
import { FunctionsStore, openFunctionsStore } from "./store.js";

export type { TypeSafeProvider, TypeSafeEvaluateResult };

export interface FunctionsServiceOptions {
  /** The Home whose Functions library the service opens, and closes with `close()`. */
  readonly home: string;
  /** The Host resolves this Home's selected TypeSafe credential at execution time. */
  readonly credential: () => string | null;
  readonly provider?: TypeSafeProvider;
  /** The same effective definition the host offers in this project's action directory. */
  readonly projectRules?: (projectId: string) => (record: JudgmentRuleRecord) => JudgmentRuleRecord | null;
}

const missingProvider: TypeSafeProvider = {
  async evaluate() {
    throw functionsErrors.provider_not_configured("TypeSafe credential is not configured", { key: "common.error.conflict" });
  },
};

export class FunctionsService {
  private readonly store: FunctionsStore;
  private readonly credential: () => string | null;
  private readonly provider: TypeSafeProvider;

  constructor(private readonly options: FunctionsServiceOptions) {
    this.store = openFunctionsStore(options.home);
    this.credential = options.credential;
    this.provider = options.provider ?? missingProvider;
  }

  /** Releases the library. The service is not usable afterwards. */
  close(): void {
    this.store.close();
  }

  /**
   * Writes the rules scenes declare for themselves, each once (the first declaration of a function key wins). `sceneMap` gives a rule's
   * option targets that only the composition root can resolve, asked for a rule only when it is first written.
   */
  seedDeclaredRules(rules: readonly DeclaredSceneRule[], sceneMap?: (rule: DeclaredRuleSubject) => JudgmentRuleSceneMap): void {
    this.store.seedDeclared(rules, sceneMap);
  }

  /** A library row owns the samples and mappings. A trial belongs only to the wording and choices that ran. */
  private view(projectId?: string) {
    const project = projectId && this.options.projectRules?.(projectId);
    return (stored: JudgmentRuleRecord) => {
      const row = project && stored.declared_by ? project(stored) : stored;
      return row?.last_preview && row.last_preview.config_hash !== row.config_hash ? { ...row, last_preview: null } : row;
    };
  }

  list(projectId?: string): JudgmentRuleRecord[] {
    const view = this.view(projectId);
    return this.store.list().map(view).filter(row => row !== null);
  }

  /** The record under a function key in this caller's partition. */
  getByKey(functionKey: string, projectId?: string): JudgmentRuleRecord | null {
    const record = this.store.getByKey(functionKey);
    return record && this.view(projectId)(record);
  }

  /** The rules in effect: every saved rule that says what it decides (`isReadyToEvaluate`). */
  summaries(projectId?: string): JudgmentRuleSummary[] {
    return this.list(projectId).filter(isReadyToEvaluate).map((record) => ({ function_key: record.function_key, name: record.name, primitive: record.primitive, model: record.model }));
  }

  private active(record: JudgmentRuleRecord, projectId?: string): JudgmentRuleRecord {
    const rule = this.view(projectId)(record);
    if (!rule) throw functionsErrors.provider_failed("Project scene instructions unavailable", { key: "common.error.upstream" });
    return rule;
  }

  get(id: string, projectId?: string): JudgmentRuleRecord {
    return this.active(this.store.require(id), projectId);
  }

  private effectiveRule(functionKey: string, projectId?: string): JudgmentRuleRecord {
    const stored = this.store.getByKey(functionKey);
    if (!stored) throw functionsErrors.not_found("Function not found", { key: "common.error.not-found" });
    const record = this.active(stored, projectId);
    if (!isReadyToEvaluate(record)) throw functionsErrors.not_found("Function is not ready for evaluation", { key: "common.error.not-found" });
    return record;
  }

  describe(functionKey: string, projectId?: string): JudgmentRuleDescribe {
    const record = this.effectiveRule(functionKey, projectId);
    return {
      function_key: record.function_key,
      name: record.name,
      primitive: record.primitive,
      model: record.model,
      instructions: record.instructions,
      input: { content: "string" },
      criteria: record.criteria,
    };
  }

  create(input?: FreshRule): JudgmentRuleRecord {
    return this.store.create(input);
  }

  /** A rule from its full content under the key it names, such as one just deleted and saved again. */
  createFrom(input: RuleContent): JudgmentRuleRecord {
    return this.store.createFrom(input);
  }

  /** The rule `createFrom` would write, checked but not written. */
  planCreateFrom(input: RuleContent): JudgmentRuleRecord {
    return this.store.planCreateFrom(input);
  }

  createChoice(input?: Omit<FreshRule, "primitive">): JudgmentRuleRecord {
    return this.store.createChoice(input);
  }

  /** A rule someone wrote, which can be changed or deleted; a rule a plugin declared for its scene is refused (`declared_fixed`). */
  requireOwn(id: string): JudgmentRuleRecord {
    return this.store.requireOwn(id);
  }

  /** The rule as a save of `patch` would leave it, without writing (`next` is `current` when nothing changes). */
  planUpdate(id: string, patch: JudgmentRuleDraftPatch): { current: JudgmentRuleRecord; next: JudgmentRuleRecord } {
    return this.store.planUpdate(id, patch);
  }

  /** Saves a change; `check` sees the stored and the saved rule inside the write and refuses by throwing. */
  update(id: string, patch: JudgmentRuleDraftPatch, check?: (current: JudgmentRuleRecord, next: JudgmentRuleRecord) => void): JudgmentRuleRecord {
    return this.store.update(id, patch, check);
  }

  addSample(id: string, input: SampleInput, projectId?: string): JudgmentRuleRecord {
    return this.store.addSample(id, input, row => this.active(row, projectId));
  }

  removeSample(id: string, sampleId: string, projectId?: string): JudgmentRuleRecord {
    return this.store.removeSample(id, sampleId, row => this.active(row, projectId));
  }

  delete(id: string): JudgmentRuleRecord {
    return this.store.delete(id);
  }

  async preview(id: string, input: string, signal?: AbortSignal, beforeSave?: () => Promise<void>, projectId?: string): Promise<JudgmentRuleRecord> {
    const stored = this.store.require(id);
    const current = this.active(stored, projectId);
    const result = await this.evaluate(current, input, signal, projectId);
    const preview: JudgmentRulePreviewRecord = {
      input: input.trim(),
      outcome: outcomeOf(result),
      primitive: result.primitive,
      choice: result.choice,
      noul: result.noul,
      score: result.score,
      legend: result.legend,
      probabilities: result.probabilities,
      confidence: result.confidence,
      model: result.model || current.model,
      config_hash: current.config_hash,
      at: new Date().toISOString(),
    };
    await beforeSave?.();
    signal?.throwIfAborted();
    result.assertCurrent?.();
    return this.active(this.store.savePreview(id, preview, stored.config_hash), projectId);
  }

  async invoke(functionKey: string, input: string, context: { config_hash?: string; project_id?: string; signal?: AbortSignal; record_history?: boolean;
    before_evaluate?: (record: JudgmentRuleRecord) => void | Promise<void>; before_result?: (record: JudgmentRuleRecord) => void | Promise<void> } = {}): Promise<JudgmentRuleInvokeResult> {
    const current = this.effectiveRule(functionKey, context.project_id);
    if (context.config_hash !== undefined && context.config_hash !== current.config_hash) {
      throw functionsErrors.version_conflict("Bound rule version changed", { key: "common.error.conflict" });
    }
    await context.before_evaluate?.(current);
    const result = await this.evaluate(current, input, context.signal, context.project_id);
    const outcome = outcomeOf(result);
    // A rule returns its authored symbols; only the consumer can decide
    // whether a referenced business action is currently authorized and prepared.
    const targets = functionOutputKeys(current).map(key => current.scene_map[key] ?? key);
    const suggested = outcome === "ok" && current.scene_id !== AGENT_MCP_DESTINATION_ID && (current.scene_id || Object.keys(current.scene_map).length)
      ? filterSuggestedOptionIds(targets, targets, mapJudgmentChoice(current, result)) : [];
    const outputKey = current.primitive === "choice" ? result.choice : current.primitive === "noul" && result.noul !== null ? result.noul >= NOUL_POSITIVE_THRESHOLD ? "true" : "false" : null;
    const action = outcome === "ok" && outputKey ? current.action_map?.[outputKey] : undefined;
    await context.before_result?.(current);
    context.signal?.throwIfAborted();
    result.assertCurrent?.();
    if (context.record_history !== false) this.store.recordJudgment({
      function_key: current.function_key, function_config_hash: current.config_hash,
      subject: { kind: "mcp_invoke", id: current.function_key, ...(context.project_id ? { project_id: context.project_id } : {}) },
      scene_id: null,
      outcome,
      suggested_behavior_ids: suggested,
      recommended_actions: action ? [{ ...action }] : [],
      error_code: null,
    });
    return {
      status: outcome,
      suggested_behavior_ids: suggested,
      recommended_actions: action ? [{ ...action }] : [],
      function_key: current.function_key,
      model: result.model || current.model,
      config_hash: current.config_hash,
      primitive: current.primitive,
      data: invokeData(result),
      probabilities: result.probabilities,
      confidence: result.confidence,
    };
  }

  recordSceneJudgment(input: RecordJudgmentInput): JudgmentRecord {
    const hash = input.function_config_hash ?? this.getByKey(input.function_key, input.subject.project_id)?.config_hash;
    return this.store.recordJudgment({ ...input, function_config_hash: hash });
  }

  actionSceneBinding(sceneId: string, projectId: string) {
    return this.store.getActionSceneBinding(sceneId, projectId);
  }

  saveActionSceneBinding(projectId: string, binding: import("@molis-ai/molis-work-contracts/platform/actions").ActionSceneBinding) {
    return this.store.setActionSceneBinding(projectId, binding);
  }

  listJudgments(): JudgmentRecord[] {
    return this.store.listJudgments();
  }

  /** The judgments one recorder made for a scene: a plugin installation, or the Host itself (`null`). */
  latestSceneJudgments(projectId: string, sceneId: string, installId: string | null): JudgmentRecord[] {
    return this.store.latestSceneJudgments(projectId, sceneId, installId);
  }

  latestJudgment(kind: JudgmentRecord["subject"]["kind"], id: string, projectId?: string, sceneId?: string | null): JudgmentRecord | null {
    return this.store.latestJudgment(kind, id, projectId, sceneId);
  }

  private async evaluate(record: JudgmentRuleRecord, input: string, signal?: AbortSignal, projectId?: string) {
    signal?.throwIfAborted();
    const state = input.trim();
    if (!state) throw functionsErrors.invalid("Trial input is empty", { key: "common.error.invalid" });
    assertReadyToEvaluate(record);
    const key = this.credential()?.trim();
    if (!key) throw functionsErrors.provider_not_configured("TypeSafe credential is not configured", { key: "common.error.conflict" });
    const result = await this.provider.evaluate(key, record, state, signal, projectId);
    signal?.throwIfAborted();
    return result;
  }
}

export function createFunctionsService(options: FunctionsServiceOptions): FunctionsService {
  return new FunctionsService(options);
}

function outcomeOf(result: TypeSafeEvaluateResult): JudgmentRuleOutcome {
  if (result.primitive === "choice" && !result.choice) return "needs_review";
  return "ok";
}

function invokeData(result: TypeSafeEvaluateResult): JudgmentRuleInvokeResult["data"] {
  if (result.primitive === "noul") return { noul: result.noul ?? 0 };
  if (result.primitive === "score") return { score: result.score ?? 0, legend: result.legend ?? [] };
  return { choice: result.choice };
}
