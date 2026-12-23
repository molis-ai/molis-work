import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentModelOption, JudgmentModelStatus } from "@molis-ai/molis-work-contracts/modules/functions";
import type { JudgmentModelSelection } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { ChoiceQuestion, JudgmentAnswer, JudgmentAsk, JudgmentQuestion } from "@molis-ai/molis-work-module-judgment-rules";
import { rememberInDirectoryPass } from "@molis-ai/molis-work-kernel";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { KeychainUnavailableError } from "@molis-ai/molis-work-storage";
import { JUDGMENT_UNSURE, modelDispatch, type AgentJudgmentQuestion } from "@molis-ai/molis-work-service-agent-host";
import { savedJudgmentModel } from "./assistant/assistant-setting-records.js";
import { configuredModelChoices, configuredTypeSafeModels, openConfiguredModels, selectConfiguredTextModel, typeSafeAccess, type ConfiguredTypeSafe } from "./configured-models.js";
import { environmentTextModelId, hostTextGeneration, textModelRequired } from "./host-complete-text.js";
import { hostJudgment } from "./model-draft.js";
import { resolvePrologueInference } from "./prologue-inference-host.js";

/**
 * Who makes every judgment of this Home (124-3a, decision 112 ⑤): the rules, the selection bar and whatever consumes a rule ask here and
 * read one shape of answer, so none of them knows which model it was. The person's pick answers; without one, or while it is switched
 * off, their default text model does. TypeSafe is one of the services they may pick, the one that also computes probabilities.
 */

const optionKey = ({ provider_id, model_id }: JudgmentModelSelection) => JSON.stringify([provider_id, model_id]);
const typeSafeOption = ({ provider, model_id }: ConfiguredTypeSafe): JudgmentModelOption => ({ provider_id: provider.provider_id, model_id, label: provider.display_name, probabilities: true });

interface JudgmentTarget {
  readonly option: JudgmentModelOption;
  readonly connection_id: string | null;
  /** The person's pick; absent asks the default text model as every Host call does, with its backup. */
  readonly selection?: JudgmentModelSelection;
  readonly typesafe?: true;
}

interface JudgmentTargets { readonly target: JudgmentTarget | null; readonly status: JudgmentModelStatus }

/** The person's pick, or none when it cannot be read: judgments then follow the default model, as they do for a pick that is gone. */
function pickOf(home: string): JudgmentModelSelection | null {
  try { return savedJudgmentModel(home, LOCAL_PERSON_ACTOR_ID); } catch { return null; }
}

function readTargets(home: string): JudgmentTargets {
  const pick = pickOf(home), typesafe = configuredTypeSafeModels(home);
  const typeSafeTarget = (row: ConfiguredTypeSafe): JudgmentTarget => ({ option: typeSafeOption(row), connection_id: row.connection_id,
    selection: { provider_id: row.provider.provider_id, model_id: row.model_id }, typesafe: true });
  const opened = openConfiguredModels(home);
  let gone: string | undefined;
  try {
    const first = opened && selectConfiguredTextModel(home, opened.store);
    // Development and tests: a text model named by the environment, when no service is configured.
    const environment = first || opened?.store.list().length ? undefined : environmentTextModelId();
    const fallback: JudgmentTarget | null = first ? { option: { provider_id: first.provider.provider_id, model_id: first.model.model_id, label: first.model.display_name ?? first.model.model_id, probabilities: false }, connection_id: first.connection_id }
      : environment ? { option: { provider_id: "environment", model_id: environment, label: environment, probabilities: false }, connection_id: null } : null;
    const default_label = fallback?.option.label ?? null;
    if (pick) {
      const judging = typesafe.find(row => optionKey({ provider_id: row.provider.provider_id, model_id: row.model_id }) === optionKey(pick));
      const text = judging ? undefined : opened && selectConfiguredTextModel(home, opened.store, pick);
      const target: JudgmentTarget | undefined = judging ? typeSafeTarget(judging)
        : text && { option: { ...pick, label: text.model.display_name ?? text.model.model_id, probabilities: false }, connection_id: text.connection_id, selection: pick };
      if (target) return { target, status: { current: target.option, follows_default: false, default_label } };
      const provider = opened?.store.get(pick.provider_id);
      gone = provider?.models.find(model => model.model_id === pick.model_id)?.display_name ?? (provider?.api_format === "typesafe" ? provider.display_name : pick.model_id);
    }
    const unavailable = gone === undefined ? {} : { unavailable: { label: gone } };
    // No text model at all, but a judging service is connected: it is the only one there is.
    const only = typesafe[0], target = fallback ?? (only ? typeSafeTarget(only) : null);
    return { target, status: { current: target?.option ?? null, follows_default: target === fallback, default_label, ...unavailable } };
  } finally { opened?.storage.close(); }
}

