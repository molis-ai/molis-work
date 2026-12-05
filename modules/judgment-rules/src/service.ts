import {
  AGENT_MCP_DESTINATION_ID,
  NOUL_POSITIVE_THRESHOLD,
  filterSuggestedOptionIds,
  functionOutputKeys,
  mapJudgmentChoice,
  type JudgmentRuleDescribe,
  type JudgmentRuleDraftPatch,
  type JudgmentRuleInvokeResult,
  type JudgmentRuleRecord,
  type JudgmentRuleSceneMap,
  type JudgmentRuleSummary,
  type JudgmentRuleOutcome,
  type JudgmentRulePreviewRecord,
  type JudgmentRulePrimitive,
  type JudgmentRuleSettingsStatus,
  type JudgmentRecord,
  type TypeSafeEvaluateResult,
  type TypeSafeProvider,
} from "@molis-ai/molis-work-contracts/modules/functions";
import { functionsErrors } from "./errors.js";
import type { DeclaredRuleSubject, DeclaredSceneRule } from "./declared-rules.js";
import type { RecordJudgmentInput } from "./judgments.js";
import { assertReadyToEvaluate, isReadyToEvaluate } from "./record-rules.js";
import { FunctionsStore, openFunctionsStore, type RuleContent } from "./store.js";

export type { TypeSafeProvider, TypeSafeEvaluateResult };

export interface FunctionsServiceOptions {
  /** The Home whose Functions library the service opens, and closes with `close()`. */
  readonly home: string;
  /** The TypeSafe key of the connection the Home chose for Functions; null when there is none. */
  readonly credential: () => string | null;
  readonly env?: NodeJS.Dict<string>;
  readonly provider?: TypeSafeProvider;
}

const missingProvider: TypeSafeProvider = {
  async evaluate() {
    throw functionsErrors.provider_not_configured("还没有配置 TypeSafe API Key");
  },
};

export class FunctionsService {
  private readonly store: FunctionsStore;
  private readonly credential: () => string | null;
  private readonly env: NodeJS.Dict<string>;
  private readonly provider: TypeSafeProvider;

  constructor(options: FunctionsServiceOptions) {
    this.store = openFunctionsStore(options.home);
    this.credential = options.credential;
    this.env = options.env ?? {};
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

  list(): JudgmentRuleRecord[] {
    return this.store.list();
  }

  /** The record under a function key; null when there is none. */
  getByKey(functionKey: string): JudgmentRuleRecord | null {
    return this.store.getByKey(functionKey);
  }

  /** The rules in effect: every saved rule that says what it decides (`isReadyToEvaluate`). */
  summaries(): JudgmentRuleSummary[] {
    return this.list().filter(isReadyToEvaluate).map((record) => ({ function_key: record.function_key, name: record.name, primitive: record.primitive, model: record.model }));
  }

  get(id: string): JudgmentRuleRecord {
    return this.store.require(id);
  }

  describe(functionKey: string): JudgmentRuleDescribe {
    const record = this.store.requireByKey(functionKey);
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

  create(input?: { primitive?: JudgmentRulePrimitive; name?: string; function_key?: string }): JudgmentRuleRecord {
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

  createChoice(input?: { name?: string; function_key?: string }): JudgmentRuleRecord {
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

  addSample(id: string, input: { label?: string; input: string }): JudgmentRuleRecord {
    return this.store.addSample(id, input);
  }

  removeSample(id: string, sampleId: string): JudgmentRuleRecord {
    return this.store.removeSample(id, sampleId);
  }

  delete(id: string): JudgmentRuleRecord {
    return this.store.delete(id);
  }

  settingsStatus(): JudgmentRuleSettingsStatus {
    if (envKey(this.env)) return { has_credential: true, source: "env" };
    if (this.credential()?.trim()) return { has_credential: true, source: "ui" };
    return { has_credential: false, source: "none" };
  }

  async preview(id: string, input: string, signal?: AbortSignal, beforeSave?: () => Promise<void>): Promise<JudgmentRuleRecord> {
    const current = this.store.require(id);
    const result = await this.evaluate(current, input, signal);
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
    return this.store.savePreview(id, preview);
  }

  async invoke(functionKey: string, input: string, context: { config_hash?: string; project_id?: string; signal?: AbortSignal; record_history?: boolean;
    before_evaluate?: (record: JudgmentRuleRecord) => void | Promise<void>; before_result?: (record: JudgmentRuleRecord) => void | Promise<void> } = {}): Promise<JudgmentRuleInvokeResult> {
    const current = this.store.requireByKey(functionKey);
    if (context.config_hash !== undefined && context.config_hash !== current.config_hash) {
      throw functionsErrors.version_conflict("判断规则版本已变化，请重新确认绑定");
    }
    await context.before_evaluate?.(current);
    const result = await this.evaluate(current, input, context.signal);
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
    if (context.record_history !== false) this.store.recordJudgment({
      function_key: current.function_key,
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
    return this.store.recordJudgment(input);
  }

  actionSceneBinding(sceneId: string, projectId: string) {
    return this.store.getActionSceneBinding(sceneId, projectId);
  }

  saveActionSceneBinding(projectId: string, binding: import("@molis-ai/molis-work-contracts/platform/actions").ActionSceneBinding, expectedRevision?: string | null) {
    return this.store.setActionSceneBinding(projectId, binding, expectedRevision);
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

  private async evaluate(record: JudgmentRuleRecord, input: string, signal?: AbortSignal): Promise<TypeSafeEvaluateResult> {
    signal?.throwIfAborted();
    const state = input.trim();
    if (!state || state.length > 8000) {
      throw functionsErrors.invalid("试跑输入须为 1 到 8000 个字");
    }
    assertReadyToEvaluate(record);
    const result = await this.provider.evaluate(this.resolveApiKey(), record, state, signal);
    signal?.throwIfAborted();
    return result;
  }

  private resolveApiKey(): string {
    const fromEnv = envKey(this.env);
    if (fromEnv) return fromEnv;
    const stored = this.credential()?.trim() ?? "";
    if (stored) return stored;
    throw functionsErrors.provider_not_configured("还没有配置 TypeSafe API Key");
  }
}

export function createFunctionsService(options: FunctionsServiceOptions): FunctionsService {
  return new FunctionsService(options);
}

function envKey(env: NodeJS.Dict<string>): string {
  return env.TYPESAFE_API_KEY?.trim() ?? "";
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
