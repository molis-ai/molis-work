import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentAnswer, JudgmentAsk, JudgmentQuestion } from "@molis-ai/molis-work-module-judgment-rules";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { KeychainUnavailableError } from "@molis-ai/molis-work-storage";
import { JUDGMENT_UNSURE, modelDispatch, type AgentJudgmentQuestion } from "@molis-ai/molis-work-service-agent-host";
import {
  hostTextGeneration, readJudgmentTargets, resolvePrologueInference, textModelRequired, typeSafeAccess, type HostTextObservationOrigin, type JudgmentTarget,
} from "@molis-ai/molis-work-service-models";
import { hostJudgment } from "./model-draft.js";

/**
 * Asks whichever model judges for this Home (124-3a, decision 112 ⑤): the rules, the selection bar and whatever consumes a rule ask here
 * and read one shape of answer, so none of them knows which model it was. Which one it is, the models decide (`horizontal/models`,
 * `judgment-choice.ts`).
 */

const UNSURE_KEY = "none";

/** How a text model is asked: each kind of question as its own structured answer, and a way to say that no option fits. */
function textQuestion(question: JudgmentQuestion): AgentJudgmentQuestion {
  if (question.type === "holds") return { instructions: question.instructions, holds: { ...(question.yes ? { yes: question.yes } : {}), ...(question.no ? { no: question.no } : {}) } };
  if (question.type === "level") return { instructions: question.instructions, levels: question.levels };
  return { instructions: question.instructions, options: { ...question.options, ...(Object.hasOwn(question.options, UNSURE_KEY) ? {} : { [UNSURE_KEY]: question.unsure ?? JUDGMENT_UNSURE.body }) },
    ...(question.optional ? { optional: true as const } : {}) };
}

function textAnswer(question: JudgmentQuestion, value: unknown): JudgmentAnswer {
  if (question.type === "holds") return { holds: value === true };
  if (question.type === "level") return { level: value as number };
  return { choice: value === UNSURE_KEY && !Object.hasOwn(question.options, UNSURE_KEY) ? null : value as string };
}

/** TypeSafe says how likely a yes is; at even odds and above it reads as one. */
const HOLDS_FROM = 0.5;

const typeSafeQuestion = (question: JudgmentQuestion): Record<string, unknown> => {
  if (question.type === "level") return { type: "score", instructions: question.instructions, criteria: question.levels };
  if (question.type === "choice") return { type: "choice", instructions: question.instructions, criteria: question.options };
  const criteria = { ...(question.yes ? { true: question.yes } : {}), ...(question.no ? { false: question.no } : {}) };
  return { type: "noul", instructions: question.instructions, ...(Object.keys(criteria).length ? { criteria } : {}) };
};

const unusable = (what: string) => new ActionError("actions.output_invalid", `Judgment answer not usable: ${what}`, { text_key: "common.error.upstream" });

function probability(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) throw unusable("invalid probability");
  return value;
}

/** One TypeSafe answer in the shared shape; an answer outside what was asked is refused, never bent to fit. */
function typeSafeAnswer(question: JudgmentQuestion, value: unknown): JudgmentAnswer {
  if (!isRecord(value)) throw unusable("missing answer");
  if (question.type === "holds") {
    const likely = probability(value.noul);
    return { holds: likely >= HOLDS_FROM, probability: likely };
  }
  const raw = value.probabilities === undefined ? {} : value.probabilities;
  if (!isRecord(raw)) throw unusable("invalid probabilities");
  const options = new Set(Object.keys(question.type === "level" ? question.levels : question.options));
  const probabilities = Object.fromEntries(Object.entries(raw).map(([key, weight]) => {
    if (!options.has(key)) throw unusable("undeclared probability");
    return [key, probability(weight)];
  }));
  const confidence = value.confidence === undefined ? {} : { confidence: probability(value.confidence) };
  if (question.type === "level") {
    // System One returns the probability-weighted mean of the zero-based levels.
    const level = value.score;
    if (typeof level !== "number" || !Number.isFinite(level) || level < 0 || level > question.levels.length - 1) throw unusable("no level");
    return { level, probabilities, ...confidence };
  }
  const choice = value.choice;
  if (choice === null && question.optional) return { choice: null, probabilities, ...confidence };
  if (typeof choice !== "string" || !options.has(choice)) throw unusable("undeclared option");
  return { choice, probabilities, ...confidence };
}

type AskInput = Parameters<JudgmentAsk>[0];
type Asked = Awaited<ReturnType<JudgmentAsk>>;

