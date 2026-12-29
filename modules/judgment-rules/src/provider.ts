import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isScoreEndpoint, type JudgmentEvaluateResult, type JudgmentProvider, type JudgmentRuleRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { functionsErrors } from "./keys.js";

/** What a rule asks, in the three ways a rule can: one listed option, whether something holds, or a level on a scale. */
export interface ChoiceQuestion {
  readonly type: "choice"; readonly instructions: string; readonly options: Readonly<Record<string, string>>;
  /** What saying that none fits means here, for a model that can only pick. */
  readonly unsure?: string;
  /** An answer that leaves this one out still counts for the others. */
  readonly optional?: true;
}
export type JudgmentQuestion = ChoiceQuestion
  | { readonly type: "holds"; readonly instructions: string; readonly yes?: string; readonly no?: string }
  | { readonly type: "level"; readonly instructions: string; readonly levels: readonly string[] };

/** One answer. The probabilities are there only from a model that computes them. */
export interface JudgmentAnswer {
  readonly choice?: string | null;
  readonly holds?: boolean;
  /** A position on the scale, including fractional scores from a weighted distribution. */
  readonly level?: number;
  readonly probability?: number;
  readonly probabilities?: Readonly<Record<string, number>>;
  readonly confidence?: number;
}

/** The Host's one way to ask a model for judgments; which model it is, is the person's choice and the Host's to know. */
export type JudgmentAsk = (input: {
  readonly questions: Readonly<Record<string, JudgmentQuestion>>;
  /** What is judged, as it is. */
  readonly state: string;
  /** The same, already fenced by the Host, for a service that takes one body and fences nothing itself. */
  readonly fenced?: string;
  readonly signal?: AbortSignal;
  recordUse?(): void;
  assertCurrent?(): void;
}) => Promise<{
  readonly answers: Readonly<Record<string, JudgmentAnswer>>;
  readonly model: string;
  /** Recheck the original connection after the caller's last asynchronous permission check. */
  assertCurrent?(): void;
}>;

interface DeclaredQuestion {
  /** The material the Host prepared for this declared question. Authored questions are judged on theirs as it is. */
  readonly state: string;
  readonly system: string;
  recordUse(): void;
  assertCurrent?(): void;
}

/** Only rules created from a declared use carry an owner. Authored rules and copies use the person's exact text. */
export function createJudgmentProvider(ports: {
  ask: JudgmentAsk;
  available(): boolean;
  resolve?(record: JudgmentRuleRecord, state: string, projectId?: string): DeclaredQuestion | undefined;
}): JudgmentProvider {
  return {
    available: ports.available,
    async evaluate(record, state, signal, projectId) {
      signal?.throwIfAborted();
      const declared = record.declared_by ? ports.resolve?.(record, state, projectId) : undefined;
      if (record.declared_by && declared?.system !== record.instructions) throw functionsErrors.provider_failed("Declared rule instructions not found", { key: "common.error.upstream" });
      const question = questionOf(record, declared?.system);
      let answered: Awaited<ReturnType<JudgmentAsk>>;
      try {
        answered = await ports.ask({ questions: { [record.function_key]: question }, state, ...(signal ? { signal } : {}),
          ...(declared ? { fenced: declared.state, recordUse: declared.recordUse, ...(declared.assertCurrent ? { assertCurrent: declared.assertCurrent } : {}) } : {}) });
      } catch (error) {
        signal?.throwIfAborted();
        // The model path already says what went wrong and what the person can do about it.
        if (error instanceof ActionError) throw error;
        throw functionsErrors.provider_failed("Judgment request failed", { key: "common.error.upstream" });
      }
      signal?.throwIfAborted();
      // The declaration withdrawn or changed while the model answered: the answer is to a question nobody asks any more.
      declared?.assertCurrent?.();
      const result = readAnswer(answered.answers[record.function_key], record, answered.model);
      const check = declared?.assertCurrent;
      if (!check && !answered.assertCurrent) return result;
      return { ...result, assertCurrent() {
        try { check?.(); }
        catch { throw functionsErrors.provider_failed("Rule instructions changed during evaluation", { key: "common.error.upstream" }); }
        answered.assertCurrent?.();
      } };
    },
  };
}

/** The answer as a rule keeps it; one that does not answer the rule is refused, so no trial or judgment is saved from it. */
export function readAnswer(answer: JudgmentAnswer | undefined, record: JudgmentRuleRecord, model: string): JudgmentEvaluateResult {
  const refused = (what: string) => functionsErrors.provider_failed(`Judgment gave ${what}`, { key: "common.error.upstream" });
  const blank = { choice: null, holds: null, probability: null, score: null, legend: null, probabilities: answer?.probabilities ?? {}, confidence: answer?.confidence ?? null, model };
  if (record.primitive === "noul") {
    if (typeof answer?.holds !== "boolean") throw refused("no yes or no");
    return { ...blank, primitive: "noul", holds: answer.holds, probability: answer.probability ?? null };
  }
  if (record.primitive === "score") {
    const level = answer?.level;
    if (level === undefined || !Number.isFinite(level) || level < 0 || level > record.criteria.length - 1) throw refused("no level");
    return { ...blank, primitive: "score", score: level, legend: record.criteria };
  }
  const choice = answer?.choice;
  if (choice === undefined) throw refused("no choice");
  if (choice !== null && !record.criteria.some(item => item.key === choice)) throw refused("an undeclared option");
  return { ...blank, primitive: "choice", choice };
}

function questionOf(record: JudgmentRuleRecord, system?: string): JudgmentQuestion {
  const instructions = system ?? record.instructions;
  if (record.primitive === "noul") {
    const { true_description: yes, false_description: no } = record.criteria;
    return { type: "holds", instructions, ...(yes ? { yes } : {}), ...(no ? { no } : {}) };
  }
  if (record.primitive === "score") return { type: "level", instructions, levels: record.criteria.map(level => isScoreEndpoint(level) ? level.endpoint : level) };
  return { type: "choice", instructions, options: Object.fromEntries(record.criteria.map(item => [item.key, item.description])) };
}
