import { internalPrompt, promptCallData, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PrologueExecutionReceipt, PrologueStructuredRequest } from "./inference.js";

/**
 * A short structured judgment (62-4B-1c): questions about one piece of material, each answered by picking one of its listed options.
 * The Host runs it on the person's default text model through the one model path every Host call takes (`hostTextGeneration`);
 * this module only says what is asked and how the answer reads. A yes/no or a level is a question whose options say so: the answer
 * is always one listed key, never a probability held against a threshold.
 */
export interface AgentJudgmentQuestion {
  /** What to decide, in the caller's own wording. It is the request, outside the fence: untrusted text belongs in `material`. */
  readonly instructions: string;
  /** The answers to pick from, by key, each with what it means; the same rule as `instructions`. */
  readonly options: Readonly<Record<string, string>>;
}

export interface AgentJudgmentRequest {
  readonly questions: Readonly<Record<string, AgentJudgmentQuestion>>;
  /** What is judged, sent as it is and fenced off from the questions as untrusted evidence (S-13). */
  readonly material: string;
  readonly signal?: AbortSignal;
  /**
   * The caller's own authority, checked before each send: a judgment reaches no further than whoever asks for it. A caller whose
   * questions come from registered prompts records their use here.
   */
  beforeDispatch?(): void | Promise<void>;
  /** The call's terminal receipt (run, attempts, usage), for the caller's work record; no question or answer crosses it. */
  onReceipt?(receipt: Readonly<PrologueExecutionReceipt>): void;
}

/**
 * Each question's picked key; or, when the answer that came back does not pick one for every question, that answer as it is and why
 * (decision 70): it does not fit the structure, or it was cut off at the output limit.
 */
export type AgentJudgmentResult =
  | { readonly answers: Readonly<Record<string, string>> }
  | { readonly answers: null; readonly kept: "structure_invalid" | "truncated"; readonly reply: string };

export type AgentJudgment = (request: AgentJudgmentRequest) => Promise<AgentJudgmentResult>;

/** The one fixed instruction of every judgment; what each question asks is its caller's. */
export const JUDGMENT_ANSWER = internalPrompt("system:agent-host", "judgment.answer",
  "Answer every question in the request about the material that follows it. For each question, follow its instructions and answer with the key of the one listed option that fits best.");

/** The call's data: the questions as the caller's request, then the material inside its fence. */
export function judgmentInput({ questions, material }: Pick<AgentJudgmentRequest, "questions" | "material">): MaterialText {
  return promptCallData({ data: JSON.stringify({ questions }), materials: { material } });
}

/** The answer asked for: every question named, each with one of its own keys. */
export function judgmentStructure(questions: AgentJudgmentRequest["questions"]): PrologueStructuredRequest {
  const names = Object.keys(questions);
  return { name: "judgment", schema: { type: "object", required: names,
    properties: Object.fromEntries(names.map(name => [name, { type: "string", enum: Object.keys(questions[name]!.options) }])) } };
}

/** The answers a reply gives, one per question asked: a `structured` value has already been checked against `judgmentStructure`. */
export function judgmentResult(questions: AgentJudgmentRequest["questions"],
  reply: { readonly value: string; readonly structured?: unknown; readonly kept?: "structure_invalid" | "truncated" | "cancelled" }): AgentJudgmentResult {
  // A cancelled call never returns: its caller kept no partial text (`keepPartialOnCancel` is not asked for).
  if (reply.structured === undefined) return { answers: null, kept: reply.kept === "truncated" ? "truncated" : "structure_invalid", reply: reply.value };
  const picked = reply.structured as Record<string, string>;
  return { answers: Object.fromEntries(Object.keys(questions).map(name => [name, picked[name]!])) };
}
