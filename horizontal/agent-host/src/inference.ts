import type { PromptPageSelection } from "@molis-ai/molis-work-service-prompts";
import { MODEL_FAILURE_TEXT_KEYS, MODEL_PROVIDER_REASONS, modelFailureRecovery, type ImageModelApiFormat, type ModelProviderCheckReason } from "@molis-ai/molis-work-contracts/services/models";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { asActionError, type ActionErrorKind, type ActionRecovery, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { TextRange } from "@molis-ai/molis-work-contracts/text-range";
import { checkLocalStructure, listBuiltInProtocols, type ExactRef, type JsonSchema, type ModelAttemptReceipt, type ModelEvent, type TerminalRunState, type UsageReceipt } from "@prologue/sdk";
import { internalPrompt, promptCallData, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** Keep the SDK's whole-answer decoder even when the Host supplies the validator for a richer JSON Schema. */
export function checkPrologueLocalStructure(text: string, schema: JsonSchema, accepts?: (value: unknown) => boolean) {
  const result = checkLocalStructure(text, accepts ? {} : schema);
  if (accepts && !accepts(result.value)) throw new Error("Invalid structured answer");
  return result;
}

export type PrologueUsageReceipt = UsageReceipt;

/** One request Prologue actually sent for a call (104-1), keyed by its handle: outcome, the model that answered and its usage. */
export type PrologueAttemptReceipt = ModelAttemptReceipt & {
  readonly run_ref: PrologueRunRef;
  readonly callId: string;
  /** From the dispatch for this handle. Identical visible routes cannot identify one of two configurations. */
  readonly target: "primary" | "fallback" | "indeterminate";
  readonly usage: PrologueUsageReceipt;
};

/** A backup the Host allowed for one call. Prologue moves to it only after a send that was not made or may safely be made again. */
interface PrologueFallbackTarget {
  protocol: string; endpoint: string; model: string; credential_ref: string;
  /** The caller's own check of this target, run right before each send to it, with its key's (104-1). Throws to send nothing. */
  assertCurrent?(): void;
}

/**
 * A schema-shaped answer. How it is asked for is the Agent Host's (decision Q7, decision 99): one required "submit answer" tool where the
 * call can carry it, else the schema in the instructions and the text checked after the fact. `name` labels the schema.
 */
export interface PrologueStructuredRequest {
  readonly schema: JsonSchema;
  readonly name?: string;
  /** Host-only check. The provider always sees the original schema. */
  readonly accepts?: (value: unknown) => boolean;
}

export type PrologueRunRef = ExactRef<"run">;

export type PrologueTextProgress = { type: "started"; run_ref: PrologueRunRef }
  | { type: "material-read" }
  | Extract<ModelEvent, { type: "text-delta" | "model-reported" | "usage-recorded" }>;

/** Host-owned bounded inference. No Runtime, workspace or tool authority crosses this port. */
export interface PrologueCredentialInput {
  /** Host-only continuing authority check, immediately before each actual dispatch. */
  beforeDispatch?(): void | Promise<void>;
  /** The same source's synchronous fence at the transport boundary, after any other awaited checks. */
  assertDispatchCurrent?(): void;
  credential_ref: string;
  resolveCredential(ref: string): string | null | Promise<string | null>;
}

export interface PrologueTextInput extends PrologueCredentialInput {
  protocol: string; endpoint: string; model: string; prompt: string;
  system?: string;
  /** Frozen registered instructions. Untrusted data uses the separate material reader. */
  instruction_pages?: ReadonlyMap<string, string>;
  /** Select only the generated pages for the next send. A reference or a failed read contributes no text. */
  pageSelection?: PromptPageSelection;
  /** Selected model window shared by this session's instruction and data readers. */
  window_tokens?: number;
  structured?: PrologueStructuredRequest;
  text_materials?: readonly AgentOnDemandTextMaterial[];
  /** Original images selected by the trusted Host; never roots supplied by a model or serialized action. */
  images?: readonly PrologueInputImage[];
  /**
   * A folder this ephemeral Run may look through: its files are read, listed and searched, never changed, and no command runs. The trusted
   * Host names it, and says through `beforeDispatch` before every request whether it still may be read.
   */
  folder?: string;
  /** A read-only capability for this ephemeral Run, bound by the Host to its own source. */
  readText?(id: string, offset: number, length?: number): Promise<TextRange>;
  onProgress?(event: PrologueTextProgress): void;
  /** Terminal Run metadata from Prologue, available independently of result delivery. */
  onReceipt?(receipt: PrologueExecutionReceipt): void;
  /** Backups in order (104-1), each with its own credential reference. None unless the Host chose one for a call that named no model. */
  fallback?: readonly PrologueFallbackTarget[];
  prompt_cache?: "off" | "best-effort" | "required";
  signal?: AbortSignal; max_output_tokens?: number; timeout_ms?: number;
  /** Thinking is off and this model takes an explicit "off" (`ModelRecord.thinking_off`). It never goes to a backup. */
  thinking_off?: true;
  /** This model thinks unless told not to, and is not told so here. While it thinks it can be offered a tool, and not be made to call it. */
  thinks?: true;
  /** When true, cancelling mid-stream after text has arrived returns the paid partial text with `kept: "cancelled"` (unless authority/credential was revoked). */
  keep_partial_on_cancel?: boolean;
}

export interface PrologueInputImage {
  root_path: string;
  relative_path: string;
  label?: string;
}

export interface PrologueExecutionReceipt {
  run_ref: PrologueRunRef;
  state: TerminalRunState;
  configuredModel: string;
  /** Empty when the provider does not report a model; never inferred from the request. */
  reportedModels: readonly string[];
  usage: readonly PrologueUsageReceipt[];
  /** Every request actually sent, in order; `usage` and `reportedModels` are read from the same events. */
  attempts: readonly PrologueAttemptReceipt[];
}

export interface PrologueTextResult extends PrologueExecutionReceipt {
  state: "completed";
  value: string;
  /**
   * The answer that fits the requested structure, present only then. With a structure requested, `value` is that answer as JSON text
   * when it came as a tool call (the model's prose around the call is not the answer), and the model's text otherwise.
   */
  structured?: unknown;
  /**
   * The answer came back but is not all it was asked to be, and is kept as the model gave it (decision 70: a paid answer is not thrown
   * away; the caller decides what to do with it). `"structure_invalid"`: a structure was asked for and the answer does not fit it, so
   * `structured` is absent and `value` is what the model gave: the submitted tool arguments as JSON text, or its text. `"truncated"`: the text outgrew what the requested output tokens (or one string) can hold; the run was stopped there.
   * `"cancelled"`: the stream stopped or was cancelled after paid text had already arrived, so the received prefix is kept.
   */
  kept?: "structure_invalid" | "truncated" | "cancelled";
  effective_max_output_tokens?: string;
}

interface PrologueImageInput extends PrologueCredentialInput {
  protocol: ImageModelApiFormat; endpoint: string; model: string; prompt: string;
  size?: string; aspect_ratio?: string; signal?: AbortSignal; timeout_ms?: number;
  /**
   * The caller's own cap on what is copied out of the provider's resources, checked on every resource's size before any byte is read or
   * allocated (`agent.inference.image_too_large`); every resource is revoked either way. Without it the adapter's own 20 MiB a picture holds.
   */
  output?: PrologueImageOutputLimits;
}

/** One recording turned into text. The runtime names the protocol the way the product does (`openai-transcriptions`). */
interface PrologueTranscriptionInput extends PrologueCredentialInput {
  protocol: string; endpoint: string; model: string;
  /** An audio file in memory. The runtime tells its format by its bytes, and its copies of it and of the text are revoked before this returns. */
  recording: Uint8Array;
  /** ISO 639-1, when known. */
  language?: string;
  signal?: AbortSignal;
  /** What this one request used, once it was sent, whatever became of it. */
  onUsage?(usage: PrologueUsageReceipt): void;
}

interface PrologueImageOutputLimits { max_images: number; max_image_bytes: number; max_total_bytes: number }

interface PrologueProbeInput extends PrologueCredentialInput {
  protocol: string; endpoint: string; model: string;
  signal?: AbortSignal; timeout_ms?: number;
}

interface PrologueTypeSafeInput extends PrologueCredentialInput {
  endpoint: string; model: string; state: string; questions: Record<string, unknown>;
  signal?: AbortSignal; timeout_ms?: number;
}

export interface PrologueInferenceClient {
  completeText(input: PrologueTextInput): Promise<string>;
  completeTextResult(input: PrologueTextInput): Promise<PrologueTextResult>;
  generateImages(input: PrologueImageInput): Promise<readonly { bytes: Uint8Array; mime?: string }[]>;
  transcribe(input: PrologueTranscriptionInput): Promise<string>;
  evaluateTypeSafe(input: PrologueTypeSafeInput): Promise<unknown>;
  /**
   * Whether this exact model answers now: the runtime's own fixed, minimal request (`Runtime.probeModel`), with no Session, Run or
   * storage of its own. Resolves when it answered; throws `agent.inference.unreachable` with the runtime's reason when it did not.
   */
  probeModel(input: PrologueProbeInput): Promise<void>;
}

/** What is known of a failed call besides its code. */
export interface ModelFailureFacts {
  readonly status?: number;
  /** The runtime's closed label for why a provider refused (`providerReason`). */
  readonly provider_reason?: string;
  /** The runtime sent a key and the provider refused it for this request (`bodyRejected`). */
  readonly body_rejected?: boolean;
  /** The Host stopped a model that went quiet. */
  readonly stop_category?: "model-idle";
}

/**
 * Why the provider is the reason a call failed, from the runtime's code and facts; nothing for the runtime's other codes or this
 * adapter's (`agent.inference.*`). Never read from a message.
 */
export function modelFailureReason(code: string, facts: ModelFailureFacts = {}): ModelProviderCheckReason | undefined {
  if (facts.stop_category === "model-idle") return "timed_out";
  const { status, provider_reason: said } = facts;
  switch (code) {
    case "MODEL_HTTP_ERROR":
      // The provider's own label says more than the status does.
      if (said === "context-overflow") return "context_overflow";
      if (said === "quota-exceeded") return "quota_exhausted";
      if (said === "model-not-found" || said === "param-unsupported") return "request_refused";
      // 403 is a key the provider knows but does not let use this model or feature; the runtime files that under its auth label too.
      if (status === 403) return "permission_denied";
      if (said === "auth-invalid" || facts.body_rejected) return "key_rejected";
      if (status === 401) return "key_rejected";
      if (status === 402) return "quota_exhausted";
      if (status === 429) return "rate_limited";
      if (status === 408) return "timed_out";
      if (status === 413) return "context_overflow";
      // Without a status (an error frame in a stream) only the provider fails: its `retryable` mark does not say it throttled.
      return status !== undefined && status < 500 ? "request_refused" : "provider_failed";
    case "MODEL_NETWORK_FAILED": case "MODEL_CONNECTION_REFUSED": case "MODEL_HOST_NOT_FOUND": return "unreachable";
    case "MODEL_KEYLESS_REMOTE": return "keyless_remote";
    case "MODEL_TIMEOUT": return "timed_out";
    case "MODEL_RESPONSE_INVALID": return "response_invalid";
    case "MODEL_CONTEXT_OVERFLOW": case "CONTEXT_BUDGET_EXCEEDED": return "context_overflow";
    case "MODEL_REFUSED": return "content_refused";
    case "MODEL_OUTPUT_TRUNCATED": return "output_truncated";
    // The runtime's own refusals before sending: the chosen model, its protocol or a parameter is not accepted.
    case "MODEL_NOT_FOUND": case "MODEL_PARAM_UNSUPPORTED": case "MODEL_PROTOCOL_UNSUPPORTED": case "MODEL_REQUEST_INVALID": return "request_refused";
    default: return undefined;
  }
}

/**
 * A model call's failure. When the provider is why, it is one of ours: `code` is `model_provider.<reason>` with that kind and the
 * reason's words (`text_key`), so every exit reads it as an `ActionError`. `sdk_code` keeps the code as raised.
 */
export interface PrologueGatewayErrorMetadata {
  readonly code?: string;
  readonly retryable?: boolean;
}
export class PrologueInferenceError extends Error {
  /** The runtime's or this adapter's code: retries and salvage read it. */
  readonly sdk_code: string;
  readonly code: string;
  declare readonly reason?: ModelProviderCheckReason;
  declare readonly kind?: ActionErrorKind;
  declare readonly text_key?: string;
  declare readonly recovery?: ActionRecovery;
  constructor(sdk_code: string, message: string, readonly status?: number, readonly execution?: PrologueExecutionReceipt,
    readonly stop_category?: "model-idle", reason = modelFailureReason(sdk_code, { status, stop_category }), readonly gateway?: PrologueGatewayErrorMetadata) {
    super(message); this.name = "PrologueInferenceError";
    this.sdk_code = sdk_code; this.code = reason ? `model_provider.${reason}` : sdk_code;
    if (!reason) return;
    this.reason = reason; this.kind = MODEL_PROVIDER_REASONS[reason]; this.text_key = MODEL_FAILURE_TEXT_KEYS[reason];
    const recovery = modelFailureRecovery(reason);
    if (recovery) this.recovery = recovery;
    asActionError(this);
  }
  /** The same failure, said in other words. */
  saying(message: string): PrologueInferenceError {
    return new PrologueInferenceError(this.sdk_code, message, this.status, this.execution, this.stop_category, this.reason, this.gateway);
  }
}

/** A total is reported only if every call reports this direction; unknown/estimated never becomes zero. */
export function reportedTokenTotal(receipts: readonly PrologueUsageReceipt[], direction: "input" | "output"): number | undefined {
  if (!receipts.length) return undefined;
  let total = 0;
  for (const receipt of receipts) {
    const count = receipt[direction];
    if (count.source !== "reported" || count.tokens === undefined) return undefined;
    total += count.tokens;
  }
  return total;
}

const PROTOCOL_INCLUDES_CACHE: ReadonlyMap<string, boolean> = new Map(
  listBuiltInProtocols().map((descriptor) => [descriptor.protocol, descriptor.promptIncludesCache]),
);

/** Whether this protocol's reported `input` token count already includes cached prompt tokens, per SDK protocol capabilities. */
export function promptIncludesCache(protocol: string): boolean {
  return PROTOCOL_INCLUDES_CACHE.get(protocol) ?? false;
}

/**
 * The whole prompt these calls paid for, each cached token counted once: the input alone where it already includes the cache,
 * otherwise input plus the cache reads and writes the Provider reported (an unreported part adds nothing, as for a Run's context).
 * Undefined unless every call reported its input.
 */
export function reportedPromptTotal(receipts: readonly PrologueUsageReceipt[], includesCache: boolean): number | undefined {
  const input = reportedTokenTotal(receipts, "input");
  if (input === undefined) return undefined;
  return receipts.reduce((total, receipt) => {
    if (receipt.promptIncludesCache ?? includesCache) return total;
    return total + [receipt.cacheRead, receipt.cacheWrite]
      .reduce((sum, count) => sum + (count.source === "reported" && count.tokens !== undefined ? count.tokens : 0), 0);
  }, input);
}

// A registry symbol, so a refusal still reads as one when two copies of this module are loaded (source and build).
const REFUSAL = Symbol.for("molis-work.agent-host.dispatch-refusal");

/** What the Host's own dispatch check threw (a revoked source, a changed key): it reaches the caller unchanged. */
export function markDispatchRefusal(error: Error): Error { Object.defineProperty(error, REFUSAL, { value: true }); return error; }

/**
 * The Host's own check refused before anything was sent. The SDK reports that as `EFFECT_NOT_AUTHORIZED`; consumers
 * get the check's own error back and must say it was not sent, not blame the model or the network.
 */
export function isDispatchRefusal(error: unknown): error is Error { return error instanceof Error && (error as { [REFUSAL]?: boolean })[REFUSAL] === true; }

/**
 * When the Home's execution service itself cannot take the request, the person needs that reason, not a
 * provider or network hint. Returns undefined for model and provider failures, which consumers explain themselves.
 */
export function inferenceServiceUnavailableReason(error: unknown): string | undefined {
  const code = errorCode(error) ?? "";
  if (code === "agent.storage_busy") return tryUiText("workbench.agent-host.error.storage-busy") ?? code;
  if (code === "agent.inference.unbound" || code === "agent.inference.closed" || code === "agent.inference.home_in_use") return tryUiText("workbench.agent-host.error.service-unavailable") ?? code;
  return undefined;
}

/**
 * A short structured judgment (62-4B-1c, 124-3a): questions about one piece of material, each answered by picking one of its listed
 * options, by saying whether something holds, or by giving a level on a scale. The Host runs it on a text model through the one model
 * path every Host call takes (`hostTextGeneration`); this module only says what is asked and how the answer reads. A text model gives
 * the answer alone, never how likely it is: a percentage it wrote would be words, not a probability.
 */
interface AgentQuestionBase {
  /** What to decide, in the caller's own wording. It is the request, outside the fence: untrusted text belongs in `material`. */
  readonly instructions: string;
  /** An answer that leaves this one out still counts for the others. */
  readonly optional?: true;
}
export type AgentJudgmentQuestion =
  /** The answers to pick from, by key, each with what it means; the same rule as `instructions`. */
  | AgentQuestionBase & { readonly options: Readonly<Record<string, string>> }
  /** Whether it holds, with what each answer means where the caller says so. */
  | AgentQuestionBase & { readonly holds: { readonly yes?: string; readonly no?: string } }
  /** A level, lowest first; the answer is its position from 0. */
  | AgentQuestionBase & { readonly levels: readonly string[] };
type AgentJudgmentAnswer<Q extends AgentJudgmentQuestion> = Q extends { readonly options: unknown } ? string : Q extends { readonly levels: unknown } ? number : boolean;

export interface AgentJudgmentRequest<Questions extends Readonly<Record<string, AgentJudgmentQuestion>> = Readonly<Record<string, AgentJudgmentQuestion>>> {
  readonly questions: Questions;
  /** What is judged, sent as it is and fenced off from the questions as untrusted evidence (S-13). */
  readonly material: string;
  readonly signal?: AbortSignal;
  /** The caller's own authority, checked before each send and again on the answer: a judgment reaches no further than whoever asks for it. */
  beforeDispatch?(): void | Promise<void>;
  /** The same source's synchronous fence at the transport boundary. */
  assertDispatchCurrent?(): void;
  /** The call's terminal receipt (run, attempts, usage), for the caller's work record; no question or answer crosses it. */
  onReceipt?(receipt: Readonly<PrologueExecutionReceipt>): void;
}

/**
 * Each question's answer (an optional one may be missing); or, when the answer that came back does not answer every other question, that answer as it is and why
 * (decision 70): it does not fit the structure, it was cut off at the output limit, or the run stopped part way.
 */
export type AgentJudgmentResult<Questions extends Readonly<Record<string, AgentJudgmentQuestion>> = Readonly<Record<string, AgentJudgmentQuestion>>> =
  | { readonly answers: { readonly [Name in keyof Questions]: AgentJudgmentAnswer<Questions[Name]> } }
  | { readonly answers: null; readonly kept: "structure_invalid" | "truncated" | "cancelled"; readonly reply: string };

export type AgentJudgment = <const Questions extends Readonly<Record<string, AgentJudgmentQuestion>>>(request: AgentJudgmentRequest<Questions>) => Promise<AgentJudgmentResult<Questions>>;

/** The one fixed instruction of every judgment; what each question asks is its caller's. */
export const JUDGMENT_ANSWER = internalPrompt("system:agent-host", "judgment.answer",
  "Answer every question in the request about the material that follows it. For each question, follow its instructions. With `options`, answer with the key of the one listed option that fits best. With `holds`, answer true or false. With `levels`, answer with the position of the level that fits best, counting from 0.");

/** The option a model that can only pick is given, so it can say that none of the caller's fits; the judgment then waits for a person. */
export const JUDGMENT_UNSURE = internalPrompt("system:agent-host", "judgment.unsure", "None of the other options clearly fits the material.");

/** The call's data: the questions as the caller's request, then the material inside its fence. */
export function judgmentInput({ questions, material }: Pick<AgentJudgmentRequest, "questions" | "material">): MaterialText {
  const asked = Object.fromEntries(Object.entries(questions).map(([name, { optional: _optional, ...question }]) => [name, question]));
  return promptCallData({ data: JSON.stringify({ questions: asked }), materials: { material } });
}

const answerSchema = (question: AgentJudgmentQuestion): JsonSchema => "options" in question ? { type: "string", enum: Object.keys(question.options) }
  : "levels" in question ? { type: "integer", enum: question.levels.map((_, index) => index) } : { type: "boolean" };

/** The answer asked for: every question named, each with one of its own answers. */
export function judgmentStructure(questions: AgentJudgmentRequest["questions"]): PrologueStructuredRequest {
  const names = Object.keys(questions);
  return { name: "judgment", schema: { type: "object", required: names.filter(name => !questions[name]!.optional),
    properties: Object.fromEntries(names.map(name => [name, answerSchema(questions[name]!)])) } };
}

/** The answers a reply gives, one per question it answered: a `structured` value has already been checked against `judgmentStructure`. */
export function judgmentResult<Questions extends AgentJudgmentRequest["questions"]>(questions: Questions,
  reply: { readonly value: string; readonly structured?: unknown; readonly kept?: "structure_invalid" | "truncated" | "cancelled" }): AgentJudgmentResult<Questions> {
  if (reply.structured === undefined) return { answers: null, kept: reply.kept ?? "structure_invalid", reply: reply.value };
  const given = reply.structured as Record<string, unknown>;
  return { answers: Object.fromEntries(Object.keys(questions).filter(name => given[name] !== undefined).map(name => [name, given[name]])) } as AgentJudgmentResult<Questions>;
}
