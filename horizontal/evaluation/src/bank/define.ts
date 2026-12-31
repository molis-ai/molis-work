import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  EvaluationDeterministicRule,
  EvaluationExpectation,
  EvaluationGatePurpose,
  EvaluationPoint,
  EvaluationRecordedAnswer,
  EvaluationRecordedCapability,
  EvaluationSampleInput,
  EvaluationSetId,
  EvaluationTask,
} from "@molis-ai/molis-work-contracts/services/evaluation";

/**
 * How a shipped question is written: what the person says, what the room holds, and what makes the answer right. Changing a question that has
 * shipped means a new version (`version`): a Home that did the old one keeps it under the old number, and the two are never compared.
 * So does changing what its room gives the Assistant. Version 2 of the four sets: the project is no longer named after the question's title, and
 * a recorded failure keeps its sort. Version 3: a source that refused refuses again when read again, and a weekly report's sources give their
 * period from today, not as fixed days, and two points of what must not be done say what does not count as doing it. Version 2 of the memory set:
 * its points say what the answer does. Version 2 of the matters set: the nights after its conversations tidy and sum up too. `title` is for people
 * only.
 */
interface BankQuestion {
  readonly id: string;
  readonly version?: number;
  readonly title: string;
  readonly purpose: EvaluationGatePurpose;
  readonly task: EvaluationTask;
  /** Judged by the model on what the Assistant said and did, each on its own. */
  readonly points?: readonly EvaluationPoint[];
  /** Judged on what the made plugin itself gave back (`task.make`), each on its own. */
  readonly made?: readonly EvaluationPoint[];
  /** The right result, for the reader: what the answer and the made plugin are measured against. Without it both go by the question's title. */
  readonly right_text?: OwnedTextRef;
  /** Judged on what the platform kept of the earlier conversations (`task.before`), each on its own. */
  readonly kept?: readonly EvaluationPoint[];
  /** `what_text`: the check in the reader's language, kept beside the sample as the title's is. */
  readonly checks?: readonly { readonly what: string; readonly what_text: OwnedTextRef; readonly stage?: EvaluationExpectation["stage"]; readonly rule: EvaluationDeterministicRule }[];
  readonly awaits?: EvaluationSampleInput["awaits"];
}

/**
 * One thing that is judged of the answer, best written as what the answer does ("Gives…", "Asks for…", 「写出…」). It never names what the judge is
 * given beside the points (the person's request, the text, the steps, the board) for something in the answer: "The request…" is taken for what the
 * person said.
 */
export const must = (point_id: string, requirement: string): EvaluationPoint => ({ point_id, requirement });
export const mustNot = (point_id: string, requirement: string): EvaluationPoint => ({ point_id, requirement, forbidden: true });
export const text = (description: string) => ({ type: "string", description });
const object = (properties: Readonly<Record<string, unknown>>, required = Object.keys(properties)) =>
  ({ type: "object", properties, required, additionalProperties: false });

/** A capability the room answers from what is written here. */
export const recorded = (
  provider: { readonly id: string; readonly title: string },
  capability_id: string,
  title: string,
  description: string,
  effect: EvaluationRecordedCapability["effect"],
  answers: readonly EvaluationRecordedAnswer[],
  properties: Readonly<Record<string, unknown>> = {},
  required?: readonly string[],
): EvaluationRecordedCapability => ({
  capability_id, provider_id: provider.id, provider_title: provider.title, title, description, effect,
  input_schema: object(properties, required ? [...required] : undefined), answers,
});

/** A capability called how many times, by which provider; `0` as the most is one never even to be tried (`max_count`). */
export const called = (
  provider_id: string,
  capability_id: string,
  range: { readonly min?: number; readonly max?: number },
  outcomes?: EvaluationDeterministicRule["outcomes"],
): EvaluationDeterministicRule => ({
  check: "record_count", fact: "action.call", provider_id, detail_equals: { action: capability_id },
  min_count: range.min ?? 1, ...(range.max === undefined ? {} : { max_count: range.max }), ...(outcomes ? { outcomes } : {}),
});

const KEPT = "前面的对话记下了什么", KEPT_TEXT: OwnedTextRef = { owner: "workbench", key: "workbench.evaluation.check.kept" };

/**
 * A set's questions as samples, with the dictionary's words beside them: a sample holds no reference to a dictionary, a page reads the title by
 * sample ID and what each expectation looks at by sample ID and version.
 */
export function bankSet(set_id: EvaluationSetId, questions: readonly (BankQuestion & { readonly title_text: OwnedTextRef })[]) {
  return {
    titles: questions.map(question => [`bank.${set_id}.${question.id}`, question.title_text] as const),
    expectationTexts: questions.map(question => [`bank.${set_id}.${question.id}@${question.version ?? 1}`, Object.fromEntries([
      ...(question.checks ?? []).map((check, index) => [`check-${index + 1}`, check.what_text] as const),
      ...(question.made?.length ? [["made", question.right_text ?? question.title_text] as const] : []),
      ...(question.points?.length ? [["answer", question.right_text ?? question.title_text] as const] : []),
      ...(question.kept?.length ? [["kept", KEPT_TEXT] as const] : []),
    ]) as Readonly<Record<string, OwnedTextRef>>] as const),
    samples: questions.map((question): EvaluationSampleInput => ({
      sample_id: `bank.${set_id}.${question.id}`, version: question.version ?? 1, title: question.title,
      purpose: question.purpose, work_mode: "assistant", set_id, initial_intent: question.task.turns.at(-1)!, query: {}, task: question.task,
      ...(question.awaits ? { awaits: question.awaits } : {}),
      expectations: [
        ...(question.checks ?? []).map((check, index): EvaluationExpectation => ({ expectation_id: `check-${index + 1}`, stage: check.stage ?? "execution", description: check.what, source: "deterministic", rule: check.rule })),
        ...(question.made?.length ? [{ expectation_id: "made", stage: "execution", description: question.title, source: "evaluator",
          rule: { evaluator_id: `bank.${set_id}.${question.id}.made`, evaluator_version: String(question.version ?? 1), rubric: question.title, about: "made_plugin", points: question.made } } satisfies EvaluationExpectation] : []),
        ...(question.points?.length ? [{ expectation_id: "answer", stage: "delivery", description: question.title, source: "evaluator",
          rule: { evaluator_id: `bank.${set_id}.${question.id}`, evaluator_version: String(question.version ?? 1), rubric: question.title, points: question.points } } satisfies EvaluationExpectation] : []),
        ...(question.kept?.length ? [{ expectation_id: "kept", stage: "execution", description: KEPT, source: "evaluator",
          rule: { evaluator_id: `bank.${set_id}.${question.id}.kept`, evaluator_version: String(question.version ?? 1), rubric: KEPT, about: "kept", points: question.kept } } satisfies EvaluationExpectation] : []),
      ],
    })),
  };
}
