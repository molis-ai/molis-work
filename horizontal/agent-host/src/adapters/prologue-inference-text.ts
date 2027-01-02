import { gatewayError } from "./prologue-gateway-answers.js";
import { TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import { listBuiltInProtocols, type JsonSchema, type ModelParams, type ToolCall, type ToolSpec, type DynamicTool, type ResourceBinding, type Runtime, collectRun, type ExactRef, type ModelTarget, type UsageReceipt } from "@prologue/sdk";
import { checkPrologueLocalStructure, type PrologueStructuredRequest, PrologueInferenceError, type PrologueExecutionReceipt, type PrologueInputImage, isDispatchRefusal, modelFailureReason, promptIncludesCache, type PrologueAttemptReceipt, type PrologueTextInput, type PrologueTextResult } from "../inference.js";
import { ActionError, type ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { type SelectPrompt, dispatchParts } from "../model-dispatch.js";
import { TEXT_MATERIAL_READER } from "../run-prompts.js";
import { agentTool } from "../tool-catalog.js";
import { textPageForModel, roundTextReader, thinkingOffParams } from "./prologue-common.js";
import type { AssistantBudgets } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import type { AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { pageCursor, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { addMaterialBytes } from "./prologue-frozen.js";
import { isAbsolute } from "node:path";
import { rolePromptReader } from "./prologue-model-switch.js";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { constants as bufferLimits } from "node:buffer";

/**
 * How a schema-shaped answer is asked for (decision Q7, hardcoding remediation W0-1b; user 2026-12-14, decision 99). `tool`: the model is
 * given exactly one tool whose input schema is the requested one, and must call it (`toolChoice: "required"`); its arguments are the
 * answer, checked by Prologue against the schema. `local`: the call cannot carry that tool, so the schema goes in the instructions and the
 * text is checked against it after the fact. The answer is never dug out of free text.
 * A protocol's own structured-output field is never asked for: a protocol declares only what its wire can carry, and Anthropic- and
 * OpenAI-compatible services accept the field and answer in prose anyway (MiniMax, 2026-12-14). Asking for it per model, where a model
 * is known to honour it, belongs to the project model settings (62-2/3).
 */
type StructuredRoute =
  | { readonly kind: "local"; readonly params: ModelParams; readonly schema: JsonSchema }
  | { readonly kind: "tool"; readonly params: ModelParams; readonly tools: readonly ToolSpec[]; readonly schema: JsonSchema;
    /** The answer inside the tool's arguments: tool arguments are always an object, so another shape travels under `answer`. */
    readonly answerOf: (call: ToolCall) => unknown };

const PROTOCOL_KNOBS: ReadonlyMap<string, readonly string[]> = new Map(listBuiltInProtocols().map(described => [described.protocol, described.supports]));

/** The one tool the model is given on the `tool` route. Model-visible text, English (batch 127). */
const SUBMIT_ANSWER = { name: "submit_answer", description: TOOL_PROMPTS.submitAnswer.body } as const;

// Allow long single-token vocabulary entries and fragmentary deltas. Lifecycle and usage events also occur for a one-token reply.
const TEXT_UNITS_PER_TOKEN = 128;

const RUN_CONTROL_EVENTS = 16;

/**
 * One inference call's lifecycle. By default there is no wall-clock deadline (Decision 88 / Ruling 28 D8): only explicit
 * cancellation, revocation, or runtime shutdown stops it. If a caller explicitly passes a finite `timeout_ms` below the 32-bit
 * timer clamp, `deadline` applies only until the model starts answering (`answered()`): a live stream or finished reply is never
 * cut off by the clock (decision 70); cancellation and revocation still apply (C-09).
 */
export interface InferenceWait {
  readonly signal: AbortSignal;
  readonly closeSignal: AbortSignal;
  readonly timeoutMs: number;
  answered(): void;
}

/** A private inference session has one start. The SDK can list it before the start hands us its run id. */
export type TrackTextRun = (sessionId: string, runId: Promise<string | undefined>) => () => void;

export type TextRunStarter = (
  session: Awaited<ReturnType<Runtime["sessions"]["create"]>>,
  prepared: {
    readonly readers: readonly DynamicTool[];
    readonly toolNames: readonly string[];
    readonly folder?: string;
    readonly start: Parameters<Awaited<ReturnType<Runtime["sessions"]["create"]>>["startRun"]>[0];
  },
  windowTokens?: number,
) => Promise<Parameters<typeof collectRun>[0]>;

export interface TextCompletionContext {
  readonly runtime: Runtime;
  readonly budgets: AssistantBudgets;
  readonly trackTextRun?: TrackTextRun;
  readonly launchRun: TextRunStarter;
  readonly wait: InferenceWait;
  readonly credentialRef: ExactRef<"credential"> | undefined;
  readonly check: () => Promise<void>;
  readonly checkAuthorityOnly: () => Promise<void>;
  readonly fallback: readonly ModelTarget[];
  readonly targetOf: (callId: string) => PrologueAttemptReceipt["target"];
  readonly modelIdleMs: number | undefined;
}

function structuredRoute(protocol: string, request: PrologueStructuredRequest, options: { readonly tool?: boolean; readonly thinks?: boolean } = {}): StructuredRoute {
  const knobs = PROTOCOL_KNOBS.get(protocol) ?? [];
  const { schema } = request, name = request.name ?? "answer";
  if (options.tool !== false && knobs.includes("toolChoice")) {
    const isObject = schema.type === "object";
    const parameters: JsonSchema = isObject ? schema : { type: "object", properties: { answer: schema }, required: ["answer"] };
    // DeepSeek refuses a forced tool while it thinks (https://api-docs.deepseek.com/api/create-chat-completion, 2027-01-02). Left to choose, an answer in words is checked the same.
    return { kind: "tool", schema, params: { toolChoice: options.thinks ? "auto" : "required" }, tools: [{ ...SUBMIT_ANSWER, parameters }],
      answerOf: call => isObject ? call.input : call.input.answer };
  }
  return { kind: "local", schema, params: { structured: { mode: "local", schema, name } } };
}

/** The submitted answer's call: the first call of the one declared tool (Prologue already refused any other name). */
function submittedCall(calls: readonly ToolCall[]): ToolCall | undefined {
  return calls.find(call => call.name === SUBMIT_ANSWER.name);
}

/** The text checked against the schema the way Prologue's local check reads it; undefined when it does not fit. */
function locallyChecked(text: string, schema: JsonSchema, accepts?: PrologueStructuredRequest["accepts"]): { value: unknown } | undefined {
  try { return checkPrologueLocalStructure(text, schema, accepts); } catch { return undefined; }
}

/** Keep the adapter code and execution receipt on local failures. Provider failures get their words from PrologueInferenceError itself. */
export function inferenceRefusal(code: string, message: string, text: ActionErrorText, execution?: PrologueExecutionReceipt) {
  return Object.assign(new PrologueInferenceError(code, message, undefined, execution), {
    text_key: text.key, ...(text.args ? { text_args: text.args } : {}),
  });
}

/** Provider refusals already have words. For local failures, keep the original words when adding the run receipt. */
export function withRequestWords(failure: PrologueInferenceError, original?: Pick<ActionError, "text_key" | "text_args">) {
  if (failure.text_key) return failure;
  const cancelled = failure.sdk_code === "CANCELLED" || failure.sdk_code === "inference.cancelled";
  return Object.assign(failure, {
    text_key: original?.text_key ?? (cancelled ? "common.error.cancelled" : "common.error.model-failed"),
    ...(original?.text_args ? { text_args: original.text_args } : {}),
  });
}

export function safeError(error: unknown): Error {
  if (error instanceof PrologueInferenceError || isDispatchRefusal(error)) return error;
  const code = errorCode(error) ?? "agent.inference.failed";
  const status = typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : undefined;
  const said = typeof error === "object" && error !== null && "providerReason" in error && typeof error.providerReason === "string" ? error.providerReason : undefined;
  // Only the provider's own label says the context did not fit: a bare 413 may be a proxy's body limit, and only this one is
  // worth sending again with the material read on demand (`host-complete-text.ts` reads the code).
  if (code === "MODEL_HTTP_ERROR" && (status === undefined || status === 400 || status === 413 || status === 422) && said === "context-overflow") {
    return new PrologueInferenceError("MODEL_CONTEXT_OVERFLOW", "Model request exceeds the usable context; the material is kept", status);
  }
  const stopCategory = typeof error === "object" && error !== null && (("reason" in error && error.reason === "idle-timeout") || ("stop_category" in error && error.stop_category === "model-idle")) ? "model-idle" as const : undefined;
  const bodyRejected = typeof error === "object" && error !== null && "bodyRejected" in error && error.bodyRejected === true;
  const failure = new PrologueInferenceError(code, stopCategory === "model-idle" ? "Model stream went idle" : "Model request failed", status, undefined, stopCategory,
    modelFailureReason(code, { status, provider_reason: said, body_rejected: bodyRejected, stop_category: stopCategory }),
    gatewayError());
  return withRequestWords(failure, error instanceof ActionError ? error : undefined);
}

/**
 * Original bytes stay in Node Host intake; no file tools or workspace roots enter the model session. How many pictures and how large is
 * the caller's (D-30). What remains is a memory floor Work sets on the runtime (`RUN_MATERIAL_BYTES` in `prologue-frozen.ts`: bytes per
 * image and per batch, no count), which the runtime enforces as `RESOURCE_LIMIT_EXCEEDED` / `RESOURCE_CAPACITY_FULL`.
 */
async function withInferenceImages<T>(runtime: Runtime, images: readonly PrologueInputImage[] | undefined,
  check: () => Promise<void>, operation: (attachments?: readonly ResourceBinding[]) => Promise<T>): Promise<T> {
  if (!images?.length) return operation();
  const groups = new Map<string, (PrologueInputImage & { index: number })[]>();
  for (const [index, image] of images.entries()) {
    if (!isAbsolute(image.root_path)) throw inferenceRefusal("agent.inference.image_path", "Image root path is not absolute", { key: "common.error.invalid" });
    const group = groups.get(image.root_path) ?? []; group.push({ ...image, index }); groups.set(image.root_path, group);
  }
  const batches: ReturnType<Runtime["beginIntake"]>[] = [];
  const attachments: ResourceBinding[] = [];
  try {
    for (const [rootPath, group] of groups) {
      await check();
      const root = await runtime.workspace.authorize({ path: rootPath, posture: "read-only" });
      await check();
      const batch = runtime.beginIntake(root.ref); batches.push(batch);
      for (const image of group) {
        await check();
        const item = await batch.add(image.relative_path, image.label);
        if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(item.mediaType)) {
          throw inferenceRefusal("agent.inference.image_format", "Unsupported image media type", { key: "workbench.assistant-attachments.only-png-jpeg-gif-web-p-images-can" });
        }
        attachments[image.index] = { ref: item.ref, as: "original" };
      }
      await check();
      await batch.publish();
    }
    await check();
    return await operation(attachments);
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && (error.code === "RESOURCE_LIMIT_EXCEEDED" || error.code === "RESOURCE_CAPACITY_FULL")) {
      throw inferenceRefusal("agent.inference.image_limit", "Image intake exceeded the resource limit", { key: "workbench.agent-host.error.image-input-limit" });
    }
    throw error;
  } finally {
    // Cancel also discards staged bytes after a partial/failed batch; revoke destroys published bytes.
    const cleanup = await Promise.allSettled(batches.map(async batch => {
      if (batch.state === "published") await Promise.all(batch.items.map(item => runtime.resources.revoke(item.ref)));
      else await batch.cancel();
    }));
    const rejected = cleanup.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    if (rejected.length) throw new AggregateError(rejected.map(result => result.reason), "Failed to release staged images");
  }
}

/** What an ephemeral run may do in the folder it is given: look. The runtime's own path rules hold for it as for a round (C-03). */
const FOLDER_LOOKS: readonly string[] = ["read-file", "list", "search"].map(name => agentTool(name)!.runtime_name!);

/** Reads materials only from its caller's frozen set. */
export function inferenceMaterialReader(materials: readonly AgentOnDemandTextMaterial[], check: () => Promise<void>, timeoutMs: number,
  budgets: AssistantBudgets, session: string, windowTokens?: number, select?: (id: string, start: number, end: number) => void, selectPrompt?: SelectPrompt, outputTokens?: number): DynamicTool {
  const pageForModel = textPageForModel(budgets, windowTokens, selectPrompt, outputTokens);
  const byId = new Map<string, AgentOnDemandTextMaterial>();
  let bytes = 0;
  for (const material of materials) {
    bytes = addMaterialBytes(bytes, material.text);
    byId.set(material.material_id, material);
  }
  return {
    registration: {
      name: TEXT_MATERIAL_READER,
      description: TOOL_PROMPTS.readMaterial.body,
      effectKind: "read", timeoutMs,
      parameters: { type: "object", additionalProperties: false, required: ["material_id", "page_size"], properties: {
        material_id: { type: "string", enum: [...byId.keys()] }, page_size: { type: "integer", minimum: 1, maximum: budgets.untrustedChars }, cursor: { type: "string" },
      } },
    },
    async run({ args, signal, origin }) {
      if (origin?.session !== session) throw new Error(toolReply(TOOL_PROMPTS.materialSession, selectPrompt));
      signal?.throwIfAborted();
      await check();
      signal?.throwIfAborted();
      const material = byId.get(String(args.material_id));
      if (!material) throw new Error(toolReply(TOOL_PROMPTS.materialMissing, selectPrompt));
      if (typeof args.page_size !== "number" || (args.cursor !== undefined && typeof args.cursor !== "string")) throw new Error(toolReply(TOOL_PROMPTS.materialShape, selectPrompt));
      const cursor = pageCursor(["integer"], session, ["text_material", material.material_id]);
      const start = cursor.decode(args.cursor,
        () => new ActionError("actions.input_invalid", toolReply(TOOL_PROMPTS.materialCursor, selectPrompt), { text_key: "common.error.invalid" }))?.[0] ?? 0;
      const { page, end } = pageForModel(material.text, start, args.page_size,
        (text, next) => JSON.stringify({ next_cursor: next === null ? null : cursor.encode(next), text }));
      if (end > start) select?.(material.material_id, start, end);
      return page;
    },
  };
}

function buildTextRunStart(input: PrologueTextInput, session: Awaited<ReturnType<Runtime["sessions"]["create"]>>, ctx: TextCompletionContext, attachments: readonly ResourceBinding[] | undefined) {
  const { select } = dispatchParts(input.beforeDispatch);
  const readers: DynamicTool[] = [];
  const checkReader = async () => {
    await ctx.check();
    input.assertDispatchCurrent?.();
    ctx.wait.signal.throwIfAborted();
  };
  if (input.instruction_pages) {
    select?.(TOOL_PROMPTS.readRole);
    readers.push(rolePromptReader(input.instruction_pages, session.ref.id, checkReader, input.window_tokens, ctx.budgets, input.pageSelection?.instruction, select, input.max_output_tokens));
  }
  const readPage = input.readText;
  if (readPage) {
    select?.(TOOL_PROMPTS.readText);
    readers.push(roundTextReader(async (id, offset, length) => {
      await ctx.check();
      const page = await readPage(id, offset, length);
      input.assertDispatchCurrent?.();
      ctx.wait.signal.throwIfAborted();
      return page;
    }, session.ref.id, select));
  }
  if (input.text_materials?.length) {
    select?.(TOOL_PROMPTS.readMaterial);
    readers.push(inferenceMaterialReader(input.text_materials, checkReader, MAX_TIMER_MS, ctx.budgets, session.ref.id, input.window_tokens, input.pageSelection?.material, select, input.max_output_tokens));
  }
  const toolNames = [...readers.map(tool => tool.registration.name), ...(input.folder === undefined ? [] : FOLDER_LOOKS)];
  // A run that reads anything already gives the model its reader tools, so its answer is checked locally (Q7, decision 99).
  const route = input.structured && structuredRoute(input.protocol, input.structured, { tool: !toolNames.length, ...(input.thinks ? { thinks: true } : {}) });
  if (route?.kind === "tool") select?.(TOOL_PROMPTS.submitAnswer);
  const params = {
    ...(input.max_output_tokens !== undefined ? { maxOutputTokens: input.max_output_tokens } : {}),
    ...(route && !(toolNames.length && route.kind === "local") ? route.params : {}),
    ...thinkingOffParams(input.protocol, input.thinking_off),
  };
  const start = { protocol: input.protocol, endpoint: input.endpoint, model: input.model,
    credentialRef: ctx.credentialRef, ...(ctx.fallback.length ? { fallback: ctx.fallback } : {}), ...(attachments ? { attachments } : {}), messages: [
      // Keep the caller's dynamic reply language at the end of the system block.
      // A tool that is only offered may go unused: the answer in words is to have the same shape.
      ...(route?.kind === "local" || route?.params.toolChoice === "auto" ? [{ role: "system" as const, text: JSON.stringify({ response_schema: route.schema }) }] : []),
      ...(input.system ? [{ role: "system" as const, text: input.system }] : []),
      { role: "user" as const, text: input.prompt }], timeoutMs: MAX_TIMER_MS, ...(ctx.modelIdleMs === undefined ? {} : { idleTimeoutMs: ctx.modelIdleMs }),
    ...(Object.keys(params).length ? { params } : {}),
    ...(route?.kind === "tool" ? { tools: route.tools } : {}),
    ...(input.prompt_cache && input.prompt_cache !== "off" ? { promptCache: input.prompt_cache } : {}) };
  return { readers, toolNames, route, start };
}

type CollectedTextRun =
  | { readonly kind: "kept-cancelled"; readonly result: PrologueTextResult }
  | { readonly kind: "collected"; readonly collected: Awaited<ReturnType<typeof collectRun>>; readonly execution: PrologueExecutionReceipt; readonly value: string };

async function collectTextRun(input: PrologueTextInput, run: Parameters<typeof collectRun>[0], reads: boolean, ctx: TextCompletionContext): Promise<CollectedTextRun> {
  try { input.onProgress?.({ type: "started", run_ref: run.ref }); }
  catch (error) { await run.cancel(); throw error; }
  // Prologue limits output per turn when a ceiling is supplied; otherwise collectRun bounds only at JS string capacity.
  const turns = reads ? ctx.budgets.childTurns : 1;
  const maxTextChars = input.max_output_tokens !== undefined
    ? Math.min(bufferLimits.MAX_STRING_LENGTH, turns * input.max_output_tokens * TEXT_UNITS_PER_TOKEN)
    : bufferLimits.MAX_STRING_LENGTH;
  let streamedText = "", textBeforeLastRead = 0;
  const streamedModels = new Set<string>(), streamedUsage: UsageReceipt[] = [], attempts: PrologueAttemptReceipt[] = [];
  let collected: Awaited<ReturnType<typeof collectRun>>;
  try {
    collected = await collectRun(run, { signal: ctx.wait.signal, maxTextChars, maxEvents: maxTextChars + turns * RUN_CONTROL_EVENTS, onEvent: event => {
      if (event.type === "text-delta") {
        streamedText += event.text;
        if (event.text) ctx.wait.answered();
      } else if (reads && event.type === "tool-result") {
        // Text before a tool request is commentary. The card comes from the answer after the last read.
        input.onProgress?.({ type: "material-read" });
        textBeforeLastRead += streamedText.length;
        streamedText = "";
      } else if (event.type === "model-reported") {
        streamedModels.add(event.model);
      } else if (event.type === "usage-recorded") {
        // A backup may count cached tokens differently from the default. Resolve the
        // missing flag while the receipt is still paired with its actual protocol.
        const receipt = event.attempt && event.receipt.promptIncludesCache === undefined
          ? { ...event.receipt, promptIncludesCache: promptIncludesCache(event.attempt.protocol) } : event.receipt;
        streamedUsage.push(receipt);
        if (event.attempt) attempts.push({ ...event.attempt, run_ref: run.ref,
          callId: event.callId, target: ctx.targetOf(event.callId), usage: receipt });
        input.onProgress?.({ ...event, receipt });
      }
      if (event.type === "text-delta" || event.type === "model-reported") input.onProgress?.(event);
    } });
  } catch (error) {
    if (input.keep_partial_on_cancel && input.signal?.aborted && !ctx.wait.closeSignal.aborted && streamedText.trim()) {
      await ctx.checkAuthorityOnly();
      const execution = { run_ref: run.ref, state: "cancelled" as const, configuredModel: input.model, reportedModels: [...streamedModels], usage: streamedUsage, attempts };
      input.onReceipt?.(execution);
      return { kind: "kept-cancelled", result: { ...execution, state: "completed", value: streamedText, kept: "cancelled" } };
    }
    throw error;
  }
  ctx.wait.answered();
  // Text past what the requested tokens or one string can hold does not end the run: it is stopped here, and what came is kept.
  if (collected.truncated) await run.cancel();
  const execution = { run_ref: collected.ref, state: collected.state ?? "cancelled", configuredModel: input.model, reportedModels: collected.reportedModels, usage: streamedUsage, attempts };
  input.onReceipt?.(execution);
  const value = reads ? collected.text.slice(textBeforeLastRead) : collected.text;
  return { kind: "collected", collected, execution, value };
}

async function settleTextRunResult(input: PrologueTextInput, route: StructuredRoute | undefined, outcome: CollectedTextRun, ctx: TextCompletionContext): Promise<PrologueTextResult> {
  if (outcome.kind === "kept-cancelled") return outcome.result;
  const { collected: result, execution, value } = outcome;
  const kept = (reason: NonNullable<PrologueTextResult["kept"]>, answer = value): PrologueTextResult => ({ ...execution, state: "completed", value: answer, kept: reason });
  // On the tool route the submitted arguments are the answer, kept as JSON text whether or not they fit (decision 70).
  const call = route?.kind === "tool" ? submittedCall(result.toolCalls) : undefined;
  if (result.truncated) {
    if (!value.trim()) throw inferenceRefusal("agent.inference.empty", "Model returned no text", { key: "common.error.model-failed" }, execution);
    return kept("truncated");
  }
  const accepts = input.structured?.accepts;
  const checkedText = () => route && locallyChecked(value, route.schema, accepts);
  if (result.state !== "completed") {
    const error = result.terminal.type === "failed" ? safeError(result.terminal.error) : undefined;
    // Paid output cut off at the output token / continuation limit is preserved as truncated rather than discarded (Decision 70).
    if (error instanceof PrologueInferenceError && error.sdk_code === "MODEL_OUTPUT_TRUNCATED") {
      ctx.wait.signal.throwIfAborted();
      if (call && route?.kind === "tool") return kept("truncated", JSON.stringify(call.input));
      if (value.trim()) return kept("truncated");
    }
    // Prologue checked a requested structure after the model finished and found it wanting: the answer is still the model's.
    // On the tool route that is the required call missing, not a check of the text: a provider that ignored the required tool
    // answered in text, which gets the local check. Elsewhere Prologue already checked the text; only the Host's own check remains.
    if (error instanceof PrologueInferenceError && error.sdk_code === "MODEL_STRUCTURED_INVALID" && value.trim()) {
      ctx.wait.signal.throwIfAborted();
      const checked = (accepts || (route?.kind === "tool" && !call)) && checkedText();
      return checked ? { ...execution, state: "completed", value, structured: checked.value } : kept("structure_invalid");
    }
    // The model called the answer tool, or another name, with arguments that do not fit: those arguments are its answer.
    if (error instanceof PrologueInferenceError && (error.sdk_code === "TOOL_ARGUMENTS_INVALID" || error.sdk_code === "TOOL_UNKNOWN") && result.toolCalls.length) {
      if (error.sdk_code === "TOOL_ARGUMENTS_INVALID" && call && route?.kind === "tool" && result.toolCalls.length === 1 && accepts) {
        ctx.wait.signal.throwIfAborted();
        const answer = route.answerOf(call);
        if (accepts(answer)) return { ...execution, state: "completed", value: JSON.stringify(call.input), structured: answer };
      }
      return kept("structure_invalid", JSON.stringify((call ?? result.toolCalls[0]!).input));
    }
    // A run stopped mid-stream after producing text keeps the paid partial output (Decision 88 / D8).
    if (result.state === "cancelled" && value.trim() && (!input.signal?.aborted || input.keep_partial_on_cancel) && !ctx.wait.closeSignal.aborted) {
      await ctx.checkAuthorityOnly();
      return kept("cancelled");
    }
    const failed = error instanceof PrologueInferenceError ? error : undefined;
    const failure = new PrologueInferenceError(failed?.sdk_code ?? `inference.${result.state}`,
      failed?.stop_category === "model-idle" ? "Model stream went idle" : "Model run did not complete",
      failed?.status, execution, failed?.stop_category, failed?.reason,
      failed?.gateway ?? gatewayError());
    throw withRequestWords(failure, failed);
  }
  ctx.wait.signal.throwIfAborted();
  // Provider-reported output-limit stops (`max-tokens` / `length`) are always surfaced as `kept: "truncated"`.
  const stopReason = result.terminal.type === "completed"
    ? (result.terminal as { stopReason?: string }).stopReason
    : undefined;
  if (stopReason === "max-tokens" || stopReason === "length") {
    if (call && route?.kind === "tool") return kept("truncated", JSON.stringify(call.input));
    if (!value.trim()) throw new PrologueInferenceError("MODEL_OUTPUT_TRUNCATED", "Model hit its output limit before returning text", undefined, execution);
    return kept("truncated");
  }
  // Prologue checked the submitted arguments against the schema before completing the run.
  if (call && route?.kind === "tool") {
    const answer = route.answerOf(call);
    if (accepts && !accepts(answer)) return kept("structure_invalid", JSON.stringify(call.input));
    return { ...execution, state: "completed", value: JSON.stringify(call.input), structured: answer };
  }
  if (!value.trim()) throw inferenceRefusal("agent.inference.empty", "Model returned no text", { key: "common.error.model-failed" }, execution);
  if (!route) return { ...execution, state: "completed", value };
  // A local answer passed Prologue's check of the text; it gets the Host's own check too, and nothing more.
  const checked = checkedText();
  return checked ? { ...execution, state: "completed", value, structured: checked.value } : kept("structure_invalid");
}

/** Runs one ephemeral text completion (optionally with staged images, material readers, a folder to look through, or structured output). */
export function runTextCompletion(input: PrologueTextInput, ctx: TextCompletionContext): Promise<PrologueTextResult> {
  if (input.max_output_tokens !== undefined && (!Number.isSafeInteger(input.max_output_tokens) || input.max_output_tokens < 1)) {
    throw inferenceRefusal("agent.inference.invalid_output_tokens", "Output token limit must be a positive integer", { key: "common.error.invalid" });
  }
  return withInferenceImages(ctx.runtime, input.images, ctx.check, async attachments => {
    const session = await ctx.runtime.sessions.create({ ephemeral: true });
    let forget: (() => void) | undefined;
    try {
      ctx.wait.signal.throwIfAborted();
      const { readers, toolNames, route, start } = buildTextRunStart(input, session, ctx, attachments);
      const starting = ctx.launchRun(session, { readers, toolNames, start, ...(input.folder === undefined ? {} : { folder: input.folder }) }, input.window_tokens);
      forget = ctx.trackTextRun?.(session.ref.id, starting.then(run => run.ref.id, () => undefined));
      const run = await starting;
      const collected = await collectTextRun(input, run, toolNames.length > 0, ctx);
      return await settleTextRunResult(input, route, collected, ctx);
    } finally { forget?.(); await session.archive(); }
  });
}
