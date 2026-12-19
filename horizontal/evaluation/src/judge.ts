import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  EvaluationBoardTask, EvaluationJudgeOptions, EvaluationJudgeReceipt, EvaluationModelChoice, EvaluationPoint, EvaluationPointResult, EvaluationPointVerdict, EvaluationStep,
} from "@molis-ai/molis-work-contracts/services/evaluation";

export interface EvaluationJudgeQuestion {
  /** What the person asked for, word for word. */
  readonly request: string;
  readonly text: string;
  /** What the records say was done, where the points are about that too: what the text claims of it is no evidence. */
  readonly done?: readonly EvaluationStep[];
  readonly board?: readonly EvaluationBoardTask[];
  /** In the order this answer is asked for. */
  readonly points: readonly EvaluationPoint[];
  /** The model that judges (`EvaluationJudgeOptions.model`). Absent: the Home's text model. */
  readonly model?: EvaluationModelChoice;
}

export interface EvaluationJudgeAnswer {
  readonly prompt_hash: string;
  readonly model?: { readonly provider: string; readonly model_id: string };
  readonly points: readonly { readonly point_id: string; readonly verdict: EvaluationPointVerdict; readonly quote?: string }[];
}

/** One call of the judging model, given by the Host and made for the caller who runs the evaluation; it throws when the call fails. */
export type EvaluationJudge = (question: EvaluationJudgeQuestion, caller: ActionExecutionContext) => Promise<EvaluationJudgeAnswer>;

export interface JudgedText {
  readonly receipt: EvaluationJudgeReceipt;
  readonly points: readonly EvaluationPointResult[];
  /** Some point got different answers and none of them more than half the time. */
  readonly unsettled: boolean;
}

function settle(answers: readonly EvaluationPointVerdict[]): EvaluationPointVerdict | undefined {
  return answers.find(verdict => answers.filter(other => other === verdict).length * 2 > answers.length);
}

/**
 * Judges the points one answer per trial. Once is enough day to day (`D-64`); a milestone run asks several times and swaps the order the
 * points are given in, so an answer that depends on position shows as disagreement. A point the judge leaves out, or answers twice, is
 * `cannot_tell`: never filled in.
 */
export async function judgeText(judge: EvaluationJudge, question: EvaluationJudgeQuestion, options: EvaluationJudgeOptions, caller: ActionExecutionContext): Promise<JudgedText> {
  const trials = options.trials ?? 1, swapped = options.swap_order === true && trials > 1;
  const answers: EvaluationJudgeAnswer[] = [];
  for (let trial = 0; trial < trials; trial++) {
    caller.signal?.throwIfAborted();
    answers.push(await judge({ ...question, ...(options.model ? { model: options.model } : {}),
      points: swapped && trial % 2 === 1 ? [...question.points].reverse() : question.points }, caller));
  }
  let unsettled = false;
  const held = [
    question.text,
    ...(question.done ?? []).flatMap(step => [step.input ?? "", step.result ?? ""]),
    ...(question.board ?? []).map(task => task.title),
  ];
  const points = question.points.map(({ point_id }): EvaluationPointResult => {
    const given = answers.map(answer => {
      const own = answer.points.filter(point => point.point_id === point_id);
      return own.length === 1 ? own[0]! : { point_id, verdict: "cannot_tell" as const };
    });
    const verdicts = given.map(point => point.verdict), settled = settle(verdicts);
    if (settled === undefined) unsettled = true;
    const verdict = settled ?? "cannot_tell";
    // A quotation neither the text, a step, nor the board holds is the judge's own words.
    const quote = given.find(point => point.verdict === verdict && point.quote && held.some(text => text.includes(point.quote!)))?.quote;
    return { point_id, verdict, ...(quote ? { quote } : {}), ...(trials > 1 ? { trials: verdicts } : {}) };
  });
  const { prompt_hash, model } = answers[0]!;
  return { receipt: { prompt_hash, ...(model ? { model } : {}), trials, order_swapped: swapped }, points, unsettled };
}