const targetsOf = (home: string): JudgmentTargets => rememberInDirectoryPass(readTargets, home, () => readTargets(home));

export const judgmentModelStatus = (home: string): JudgmentModelStatus => readTargets(home).status;

/** What judges now, for a list of what uses a connection; it reads settings and unlocks no key. */
export function judgmentConnection(home: string): { connection_id: string | null; available: boolean } {
  const { target } = targetsOf(home);
  return { connection_id: target?.connection_id ?? null, available: target !== null };
}

export const judgmentAvailable = (home: string): boolean => targetsOf(home).target !== null;

/** Everything the person may pick: their text models, then the judging services they connected. */
export function judgmentModelOptions(home: string): JudgmentModelOption[] {
  return [...configuredModelChoices(home).map(({ provider_id, model_id, label }) => ({ provider_id, model_id, label, probabilities: false })),
    ...configuredTypeSafeModels(home).map(typeSafeOption)];
}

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

const numbers = (value: unknown): Record<string, number> => isRecord(value)
  ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1]))) : {};
const unusable = (what: string) => new ActionError("actions.output_invalid", `Judgment answer not usable: ${what}`, { text_key: "common.error.upstream" });

function typeSafeChoice(question: ChoiceQuestion, answer: Record<string, unknown>): string | null {
  const choice = typeof answer.choice === "string" && answer.choice ? answer.choice : null;
  if (choice !== null && !Object.hasOwn(question.options, choice)) throw unusable("undeclared option");
  return choice;
}

/** One TypeSafe answer in the shared shape; an answer outside what was asked is refused, never bent to fit. */
function typeSafeAnswer(question: JudgmentQuestion, value: unknown): JudgmentAnswer {
  const answer = isRecord(value) ? value : {}, probabilities = numbers(answer.probabilities);
  const confidence = typeof answer.confidence === "number" ? { confidence: answer.confidence } : {};
  if (question.type === "holds") {
    const likely = answer.noul;
    if (typeof likely !== "number" || !Number.isFinite(likely) || likely < 0 || likely > 1) throw unusable("no probability");
    return { holds: likely >= HOLDS_FROM, probability: likely };
  }
  if (question.type === "level") {
    const level = answer.score;
    if (typeof level !== "number" || !Number.isInteger(level) || level < 0 || level >= question.levels.length) throw unusable("no level");
    return { level, probabilities, ...confidence };
  }
  return { choice: typeSafeChoice(question, answer), probabilities, ...confidence };
}

type AskInput = Parameters<JudgmentAsk>[0];
type Asked = Awaited<ReturnType<JudgmentAsk>>;

async function askText(home: string, target: JudgmentTarget, { questions, state, signal, recordUse, assertCurrent }: AskInput): Promise<Asked> {
  const generation = () => hostTextGeneration({ homeDirectory: home, ...(target.selection ? { selection: target.selection } : {}) });
  let model = target.option.model_id;
  const result = await hostJudgment(home, generation)({ material: state, ...(signal ? { signal } : {}),
    questions: Object.fromEntries(Object.entries(questions).map(([name, question]) => [name, textQuestion(question)])),
    beforeDispatch: modelDispatch(() => signal?.throwIfAborted(), () => recordUse?.()), ...(assertCurrent ? { assertDispatchCurrent: assertCurrent } : {}),
    onReceipt: receipt => { model = receipt.configuredModel; } });
  if (!result.answers) throw unusable(result.kept);
  return { model, answers: Object.fromEntries(Object.entries(result.answers).map(([name, value]) => [name, textAnswer(questions[name]!, value)])) };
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
    answers: Object.fromEntries(Object.entries(questions).filter(([name, question]) => !(question.type === "choice" && question.optional && given[name] === undefined))
      .map(([name, question]) => [name, typeSafeAnswer(question, given[name])])) };
}

/** The refusal of a locked Keychain, in the words the model settings use for it; anything else is already said where it happened. */
const keychainWords = (error: unknown): unknown => error instanceof KeychainUnavailableError
  ? new ActionError("actions.configuration_unavailable", error.message, { text_key: "workbench.model-provider-setup.error.keychain-stopped", cause: error }) : error;

/** Asks whichever model judges now. The choice is read once for a question, so one call never mixes two models. */
export const askJudgment = (home: string, resolveInference = resolvePrologueInference): JudgmentAsk => async input => {
  input.signal?.throwIfAborted();
  const { target } = readTargets(home);
  if (!target) throw textModelRequired();
  try { return await (target.typesafe ? askTypeSafe(home, target, input, resolveInference) : askText(home, target, input)); }
  catch (error) { throw keychainWords(error); }
};