async function askText(home: string, target: JudgmentTarget, { questions, state, signal, recordUse, assertCurrent }: AskInput, resolveInference: typeof resolvePrologueInference, origin?: HostTextObservationOrigin): Promise<Asked> {
  const generation = () => hostTextGeneration({ homeDirectory: home, ...(target.selection ? { selection: target.selection } : {}), resolveInference });
  let model = target.option.model_id;
  let validateResult: (() => void) | undefined;
  const result = await hostJudgment(home, generation, origin, check => { validateResult = check; })({ material: state, ...(signal ? { signal } : {}),
    questions: Object.fromEntries(Object.entries(questions).map(([name, question]) => [name, textQuestion(question)])),
    beforeDispatch: modelDispatch(() => signal?.throwIfAborted(), () => recordUse?.()), ...(assertCurrent ? { assertDispatchCurrent: assertCurrent } : {}),
    onReceipt: receipt => { model = receipt.configuredModel; } });
  if (!result.answers) throw unusable(result.kept);
  return {
    model,
    assertCurrent() {
      signal?.throwIfAborted();
      validateResult?.();
    },
    answers: Object.fromEntries(Object.entries(result.answers).map(([name, value]) => [name, textAnswer(questions[name]!, value)])),
  };
}

/**
 * The connected judging service, through the Home's Prologue inference; the key never leaves this process's memory. No platform clock
 * (Decision 88 D8): the call waits until its caller's `signal` ends it, the connection changes or the runtime closes.
 */
async function askTypeSafe(home: string, target: JudgmentTarget, { questions, state, fenced, signal, recordUse, assertCurrent }: AskInput, resolveInference: typeof resolvePrologueInference): Promise<Asked> {
  const access = typeSafeAccess(home, target.selection!);
  if (!access) throw textModelRequired();
  const current = () => {
    signal?.throwIfAborted();
    const now = typeSafeAccess(home, target.selection!);
    if (!now || now.configuration !== access.configuration) throw new ActionError("actions.configuration_changed", "Judgment service connection changed", { text_key: "common.error.conflict" });
    return now;
  };
  const inference = await resolveInference(home);
  // A key that cannot be unlocked refuses here, for its own reason: inference would report it as a failed model request.
  current().resolveCredential();
  const credential_ref = "judgment:typesafe";
  const body = await inference.evaluateTypeSafe({ endpoint: access.endpoint, model: target.option.model_id, state: fenced ?? state,
    questions: Object.fromEntries(Object.entries(questions).map(([name, question]) => [name, typeSafeQuestion(question)])),
    credential_ref, resolveCredential: ref => ref === credential_ref ? current().resolveCredential() : null, ...(signal ? { signal } : {}),
    beforeDispatch: modelDispatch(() => { current(); }, () => recordUse?.()), ...(assertCurrent ? { assertDispatchCurrent: assertCurrent } : {}) });
  // The connection may have changed while the question waited; an answer is only used from the one it was asked on.
  current();
  const payload = isRecord(body) ? body : {}, given = isRecord(payload.answers) ? payload.answers : {};
  return { model: typeof payload.model === "string" && payload.model ? payload.model : target.option.model_id,
    assertCurrent() { current(); },
    answers: Object.fromEntries(Object.entries(questions).filter(([name, question]) => !(question.type === "choice" && question.optional && given[name] === undefined))
      .map(([name, question]) => [name, typeSafeAnswer(question, given[name])])) };
}

/** The refusal of a locked Keychain, in the words the model settings use for it; anything else is already said where it happened. */
const keychainWords = (error: unknown): unknown => error instanceof KeychainUnavailableError
  ? new ActionError("actions.configuration_unavailable", error.message, { text_key: "workbench.model-provider-setup.error.keychain-stopped", cause: error }) : error;

/**
 * Asks whichever model judges now. The choice is read once for a question, so one call never mixes two models. `origin` is whose work a
 * question asked outside every action is on the usage record.
 */
export const askJudgment = (home: string, resolveInference = resolvePrologueInference, origin?: HostTextObservationOrigin): JudgmentAsk => async input => {
  input.signal?.throwIfAborted();
  const { target } = readJudgmentTargets(home);
  if (!target) throw textModelRequired();
  try { return await (target.typesafe ? askTypeSafe(home, target, input, resolveInference) : askText(home, target, input, resolveInference, origin)); }
  catch (error) { throw keychainWords(error); }
};
