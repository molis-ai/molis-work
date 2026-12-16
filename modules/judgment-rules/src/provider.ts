import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type {
  ChoiceCriterion,
  JudgmentRuleRecord,
  JudgmentRuleDefinition,
  NoulCriteria,
  TypeSafeEvaluateResult,
  TypeSafeProvider,
} from "@molis-ai/molis-work-contracts/modules/functions";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { functionsErrors } from "./errors.js";

export const TYPESAFE_SYSTEMONE_URL = "https://api.typesafe.ai/v1/systemone";

interface DeclaredQuestion {
  /** State prepared by the Host for this declared question. Authored questions keep their native state. */
  readonly state: string;
  readonly system: string;
  recordUse(): void;
  assertCurrent?(): void;
}

/** The Host executes the native structured protocol through Prologue. */
export type TypeSafeExecution = (input: {
  model: string; state: string; questions: Record<string, unknown>; api_key: string; signal?: AbortSignal;
}, authority?: Pick<DeclaredQuestion, "recordUse" | "assertCurrent">) => Promise<unknown>;

/** Only rules created from a scene carry an owner. Authored rules and copies use the person's exact text. */
export function createTypeSafeProvider(execute: TypeSafeExecution,
  resolve?: (record: JudgmentRuleRecord, state: string, projectId?: string) => DeclaredQuestion | undefined): TypeSafeProvider {
  return {
    async evaluate(apiKey, record, state, signal, projectId) {
      signal?.throwIfAborted();
      let body: unknown, declared: DeclaredQuestion | undefined;
      try {
        declared = record.declared_by ? resolve?.(record, state, projectId) : undefined;
        if (record.declared_by && (!declared || declared.system !== record.instructions)) throw functionsErrors.provider_failed("Declared scene instructions not found", { key: "common.error.upstream" });
        const question = questionBody(record, declared);
        body = await execute({ model: record.model, state: declared?.state ?? state,
          questions: { [record.function_key]: question }, api_key: apiKey, signal }, declared);
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof ActionError && error.code.startsWith("functions.")) throw error;
        if (isAbortError(error)) throw functionsErrors.provider_timeout("TypeSafe request timed out", { key: "common.error.timeout" });
        const status = typeof error === "object" && error !== null && "status" in error ? error.status : undefined;
        if (status === 401 || status === 403) throw functionsErrors.provider_unauthorized("TypeSafe rejected the credential", { key: "common.error.upstream" });
        throw functionsErrors.provider_failed("TypeSafe request failed", { key: "common.error.upstream" });
      }
      signal?.throwIfAborted();
      const answer = readAnswer(body, record);
      if (!declared?.assertCurrent) return answer;
      const check = declared.assertCurrent;
      return { ...answer, assertCurrent() {
        try { check(); }
        catch { throw functionsErrors.provider_failed("Scene instructions changed during evaluation", { key: "common.error.upstream" }); }
      } };
    },
  };
}

export function readAnswer(
  body: unknown,
  record: JudgmentRuleDefinition & { function_key: string },
): TypeSafeEvaluateResult {
  const payload = isRecord(body) ? body : {};
  const answers = isRecord(payload.answers) ? payload.answers[record.function_key] : undefined;
  const answer = isRecord(answers) ? answers : {};
  const model = typeof payload.model === "string" ? payload.model : "";
  const probabilities = isRecord(answer.probabilities)
    ? Object.fromEntries(Object.entries(answer.probabilities).filter((entry): entry is [string, number] => typeof entry[1] === "number"))
    : {};
  if (record.primitive === "noul") {
    if (typeof answer.noul !== "number" || !Number.isFinite(answer.noul) || answer.noul < 0 || answer.noul > 1) {
      throw functionsErrors.provider_failed("TypeSafe returned no probability", { key: "common.error.upstream" });
    }
    return {
      primitive: "noul",
      choice: null,
      noul: answer.noul,
      score: null,
      legend: null,
      probabilities: {},
      confidence: null,
      model,
    };
  }
  if (record.primitive === "score") {
    if (typeof answer.score !== "number" || !Number.isInteger(answer.score) || answer.score < 0 || answer.score >= record.criteria.length) {
      throw functionsErrors.provider_failed("TypeSafe returned no score", { key: "common.error.upstream" });
    }
    return {
      primitive: "score",
      choice: null,
      noul: null,
      score: answer.score,
      legend: record.criteria,
      probabilities,
      confidence: typeof answer.confidence === "number" ? answer.confidence : null,
      model,
    };
  }
  const choice = typeof answer.choice === "string" && answer.choice ? answer.choice : null;
  if (choice !== null && !(record.criteria as readonly ChoiceCriterion[]).some(item => item.key === choice)) {
    throw functionsErrors.provider_failed("TypeSafe returned an undeclared option", { key: "common.error.upstream" });
  }
  return {
    primitive: "choice",
    choice,
    noul: null,
    score: null,
    legend: null,
    probabilities,
    confidence: typeof answer.confidence === "number" ? answer.confidence : null,
    model,
  };
}

function questionBody(record: JudgmentRuleRecord, declared?: DeclaredQuestion): Record<string, unknown> {
  if (record.primitive === "noul") {
    const criteria = record.criteria as NoulCriteria;
    const mapped: Record<string, string> = {};
    if (criteria.true_description) mapped.true = criteria.true_description;
    if (criteria.false_description) mapped.false = criteria.false_description;
    return {
      type: "noul",
      instructions: record.instructions,
      ...(Object.keys(mapped).length > 0 ? { criteria: mapped } : {}),
    };
  }
  if (record.primitive === "score") {
    return {
      type: "score",
      instructions: record.instructions,
      criteria: record.criteria.map(level => typeof level === "string" ? level : level.endpoint),
    };
  }
  return {
    type: "choice",
    instructions: declared?.system ?? record.instructions,
    criteria: Object.fromEntries(record.criteria.map(item => [item.key, item.description])),
  };
}

function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && (error as { name: string }).name === "TimeoutError"
    || (error instanceof Error && error.name === "AbortError");
}
